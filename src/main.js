import { Viewer } from './viewer.js';
import { loadImage, toGray, otsu, buildWalls, estimateThickness, findStart, samplePlan } from './planParser.js';

const $ = id => document.getElementById(id);
const viewer = new Viewer($('view'));
let gray = null, timer = null;

function readOpts() {
  return {
    threshold: +$('th').value, invert: $('invert').checked, minSize: +$('min').value, thin: +$('thin').value, onlyMain: $('onlyMain').checked,
    meters: +$('meters').value, wallHeight: +$('wh').value, ceiling: $('ceiling').checked,
  };
}

function rebuild() {
  if (!gray) return;
  const o = readOpts();
  $('v-th').textContent = o.threshold;
  $('v-min').textContent = o.minSize;
  $('v-thin').textContent = o.thin ? o.thin + ' px' : 'no';
  $('v-m').textContent = o.meters + ' m';
  $('v-h').textContent = o.wallHeight + ' m';
  const walls = buildWalls(gray, o);
  const start = findStart(walls, gray.w, gray.h);
  viewer.build({ w: gray.w, h: gray.h, walls, start }, o);
}
const schedule = () => { clearTimeout(timer); timer = setTimeout(rebuild, 120); };

const status = msg => { $('status').textContent = msg || ''; };

async function loadSource(src) {
  try {
    const img = src instanceof HTMLCanvasElement ? src : await loadImage(src);
    gray = toGray(img);
  } catch (err) {
    console.error(err);
    status('No se pudo leer la imagen. Usa PNG, JPG o WebP.');
    return;
  }
  status('');
  $('th').value = otsu(gray.gray);
  // radio automático: ~1/3 del grosor típico de pared
  $('thin').value = Math.min(8, Math.max(0, Math.round(estimateThickness(gray, +$('th').value, $('invert').checked) / 3)));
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

for (const id of ['th', 'invert', 'min', 'thin', 'onlyMain', 'meters', 'wh', 'ceiling']) $(id).addEventListener('input', schedule);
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
$('sample').addEventListener('click', () => loadSource(samplePlan()));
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
