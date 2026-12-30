/* ==========================================================
   Contact form server code: POST /api/contact
   This runs on Cloudflare's servers (not in the visitor's browser). run_worker_first in wrangler.toml lists
   /api/*, /admin and the project page, so only those requests reach this file;
   every other request (the pages, CSS and JS in public/) is served directly as static files.
   /admin is forwarded to the ASP.NET admin app by src/adminProxy.js.

   For each message it: checks the fields, filters out fake/spam senders (src/filters.js), saves it
   to the D1 database (env.DB) and emails you an alert (src/email.js).
   ========================================================== */

import { MIN_MESSAGE_LENGTH, validateEmail, checkDomain, scoreSubmission } from './filters.js';
import { sendAlert } from './email.js';
import { handleAdmin } from './adminProxy.js';

const MAX_PER_HOUR = 5;   // messages allowed per visitor (by hashed IP) per hour

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers });

/* A one-way hash of the visitor's IP, used only for rate limiting. The raw IP is never stored.
   Returns null when there is no IP (e.g. local testing), which skips the rate limit. */
async function hashIp(request, env) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) return null;
  const bytes = new TextEncoder().encode(`${env.IP_SALT || 'glur'}:${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function handleContact(request, env, ctx) {
  // 1. Read the JSON body (reject anything that isn't valid JSON)
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid request' }, 400);
  }

  // 2. Honeypot: real visitors never see this field, so a value means a bot.
  //    Reply "ok" so the bot thinks it worked, but save nothing.
  if (body.website) return json({ ok: true });

  // 3. Clean and check the basics. Never trust the browser: the checks in the page can be bypassed.
  const name = String(body.name || '').trim();
  const message = String(body.message || '').trim();
  const elapsedMs = Math.max(0, Number(body.elapsed) || 0);

  if (!name || !message) return json({ ok: false, error: 'Please fill in every field.' }, 400);
  if (name.length > 100 || message.length > 5000) {
    return json({ ok: false, error: 'Your name or message is too long.' }, 400);
  }
  if (message.length < MIN_MESSAGE_LENGTH) {
    return json({ ok: false, error: 'Please write a little more so I know how to help.' }, 400);
  }

  // 4. Email address: format, throwaway/fake domains, then does the domain exist? (visitor sees the error)
  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) return json({ ok: false, error: emailCheck.error }, 400);
  const { email, domain } = emailCheck;

  const mx = await checkDomain(domain);
  if (mx === 'nxdomain') {
    return json({ ok: false, error: "That email address's domain doesn't seem to exist. Please check it." }, 400);
  }

  try {
    // 5. Rate limit and duplicates (looked up in the database)
    const ipHash = await hashIp(request, env);
    if (ipHash) {
      const recent = await env.DB
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE ip_hash = ? AND created_at > datetime('now', '-1 hour')")
        .bind(ipHash).first();
      if (recent && recent.n >= MAX_PER_HOUR) {
        return json({ ok: false, error: 'Too many messages in a short time. Please try again later.' }, 429);
      }
    }

    const duplicate = await env.DB
      .prepare("SELECT 1 FROM messages WHERE email = ? AND message = ? AND created_at > datetime('now', '-1 day') LIMIT 1")
      .bind(email, message).first();
    if (duplicate) return json({ ok: true });   // already received; don't save or alert twice

    // 6. Score the submission: ok / review / spam
    const { score, reasons, status } = scoreSubmission({ name, email, message, elapsedMs, mx });

    // 7. Save it. The ? placeholders and .bind() keep the values separate from the SQL,
    //    which is what prevents SQL injection. Never build the SQL string from the values.
    const saved = await env.DB
      .prepare('INSERT INTO messages (name, email, message, status, score, reasons, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(name, email, message, status, score, reasons.join('; '), ipHash)
      .run();
    const id = saved.meta.last_row_id;

    // 8. Email you about it (spam is saved but not emailed). waitUntil lets the visitor get their
    //    reply straight away while the email finishes sending in the background.
    if (status !== 'spam') {
      ctx.waitUntil(
        sendAlert(env, { id, name, email, message, status, score, reasons }).then(async sent => {
          if (sent) await env.DB.prepare('UPDATE messages SET alerted = 1 WHERE id = ?').bind(id).run();
        }).catch(err => console.error('Alert follow-up failed:', err))
      );
    }

    // Spam gets the same "ok" reply, so spammers can't tell they were filtered
    return json({ ok: true });
  } catch (err) {
    console.error('Contact form failed:', err);
    return json({ ok: false, error: 'Could not save message' }, 500);
  }
}

/* ---------- Site content: GET /api/technologies, /api/projects, /api/projects/<slug> ----------
   The pages' content is edited in the ASP.NET admin app. Every admin save writes a JSON copy of the public
   content to Azure Blob storage (technologies.json, projects.json, project-<slug>.json). This Worker reads
   those files from the server side (env.SNAPSHOT_BASE), so visitors never touch the database and the
   browser only ever talks to glursolutions.com (no CORS, and the storage account can stay private to the browser).

   Answers are kept in Cloudflare's cache: fresh for 60 seconds, then re-read from Blob storage. If storage
   is unreachable, the last good answer (up to a day old) is served instead. Only these exact paths are
   mapped to files, nothing else.

   GET /api/codemap/<slug> works the same way, for the 3D code map of a project page. Those files (<slug>.json) are
   published by the DevAssist extension to a container of their own (env.CODEMAP_BASE), because the admin app deletes
   project files it does not know from the snapshots container. A project without a map gets a 404. */
const CONTENT_PATH = /^\/api\/(technologies|projects(\/[A-Za-z0-9_-]{1,80})?|codemap\/[A-Za-z0-9_-]{1,80})$/;
const CODEMAP_PREFIX = '/api/codemap/';
const FRESH_SECONDS = 60;
const KEEP_SECONDS = 86400;

// /api/technologies -> technologies.json, /api/projects/<slug> -> project-<slug>.json
// (/api/projects, the list, is built from the container listing instead: see buildProjectList)
const snapshotFile = pathname => {
  if (pathname === '/api/technologies') return 'technologies.json';
  return `project-${pathname.slice('/api/projects/'.length)}.json`;
};

// source (project list only) is sent as X-Project-Source: "listing" or "projects.json" (the fallback)
const contentResponse = (body, source) =>
  new Response(body, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${FRESH_SECONDS}`,
      ...(source ? { 'X-Project-Source': source } : {})
    }
  });

const storageError = status => Object.assign(new Error(`Storage answered ${status}`), { reason: `storage-status-${status}` });

// One saved file's text, or null when there is no saved copy for this name
async function readSnapshot(env, file, base = env.SNAPSHOT_BASE) {
  const res = await fetch(`${base}/${file}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw storageError(res.status);
  return res.text();
}

/* ---------- The project list: GET /api/projects ----------
   The cards are whatever project-<slug>.json files are in the snapshots container: the Worker lists the
   container, then reads each of those files. projects.json only decides the ORDER; a project file it does
   not mention goes at the end (alphabetically by slug).
   Listing needs permission, given by the SNAPSHOT_SAS secret: a SAS token for the snapshots container with
   List (and, if you like, Read) permission. It is only ever used here and never sent to the browser. */
const PROJECT_FILE = /^project-([A-Za-z0-9_-]{1,80})\.json$/;
const MAX_PROJECTS = 40;     // a Worker request may only make a limited number of fetches (50 on the free plan)
const MAX_LIST_PAGES = 3;

async function listProjectSlugs(env) {
  const sas = String(env.SNAPSHOT_SAS || '').trim().replace(/^\?/, '');
  if (!sas) throw Object.assign(new Error('SNAPSHOT_SAS is not set'), { reason: 'list-not-configured' });

  const slugs = [];
  let marker = '';
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const query = `restype=container&comp=list&prefix=project-${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`;
    const res = await storageFetch(`${env.SNAPSHOT_BASE}?${query}&${sas}`, 'application/xml');
    if (!res.ok) throw storageError(res.status);
    const xml = await res.text();
    for (const [, name] of xml.matchAll(/<Name>([^<]*)<\/Name>/g)) {
      const match = PROJECT_FILE.exec(name);
      if (match) slugs.push(match[1]);
    }
    marker = /<NextMarker>([^<]+)<\/NextMarker>/.exec(xml)?.[1] || '';
    if (!marker) break;
  }
  return slugs;
}

// The card fields of one project file, or null when the file has gone or can't be used
async function readProjectCard(env, slug) {
  const text = await readSnapshot(env, `project-${slug}.json`);
  if (text === null) return null;
  try {
    const p = JSON.parse(text);
    if (typeof p.title !== 'string' || !p.title) throw new Error('no title');
    return {
      slug,                                                     // from the file name, so the card's link always resolves
      title: p.title,
      shortDescription: p.shortDescription || '',
      coverImagePath: p.coverImagePath || null,
      coverAlt: p.coverAlt || null,
      technologies: Array.isArray(p.technologies) ? p.technologies.filter(t => t && t.key && t.label) : []
    };
  } catch (err) {
    console.error(`Skipping project-${slug}.json:`, err.message);   // one bad file doesn't hide the others
    return null;
  }
}

// The saved projects.json, as a list of slugs in the admin app's order
async function projectOrder(env) {
  const text = await readSnapshot(env, 'projects.json');
  if (text === null) return [];
  try {
    return JSON.parse(text).map(p => p.slug);
  } catch {
    return [];
  }
}

async function buildProjectList(env) {
  const [slugs, order] = await Promise.all([listProjectSlugs(env), projectOrder(env)]);
  const rank = slug => {
    const i = order.indexOf(slug);
    return i === -1 ? order.length : i;
  };
  slugs.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const cards = await Promise.all(slugs.slice(0, MAX_PROJECTS).map(slug => readProjectCard(env, slug)));
  return JSON.stringify(cards.filter(Boolean));
}

async function handleContent(request, env, ctx, pathname) {
  if (request.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET' });
  const isMap = pathname.startsWith(CODEMAP_PREFIX);
  if (isMap && !env.CODEMAP_BASE) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.SNAPSHOT_BASE) return json({ ok: false, error: 'Content is not configured' }, 503);

  const cache = caches.default;
  const cacheKey = new Request(new URL(pathname, request.url).toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  const ageSeconds = cached ? (Date.now() - Number(cached.headers.get('X-Cached-At') || 0)) / 1000 : Infinity;
  const isList = pathname === '/api/projects';
  const fromCache = async () => contentResponse(await cached.text(), cached.headers.get('X-Project-Source'));
  if (cached && ageSeconds < FRESH_SECONDS) return fromCache();

  try {
    const body = isList ? await buildProjectList(env)
      : isMap ? await readSnapshot(env, `${pathname.slice(CODEMAP_PREFIX.length)}.json`, env.CODEMAP_BASE)
      : await readSnapshot(env, snapshotFile(pathname));
    if (body === null) return json({ ok: false, error: 'Not found' }, 404);

    const source = isList ? 'listing' : null;
    ctx.waitUntil(cache.put(cacheKey, new Response(body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${KEEP_SECONDS}`,   // how long Cloudflare may keep it as the fallback copy
        'X-Cached-At': String(Date.now()),
        ...(source ? { 'X-Project-Source': source } : {})
      }
    })));
    return contentResponse(body, source);
  } catch (err) {
    // "reason" is only a short code (storage-status-500, timeout, network), never a message or address.
    // The error itself is not logged for network failures, as it could contain the listing address and its token.
    const reason = err.reason || (err.name === 'TimeoutError' ? 'timeout' : 'network');
    console.error('Content snapshot failed:', pathname, reason);
    if (cached) return fromCache();   // serve the last good copy
    // No good copy of the listing: show the admin app's projects.json rather than no projects at all
    if (isList) {
      const fallback = await readSnapshot(env, 'projects.json').catch(() => null);
      if (fallback !== null) return contentResponse(fallback, 'projects.json');
    }
    return json({ ok: false, error: 'Content is unavailable right now', reason }, 502);
  }
}

/* ---------- Version history: GET /api/changelog/<slug> and /api/changelog/<slug>/<version> ----------
   Each project can have a changelog container in Azure Blob storage holding files named
   CHANGELOG-v<major>-<minor>-<patch>.md (for example CHANGELOG-v1-5-20.md). The container's address comes
   from the project's saved content (changelogUrl, set in the admin app), NOT from the visitor, so the browser can
   never make this Worker fetch an address of its own choosing. The address must also be an https:// container on
   *.blob.core.windows.net, otherwise it is ignored.

   /api/changelog/<slug>            -> { project: { title }, versions: [{ version: "1.5.20", key: "1-5-20" }, ...] }, newest first
   /api/changelog/<slug>/<1-5-20>   -> { version: "1.5.20", markdown: "..." }
   The container must allow public listing ("Container" access level). Only files whose names match the pattern are used. */
const CHANGELOG_PATH = /^\/api\/changelog\/([A-Za-z0-9_-]{1,80})(?:\/(\d{1,4}-\d{1,4}-\d{1,4}))?$/;
const CHANGELOG_FILE = /^CHANGELOG-v(\d{1,4})-(\d{1,4})-(\d{1,4})\.md$/;
const MAX_CHANGELOG_VERSIONS = 200;
const MAX_CHANGELOG_CHARS = 200000;

// Returns the container address as a URL object, or null when it is not an https blob container address
function changelogContainer(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname)) return null;
  if (!/^\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\/?$/.test(url.pathname)) return null;   // exactly one path part: the container
  url.hash = '';
  return url;
}

// Builds a address inside the container (keeps any ?query the container address came with)
function containerAddress(container, name = '', params = {}) {
  const url = new URL(container.toString());
  url.pathname = url.pathname.replace(/\/$/, '') + (name ? `/${name}` : '');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

const storageFetch = (url, accept) => fetch(url, {
  headers: { Accept: accept },
  signal: AbortSignal.timeout(8000),
  cf: { cacheTtl: FRESH_SECONDS, cacheEverything: true }   // Cloudflare keeps the answer for a minute
});

async function handleChangelog(request, env, match) {
  if (request.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET' });
  if (!env.SNAPSHOT_BASE) return json({ ok: false, error: 'Content is not configured' }, 503);

  const [, slug, versionKey] = match;
  const cacheHeaders = { 'Cache-Control': `public, max-age=${FRESH_SECONDS}` };

  try {
    // 1. The project's saved content tells us where its changelog container is
    const projectRes = await storageFetch(`${env.SNAPSHOT_BASE}/project-${slug}.json`, 'application/json');
    if (projectRes.status === 404 || projectRes.status === 403) return json({ ok: false, error: 'Not found' }, 404);
    if (!projectRes.ok) throw new Error(`Storage answered ${projectRes.status}`);
    const project = await projectRes.json();

    const container = changelogContainer(project.changelogUrl);
    if (!container) return json({ ok: false, error: 'No version history for this project' }, 404);

    // 2a. One version: return the text of that file
    if (versionKey) {
      const fileRes = await storageFetch(containerAddress(container, `CHANGELOG-v${versionKey}.md`), 'text/markdown, text/plain');
      if (fileRes.status === 404 || fileRes.status === 403) return json({ ok: false, error: 'Not found' }, 404);
      if (!fileRes.ok) throw new Error(`Storage answered ${fileRes.status}`);
      const markdown = await fileRes.text();
      if (markdown.length > MAX_CHANGELOG_CHARS) return json({ ok: false, error: 'That changelog is too large' }, 502);
      return json({ version: versionKey.replace(/-/g, '.'), markdown }, 200, cacheHeaders);
    }

    // 2b. The list: ask the container which files it holds, keep the correctly named ones, newest first
    const listRes = await storageFetch(containerAddress(container, '', { restype: 'container', comp: 'list', maxresults: '1000' }), 'application/xml');
    if (listRes.status === 404 || listRes.status === 403) return json({ ok: false, error: 'No version history for this project' }, 404);
    if (!listRes.ok) throw new Error(`Storage answered ${listRes.status}`);
    const xml = await listRes.text();

    const found = new Map();
    for (const [, name] of xml.matchAll(/<Name>([^<]*)<\/Name>/g)) {
      const m = CHANGELOG_FILE.exec(name);
      if (m) found.set(`${m[1]}-${m[2]}-${m[3]}`, [Number(m[1]), Number(m[2]), Number(m[3])]);
    }
    const versions = [...found.entries()]
      .sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])
      .slice(0, MAX_CHANGELOG_VERSIONS)
      .map(([key]) => ({ version: key.replace(/-/g, '.'), key }));

    return json({ project: { title: String(project.title || '') }, versions }, 200, cacheHeaders);
  } catch (err) {
    console.error('Changelog failed:', err);
    const reason = err.name === 'TimeoutError' ? 'timeout' : 'network';
    return json({ ok: false, error: 'Version history is unavailable right now', reason }, 502);
  }
}

/* ---------- Link previews: /projects?project=<slug> ----------
   Sites that preview a link read the page's HTML without running its scripts, so the project's own title,
   description and cover are written into the <head> here. If the project can't be read quickly (or isn't
   named, or doesn't exist) the page is sent with its general tags, so a preview never breaks the page. */
const PROJECT_PAGE = /^\/projects(\.html)?$/;
const PROJECT_SLUG = /^[A-Za-z0-9_-]{1,80}$/;
const PREVIEW_TIMEOUT_MS = 1500;

async function readProjectPreview(env, slug) {
  if (!env.SNAPSHOT_BASE || !PROJECT_SLUG.test(slug || '')) return null;
  try {
    const res = await fetch(`${env.SNAPSHOT_BASE}/project-${slug}.json`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      cf: { cacheTtl: FRESH_SECONDS, cacheEverything: true }
    });
    if (!res.ok) return null;
    const p = await res.json();
    if (typeof p.title !== 'string' || !p.title) return null;
    return {
      title: `${p.title} | GLUR Solutions`,
      description: String(p.shortDescription || ''),
      image: /^https:\/\/[^\s"'()<>]+$/i.test(p.coverImagePath || '') ? p.coverImagePath : null
    };
  } catch (err) {
    console.error('Project preview skipped:', slug, err.name);
    return null;
  }
}

async function handleProjectPage(request, env) {
  const url = new URL(request.url);
  const slug = url.searchParams.get('project');
  const page = await env.ASSETS.fetch(request);
  // Redirects (/projects.html -> /projects), "not modified" answers and errors pass straight through
  if (page.status !== 200 || !(page.headers.get('Content-Type') || '').includes('text/html')) return page;

  const preview = await readProjectPreview(env, slug);
  if (!preview) return page;

  const content = value => ({ element(el) { if (value) el.setAttribute('content', value); } });
  const changed = new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(preview.title); } })
    .on('meta[name="description"]', content(preview.description))
    .on('meta[property="og:title"]', content(preview.title))
    .on('meta[property="og:description"]', content(preview.description))
    .on('meta[property="og:url"]', content(`${url.origin}/projects?project=${slug}`))
    .on('meta[property="og:image"]', content(preview.image))
    .transform(page);
  // The file's ETag describes the unchanged page, so it must not be used for this version
  const headers = new Headers(changed.headers);
  headers.delete('ETag');
  return new Response(changed.body, { status: changed.status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // The admin area: forwarded to the ASP.NET app on Azure (needs a Cloudflare Access sign-in, then the app's own login)
    if (/^\/admin(\/|$)/i.test(pathname)) return handleAdmin(request, env);

    if (pathname === '/api/contact') {
      if (request.method === 'POST') return handleContact(request, env, ctx);
      return json({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'POST' });
    }

    if (CONTENT_PATH.test(pathname)) return handleContent(request, env, ctx, pathname);

    const changelog = CHANGELOG_PATH.exec(pathname);
    if (changelog) return handleChangelog(request, env, changelog);

    if (pathname.startsWith('/api/')) return json({ ok: false, error: 'Not found' }, 404);

    if (PROJECT_PAGE.test(pathname)) return handleProjectPage(request, env);

    // Safety net: anything else is passed to the static files in public/
    return env.ASSETS.fetch(request);
  }
};
