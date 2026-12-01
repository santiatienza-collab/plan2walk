// Modelo del proyecto: muros, aperturas, estancias y mobiliario. Todo en píxeles del plano
// (así sigue pegado a la imagen); `scale` convierte a metros.

export const FLOORS = {
  parquet: 'Parquet de madera', tile: 'Baldosa gris', marble: 'Mármol claro', carpet: 'Moqueta',
  concrete: 'Hormigón pulido', wood_dark: 'Madera oscura', ceramic: 'Cerámica beige',
};
export const WALL_COLORS = ['#ece7de', '#ffffff', '#d9d4c7', '#c9d6df', '#d8e3d0', '#e8d5d0', '#bfc5c9', '#8b8f94'];

export function newState() {
  return {
    v: 1, name: 'Mi proyecto', scale: 0.012, imgW: 0, imgH: 0, wallHeight: 2.6,
    wallColor: '#ece7de', ceilingColor: '#ffffff', floorDefault: 'parquet',
    vertices: {}, walls: [], openings: [], rooms: [], furniture: [], nextId: 1,
  };
}

export const uid = st => st.nextId++;

/* ---------------- almacén con deshacer/rehacer ---------------- */
export class Store {
  constructor() {
    this.state = newState();
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.image = null; // imagen de fondo (no entra en el historial)
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind = 'change') { for (const fn of this.listeners) fn(kind); }
  checkpoint() {
    this.undoStack.push(JSON.stringify(this.state));
    if (this.undoStack.length > 120) this.undoStack.shift();
    this.redoStack.length = 0;
  }
  /** Cambio con punto de deshacer. */
  change(fn) { this.checkpoint(); fn(this.state); this.emit(); }
  /** Cambio sin punto de deshacer (arrastres: se hace checkpoint al empezar). */
  mutate(fn) { fn(this.state); this.emit(); }
  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.undoStack.pop());
    this.emit('replace');
  }
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.redoStack.pop());
    this.emit('replace');
  }
  load(state) {
    this.state = Object.assign(newState(), state);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.emit('replace');
  }
}

/* ---------------- geometría ---------------- */
export function wallGeom(st, wl) {
  const A = st.vertices[wl.a], B = st.vertices[wl.b];
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1e-6;
  return { ax: A.x, ay: A.y, bx: B.x, by: B.y, len, ux: dx / len, uy: dy / len, nx: -dy / len, ny: dx / len, t: wl.t };
}

export const vertexDegree = (st, id) => st.walls.reduce((n, w) => n + (w.a === id) + (w.b === id), 0);

/** Distancia de un punto a un muro y su proyección (0..1). */
export function pointToWall(st, wl, px, py) {
  const g = wallGeom(st, wl);
  let s = ((px - g.ax) * g.ux + (py - g.ay) * g.uy) / g.len;
  const sc = Math.max(0, Math.min(1, s));
  const cx = g.ax + g.ux * g.len * sc, cy = g.ay + g.uy * g.len * sc;
  return { dist: Math.hypot(px - cx, py - cy), s, cx, cy };
}

export function addVertex(st, x, y) {
  const id = uid(st);
  st.vertices[id] = { x, y };
  return id;
}

export function addWall(st, a, b, t) {
  if (a === b) return null;
  if (st.walls.some(w => (w.a === a && w.b === b) || (w.a === b && w.b === a))) return null;
  const w = { id: uid(st), a, b, t: t || defaultThickness(st) };
  st.walls.push(w);
  return w;
}

export function defaultThickness(st) {
  const ts = st.walls.map(w => w.t).sort((a, b) => a - b);
  return ts.length ? ts[ts.length >> 1] : 0.15 / st.scale;
}

/** Parte un muro en dos por el punto s (0..1); las aperturas se reparten. */
export function splitWall(st, wl, s, x, y) {
  const id = addVertex(st, x, y);
  const w2 = { id: uid(st), a: id, b: wl.b, t: wl.t, color: wl.color };
  wl.b = id;
  st.walls.push(w2);
  for (const o of st.openings) {
    if (o.wall !== wl.id) continue;
    if (o.pos > s) { o.wall = w2.id; o.pos = (o.pos - s) / (1 - s); } else o.pos = o.pos / s;
  }
  return id;
}

export function removeWall(st, wallId) {
  st.walls = st.walls.filter(w => w.id !== wallId);
  st.openings = st.openings.filter(o => o.wall !== wallId);
  pruneVertices(st);
}

export function pruneVertices(st) {
  const used = new Set();
  for (const w of st.walls) { used.add(w.a); used.add(w.b); }
  for (const id of Object.keys(st.vertices)) if (!used.has(+id)) delete st.vertices[id];
}

/* ---------------- rasterizado y estancias ---------------- */
export function bounds(st, pad = 30) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const v of Object.values(st.vertices)) {
    x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y); x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y);
  }
  if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = st.imgW || 100; y1 = st.imgH || 100; }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

/**
 * Rasteriza los muros. openThrough: las puertas se dejan libres (colisiones del recorrido).
 * Devuelve { grid, gw, gh, cell, x0, y0 } con cell en píxeles de plano.
 */
export function rasterize(st, { cell, openThrough = false } = {}) {
  const b = bounds(st);
  cell = cell || Math.max(1, Math.round(0.05 / st.scale));
  const gw = Math.ceil((b.x1 - b.x0) / cell), gh = Math.ceil((b.y1 - b.y0) / cell);
  const grid = new Uint8Array(gw * gh);
  for (const wl of st.walls) {
    const g = wallGeom(st, wl), r = wl.t / 2 + cell * 0.3;
    const minX = Math.min(g.ax, g.bx) - r, maxX = Math.max(g.ax, g.bx) + r;
    const minY = Math.min(g.ay, g.by) - r, maxY = Math.max(g.ay, g.by) + r;
    const i0 = Math.max(0, Math.floor((minX - b.x0) / cell)), i1 = Math.min(gw - 1, Math.floor((maxX - b.x0) / cell));
    const j0 = Math.max(0, Math.floor((minY - b.y0) / cell)), j1 = Math.min(gh - 1, Math.floor((maxY - b.y0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = b.x0 + (i + 0.5) * cell, py = b.y0 + (j + 0.5) * cell;
      const s = Math.max(0, Math.min(g.len, (px - g.ax) * g.ux + (py - g.ay) * g.uy));
      if (Math.hypot(px - (g.ax + g.ux * s), py - (g.ay + g.uy * s)) <= r) grid[j * gw + i] = 1;
    }
  }
  if (openThrough) {
    for (const o of st.openings) {
      if (o.type === 'window' || o.type === 'glass') continue;
      const wl = st.walls.find(w => w.id === o.wall);
      if (!wl) continue;
      const g = wallGeom(st, wl), half = o.width / st.scale / 2, cx = g.ax + g.ux * g.len * o.pos, cy = g.ay + g.uy * g.len * o.pos;
      const r = half + wl.t;
      const i0 = Math.max(0, Math.floor((cx - r - b.x0) / cell)), i1 = Math.min(gw - 1, Math.floor((cx + r - b.x0) / cell));
      const j0 = Math.max(0, Math.floor((cy - r - b.y0) / cell)), j1 = Math.min(gh - 1, Math.floor((cy + r - b.y0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = b.x0 + (i + 0.5) * cell - cx, py = b.y0 + (j + 0.5) * cell - cy;
        const along = Math.abs(px * g.ux + py * g.uy), across = Math.abs(px * g.nx + py * g.ny);
        if (along <= half && across <= wl.t / 2 + cell) grid[j * gw + i] = 0;
      }
    }
  }
  return { grid, gw, gh, cell, x0: b.x0, y0: b.y0 };
}

/** Detecta las estancias cerradas. Devuelve { rooms, labels, ras }. */
export function detectRooms(st) {
  const ras = rasterize(st);
  const { grid, gw, gh } = ras;
  const labels = new Int32Array(gw * gh).fill(-1);
  const rooms = [];
  const stack = [];
  const m2 = (ras.cell * st.scale) ** 2;
  for (let s = 0; s < grid.length; s++) {
    if (grid[s] || labels[s] !== -1) continue;
    const id = rooms.length;
    let n = 0, sx = 0, sy = 0, touches = false;
    stack.push(s);
    labels[s] = id;
    while (stack.length) {
      const p = stack.pop();
      n++;
      const i = p % gw, j = (p / gw) | 0;
      sx += i; sy += j;
      if (i === 0 || j === 0 || i === gw - 1 || j === gh - 1) touches = true;
      if (i > 0 && !grid[p - 1] && labels[p - 1] === -1) { labels[p - 1] = id; stack.push(p - 1); }
      if (i < gw - 1 && !grid[p + 1] && labels[p + 1] === -1) { labels[p + 1] = id; stack.push(p + 1); }
      if (j > 0 && !grid[p - gw] && labels[p - gw] === -1) { labels[p - gw] = id; stack.push(p - gw); }
      if (j < gh - 1 && !grid[p + gw] && labels[p + gw] === -1) { labels[p + gw] = id; stack.push(p + gw); }
    }
    let ci = Math.round(sx / n), cj = Math.round(sy / n);
    if (labels[cj * gw + ci] !== id) {
      // el centroide cae fuera (forma en L): usar la celda del grupo más cercana al centroide
      let best = Infinity;
      for (let q = 0; q < labels.length; q++) {
        if (labels[q] !== id) continue;
        const d = ((q % gw) - ci) ** 2 + (((q / gw) | 0) - cj) ** 2;
        if (d < best) { best = d; ci = q % gw; cj = (q / gw) | 0; }
      }
    }
    rooms.push({
      id, cells: n, area: n * m2, exterior: touches,
      x: ras.x0 + (ci + 0.5) * ras.cell, y: ras.y0 + (cj + 0.5) * ras.cell,
    });
  }
  // asociar nombre y suelo guardados (por punto semilla)
  const info = new Map();
  for (const r of st.rooms) {
    const i = Math.floor((r.x - ras.x0) / ras.cell), j = Math.floor((r.y - ras.y0) / ras.cell);
    if (i < 0 || j < 0 || i >= gw || j >= gh) continue;
    const lab = labels[j * gw + i];
    if (lab >= 0 && !info.has(lab)) info.set(lab, r);
  }
  let n = 0;
  for (const r of rooms) {
    r.valid = !r.exterior && r.area >= 0.8;
    const saved = info.get(r.id);
    r.saved = saved || null;
    if (r.valid) { n++; r.name = saved ? saved.name : 'Estancia ' + n; r.floor = saved ? saved.floor : st.floorDefault; }
  }
  return { rooms, labels, ras };
}

/** Guarda nombre/suelo de una estancia detectada en el proyecto. */
export function setRoomInfo(st, room, patch) {
  let r = room.saved && st.rooms.find(q => q.id === room.saved.id);
  if (!r) {
    r = { id: uid(st), name: room.name, x: room.x, y: room.y, floor: room.floor };
    st.rooms.push(r);
  }
  Object.assign(r, patch);
}

/* ---------------- puertas automáticas ---------------- */
/**
 * Une con una puerta los extremos de muros alineados que dejan un hueco de paso. Un extremo cuenta aunque
 * el vértice esté unido a otros muros, siempre que ninguno de ellos continúe la misma línea.
 */
export function autoOpenings(st, evidence) {
  const ends = [];
  for (const w of st.walls) {
    for (const [e, o] of [[w.a, w.b], [w.b, w.a]]) {
      const E = st.vertices[e], O = st.vertices[o], L = Math.hypot(E.x - O.x, E.y - O.y) || 1;
      ends.push({ id: e, x: E.x, y: E.y, dx: (E.x - O.x) / L, dy: (E.y - O.y) / L, t: w.t, wall: w.id });
    }
  }
  const cos15 = Math.cos((15 * Math.PI) / 180);
  const open = ends.filter(en => !ends.some(o2 => o2 !== en && o2.id === en.id && o2.wall !== en.wall
    && -(o2.dx * en.dx + o2.dy * en.dy) > cos15)); // otro muro continúa la línea: no hay hueco
  // sin imagen solo se unen huecos de paso; con ella también ventanas y cristaleras (hasta 7 m)
  const minGap = 0.55 / st.scale, maxDoor = 1.45 / st.scale, maxGap = (evidence ? 14 : 1.45) / st.scale;
  const cos = Math.cos((11 * Math.PI) / 180);
  const crosses = (a, b) => st.walls.some(w => {
    if ([a.id, b.id].includes(w.a) || [a.id, b.id].includes(w.b)) return false;
    const P = st.vertices[w.a], Q = st.vertices[w.b];
    const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    // se acorta el hueco un 10 % por cada lado para no contar los muros donde apoya
    const A = { x: a.x + (b.x - a.x) * 0.1, y: a.y + (b.y - a.y) * 0.1 }, B = { x: b.x + (a.x - b.x) * 0.1, y: b.y + (a.y - b.y) * 0.1 };
    return o(A, B, P) * o(A, B, Q) < 0 && o(P, Q, A) * o(P, Q, B) < 0;
  });
  /** ¿Sale un rayo desde p en la dirección (nx,ny) sin tocar ningún muro? */
  const freeRay = (p, nx, ny, t) => {
    const x0 = p.x + nx * (t / 2 + 2), y0 = p.y + ny * (t / 2 + 2);
    return !st.walls.some(w => {
      const P = st.vertices[w.a], Q = st.vertices[w.b];
      const ex = Q.x - P.x, ey = Q.y - P.y, den = nx * ey - ny * ex;
      if (Math.abs(den) < 1e-9) return false;
      const s = ((P.x - x0) * ey - (P.y - y0) * ex) / den, u = ((P.x - x0) * ny - (P.y - y0) * nx) / den;
      return s > 0 && u >= -0.02 && u <= 1.02;
    });
  };
  const pairs = [];
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const a = open[i], b = open[j];
    if (a.wall === b.wall || a.id === b.id) continue;
    const gx = b.x - a.x, gy = b.y - a.y, d = Math.hypot(gx, gy);
    if (d < minGap || d > maxGap) continue;
    if (a.dx * gx / d + a.dy * gy / d < cos || -b.dx * gx / d - b.dy * gy / d < cos) continue;
    if (Math.abs(a.dx * gy - a.dy * gx) > Math.min(0.6 * Math.max(a.t, b.t) + 3, 0.25 * d + 3)) continue;
    // líneas paralelas dentro del hueco = ventana o cristalera; un hueco sin líneas solo puede ser paso o puerta
    let lines = evidence ? evidence(a, b, (a.t + b.t) / 2) : 0;
    // el acristalado está en la fachada: por un lado del hueco se llega al exterior sin tocar ningún muro.
    // Un tabique de doble línea o un hueco interior no cumple y no se toma por cristal.
    if (lines >= 2) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, nx = -gy / d, ny = gx / d;
      if (!(freeRay(mid, nx, ny, a.t) || freeRay(mid, -nx, -ny, a.t))) lines = 0;
    }
    if (d > maxDoor && lines < 2) continue;
    if (crosses(a, b)) continue;
    if (!bridgeAligned(a, b)) continue;
    pairs.push({ a, b, d, lines });
  }
  pairs.sort((p, q) => p.d - q.d);
  const used = new Set();
  let n = 0;
  for (const p of pairs) {
    const ka = p.a.id + ':' + p.a.wall, kb = p.b.id + ':' + p.b.wall;
    if (used.has(ka) || used.has(kb)) continue;
    used.add(ka); used.add(kb);
    const w = addWall(st, p.a.id, p.b.id, (p.a.t + p.b.t) / 2);
    if (!w) continue;
    const wm = p.d * st.scale;
    if (p.lines >= 2) {
      // dos o más líneas paralelas: acristalado. Hasta 2,4 m es una ventana con alféizar; más, una cristalera.
      const glassWall = wm > 2.4;
      st.openings.push({ id: uid(st), wall: w.id, pos: 0.5, width: wm, type: glassWall ? 'glass' : 'window', sill: glassWall ? 0 : 0.9, height: glassWall ? 2.4 : 1.3, auto: true });
    } else {
      // un hueco ancho sin líneas es un paso, no una puerta con hoja
      st.openings.push({ id: uid(st), wall: w.id, pos: 0.5, width: wm, type: wm > 1.15 ? 'open' : 'door', sill: 0, height: 2.1, auto: true });
    }
    n++;
  }
  return n;
}

/**
 * Abre ventanas y cristaleras en muros continuos: donde la banda gruesa del muro se interrumpe y solo
 * quedan líneas paralelas finas. Solo en fachada (por un lado se llega al exterior sin tocar muros).
 */
export function carveWindows(st, evidence, maskAt) {
  let n = 0;
  const free = (p, nx, ny, t) => {
    const x0 = p.x + nx * (t / 2 + 2), y0 = p.y + ny * (t / 2 + 2);
    return !st.walls.some(w => {
      const P = st.vertices[w.a], Q = st.vertices[w.b];
      const ex = Q.x - P.x, ey = Q.y - P.y, den = nx * ey - ny * ex;
      if (Math.abs(den) < 1e-9) return false;
      const s = ((P.x - x0) * ey - (P.y - y0) * ex) / den, u = ((P.x - x0) * ny - (P.y - y0) * nx) / den;
      return s > 0 && u >= -0.02 && u <= 1.02;
    });
  };
  for (const wl of st.walls.slice()) {
    if (wl.t * st.scale < 0.1) continue; // los tabiques finos no llevan ventanas
    const g = wallGeom(st, wl), len = Math.floor(g.len);
    if (len * st.scale < 0.9) continue;
    const half = Math.max(1, Math.floor(wl.t / 2));
    const cov = new Float32Array(len);
    for (let s = 0; s < len; s++) {
      let hit = 0, tot = 0;
      for (let o = -half; o <= half; o++) {
        tot++;
        if (maskAt(Math.round(g.ax + g.ux * s + g.nx * o), Math.round(g.ay + g.uy * s + g.ny * o))) hit++;
      }
      cov[s] = hit / tot;
    }
    // media móvil corta y búsqueda de tramos de banda interrumpida
    const sm = cov.map((_, s) => { let a = 0, c = 0; for (let k = -3; k <= 3; k++) if (s + k >= 0 && s + k < len) { a += cov[s + k]; c++; } return a / c; });
    const minRun = 0.5 / st.scale, maxRun = 14 / st.scale;
    // solo muros con tramos macizos: un muro fino de punta a punta no es un cerramiento acristalado
    if (sm.filter(v => v >= 0.5).length < len * 0.1) continue;
    let s = 0;
    while (s < len) {
      if (sm[s] >= 0.5) { s++; continue; }
      let e = s;
      while (e < len && sm[e] < 0.5) e++;
      const runLen = e - s;
      // el tramo debe quedar entre dos apoyos: pilares dentro del muro o el vértice donde se une a otro muro
      const startOk = s > 0.04 * len || vertexDegree(st, wl.a) > 1, endOk = e < 0.96 * len || vertexDegree(st, wl.b) > 1;
      if (runLen >= minRun && runLen <= maxRun && startOk && endOk) {
        const a = { x: g.ax + g.ux * s, y: g.ay + g.uy * s }, b = { x: g.ax + g.ux * e, y: g.ay + g.uy * e };
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const lines = evidence(a, b, wl.t);
        const facade = free(mid, g.nx, g.ny, wl.t) || free(mid, -g.nx, -g.ny, wl.t);
        const pos = (s + runLen / 2) / g.len;
        const taken = st.openings.some(o => o.wall === wl.id && Math.abs(o.pos - pos) * g.len < (o.width / st.scale + runLen) / 2);
        if (lines >= 2 && facade && !taken) {
          const wm = runLen * st.scale, glassWall = wm > 2.4;
          st.openings.push({ id: uid(st), wall: wl.id, pos, width: wm, type: glassWall ? 'glass' : 'window', sill: glassWall ? 0 : 0.9, height: glassWall ? 2.4 : 1.3, auto: true });
          n++;
        }
      }
      s = e + 1;
    }
  }
  return n;
}

/**
 * Ventanas dibujadas como un rectángulo pegado al muro por el lado de fachada (planos tipo blueprint):
 * un tramo continuo de trazo paralelo al muro, a pocos píxeles de su cara exterior. Las cotas quedan más
 * lejos y el mobiliario está por dentro, por eso solo se mira el lado que da al exterior.
 */
export function addProtrudingWindows(st, inkAt) {
  const free = (p, nx, ny, t) => {
    const x0 = p.x + nx * (t / 2 + 2), y0 = p.y + ny * (t / 2 + 2);
    return !st.walls.some(w => {
      const P = st.vertices[w.a], Q = st.vertices[w.b];
      const ex = Q.x - P.x, ey = Q.y - P.y, den = nx * ey - ny * ex;
      if (Math.abs(den) < 1e-9) return false;
      const t1 = ((P.x - x0) * ey - (P.y - y0) * ex) / den, u = ((P.x - x0) * ny - (P.y - y0) * nx) / den;
      return t1 > 0 && u >= -0.02 && u <= 1.02;
    });
  };
  let n = 0;
  for (const wl of st.walls.slice()) {
    const g = wallGeom(st, wl), len = Math.floor(g.len);
    if (wl.t * st.scale < 0.1 || len * st.scale < 1.5) continue;
    const mid = { x: (g.ax + g.bx) / 2, y: (g.ay + g.by) / 2 };
    for (const side of [1, -1]) {
      const nx = g.nx * side, ny = g.ny * side;
      if (!free(mid, nx, ny, wl.t)) continue; // no es fachada por este lado
      const o0 = Math.ceil(wl.t / 2) + 2, o1 = o0 + Math.max(10, Math.round(0.18 / st.scale));
      // por cada posición, el desfase al que hay trazo; un rectángulo mantiene un desfase casi constante
      const off = new Float32Array(len).fill(-1);
      for (let k = 0; k < len; k++) {
        for (let o = o0; o <= o1; o++) {
          if (inkAt(Math.round(g.ax + g.ux * k + nx * o), Math.round(g.ay + g.uy * k + ny * o))) { off[k] = o; break; }
        }
      }
      let k = 0;
      while (k < len) {
        if (off[k] < 0) { k++; continue; }
        let e = k;
        while (e + 1 < len && off[e + 1] >= 0 && Math.abs(off[e + 1] - off[e]) <= 2) e++;
        const runLen = e - k + 1, wm = runLen * st.scale;
        const pos = (k + runLen / 2) / g.len;
        const taken = st.openings.some(o => o.wall === wl.id && Math.abs(o.pos - pos) * g.len < (o.width / st.scale + runLen) / 2);
        // entre 0,5 y 3,5 m, sin ocupar casi todo el muro (sería una línea de cota o un zócalo)
        if (wm >= 0.5 && wm <= 3.5 && runLen < len * 0.8 && !taken) {
          st.openings.push({ id: uid(st), wall: wl.id, pos, width: wm, type: 'window', sill: 0.9, height: 1.3, auto: true });
          n++;
        }
        k = e + 1;
      }
    }
  }
  return n;
}

/** El tramo (a→b) es horizontal/vertical, o paralelo a la dirección de alguno de los dos muros que une (±4°). */
function bridgeAligned(a, b) {
  const ang = Math.atan2(b.y - a.y, b.x - a.x), tol = (4 * Math.PI) / 180;
  const diff = (p, q) => { const d = Math.abs(((p - q) % Math.PI + Math.PI) % Math.PI); return Math.min(d, Math.PI - d); };
  // la dirección de un muro solo cuenta si es largo: un tramo corto torcido no marca ninguna dirección
  const dirs = [0, Math.PI / 2];
  for (const e of [a, b]) if ((e.len ?? 1e9) >= 4 * e.t) dirs.push(Math.atan2(e.dy, e.dx));
  return dirs.some(q => diff(ang, q) < tol);
}

/**
 * Cierra los huecos que quedan sin tratar para que las estancias se puedan medir: los extremos de muro
 * enfrentados se unen con una apertura (puerta, ventana o paso según su ancho y si es fachada), y un extremo
 * que apunta a un muro cercano se une a él con un paso. Todas son aperturas automáticas editables.
 */
export function closeGaps(st) {
  const degOf = () => { const d = {}; for (const w of st.walls) { d[w.a] = (d[w.a] || 0) + 1; d[w.b] = (d[w.b] || 0) + 1; } return d; };
  const endsOf = () => {
    const deg = degOf(), out = [];
    for (const w of st.walls) {
      for (const [e, o] of [[w.a, w.b], [w.b, w.a]]) {
        if (deg[e] !== 1) continue;
        const E = st.vertices[e], O = st.vertices[o], L = Math.hypot(E.x - O.x, E.y - O.y) || 1;
        out.push({ id: e, x: E.x, y: E.y, dx: (E.x - O.x) / L, dy: (E.y - O.y) / L, t: w.t, wall: w.id, len: L });
      }
    }
    return out;
  };
  const facade = (p, nx, ny, t) => {
    const x0 = p.x + nx * (t / 2 + 2), y0 = p.y + ny * (t / 2 + 2);
    return !st.walls.some(w => {
      const P = st.vertices[w.a], Q = st.vertices[w.b], ex = Q.x - P.x, ey = Q.y - P.y, den = nx * ey - ny * ex;
      if (Math.abs(den) < 1e-9) return false;
      const t1 = ((P.x - x0) * ey - (P.y - y0) * ex) / den, u = ((P.x - x0) * ny - (P.y - y0) * nx) / den;
      return t1 > 0 && u >= -0.02 && u <= 1.02;
    });
  };
  const crosses = (a, b, skip) => st.walls.some(w => {
    if (skip.includes(w.a) || skip.includes(w.b)) return false;
    const P = st.vertices[w.a], Q = st.vertices[w.b];
    const o = (p, q, r2) => (q.x - p.x) * (r2.y - p.y) - (q.y - p.y) * (r2.x - p.x);
    const A = { x: a.x + (b.x - a.x) * 0.1, y: a.y + (b.y - a.y) * 0.1 }, B = { x: b.x + (a.x - b.x) * 0.1, y: b.y + (a.y - b.y) * 0.1 };
    return o(A, B, P) * o(A, B, Q) < 0 && o(P, Q, A) * o(P, Q, B) < 0;
  });
  const maxPair = 3.5 / st.scale, minGap = 0.4 / st.scale, maxRay = 1.6 / st.scale;
  let n = 0;
  // --- 1) extremos enfrentados
  {
    const ends = endsOf(), pairs = [];
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
      const a = ends[i], b = ends[j];
      if (a.wall === b.wall) continue;
      const gx = b.x - a.x, gy = b.y - a.y, d = Math.hypot(gx, gy);
      if (d < minGap || d > maxPair) continue;
      if (a.dx * gx / d + a.dy * gy / d < 0.96 || -b.dx * gx / d - b.dy * gy / d < 0.96) continue;
      // desalineación lateral pequeña respecto a la longitud del hueco: con muros gruesos una tolerancia fija
      // en múltiplos del grosor uniría extremos en diagonal
      if (Math.abs(a.dx * gy - a.dy * gx) > Math.min(1.2 * Math.max(a.t, b.t) + 4, 0.25 * d + 3)) continue;
      if (crosses(a, b, [a.id, b.id])) continue;
      if (!bridgeAligned(a, b)) continue;
      pairs.push({ a, b, d });
    }
    pairs.sort((p, q) => p.d - q.d);
    const used = new Set();
    for (const p of pairs) {
      if (used.has(p.a.id) || used.has(p.b.id)) continue;
      used.add(p.a.id); used.add(p.b.id);
      const w = addWall(st, p.a.id, p.b.id, (p.a.t + p.b.t) / 2);
      if (!w) continue;
      const wm = p.d * st.scale, mid = { x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2 }, nx = -(p.b.y - p.a.y) / p.d, ny = (p.b.x - p.a.x) / p.d;
      const outer = facade(mid, nx, ny, w.t) || facade(mid, -nx, -ny, w.t);
      let op;
      if (wm <= 1.15 && !outer) op = { type: 'door', sill: 0, height: 2.1 };
      else if (outer) op = wm > 2.4 ? { type: 'glass', sill: 0, height: 2.4 } : { type: 'window', sill: 0.9, height: 1.3 };
      else op = { type: wm > 1.15 ? 'open' : 'door', sill: 0, height: 2.1 };
      st.openings.push({ id: uid(st), wall: w.id, pos: 0.5, width: wm, ...op, auto: true });
      n++;
    }
  }
  // --- 2) extremo que apunta a un muro cercano
  for (const e of endsOf()) {
    if (e.len < 2 * e.t) continue;
    let best = null;
    for (const tw of st.walls) {
      if (tw.id === e.wall || tw.a === e.id || tw.b === e.id) continue;
      const P = st.vertices[tw.a], Q = st.vertices[tw.b], ex = Q.x - P.x, ey = Q.y - P.y, el = Math.hypot(ex, ey) || 1;
      const den = e.dx * ey - e.dy * ex;
      if (Math.abs(den) / el < 0.6) continue; // casi paralelo
      const sRay = ((P.x - e.x) * ey - (P.y - e.y) * ex) / den, u = ((P.x - e.x) * e.dy - (P.y - e.y) * e.dx) / den;
      if (sRay < minGap || sRay > maxRay || u < 0.04 || u > 0.96) continue;
      if (!best || sRay < best.s) best = { tw, u, s: sRay };
    }
    if (!best) continue;
    const H = { x: e.x + e.dx * best.s, y: e.y + e.dy * best.s };
    if (crosses(e, H, [e.id])) continue;
    const hv = splitWall(st, best.tw, best.u, H.x, H.y);
    const w = addWall(st, e.id, hv, e.t);
    if (!w) continue;
    st.openings.push({ id: uid(st), wall: w.id, pos: 0.5, width: best.s * st.scale, type: best.s * st.scale <= 1.15 ? 'door' : 'open', sill: 0, height: 2.1, auto: true });
    n++;
  }
  return n;
}

/**
 * Crea puertas a partir de los arcos de apertura dibujados en el plano. Cada arco da la bisagra, el
 * extremo opuesto del hueco y el lado hacia el que se abre. Se unen a los extremos de muro más cercanos.
 */
export function addArcDoors(st, arcs) {
  const nearestVertex = (p, tol) => {
    let best = null, bd = tol;
    for (const [id, v] of Object.entries(st.vertices)) {
      const d = Math.hypot(v.x - p.x, v.y - p.y);
      if (d < bd) { bd = d; best = +id; }
    }
    return best;
  };
  let n = 0;
  for (const a of arcs) {
    const tol = 0.5 * a.R + 4;
    let vh = nearestVertex(a.hinge, tol), vs = nearestVertex(a.strike, tol);
    // si solo un extremo toca un muro, el otro se apoya en el muro más cercano (se parte en ese punto)
    const onWall = p => {
      let best = null, bd = 0.35 * a.R + 3;
      for (const w of st.walls) { const q = pointToWall(st, w, p.x, p.y); if (q.dist < bd && q.s > 0.04 && q.s < 0.96) { bd = q.dist; best = { w, q }; } }
      return best ? splitWall(st, best.w, best.q.s, best.q.cx, best.q.cy) : null;
    };
    if (vh !== null && vs === null) vs = onWall(a.strike);
    else if (vs !== null && vh === null) vh = onWall(a.hinge);
    if (vh === null || vs === null || vh === vs) continue;
    const H = st.vertices[vh], S = st.vertices[vs], d = Math.hypot(S.x - H.x, S.y - H.y);
    if (d < 0.55 * a.R || d > 1.5 * a.R) continue;
    let wall = st.walls.find(w => (w.a === vh && w.b === vs) || (w.a === vs && w.b === vh));
    if (!wall) {
      // el muro de la puerta debe seguir un eje o la dirección de un muro vecino; si no, es una unión
      // inventada entre vértices que no están alineados (frecuente con muros muy gruesos)
      const ang = Math.atan2(S.y - H.y, S.x - H.x), dirs = [0, Math.PI / 2];
      for (const w of st.walls) {
        if ([vh, vs].includes(w.a) || [vh, vs].includes(w.b)) dirs.push(Math.atan2(st.vertices[w.b].y - st.vertices[w.a].y, st.vertices[w.b].x - st.vertices[w.a].x));
      }
      const aligned = dirs.some(q => { const df = Math.abs(((ang - q) % Math.PI + Math.PI) % Math.PI); return Math.min(df, Math.PI - df) < (10 * Math.PI) / 180; });
      if (!aligned) continue;
      const tt = st.walls.filter(w => [vh, vs].includes(w.a) || [vh, vs].includes(w.b)).map(w => w.t);
      wall = addWall(st, vh, vs, tt.length ? tt.reduce((x, y) => x + y, 0) / tt.length : defaultThickness(st));
      if (!wall) continue;
    }
    const g = wallGeom(st, wall);
    const mid = { x: (H.x + S.x) / 2, y: (H.y + S.y) / 2 };
    const flip = g.nx * a.swing.x + g.ny * a.swing.y < 0; // la hoja se abre hacia -n
    const mirror = wall.b === vh; // bisagra en el extremo final del muro
    st.openings = st.openings.filter(o => o.wall !== wall.id);
    const wm = d * st.scale;
    st.openings.push({ id: uid(st), wall: wall.id, pos: 0.5, width: wm, type: 'door', sill: 0, height: 2.1, auto: true, flip, mirror });
    void mid;
    n++;
  }
  return n;
}

/** Crea el proyecto a partir de muros vectorizados. */
export function fromVector(g, { scale, imgW, imgH, name, arcs = [], evidence, maskAt, inkAt }) {
  const st = newState();
  st.scale = scale; st.imgW = imgW; st.imgH = imgH;
  if (name) st.name = name;
  const map = new Map();
  g.vertices.forEach((v, i) => { map.set(i, addVertex(st, v.x, v.y)); });
  for (const w of g.walls) addWall(st, map.get(w.a), map.get(w.b), w.t);
  addArcDoors(st, arcs);
  autoOpenings(st, evidence);
  if (evidence && maskAt) carveWindows(st, evidence, maskAt);
  if (inkAt) addProtrudingWindows(st, inkAt);
  closeGaps(st);
  return st;
}

/** Cambia la escala. Las aperturas generadas automáticamente conservan su proporción. */
export function setScale(st, newScale) {
  const k = newScale / st.scale;
  for (const o of st.openings) if (o.auto) o.width *= k;
  st.scale = newScale;
}
