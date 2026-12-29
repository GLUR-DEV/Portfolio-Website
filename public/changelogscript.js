/* ==========================================================
   Version history page – JavaScript
   1. Read the project name from the address (changelog.html?project=<slug>)
   2. Ask the Worker which versions exist (/api/changelog/<slug>), newest first
   3. Show one collapsible block per version: the newest open, the rest collapsed. With &version=1.5.20 in the
      address (links from a project's timeline) that version is open instead, and the page scrolls to it
   4. Load each version's text (/api/changelog/<slug>/<1-5-20>) and turn the Markdown into page elements
   Everything is added with textContent / DOM elements, never as HTML, so a changelog file cannot inject markup.
   Supported Markdown: headings, bullet and numbered lists, paragraphs, fenced code blocks, and inline
   `code`, **bold**, *italic* and [links](https://...). Header, lava lamp and footer come from indexscript.js.
   ========================================================== */
(() => {
  const FETCH_TIMEOUT_MS = 8000;
  const PARALLEL_LOADS = 4;   // how many version files are fetched at once

  const list = document.getElementById('changelog-list');
  const status = document.getElementById('changelog-status');
  const projectLabel = document.getElementById('changelog-project');
  const backLink = document.getElementById('changelog-back');

  /* ---------- Helpers ---------- */

  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    node.append(...kids.flat().filter(Boolean));
    return node;
  };

  // GET -> parsed JSON, null on 404, throws on anything else
  const getJson = async path => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(path, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`API answered ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  };

  const showStatus = (message, linkText, href) => {
    status.hidden = false;
    status.textContent = message;
    if (linkText) status.append(' ', el('a', { href, text: linkText }), '.');
  };

  const formatDate = (y, m, d) => {
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    return Number.isNaN(date.getTime()) ? `${y}-${m}-${d}`
      : date.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });
  };

  /* ---------- Markdown -> elements ---------- */

  const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\((https:\/\/[^\s)"'<>]+)\)/g;

  const inline = (text, parent) => {
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      if (m[1] != null) parent.append(el('code', { text: m[1] }));
      else if (m[2] != null) parent.append(el('strong', { text: m[2] }));
      else if (m[3] != null) parent.append(el('em', { text: m[3] }));
      else parent.append(el('a', { href: m[5], target: '_blank', rel: 'noopener noreferrer', text: m[4] }));
      last = m.index + m[0].length;
    }
    if (last < text.length) parent.append(text.slice(last));
  };

  // Returns { date, nodes }. The "# Changelog" title is dropped, and the first "## v1.5.20 - 2026-11-23" line is read
  // for the date (it is shown in the version's heading bar instead of the text).
  const renderMarkdown = markdown => {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const nodes = [];
    let date = null;
    let sawVersionHeading = false;
    let paragraph = [];
    let listEl = null;
    let listType = null;
    let code = null;

    const flushParagraph = () => {
      if (!paragraph.length) return;
      const p = el('p');
      inline(paragraph.join(' '), p);
      nodes.push(p);
      paragraph = [];
    };
    const flushList = () => { listEl = null; listType = null; };
    const addItem = (type, text) => {
      if (!listEl || listType !== type) {
        flushParagraph();
        listEl = el(type);
        listType = type;
        nodes.push(listEl);
      }
      const li = el('li');
      inline(text, li);
      listEl.append(li);
    };

    for (const raw of lines) {
      if (code) {                                    // inside a ``` block
        if (/^\s*```/.test(raw)) { nodes.push(el('pre', {}, el('code', { text: code.join('\n') }))); code = null; }
        else code.push(raw);
        continue;
      }
      if (/^\s*```/.test(raw)) { flushParagraph(); flushList(); code = []; continue; }

      const line = raw.trimEnd();
      if (!line.trim()) { flushParagraph(); flushList(); continue; }

      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushParagraph(); flushList();
        const level = heading[1].length;
        const text = heading[2].trim();
        if (level === 1) continue;                   // "# Changelog"
        if (level === 2 && !sawVersionHeading) {     // "## v1.5.20 - 2026-11-23"
          sawVersionHeading = true;
          const m = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
          if (m) date = { iso: m[0], label: formatDate(m[1], m[2], m[3]) };
          continue;
        }
        const h = el(level <= 3 ? 'h3' : 'h4');
        inline(text, h);
        nodes.push(h);
        continue;
      }

      const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
      if (bullet) { addItem('ul', bullet[1]); continue; }
      const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (numbered) { addItem('ol', numbered[1]); continue; }

      flushList();
      paragraph.push(line.trim());
    }
    if (code) nodes.push(el('pre', {}, el('code', { text: code.join('\n') })));   // unclosed block: still show it
    flushParagraph();
    return { date, nodes };
  };

  /* ---------- Page ---------- */

  const buildRelease = (version, isLatest, isOpen) => {
    const dateEl = el('span', { class: 'release__date' });
    dateEl.hidden = true;
    const summary = el('summary', { class: 'release__summary' },
      el('span', { class: 'release__version', text: `v${version.version}` }),
      isLatest ? el('span', { class: 'release__badge', text: 'Latest' }) : null,
      dateEl,
      el('span', { class: 'release__chevron', 'aria-hidden': 'true' }));
    const body = el('div', { class: 'release__body' }, el('p', { class: 'release__note', text: 'Loading…' }));
    const details = el('details', { class: 'release' }, summary, body);
    details.open = isOpen;
    return { details, summary, dateEl, body };
  };

  const loadRelease = async (slug, version, parts) => {
    try {
      const data = await getJson(`/api/changelog/${encodeURIComponent(slug)}/${encodeURIComponent(version.key)}`);
      if (!data || typeof data.markdown !== 'string') throw new Error('Missing');
      const { date, nodes } = renderMarkdown(data.markdown);
      if (date) {
        parts.dateEl.replaceChildren(el('time', { datetime: date.iso, text: date.label }));
        parts.dateEl.hidden = false;
      }
      parts.body.replaceChildren(...(nodes.length ? nodes : [el('p', { class: 'release__note', text: 'No details were written for this version.' })]));
    } catch (err) {
      console.warn(`Could not load v${version.version}:`, err.message);
      parts.body.replaceChildren(el('p', { class: 'release__note', text: 'This version could not be loaded right now. Please try again later.' }));
    }
  };

  const run = async () => {
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('project');
    if (!slug || !/^[A-Za-z0-9_-]{1,80}$/.test(slug)) {
      status.textContent = '';
      showStatus('No project was chosen.', 'Back to my work', 'index.html#work');
      return;
    }
    backLink.href = `projects.html?project=${encodeURIComponent(slug)}`;
    backLink.replaceChildren(el('span', { 'aria-hidden': 'true', text: '\u2190' }), ' Back to the project');

    let data;
    try {
      data = await getJson(`/api/changelog/${encodeURIComponent(slug)}`);
    } catch (err) {
      console.warn('Version history failed:', err.message);
      showStatus('The version history is unavailable right now. Please try again in a moment.');
      return;
    }
    if (!data) { showStatus('This project has no version history yet.', 'Back to the project', backLink.href); return; }

    const title = data.project && data.project.title;
    if (title) {
      projectLabel.textContent = title;
      document.title = `Version history – ${title} | GLUR Solutions`;
    }
    const versions = Array.isArray(data.versions) ? data.versions : [];
    if (!versions.length) { showStatus('No versions have been published for this project yet.', 'Back to the project', backLink.href); return; }

    status.hidden = true;
    const wanted = versions.findIndex(v => v.version === params.get('version'));   // -1: none asked for, or unknown
    const parts = versions.map((v, i) => buildRelease(v, i === 0, i === Math.max(wanted, 0)));
    list.replaceChildren(...parts.map(p => p.details));
    if (wanted > 0) {
      await loadRelease(slug, versions[wanted], parts[wanted]);      // its text first, so the page is tall enough to scroll
      parts[wanted].summary.focus({ preventScroll: true });
      parts[wanted].details.scrollIntoView({ block: 'start' });
    }

    // Load the (other) texts a few at a time, newest first
    let next = 0;
    const worker = async () => {
      while (next < versions.length) {
        const i = next++;
        if (i === wanted && wanted > 0) continue;
        await loadRelease(slug, versions[i], parts[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_LOADS, versions.length) }, worker));
  };

  run();
})();
