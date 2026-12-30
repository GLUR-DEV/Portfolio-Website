/* ==========================================================
   Site content from the database – JavaScript
   The skill pills, project cards and project pages come from the admin app's saved content through
   /api/technologies, /api/projects and /api/projects/<slug> (served by src/worker.js from the JSON
   copy the admin app writes to Azure Blob storage on every save).

   How it fits with the other scripts:
   1. This file runs first, fetches the content and rebuilds the pills / cards / project section.
   2. Only then does it load indexscript.js and projectsscript.js (listed in this script tag's
      data-then attribute), because those scripts attach their behaviour (filtering, slideshows,
      card reveal) to whatever is on the page when they run.
   3. Until then the page shows grey loading shapes. If /api is slow, down or not set up they are replaced by
      a short message with a Retry button, and the other scripts still load.
   All database text is added with textContent / setAttribute, never as HTML, so it cannot inject markup.
   ========================================================== */
(() => {
  // Tells the inline fallback in the page that the scripts loaded
  document.documentElement.classList.add('js-ready');

  const FETCH_TIMEOUT_MS = 8000;   // if /api hasn't answered by then, show the "could not load" message
  const THEN = (document.currentScript?.dataset.then || '').split(/\s+/).filter(Boolean);

  /* ---------- Helpers ---------- */

  // el('div', { class: 'x', text: 'Hi' }, child, child): builds an element without using innerHTML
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

  // Only accept a full https:// address, or a plain relative path on this site. Anything else
  // (javascript:, data:, odd characters) is dropped and the placeholder is shown instead.
  const safeImage = path => {
    if (!path) return null;
    if (/^https:\/\/[^\s"'()<>]+$/i.test(path)) return path;
    if (/^[\w\-./]+$/.test(path) && !path.includes('..')) return '/' + path.replace(/^\/+/, '');
    return null;
  };

  const safeLink = url => (url && /^https:\/\/[^\s"'()<>]+$/i.test(url)) ? url : null;

  // GET /api/<path> -> parsed JSON, null when the server says 404, throws on any other failure.
  // The Worker answers from the saved copy of the content (Azure Blob storage) through its own edge cache.
  const getJson = async path => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`/api${path}`, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`API answered ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  };

  /* ---------- Landing page: skill pills and project cards ---------- */

  const MAX_CARD_TAGS = 3;
  const MAX_CARD_TAGS_PHONE = 2;   // indexstyles.css hides the third tag at 600px and narrower

  // "+2" after the tags. A card holds one count for wide screens and one for phones, and the CSS shows the right one.
  const moreTags = (count, className) => count > 0
    ? el('li', { class: `card__extra ${className}` },
        el('span', { 'aria-hidden': 'true', text: `+${count}` }),
        el('span', { class: 'visually-hidden', text: `and ${count} more` }))
    : null;

  // A cover picture, or a plain grey block when there isn't one (or it fails to load)
  const cover = (project, className, eager) => {
    const label = project.coverAlt || `${project.title} screenshot`;
    const blank = () => el('div', { class: `${className} is-empty`, role: 'img', 'aria-label': label });
    const src = safeImage(project.coverImagePath);
    if (!src) return blank();
    const img = el('img', {
      class: className, src, alt: label, width: 1600, height: 1000, decoding: 'async', loading: eager ? 'eager' : 'lazy'
    });
    img.addEventListener('error', () => img.replaceWith(blank()));
    return img;
  };

  // featured: the wide card (first on the landing page, and "Next project" on a project page)
  const card = (project, { featured = false, eager = false } = {}) => {
    // The card shows 3 technologies, but the skill filter (indexscript.js, section 5) needs all of them
    const all = project.technologies.map(({ key, label }) => ({ key, label }));
    return el('article', { class: featured ? 'card card--featured' : 'card', 'data-technologies': JSON.stringify(all) },
      cover(project, 'card__image', eager),
      el('div', { class: 'card__body' },
        el('h3', {}, el('a', {
          class: 'card__link',
          href: `projects.html?project=${encodeURIComponent(project.slug)}`,
          text: project.title
        })),
        el('p', { text: project.shortDescription }),
        el('div', { class: 'card__foot' },
          el('ul', { class: 'card__tags', 'aria-label': 'Technologies used' },
            all.slice(0, MAX_CARD_TAGS).map(t => el('li', { 'data-tech': t.key, text: t.label })),
            moreTags(all.length - MAX_CARD_TAGS, 'card__extra--wide'),
            moreTags(all.length - MAX_CARD_TAGS_PHONE, 'card__extra--phone')),
          el('p', { class: 'card__cta', 'aria-hidden': 'true' }, 'View project ', el('span', { text: '→' }))))
    );
  };

  // "Could not load" message. Retry reloads the page, because the other scripts attach to its content only once.
  const loadError = (tag, title) => {
    const retry = el('button', { type: 'button', class: 'btn btn--primary', text: 'Retry' });
    retry.addEventListener('click', () => window.location.reload());
    return el('div', { class: 'load-error', role: 'alert' },
      el(tag, { text: title }),
      el('p', {}, 'Please try again in a moment, or email me at ',
        el('a', { href: 'mailto:glur.studios@gmail.com', text: 'glur.studios@gmail.com' }), '.'),
      retry);
  };

  const renderHome = async () => {
    const [technologies, projects] = await Promise.all([getJson('/technologies'), getJson('/projects')]);
    if (!Array.isArray(technologies) || !Array.isArray(projects)) throw new Error('Unexpected API response');

    // A skill that no project uses would be a filter with no results, so it gets no pill
    const used = new Set(projects.flatMap(p => p.technologies.map(t => t.key)));
    document.querySelector('.pills').replaceChildren(
      ...technologies.filter(t => used.has(t.key)).map(t => el('li', {},
        el('button', { type: 'button', class: 'pill', 'aria-pressed': 'false', 'data-tech': t.key, text: t.label }))));

    document.querySelector('.cards').replaceChildren(
      ...(projects.length
        ? projects.map((p, i) => card(p, { featured: i === 0, eager: i === 0 }))
        : [el('p', { text: 'Projects are coming soon.' })]));
  };

  /* ---------- Project page: one project, built from /api/projects/<slug> ---------- */

  // Outline of a document, for the "See version history" button. It uses the btn__mail class so it tilts in
  // exactly like the envelope on "Get in touch" (indexstyles.css, section 5).
  const documentIcon = () => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const attrs = {
      class: 'btn__mail', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true', focusable: 'false'
    };
    Object.entries(attrs).forEach(([key, value]) => svg.setAttribute(key, value));
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6');
    svg.append(path);
    return svg;
  };

  const arrow = (dir, symbol, label) =>
    el('button', { type: 'button', class: 'arrow', 'data-dir': dir, 'aria-label': label, text: symbol });

  // One picture: a real <img> when the project has one, otherwise the grey placeholder block
  const picture = (slide, index, isProcess) => {
    const blank = () => el('div', {
      class: `slide__image ph ph--${isProcess && index === 0 ? 'wf' : String(2 + (index % 4))}`,
      role: 'img',
      'aria-label': `Placeholder picture for ${slide.stageLabel}`
    }, el('span', { class: 'ph__label', text: 'Picture coming soon' }));
    const src = safeImage(slide.imagePath);
    if (!src) return blank();
    // draggable=false: otherwise a sideways mouse drag picks the picture up instead of changing slides
    const img = el('img', {
      class: 'slide__image', src, alt: slide.imageAlt || '', draggable: 'false', loading: index === 0 ? 'eager' : 'lazy'
    });
    img.addEventListener('error', () => img.replaceWith(blank()));   // a missing file shows the placeholder too
    return img;
  };

  // The picture and its caption sit side by side; the arrows sit under the caption (projectsstyles.css, section 4)
  const slideshow = (show, ariaLabel, stepsLabel) => {
    const isProcess = show.kind === 'Process';
    const total = show.slides.length;
    return el('div', { class: 'slideshow', 'data-slideshow': true },
      el('div', { class: 'slideshow__stage' },
       el('div', {
        class: 'slideshow__viewport', tabindex: '0', role: 'region',
        'aria-roledescription': 'carousel', 'aria-label': ariaLabel
      },
        el('div', { class: 'slideshow__track' },
          show.slides.map((slide, i) => el('div', {
            class: 'slide', role: 'group', 'aria-roledescription': 'slide',
            'aria-label': `${i + 1} of ${total}: ${slide.stageLabel}`
          },
            picture(slide, i, isProcess),
            el('div', { class: 'slide__caption' },
              el('p', { class: 'slide__stage', text: slide.stageLabel }),
              el('h3', { text: slide.title }),
              el('p', { text: slide.caption })))))),
       el('div', { class: 'slideshow__nav' },
          arrow(-1, '←', 'Previous picture'),
          el('p', { class: 'slideshow__count', 'aria-live': 'polite', text: `1 / ${total}` }),
          arrow(1, '→', 'Next picture'))),
      el('ol', { class: 'steps', 'aria-label': stepsLabel },
        show.slides.map((slide, i) => el('li', {},
          el('button', {
            type: 'button', class: 'step', 'data-slide': i,
            'aria-current': i === 0 ? 'true' : null, text: slide.stageLabel
          })))));
  };

  /* Feedback and Improved notes with the same heading (ignoring capitals and spaces) become one
     problem-and-fix row. Notes without a partner follow, each in its own box. */
  const problemsAndFixes = notes => {
    const nameOf = note => note.heading.trim().toLowerCase();
    const problems = notes.filter(n => n.kind === 'Feedback');
    const fixes = notes.filter(n => n.kind === 'Improved');
    if (!problems.length && !fixes.length) return null;

    const spare = [...fixes];
    const pairs = [];
    const alone = [];
    problems.forEach(problem => {
      const i = spare.findIndex(fix => nameOf(fix) === nameOf(problem));
      if (i === -1) alone.push(problem);
      else pairs.push([problem, spare.splice(i, 1)[0]]);
    });

    const part = (note, label) => el('div', { class: `fix__part fix__part--${note.kind === 'Feedback' ? 'problem' : 'fix'}` },
      el('p', { class: 'fix__label', text: label }),
      el('p', { class: 'fix__text', text: note.body }));
    const title = !fixes.length ? 'Feedback' : !problems.length ? 'What improved' : 'Problems and fixes';

    return el('section', { class: 'project__part' },
      el('p', { class: 'label', 'aria-hidden': 'true', text: '// feedback' }),
      el('h2', { class: 'heading', text: title }),
      el('ul', { class: 'fixes' },
        pairs.map(([problem, fix]) => el('li', { class: 'fix fix--pair' },
          el('h3', { text: problem.heading }), part(problem, 'Problem'), part(fix, 'Fix'))),
        // An odd one out at the end takes the full row, so there is no gap beside it
        [...alone, ...spare].map((note, i, all) => el('li', { class: i === all.length - 1 && i % 2 === 0 ? 'fix fix--wide' : 'fix' },
          el('h3', { text: note.heading }), part(note, note.kind === 'Feedback' ? 'Problem' : 'Improvement')))));
  };

  /* ---------- Shorter on phones ----------
     At 600px and narrower the project page shows less at first: 4 lines of the description, 2 highlights and the 3
     newest milestones, each with a button for the rest. The CSS does the hiding (projectsstyles.css, section 10), so
     wider screens always show everything and turning the phone needs no script. */
  const PHONE_HIGHLIGHTS = 2;
  const PHONE_MILESTONES = 3;

  // A button that opens and closes `box` (class is-open). revealed() lists what it brings into view.
  const foldButton = (box, more, less, revealed = () => []) => {
    const label = el('span', { text: more });
    const button = el('button', { type: 'button', class: 'show-more', 'aria-expanded': 'false' }, label);
    button.addEventListener('click', event => {
      const y = window.scrollY;
      const open = box.classList.toggle('is-open');
      button.setAttribute('aria-expanded', String(open));
      label.textContent = open ? less : more;
      if (open) {
        window.scrollTo({ top: y, behavior: 'instant' });           // the new content starts where the button was
        const first = revealed()[0];
        if (event.detail === 0 && first) {                          // keyboard: carry on reading from the new content
          first.setAttribute('tabindex', '-1');
          first.focus({ preventScroll: true });
        }
      } else {
        const { top, bottom } = button.getBoundingClientRect();     // closing must not leave the visitor further down the page
        if (top < 80 || bottom > window.innerHeight) button.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    });
    return button;
  };

  // "Read more" shows only while the description really is cut off
  const summaryPart = value => {
    const summary = el('p', { class: 'project__summary', text: value });
    const box = el('div', { class: 'project__about' }, summary);
    const button = foldButton(box, 'Read more', 'Read less');
    button.hidden = true;
    const measure = () => {
      if (!box.classList.contains('is-open')) button.hidden = summary.scrollHeight <= summary.clientHeight + 1;
    };
    new ResizeObserver(measure).observe(summary);
    document.fonts?.ready.then(measure);
    box.append(button);
    return box;
  };

  /* ---------- Highlights and timeline (only for projects whose highlights are published in the admin app) ---------- */

  const text = value => (typeof value === 'string' ? value.trim() : '');
  const versionName = version => (text(version) ? `v${text(version)}` : '');

  // One picture of a highlight, under its label. The button covers the picture; projectsscript.js makes it open the
  // enlarged view with data-full (the whole screen, or the same picture when there is no larger one).
  const shot = (side, label, path, fullPath, alt, onMissing) => {
    const src = safeImage(path);
    if (!src) return null;
    const img = el('img', { class: 'shot__image', src, alt: alt || '', width: 1600, height: 1000, decoding: 'async', loading: 'lazy' });
    const figure = el('figure', { class: `shot shot--${side}`, 'data-label': label },
      el('figcaption', { class: 'shot__label', text: label }),
      img,
      el('button', { type: 'button', class: 'shot__enlarge', 'data-full': safeImage(fullPath) || src, 'aria-label': `Enlarge picture: ${label}` }));
    img.addEventListener('error', () => { figure.remove(); onMissing(); });
    return figure;
  };

  // Phones show one picture of a pair at a time, starting with After. These buttons choose which.
  const shotSwitch = (box, h) => {
    const buttons = [['before', 'Before', h.beforeVersion], ['after', 'After', h.version]].map(([side, word, version]) => {
      const button = el('button', { type: 'button', 'data-side': side, 'aria-pressed': String(side === 'after') },
        word, versionName(version) ? el('span', { text: ` ${versionName(version)}` }) : null);
      button.addEventListener('click', () => {
        box.dataset.show = side;
        buttons.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      });
      return button;
    });
    box.dataset.show = 'after';
    return el('div', { class: 'shots__switch', role: 'group', 'aria-label': 'Picture shown' }, buttons);
  };

  // The Before and After pair, or a single picture. Null when there is none: the card then works as text.
  const shots = (h, onSingle) => {
    const box = el('div', { class: 'shots' });
    const paired = !!safeImage(h.beforeImagePath);
    // A picture that will not load is taken away. Before means nothing without After, so then both go.
    const check = () => {
      if (!box.querySelector('.shot--after')) box.remove();
      else if (!box.querySelector('.shot--before')) {
        box.classList.add('shots--one');
        box.querySelector('.shots__switch')?.remove();
        delete box.dataset.show;
        onSingle();
      }
    };
    const after = shot('after', `${paired ? 'After' : 'New in'} ${versionName(h.version)}`.trim(), h.imagePath, h.imageFullPath, h.imageAlt, check);
    if (!after) return null;
    const before = shot('before', `Before ${versionName(h.beforeVersion)}`.trim(), h.beforeImagePath, h.beforeImageFullPath, h.beforeImageAlt, check);
    if (before) {
      box.append(shotSwitch(box, h));
      // Fetched once After is in, so that switching to it on a phone is instant
      after.querySelector('img').addEventListener('load', () => { before.querySelector('img').loading = 'eager'; }, { once: true });
    }
    box.append(...[before, after].filter(Boolean));
    if (h.sampleData) box.append(el('p', { class: 'shots__note', text: 'Sample data' }));
    check();
    return box;
  };

  // The first highlight is the lead: full width with a larger title. The rest go two to a row, and an odd one out at
  // the end takes the full row, so there is no gap beside it.
  const highlightCard = (h, i, all) => {
    const lead = i === 0;
    const wide = lead || (i === all.length - 1 && i % 2 === 1);
    const part = (label, body, kind) => text(body)
      ? el('div', { class: `fix__part fix__part--${kind}` },
          el('p', { class: 'fix__label', text: label }),
          el('p', { class: 'fix__text', text: text(body) }))
      : null;
    const link = safeLink(h.linkUrl);
    const skills = (Array.isArray(h.skills) ? h.skills : []).filter(text);
    const card = el('article', { class: `highlight${wide ? ' highlight--wide' : ''}${lead ? ' highlight--lead' : ''}` });
    card.append(...[
      shots(h, () => card.classList.add('highlight--one')),
      el('div', { class: 'highlight__body' },
        text(h.area) ? el('p', { class: 'slide__stage', text: text(h.area) }) : null,
        el('h3', { text: text(h.title) }),
        el('div', { class: 'highlight__text' },
          part('Problem', h.problem, 'problem'), part('Fix', h.fix, 'fix'), part('Result', h.result, 'result')),
        el('div', { class: 'highlight__foot' },
          skills.length ? el('ul', { class: 'card__tags', 'aria-label': 'Skills used' }, skills.map(s => el('li', { text: s }))) : null,
          link
            ? el('a', { class: 'highlight__link', href: link, target: '_blank', rel: 'noopener noreferrer' },
                `${versionName(h.version)} on GitHub `.trimStart(), el('span', { 'aria-hidden': 'true', text: '↗' }),
                el('span', { class: 'visually-hidden', text: ' (opens in a new tab)' }))
            : versionName(h.version) ? el('p', { class: 'highlight__version', text: versionName(h.version) }) : null))
    ].filter(Boolean));
    return card;
  };

  const highlightsPart = list => {
    const cards = list.map(highlightCard);
    const part = el('section', { class: 'project__part highlights-part' },
      el('p', { class: 'label', 'aria-hidden': 'true', text: '// highlights' }),
      el('h2', { class: 'heading', text: 'What changed and why' }),
      el('div', { class: 'highlights' }, cards));
    const rest = cards.slice(PHONE_HIGHLIGHTS);
    if (rest.length) {
      part.append(foldButton(part, `Show ${rest.length} more highlight${rest.length === 1 ? '' : 's'}`, 'Show fewer', () => rest));
    }
    return part;
  };

  // "2026-10-19" -> "19 Oct 2026", read as a plain date so that no time zone can move it by a day
  const shortDate = iso => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };

  // Oldest first, in the order the admin app saved them. Version numbers open the version history page at that version.
  const timelinePart = (milestones, slug, hasHistory) => {
    if (!milestones.length) return null;
    const rows = milestones.map(m => el('li', {},
      hasHistory && text(m.version)
        ? el('a', {
            class: 'history__version', target: '_blank', rel: 'noopener', text: versionName(m.version),
            href: `changelog.html?project=${encodeURIComponent(slug)}&version=${encodeURIComponent(text(m.version))}`,
            'aria-label': `${versionName(m.version)}, see what changed (opens in a new tab)`
          })
        : el('span', { class: 'history__version', text: versionName(m.version) }),
      el('time', { datetime: m.date, text: shortDate(m.date) }),
      el('p', { text: text(m.text) })));
    const older = rows.slice(0, -PHONE_MILESTONES);
    const box = el('div', { class: 'history' },
      el('div', { class: 'history__bar', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), el('span', { text: 'history.log' })));
    // The button sits above the list, because that is where the older versions appear
    if (older.length) box.append(foldButton(box, 'Show full timeline', 'Show fewer', () => older));
    box.append(el('ol', { class: 'history__list' }, rows));
    return el('section', { class: 'project__part' },
      el('p', { class: 'label', 'aria-hidden': 'true', text: '// timeline' }),
      el('h2', { class: 'heading', text: 'How it got here' }),
      box);
  };

  /* ---------- Code map (codemap.js), above the highlights ----------
     Only for projects with published highlights, and only when DevAssist has published a map for them. The map file is
     asked for together with the project, but never holds the page up for long: a grey shape of the same size keeps the
     place of one that comes later, so nothing below it moves. A project without a map gets no section; a map that fails
     to load gets a message with a Retry button. */
  const MAP_WAIT_MS = 300;

  const codeMapPart = () => el('section', { class: 'project__part codemap' },
    el('p', { class: 'label', 'aria-hidden': 'true', text: '// code map' }),
    el('h2', { class: 'heading', text: 'How it fits together' }),
    el('div', { class: 'map-wait skeleton', 'aria-hidden': 'true' }));

  // Resolves to a function that builds the map in a section, or null when the project has none
  const requestCodeMap = async slug => {
    const map = await getJson(`/codemap/${encodeURIComponent(slug)}`);
    if (!map) return null;
    const { mountCodeMap } = await import('./codemap.js');
    return part => mountCodeMap(part, map, { el, shortDate });
  };

  const codeMapFailed = (part, slug) => {
    const retry = el('button', { type: 'button', class: 'btn btn--primary', text: 'Retry' });
    const message = el('div', { class: 'load-error', role: 'alert' },
      el('h3', { text: 'The code map could not load' }),
      el('p', { text: 'The rest of the page is not affected. Please try again in a moment.' }),
      retry);
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        const fill = await requestCodeMap(slug);
        if (!fill) { part.remove(); return; }
        fill(part);
        message.remove();
      } catch {
        retry.disabled = false;
      }
    });
    part.append(message);
  };

  const addCodeMap = async (part, slug, request) => {
    const show = async () => {
      const shape = part.querySelector('.map-wait');
      try {
        const fill = await request;
        if (!fill) { part.remove(); return; }
        fill(part);
      } catch (err) {
        console.warn('Code map could not load:', err.message);
        codeMapFailed(part, slug);
      }
      shape.remove();
    };
    await Promise.race([show(), new Promise(done => setTimeout(done, MAP_WAIT_MS))]);
  };

  const facts = project => {
    const rows = [['Role', project.role], ['Timeframe', project.timeframe], ['Tools', project.tools]]
      .filter(([, value]) => value);
    // Tools repeats the technology tags above it, so phones leave it out (unless it is all there is)
    const repeats = term => term === 'Tools' && rows.length > 1 && project.technologies.length > 0;
    return rows.length
      ? el('dl', { class: 'facts' }, rows.map(([term, value]) => el('div', { class: repeats(term) ? 'facts__tools' : null }, el('dt', { text: term }), el('dd', { text: value }))))
      : null;
  };

  const projectSection = project => {
    const id = `project-${project.slug}`;
    const processShow = project.slideshows.find(s => s.kind === 'Process' && s.slides.length);
    const improveShow = project.slideshows.find(s => s.kind === 'Improvement' && s.slides.length);
    const highlights = Array.isArray(project.highlights) ? project.highlights : [];
    const milestones = Array.isArray(project.milestones) ? project.milestones : [];

    const showPart = (show, label, ariaLabel, stepsLabel) => show
      ? el('section', { class: 'project__part' },
          el('p', { class: 'label', 'aria-hidden': 'true', text: label }),
          el('h2', { class: 'heading', text: show.heading }),
          slideshow(show, ariaLabel, stepsLabel))
      : null;

    const liveUrl = safeLink(project.liveSiteUrl);
    // Version history: an internal page of this site (changelog.html), shown only when the project has a
    // changelogUrl (its changelog container). The page asks the Worker for the files, so the address is not used here.
    const changelogUrl = safeLink(project.changelogUrl);
    const actions = (liveUrl || changelogUrl)
      ? el('div', { class: 'project__actions' },
          liveUrl ? el('a', {
            class: 'btn btn--primary btn--external', href: liveUrl, target: '_blank',
            rel: 'noopener noreferrer', 'aria-label': 'Go to live site (opens in a new tab)', text: 'Go to live site'
          }) : null,
          changelogUrl ? el('a', {
            class: 'btn btn--secondary btn--mail', href: `changelog.html?project=${encodeURIComponent(project.slug)}`, target: '_blank',
            rel: 'noopener', 'aria-label': 'See version history (opens in a new tab)', text: 'See version history'
          }, documentIcon()) : null)
      : null;

    return el('section', {
      class: 'project container', id, 'data-project': project.slug,
      'data-title': project.title, 'aria-labelledby': `${id}-title`
    },
      el('div', { class: 'project__top' },
        el('div', { class: 'project__head' },
          el('p', { class: 'hero__tagline', text: 'Project' }),
          el('h1', { id: `${id}-title`, text: project.title }),
          summaryPart(project.summary || project.shortDescription),
          el('ul', { class: 'card__tags', 'aria-label': 'Technologies used' },
            project.technologies.map(t => el('li', { 'data-tech': t.key, text: t.label }))),
          actions),
        project.coverImagePath ? cover(project, 'project__cover', true) : null),
      facts(project),
      // Published highlights and the timeline replace the improvements slideshow and the problems and fixes.
      // A project without highlights keeps the older layout.
      ...(highlights.length
        ? [codeMapPart(), highlightsPart(highlights), timelinePart(milestones, project.slug, !!changelogUrl)]
        : []),
      showPart(processShow, '// process', `${project.title} design process`, 'Stages of the design process'),
      ...(highlights.length
        ? []
        : [showPart(improveShow, '// improvements', `${project.title} improvements`, 'Versions of the project'),
           problemsAndFixes(project.notes)]));
  };

  // The project after this one in the admin app's order, going back to the first after the last
  const nextProject = (list, slug) => {
    const i = Array.isArray(list) ? list.findIndex(p => p.slug === slug) : -1;
    if (i === -1 || list.length < 2) return null;
    return el('section', { class: 'next-project container', 'aria-labelledby': 'next-project-title' },
      el('p', { class: 'label', 'aria-hidden': 'true', text: '// more work' }),
      el('h2', { class: 'heading', id: 'next-project-title', text: 'Next project' }),
      card(list[(i + 1) % list.length], { featured: true }));
  };

  const notFound = () => el('section', { class: 'project container', 'data-project': 'not-found', 'data-title': 'Project not found' },
    el('div', { class: 'project__head' },
      el('h1', { text: 'Project not found' }),
      el('p', {}, 'That project does not exist (or is not published yet). ',
        el('a', { href: 'index.html#work', text: 'Back to my work' }), '.')));

  // Puts sections where the loading shapes were, above the contact prompt
  const showProject = (title, ...sections) => {
    document.querySelectorAll('.project').forEach(section => section.remove());
    document.querySelector('.next').before(...sections.filter(Boolean));
    if (title) document.title = `${title} | GLUR Solutions`;
  };

  const renderProject = async () => {
    const slug = new URLSearchParams(window.location.search).get('project');
    // The list is only needed for "Next project" (and when no project is named), so a failure here is not fatal
    const listRequest = getJson('/projects').catch(() => null);
    let project = null;
    const mapRequest = slug ? requestCodeMap(slug) : null;
    mapRequest?.catch(() => {});                       // looked at later, and only if the project shows its map

    if (slug) {
      project = await getJson(`/projects/${encodeURIComponent(slug)}`);
      // Old links used ?project=one; the database slug is project-one
      if (!project && !slug.startsWith('project-')) project = await getJson(`/projects/${encodeURIComponent(`project-${slug}`)}`);
    } else {
      const list = await listRequest;
      if (!Array.isArray(list)) throw new Error('Unexpected API response');
      if (list.length) project = await getJson(`/projects/${encodeURIComponent(list[0].slug)}`);
    }

    if (!project) { showProject('Project not found', notFound()); return; }
    const section = projectSection(project);            // built first, so bad data shows the error message instead
    const mapPart = section.querySelector('.codemap');
    if (mapPart) {
      await addCodeMap(mapPart, project.slug, project.slug === slug ? mapRequest : requestCodeMap(project.slug));
    }
    showProject(project.title, section, nextProject(await listRequest, project.slug));
  };

  /* ---------- Go: render, then load the scripts that attach behaviour ---------- */

  const loadScripts = list => list.reduce((chain, src) => chain.then(() => new Promise(done => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = done;
    // Without indexscript.js nothing would reveal the cards, so switch the scroll-in styles off
    script.onerror = () => { document.documentElement.classList.remove('js'); done(); };
    document.body.append(script);
  })), Promise.resolve());

  (async () => {
    const cards = document.querySelector('.cards');
    try {
      if (cards) await renderHome();
      else await renderProject();
    } catch (err) {
      console.warn('Content could not load:', err.message);
      if (cards) cards.replaceChildren(loadError('h3', 'Projects could not load'));
      else showProject('Project unavailable', el('section', { class: 'project container' }, loadError('h1', 'This project could not load')));
    }
    await loadScripts(THEN);
  })();
})();
