import { Viewer } from './viewer.js';
import {
  loadImage, readImage, detectWall, maskByColor, estimateThickness, chooseThin,
  buildWalls, findStart, samplePlan,
} from './planParser.js';

const $ = id => document.getElementById(id);
const viewer = new Viewer($('view'));
window.__viewer = viewer; // depuración
let plan = null, wallColor = [0, 0, 0], wallT = 4, fills = 0, darkThr = 0, timer = null;

const status = msg => { $('status').textContent = msg || ''; };

function readOpts() {
  return {
    color: wallColor, tol: +$('tol').value,
    minSize: +$('min').value, thin: +$('thin').value, thickness: wallT, darkThr,
    furniture: $('furn').checked, onlyMain: $('onlyMain').checked,
    meters: +$('meters').value, wallHeight: +$('wh').value, ceiling: $('ceiling').checked,
  };
}

/** Miniatura del plano con las paredes detectadas marcadas en rojo. */
function drawPreview(walls) {
  const cv = $('preview'), { w, h, data } = plan;
  cv.width = w; cv.height = h;
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < walls.length; i++) {
    if (!walls[i]) continue;
    out[i * 4] = 235; out[i * 4 + 1] = 40; out[i * 4 + 2] = 40;
  }
  cv.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0);
}

function rebuild() {
  if (!plan) return;
  const o = readOpts();
  $('v-tol').textContent = o.tol;
  $('v-min').textContent = o.minSize;
  $('v-thin').textContent = o.thin ? o.thin + ' px' : 'no';
  $('v-m').textContent = o.meters + ' m';
  $('v-h').textContent = o.wallHeight + ' m';
  $('swatch').style.background = `rgb(${wallColor.join(',')})`;
  const walls = buildWalls(plan, o);
  drawPreview(walls);
  const start = findStart(walls, plan.w, plan.h);
  viewer.build({ w: plan.w, h: plan.h, walls, start }, o);
}
const schedule = () => { clearTimeout(timer); timer = setTimeout(rebuild, 120); };

/** Ajusta los controles automáticos según el color de pared actual. */
function autoTune() {
  const mask = maskByColor(plan, wallColor, +$('tol').value);
  wallT = estimateThickness(mask, plan.w, plan.h);
  $('thin').value = darkThr ? 2 : chooseThin(fills);
}

async function loadSource(src) {
  try {
    const img = src instanceof HTMLCanvasElement ? src : await loadImage(src);
    plan = readImage(img);
  } catch (err) {
    console.error(err);
    status('No se pudo leer la imagen. Usa PNG, JPG o WebP.');
    return;
  }
  status('');
  const det = detectWall(plan);
  wallColor = det.color;
  $('tol').value = det.tol;
  fills = det.fills;
  darkThr = det.darkThr;
  autoTune();
  $('controls').hidden = false;
  viewer.reset();
  setMode('orbit');
  rebuild();
}

function setMode(m, at) {
  viewer.setMode(m, at);
  $('m-orbit').classList.toggle('active', m === 'orbit');
  $('m-walk').classList.toggle('active', m === 'walk');
  const touch = 'ontouchstart' in window;
  $('stickL').hidden = !(m === 'walk' && touch);
  $('crosshair').hidden = m !== 'walk';
  $('help').textContent = m === 'walk'
    ? (touch ? 'Joystick para moverte, arrastra para mirar.'
             : 'Clic en la vista para capturar el ratón. WASD/flechas = mover, Shift = correr, Esc = soltar.')
    : 'Arrastra para orbitar. Doble clic en el suelo para entrar al tour desde ese punto.';
}

for (const id of ['tol', 'onlyMain', 'furn', 'thin', 'min', 'meters', 'wh', 'ceiling']) {
  $(id).addEventListener('input', schedule);
}

// Elegir el color de pared haciendo clic en la miniatura
$('preview').addEventListener('click', e => {
  if (!plan) return;
  const r = $('preview').getBoundingClientRect();
  const x = Math.min(plan.w - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * plan.w)));
  const y = Math.min(plan.h - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * plan.h)));
  // el color más frecuente en un entorno 5x5 (evita bordes suavizados)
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
  wallColor = [plan.data[best.i], plan.data[best.i + 1], plan.data[best.i + 2]];
  autoTune();
  rebuild();
});

$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = ''; // permite volver a elegir el mismo archivo
  if (!f) return;
  status('Cargando ' + f.name + '…');
  loadSource(URL.createObjectURL(f));
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) { status('Cargando ' + f.name + '…'); loadSource(URL.createObjectURL(f)); }
});
$('sample').addEventListener('click', () => loadSource(samplePlan(false)));
$('sample2').addEventListener('click', () => loadSource(samplePlan(true)));
$('m-orbit').addEventListener('click', () => setMode('orbit'));
$('m-walk').addEventListener('click', () => setMode('walk'));
$('view').addEventListener('dblclick', e => {
  if (viewer.mode !== 'orbit') return;
  const p = viewer.pickFloor(e.clientX, e.clientY);
  if (p) setMode('walk', p);
});

// Joystick virtual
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
