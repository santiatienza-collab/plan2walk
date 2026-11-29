import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { greedyRects } from './planParser.js';

const EYE = 1.6, RADIUS = 0.25, SPEED = 2.2;

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x14171c);
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 500);
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(5, 12, 7);
    this.scene.add(sun);

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.mode = 'orbit';
    this.plan = null;
    this.keys = new Set();
    this.move = { x: 0, y: 0 }; // joystick táctil
    this.yaw = 0;
    this.pitch = 0;
    this.pos = new THREE.Vector2();
    this.clock = new THREE.Clock();
    this.ray = new THREE.Raycaster();
    this.#bindInput();
    addEventListener('resize', () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop(() => this.#frame());
  }

  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / Math.max(1, r.height);
    this.camera.updateProjectionMatrix();
  }

  /** plan: {w,h,walls,start:{x,y}}; opts: {meters, wallHeight, ceiling} */
  build(plan, opts) {
    const first = !this.plan;
    this.plan = plan;
    this.opts = opts;
    this.cell = opts.meters / plan.w;
    const { w, h, walls } = plan, c = this.cell;
    this.group.traverse(o => { o.geometry?.dispose(); });
    this.group.clear();

    const geos = greedyRects(walls, w, h).map(r => {
      const g = new THREE.BoxGeometry(r.w * c, opts.wallHeight, r.h * c);
      g.translate((r.x + r.w / 2 - w / 2) * c, opts.wallHeight / 2, (r.y + r.h / 2 - h / 2) * c);
      return g;
    });
    if (geos.length) {
      const wallMesh = new THREE.Mesh(mergeGeometries(geos),
        new THREE.MeshStandardMaterial({ color: 0xece7de, roughness: 0.9 }));
      this.group.add(wallMesh);
      geos.forEach(g => g.dispose());
    }
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w * c, h * c),
      new THREE.MeshStandardMaterial({ color: 0x9a8165, roughness: 0.8 }));
    floor.rotation.x = -Math.PI / 2;
    floor.name = 'floor';
    this.group.add(floor);

    this.ceilingMesh = new THREE.Mesh(new THREE.PlaneGeometry(w * c, h * c),
      new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.BackSide }));
    this.ceilingMesh.rotation.x = -Math.PI / 2;
    this.ceilingMesh.position.y = opts.wallHeight;
    this.ceilingMesh.visible = this.mode === 'walk' && opts.ceiling;
    this.group.add(this.ceilingMesh);

    if (first || this.mode === 'orbit') {
      this.pos.set((plan.start.x - w / 2) * c, (plan.start.y - h / 2) * c);
    }
    if (this.mode === 'orbit' && first) this.#frameOrbit();
  }

  /** Reencuadra la cámara aérea (nuevo plano). */
  reset() { this.plan = null; }

  #frameOrbit() {
    const size = this.opts.meters;
    this.camera.position.set(0, size * 0.9, size * 0.55);
    this.orbit.target.set(0, 0, 0);
    this.orbit.update();
  }

  setMode(mode, at) {
    this.mode = mode;
    if (at) this.pos.copy(at);
    const walk = mode === 'walk';
    this.orbit.enabled = !walk;
    if (this.ceilingMesh) this.ceilingMesh.visible = walk && this.opts.ceiling;
    if (walk) {
      this.pitch = 0;
    } else {
      if (this.opts) this.#frameOrbit();
      if (document.pointerLockElement) document.exitPointerLock();
    }
  }

  #blocked(x, z) {
    const { w, h, walls } = this.plan, c = this.cell;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const gx = Math.floor((x + Math.cos(a) * RADIUS) / c + w / 2);
      const gy = Math.floor((z + Math.sin(a) * RADIUS) / c + h / 2);
      if (gx < 0 || gy < 0 || gx >= w || gy >= h || walls[gy * w + gx]) return true;
    }
    return false;
  }

  #frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.mode === 'walk' && this.plan) {
      let f = this.move.y, s = this.move.x;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) f += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) f -= 1;
      if (this.keys.has('KeyD')) s += 1;
      if (this.keys.has('KeyA')) s -= 1;
      if (this.keys.has('ArrowLeft')) this.yaw += 1.8 * dt;
      if (this.keys.has('ArrowRight')) this.yaw -= 1.8 * dt;
      const len = Math.hypot(f, s);
      if (len > 0) {
        const k = (SPEED * (this.keys.has('ShiftLeft') ? 2 : 1) * dt) / Math.max(1, len);
        const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
        const dx = (-sin * f + cos * s) * k, dz = (-cos * f - sin * s) * k;
        if (!this.#blocked(this.pos.x + dx, this.pos.y)) this.pos.x += dx;
        if (!this.#blocked(this.pos.x, this.pos.y + dz)) this.pos.y += dz;
      }
      this.camera.position.set(this.pos.x, EYE, this.pos.y);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    } else {
      this.orbit.update();
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** Devuelve el punto del suelo bajo un clic (coordenadas de pantalla). */
  pickFloor(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects(this.group.children, false).find(i => i.object.name === 'floor');
    return hit ? new THREE.Vector2(hit.point.x, hit.point.z) : null;
  }

  #bindInput() {
    addEventListener('keydown', e => this.keys.add(e.code));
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
