// Convierte una imagen de plano 2D (blanco y negro o a color) en una cuadrícula de paredes (1 = pared).

export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

/** Reduce la imagen (máx. maxDim px) y devuelve sus píxeles RGBA sobre fondo blanco. */
export function readImage(img, maxDim = 1400) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const k = Math.min(3, maxDim / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * k));
  const h = Math.max(1, Math.round(ih * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // transparencia -> blanco
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { w, h, data: ctx.getImageData(0, 0, w, h).data, canvas: c };
}

/* ---------- morfología rápida con imagen integral (coste O(n) por pasada) ---------- */

function boxSum(src, w, h, r) {
  const W = w + 1;
  const sat = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + row;
    }
  }
  const out = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
    }
  }
  return out;
}

function erode(src, w, h, r) {
  const full = (2 * r + 1) ** 2, s = boxSum(src, w, h, r), out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = s[i] === full ? 1 : 0;
  return out;
}

function dilate(src, w, h, r) {
  const s = boxSum(src, w, h, r), out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = s[i] > 0 ? 1 : 0;
  return out;
}

/** Apertura: elimina lo más fino que (2r+1) px. */
export function open(src, w, h, r) {
  return dilate(erode(src, w, h, r), w, h, r);
}

/** Componentes conexos (8 vecinos) de una máscara. */
export function components(mask, w, h) {
  const seen = new Uint8Array(w * h), comps = [], stack = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    const cells = [];
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const p = stack.pop();
      cells.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    comps.push({ cells, x0, x1, y0, y1 });
  }
  return comps;
}

/* ---------- detección del color de las paredes ---------- */

const dist2 = (r, g, b, c) => (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;

/** Distancia entre colores: diferencia de luminosidad + 2x diferencia de tono/saturación. */
function colorDist(r, g, b, c) {
  const l = 0.299 * r + 0.587 * g + 0.114 * b, lc = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const dr = (r - l) - (c[0] - lc), dg = (g - l) - (c[1] - lc), db = (b - l) - (c[2] - lc);
  return Math.sqrt((l - lc) ** 2 + 4 * (dr * dr + dg * dg + db * db));
}

/**
 * Busca los colores planos más frecuentes del plano y elige el de las paredes:
 * el que forma la estructura fina y conectada más grande (sin contar líneas de 1-2 px
 * ni rellenos enormes como suelos).
 * Devuelve { color:[r,g,b], tol }.
 */
export function detectWall(plan, debug) {
  const { w, h, data } = plan, n = w * h;

  // 1) colores dominantes (histograma de 4 bits por canal)
  const cnt = new Float64Array(4096), sr = new Float64Array(4096), sg = new Float64Array(4096), sb = new Float64Array(4096);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    cnt[k]++; sr[k] += r; sg[k] += g; sb[k] += b;
  }
  const bins = [...cnt.keys()].filter(k => cnt[k] > n * 0.0008).sort((a, b) => cnt[b] - cnt[a]);
  let centers = [];
  for (const k of bins) {
    const c = [sr[k] / cnt[k], sg[k] / cnt[k], sb[k] / cnt[k]];
    if (centers.every(o => dist2(c[0], c[1], c[2], o) > 40 * 40)) centers.push(c);
    if (centers.length >= 12) break;
  }
  if (!centers.length) return { color: [0, 0, 0], tol: 60 };

  // 2) asignar y refinar (k-means)
  const labels = new Uint8Array(n);
  for (let it = 0; it < 3; it++) {
    const acc = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      let best = 0, bd = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = dist2(r, g, b, centers[c]);
        if (d < bd) { bd = d; best = c; }
      }
      labels[i] = best;
      const a = acc[best]; a[0] += r; a[1] += g; a[2] += b; a[3]++;
    }
    centers = centers.map((c, j) => (acc[j][3] ? [acc[j][0] / acc[j][3], acc[j][1] / acc[j][3], acc[j][2] / acc[j][3]] : c));
  }

  // 3) puntuar cada color
  const bigR = Math.max(3, Math.round(Math.min(w, h) * 0.02));
  // el color más frecuente es el fondo del plano: nunca son las paredes
  const total = new Float64Array(centers.length);
  for (let i = 0; i < n; i++) total[labels[i]]++;
  const bg = total.indexOf(Math.max(...total));
  let bestScore = -1, bestIdx = bg === 0 ? 1 : 0, fallback = -1, fbIdx = bestIdx, fills = 0;
  const fillSet = [];
  centers.forEach((c, j) => {
    if (j === bg) return;
    const mask = new Uint8Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) if (labels[i] === j) { mask[i] = 1; count++; }
    if (count < n * 0.002) return;
    const big = open(mask, w, h, bigR);
    let bigCount = 0;
    for (let i = 0; i < n; i++) bigCount += big[i];
    if (bigCount > count * 0.2) { if (bigCount > n * 0.015) { fills++; fillSet.push(j); } return; } // relleno de estancias o suelos, no paredes
    // área sólida de >= 3 px (sin rellenos enormes): las paredes son bandas anchas y planas;
    // el suavizado de bordes, las líneas finas y el texto no llegan a 3 px
    const solid = open(mask, w, h, 1);
    let score = 0;
    for (let i = 0; i < n; i++) if (solid[i] && !big[i]) score++;
    // el trazo de la pared es lo que más contrasta con el fondo; el halo del suavizado queda a medio camino
    const bgC = centers[bg], cdist = colorDist(bgC[0], bgC[1], bgC[2], c);
    // (solo con fondo oscuro o de color: con fondo blanco hay paredes de gris claro con contorno negro)
    const bgLuma = 0.299 * bgC[0] + 0.587 * bgC[1] + 0.114 * bgC[2];
    if (bgLuma < 170) score = Math.round(score * Math.min(1, cdist / 160) ** 2);
    if (score > bestScore) { bestScore = score; bestIdx = j; }
    // alternativa para planos de líneas muy finas: prioriza el color oscuro
    let fine = 0;
    for (let i = 0; i < n; i++) if (mask[i] && !big[i]) fine++;
    const luma = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const fs = fine * (1 + (1 - luma / 255));
    if (fs > fallback) { fallback = fs; fbIdx = j; }
    if (debug) debug.push({ c: c.map(Math.round).join(','), bigPct: +(bigCount / count).toFixed(2), score });
  });
  const idx = bestScore >= n * 0.0015 ? bestIdx : fbIdx;
  let color = centers[idx].map(Math.round);
  const bgc = centers[bg];

  // refinado: el color real y su dispersión salen del núcleo sólido de la pared (>= 5 px de ancho),
  // porque el suavizado reparte una misma banda gris entre varios colores cercanos
  const rough = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], d = colorDist(r, g, b, color);
    rough[i] = d <= 32 && d < colorDist(r, g, b, bgc) ? 1 : 0; // más cerca de la pared que del fondo
  }
  let core = open(rough, w, h, 2);
  let coreN = 0;
  for (let i = 0; i < n; i++) coreN += core[i];
  if (coreN < 50) { core = open(rough, w, h, 1); coreN = 0; for (let i = 0; i < n; i++) coreN += core[i]; }
  let tol;
  if (coreN >= 50) {
    let sr2 = 0, sg2 = 0, sb2 = 0;
    for (let i = 0; i < n; i++) if (core[i]) { sr2 += data[i * 4]; sg2 += data[i * 4 + 1]; sb2 += data[i * 4 + 2]; }
    color = [Math.round(sr2 / coreN), Math.round(sg2 / coreN), Math.round(sb2 / coreN)];
    const dd = [];
    for (let i = 0; i < n; i += 1) if (core[i]) dd.push(colorDist(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], color));
    dd.sort((x, y) => x - y);
    const p90 = dd[Math.floor(dd.length * 0.9)] || 0;
    tol = p90 * 1.6 + 8;
  } else {
    tol = colorDist(bgc[0], bgc[1], bgc[2], color) * 0.35;
  }
  // nunca tanto como para incluir el fondo
  tol = Math.round(Math.max(20, Math.min(tol, colorDist(bgc[0], bgc[1], bgc[2], color) * 0.6, 90)));
  // fondo oscuro o de color (planos tipo blueprint): las líneas finas se ven muy atenuadas por el suavizado
  if (0.299 * bgc[0] + 0.587 * bgc[1] + 0.114 * bgc[2] < 170) tol = Math.min(Math.round(colorDist(bgc[0], bgc[1], bgc[2], color) * 0.8), 130);
  // paredes dibujadas como banda gris claro con contorno negro (o rayado negro): el contorno también
  // es pared. Se usa solo si existe una cantidad apreciable de negro neutro
  const wl = 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2];
  let darkN = 0;
  for (let i = 0; i < n; i++) if (isDark(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])) darkN++;
  const darkThr = wl >= 150 && Math.max(...color) - Math.min(...color) < 30 && darkN >= n * 0.004 ? DARK : 0;
  // fills: nº de colores de relleno de estancias (plano comercial a color, con muebles dibujados)
  const darkBg = 0.299 * bgc[0] + 0.587 * bgc[1] + 0.114 * bgc[2] < 170; // blueprint: trazos claros sobre fondo oscuro
  // dibujo lineal CAD: tinta negra casi toda en trazos finos (poca área sólida), fondo blanco, sin rellenos
  let cad = false;
  if (!darkBg && !darkThr && fills === 0 && 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2] < 80) {
    const ink = inkMask(plan);
    let ni = 0;
    for (let i = 0; i < n; i++) ni += ink[i];
    const solid = open(ink, w, h, 2);
    let ns = 0;
    for (let i = 0; i < n; i++) ns += solid[i];
    cad = ni > 2000 && ns / ni < 0.2;
  }
  return { color, tol, fills, darkThr, darkBg, fillSet, labels, bg, cad };
}

const DARK = 100;
const isDark = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b < DARK && Math.max(r, g, b) - Math.min(r, g, b) < 40;

/** Máscara de los píxeles cuyo color está a menos de tol del color de pared. */
export function maskByColor(plan, color, tol) {
  const { w, h, data } = plan, mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = colorDist(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], color) <= tol ? 1 : 0;
  }
  return mask;
}

/**
 * Grosor típico de pared (px) por granulometría: se abre la máscara con ventanas cada vez
 * mayores y se busca dónde desaparece más área tras las líneas finas. Ahí están las paredes.
 */
export function estimateThickness(mask, w, h) {
  const sum = m => { let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n; };
  // sin rellenos grandes (suelos, habitaciones grises) que falsearían la medida
  const big = open(mask, w, h, Math.max(3, Math.round(Math.min(w, h) * 0.02)));
  mask = mask.map((v, i) => (big[i] ? 0 : v));
  const A = [sum(mask)];
  for (let r = 1; r <= 12; r++) {
    A[r] = sum(open(mask, w, h, r));
    if (A[r] < A[0] * 0.01) break;
  }
  let best = 0, bi = 0;
  for (let r = 2; r < A.length; r++) {
    const drop = A[r - 1] - A[r];
    if (drop > best) { best = drop; bi = r; }
  }
  if (!bi || best < (A[1] || 1) * 0.04) return 3; // sin grosor claro: líneas finas
  return 2 * bi - 1;
}

/**
 * Radio de limpieza de líneas finas. Los planos comerciales (varios colores de relleno) dibujan
 * los muebles con línea fina y necesitan más limpieza; los técnicos tienen tabiques finos que
 * hay que conservar.
 */
export const chooseThin = fills => (fills >= 3 ? 2 : 1);

/** Quita piezas macizas y compactas (muebles, sanitarios) que no sean paredes largas. */
function removeFurniture(mask, w, h, t) {
  const r = Math.max(2, Math.ceil((1.8 * t - 1) / 2));
  const blobs = open(mask, w, h, r);
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const extent = Math.max(x1 - x0, y1 - y0, 1);
  for (const c of components(blobs, w, h)) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    const compact = Math.max(bw, bh) < extent * 0.3;
    const squarish = Math.max(bw, bh) / Math.min(bw, bh) <= 2.6; // los tramos de pared son alargados
    if (compact && squarish) for (const p of c.cells) mask[p] = 0;
  }
}

/**
 * Quita los arcos de las puertas. Lo grueso (muros) no se toca. De lo fino solo se conserva lo que
 * forma un tramo recto largo (tabiques): la cresta de un arco apenas mide ~1 m y va curvándose,
 * y su hoja es un tramo corto. El paso de la puerta queda libre.
 */
export function removeDoors(walls, w, h, info) {
  const thick = open(walls, w, h, 5);
  const L = Math.max(48, Math.round(Math.min(w, h) * 0.05));
  const keep = straightRuns(walls, w, h, L);
  if (info) info.arcs = new Uint8Array(w * h);
  for (let i = 0; i < walls.length; i++) {
    if (walls[i] && !thick[i] && !keep[i]) { walls[i] = 0; if (info) info.arcs[i] = 1; }
  }
}

/** Apertura morfológica pública (quita lo más fino que 2r+1 px). */
export const openMask = (mask, w, h, r) => open(mask, w, h, r);

/** Tinta negra neutra del plano (trazos de dibujo lineal). */
export function inkMask(plan, thr = 150) {
  const { w, h, data } = plan, out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    const r0 = data[i * 4], g0 = data[i * 4 + 1], b0 = data[i * 4 + 2];
    if (0.299 * r0 + 0.587 * g0 + 0.114 * b0 < thr && Math.max(r0, g0, b0) - Math.min(r0, g0, b0) < 60) out[i] = 1;
  }
  return out;
}

/** Dilatación 1D (a lo largo de y si vertical, de x si no): 1 si hay algún 1 a distancia <= r. */
function dil1(src, w, h, r, vertical) {
  const out = new Uint8Array(w * h), n1 = vertical ? h : w, n2 = vertical ? w : h;
  const at = (a, b) => (vertical ? b * w + a : a * w + b); // a = línea, b = posición
  for (let a = 0; a < n2; a++) {
    const pre = new Int32Array(n1 + 1);
    for (let b = 0; b < n1; b++) pre[b + 1] = pre[b] + src[at(vertical ? a : b, vertical ? b : a)];
    for (let b = 0; b < n1; b++) {
      const lo = Math.max(0, b - r), hi = Math.min(n1, b + r + 1);
      if (pre[hi] - pre[lo] > 0) out[at(vertical ? a : b, vertical ? b : a)] = 1;
    }
  }
  return out;
}
function ero1(src, w, h, r, vertical) {
  const inv = new Uint8Array(src.length);
  for (let i = 0; i < inv.length; i++) inv[i] = src[i] ? 0 : 1;
  const d = dil1(inv, w, h, r, vertical);
  for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1;
  return d;
}
/** Marca los píxeles que pertenecen a un tramo de longitud >= minLen a lo largo del eje. */
function runs1(src, w, h, minLen, vertical) {
  const out = new Uint8Array(w * h), n1 = vertical ? h : w, n2 = vertical ? w : h;
  for (let a = 0; a < n2; a++) {
    let b = 0;
    while (b < n1) {
      const idx = k => (vertical ? k * w + a : a * w + k);
      if (!src[idx(b)]) { b++; continue; }
      let e = b;
      while (e < n1 && src[idx(e)]) e++;
      if (e - b >= minLen) for (let k = b; k < e; k++) out[idx(k)] = 1;
      b = e;
    }
  }
  return out;
}

/** Grosor típico del trazo (px): moda de las longitudes de tramo de tinta, de 1 a 10. */
export function strokeWidth(ink, w, h) {
  const hist = new Array(12).fill(0);
  const add = len => { if (len >= 1 && len <= 10) hist[len]++; };
  for (let y = 0; y < h; y += 2) { let run = 0; for (let x = 0; x <= w; x++) { if (x < w && ink[y * w + x]) run++; else { add(run); run = 0; } } }
  for (let x = 0; x < w; x += 2) { let run = 0; for (let y = 0; y <= h; y++) { if (y < h && ink[y * w + x]) run++; else { add(run); run = 0; } } }
  let best = 2, bc = -1;
  for (let k = 1; k <= 10; k++) if (hist[k] > bc) { bc = hist[k]; best = k; }
  return best;
}

/**
 * Segmentos rectos largos de la tinta, horizontales o verticales. Los tramos de píxeles de filas (o columnas)
 * contiguas que se solapan se funden en una sola línea. Devuelve { pos, a, b, n } con pos = coordenada
 * perpendicular media, [a, b] = extensión y n = grosor del trazo.
 */
export function extractLines(ink, w, h, L, vertical) {
  const n1 = vertical ? h : w, n2 = vertical ? w : h;
  const lines = [];
  let active = [];
  for (let a = 0; a < n2; a++) {
    const segs = [];
    let b = 0;
    while (b < n1) {
      const v = k => ink[vertical ? k * w + a : a * w + k];
      if (!v(b)) { b++; continue; }
      let e = b;
      while (e < n1 && v(e)) e++;
      if (e - b >= L) segs.push([b, e - 1]);
      b = e;
    }
    const next = [];
    for (const [s0, s1] of segs) {
      let host = null;
      for (const ln of active) {
        if (ln.last !== a - 1) continue;
        const ov = Math.min(s1, ln.b) - Math.max(s0, ln.a);
        if (ov >= 0.5 * Math.min(s1 - s0, ln.b - ln.a)) { host = ln; break; }
      }
      if (host) { host.sum += a; host.n++; host.a = Math.min(host.a, s0); host.b = Math.max(host.b, s1); host.last = a; next.push(host); }
      else { const ln = { sum: a, n: 1, a: s0, b: s1, last: a }; lines.push(ln); next.push(ln); }
    }
    active = next;
  }
  return lines.map(l => ({ pos: l.sum / l.n, a: l.a, b: l.b, n: l.n }));
}

/**
 * Agrupa líneas paralelas próximas y solapadas: dos o más forman un muro hueco. Las líneas sueltas (cotas,
 * marcos de ventana aislados) se descartan. Devuelve rectángulos { pos0, pos1, a, b } (pos = perpendicular).
 */
export function groupWalls(lines, gapMax, minOverlap = 0.4) {
  const sorted = lines.slice().sort((p, q) => p.pos - q.pos);
  const groups = [];
  for (const ln of sorted) {
    let g = null;
    for (const cand of groups) {
      if (ln.pos - cand.maxPos > gapMax + ln.n) continue;
      if (cand.lines.some(o => Math.min(o.b, ln.b) - Math.max(o.a, ln.a) >= minOverlap * Math.min(o.b - o.a, ln.b - ln.a))) { g = cand; break; }
    }
    if (g) { g.lines.push(ln); g.maxPos = Math.max(g.maxPos, ln.pos); }
    else groups.push({ lines: [ln], maxPos: ln.pos });
  }
  const out = [];
  for (const g of groups) {
    if (g.lines.length < 2) continue;
    const pos0 = Math.min(...g.lines.map(l => l.pos - l.n / 2)), pos1 = Math.max(...g.lines.map(l => l.pos + l.n / 2));
    // extensión: unión de los tramos largos del grupo (un muro con ventanas llega en varios tramos);
    // los tramos cortos (extensiones de cotas, salientes) no la alargan
    const longest = Math.max(...g.lines.map(l => l.b - l.a));
    const big = g.lines.filter(l => l.b - l.a >= 0.3 * longest);
    out.push({ pos0, pos1, a: Math.min(...big.map(l => l.a)), b: Math.max(...big.map(l => l.b)) });
  }
  return out;
}

/**
 * Muros de dibujo lineal CAD: cada muro son 2-5 líneas finas paralelas sin relleno. Se buscan los segmentos
 * rectos largos, se agrupan los paralelos cercanos y se dibuja cada grupo como una banda. Las líneas sueltas
 * (cotas, texto, extensiones) no forman muro y se descartan.
 */
export function lineArtRects(plan) {
  const { w, h } = plan;
  const ink = inkMask(plan);
  const lw = strokeWidth(ink, w, h);
  const L = Math.max(50, Math.round(Math.min(w, h) * 0.05));
  const gapMax = Math.max(10, Math.round(7 * lw));
  const rects = [];
  for (const vertical of [false, true]) {
    for (const rc of groupWalls(extractLines(ink, w, h, L, vertical), gapMax)) rects.push({ vertical, ...rc });
  }
  return rects;
}

/** Máscara de píxeles con las bandas de muro de lineArtRects. */
export function rectsToMask(rects, w, h) {
  const out = new Uint8Array(w * h);
  for (const r of rects) {
    const p0 = Math.max(0, Math.floor(r.pos0)), p1 = Math.min((r.vertical ? w : h) - 1, Math.ceil(r.pos1));
    const a0 = Math.max(0, r.a), a1 = Math.min((r.vertical ? h : w) - 1, r.b);
    for (let pp = p0; pp <= p1; pp++) for (let aa = a0; aa <= a1; aa++) out[r.vertical ? aa * w + pp : pp * w + aa] = 1;
  }
  return out;
}

export function lineArtBand(plan) { return rectsToMask(lineArtRects(plan), plan.w, plan.h); }

/** Líneas oscuras del plano que no son muro (arcos de puertas, muebles, texto), separadas de los muros. */
export function darkLines(plan, wallsMask, thr = 140) {
  const { w, h, data } = plan, out = new Uint8Array(w * h), near = dilate(wallsMask, w, h, 3);
  for (let i = 0; i < out.length; i++) {
    if (near[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (plan.darkBg) { if (lum > 150) out[i] = 1; } // fondo oscuro: el trazo es claro
    else if (lum < thr && Math.max(r, g, b) - Math.min(r, g, b) < 60) out[i] = 1;
  }
  return out;
}

/**
 * Arcos de puerta dibujados solos (sin la hoja), como en los planos CAD: un trazo cuyos píxeles caen sobre una
 * circunferencia centrada en una esquina de su recuadro y que abarca ~90°. El centro es la bisagra; el extremo
 * del arco pegado a un muro es el otro lado del hueco, y el otro extremo marca hacia dónde se abre.
 */
export function findPureArcs(lines, wallMask, w, h) {
  const out = [];
  const near = dilate(wallMask, w, h, 6);
  for (const c of components(lines, w, h)) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    if (bw < 18 || bh < 18 || bw > 260 || bh > 260 || bw / bh < 0.75 || bw / bh > 1.33) continue;
    if (c.cells.length > 3.2 * (bw + bh)) continue; // un arco es un trazo fino, no una mancha
    const R = (bw + bh) / 2;
    const pts = c.cells.map(q => [(q % w) + 0.5, ((q / w) | 0) + 0.5]);
    const corners = [[c.x0, c.y0], [c.x1 + 1, c.y0], [c.x1 + 1, c.y1 + 1], [c.x0, c.y1 + 1]];
    let best = null;
    for (const [cx, cy] of corners) {
      let on = 0, amin = Infinity, amax = -Infinity, pmin = null, pmax = null;
      const angs = [];
      for (const [px, py] of pts) {
        const d = Math.hypot(px - cx, py - cy);
        if (Math.abs(d - R) <= Math.max(2.5, 0.07 * R)) {
          on++;
          const a = Math.atan2(py - cy, px - cx);
          angs.push(a);
        }
      }
      if (on < 0.8 * pts.length) continue;
      // abarca ~90° (tramo angular contiguo respecto al centro)
      angs.sort((x, y) => x - y);
      let span = angs[angs.length - 1] - angs[0];
      if (span > Math.PI) { // el tramo cruza ±180°: se mide por el hueco mayor entre ángulos consecutivos
        let gap = 0;
        for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
        gap = Math.max(gap, angs[0] + 2 * Math.PI - angs[angs.length - 1]);
        span = 2 * Math.PI - gap;
      }
      const deg = (span * 180) / Math.PI;
      if (deg < 68 || deg > 112) continue;
      for (const [px, py] of pts) {
        const a = Math.atan2(py - cy, px - cx);
        if (a < amin) { amin = a; pmin = [px, py]; }
        if (a > amax) { amax = a; pmax = [px, py]; }
      }
      if (!best || on > best.on) best = { cx, cy, on, e1: pmin, e2: pmax };
    }
    if (!best) continue;
    // extremos por ángulo extremo: si el arco cruza ±180° los extremos son los dos puntos más alejados entre sí
    let e1 = best.e1, e2 = best.e2, dmax = -1;
    for (const a of [pts[0], ...pts]) for (const b of pts) { const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (d > dmax) { dmax = d; e1 = a; e2 = b; } }
    const touch = e => { const i = Math.min(w - 1, Math.max(0, Math.round(e[0]))), j = Math.min(h - 1, Math.max(0, Math.round(e[1]))); return near[j * w + i]; };
    const t1 = touch(e1), t2 = touch(e2);
    if (!t1 && !t2) continue; // un arco de puerta termina en el muro
    const strike = t1 && !t2 ? e1 : t2 && !t1 ? e2 : e1, open = strike === e1 ? e2 : e1;
    const sx = open[0] - best.cx, sy = open[1] - best.cy, sl = Math.hypot(sx, sy) || 1;
    out.push({ R, hinge: { x: best.cx, y: best.cy }, strike: { x: strike[0], y: strike[1] }, swing: { x: sx / sl, y: sy / sl } });
  }
  return out;
}

/**
 * Busca arcos de apertura de puertas entre lo que el filtro descartó. Un arco es un cuarto de círculo:
 * tres esquinas de su recuadro tocan trazo y la cuarta (opuesta a la bisagra) queda vacía. La bisagra
 * es la esquina opuesta a la vacía; el lado de la hoja abierta tiene trazo y el lado del hueco no.
 */
export function findDoorArcs(mask, w, h) {
  const out = [];
  for (const c of components(mask, w, h)) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    if (bw < 14 || bh < 14 || bw > 260 || bh > 260) continue;
    const ratio = bw / bh, density = c.cells.length / (bw + bh);
    if (ratio < 0.6 || ratio > 1.7 || density < 0.7 || density > 5.5) continue;
    const R = (bw + bh) / 2;
    const C = [[c.x0, c.y0], [c.x1 + 1, c.y0], [c.x1 + 1, c.y1 + 1], [c.x0, c.y1 + 1]];
    const pts = c.cells.map(p => [(p % w) + 0.5, ((p / w) | 0) + 0.5]);
    const dmin = C.map(([cx, cy]) => Math.min(...pts.map(([px, py]) => Math.hypot(px - cx, py - cy))));
    let D = 0;
    for (let i = 1; i < 4; i++) if (dmin[i] > dmin[D]) D = i;
    const H = (D + 2) % 4, A1 = (H + 1) % 4, A2 = (H + 3) % 4;
    if (dmin[D] < 0.22 * R) continue; // no es un cuarto de círculo
    if (dmin[H] > 0.2 * R + 3 || dmin[A1] > 0.2 * R + 3 || dmin[A2] > 0.2 * R + 3) continue;
    const near = (a, b) => {
      let n = 0;
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
      for (const [px, py] of pts) {
        const u = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / L2));
        if (Math.hypot(px - (a[0] + dx * u), py - (a[1] + dy * u)) <= 2.5) n++;
      }
      return n;
    };
    const n1 = near(C[H], C[A1]), n2 = near(C[H], C[A2]);
    const leaf = n1 >= n2 ? A1 : A2, chord = leaf === A1 ? A2 : A1;
    const sx = C[leaf][0] - C[H][0], sy = C[leaf][1] - C[H][1], sl = Math.hypot(sx, sy) || 1;
    out.push({
      R, hinge: { x: C[H][0], y: C[H][1] }, strike: { x: C[chord][0], y: C[chord][1] },
      swing: { x: sx / sl, y: sy / sl },
    });
  }
  return out;
}

/**
 * Paredes de la envolvente en planos con habitaciones coloreadas: donde el color de una habitación toca el
 * exterior blanco hay una pared, aunque el dibujo la represente con una línea fina que los filtros quitan.
 * Solo en el borde con el exterior: entre habitaciones abiertas (pasillo, comedor) no se inventan muros.
 */
export function envelopeWalls(plan, det, walls) {
  const { w, h, data } = plan, n = w * h;
  if (!det.fillSet || !det.fillSet.length) return null;
  const fill = new Uint8Array(n);
  const inFill = new Set(det.fillSet);
  for (let i = 0; i < n; i++) if (inFill.has(det.labels[i])) fill[i] = 1;
  // se cierran los huecos que dejan muebles y textos dentro del relleno
  const rr = Math.max(4, Math.round(Math.min(w, h) * 0.008));
  // y se descartan los trazos finos (cotas, texto) que caen en el mismo color: solo cuentan regiones anchas
  const closed = open(erode(dilate(fill, w, h, rr), w, h, rr), w, h, Math.max(6, rr));

  // exterior: blanco conectado con el borde de la imagen
  const white = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r0 = data[i * 4], g0 = data[i * 4 + 1], b0 = data[i * 4 + 2];
    if (0.299 * r0 + 0.587 * g0 + 0.114 * b0 > 235 && Math.max(r0, g0, b0) - Math.min(r0, g0, b0) < 25) white[i] = 1;
  }
  const ext = new Uint8Array(n), stack = [];
  const push = i => { if (white[i] && !ext[i]) { ext[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  // borde exterior del relleno cerrado: el relleno cerca del exterior
  const nearExt = dilate(ext, w, h, Math.max(6, Math.round(rr * 1.4)));
  const inner = erode(closed, w, h, 2);
  const edge = new Uint8Array(n);
  for (let i = 0; i < n; i++) edge[i] = closed[i] && !inner[i] && nearExt[i] ? 1 : 0;
  // solo tramos rectos largos (un borde de pared), y donde aún no hay pared
  const L = Math.max(50, Math.round(Math.min(w, h) * 0.045));
  const runs = straightRuns(edge, w, h, L);
  const have = dilate(walls, w, h, 7);
  const add = new Uint8Array(n);
  for (let i = 0; i < n; i++) add[i] = edge[i] && runs[i] && !have[i] ? 1 : 0;
  return dilate(add, w, h, 2);
}

/**
 * Obtiene las paredes del plano.
 *  color/tol: color de pared y tolerancia.
 *  thin: radio de apertura (quita líneas finas: contornos de muebles, cotas, arcos de puertas).
 *  furniture: quita piezas macizas compactas.
 *  onlyMain: descarta lo que queda fuera de la vivienda (logos, leyendas, miniaturas).
 */
export function buildWalls(plan, { color, tol, minSize, thin = 0, close = 1, darkThr = 0, doors = true, furniture = false, onlyMain = false, preMask = null }, info) {
  const { w, h } = plan;
  let walls = preMask ? Uint8Array.from(preMask) : maskByColor(plan, color, tol);
  if (darkThr && !preMask) {
    // solo el negro pegado a la banda de pared (su contorno o rayado); el de los muebles no
    const near = dilate(open(walls, w, h, 1), w, h, 4), d = plan.data; // ancla: bandas de >= 3 px, no el suavizado de bordes
    const dark = new Uint8Array(walls.length);
    for (let i = 0; i < walls.length; i++) {
      if (isDark(d[i * 4], d[i * 4 + 1], d[i * 4 + 2])) dark[i] = 1;
      if (near[i] && !walls[i] && dark[i]) walls[i] = 1;
    }
    // tabiques dibujados en negro macizo: barras de >= 5 px, largas y rectas (los sanitarios, camas y
    // muebles son manchas cortas o líneas de 1-2 px)
    // las líneas dobles (dos trazos con un hueco claro) se cierran para formar una sola barra
    const bars = open(erode(dilate(dark, w, h, 3), w, h, 3), w, h, 2);
    const barRuns = straightRuns(bars, w, h, 40);
    const minLen = Math.max(80, Math.round(Math.min(w, h) * 0.09));
    const nearWall = dilate(open(walls, w, h, 2), w, h, 6); // un tabique termina pegado a un muro; una cama o un mueble, no
    const add = [];
    for (const c of components(bars, w, h)) {
      if (Math.max(c.x1 - c.x0, c.y1 - c.y0) < minLen || orthogonality(c, barRuns) < 0.8) continue;
      if (c.cells.some(p => nearWall[p])) add.push(c);
    }
    for (const c of add) for (const p of c.cells) walls[p] = 1;
  }
  // rellena huecos finos (rayado de los muros, dobles líneas) antes de quitar líneas finas
  if (close > 0) walls = erode(dilate(walls, w, h, close), w, h, close);
  if (thin > 0) walls = open(walls, w, h, thin);
  if (doors) removeDoors(walls, w, h, info);
  if (furniture) {
    // rellenos grandes (suelos o habitaciones del mismo tono)
    const fills = open(walls, w, h, Math.max(3, Math.round(Math.min(w, h) * 0.02)));
    for (let i = 0; i < walls.length; i++) if (fills[i]) walls[i] = 0;
    if (thin > 0) walls = open(walls, w, h, thin);
  }
  filterComponents(walls, w, h, minSize, onlyMain);
  return walls;
}

/** ¿Hay estructura principal a menos de maxLen píxeles siguiendo la línea de la pieza por alguno de sus extremos? */
function alignedWithNet(c, net, w, h, maxLen) {
  const horiz = c.x1 - c.x0 >= c.y1 - c.y0;
  const cy = Math.round((c.y0 + c.y1) / 2), cx = Math.round((c.x0 + c.x1) / 2);
  const hit = (x, y) => {
    for (let k = -2; k <= 2; k++) {
      const xx = horiz ? x : x + k, yy = horiz ? y + k : y;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && net[yy * w + xx]) return true;
    }
    return false;
  };
  for (let d = 1; d <= maxLen; d++) {
    if (horiz) { if (hit(c.x0 - d, cy) || hit(c.x1 + d, cy)) return true; }
    else if (hit(cx, c.y0 - d) || hit(cx, c.y1 + d)) return true;
  }
  return false;
}

/** Distancia (manhattan, en píxeles) de cada celda a la máscara src. */
function distanceTo(src, w, h) {
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = src[i] ? 0 : INF;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x > 0 && d[i - 1] + 1 < d[i]) d[i] = d[i - 1] + 1;
    if (y > 0 && d[i - w] + 1 < d[i]) d[i] = d[i - w] + 1;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (x < w - 1 && d[i + 1] + 1 < d[i]) d[i] = d[i + 1] + 1;
    if (y < h - 1 && d[i + w] + 1 < d[i]) d[i] = d[i + w] + 1;
  }
  return d;
}

/** Solidez de una pieza = área / área de su casco convexo. Barras y muros ~1; contornos huecos y curvos < 0.6. */
export function solidity(c, w) {
  const pts = [];
  for (const p of c.cells) pts.push([p % w, (p / w) | 0]);
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  let area = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  area = Math.abs(area) / 2;
  return area > 0 ? Math.min(1, c.cells.length / area) : 1;
}

/** Para cada píxel: ¿está en un tramo horizontal o vertical de >= 14 px? */
export function straightRuns(mask, w, h, MIN = 14) {
  const ok = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!mask[y * w + x]) { x++; continue; }
      let e = x;
      while (e < w && mask[y * w + e]) e++;
      if (e - x >= MIN) for (let k = x; k < e; k++) ok[y * w + k] = 1;
      x = e;
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!mask[y * w + x]) { y++; continue; }
      let e = y;
      while (e < h && mask[e * w + x]) e++;
      if (e - y >= MIN) for (let k = y; k < e; k++) ok[k * w + x] = 1;
      y = e;
    }
  }
  return ok;
}

/** Fracción de la pieza formada por tramos rectos. Paredes ~1; coches y letras < 0.5. */
export function orthogonality(c, ok) {
  let n = 0;
  for (const p of c.cells) n += ok[p];
  return n / c.cells.length;
}

/** Grosor medio de una pieza = 2 * área / perímetro. Los contornos de coches o letras son < 3 px. */
function meanThickness(c, walls, w, h) {
  let per = 0;
  for (const p of c.cells) {
    const x = p % w, y = (p / w) | 0;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !walls[p - 1] || !walls[p + 1] || !walls[p - w] || !walls[p + w]) per++;
  }
  return per ? (2 * c.cells.length) / per : 0;
}

/**
 * Elimina componentes pequeños (< minSize). Con onlyMain, además descarta todo lo que
 * queda fuera del recuadro de la estructura principal. Los tabiques interiores separados
 * por puertas se conservan.
 */
function filterComponents(walls, w, h, minSize, onlyMain) {
  const comps = components(walls, w, h);
  if (!comps.length) return;
  const largest = comps.reduce((m, c) => Math.max(m, c.cells.length), 0);
  const main = { x0: w, x1: 0, y0: h, y1: 0 };
  const runsAll = onlyMain ? straightRuns(walls, w, h) : null;
  for (const c of comps) {
    if (c.cells.length < largest * 0.2) continue; // solo la estructura grande define la vivienda
    if (onlyMain && c.cells.length < largest && orthogonality(c, runsAll) < 0.5) continue; // miniaturas giradas, logos
    main.x0 = Math.min(main.x0, c.x0); main.x1 = Math.max(main.x1, c.x1);
    main.y0 = Math.min(main.y0, c.y0); main.y1 = Math.max(main.y1, c.y1);
  }
  const extent = Math.max(main.x1 - main.x0, main.y1 - main.y0, 1);
  const limit = Math.max(minSize, onlyMain ? largest * 0.012 : 0);
  const runs = runsAll;
  const inNet = new Set(comps.filter(c => c.cells.length >= largest * 0.25));
  let netDist = null, wallThick = 0;
  if (onlyMain) {
    const big = [...inNet].sort((a, b) => b.cells.length - a.cells.length).slice(0, 3);
    wallThick = big.reduce((t, c) => t + meanThickness(c, walls, w, h), 0) / big.length;
    const netMask = new Uint8Array(w * h);
    for (const c of inNet) for (const p of c.cells) netMask[p] = 1;
    netDist = distanceTo(netMask, w, h);
  }
  const net = new Uint8Array(w * h);
  if (onlyMain) for (const c of comps) if (c.cells.length >= largest * 0.25) for (const p of c.cells) net[p] = 1;
  for (const c of comps) {
    const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    // piezas sueltas curvas (coches, motos, letras): las paredes son rectas y siguen los ejes
    if (onlyMain && c.cells.length < largest * 0.5 && orthogonality(c, runs) < 0.5) {
      for (const p of c.cells) walls[p] = 0;
      continue;
    }
    // restos cortos y pequeños (trozos de coches, muebles, letras); los tabiques son largos
    if (onlyMain && c.cells.length < largest * 0.05 && Math.max(c.x1 - c.x0, c.y1 - c.y0) < extent * 0.08) {
      for (const p of c.cells) walls[p] = 0;
      continue;
    }
    // piezas cortas que no continúan ninguna pared (arcos de coches, muebles, letras): flotan en la estancia
    if (onlyMain && c.cells.length < largest * 0.25 && Math.max(c.x1 - c.x0, c.y1 - c.y0) < extent * 0.12 &&
        !alignedWithNet(c, net, w, h, Math.round(extent * 0.07))) {
      for (const p of c.cells) walls[p] = 0;
      continue;
    }
    // piezas flotando en mitad de una estancia, lejos de toda pared (coches, muebles, mesas): un
    // tabique toca o queda casi pegado a otro muro. Las pegadas a una pared se conservan.
    if (onlyMain && !inNet.has(c) && c.cells.length < largest * 0.5) {
      let near = Infinity;
      for (const p of c.cells) if (netDist[p] < near) near = netDist[p];
      const slim = meanThickness(c, walls, w, h) < wallThick * 0.75;
      if ((near > extent * 0.03 && slim) || Math.max(c.x1 - c.x0, c.y1 - c.y0) < extent * 0.04) {
        for (const p of c.cells) walls[p] = 0;
        continue;
      }
    }
    const outside = onlyMain && (cx < main.x0 || cx > main.x1 || cy < main.y0 || cy > main.y1);
    if (outside || c.cells.length < limit || (onlyMain && meanThickness(c, walls, w, h) < 3)) {
      for (const p of c.cells) walls[p] = 0;
    }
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

/** Planos de ejemplo dibujados en un canvas (en blanco y negro o a color). */
export function samplePlan(colored = false) {
  const c = document.createElement('canvas');
  c.width = 800; c.height = 560;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 800, 560);
  const wall = colored ? '#4a4f57' : '#111';
  if (colored) {
    // suelos de colores por estancia
    const fill = (col, x, y, w, h) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    fill('#d9ead3', 55, 55, 340, 240); fill('#fce5cd', 55, 305, 340, 200);
    fill('#cfe2f3', 405, 55, 340, 270); fill('#fff2cc', 405, 335, 170, 170); fill('#ead1dc', 585, 335, 160, 170);
  }
  g.strokeStyle = wall; g.lineWidth = 10; g.lineCap = 'square';
  const L = (a, b, c2, d) => { g.beginPath(); g.moveTo(a, b); g.lineTo(c2, d); g.stroke(); };
  g.strokeRect(50, 50, 700, 460);
  L(400, 50, 400, 200); L(400, 280, 400, 510);
  L(50, 300, 230, 300); L(290, 300, 400, 300);
  L(400, 330, 560, 330); L(620, 330, 750, 330);
  L(580, 330, 580, 510);
  g.fillStyle = '#fff'; g.fillRect(200, 44, 90, 12); g.fillRect(560, 504, 80, 12);
  // ruido: muebles, cotas, puertas y elementos sueltos
  g.lineWidth = 2; g.strokeStyle = colored ? '#666' : '#111';
  g.strokeRect(90, 330, 120, 60); g.strokeRect(100, 440, 90, 40);
  g.strokeRect(440, 90, 100, 70); g.strokeRect(620, 360, 90, 50);
  g.beginPath(); g.arc(230, 300, 60, 0, Math.PI / 2); g.stroke();
  L(50, 20, 750, 20); L(50, 14, 50, 26); L(750, 14, 750, 26);
  g.strokeRect(770, 200, 20, 20); g.strokeRect(10, 530, 30, 20);
  if (colored) {
    // muebles macizos de colores y uno pegado a la pared
    g.fillStyle = '#8b5e3c'; g.fillRect(100, 340, 110, 50); g.fillRect(430, 100, 110, 60);
    g.fillStyle = '#6c8ebf'; g.fillRect(612, 345, 90, 50); g.fillRect(60, 60, 80, 60);
  }
  g.font = '16px sans-serif'; g.fillStyle = '#333';
  g.fillText('Salón', 160, 180); g.fillText('Cocina', 160, 420); g.fillText('Dormitorio', 520, 190);
  return c;
}
