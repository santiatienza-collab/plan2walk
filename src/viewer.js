import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { wallGeom, detectRooms, rasterize, bounds, vertexDegree } from './model.js';
import { floorMaterial, paint, glass, frameMat } from './materials.js';
import { buildFurniture } from './furniture.js';

const EYE = 1.6, RADIUS = 0.25, SPEED = 2.2;

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 800);
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.495;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.4);
    this.sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.head = new THREE.PointLight(0xffffff, 0, 9, 1.4);
    this.scene.add(this.hemi, this.sun, this.sun.target, this.head);

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.mode = 'orbit';
    this.day = true;
    this.showFurniture = true;
    this.lowWalls = false;
    this.st = null;
    this.keys = new Set();
    this.move = { x: 0, y: 0 };
    this.yaw = 0;
    this.pitch = 0;
    this.pos = new THREE.Vector2(); // en píxeles de plano
    this.clock = new THREE.Clock();
    this.ray = new THREE.Raycaster();
    this.onRoom = null;
    this.lastRoom = null;
    this.#applyDay();
    this.#bindInput();
    addEventListener('resize', () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop(() => this.#frame());
  }

  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
  }

  #applyDay() {
    const d = this.day;
    this.scene.background = new THREE.Color(d ? 0xdfe8ef : 0x0d1117);
    this.hemi.intensity = d ? 1.4 : 0.25;
    this.sun.intensity = d ? 2.2 : 0.05;
    this.head.intensity = this.mode === 'walk' ? (d ? 0.35 : 1.1) : 0;
    this.renderer.toneMappingExposure = d ? 1 : 1.2;
  }
  setDay(d) { this.day = d; this.#applyDay(); }
  setFurniture(v) { this.showFurniture = v; if (this.furn) this.furn.visible = v; }
  setLowWalls(v) { this.lowWalls = v; if (this.st) this.build(this.st, { keepCamera: true }); }

  /** Píxeles de plano -> metros de escena. */
  w(px, py) { return [(px - this.ox) * this.st.scale, (py - this.oy) * this.st.scale]; }

  build(st, { keepCamera = false } = {}) {
    this.st = st;
    const b = bounds(st);
    this.ox = (b.x0 + b.x1) / 2;
    this.oy = (b.y0 + b.y1) / 2;
    const first = !this.hasBuilt;
    this.hasBuilt = true;
    this.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    this.group.clear();
    const S = st.scale, H = st.wallHeight;
    const sizeM = Math.max(b.x1 - b.x0, b.y1 - b.y0) * S;

    // ---- suelo exterior
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(sizeM * 4, sizeM * 4), paint('#9aa3a0', { roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.03;
    ground.receiveShadow = true;
    ground.name = 'ground';
    this.group.add(ground);

    // ---- muros
    const byColor = new Map();
    const pushGeo = (color, g) => { if (!byColor.has(color)) byColor.set(color, []); byColor.get(color).push(g); };
    const cut = this.lowWalls && this.mode === 'orbit' ? Math.min(H, 0.35) : H;
    const extras = new THREE.Group();
    for (const wl of st.walls) {
      const g = wallGeom(st, wl);
      const Lm = g.len * S, tm = wl.t * S, color = wl.color || st.wallColor;
      const ang = -Math.atan2(g.uy, g.ux);
      const [ax, az] = this.w(g.ax, g.ay);
      const ux = g.ux, uz = g.uy;
      const capA = vertexDegree(st, wl.a) > 1 ? tm / 2 : 0, capB = vertexDegree(st, wl.b) > 1 ? tm / 2 : 0;
      const piece = (s0, s1, y0, y1) => {
        if (s1 - s0 < 0.003 || y1 - y0 < 0.003) return;
        const geo = new THREE.BoxGeometry(s1 - s0, y1 - y0, tm);
        geo.rotateY(ang);
        const mid = (s0 + s1) / 2;
        geo.translate(ax + ux * mid, (y0 + y1) / 2, az + uz * mid);
        pushGeo(color, geo);
      };
      const ops = st.openings.filter(o => o.wall === wl.id).map(o => {
        const c = o.pos * Lm, half = Math.min(o.width / 2, Lm / 2);
        return { o, s0: Math.max(0, c - half), s1: Math.min(Lm, c + half) };
      }).sort((p, q) => p.s0 - q.s0);
      let cursor = -capA;
      for (const { o, s0, s1 } of ops) {
        piece(cursor, s0, 0, cut);
        const sill = Math.max(0, o.sill || 0), top = Math.min(H, sill + (o.height || 2.1));
        if (sill > 0) piece(s0, s1, 0, Math.min(sill, cut));
        if (top < cut) piece(s0, s1, top, cut);
        cursor = s1;
        // marco y cristal
        if (o.type !== 'open' && !this.lowWalls) {
          const fr = 0.05, depth = tm + 0.02, wd = s1 - s0, hh = top - sill;
          const frameBox = (len, hgt, off, y) => {
            const gg = new THREE.Mesh(new THREE.BoxGeometry(len, hgt, depth), frameMat);
            gg.rotation.y = ang;
            gg.position.set(ax + ux * off, y, az + uz * off);
            extras.add(gg);
          };
          frameBox(fr, hh, s0 + fr / 2, sill + hh / 2);
          frameBox(fr, hh, s1 - fr / 2, sill + hh / 2);
          frameBox(wd, fr, (s0 + s1) / 2, top - fr / 2);
          if (o.type === 'window' || o.type === 'glass') {
            frameBox(wd, fr, (s0 + s1) / 2, sill + fr / 2);
            if (o.type === 'glass') {
              // cristalera: cristal de suelo a techo dividido en hojas de ~1,2 m
              const n = Math.max(1, Math.round(wd / 1.2));
              for (let i = 1; i < n; i++) frameBox(fr * 0.8, hh, s0 + (wd * i) / n, sill + hh / 2);
            }
            const pane = new THREE.Mesh(new THREE.BoxGeometry(wd - fr, hh - fr, 0.01), glass);
            pane.rotation.y = ang;
            pane.position.set(ax + ux * (s0 + s1) / 2, sill + hh / 2, az + uz * (s0 + s1) / 2);
            extras.add(pane);
          } else {
            // umbral de suelo
            const th = new THREE.Mesh(new THREE.BoxGeometry(wd, 0.012, tm), floorMaterial(st.floorDefault));
            th.rotation.y = ang;
            th.position.set(ax + ux * (s0 + s1) / 2, 0.006, az + uz * (s0 + s1) / 2);
            th.receiveShadow = true;
            extras.add(th);
          }
        }
      }
      piece(cursor, Lm + capB, 0, cut);
    }
    for (const [color, geos] of byColor) {
      const mesh = new THREE.Mesh(mergeGeometries(geos), paint(color));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'walls';
      this.group.add(mesh);
      geos.forEach(g => g.dispose());
    }
    this.group.add(extras);

    // ---- estancias: suelos y techos
    const det = detectRooms(st);
    this.det = det;
    const { ras, labels } = det;
    const cellM = ras.cell * S;
    const floorGeos = new Map(), ceilGeos = [];
    for (const room of det.rooms) {
      if (!room.valid) continue;
      for (const r of greedyCells(labels, ras.gw, ras.gh, room.id)) {
        const x0 = (ras.x0 + r.x * ras.cell - this.ox) * S, z0 = (ras.y0 + r.y * ras.cell - this.oy) * S;
        const wm = r.w * cellM, hm = r.h * cellM;
        const fg = new THREE.PlaneGeometry(wm, hm);
        fg.rotateX(-Math.PI / 2);
        fg.translate(x0 + wm / 2, 0.001, z0 + hm / 2);
        const uv = fg.attributes.uv, pos = fg.attributes.position;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i), pos.getZ(i));
        if (!floorGeos.has(room.floor)) floorGeos.set(room.floor, []);
        floorGeos.get(room.floor).push(fg);
        const cg = new THREE.PlaneGeometry(wm, hm);
        cg.rotateX(Math.PI / 2);
        cg.translate(x0 + wm / 2, H, z0 + hm / 2);
        ceilGeos.push(cg);
      }
    }
    for (const [key, geos] of floorGeos) {
      const m = new THREE.Mesh(mergeGeometries(geos), floorMaterial(key));
      m.receiveShadow = true;
      m.name = 'floor';
      this.group.add(m);
    }
    this.ceiling = null;
    if (ceilGeos.length) {
      this.ceiling = new THREE.Mesh(mergeGeometries(ceilGeos), new THREE.MeshStandardMaterial({ color: st.ceilingColor, emissive: st.ceilingColor, emissiveIntensity: 0.55, roughness: 1 }));
      this.ceiling.receiveShadow = true;
      this.group.add(this.ceiling);
    }
    this.ceiling && (this.ceiling.visible = this.mode === 'walk');

    // ---- mobiliario
    this.furn = new THREE.Group();
    for (const it of st.furniture) {
      const obj = buildFurniture({ ...it, w: it.w, d: it.d, h: it.h });
      const [x, z] = this.w(it.x, it.y);
      obj.position.set(x, 0, z);
      obj.rotation.y = (-it.rot * Math.PI) / 180;
      this.furn.add(obj);
    }
    this.furn.visible = this.showFurniture;
    this.group.add(this.furn);

    // ---- luz solar y colisiones
    const half = sizeM * 0.75;
    this.sun.position.set(half * 0.8, half * 1.4, half * 0.5);
    this.sun.target.position.set(0, 0, 0);
    Object.assign(this.sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: half * 5 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.col = rasterize(st, { openThrough: true });
    if (first || !keepCamera) this.frameOrbit(sizeM);
    if (first || !this.startSet) this.pos.set(this.ox, this.oy);
    this.#applyDay();
  }

  /** Punto de inicio del recorrido: centro de la estancia más grande. */
  defaultStart() {
    const r = (this.det?.rooms || []).filter(q => q.valid).sort((a, b) => b.area - a.area)[0];
    return r ? { x: r.x, y: r.y } : { x: this.ox, y: this.oy };
  }

  frameOrbit(sizeM) {
    sizeM = sizeM || 10;
    this.camera.position.set(0, sizeM * 0.75, sizeM * 0.5);
    this.orbit.target.set(0, 0, 0);
    this.orbit.update();
  }

  setView(kind) {
    const sizeM = Math.max((bounds(this.st).x1 - bounds(this.st).x0), (bounds(this.st).y1 - bounds(this.st).y0)) * this.st.scale;
    if (kind === 'top') { this.camera.position.set(0, sizeM * 1.25, 0.01); }
    else this.camera.position.set(sizeM * 0.55, sizeM * 0.85, sizeM * 0.7);
    this.orbit.target.set(0, 0, 0);
    this.orbit.update();
  }

  setMode(mode, at) {
    const was = this.mode;
    this.mode = mode;
    if (at) { this.pos.set(at.x, at.y); this.startSet = true; }
    const walk = mode === 'walk';
    this.orbit.enabled = !walk;
    if (this.ceiling) this.ceiling.visible = walk;
    if (walk) {
      if (!at && !this.startSet && this.st) { const s = this.defaultStart(); this.pos.set(s.x, s.y); }
      this.pitch = 0;
    } else if (document.pointerLockElement) document.exitPointerLock();
    this.#applyDay();
    if (this.st && was !== mode && this.lowWalls) this.build(this.st, { keepCamera: true });
  }

  #blocked(px, py) {
    const { grid, gw, gh, cell, x0, y0 } = this.col, r = RADIUS / this.st.scale;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const gx = Math.floor((px + Math.cos(a) * r - x0) / cell), gy = Math.floor((py + Math.sin(a) * r - y0) / cell);
      if (gx < 0 || gy < 0 || gx >= gw || gy >= gh || grid[gy * gw + gx]) return true;
    }
    return false;
  }

  roomAt(px, py) {
    const d = this.det;
    if (!d) return null;
    const i = Math.floor((px - d.ras.x0) / d.ras.cell), j = Math.floor((py - d.ras.y0) / d.ras.cell);
    if (i < 0 || j < 0 || i >= d.ras.gw || j >= d.ras.gh) return null;
    const lab = d.labels[j * d.ras.gw + i];
    return lab >= 0 && d.rooms[lab].valid ? d.rooms[lab] : null;
  }

  #frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.mode === 'walk' && this.st && this.col) {
      let f = this.move.y, s = this.move.x;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) f += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) f -= 1;
      if (this.keys.has('KeyD')) s += 1;
      if (this.keys.has('KeyA')) s -= 1;
      if (this.keys.has('ArrowLeft')) this.yaw += 1.8 * dt;
      if (this.keys.has('ArrowRight')) this.yaw -= 1.8 * dt;
      const len = Math.hypot(f, s);
      if (len > 0) {
        const k = ((SPEED * (this.keys.has('ShiftLeft') ? 2 : 1) * dt) / Math.max(1, len)) / this.st.scale;
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        const dx = (-sin * f + cos * s) * k, dz = (-cos * f - sin * s) * k;
        if (!this.#blocked(this.pos.x + dx, this.pos.y)) this.pos.x += dx;
        if (!this.#blocked(this.pos.x, this.pos.y + dz)) this.pos.y += dz;
      }
      const [x, z] = this.w(this.pos.x, this.pos.y);
      this.camera.position.set(x, EYE, z);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      this.head.position.set(x, EYE, z);
      const room = this.roomAt(this.pos.x, this.pos.y);
      if (room !== this.lastRoom) { this.lastRoom = room; this.onRoom?.(room); }
    } else {
      this.orbit.update();
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** Punto del suelo bajo un clic, en píxeles de plano. */
  pickFloor(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects(this.group.children, true).find(i => i.object.name === 'floor' || i.object.name === 'ground');
    if (!hit) return null;
    return { x: hit.point.x / this.st.scale + this.ox, y: hit.point.z / this.st.scale + this.oy };
  }

  png() { this.renderer.render(this.scene, this.camera); return this.canvas.toDataURL('image/png'); }

  glb() {
    return new Promise((res, rej) => {
      const ex = new GLTFExporter();
      const root = new THREE.Group();
      this.group.children.filter(c => c.name !== 'ground').forEach(c => root.add(c.clone()));
      ex.parse(root, buf => res(new Blob([buf], { type: 'model/gltf-binary' })), rej, { binary: true });
    });
  }

  #bindInput() {
    addEventListener('keydown', e => { if (this.mode === 'walk' && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) this.keys.add(e.code); });
    addEventListener('keyup', e => this.keys.delete(e.code));
    const touch = 'ontouchstart' in window;
    this.canvas.addEventListener('click', () => {
      if (this.mode === 'walk' && !touch) this.canvas.requestPointerLock?.();
    });
    addEventListener('mousemove', e => {
      if (document.pointerLockElement !== this.canvas) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch - e.movementY * 0.0022));
    });
    let look = null;
    this.canvas.addEventListener('touchstart', e => {
      if (this.mode !== 'walk') return;
      const t = e.changedTouches[0];
      look = { id: t.identifier, x: t.clientX, y: t.clientY };
    }, { passive: true });
    this.canvas.addEventListener('touchmove', e => {
      if (this.mode !== 'walk' || !look) return;
      for (const t of e.changedTouches) {
        if (t.identifier !== look.id) continue;
        this.yaw -= (t.clientX - look.x) * 0.005;
        this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch - (t.clientY - look.y) * 0.005));
        look.x = t.clientX; look.y = t.clientY;
      }
    }, { passive: true });
    this.canvas.addEventListener('touchend', () => { look = null; });
  }
}

/** Rectángulos que cubren las celdas de una estancia (menos geometría que celda a celda). */
function greedyCells(labels, gw, gh, id) {
  const used = new Uint8Array(gw * gh), rects = [];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x;
    if (labels[i] !== id || used[i]) continue;
    let x2 = x;
    while (x2 < gw && labels[y * gw + x2] === id && !used[y * gw + x2]) x2++;
    let y2 = y + 1;
    outer: while (y2 < gh) {
      for (let k = x; k < x2; k++) if (labels[y2 * gw + k] !== id || used[y2 * gw + k]) break outer;
      y2++;
    }
    for (let yy = y; yy < y2; yy++) for (let xx = x; xx < x2; xx++) used[yy * gw + xx] = 1;
    rects.push({ x, y, w: x2 - x, h: y2 - y });
  }
  return rects;
}
