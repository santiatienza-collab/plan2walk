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

/** Binariza y elimina componentes pequeños (texto, cotas, muebles sueltos). */
export function buildWalls({ w, h, gray }, { threshold, invert, minSize }) {
  const walls = new Uint8Array(w * h);
  for (let i = 0; i < walls.length; i++) {
    const dark = gray[i] < threshold;
    walls[i] = (invert ? !dark : dark) ? 1 : 0;
  }
  if (minSize > 0) removeSmall(walls, w, h, minSize);
  return walls;
}

function removeSmall(walls, w, h, minSize) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let s = 0; s < walls.length; s++) {
    if (!walls[s] || seen[s]) continue;
    const comp = [];
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const p = stack.pop();
      comp.push(p);
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (walls[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (comp.length < minSize) for (const p of comp) walls[p] = 0;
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
  g.font = '16px sans-serif'; g.fillStyle = '#333';
  g.fillText('Salón', 160, 180); g.fillText('Cocina', 160, 420); g.fillText('Dormitorio', 520, 190);
  return c;
}
