/* ==========================================================
   3D code map of a project page – JavaScript (everything except the 3D drawing)
   content.js loads this file when a project has a map, and hands it the map that DevAssist published:
   { version, commit, repository, folders, files, links }. See "Code map" in the README.
   Sections:
   1. Reading the map        2. Still picture (phones and tablets)     3. Details panel
   4. List view              5. Search                                 6. Languages, zoom and full screen
   7. Loading the 3D scene (codemapscene.js and Three.js), only when the map is near the screen or opened
   Without WebGL the list view takes over. It holds the same files and links, and works by keyboard.
   All names come from the map file and are added as text, never as HTML.
   ========================================================== */

const LANGUAGES = {
  csharp: { name: 'C#', colour: '#a893d6' },
  razor:  { name: 'Razor', colour: '#d08fb5' },
  js:     { name: 'JavaScript', colour: '#d9c26a' },
  python: { name: 'Python', colour: '#74a9d8' },
  html:   { name: 'HTML', colour: '#d98c6a' },
  css:    { name: 'CSS', colour: '#6cc4bd' },
  sql:    { name: 'SQL', colour: '#9fb0bf' }
};
const OTHER = { name: 'Other', colour: '#a9b2ad' };
const LINK_WORDS = { import: 'imports', inherit: 'builds on', page: 'links to', reference: 'mentions', manual: 'works with' };
const MAX_RESULTS = 8;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const tapToOpen = window.matchMedia('(max-width: 600px), (pointer: coarse)');   // dragging the map here would block scrolling

const icon = inner => {
  const box = document.createElement('template');
  box.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  return box.content.firstChild;
};
const ICONS = {
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5"/>'
};

/* ---------- 1. Reading the map ---------- */
// Checks the parts the page relies on, and adds what it needs to know about each file. Throws when the file is unusable.
function readMap(map) {
  const isPoint = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  const ok = map && map.schema === 1 && [map.folders, map.files, map.links].every(Array.isArray) && map.files.length
    && map.folders.every(f => isPoint(f.pos) && Number.isFinite(f.radius))
    && map.files.every(f => isPoint(f.pos) && typeof f.path === 'string' && map.folders[f.folder])
    && map.links.every(l => map.files[l.from] && map.files[l.to]);
  if (!ok) throw new Error('unexpected code map format');

  const files = map.files.map((f, id) => ({
    ...f, id, name: f.path.split('/').pop(), items: Array.isArray(f.items) ? f.items : [],
    language: LANGUAGES[f.lang] || OTHER, uses: [], usedBy: []
  }));
  const pairs = new Map();                                        // one line for each pair of files
  for (const link of map.links) {
    files[link.from].uses.push({ file: files[link.to], link });
    files[link.to].usedBy.push({ file: files[link.from], link });
    const key = [link.from, link.to].sort((a, b) => a - b).join();
    if (!pairs.has(key)) pairs.set(key, { from: link.from, to: link.to });
  }
  for (const f of files) f.degree = f.uses.length + f.usedBy.length;

  const isRepo = /^[\w.-]+\/[\w.-]+$/.test(map.repository || '') && /^[0-9a-f]{7,40}$/.test(map.commit || '');
  return {
    files, folders: map.folders, pairs: [...pairs.values()],
    languages: [...new Set(files.map(f => f.language))],
    source: isRepo ? file => `https://github.com/${map.repository}/blob/${map.commit}/${file.path.split('/').map(encodeURIComponent).join('/')}` : null
  };
}

/* ---------- 2. Still picture ----------
   Shown instead of the live map on phones and tablets. A plain 2D drawing, so nothing has to be downloaded for it. */
function drawStill(canvas, model) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const g = canvas.getContext('2d');
  g.scale(ratio, ratio);
  const spot = ([x, y, z]) => {
    const a = x * Math.cos(0.5) + z * Math.sin(0.5), b = z * Math.cos(0.5) - x * Math.sin(0.5);
    const c = y * Math.cos(0.3) - b * Math.sin(0.3), depth = y * Math.sin(0.3) + b * Math.cos(0.3);
    const k = Math.min(width, height) / 205 * (320 / (320 + depth));
    return { x: width / 2 + a * k, y: height / 2 - c * k, k, depth };
  };
  for (const f of model.folders) {
    const p = spot(f.pos), r = f.radius * p.k * 1.3;
    const haze = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    haze.addColorStop(0, 'rgba(127, 184, 150, 0.2)');
    haze.addColorStop(1, 'rgba(127, 184, 150, 0)');
    g.fillStyle = haze;
    g.fillRect(p.x - r, p.y - r, r * 2, r * 2);
  }
  const spots = model.files.map(f => ({ ...spot(f.pos), f }));
  g.strokeStyle = 'rgba(169, 178, 173, 0.28)';
  for (const { from, to } of model.pairs) { g.beginPath(); g.moveTo(spots[from].x, spots[from].y); g.lineTo(spots[to].x, spots[to].y); g.stroke(); }
  for (const s of spots.sort((a, b) => b.depth - a.depth)) {
    g.fillStyle = s.f.language.colour;
    g.beginPath(); g.arc(s.x, s.y, Math.max(2, (1.4 + Math.sqrt(s.f.degree) * 0.6) * s.k), 0, 7); g.fill();
  }
}

/* ---------- The map ---------- */
export function mountCodeMap(section, map, { el, shortDate }) {
  const model = readMap(map);
  let scene = null, loading = null, selected = null, opener = null, asList = false, no3d = false;
  const filter = new Set();

  const button = (name, label, extra = {}) => el('button', { type: 'button', class: 'map__btn', 'aria-label': label, title: label, ...extra }, icon(ICONS[name]));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const summary = `${plural(model.files.length, 'file')} in ${plural(model.folders.length, 'folder')}, with ${plural(model.pairs.length, 'link')} between them`;

  /* Frame: a small window like the timeline above it */
  const search = el('input', {
    class: 'map__search', type: 'text', placeholder: 'Find a file', 'aria-label': 'Find a file, class or function', autocomplete: 'off', spellcheck: 'false',
    role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': 'map-results'
  });
  const results = el('ul', { class: 'map__results', id: 'map-results', role: 'listbox', 'aria-label': 'Matches', hidden: true });
  const listBtn = button('list', 'View as list', { 'aria-pressed': 'false' });
  const fullBtn = button('full', 'Full screen');
  const canvasBox = el('div', { class: 'map__canvas' });
  const labels = el('div', { class: 'map__labels', 'aria-hidden': 'true' });
  const hint = el('p', { class: 'map__hint', 'aria-hidden': 'true' });
  const wait = el('div', { class: 'map__wait skeleton', 'aria-hidden': 'true' });
  const view = el('div', { class: 'map__view', role: 'group', 'aria-label': `3D map: ${summary}. “View as list” shows the same as text.` }, canvasBox, labels, hint, wait);
  const list = el('div', { class: 'map__list', hidden: true });
  const panel = el('aside', { class: 'map__panel', 'aria-label': 'File details', hidden: true });
  const zoomIn = button('plus', 'Zoom in'), zoomOut = button('minus', 'Zoom out'), reset = button('reset', 'Reset the view');
  const zoom = el('div', { class: 'map__zoom' }, zoomIn, zoomOut, reset);
  const legend = el('ul', { class: 'map__legend', 'aria-label': 'Show only these languages' }, model.languages.map(language => {
    const dot = el('i', { 'aria-hidden': 'true' });
    dot.style.background = language.colour;
    const b = el('button', { type: 'button', 'aria-pressed': 'false' }, dot, language.name);
    b.addEventListener('click', () => {
      if (!filter.delete(language)) filter.add(language);
      b.setAttribute('aria-pressed', String(filter.has(language)));
      applyFilter();
    });
    return el('li', {}, b);
  }));
  const version = [map.version ? `v${map.version}` : '', shortDate(map.generated)].filter(Boolean).join(', ');
  const status = el('p', { class: 'visually-hidden', role: 'status' });
  const frame = el('div', { class: 'map' },
    el('div', { class: 'map__bar' },
      el('i', { 'aria-hidden': 'true' }), el('i', { 'aria-hidden': 'true' }), el('i', { 'aria-hidden': 'true' }),
      el('span', { class: 'map__name', 'aria-hidden': 'true', text: 'project.map' }),
      el('div', { class: 'map__find' }, search, results), listBtn, fullBtn),
    el('div', { class: 'map__body' }, view, list, panel),
    el('div', { class: 'map__foot' }, legend, version ? el('p', { class: 'map__version', text: version }) : null, zoom),
    status);

  /* ---------- 3. Details panel ---------- */
  const fileButton = (file, note) => {
    const dot = el('i', { 'aria-hidden': 'true' });
    dot.style.background = file.language.colour;
    const b = el('button', { type: 'button', class: 'map__file', title: file.path }, dot, el('span', {}, file.name, note ? el('small', { text: note }) : null));
    b.addEventListener('click', () => select(file, { moveFocus: true }));
    return b;
  };
  const group = (title, rows) => rows.length ? [el('h4', { text: `${title} (${rows.length})` }), el('ul', {}, rows.map(r => el('li', {}, r)))] : [];
  const noteOf = link => link.label || LINK_WORDS[link.kind] || '';

  const fillPanel = file => {
    const close = button('close', 'Close details');
    close.addEventListener('click', () => select(null));
    const items = file.items.map(item => {
      const name = [el('em', { text: item.kind }), ' ', item.name];
      return item.members && item.members.length
        ? el('details', {}, el('summary', {}, name, el('small', { text: ` ${plural(item.members.length, 'method')}` })), el('ul', {}, item.members.map(m => el('li', { text: m.name }))))
        : el('span', {}, name);
    });
    panel.replaceChildren(
      close,
      el('h3', { tabindex: '-1', text: file.name }),
      el('p', { class: 'map__path', text: file.path }),
      el('p', { class: 'map__facts', text: `${file.language.name}, ${plural(file.lines || 0, 'line')}` }),
      ...(model.source ? [el('a', { class: 'map__source', href: model.source(file), target: '_blank', rel: 'noopener noreferrer' },
        'View on GitHub ', el('span', { 'aria-hidden': 'true', text: '↗' }), el('span', { class: 'visually-hidden', text: ' (opens in a new tab)' }))] : []),
      ...group('Contains', items),
      ...group('Uses', file.uses.map(({ file: f, link }) => fileButton(f, noteOf(link)))),
      ...group('Used by', file.usedBy.map(({ file: f, link }) => fileButton(f, link.label || ''))));
    panel.scrollTop = 0;
  };

  // moveFocus: the choice came from a button or the search, so the keyboard goes to the details, and back when they close
  const select = (file, { moveFocus = false } = {}) => {
    if (moveFocus && !panel.contains(document.activeElement)) opener = document.activeElement;
    const hadFocus = panel.contains(document.activeElement);
    selected = file;
    panel.hidden = !file;
    frame.classList.toggle('has-panel', !!file);
    if (file) fillPanel(file);
    list.querySelectorAll('[data-file]').forEach(b => {
      if (file && Number(b.dataset.file) === file.id) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    scene?.select(file ? file.id : -1);
    if (file && moveFocus) panel.querySelector('h3').focus({ preventScroll: !frame.closest('dialog') && !asList });
    else if (file) status.textContent = `${file.name} selected`;
    else if (hadFocus) (opener && opener.isConnected && opener.offsetParent ? opener : listBtn).focus({ preventScroll: true });
    if (!file) { opener = null; status.textContent = ''; }
  };
  frame.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !selected || event.defaultPrevented) return;
    event.preventDefault();                                       // Esc closes the details first, then full screen
    select(null);
  });

  /* ---------- 4. List view ---------- */
  const fillList = () => {
    const folders = model.folders.map((folder, i) => {
      const files = model.files.filter(f => f.folder === i && (!filter.size || filter.has(f.language)));
      return files.length ? el('details', { open: true },
        el('summary', {}, folder.path || folder.name, el('small', { text: ` ${plural(files.length, 'file')}` })),
        el('ul', {}, files.map(f => {
          const b = fileButton(f, plural(f.degree, 'link'));
          b.dataset.file = f.id;
          if (f === selected) b.setAttribute('aria-current', 'true');
          return el('li', {}, b);
        }))) : null;
    }).filter(Boolean);
    list.replaceChildren(...(no3d ? [el('p', { class: 'map__note', text: 'This browser can’t show the 3D map, so here are the same files as a list.' })] : []), ...folders);
  };
  const showList = on => {
    asList = on;
    if (on) fillList();
    list.hidden = !on;
    view.hidden = on;
    zoom.hidden = on;
    listBtn.setAttribute('aria-pressed', String(on));
  };
  listBtn.addEventListener('click', () => { showList(!asList); if (!asList) load(); });

  /* ---------- 5. Search ---------- */
  let matches = [], active = -1;
  const closeResults = () => {
    results.hidden = true;
    active = -1;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  };
  const markActive = i => {
    active = i;
    [...results.children].forEach((li, n) => { li.setAttribute('aria-selected', String(n === i)); if (n === i) li.scrollIntoView({ block: 'nearest' }); });
    if (i >= 0) search.setAttribute('aria-activedescendant', `map-result-${i}`);
  };
  const choose = i => {
    const match = matches[i];
    if (!match) return;
    search.value = '';
    closeResults();
    select(match.file, { moveFocus: true });
  };
  const find = () => {
    const wanted = search.value.trim().toLowerCase();
    if (!wanted) { closeResults(); return; }
    matches = model.files.map(file => {
      const at = file.name.toLowerCase().indexOf(wanted);
      if (at >= 0) return { file, rank: at === 0 ? 0 : 1 };
      const names = file.items.flatMap(item => [item, ...(item.members || [])]);
      const inside = names.find(n => String(n.name).toLowerCase().includes(wanted));
      if (inside) return { file, rank: 2, note: `contains ${inside.name}` };
      return file.path.toLowerCase().includes(wanted) ? { file, rank: 3, note: file.path } : null;
    }).filter(Boolean).sort((a, b) => a.rank - b.rank || b.file.degree - a.file.degree).slice(0, MAX_RESULTS);
    results.replaceChildren(...(matches.length
      ? matches.map((m, i) => {
          const li = el('li', { role: 'option', id: `map-result-${i}`, 'aria-selected': 'false' }, m.file.name, el('small', { text: m.note || m.file.path }));
          li.addEventListener('pointerdown', event => event.preventDefault());      // keeps the focus in the field until the click
          li.addEventListener('click', () => choose(i));
          return li;
        })
      : [el('li', { class: 'map__none', role: 'option', 'aria-disabled': 'true', text: 'Nothing found' })]));
    results.hidden = false;
    search.setAttribute('aria-expanded', 'true');
    markActive(matches.length ? 0 : -1);
  };
  search.addEventListener('input', find);
  search.addEventListener('focus', find);
  search.addEventListener('blur', closeResults);
  search.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (search.value || !results.hidden)) { event.preventDefault(); search.value = ''; closeResults(); }
    if (results.hidden || !matches.length) return;
    if (event.key === 'ArrowDown') markActive((active + 1) % matches.length);
    else if (event.key === 'ArrowUp') markActive((active - 1 + matches.length) % matches.length);
    else if (event.key === 'Enter') choose(active);
    else return;
    event.preventDefault();
  });

  /* ---------- 6. Languages, zoom and full screen ---------- */
  function applyFilter() {
    if (asList) fillList();
    scene?.filter(filter.size ? new Set(model.files.filter(f => filter.has(f.language)).map(f => f.id)) : null);
  }
  zoomIn.addEventListener('click', () => scene?.zoom(0.75));
  zoomOut.addEventListener('click', () => scene?.zoom(1 / 0.75));
  reset.addEventListener('click', () => { select(null); scene?.reset(); });

  // Full screen is a dialog that borrows the whole window, so the drawing and the choice stay as they are. (The browser's
  // own full screen mode is not available everywhere on phones.)
  const home = el('div', { class: 'map__home' });
  const dialog = el('dialog', { class: 'map-dialog', 'aria-label': 'Code map' });
  const setFullButton = on => {
    fullBtn.replaceChildren(icon(ICONS[on ? 'close' : 'full']));
    fullBtn.setAttribute('aria-label', on ? 'Close full screen' : 'Full screen');
    fullBtn.title = on ? 'Close full screen' : 'Full screen';
  };
  const openFull = () => {
    home.style.minHeight = `${home.offsetHeight}px`;              // so that the page behind does not move
    dialog.append(frame);
    dialog.showModal();
    document.documentElement.classList.add('lb-open');
    setFullButton(true);
    scene?.setFull(true);
    fullBtn.focus();
    load();
  };
  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('lb-open');
    setFullButton(false);
    scene?.setFull(false);
    place();
    home.style.minHeight = '';
    (tapToOpen.matches ? openBtn : fullBtn).focus({ preventScroll: true });
  });
  dialog.addEventListener('cancel', event => { if (selected || !results.hidden) event.preventDefault(); });
  fullBtn.addEventListener('click', () => (dialog.open ? dialog.close() : openFull()));

  // Phones and tablets: a still picture and a button, and the map itself only in full screen
  const still = el('canvas', { class: 'map-still__picture', 'aria-hidden': 'true' });
  const openBtn = el('button', { type: 'button', class: 'btn btn--primary', text: 'Explore the map' });
  openBtn.addEventListener('click', openFull);
  const stillCard = el('div', { class: 'map-still' }, still, el('div', { class: 'map-still__foot' }, el('p', { text: `${summary}.` }), openBtn));

  function place() {
    if (dialog.open) return;
    home.replaceChildren(tapToOpen.matches ? stillCard : frame);
    if (tapToOpen.matches) drawStill(still, model);
  }
  tapToOpen.addEventListener('change', place);
  new ResizeObserver(() => { if (still.isConnected) drawStill(still, model); }).observe(home);

  /* ---------- 7. Loading the 3D scene ---------- */
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const firstHint = () => (tapToOpen.matches ? 'Drag to turn, pinch to zoom, tap a file' : 'Drag to turn, click a file to look inside');
  let hintTimer = 0;
  const showHint = (text, ms) => {
    clearTimeout(hintTimer);
    hint.textContent = text;
    hint.classList.add('is-visible');
    if (ms) hintTimer = setTimeout(() => hint.classList.remove('is-visible'), ms);
  };

  function load() {
    if (loading || asList) return loading;
    loading = (async () => {
      try {
        const { createScene } = await import('./codemapscene.js');
        scene = createScene({
          host: canvasBox, labels, model, reduceMotion,
          onPick: id => select(id < 0 ? null : model.files[id]),
          onTouched: () => { if (!hintTimer) hint.classList.remove('is-visible'); },
          onPageScroll: () => showHint(`${mac ? '⌘' : 'Ctrl'} + scroll to zoom`, 1500)
        });
        wait.remove();
        scene.setFull(dialog.open);
        applyFilter();
        if (selected) scene.select(selected.id);
        showHint(firstHint());
      } catch (err) {                                             // no WebGL, or the files did not load
        console.warn('3D map unavailable, showing the list:', err.message);
        no3d = true;
        listBtn.hidden = true;
        showList(true);
      }
    })();
    return loading;
  }

  place();
  section.append(home, dialog);
  if (tapToOpen.matches) drawStill(still, model);
  // Starts downloading a little before the map scrolls into view
  if ('IntersectionObserver' in window) {
    const near = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting) || !frame.isConnected || tapToOpen.matches) return;
      near.disconnect();
      load();
    }, { rootMargin: '500px' });
    near.observe(home);
  } else if (!tapToOpen.matches) load();
}
