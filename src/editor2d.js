import {
  wallGeom, pointToWall, addVertex, addWall, splitWall, removeWall, pruneVertices, uid, detectRooms,
  defaultThickness, setRoomInfo,
} from './model.js';
import { CATALOG, newFurniture } from './furniture.js';

const HUES = [205, 35, 145, 285, 15, 175, 330, 60];

export class Editor {
  constructor(canvas, store) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.view = { s: 1, ox: 0, oy: 0 };
    this.tool = 'select';
    this.sel = null; // {type, id}
    this.hover = null;
    this.chain = null; // última posición al dibujar muros {vid, x, y}
    this.cursor = null; // posición en plano del puntero
    this.measure = null; // [p1, p2]
    this.place = null; // tipo de mueble a colocar
    this.openType = 'door';
    this.imgAlpha = 0.45;
    this.showDims = false;
    this.showGrid = true;
    this.showLeaks = false;
    this.showImage = true;
    this.drag = null;
    this.det = null;
    this.detDirty = true;
    this.dirty = true;
    this.pointers = new Map();
    this.onSelect = null;
    this.onCalibrate = null;
    this.onMeasure = null;
    this.onHint = null;
    store.on(kind => { this.detDirty = true; this.dirty = true; if (kind === 'replace') this.#checkSel(); });
    this.#bind();
    this.resize();
    const loop = () => { if (this.dirty) { this.dirty = false; this.#draw(); } requestAnimationFrame(loop); };
    loop();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
  }

  get st() { return this.store.state; }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(devicePixelRatio, 2);
    this.cv.width = Math.round(r.width * dpr);
    this.cv.height = Math.round(r.height * dpr);
    this.cv.style.width = r.width + 'px';
    this.cv.style.height = r.height + 'px';
    this.dpr = dpr;
    this.W = r.width; this.H = r.height;
    this.dirty = true;
  }

  fit() {
    const st = this.st;
    let x0 = 0, y0 = 0, x1 = st.imgW || 100, y1 = st.imgH || 100;
    const vs = Object.values(st.vertices);
    if (vs.length) {
      x0 = Math.min(...vs.map(v => v.x)); x1 = Math.max(...vs.map(v => v.x));
      y0 = Math.min(...vs.map(v => v.y)); y1 = Math.max(...vs.map(v => v.y));
    }
    if (this.store.image && this.showImage) { x0 = 0; y0 = 0; x1 = st.imgW; y1 = st.imgH; }
    const pad = 40;
    const s = Math.min((this.W - pad * 2) / Math.max(1, x1 - x0), (this.H - pad * 2) / Math.max(1, y1 - y0));
    this.view.s = s;
    this.view.ox = this.W / 2 - ((x0 + x1) / 2) * s;
    this.view.oy = this.H / 2 - ((y0 + y1) / 2) * s;
    this.dirty = true;
  }

  setTool(t, extra) {
    this.tool = t;
    this.chain = null;
    this.measure = null;
    if (t === 'furniture') this.place = extra;
    if (t === 'opening') this.openType = extra || 'door';
    this.cv.style.cursor = t === 'select' ? 'default' : 'crosshair';
    this.dirty = true;
    this.onHint?.(this.#hint());
  }

  #hint() {
    return {
      select: 'Selecciona y arrastra. Supr borra. Rueda = zoom, botón central o espacio = mover.',
      wall: 'Clic para empezar un muro, clic para cada punto. Doble clic o Esc termina. Alt desactiva los imanes.',
      opening: 'Haz clic sobre un muro para colocar la apertura.',
      furniture: 'Haz clic para colocar el mueble. R lo gira.',
      calibrate: 'Haz clic en dos puntos de una medida conocida (por ejemplo una cota del plano).',
      measure: 'Haz clic en dos puntos para medir la distancia.',
    }[this.tool] || '';
  }

  /* ---------- coordenadas ---------- */
  toPlan(sx, sy) { return { x: (sx - this.view.ox) / this.view.s, y: (sy - this.view.oy) / this.view.s }; }
  toScreen(x, y) { return { x: x * this.view.s + this.view.ox, y: y * this.view.s + this.view.oy }; }

  #pos(e) {
    const r = this.cv.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  /* ---------- detección de objetos bajo el puntero ---------- */
  #hit(p) {
    const st = this.st, tol = 9 / this.view.s;
    for (const [id, v] of Object.entries(st.vertices)) {
      if (Math.hypot(v.x - p.x, v.y - p.y) <= tol) return { type: 'vertex', id: +id };
    }
    for (let i = st.furniture.length - 1; i >= 0; i--) {
      const f = st.furniture[i];
      if (this.#inFurniture(f, p)) return { type: 'furniture', id: f.id };
    }
    for (const o of st.openings) {
      const wl = st.walls.find(w => w.id === o.wall);
      if (!wl) continue;
      const g = wallGeom(st, wl);
      const cx = g.ax + g.ux * g.len * o.pos, cy = g.ay + g.uy * g.len * o.pos;
      const along = Math.abs((p.x - cx) * g.ux + (p.y - cy) * g.uy), across = Math.abs((p.x - cx) * g.nx + (p.y - cy) * g.ny);
      if (along <= o.width / st.scale / 2 && across <= Math.max(wl.t / 2, tol)) return { type: 'opening', id: o.id };
    }
    let best = null, bd = Infinity;
    for (const wl of st.walls) {
      const r = pointToWall(st, wl, p.x, p.y);
      if (r.dist <= Math.max(wl.t / 2, tol) && r.dist < bd) { bd = r.dist; best = wl.id; }
    }
    if (best !== null) return { type: 'wall', id: best };
    const room = this.#roomAt(p);
    if (room) return { type: 'room', id: room.id };
    return null;
  }

  #roomAt(p) {
    const d = this.#det();
    const { ras, labels, rooms } = d;
    const i = Math.floor((p.x - ras.x0) / ras.cell), j = Math.floor((p.y - ras.y0) / ras.cell);
    if (i < 0 || j < 0 || i >= ras.gw || j >= ras.gh) return null;
    const lab = labels[j * ras.gw + i];
    return lab >= 0 && rooms[lab].valid ? rooms[lab] : null;
  }

  #inFurniture(f, p) {
    const k = this.st.scale, dx = p.x - f.x, dy = p.y - f.y, a = (-f.rot * Math.PI) / 180;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    return Math.abs(lx) <= f.w / k / 2 && Math.abs(ly) <= f.d / k / 2;
  }

  getDet() { return this.#det(); }

  #det() {
    if (this.detDirty || !this.det) { this.det = detectRooms(this.st); this.detDirty = false; this.roomImg = null; }
    return this.det;
  }

  /* ---------- imanes ---------- */
  #snap(p, e, ignoreVertex = null) {
    const st = this.st, tol = 12 / this.view.s;
    if (e?.altKey) return { x: p.x, y: p.y, kind: null };
    let best = null, bd = tol;
    for (const [id, v] of Object.entries(st.vertices)) {
      if (+id === ignoreVertex) continue;
      const d = Math.hypot(v.x - p.x, v.y - p.y);
      if (d < bd) { bd = d; best = { x: v.x, y: v.y, kind: 'vertex', id: +id }; }
    }
    if (best) return best;
    // alineación con el punto anterior (ortogonal) o con otros vértices
    const out = { x: p.x, y: p.y, kind: null };
    const refs = [];
    if (this.chain) refs.push(this.chain);
    if (this.drag?.type === 'vertex') {
      for (const wl of st.walls) {
        if (wl.a === this.drag.id) refs.push(st.vertices[wl.b]);
        if (wl.b === this.drag.id) refs.push(st.vertices[wl.a]);
      }
    }
    for (const r of refs) {
      if (Math.abs(p.x - r.x) < tol * 0.6) { out.x = r.x; out.kind = 'axis'; }
      if (Math.abs(p.y - r.y) < tol * 0.6) { out.y = r.y; out.kind = 'axis'; }
    }
    // sobre un muro
    if (this.tool === 'wall' && !out.kind) {
      for (const wl of st.walls) {
        const r = pointToWall(st, wl, p.x, p.y);
        if (r.dist < tol * 0.7 && r.s > 0.02 && r.s < 0.98) return { x: r.cx, y: r.cy, kind: 'wall', wall: wl.id, s: r.s };
      }
    }
    return out;
  }

  /* ---------- eventos ---------- */
  #bind() {
    const cv = this.cv;
    cv.addEventListener('pointerdown', e => this.#down(e));
    cv.addEventListener('pointermove', e => this.#move(e));
    cv.addEventListener('pointerup', e => this.#up(e));
    cv.addEventListener('pointercancel', e => this.#up(e));
    cv.addEventListener('dblclick', e => { if (this.tool === 'wall') this.#endChain(); });
    cv.addEventListener('contextmenu', e => { e.preventDefault(); if (this.tool === 'wall') this.#endChain(); });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const { sx, sy } = this.#pos(e);
      const k = Math.exp(-e.deltaY * 0.0015), p = this.toPlan(sx, sy);
      this.view.s = Math.max(0.05, Math.min(40, this.view.s * k));
      this.view.ox = sx - p.x * this.view.s;
      this.view.oy = sy - p.y * this.view.s;
      this.dirty = true;
    }, { passive: false });
    addEventListener('keydown', e => this.#key(e));
    addEventListener('keyup', e => { if (e.code === 'Space') this.space = false; });
  }

  #key(e) {
    if (!this.active || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.code === 'Space') { this.space = true; e.preventDefault(); }
    if (e.key === 'Escape') { this.#endChain(); this.measure = null; this.setTool('select'); this.onToolChange?.('select'); }
    if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelection(); e.preventDefault(); }
    if ((e.key === 'r' || e.key === 'R') && this.sel?.type === 'furniture') this.rotateSel(15);
    this.dirty = true;
  }

  #down(e) {
    this.cv.setPointerCapture(e.pointerId);
    const { sx, sy } = this.#pos(e);
    this.pointers.set(e.pointerId, { sx, sy });
    if (this.pointers.size === 2) { this.drag = { type: 'pinch', d0: this.#pinchDist(), s0: this.view.s }; return; }
    const p = this.toPlan(sx, sy);
    if (e.button === 1 || this.space || this.tool === 'pan') {
      this.drag = { type: 'pan', sx, sy, ox: this.view.ox, oy: this.view.oy };
      return;
    }
    if (e.button === 2) return;
    const t = this.tool;
    if (t === 'select') {
      const h = this.#hit(p);
      this.#select(h);
      if (!h) { this.drag = { type: 'pan', sx, sy, ox: this.view.ox, oy: this.view.oy, click: true }; return; }
      if (h.type === 'vertex') this.drag = { type: 'vertex', id: h.id, moved: false };
      else if (h.type === 'wall') {
        const wl = this.st.walls.find(w => w.id === h.id);
        this.drag = { type: 'wall', id: h.id, p0: p, a0: { ...this.st.vertices[wl.a] }, b0: { ...this.st.vertices[wl.b] }, moved: false };
      } else if (h.type === 'furniture') {
        const f = this.st.furniture.find(q => q.id === h.id);
        this.drag = { type: 'furniture', id: h.id, dx: f.x - p.x, dy: f.y - p.y, moved: false };
      } else if (h.type === 'opening') this.drag = { type: 'opening', id: h.id, moved: false };
    } else if (t === 'wall') this.#wallClick(p, e);
    else if (t === 'opening') this.#openingClick(p);
    else if (t === 'furniture') this.#furnitureClick(p);
    else if (t === 'calibrate' || t === 'measure') this.#measureClick(p, e);
    this.dirty = true;
  }

  #move(e) {
    const { sx, sy } = this.#pos(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { sx, sy });
    const p = this.toPlan(sx, sy);
    this.cursor = p;
    const d = this.drag;
    if (d?.type === 'pinch' && this.pointers.size === 2) {
      const k = this.#pinchDist() / d.d0;
      const c = this.#pinchCenter(), pp = this.toPlan(c.sx, c.sy);
      this.view.s = Math.max(0.05, Math.min(40, d.s0 * k));
      this.view.ox = c.sx - pp.x * this.view.s;
      this.view.oy = c.sy - pp.y * this.view.s;
    } else if (d?.type === 'pan') {
      const dx = sx - d.sx, dy = sy - d.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.click = false;
      this.view.ox = d.ox + dx; this.view.oy = d.oy + dy;
    } else if (d?.type === 'vertex') {
      if (!d.moved) { this.store.checkpoint(); d.moved = true; }
      const sn = this.#snap(p, e, d.id);
      this.store.mutate(st => { st.vertices[d.id].x = sn.x; st.vertices[d.id].y = sn.y; });
      this.snapMark = sn.kind ? sn : null;
    } else if (d?.type === 'wall') {
      const dx = p.x - d.p0.x, dy = p.y - d.p0.y;
      if (!d.moved && Math.hypot(dx, dy) * this.view.s < 4) return;
      if (!d.moved) { this.store.checkpoint(); d.moved = true; }
      const wl = this.st.walls.find(w => w.id === d.id);
      this.store.mutate(st => {
        st.vertices[wl.a].x = d.a0.x + dx; st.vertices[wl.a].y = d.a0.y + dy;
        st.vertices[wl.b].x = d.b0.x + dx; st.vertices[wl.b].y = d.b0.y + dy;
      });
    } else if (d?.type === 'furniture') {
      if (!d.moved) { this.store.checkpoint(); d.moved = true; }
      const f = this.st.furniture.find(q => q.id === d.id);
      this.store.mutate(() => { f.x = p.x + d.dx; f.y = p.y + d.dy; });
    } else if (d?.type === 'opening') {
      if (!d.moved) { this.store.checkpoint(); d.moved = true; }
      const o = this.st.openings.find(q => q.id === d.id);
      const best = this.#nearestWall(p);
      if (best) this.store.mutate(() => { o.wall = best.wall.id; o.pos = Math.max(0.05, Math.min(0.95, best.s)); });
    } else {
      this.hover = this.tool === 'select' ? this.#hit(p) : null;
      this.snapMark = (this.tool === 'wall' || this.tool === 'calibrate' || this.tool === 'measure') ? this.#snap(p, e) : null;
    }
    this.dirty = true;
  }

  #up(e) {
    this.pointers.delete(e.pointerId);
    const d = this.drag;
    if (d?.type === 'vertex' && d.moved) this.#mergeVertex(d.id);
    if (d?.type === 'pan' && d.click) this.#select(null);
    if (d) { this.snapMark = null; if (d.moved) this.store.emit(); }
    this.drag = this.pointers.size ? this.drag : null;
    if (!this.pointers.size) this.drag = null;
    this.dirty = true;
  }

  #pinchDist() { const [a, b] = [...this.pointers.values()]; return Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1; }
  #pinchCenter() { const [a, b] = [...this.pointers.values()]; return { sx: (a.sx + b.sx) / 2, sy: (a.sy + b.sy) / 2 }; }

  /** Al soltar un vértice sobre otro, se funden. */
  #mergeVertex(id) {
    const st = this.st, v = st.vertices[id], tol = 8 / this.view.s;
    const other = Object.entries(st.vertices).find(([k, o]) => +k !== id && Math.hypot(o.x - v.x, o.y - v.y) <= tol);
    if (!other) return;
    const oid = +other[0];
    this.store.mutate(s => {
      for (const w of s.walls) { if (w.a === id) w.a = oid; if (w.b === id) w.b = oid; }
      s.walls = s.walls.filter(w => w.a !== w.b);
      const seen = new Set();
      s.walls = s.walls.filter(w => { const k = Math.min(w.a, w.b) + '_' + Math.max(w.a, w.b); if (seen.has(k)) return false; seen.add(k); return true; });
      pruneVertices(s);
    });
  }

  #nearestWall(p) {
    let best = null, bd = 30 / this.view.s;
    for (const wl of this.st.walls) {
      const r = pointToWall(this.st, wl, p.x, p.y);
      if (r.dist < bd) { bd = r.dist; best = { wall: wl, s: r.s, ...r }; }
    }
    return best;
  }

  /* ---------- herramientas ---------- */
  #wallClick(p, e) {
    const sn = this.#snap(p, e);
    this.store.change(st => {
      let vid;
      if (sn.kind === 'vertex') vid = sn.id;
      else if (sn.kind === 'wall') {
        const wl = st.walls.find(w => w.id === sn.wall);
        vid = splitWall(st, wl, sn.s, sn.x, sn.y);
      } else vid = addVertex(st, sn.x, sn.y);
      if (this.chain && this.chain.vid !== vid) addWall(st, this.chain.vid, vid, defaultThickness(st));
      this.chain = { vid, x: sn.x, y: sn.y };
    });
  }

  #endChain() { this.chain = null; this.dirty = true; }

  #openingClick(p) {
    const best = this.#nearestWall(p);
    if (!best) return;
    const type = this.openType;
    const defs = { door: [0.9, 0, 2.1], window: [1.2, 0.9, 1.2], glass: [2.4, 0, 2.4], open: [1.2, 0, 2.1] }[type];
    const id = uid(this.st);
    this.store.change(st => {
      st.openings.push({ id, wall: best.wall.id, pos: Math.max(0.05, Math.min(0.95, best.s)), width: defs[0], type, sill: defs[1], height: defs[2] });
    });
    this.#select({ type: 'opening', id });
  }

  #furnitureClick(p) {
    if (!this.place) return;
    let id;
    this.store.change(st => {
      const f = newFurniture(st, this.place, p.x, p.y, uid);
      st.furniture.push(f);
      id = f.id;
    });
    this.#select({ type: 'furniture', id });
  }

  #measureClick(p, e) {
    const sn = this.#snap(p, e);
    if (!this.measure) { this.measure = [{ x: sn.x, y: sn.y }]; return; }
    this.measure.push({ x: sn.x, y: sn.y });
    const [a, b] = this.measure;
    const px = Math.hypot(b.x - a.x, b.y - a.y);
    if (this.tool === 'calibrate') this.onCalibrate?.(px);
    else this.onMeasure?.(px * this.st.scale);
    // la línea se queda visible hasta el siguiente clic
    this.measureDone = true;
    setTimeout(() => { if (this.measure && this.measure.length === 2) { this.measure = null; this.dirty = true; } }, this.tool === 'measure' ? 4000 : 600);
  }

  /* ---------- selección y edición ---------- */
  #select(h) {
    this.sel = h;
    this.onSelect?.(h);
    this.dirty = true;
  }
  select(h) { this.#select(h); }
  #checkSel() {
    if (!this.sel) return;
    const st = this.st, s = this.sel;
    const ok = s.type === 'wall' ? st.walls.some(w => w.id === s.id)
      : s.type === 'vertex' ? !!st.vertices[s.id]
        : s.type === 'opening' ? st.openings.some(o => o.id === s.id)
          : s.type === 'furniture' ? st.furniture.some(f => f.id === s.id) : true;
    if (!ok) this.#select(null);
  }

  deleteSelection() {
    const s = this.sel;
    if (!s) return;
    this.store.change(st => {
      if (s.type === 'wall') removeWall(st, s.id);
      else if (s.type === 'opening') st.openings = st.openings.filter(o => o.id !== s.id);
      else if (s.type === 'furniture') st.furniture = st.furniture.filter(f => f.id !== s.id);
      else if (s.type === 'vertex') {
        for (const w of st.walls.filter(w => w.a === s.id || w.b === s.id)) removeWall(st, w.id);
        delete st.vertices[s.id];
      }
    });
    this.#select(null);
  }

  rotateSel(deg) {
    const f = this.st.furniture.find(q => this.sel && q.id === this.sel.id);
    if (!f) return;
    this.store.change(() => { f.rot = (f.rot + deg + 360) % 360; });
  }

  /* ---------- dibujo ---------- */
  #draw() {
    const ctx = this.ctx, st = this.st, v = this.view, dpr = this.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#eef0f2';
    ctx.fillRect(0, 0, this.W, this.H);
    ctx.save();
    ctx.translate(v.ox, v.oy);
    ctx.scale(v.s, v.s);

    // imagen de fondo
    if (this.store.image && this.showImage) {
      ctx.globalAlpha = this.imgAlpha;
      ctx.drawImage(this.store.image, 0, 0, st.imgW, st.imgH);
      ctx.globalAlpha = 1;
    }
    // rejilla de 1 m
    if (this.showGrid && v.s * (1 / st.scale) > 14) this.#grid(ctx);
    // estancias
    const det = this.#det();
    this.#drawRooms(ctx, det);

    // muros
    for (const wl of st.walls) this.#drawWall(ctx, wl);
    // aperturas
    for (const o of st.openings) this.#drawOpening(ctx, o);
    // mobiliario
    for (const f of st.furniture) this.#drawFurniture(ctx, f);
    // selección y vértices
    this.#drawSelection(ctx);
    // extremos de muro sueltos (por donde una estancia no se cierra)
    if (this.showLeaks) {
      const deg = {};
      for (const wl of st.walls) { deg[wl.a] = (deg[wl.a] || 0) + 1; deg[wl.b] = (deg[wl.b] || 0) + 1; }
      ctx.strokeStyle = '#e0592a'; ctx.lineWidth = 2 / this.view.s; ctx.fillStyle = 'rgba(224,89,42,0.25)';
      for (const [id, d] of Object.entries(deg)) {
        if (d !== 1) continue;
        const p = st.vertices[id];
        ctx.beginPath(); ctx.arc(p.x, p.y, 9 / this.view.s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    // previsualización
    this.#drawPreview(ctx);
    ctx.restore();
    // textos en pantalla
    this.#drawLabels(ctx, det);
    this.#drawMeasure(ctx);
  }

  #grid(ctx) {
    const st = this.st, step = 1 / st.scale; // 1 m en px de plano
    const tl = this.toPlan(0, 0), br = this.toPlan(this.W, this.H);
    ctx.strokeStyle = 'rgba(0,0,0,0.07)';
    ctx.lineWidth = 1 / this.view.s;
    ctx.beginPath();
    for (let x = Math.floor(tl.x / step) * step; x < br.x; x += step) { ctx.moveTo(x, tl.y); ctx.lineTo(x, br.y); }
    for (let y = Math.floor(tl.y / step) * step; y < br.y; y += step) { ctx.moveTo(tl.x, y); ctx.lineTo(br.x, y); }
    ctx.stroke();
  }

  #drawRooms(ctx, det) {
    const { ras, labels, rooms } = det;
    if (!this.roomImg) {
      const c = document.createElement('canvas');
      c.width = ras.gw; c.height = ras.gh;
      const g = c.getContext('2d'), id = g.createImageData(ras.gw, ras.gh);
      const cols = rooms.map((r, i) => {
        if (!r.valid) return null;
        const h = HUES[i % HUES.length];
        const [rr, gg, bb] = hsl(h, 55, 72);
        return [rr, gg, bb];
      });
      for (let i = 0; i < labels.length; i++) {
        const c0 = labels[i] >= 0 ? cols[labels[i]] : null;
        if (!c0) continue;
        id.data[i * 4] = c0[0]; id.data[i * 4 + 1] = c0[1]; id.data[i * 4 + 2] = c0[2]; id.data[i * 4 + 3] = 255;
      }
      g.putImageData(id, 0, 0);
      this.roomImg = c;
    }
    ctx.globalAlpha = 0.45;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.roomImg, ras.x0, ras.y0, ras.gw * ras.cell, ras.gh * ras.cell);
    ctx.globalAlpha = 1;
  }

  #wallPoly(wl) {
    const g = wallGeom(this.st, wl), h = wl.t / 2;
    return [[g.ax + g.nx * h, g.ay + g.ny * h], [g.bx + g.nx * h, g.by + g.ny * h], [g.bx - g.nx * h, g.by - g.ny * h], [g.ax - g.nx * h, g.ay - g.ny * h]];
  }

  #drawWall(ctx, wl) {
    const g = wallGeom(this.st, wl), h = wl.t / 2;
    // prolongación en los extremos con unión, para esquinas limpias
    const capA = this.#deg(wl.a) > 1 ? h : 0, capB = this.#deg(wl.b) > 1 ? h : 0;
    const ax = g.ax - g.ux * capA, ay = g.ay - g.uy * capA, bx = g.bx + g.ux * capB, by = g.by + g.uy * capB;
    ctx.beginPath();
    ctx.moveTo(ax + g.nx * h, ay + g.ny * h); ctx.lineTo(bx + g.nx * h, by + g.ny * h);
    ctx.lineTo(bx - g.nx * h, by - g.ny * h); ctx.lineTo(ax - g.nx * h, ay - g.ny * h);
    ctx.closePath();
    const isSel = this.sel?.type === 'wall' && this.sel.id === wl.id, isHov = this.hover?.type === 'wall' && this.hover.id === wl.id;
    ctx.fillStyle = isSel ? '#1d6fd6' : isHov ? '#4a5563' : (wl.color && wl.color !== this.st.wallColor ? wl.color : '#2f353d');
    ctx.fill();
  }

  #deg(vid) { return this.st.walls.reduce((n, w) => n + (w.a === vid) + (w.b === vid), 0); }

  #drawOpening(ctx, o) {
    const st = this.st, wl = st.walls.find(w => w.id === o.wall);
    if (!wl) return;
    const g = wallGeom(st, wl), half = o.width / st.scale / 2, t = wl.t;
    const cx = g.ax + g.ux * g.len * o.pos, cy = g.ay + g.uy * g.len * o.pos;
    const isSel = this.sel?.type === 'opening' && this.sel.id === o.id;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.atan2(g.uy, g.ux));
    ctx.fillStyle = '#eef0f2';
    ctx.fillRect(-half, -t / 2 - 0.5, half * 2, t + 1);
    ctx.lineWidth = Math.max(1 / this.view.s, t * 0.12);
    ctx.strokeStyle = isSel ? '#1d6fd6' : '#2f353d';
    if (o.type === 'door') {
      ctx.beginPath();
      ctx.moveTo(-half, -t / 2); ctx.lineTo(-half, t / 2); ctx.moveTo(half, -t / 2); ctx.lineTo(half, t / 2);
      ctx.stroke();
      // bisagra en un extremo (mirror = extremo final) y apertura hacia +n o -n (flip)
      const R = half * 2, hx = o.mirror ? half : -half, closed = o.mirror ? Math.PI : 0, open = o.flip ? -Math.PI / 2 : Math.PI / 2;
      let delta = open - closed;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(hx, 0); ctx.lineTo(hx, o.flip ? -R : R); // hoja abierta
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, 0, R, closed, open, delta < 0); // recorrido de la hoja
      ctx.stroke();
    } else if (o.type === 'window' || o.type === 'glass') {
      ctx.beginPath();
      ctx.rect(-half, -t / 2, half * 2, t);
      ctx.moveTo(-half, 0); ctx.lineTo(half, 0);
      if (o.type === 'glass') {
        // cristalera: línea doble y una marca por cada hoja
        ctx.moveTo(-half, -t / 4); ctx.lineTo(half, -t / 4); ctx.moveTo(-half, t / 4); ctx.lineTo(half, t / 4);
        const n = Math.max(1, Math.round((o.width) / 1.2));
        for (let i = 1; i < n; i++) { const x = -half + (half * 2 * i) / n; ctx.moveTo(x, -t / 2); ctx.lineTo(x, t / 2); }
      }
      ctx.stroke();
    } else {
      ctx.setLineDash([t * 0.4, t * 0.3]);
      ctx.beginPath();
      ctx.moveTo(-half, -t / 2); ctx.lineTo(half, -t / 2); ctx.moveTo(-half, t / 2); ctx.lineTo(half, t / 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  #drawFurniture(ctx, f) {
    const k = this.st.scale, w = f.w / k, d = f.d / k, def = CATALOG[f.type];
    const isSel = this.sel?.type === 'furniture' && this.sel.id === f.id;
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate((f.rot * Math.PI) / 180);
    ctx.fillStyle = isSel ? 'rgba(29,111,214,0.25)' : 'rgba(255,255,255,0.82)';
    ctx.strokeStyle = isSel ? '#1d6fd6' : '#5f6b78';
    ctx.lineWidth = 1.2 / this.view.s;
    if (def?.round) { ctx.beginPath(); ctx.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    else {
      ctx.fillRect(-w / 2, -d / 2, w, d); ctx.strokeRect(-w / 2, -d / 2, w, d);
      // marca el frente
      ctx.beginPath(); ctx.moveTo(-w / 2, -d / 2 + d * 0.14); ctx.lineTo(w / 2, -d / 2 + d * 0.14); ctx.stroke();
    }
    ctx.restore();
  }

  #drawSelection(ctx) {
    const st = this.st, s = this.sel, r = 5 / this.view.s;
    const showV = this.tool === 'select' && (s?.type === 'wall' || s?.type === 'vertex' || this.hover?.type === 'wall' || this.hover?.type === 'vertex');
    if (showV) {
      const ids = new Set();
      for (const wl of st.walls) {
        if ((s?.type === 'wall' && s.id === wl.id) || (this.hover?.type === 'wall' && this.hover.id === wl.id)) { ids.add(wl.a); ids.add(wl.b); }
      }
      if (s?.type === 'vertex') ids.add(s.id);
      if (this.hover?.type === 'vertex') ids.add(this.hover.id);
      for (const id of ids) {
        const p = st.vertices[id];
        if (!p) continue;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = s?.type === 'vertex' && s.id === id ? '#1d6fd6' : '#fff';
        ctx.fill(); ctx.lineWidth = 1.5 / this.view.s; ctx.strokeStyle = '#1d6fd6'; ctx.stroke();
      }
    }
    if (this.snapMark) {
      ctx.beginPath(); ctx.arc(this.snapMark.x, this.snapMark.y, 6 / this.view.s, 0, Math.PI * 2);
      ctx.strokeStyle = this.snapMark.kind === 'vertex' ? '#e0592a' : '#1d6fd6';
      ctx.lineWidth = 2 / this.view.s; ctx.stroke();
    }
  }

  #drawPreview(ctx) {
    if (this.tool === 'wall' && this.chain && this.cursor) {
      const sn = this.snapMark || this.cursor;
      ctx.strokeStyle = '#1d6fd6'; ctx.lineWidth = Math.max(defaultThickness(this.st), 2); ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.moveTo(this.chain.x, this.chain.y); ctx.lineTo(sn.x, sn.y); ctx.stroke(); ctx.globalAlpha = 1;
    }
    if (this.tool === 'furniture' && this.place && this.cursor) {
      const d = CATALOG[this.place], k = this.st.scale;
      ctx.globalAlpha = 0.5; ctx.fillStyle = '#1d6fd6';
      ctx.fillRect(this.cursor.x - d.w / k / 2, this.cursor.y - d.d / k / 2, d.w / k, d.d / k);
      ctx.globalAlpha = 1;
    }
  }

  #drawLabels(ctx, det) {
    const st = this.st, v = this.view;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const r of det.rooms) {
      if (!r.valid) continue;
      const p = this.toScreen(r.x, r.y);
      const selR = this.sel?.type === 'room' && this.sel.id === r.id;
      ctx.font = `600 ${Math.max(11, Math.min(15, v.s * 14))}px system-ui, sans-serif`;
      ctx.fillStyle = selR ? '#1d6fd6' : '#1c2733';
      ctx.fillText(r.name, p.x, p.y - 8);
      ctx.font = `${Math.max(10, Math.min(13, v.s * 12))}px system-ui, sans-serif`;
      ctx.fillStyle = selR ? '#1d6fd6' : '#4a5663';
      ctx.fillText(r.area.toFixed(1) + ' m²', p.x, p.y + 8);
    }
    // cotas de muros
    const sel = this.sel;
    ctx.font = '11px system-ui, sans-serif';
    for (const wl of st.walls) {
      const show = this.showDims || (sel?.type === 'wall' && sel.id === wl.id) || (this.hover?.type === 'wall' && this.hover.id === wl.id);
      if (!show) continue;
      const g = wallGeom(st, wl), mid = this.toScreen((g.ax + g.bx) / 2, (g.ay + g.by) / 2);
      const off = (wl.t / 2 + 7 / v.s) * v.s;
      const text = (g.len * st.scale).toFixed(2) + ' m';
      const x = mid.x + g.nx * off, y = mid.y + g.ny * off;
      const wd = ctx.measureText(text).width + 8;
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(x - wd / 2, y - 8, wd, 16);
      ctx.fillStyle = '#1d3b5c'; ctx.fillText(text, x, y);
    }
  }

  #drawMeasure(ctx) {
    if (!this.measure) return;
    const pts = this.measure.slice();
    if (pts.length === 1 && this.cursor) pts.push((this.snapMark && this.snapMark.kind) ? this.snapMark : this.cursor);
    const a = this.toScreen(pts[0].x, pts[0].y);
    ctx.fillStyle = '#e0592a'; ctx.beginPath(); ctx.arc(a.x, a.y, 4, 0, Math.PI * 2); ctx.fill();
    if (pts.length < 2) return;
    const b = this.toScreen(pts[1].x, pts[1].y);
    ctx.strokeStyle = '#e0592a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.beginPath(); ctx.arc(b.x, b.y, 4, 0, Math.PI * 2); ctx.fill();
    const m = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) * this.st.scale;
    const text = m.toFixed(2) + ' m', mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 12;
    ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center';
    const wd = ctx.measureText(text).width + 10;
    ctx.fillStyle = '#e0592a'; ctx.fillRect(mx - wd / 2, my - 9, wd, 18);
    ctx.fillStyle = '#fff'; ctx.fillText(text, mx, my);
  }
}

function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}
