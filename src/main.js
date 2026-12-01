import { Viewer } from './viewer.js';
import { Editor } from './editor2d.js';
import { Store, FLOORS, WALL_COLORS, fromVector, setScale, setRoomInfo, splitWall, wallGeom, uid } from './model.js';
import { loadImage, readImage, detectWall, buildWalls, samplePlan, chooseThin, findDoorArcs, darkLines, maskByColor, openMask, envelopeWalls, lineArtRects, rectsToMask, findPureArcs } from './planParser.js';
import { vectorize, vectorizeSegments } from './vectorize.js';
import { CATALOG, CATEGORIES } from './furniture.js';
import { download, safeName, serializeProject, parseProject, encodeShare, decodeShare, toSVG, toDXF } from './io.js';

const $ = id => document.getElementById(id);
const store = new Store();
const editor = new Editor($('plan'), store);
const viewer = new Viewer($('view'));
let tab = 'plan';
let plan = null; // plano de trabajo (píxeles) para volver a detectar
let det = { color: [0, 0, 0], tol: 40, fills: 0, darkThr: 0 };
const opts = { tol: 40, thin: 1, minSize: 220, onlyMain: true, furniture: true };
let viewerDirty = true;
let catalogOpen = false;
let client = false;

/* ============================== utilidades ============================== */
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function ask({ title, text = '', value = '', placeholder = '', ok = 'Aceptar' }) {
  return new Promise(res => {
    const m = $('modal');
    m.innerHTML = `<div class="box"><h3>${title}</h3><p>${text}</p><input id="mi" value="${value}" placeholder="${placeholder}" /><div class="acts"><button class="btn" id="mc">Cancelar</button><button class="btn primary" id="mo">${ok}</button></div></div>`;
    m.hidden = false;
    const inp = $('mi');
    inp.focus(); inp.select();
    const done = v => { m.hidden = true; m.innerHTML = ''; res(v); };
    $('mc').onclick = () => done(null);
    $('mo').onclick = () => done(inp.value);
    inp.onkeydown = e => { if (e.key === 'Enter') done(inp.value); if (e.key === 'Escape') done(null); };
  });
}

const fmt = (n, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();
const st = () => store.state;

/* ============================== herramientas (2D) ============================== */
const ICON = {
  select: '<path d="M5 3l14 8-6 2 4 7-3 1.5-4-7-5 4z"/>',
  wall: '<path d="M3 17L17 3"/><path d="M7 21L21 7" opacity=".5"/>',
  door: '<path d="M4 20V4h2m0 16h14"/><path d="M6 20A14 14 0 0 1 20 6" /><path d="M6 20V6"/>',
  window: '<rect x="3" y="9" width="18" height="6"/><path d="M12 9v6"/>',
  glass: '<rect x="3" y="5" width="18" height="14"/><path d="M9 5v14M15 5v14"/>',
  open: '<path d="M3 8h5m8 0h5M3 16h5m8 0h5" /><path d="M10 12h4" stroke-dasharray="1 2"/>',
  furniture: '<rect x="3" y="10" width="18" height="8" rx="2"/><path d="M5 10V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3"/>',
  measure: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2m1-5l2 2m1-5l2 2"/>',
  calibrate: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M9 9l3 3"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  dims: '<path d="M3 7v10M21 7v10M3 12h18"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
};
const ic = k => `<svg viewBox="0 0 24 24">${ICON[k]}</svg>`;
const TOOLS = [
  ['undo', 'Deshacer', 'undo'], ['redo', 'Rehacer', 'redo'], null,
  ['select', 'Selec.', 'select'], ['wall', 'Muro', 'wall'], ['opening:door', 'Puerta', 'door'], ['opening:window', 'Ventana', 'window'], ['opening:glass', 'Cristal.', 'glass'],
  ['opening:open', 'Paso', 'open'], ['furniture', 'Mueble', 'furniture'], ['measure', 'Medir', 'measure'], ['calibrate', 'Escala', 'calibrate'],
  null, ['fit', 'Ajustar', 'fit'], ['dims', 'Cotas', 'dims'], ['image', 'Fondo', 'image'],
];
function buildTools() {
  $('tools').innerHTML = TOOLS.map(t => (t ? `<button class="tool" data-tool="${t[0]}" title="${t[1]}">${ic(t[2])}<span>${t[1]}</span></button>` : '<div class="sep"></div>')).join('');
  $('tools').querySelectorAll('.tool').forEach(b => { b.onclick = () => pickTool(b.dataset.tool); });
}
function pickTool(key) {
  if (key === 'undo') return store.undo();
  if (key === 'redo') return store.redo();
  if (key === 'fit') return editor.fit();
  if (key === 'dims') { editor.showDims = !editor.showDims; editor.dirty = true; return markTools(); }
  if (key === 'image') { editor.showImage = !editor.showImage; editor.dirty = true; return markTools(); }
  catalogOpen = false;
  if (key.startsWith('opening:')) editor.setTool('opening', key.split(':')[1]);
  else if (key === 'furniture') { catalogOpen = true; editor.setTool('furniture', editor.place || 'sofa'); }
  else editor.setTool(key);
  markTools();
  renderSide();
}
function markTools() {
  const cur = editor.tool === 'opening' ? 'opening:' + editor.openType : editor.tool;
  $('tools').querySelectorAll('.tool').forEach(b => {
    const k = b.dataset.tool;
    b.classList.toggle('active', k === cur || (k === 'dims' && editor.showDims) || (k === 'image' && editor.showImage));
  });
}
editor.onHint = h => { $('hint').textContent = tab === 'plan' ? h : ''; };
editor.onToolChange = () => { catalogOpen = false; markTools(); renderSide(); };

/* ============================== importación ============================== */
async function importSource(src, name) {
  $('status').textContent = 'Analizando el plano…';
  await new Promise(r => setTimeout(r, 30));
  try {
    const img = src instanceof HTMLCanvasElement ? src : await loadImage(src);
    plan = readImage(img);
  } catch (err) {
    console.error(err);
    $('status').textContent = 'No se pudo leer la imagen. Usa PNG, JPG o WebP.';
    return;
  }
  det = detectWall(plan);
  plan.darkBg = det.darkBg;
  opts.tol = det.tol;
  opts.thin = det.darkThr || det.fills >= 3 ? 2 : 1;
  runDetection(true, name);
  $('status').textContent = '';
  $('welcome').hidden = true;
  setTab('plan');
  editor.resize();
  editor.fit();
  toast('Plano convertido. Calibra la escala con una medida real (herramienta Escala) para obtener cotas exactas.', 6500);
}

/**
 * Cuenta las líneas paralelas oscuras que atraviesan un hueco entre muros. Una ventana o una cristalera
 * se dibuja con 2 o 3 líneas finas a lo largo del hueco; una puerta o un paso, con ninguna.
 */
function gapEvidence(a, b, t) {
  const { w, h, data } = plan;
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux, half = Math.ceil(t / 2) + 1;
  const cov = [];
  for (let o = -half; o <= half; o++) {
    let hit = 0, tot = 0;
    for (let s = L * 0.14; s <= L * 0.86; s += 1) {
      const x = Math.round(a.x + ux * s + nx * o), y = Math.round(a.y + uy * s + ny * o);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 4;
      tot++;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (plan.darkBg ? lum > 150 : lum < 190) hit++;
    }
    cov.push(tot ? hit / tot : 0);
  }
  let runs = 0, inRun = false;
  for (const c of cov) { if (c >= 0.6) { if (!inRun) { runs++; inRun = true; } } else inRun = false; }
  return runs;
}

/** Máscara de muros según el tipo de plano: dibujo lineal CAD (líneas negras finas) o color/relleno. */
let cadBand = null;
function wallsFor(o, info) {
  if (det.cad) {
    if (!cadBand || cadBand.plan !== plan) { const rects = lineArtRects(plan); cadBand = { plan, rects, mask: rectsToMask(rects, plan.w, plan.h) }; }
    return Uint8Array.from(cadBand.mask);
  }
  return buildWalls(plan, {
    color: det.color, tol: o.tol, minSize: o.minSize, thin: o.thin, darkThr: det.darkThr,
    furniture: o.furniture, onlyMain: o.onlyMain, close: det.darkBg ? 6 : 1,
  }, info);
}

function runDetection(initial, name) {
  const info = {};
  const walls = wallsFor(opts, info);
  // planos con habitaciones coloreadas: se completa la envolvente donde la pared es una línea muy fina
  if (det.fills >= 3) {
    const extra = envelopeWalls(plan, det, walls);
    if (extra) for (let i = 0; i < walls.length; i++) if (extra[i]) walls[i] = 1;
  }
  const g = det.cad ? vectorizeSegments(cadBand.rects) : vectorize(walls, plan.w, plan.h);
  // los arcos están entre lo descartado y entre las líneas oscuras que no son muro
  const lines = darkLines(plan, walls);
  if (info.arcs) for (let i = 0; i < lines.length; i++) if (info.arcs[i]) lines[i] = 1;
  const arcs = det.cad ? findPureArcs(darkLines(plan, walls), walls, plan.w, plan.h) : findDoorArcs(lines, plan.w, plan.h);
  // banda del muro por su color (sin las líneas negras): se interrumpe donde hay una ventana
  const band = maskByColor(plan, det.color, opts.tol);
  // núcleo macizo del muro (pilares y paños gruesos): las líneas finas de una ventana lo interrumpen
  const solid = openMask(band, plan.w, plan.h, 4);
  const old = st();
  const ts = g.walls.map(w => w.t).sort((a, b) => a - b);
  const medT = ts[ts.length >> 1] || 6;
  const scale = initial ? Math.min(60 / plan.w, Math.max(4 / plan.w, 0.15 / medT)) : old.scale;
  const next = fromVector(g, { scale, imgW: plan.w, imgH: plan.h, name: name || old.name, arcs, evidence: gapEvidence,
    maskAt: (x, y) => (x >= 0 && y >= 0 && x < plan.w && y < plan.h ? solid[y * plan.w + x] : 0),
    // trazo del plano (claro sobre fondo oscuro): las ventanas se dibujan como rectángulos pegados al muro.
    // Solo en ese tipo de plano; en los de fondo blanco las cotas y el mobiliario darían falsos positivos.
    inkAt: plan.darkBg ? (x, y) => x >= 0 && y >= 0 && x < plan.w && y < plan.h
      && 0.299 * plan.data[(y * plan.w + x) * 4] + 0.587 * plan.data[(y * plan.w + x) * 4 + 1] + 0.114 * plan.data[(y * plan.w + x) * 4 + 2] > 150 : null });
  if (!initial) {
    Object.assign(next, {
      wallHeight: old.wallHeight, wallColor: old.wallColor, ceilingColor: old.ceilingColor,
      floorDefault: old.floorDefault, furniture: old.furniture, nextId: Math.max(next.nextId, old.nextId),
    });
  }
  store.checkpoint();
  store.state = next;
  store.image = plan.canvas;
  store.imageURL = plan.canvas.toDataURL('image/jpeg', 0.82);
  if (initial) store.undoStack.length = 0;
  store.emit('replace');
  $('pname').value = next.name;
}

async function ensurePlan() {
  if (plan) return true;
  if (!store.imageURL) return false;
  const img = await loadImage(store.imageURL);
  plan = readImage(img);
  det = detectWall(plan);
  plan.darkBg = det.darkBg;
  opts.tol = det.tol;
  return true;
}

/* ============================== pestañas ============================== */
function setTab(t) {
  tab = t;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  const isPlan = t === 'plan';
  $('plan').hidden = !isPlan;
  $('view').hidden = isPlan;
  $('tools').hidden = !isPlan || client;
  editor.active = isPlan;
  $('hint').textContent = '';
  if (isPlan) {
    editor.resize();
    editor.setTool(editor.tool, editor.tool === 'opening' ? editor.openType : editor.place);
    markTools();
  } else {
    ensureBuilt();
    viewer.resize();
    viewer.setMode(t === 'walk' ? 'walk' : 'orbit');
    $('hint').textContent = t === 'walk'
      ? ('ontouchstart' in window ? 'Joystick para moverte, arrastra para mirar.' : 'Clic en la vista para capturar el ratón. WASD o flechas = mover, Shift = correr, Esc = soltar.')
      : 'Arrastra para orbitar, rueda para zoom. Doble clic en el suelo para recorrer desde ese punto.';
  }
  const touch = 'ontouchstart' in window;
  $('stickL').hidden = !(t === 'walk' && touch);
  $('crosshair').hidden = t !== 'walk';
  $('hud').hidden = t !== 'walk';
  renderSide();
}

function ensureBuilt() {
  if (viewerDirty || !viewer.hasBuilt) {
    viewer.build(st());
    viewerDirty = false;
  }
}

function syncUndo() {
  const u = !store.undoStack.length, rdo = !store.redoStack.length;
  $('undo').disabled = u;
  $('redo').disabled = rdo;
  document.querySelectorAll('[data-tool="undo"]').forEach(b => { b.disabled = u; b.style.opacity = u ? 0.35 : 1; });
  document.querySelectorAll('[data-tool="redo"]').forEach(b => { b.disabled = rdo; b.style.opacity = rdo ? 0.35 : 1; });
}
store.on(kind => {
  viewerDirty = true;
  syncUndo();
  scheduleAutosave();
  if (kind === 'replace') { $('pname').value = st().name; if (tab === 'plan') renderSide(); }
  if (st().walls.length > 0 && !$('welcome').hidden && !client) $('welcome').hidden = true;
});

function walkFrom(p) {
  ensureBuilt();
  setTab('walk');
  viewer.setMode('walk', p);
}
$('view').addEventListener('dblclick', e => {
  if (tab !== '3d') return;
  const p = viewer.pickFloor(e.clientX, e.clientY);
  if (p) walkFrom(p);
});
$('plan').addEventListener('dblclick', e => {
  if (editor.tool !== 'select') return;
  const r = $('plan').getBoundingClientRect();
  const p = editor.toPlan(e.clientX - r.left, e.clientY - r.top);
  const { ras, labels, rooms } = editor.getDet();
  const i = Math.floor((p.x - ras.x0) / ras.cell), j = Math.floor((p.y - ras.y0) / ras.cell);
  if (i < 0 || j < 0 || i >= ras.gw || j >= ras.gh) return;
  const lab = labels[j * ras.gw + i];
  if (lab >= 0 && rooms[lab].valid) walkFrom(p);
});
viewer.onRoom = room => {
  $('hud').innerHTML = room ? `<b>${room.name}</b><span>${room.area.toFixed(1)} m² · ${FLOORS[room.floor] || ''}</span>` : '<span>Exterior</span>';
};

/* ============================== panel lateral ============================== */
const swatches = (cur, attr) => `<div class="sw">${WALL_COLORS.map(c => `<button data-${attr}="${c}" class="${c === cur ? 'on' : ''}" style="background:${c}" title="${c}"></button>`).join('')}</div>`;
const field = (label, input, extra = '') => `<label class="fld"><span>${label}<em>${extra}</em></span>${input}</label>`;
const numIn = (id, v, min, max, step) => `<input type="number" id="${id}" value="${fmt(v, 3)}" min="${min}" max="${max}" step="${step}">`;
const floorOptions = cur => Object.entries(FLOORS).map(([k, n]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${n}</option>`).join('');

function on(id, ev, fn) { const el = $(id); if (el) el.addEventListener(ev, fn); }
function live(id, apply) {
  const el = $(id);
  if (!el) return;
  el.addEventListener('pointerdown', () => store.checkpoint());
  el.addEventListener('input', () => store.mutate(s => apply(s, el)));
}

function roomButtons() {
  const rooms = editor.getDet().rooms.filter(r => r.valid);
  if (!rooms.length) return '<p class="hint">Aún no hay estancias cerradas. Cierra los muros (usa Puerta o Paso para los accesos) y aparecerán aquí con su superficie.</p>';
  const total = rooms.reduce((s, r) => s + r.area, 0);
  return rooms.map(r => `<button class="btn small" style="display:flex;width:100%;justify-content:space-between;margin-bottom:5px" data-room="${r.id}"><span>${r.name}</span><span>${r.area.toFixed(1)} m²</span></button>`).join('')
    + `<div class="kv"><span>Superficie útil total</span><b>${total.toFixed(1)} m²</b></div>`;
}

function renderSide() {
  const side = $('side');
  if (tab !== 'plan') return render3D(side);
  const s = editor.sel;
  if (editor.tool === 'furniture' && catalogOpen) return renderCatalog(side);
  if (s?.type === 'wall') return renderWall(side, s);
  if (s?.type === 'opening') return renderOpening(side, s);
  if (s?.type === 'furniture') return renderFurniture(side, s);
  if (s?.type === 'room') return renderRoom(side, s);
  if (s?.type === 'vertex') {
    side.innerHTML = '<div class="sec"><h2>Vértice</h2><p class="hint">Arrástralo para mover la esquina. Se une a otros vértices al soltarlo cerca.</p><button class="btn danger" id="del">Eliminar vértice y sus muros</button></div>';
    on('del', 'click', () => editor.deleteSelection());
    return;
  }
  renderProject(side);
}

function renderProject(side) {
  const S = st();
  side.innerHTML = `
  <div class="sec"><h3>Proyecto</h3>
    <div class="kv"><span>Escala</span><b>1 px = ${(S.scale * 100).toFixed(2)} cm</b></div>
    <button class="btn" id="calib">Calibrar escala con una medida real</button>
    ${field('Altura de los muros', numIn('wh', S.wallHeight, 2, 5, 0.05), 'm')}
    <div class="fld"><span>Color de muros</span></div>${swatches(S.wallColor, 'wc')}
    ${field('Suelo por defecto', `<select id="fdef">${floorOptions(S.floorDefault)}</select>`)}
  </div>
  <div class="sec"><h3>Estancias</h3>${roomButtons()}</div>
  <div class="sec"><h3>Vista del plano</h3>
    <label class="fld"><span>Transparencia del plano original</span><input type="range" id="ia" min="0" max="1" step="0.05" value="${editor.imgAlpha}"></label>
    <div class="row"><input type="checkbox" id="grid" ${editor.showGrid ? 'checked' : ''}> <label for="grid">Rejilla de 1 m</label></div>
    <div class="row"><input type="checkbox" id="leaks" ${editor.showLeaks ? 'checked' : ''}> <label for="leaks">Resaltar extremos de muro sueltos</label></div>
    <p class="hint">Los círculos naranjas marcan muros que no se unen a otro: por ahí una estancia no se cierra. Son huecos de puerta o ventana, o muros que faltan.</p>
  </div>
  <details id="detd"><summary>Detección de muros</summary>
    <p class="hint">Si la detección automática no acierta, ajusta y vuelve a detectar. Lo que hayas editado a mano se reemplaza (se puede deshacer).</p>
    <canvas id="preview" title="Clic en una pared para elegir su color"></canvas>
    <p class="hint"><span id="swatch"></span> En rojo lo detectado. Haz clic en una pared del plano para fijar su color.</p>
    ${field('Tolerancia de color', `<input type="range" id="tol" min="6" max="140" value="${opts.tol}">`)}
    ${field('Quitar líneas finas', `<input type="range" id="thin" min="0" max="8" value="${opts.thin}">`)}
    ${field('Limpiar ruido', `<input type="range" id="minn" min="0" max="800" value="${opts.minSize}">`)}
    <div class="row"><input type="checkbox" id="onlyMain" ${opts.onlyMain ? 'checked' : ''}> <label for="onlyMain">Solo la vivienda</label></div>
    <div class="row"><input type="checkbox" id="furn" ${opts.furniture ? 'checked' : ''}> <label for="furn">Quitar rellenos y objetos sueltos</label></div>
    <button class="btn primary" id="redetect">Volver a detectar muros</button>
    <button class="btn" id="newplan">Cargar otro plano…</button>
  </details>`;
  on('calib', 'click', () => pickTool('calibrate'));
  live('wh', (s, el) => { s.wallHeight = Math.max(2, +el.value || 2.6); });
  on('wh', 'change', () => store.change(s => { s.wallHeight = Math.max(2, +$('wh').value || 2.6); }));
  side.querySelectorAll('[data-wc]').forEach(b => { b.onclick = () => { store.change(s => { s.wallColor = b.dataset.wc; s.walls.forEach(w => { delete w.color; }); }); renderSide(); }; });
  on('fdef', 'change', () => store.change(s => { s.floorDefault = $('fdef').value; }));
  side.querySelectorAll('[data-room]').forEach(b => { b.onclick = () => editor.select({ type: 'room', id: +b.dataset.room }); });
  on('ia', 'input', () => { editor.imgAlpha = +$('ia').value; editor.dirty = true; });
  on('grid', 'change', () => { editor.showGrid = $('grid').checked; editor.dirty = true; });
  on('leaks', 'change', () => { editor.showLeaks = $('leaks').checked; editor.dirty = true; });
  on('newplan', 'click', () => $('file').click());
  on('redetect', 'click', async () => {
    if (!(await ensurePlan())) return toast('No hay plano original para volver a analizar.');
    opts.tol = +$('tol').value; opts.thin = +$('thin').value; opts.minSize = +$('minn').value;
    opts.onlyMain = $('onlyMain').checked; opts.furniture = $('furn').checked;
    runDetection(false);
    toast('Muros detectados de nuevo.');
  });
  on('detd', 'toggle', async () => { if ($('detd').open && (await ensurePlan())) drawPreview(); });
  ['tol', 'thin', 'minn', 'onlyMain', 'furn'].forEach(id => on(id, 'change', () => {
    opts.tol = +$('tol').value; opts.thin = +$('thin').value; opts.minSize = +$('minn').value;
    opts.onlyMain = $('onlyMain').checked; opts.furniture = $('furn').checked;
    drawPreview();
  }));
}

function drawPreview() {
  const cv = $('preview');
  if (!cv || !plan) return;
  const walls = wallsFor(opts, {});
  cv.width = plan.w; cv.height = plan.h;
  const out = new Uint8ClampedArray(plan.data);
  for (let i = 0; i < walls.length; i++) if (walls[i]) { out[i * 4] = 235; out[i * 4 + 1] = 40; out[i * 4 + 2] = 40; }
  cv.getContext('2d').putImageData(new ImageData(out, plan.w, plan.h), 0, 0);
  $('swatch').style.background = `rgb(${det.color.join(',')})`;
  cv.onclick = e => {
    const r = cv.getBoundingClientRect();
    const x = Math.min(plan.w - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * plan.w)));
    const y = Math.min(plan.h - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * plan.h)));
    const votes = new Map();
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= plan.w || yy >= plan.h) continue;
      const i = (yy * plan.w + xx) * 4;
      const key = (plan.data[i] >> 3) + ',' + (plan.data[i + 1] >> 3) + ',' + (plan.data[i + 2] >> 3);
      const v = votes.get(key) || { n: 0, i };
      v.n++; votes.set(key, v);
    }
    const best = [...votes.values()].sort((a, b) => b.n - a.n)[0];
    det.color = [plan.data[best.i], plan.data[best.i + 1], plan.data[best.i + 2]];
    opts.thin = det.darkThr ? 2 : chooseThin(det.fills);
    if ($('thin')) $('thin').value = opts.thin;
    drawPreview();
  };
}

function renderWall(side, sel) {
  const S = st(), wl = S.walls.find(w => w.id === sel.id);
  if (!wl) return renderProject(side);
  const g = wallGeom(S, wl);
  side.innerHTML = `<div class="sec"><h2>Muro</h2>
    <div class="kv"><span>Longitud</span><b>${(g.len * S.scale).toFixed(2)} m</b></div>
    ${field('Grosor', numIn('wt', wl.t * S.scale * 100, 3, 80, 1), 'cm')}
    <div class="fld"><span>Color</span></div>${swatches(wl.color || S.wallColor, 'wc')}
    <button class="btn small" id="wcall">Aplicar este color a todos los muros</button>
    <button class="btn" id="wsplit" style="margin-top:10px">Dividir por la mitad</button>
    <button class="btn danger" id="del">Eliminar muro</button></div>`;
  on('wt', 'change', () => store.change(s => { const w = s.walls.find(q => q.id === sel.id); if (w) w.t = Math.max(1, (+$('wt').value || 15) / 100 / s.scale); }));
  side.querySelectorAll('[data-wc]').forEach(b => { b.onclick = () => { store.change(s => { const w = s.walls.find(q => q.id === sel.id); if (w) w.color = b.dataset.wc; }); renderSide(); }; });
  on('wcall', 'click', () => { const c = wl.color || S.wallColor; store.change(s => { s.wallColor = c; s.walls.forEach(w => { delete w.color; }); }); });
  on('wsplit', 'click', () => store.change(s => {
    const w = s.walls.find(q => q.id === sel.id), gg = wallGeom(s, w);
    splitWall(s, w, 0.5, (gg.ax + gg.bx) / 2, (gg.ay + gg.by) / 2);
  }));
  on('del', 'click', () => editor.deleteSelection());
}

function renderOpening(side, sel) {
  const S = st(), o = S.openings.find(q => q.id === sel.id);
  if (!o) return renderProject(side);
  side.innerHTML = `<div class="sec"><h2>${{ door: 'Puerta', window: 'Ventana', glass: 'Cristalera', open: 'Paso' }[o.type]}</h2>
    ${field('Tipo', `<select id="ot"><option value="door" ${o.type === 'door' ? 'selected' : ''}>Puerta</option><option value="window" ${o.type === 'window' ? 'selected' : ''}>Ventana</option><option value="glass" ${o.type === 'glass' ? 'selected' : ''}>Cristalera (muro de cristal)</option><option value="open" ${o.type === 'open' ? 'selected' : ''}>Paso sin marco</option></select>`)}
    ${field('Ancho', numIn('ow', o.width, 0.3, 6, 0.05), 'm')}
    ${field('Alto', numIn('oh', o.height, 0.3, 3.5, 0.05), 'm')}
    ${o.type === 'window' || o.type === 'glass' ? field('Altura del alféizar', numIn('os', o.sill, 0, 2, 0.05), 'm') : ''}
    ${o.type === 'door' ? `<div class="row"><input type="checkbox" id="of" ${o.flip ? 'checked' : ''}> <label for="of">Abrir hacia el otro lado</label></div><div class="row"><input type="checkbox" id="om" ${o.mirror ? 'checked' : ''}> <label for="om">Bisagra en el otro extremo</label></div>` : ''}
    <button class="btn danger" id="del">Eliminar</button></div>`;
  const upd = fn => store.change(s => { const q = s.openings.find(x => x.id === sel.id); if (q) fn(q); });
  on('ot', 'change', () => { upd(q => { q.type = $('ot').value; q.auto = false; if (q.type === 'window' && !q.sill) { q.sill = 0.9; q.height = Math.min(q.height, 1.3); } if (q.type === 'glass') { q.sill = 0; q.height = 2.4; } if (q.type !== 'window' && q.type !== 'glass') q.sill = 0; }); renderSide(); });
  on('ow', 'change', () => upd(q => { q.width = Math.max(0.3, +$('ow').value || 0.9); q.auto = false; }));
  on('oh', 'change', () => upd(q => { q.height = Math.max(0.3, +$('oh').value || 2.1); }));
  on('os', 'change', () => upd(q => { q.sill = Math.max(0, +$('os').value || 0); }));
  on('of', 'change', () => upd(q => { q.flip = $('of').checked; }));
  on('om', 'change', () => upd(q => { q.mirror = $('om').checked; }));
  on('del', 'click', () => editor.deleteSelection());
}

function renderFurniture(side, sel) {
  const S = st(), f = S.furniture.find(q => q.id === sel.id);
  if (!f) return renderProject(side);
  side.innerHTML = `<div class="sec"><h2>${CATALOG[f.type].name}</h2>
    <div class="row"><div class="fld"><span>Ancho (m)</span>${numIn('fw', f.w, 0.1, 6, 0.05)}</div><div class="fld"><span>Fondo (m)</span>${numIn('fd', f.d, 0.1, 6, 0.05)}</div><div class="fld"><span>Alto (m)</span>${numIn('fh', f.h, 0.02, 3, 0.05)}</div></div>
    <label class="fld"><span>Giro <em>${f.rot}°</em></span><input type="range" id="fr" min="0" max="359" step="1" value="${f.rot}"></label>
    <label class="fld"><span>Color</span><input type="color" id="fc" value="${f.color}" style="width:100%;height:34px;background:none;border:1px solid var(--line);border-radius:6px"></label>
    <button class="btn" id="dup">Duplicar</button>
    <button class="btn danger" id="del">Eliminar</button></div>`;
  const upd = fn => store.change(s => { const q = s.furniture.find(x => x.id === sel.id); if (q) fn(q); });
  on('fw', 'change', () => upd(q => { q.w = Math.max(0.1, +$('fw').value); }));
  on('fd', 'change', () => upd(q => { q.d = Math.max(0.1, +$('fd').value); }));
  on('fh', 'change', () => upd(q => { q.h = Math.max(0.02, +$('fh').value); }));
  live('fr', (s, el) => { const q = s.furniture.find(x => x.id === sel.id); if (q) q.rot = +el.value; });
  on('fc', 'change', () => upd(q => { q.color = $('fc').value; }));
  on('dup', 'click', () => {
    let id;
    store.change(s => { const q = s.furniture.find(x => x.id === sel.id); const c = { ...q, id: uid(s), x: q.x + 0.4 / s.scale, y: q.y + 0.4 / s.scale }; s.furniture.push(c); id = c.id; });
    editor.select({ type: 'furniture', id });
  });
  on('del', 'click', () => editor.deleteSelection());
}

function renderRoom(side, sel) {
  const room = editor.getDet().rooms.find(r => r.id === sel.id && r.valid);
  if (!room) return renderProject(side);
  side.innerHTML = `<div class="sec"><h2>Estancia</h2>
    ${field('Nombre', `<input type="text" id="rn" value="${room.name}">`)}
    <div class="kv"><span>Superficie</span><b>${room.area.toFixed(2)} m²</b></div>
    ${field('Suelo', `<select id="rf">${floorOptions(room.floor)}</select>`)}
    <button class="btn small" id="rfall">Aplicar este suelo a todas</button>
    <button class="btn" id="rwalk" style="margin-top:10px">Recorrer desde aquí</button></div>
    <div class="sec"><h3>Nombres habituales</h3><div class="chips">${['Salón', 'Cocina', 'Dormitorio', 'Baño', 'Pasillo', 'Despacho', 'Terraza', 'Trastero'].map(n => `<button class="chip" data-n="${n}">${n}</button>`).join('')}</div></div>`;
  const setRoom = patch => { store.change(s => setRoomInfo(s, room, patch)); setTimeout(renderSide, 0); };
  on('rn', 'change', () => setRoom({ name: $('rn').value.trim() || room.name }));
  on('rf', 'change', () => setRoom({ floor: $('rf').value }));
  on('rfall', 'click', () => { store.change(s => { const f = $('rf').value; for (const r of editor.getDet().rooms) if (r.valid) setRoomInfo(s, r, { floor: f }); }); setTimeout(renderSide, 0); });
  on('rwalk', 'click', () => walkFrom({ x: room.x, y: room.y }));
  side.querySelectorAll('[data-n]').forEach(b => { b.onclick = () => setRoom({ name: b.dataset.n }); });
}

function renderCatalog(side) {
  side.innerHTML = `<div class="sec"><h2>Mobiliario</h2><p class="hint">Elige una pieza y haz clic en el plano. R gira 15°. Las medidas son reales y se pueden cambiar.</p>
    ${CATEGORIES.map(c => `<h3>${c}</h3><div class="cat">${Object.entries(CATALOG).filter(([, d]) => d.cat === c).map(([k, d]) => `<button data-f="${k}" class="${editor.place === k ? 'on' : ''}">${d.name}<small>${d.w.toFixed(2)} × ${d.d.toFixed(2)} m</small></button>`).join('')}</div>`).join('')}
    <button class="btn" id="catdone">Terminar</button></div>`;
  side.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { editor.setTool('furniture', b.dataset.f); renderSide(); }; });
  on('catdone', 'click', () => pickTool('select'));
}

function render3D(side) {
  const walk = tab === 'walk';
  const rooms = (viewer.det?.rooms || []).filter(r => r.valid);
  side.innerHTML = `
  <div class="sec"><h3>Ambiente</h3>
    <div class="chips"><button class="chip ${viewer.day ? 'on' : ''}" id="day">☀ Día</button><button class="chip ${!viewer.day ? 'on' : ''}" id="night">☾ Noche</button></div>
    <div class="row"><input type="checkbox" id="fv" ${viewer.showFurniture ? 'checked' : ''}> <label for="fv">Mostrar mobiliario</label></div>
    ${walk ? '' : `<div class="row"><input type="checkbox" id="lw" ${viewer.lowWalls ? 'checked' : ''}> <label for="lw">Muros bajos (vista maqueta)</label></div>
    <div class="chips"><button class="chip" id="vtop">Cenital</button><button class="chip" id="viso">Isométrica</button></div>`}
  </div>
  <div class="sec"><h3>Estancias</h3>${rooms.length ? rooms.map(r => `<button class="btn small" style="display:flex;width:100%;justify-content:space-between;margin-bottom:5px" data-room="${r.id}"><span>${r.name}</span><span>${r.area.toFixed(1)} m²</span></button>`).join('') : '<p class="hint">No hay estancias cerradas.</p>'}</div>
  ${walk ? '' : '<p class="hint">Doble clic en el suelo para recorrer desde ese punto.</p>'}
  <button class="btn" id="shot">Guardar imagen</button>`;
  on('day', 'click', () => { viewer.setDay(true); renderSide(); });
  on('night', 'click', () => { viewer.setDay(false); renderSide(); });
  on('fv', 'change', () => viewer.setFurniture($('fv').checked));
  on('lw', 'change', () => viewer.setLowWalls($('lw').checked));
  on('vtop', 'click', () => viewer.setView('top'));
  on('viso', 'click', () => viewer.setView('iso'));
  on('shot', 'click', () => doExport('png'));
  side.querySelectorAll('[data-room]').forEach(b => { b.onclick = () => { const r = viewer.det.rooms[+b.dataset.room]; walkFrom({ x: r.x, y: r.y }); }; });
}

/* ============================== acciones de la barra ============================== */
$('undo').onclick = () => store.undo();
$('redo').onclick = () => store.redo();
$('pname').addEventListener('change', () => store.change(s => { s.name = $('pname').value.trim() || 'Mi proyecto'; }));
addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); if (e.shiftKey) store.redo(); else store.undo(); }
  else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); store.redo(); }
  else if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); saveProject(); }
});
document.querySelectorAll('.tab').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
$('exportBtn').onclick = e => { e.stopPropagation(); const p = $('exportMenu').querySelector('.menu-pop'); p.hidden = !p.hidden; };
addEventListener('click', () => { $('exportMenu').querySelector('.menu-pop').hidden = true; });
$('exportMenu').querySelectorAll('[data-exp]').forEach(b => { b.onclick = () => doExport(b.dataset.exp); });

function saveProject() {
  download(safeName(st().name) + '.plan2walk.json', serializeProject(store), 'application/json');
  toast('Proyecto guardado.');
}
$('save').onclick = saveProject;
$('open').onclick = () => $('projfile').click();
$('open2').onclick = () => $('projfile').click();

async function openProjectText(text) {
  try {
    const o = parseProject(text);
    store.imageURL = o.image;
    store.image = o.image ? await loadImage(o.image) : null;
    plan = null;
    store.load(o.state);
    $('welcome').hidden = true;
    setTab('plan');
    editor.resize();
    editor.fit();
    toast('Proyecto abierto.');
  } catch (err) { toast('No se pudo abrir: ' + err.message); }
}
$('projfile').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openProjectText(await f.text());
});

async function doExport(kind) {
  const S = st(), base = safeName(S.name);
  if (!S.walls.length) return toast('No hay nada que exportar todavía.');
  if (kind === 'svg') return download(base + '.svg', toSVG(S), 'image/svg+xml');
  if (kind === 'dxf') return download(base + '.dxf', toDXF(S), 'application/dxf');
  if (kind === 'json') return saveProject();
  if (kind === 'png') {
    if (tab === 'plan') { setTab('3d'); await new Promise(r => setTimeout(r, 400)); }
    const a = document.createElement('a');
    a.href = viewer.png();
    a.download = base + '.png';
    a.click();
    return;
  }
  if (kind === 'glb') {
    ensureBuilt();
    toast('Generando modelo 3D…');
    download(base + '.glb', await viewer.glb(), 'model/gltf-binary');
  }
}

$('share').onclick = async () => {
  if (!st().walls.length) return toast('Crea primero el proyecto.');
  const code = await encodeShare(st());
  const url = location.href.split('#')[0] + '#v=' + code;
  const long = url.length > 7500;
  const m = $('modal');
  m.innerHTML = `<div class="box"><h3>Enlace para clientes</h3><p>${long ? 'El proyecto es grande y el enlace puede no funcionar en algunos servicios de mensajería. Mejor envía el archivo guardado.' : 'Quien abra este enlace podrá ver el espacio en 3D y recorrerlo, sin poder editarlo. No necesita cuenta. El enlace contiene todo el proyecto.'}</p><input id="mi" readonly value="${url}"><div class="acts"><button class="btn" id="mc">Cerrar</button><button class="btn primary" id="mo">Copiar enlace</button></div></div>`;
  m.hidden = false;
  $('mi').select();
  $('mc').onclick = () => { m.hidden = true; };
  $('mo').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Enlace copiado.'); } catch { $('mi').select(); toast('Selecciona y copia el enlace.'); } };
};

/* ============================== importar archivos ============================== */
$('pick').onclick = () => $('file').click();
$('file').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importSource(URL.createObjectURL(f), f.name.replace(/\.[^.]+$/, ''));
});
$('sample').onclick = () => importSource(samplePlan(false), 'Plano de ejemplo');
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (/\.json$/i.test(f.name)) f.text().then(openProjectText);
  else importSource(URL.createObjectURL(f), f.name.replace(/\.[^.]+$/, ''));
});

/* ============================== calibrar y medir ============================== */
editor.onCalibrate = async px => {
  const v = await ask({ title: 'Escala real', text: 'Escribe la distancia real, en metros, entre los dos puntos que has marcado (por ejemplo una cota del plano).', placeholder: 'p. ej. 4.85', ok: 'Calibrar' });
  editor.measure = null;
  editor.setTool('select');
  markTools();
  const m = parseFloat(String(v ?? '').replace(',', '.'));
  if (!m || m <= 0) return renderSide();
  store.change(s => setScale(s, m / px));
  toast(`Escala fijada: 1 px = ${(st().scale * 100).toFixed(2)} cm.`);
  renderSide();
};
editor.onMeasure = m => toast(`Distancia: ${m.toFixed(2)} m`, 3500);
editor.onSelect = () => renderSide();

/* ============================== autoguardado ============================== */
let autoTimer;
function scheduleAutosave() {
  clearTimeout(autoTimer);
  if (client || !st().walls.length) return;
  autoTimer = setTimeout(() => {
    try { localStorage.setItem('plan2walk.autosave', serializeProject(store)); } catch { /* sin espacio */ }
  }, 1500);
}

/* ============================== joystick ============================== */
const stick = $('stickL'), knob = stick.firstElementChild;
const moveStick = t => {
  const r = stick.getBoundingClientRect(), R = r.width / 2;
  let dx = t.clientX - (r.left + R), dy = t.clientY - (r.top + R);
  const d = Math.hypot(dx, dy);
  if (d > R) { dx *= R / d; dy *= R / d; }
  knob.style.transform = `translate(${dx}px,${dy}px)`;
  viewer.move.x = dx / R;
  viewer.move.y = -dy / R;
};
const endStick = () => { knob.style.transform = ''; viewer.move.x = viewer.move.y = 0; };
stick.addEventListener('touchstart', e => { e.preventDefault(); moveStick(e.touches[0]); }, { passive: false });
stick.addEventListener('touchmove', e => { e.preventDefault(); moveStick(e.touches[0]); }, { passive: false });
stick.addEventListener('touchend', endStick);
stick.addEventListener('touchcancel', endStick);

/* ============================== inicio ============================== */
function goHome() {
  if (client) return;
  document.querySelectorAll('.cont').forEach(e => e.remove());
  if (st().walls.length) {
    const b = document.createElement('button');
    b.className = 'btn primary big cont';
    b.type = 'button';
    b.textContent = 'Volver a «' + st().name + '»';
    b.onclick = () => { $('welcome').hidden = true; };
    $('pick').before(b);
  }
  $('welcome').hidden = false;
}
document.querySelector('.brand').onclick = goHome;

/* ============================== arranque ============================== */
buildTools();
markTools();
syncUndo();
window.__p2w = { store, editor, viewer, setTab, importSource }; // para pruebas

(async function boot() {
  const m = location.hash.match(/^#v=(.+)$/);
  if (m) {
    try {
      const state = await decodeShare(m[1]);
      store.load(state);
      client = true;
      document.body.classList.add('client');
      document.querySelector('.brand').dataset.name = state.name;
      $('welcome').hidden = true;
      setTab('3d');
      toast('Vista de cliente: arrastra para orbitar o pulsa «Recorrido» para entrar.', 5000);
      return;
    } catch (e) { console.error(e); toast('El enlace no es válido.'); }
  }
  try {
    const saved = localStorage.getItem('plan2walk.autosave');
    if (saved) {
      const o = parseProject(saved);
      const b = document.createElement('button');
      b.className = 'btn primary big';
      b.type = 'button';
      b.textContent = `Continuar «${o.state.name}»`;
      b.onclick = () => openProjectText(saved);
      $('pick').before(b);
    }
  } catch { /* nada guardado */ }
  setTab('plan');
})();
