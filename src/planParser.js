// Convierte una imagen de plano 2D en una cuadrícula de paredes (1 = pared).

export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

/** Reduce la imagen y devuelve niveles de gris. */
export function toGray(img, maxDim = 900) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const k = Math.min(1, maxDim / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * k));
  const h = Math.max(1, Math.round(ih * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // transparencia -> blanco
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) | 0;
  }
  return { w, h, gray };
}

/** Umbral automático de Otsu. */
export function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (const g of gray) hist[g]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; th = t; }
  }
  return th;
}

function binarize({ w, h, gray }, threshold, invert) {
  const walls = new Uint8Array(w * h);
  for (let i = 0; i < walls.length; i++) {
    const dark = gray[i] < threshold;
    walls[i] = (invert ? !dark : dark) ? 1 : 0;
  }
  return walls;
}

/** Grosor típico de pared (px): moda de las longitudes de tramo >= 3 px. */
export function estimateThickness(plan, threshold, invert) {
  const { w, h } = plan;
  const walls = binarize(plan, threshold, invert);
  const hist = new Map();
  const add = n => { if (n >= 3 && n <= 60) hist.set(n, (hist.get(n) || 0) + 1); };
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x <= w; x++) {
      if (x < w && walls[y * w + x]) run++; else { add(run); run = 0; }
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y <= h; y++) {
      if (y < h && walls[y * w + x]) run++; else { add(run); run = 0; }
    }
  }
  let best = 0, t = 4;
  for (const [n, c] of hist) if (c > best) { best = c; t = n; }
  return t;
}

/** Filtro de ventana cuadrada separable (min = erosión, max = dilatación). */
function morph(src, w, h, r, takeMax) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const init = takeMax ? 0 : 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = init;
    for (let k = -r; k <= r; k++) {
      const xx = x + k;
      const s = xx < 0 || xx >= w ? 0 : src[y * w + xx];
      if (takeMax ? s > v : s < v) v = s;
    }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = init;
    for (let k = -r; k <= r; k++) {
      const yy = y + k;
      const s = yy < 0 || yy >= h ? 0 : tmp[yy * w + x];
      if (takeMax ? s > v : s < v) v = s;
    }
    out[y * w + x] = v;
  }
  return out;
}

/**
 * Binariza y limpia el plano.
 *  thin: radio de apertura; quita líneas más finas que 2*thin+1 px (muebles, cotas, arcos de puertas).
 *  onlyMain: conserva solo la estructura principal (descarta elementos sueltos).
 */
export function buildWalls(plan, { threshold, invert, minSize, thin = 0, onlyMain = false }) {
  const { w, h } = plan;
  let walls = binarize(plan, threshold, invert);
  if (thin > 0) walls = morph(morph(walls, w, h, thin, false), w, h, thin, true);
  filterComponents(walls, w, h, minSize, onlyMain);
  return walls;
}

/**
 * Elimina componentes pequeños (< minSize). Con onlyMain, además descarta todo lo que
 * queda fuera del recuadro de la estructura principal (cotas, leyendas, textos exteriores).
 * Los muebles/tabiques interiores separados por puertas se conservan.
 */
function filterComponents(walls, w, h, minSize, onlyMain) {
  const seen = new Uint8Array(w * h);
  const comps = [];
  const stack = [];
  for (let s = 0; s < walls.length; s++) {
    if (!walls[s] || seen[s]) continue;
    const cells = [];
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const p = stack.pop();
      cells.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (walls[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    comps.push({ cells, x0, x1, y0, y1 });
  }
  if (!comps.length) return;
  const largest = comps.reduce((m, c) => Math.max(m, c.cells.length), 0);
  // recuadro conjunto de las piezas grandes (el perímetro puede estar partido por puertas/ventanas)
  const main = { x0: w, x1: 0, y0: h, y1: 0 };
  for (const c of comps) {
    if (c.cells.length < largest * 0.1) continue;
    main.x0 = Math.min(main.x0, c.x0); main.x1 = Math.max(main.x1, c.x1);
    main.y0 = Math.min(main.y0, c.y0); main.y1 = Math.max(main.y1, c.y1);
  }
  const limit = Math.max(minSize, onlyMain ? largest * 0.003 : 0);
  for (const c of comps) {
    const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    const outside = onlyMain && (cx < main.x0 || cx > main.x1 || cy < main.y0 || cy > main.y1);
    if (outside || c.cells.length < limit) for (const p of c.cells) walls[p] = 0;
  }
}

/** Fusiona celdas de pared en rectángulos (menos geometría). */
export function greedyRects(walls, w, h) {
  const used = new Uint8Array(w * h);
  const rects = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!walls[i] || used[i]) continue;
      let x2 = x;
      while (x2 < w && walls[y * w + x2] && !used[y * w + x2]) x2++;
      let y2 = y + 1;
      outer: while (y2 < h) {
        for (let k = x; k < x2; k++) {
          if (!walls[y2 * w + k] || used[y2 * w + k]) break outer;
        }
        y2++;
      }
      for (let yy = y; yy < y2; yy++) for (let xx = x; xx < x2; xx++) used[yy * w + xx] = 1;
      rects.push({ x, y, w: x2 - x, h: y2 - y });
    }
  }
  return rects;
}

/** Punto abierto más alejado de las paredes dentro del área dibujada. */
export function findStart(walls, w, h) {
  let minX = w, maxX = 0, minY = h, maxY = 0, any = false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (walls[y * w + x]) {
      any = true;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (!any) return { x: w / 2, y: h / 2 };
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = walls[i] ? 0 : INF;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1);
    if (y > 0) d[i] = Math.min(d[i], d[i - w] + 1);
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 1);
    if (y < h - 1) d[i] = Math.min(d[i], d[i + w] + 1);
  }
  let best = -1, bx = w / 2, by = h / 2;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const v = d[y * w + x];
    if (v < INF && v > best) { best = v; bx = x; by = y; }
  }
  return { x: bx + 0.5, y: by + 0.5 };
}

/** Plano de ejemplo dibujado en un canvas. */
export function samplePlan() {
  const c = document.createElement('canvas');
  c.width = 800; c.height = 560;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 560);
  g.strokeStyle = '#111'; g.lineWidth = 10; g.lineCap = 'square';
  const L = (a, b, c2, d) => { g.beginPath(); g.moveTo(a, b); g.lineTo(c2, d); g.stroke(); };
  g.strokeRect(50, 50, 700, 460);
  L(400, 50, 400, 200); L(400, 280, 400, 510);
  L(50, 300, 230, 300); L(290, 300, 400, 300);
  L(400, 330, 560, 330); L(620, 330, 750, 330);
  L(580, 330, 580, 510);
  g.fillStyle = '#fff'; g.fillRect(200, 44, 90, 12); g.fillRect(560, 504, 80, 12);
  // ruido: muebles, cotas, puertas y elementos sueltos
  g.lineWidth = 2;
  g.strokeRect(90, 330, 120, 60); g.strokeRect(100, 440, 90, 40);
  g.strokeRect(440, 90, 100, 70); g.strokeRect(620, 360, 90, 50);
  g.beginPath(); g.arc(230, 300, 60, 0, Math.PI / 2); g.stroke();
  L(50, 20, 750, 20); L(50, 14, 50, 26); L(750, 14, 750, 26);
  g.strokeRect(770, 200, 20, 20); g.strokeRect(10, 530, 30, 20);
  g.font = '16px sans-serif'; g.fillStyle = '#333';
  g.fillText('Salón', 160, 180); g.fillText('Cocina', 160, 420); g.fillText('Dormitorio', 520, 190);
  return c;
}
