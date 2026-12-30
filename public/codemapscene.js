/* ==========================================================
   3D code map – the drawing (loaded by codemap.js when the map is needed)
   Files are glowing spheres in a faint haze for each folder, links are lines. The positions come from the map file, so
   nothing has to be worked out here. Names are ordinary HTML on top of the canvas, which keeps them sharp.
   Sections:
   1. Building the scene     2. Camera     3. Mouse, touch and wheel     4. Choosing and filtering     5. Names     6. Drawing
   A new picture is only drawn when something changed or moves, and never while the map is off screen or the tab hidden.
   ========================================================== */
import * as THREE from './vendor/three.module.min.js';

const MAP_RADIUS = 100;            // DevAssist scales every map to this size
const FOV = 30;                    // a narrow angle, so spheres near the edge stay round
const NEAREST = 38;                // camera distances: as close as zooming goes,
const CLOSE_UP = 125;              // a chosen file,
const NAMES_FROM = 260;            // and where all names start to show
const ENTRANCE_MS = 1300;
const MAX_CHILDREN = 12;           // classes and functions shown around a chosen file
const KEY_FILES = 5;               // the most linked files always show their name
const DOTS_PER_LINK = 2;
const DOT_MS = 1900;               // a dot's trip along a link
const DIM = 0.85;                  // how far a colour fades into the background when something else is chosen
const TILT_MAX = 1.45;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const easeOut = t => 1 - (1 - t) ** 3;
const sizeOf = file => 1.5 + Math.sqrt(file.degree) * 0.6;

// Evenly spread directions
const direction = (i, n) => {
  const y = n === 1 ? 1 : 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r);
};

// A soft round spot, used for the haze, the glow and the travelling dots
function softTexture(stops) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  const fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  stops.forEach(([at, alpha]) => fade.addColorStop(at, `rgba(255, 255, 255, ${alpha})`));
  g.fillStyle = fade;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

// Throws when the browser has no WebGL; codemap.js then shows the list view.
export function createScene({ host, labels, model, reduceMotion, onPick, onTouched, onPageScroll }) {
  /* ---------- 1. Building the scene ---------- */
  const { files, folders, pairs } = model;
  const css = getComputedStyle(document.documentElement);
  const token = (name, fallback) => new THREE.Color(css.getPropertyValue(name).trim() || fallback);
  const BACK = token('--bg', '#1b1e1d'), GREEN = token('--green', '#7fb896'), LINE = token('--text-muted', '#a9b2ad');

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  host.append(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 2000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x4a5a52, 2.1));
  const lamp = new THREE.DirectionalLight(0xffffff, 1.6);
  camera.add(lamp);
  lamp.position.set(-0.6, 0.9, 1);
  scene.add(camera);

  const place = files.map(f => new THREE.Vector3(...f.pos));        // where each file belongs
  const at = place.map(() => new THREE.Vector3());                  // where it is now (they start in the middle)
  const colours = files.map(f => new THREE.Color(f.language.colour));
  const size = files.map(sizeOf);

  const haze = softTexture([[0, 0.9], [0.45, 0.45], [1, 0]]);
  const hazes = folders.map(f => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: haze, color: GREEN, transparent: true, opacity: 0, depthWrite: false }));
    sprite.position.set(...f.pos);
    sprite.scale.setScalar(f.radius * 2.9);
    scene.add(sprite);
    return sprite;
  });

  const ball = new THREE.SphereGeometry(1, 28, 18);
  const matte = () => new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  const balls = new THREE.InstancedMesh(ball, matte(), files.length);
  const children = new THREE.InstancedMesh(ball, matte(), MAX_CHILDREN);
  balls.frustumCulled = children.frustumCulled = false;
  files.forEach((_, i) => balls.setColorAt(i, colours[i]));         // makes the colour buffers before the first drawing
  for (let i = 0; i < MAX_CHILDREN; i++) children.setColorAt(i, GREEN);
  children.count = 0;
  scene.add(balls, children);

  const buffer = (count, width = 3) => new THREE.BufferAttribute(new Float32Array(count * width), width).setUsage(THREE.DynamicDrawUsage);
  const linesOf = (count, opacity) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', buffer(count * 2));
    geometry.setAttribute('color', buffer(count * 2, 4));              // the fourth number is how solid the line is
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false }));
    lines.frustumCulled = false;
    scene.add(lines);
    return lines;
  };
  const links = linesOf(pairs.length, 0);
  const twigs = linesOf(MAX_CHILDREN, 0.7);                         // from a chosen file to what is inside it
  twigs.geometry.setDrawRange(0, 0);

  // Points that face the viewer: the glow around each file, and the dots that travel along the links
  const spot = softTexture([[0, 1], [0.3, 0.45], [1, 0]]);
  const pointsOf = (count, pointSize, opacity) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', buffer(count));
    geometry.setAttribute('color', buffer(count));
    const points = new THREE.Points(geometry, new THREE.PointsMaterial({
      map: spot, size: pointSize, vertexColors: true, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    points.frustumCulled = false;
    scene.add(points);
    return points;
  };
  const glow = pointsOf(files.length, 17, 0.3);
  const mostLinks = Math.max(1, ...files.map(f => f.degree));
  const dots = pointsOf(mostLinks * DOTS_PER_LINK, 4.5, 1);
  dots.geometry.setDrawRange(0, 0);

  /* ---------- 2. Camera ----------
     It circles around a point (target). Every move sets a goal, and the view glides there. */
  let width = 0, height = 0, full = false, touched = false, wanted = true;
  let entrance = reduceMotion.matches ? 1 : 0, entranceStart = 0, onScreen = false;
  const START = { turn: 0.6, tilt: 0.3 };
  const view = { ...START, far: 300, target: new THREE.Vector3() };
  const goal = { ...START, far: 300, target: new THREE.Vector3() };
  const fitDistance = () => (MAP_RADIUS * 0.88) / Math.sin(THREE.MathUtils.degToRad(FOV / 2)) / Math.min(1, width / height || 1);
  let fitted = true;                                                // still showing the whole map
  const redraw = () => { wanted = true; wake(); };

  const zoom = factor => {
    fitted = false;
    goal.far = clamp(goal.far * factor, NEAREST, fitDistance() * 1.6);
    touch();
  };
  const reset = () => {
    fitted = true;
    Object.assign(goal, START, { far: fitDistance() });
    // The shortest way round, after any number of turns
    goal.turn += Math.round((view.turn - goal.turn) / (Math.PI * 2)) * Math.PI * 2;
    goal.target.set(0, 0, 0);
    touch();
  };
  const touch = () => {                                             // the first use stops the slow spin for good
    if (!touched) { touched = true; onTouched(); }
    redraw();
  };

  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    width = w; height = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (fitted) { goal.far = fitDistance(); if (!touched) view.far = goal.far; }
    measureNames();
    redraw();
  };

  /* ---------- 3. Mouse, touch and wheel ----------
     In the page, plain scrolling always moves the page: the wheel needs Ctrl or ⌘, and a finger can only turn the map
     sideways. In full screen there is no page to scroll, so the wheel and fingers do everything. */
  const pointers = new Map();
  let moved = false, pinch = 0, hovered = -1, chosen = -1;
  const right = new THREE.Vector3(), up = new THREE.Vector3();
  const pan = (dx, dy) => {
    const k = (2 * view.far * Math.tan(THREE.MathUtils.degToRad(FOV / 2))) / height;
    camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
    goal.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k).clampLength(0, MAP_RADIUS * 1.3);
    fitted = false;
  };
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

  canvas.addEventListener('pointerdown', event => {
    if (event.button === 1) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { canvas.setPointerCapture(event.pointerId); } catch { /* the pointer has already gone */ }
    if (pointers.size === 1) moved = false;
    if (pointers.size === 2) { pinch = spread(); moved = true; }
  });
  canvas.addEventListener('pointermove', event => {
    const last = pointers.get(event.pointerId);
    if (!last) { if (event.pointerType === 'mouse') hover(pickAt(event)); return; }
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size > 1) {
      const now = spread();
      if (pinch > 0 && now > 0) goal.far = clamp(goal.far * (pinch / now), NEAREST, fitDistance() * 1.6);
      pinch = now;
      pan(dx / pointers.size, dy / pointers.size);
    } else if (event.buttons & 2 || event.shiftKey) pan(dx, dy);
    else {
      goal.turn -= dx * 0.007;
      goal.tilt = clamp(goal.tilt + dy * 0.007, -TILT_MAX, TILT_MAX);
    }
    hover(-1);
    touch();
  });
  const release = event => {
    const was = pointers.delete(event.pointerId);
    if (was && event.type === 'pointerup' && !moved && event.button === 0) { touch(); onPick(pickAt(event)); }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => hover(-1));
  // Two fingers always belong to the map. Without this a phone can take a pinch for a scroll of the page and cancel it.
  canvas.addEventListener('touchmove', event => {
    if (event.touches.length > 1 && event.cancelable) event.preventDefault();
  }, { passive: false });
  canvas.addEventListener('contextmenu', event => event.preventDefault());   // the right button moves the map
  canvas.addEventListener('wheel', event => {
    if (!full && !event.ctrlKey && !event.metaKey) { onPageScroll(); return; }
    event.preventDefault();
    const lines = event.deltaMode === 1 ? 18 : 1;
    zoom(Math.exp(clamp(event.deltaY * lines, -120, 120) * (event.ctrlKey && Math.abs(event.deltaY) < 50 ? 0.008 : 0.0022)));
  }, { passive: false });

  // The nearest file under the pointer, with a little room around small ones
  const point = new THREE.Vector3();
  const onCanvas = v => {
    point.copy(v).applyMatrix4(camera.matrixWorldInverse);
    const depth = -point.z;
    point.applyMatrix4(camera.projectionMatrix);
    const scale = height / (2 * depth * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));   // pixels for one unit at that depth
    return { x: (point.x + 1) * width / 2, y: (1 - point.y) * height / 2, depth, scale, hidden: depth < 1 };
  };
  const pickAt = event => {
    const box = canvas.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    let best = -1, bestDepth = Infinity;
    at.forEach((v, i) => {
      if (allowed && !allowed.has(i)) return;
      const s = onCanvas(v);
      const reach = Math.max(event.pointerType === 'mouse' ? 9 : 18, size[i] * s.scale + 2);
      if (!s.hidden && Math.hypot(s.x - x, s.y - y) <= reach && s.depth < bestDepth) { best = i; bestDepth = s.depth; }
    });
    return best;
  };
  const hover = i => {
    if (i === hovered) return;
    hovered = i;
    canvas.style.cursor = i >= 0 ? 'pointer' : '';
    paint();
  };

  /* ---------- 4. Choosing and filtering ----------
     Files that are not part of what is chosen, hovered or filtered fade towards the background colour. */
  let allowed = null, flowing = [], inside = [];
  const mixed = new THREE.Color();
  const setColour = (attribute, i, colour) => attribute.setXYZ(i, colour.r, colour.g, colour.b);
  const setLine = (attribute, i, colour, solid) => {
    for (const end of [i * 2, i * 2 + 1]) attribute.setXYZW(end, colour.r, colour.g, colour.b, solid);
  };

  const paint = () => {
    const focus = hovered >= 0 ? hovered : chosen;
    const near = new Set([focus]);
    flowing = [];
    if (focus >= 0) {
      for (const { file } of files[focus].uses) { near.add(file.id); flowing.push([focus, file.id]); }
      for (const { file } of files[focus].usedBy) { near.add(file.id); flowing.push([file.id, focus]); }
    }
    const isLit = i => (!allowed || allowed.has(i)) && (focus < 0 || near.has(i));
    files.forEach((_, i) => {
      const lit = isLit(i);
      mixed.copy(colours[i]).lerp(BACK, lit ? 0 : DIM);
      if (i === focus) mixed.lerp(new THREE.Color(0xffffff), 0.25);
      balls.setColorAt(i, mixed);
      mixed.copy(colours[i]).multiplyScalar(lit ? (i === focus ? 2 : 1) : 0.05);
      setColour(glow.geometry.attributes.color, i, mixed);
    });
    pairs.forEach(({ from, to }, i) => {
      const chosenLink = focus >= 0 && (from === focus || to === focus);
      // See-through rather than darker, so a faint line leaves no dark streak where it crosses a sphere
      const solid = chosenLink ? 1 : focus >= 0 || !isLit(from) || !isLit(to) ? 0.13 : 0.34;
      setLine(links.geometry.attributes.color, i, chosenLink ? GREEN : LINE, solid);
    });
    dots.geometry.setDrawRange(0, flowing.length * DOTS_PER_LINK);
    for (let i = 0; i < flowing.length * DOTS_PER_LINK; i++) setColour(dots.geometry.attributes.color, i, mixed.copy(GREEN).lerp(new THREE.Color(0xffffff), 0.45));
    balls.instanceColor.needsUpdate = glow.geometry.attributes.color.needsUpdate = true;
    links.geometry.attributes.color.needsUpdate = dots.geometry.attributes.color.needsUpdate = true;
    redraw();
  };

  // The camera glides to the file, and up to 12 of its classes and functions fan out around it
  let fanStart = 0;
  const select = i => {
    if (i === chosen) return;
    chosen = i;
    inside.forEach(c => c.label.remove());
    inside = [];
    if (i >= 0) {
      const items = files[i].items.slice(0, MAX_CHILDREN);
      inside = items.map((item, n) => ({ way: direction(n, items.length).multiplyScalar(size[i] + 6.5), label: addName(item.name, 'map__label--part') }));
      goal.target.copy(place[i]);
      goal.far = Math.min(goal.far, inside.length ? CLOSE_UP : CLOSE_UP * 1.3) / Math.min(1, width / height || 1);
      fitted = false;
      fanStart = performance.now();
      if (!touched) { touched = true; onTouched(); }
    }
    children.count = inside.length;
    twigs.geometry.setDrawRange(0, inside.length * 2);
    for (let n = 0; n < inside.length; n++) {
      mixed.copy(colours[i]).lerp(new THREE.Color(0xffffff), 0.35);
      children.setColorAt(n, mixed);
      mixed.copy(colours[i]).lerp(BACK, 0.35);
      setLine(twigs.geometry.attributes.color, n, mixed, 1);
    }
    children.instanceColor.needsUpdate = twigs.geometry.attributes.color.needsUpdate = true;
    measureNames();
    paint();
  };
  const filter = set => { allowed = set; paint(); };

  /* ---------- 5. Names ----------
     HTML labels, most important first. One that would cover another is left out, so more appear when zooming in. */
  const addName = (text, className) => {
    const label = document.createElement('span');
    label.className = `map__label ${className}`;
    label.textContent = text;
    labels.append(label);
    return label;
  };
  const folderNames = folders.map(f => addName(f.name, 'map__label--folder'));
  const fileNames = files.map(f => addName(f.name, ''));
  const tag = addName('', 'map__label--tag');
  const keyFiles = new Set([...files].sort((a, b) => b.degree - a.degree).slice(0, KEY_FILES).map(f => f.id));
  const box = new Map();                                            // label -> { w, h }, measured once
  function measureNames() {
    for (const label of labels.children) if (!box.get(label)?.w) box.set(label, { w: label.offsetWidth, h: label.offsetHeight });
  }
  document.fonts?.ready.then(() => { box.clear(); measureNames(); redraw(); });

  const placeNames = () => {
    const focus = hovered >= 0 ? hovered : chosen;
    const near = focus >= 0 ? new Set([...files[focus].uses, ...files[focus].usedBy].map(l => l.file.id)) : null;
    const spots = at.map(onCanvas);
    const queue = [];
    const ask = (label, s, lift, rank) => queue.push({ label, x: s.x, y: s.y - lift, rank, s });
    if (hovered >= 0) {
      const text = `${files[hovered].name} · ${files[hovered].language.name}`;
      if (tag.textContent !== text) { tag.textContent = text; box.set(tag, { w: tag.offsetWidth, h: tag.offsetHeight }); }
      ask(tag, spots[hovered], size[hovered] * spots[hovered].scale + 6, 0);
    }
    files.forEach((_, i) => {
      if (i === hovered || (allowed && !allowed.has(i))) return;
      const s = spots[i];
      const lift = size[i] * s.scale + 4;
      if (i === chosen) ask(fileNames[i], s, lift, 1);
      else if (near) { if (near.has(i)) ask(fileNames[i], s, lift, 3); }
      else if (keyFiles.has(i)) ask(fileNames[i], s, lift, 4);
      else if (s.depth < NAMES_FROM) ask(fileNames[i], s, lift, 6 + s.depth / 1000);
    });
    if (hovered < 0 || hovered === chosen) inside.forEach(c => { const s = onCanvas(c.now); ask(c.label, s, 1.7 * s.scale + 3, 2); });
    folders.forEach((f, i) => { const s = onCanvas(hazes[i].position); ask(folderNames[i], s, f.radius * s.scale + 4, 5); });

    const taken = [];
    const shown = new Set();
    for (const { label, x, y, s } of queue.sort((a, b) => a.rank - b.rank)) {
      const { w = 0, h = 0 } = box.get(label) || {};
      const area = { left: x - w / 2 - 3, right: x + w / 2 + 3, top: y - h - 1, bottom: y + 1 };
      if (s.hidden || area.right < 0 || area.left > width || area.bottom < 0 || area.top > height) continue;
      if (taken.some(t => area.left < t.right && area.right > t.left && area.top < t.bottom && area.bottom > t.top)) continue;
      taken.push(area);
      shown.add(label);
      label.style.transform = `translate(${(x - w / 2).toFixed(1)}px, ${(y - h).toFixed(1)}px)`;
    }
    for (const label of labels.children) label.classList.toggle('is-visible', shown.has(label));
  };

  /* ---------- 6. Drawing ---------- */
  const matrix = new THREE.Matrix4(), scaling = new THREE.Vector3(), still = new THREE.Quaternion(), between = new THREE.Vector3();
  const put = (mesh, i, position, radius) => mesh.setMatrixAt(i, matrix.compose(position, still, scaling.setScalar(radius)));

  const placeFiles = () => {
    files.forEach((_, i) => {
      const t = easeOut(clamp(entrance * 1.5 - (i / files.length) * 0.5, 0, 1));   // one after another, close together
      at[i].copy(place[i]).multiplyScalar(t);
      put(balls, i, at[i], size[i] * Math.max(0.001, t));
      glow.geometry.attributes.position.setXYZ(i, at[i].x, at[i].y, at[i].z);
    });
    pairs.forEach(({ from, to }, i) => {
      const position = links.geometry.attributes.position;
      position.setXYZ(i * 2, at[from].x, at[from].y, at[from].z);
      position.setXYZ(i * 2 + 1, at[to].x, at[to].y, at[to].z);
    });
    balls.instanceMatrix.needsUpdate = true;
    glow.geometry.attributes.position.needsUpdate = links.geometry.attributes.position.needsUpdate = true;
    links.material.opacity = clamp(entrance * 2 - 1, 0, 1);
    hazes.forEach(h => { h.material.opacity = 0.17 * entrance; });
  };

  const placeInside = now => {
    const t = reduceMotion.matches ? 1 : easeOut(clamp((now - fanStart) / 500, 0, 1));
    const position = twigs.geometry.attributes.position;
    inside.forEach((c, n) => {
      c.now = (c.now || new THREE.Vector3()).copy(place[chosen]).addScaledVector(c.way, t);
      put(children, n, c.now, 1.7 * Math.max(0.001, t));
      position.setXYZ(n * 2, place[chosen].x, place[chosen].y, place[chosen].z);
      position.setXYZ(n * 2 + 1, c.now.x, c.now.y, c.now.z);
    });
    children.instanceMatrix.needsUpdate = position.needsUpdate = true;
    return t < 1;
  };

  // Dots go from the file that uses to the file that is used. With reduced motion they stand still, nearer the used one.
  const placeDots = now => {
    const position = dots.geometry.attributes.position;
    flowing.forEach(([from, to], i) => {
      for (let n = 0; n < DOTS_PER_LINK; n++) {
        const t = reduceMotion.matches ? 0.62 + n * 0.12 : (now / DOT_MS + n / DOTS_PER_LINK) % 1;
        between.lerpVectors(at[from], at[to], t);
        position.setXYZ(i * DOTS_PER_LINK + n, between.x, between.y, between.z);
      }
    });
    position.needsUpdate = true;
  };

  const glide = ms => {
    const k = reduceMotion.matches ? 1 : 1 - Math.exp(-ms / 110);
    let moving = false;
    for (const key of ['turn', 'tilt', 'far']) {
      const left = goal[key] - view[key];
      if (Math.abs(left) > (key === 'far' ? 0.05 : 0.0005)) { view[key] += left * k; moving = true; } else view[key] = goal[key];
    }
    if (view.target.distanceTo(goal.target) > 0.03) { view.target.lerp(goal.target, k); moving = true; } else view.target.copy(goal.target);
    const flat = Math.cos(view.tilt) * view.far;
    camera.position.set(Math.sin(view.turn) * flat, Math.sin(view.tilt) * view.far, Math.cos(view.turn) * flat).add(view.target);
    camera.lookAt(view.target);
    camera.updateMatrixWorld();
    return moving;
  };

  let frame = 0, lastTime = 0;
  const canDraw = () => onScreen && !document.hidden && width > 0;
  const tick = now => {
    frame = 0;
    if (!canDraw()) return;
    const ms = Math.min(50, now - (lastTime || now));
    lastTime = now;
    let moving = false;
    if (entrance < 1) {
      entranceStart = entranceStart || now;
      entrance = clamp((now - entranceStart) / ENTRANCE_MS, 0, 1);
      wanted = moving = true;
    }
    const spinning = !touched && !reduceMotion.matches;
    if (spinning) { goal.turn += ms * 0.00009; view.turn += ms * 0.00009; moving = true; }
    if (glide(ms)) moving = true;
    if (wanted) placeFiles();
    if (inside.length && placeInside(now)) moving = true;
    if (flowing.length) { placeDots(now); if (!reduceMotion.matches) moving = true; }
    if (wanted || moving) {
      renderer.render(scene, camera);
      if (entrance > 0.6) placeNames();
    }
    wanted = false;
    if (moving) wake(); else lastTime = 0;
  };
  function wake() { if (!frame && canDraw()) frame = requestAnimationFrame(tick); }

  // Drawn only while it can be seen. The entrance waits until a good part of the map is on screen.
  const watcher = new IntersectionObserver(entries => {
    const { isIntersecting, intersectionRatio } = entries[entries.length - 1];
    onScreen = isIntersecting && (entrance > 0 || intersectionRatio >= 0.25);
    lastTime = 0;
    if (onScreen) redraw();
  }, { threshold: [0, 0.25] });
  watcher.observe(host);
  document.addEventListener('visibilitychange', () => { lastTime = 0; redraw(); });
  canvas.addEventListener('webglcontextrestored', redraw);
  reduceMotion.addEventListener('change', () => { if (reduceMotion.matches) entrance = 1; redraw(); });
  new ResizeObserver(resize).observe(host);
  resize();
  paint();

  return {
    select, filter, zoom, reset,
    setFull: on => { full = on; canvas.classList.toggle('is-full', on); }
  };
}
