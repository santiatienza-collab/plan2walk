import * as THREE from 'three';

// Catálogo de mobiliario paramétrico (medidas reales en metros: w = ancho, d = fondo, h = alto).
const mat = (c, r = 0.7) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
const box = (w, h, d, color, x = 0, y = 0, z = 0, r) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, r));
  m.position.set(x, y + h / 2, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
};
const cyl = (rad, h, color, x = 0, y = 0, z = 0, rt) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt ?? rad, rad, h, 28), mat(color));
  m.position.set(x, y + h / 2, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
};
const group = (...ch) => { const g = new THREE.Group(); ch.forEach(c => g.add(c)); return g; };

const wood = '#a9825a', white = '#f1f1ef', fabric = '#8b95a1', dark = '#3b3d40';

export const CATALOG = {
  bed: { name: 'Cama doble', cat: 'Dormitorio', w: 1.6, d: 2.0, h: 0.55, color: '#d7d2c8', build: (w, d, h, c) => group(
    box(w, 0.25, d, wood), box(w * 0.96, 0.22, d * 0.94, c, 0, 0.25, d * 0.02), box(w, 0.9, 0.08, wood, 0, 0, -d / 2 + 0.04),
    box(w * 0.4, 0.12, 0.35, '#ffffff', -w * 0.22, 0.47, -d / 2 + 0.3), box(w * 0.4, 0.12, 0.35, '#ffffff', w * 0.22, 0.47, -d / 2 + 0.3)) },
  bed1: { name: 'Cama individual', cat: 'Dormitorio', w: 0.9, d: 2.0, h: 0.55, color: '#d7d2c8', build: (w, d, h, c) => group(
    box(w, 0.25, d, wood), box(w * 0.94, 0.22, d * 0.94, c, 0, 0.25, d * 0.02), box(w, 0.8, 0.08, wood, 0, 0, -d / 2 + 0.04),
    box(w * 0.7, 0.12, 0.35, '#ffffff', 0, 0.47, -d / 2 + 0.3)) },
  nightstand: { name: 'Mesilla', cat: 'Dormitorio', w: 0.45, d: 0.4, h: 0.5, color: wood, build: (w, d, h, c) => group(box(w, h, d, c)) },
  wardrobe: { name: 'Armario', cat: 'Dormitorio', w: 1.8, d: 0.6, h: 2.2, color: '#e4dfd6', build: (w, d, h, c) => group(
    box(w, h, d, c), box(0.02, h * 0.9, 0.02, dark, 0, 0.1, d / 2 + 0.01)) },
  sofa: { name: 'Sofá 3 plazas', cat: 'Salón', w: 2.2, d: 0.95, h: 0.85, color: fabric, build: (w, d, h, c) => group(
    box(w, 0.4, d, c), box(w, 0.5, 0.25, c, 0, 0.4, -d / 2 + 0.125), box(0.2, 0.62, d, c, -w / 2 + 0.1, 0.1, 0), box(0.2, 0.62, d, c, w / 2 - 0.1, 0.1, 0)) },
  armchair: { name: 'Sillón', cat: 'Salón', w: 0.9, d: 0.9, h: 0.85, color: '#a98d6f', build: (w, d, h, c) => group(
    box(w, 0.4, d, c), box(w, 0.5, 0.22, c, 0, 0.4, -d / 2 + 0.11), box(0.18, 0.6, d, c, -w / 2 + 0.09, 0.1, 0), box(0.18, 0.6, d, c, w / 2 - 0.09, 0.1, 0)) },
  tvunit: { name: 'Mueble TV', cat: 'Salón', w: 1.8, d: 0.4, h: 0.5, color: '#5b4a3b', build: (w, d, h, c) => group(
    box(w, h, d, c), box(1.1, 0.65, 0.05, '#111', 0, h, 0), box(0.3, 0.05, 0.2, '#111', 0, h, 0)) },
  coffee: { name: 'Mesa de centro', cat: 'Salón', w: 1.1, d: 0.6, h: 0.42, color: wood, build: (w, d, h, c) => group(
    box(w, 0.05, d, c, 0, h - 0.05), box(0.05, h - 0.05, 0.05, c, -w / 2 + 0.05, 0, -d / 2 + 0.05), box(0.05, h - 0.05, 0.05, c, w / 2 - 0.05, 0, -d / 2 + 0.05),
    box(0.05, h - 0.05, 0.05, c, -w / 2 + 0.05, 0, d / 2 - 0.05), box(0.05, h - 0.05, 0.05, c, w / 2 - 0.05, 0, d / 2 - 0.05)) },
  shelf: { name: 'Estantería', cat: 'Salón', w: 1.0, d: 0.35, h: 1.9, color: wood, build: (w, d, h, c) => group(box(w, h, d, c)) },
  table: { name: 'Mesa comedor', cat: 'Cocina/Comedor', w: 1.6, d: 0.9, h: 0.75, color: wood, build: (w, d, h, c) => group(
    box(w, 0.05, d, c, 0, h - 0.05), box(0.07, h - 0.05, 0.07, c, -w / 2 + 0.08, 0, -d / 2 + 0.08), box(0.07, h - 0.05, 0.07, c, w / 2 - 0.08, 0, -d / 2 + 0.08),
    box(0.07, h - 0.05, 0.07, c, -w / 2 + 0.08, 0, d / 2 - 0.08), box(0.07, h - 0.05, 0.07, c, w / 2 - 0.08, 0, d / 2 - 0.08)) },
  tableR: { name: 'Mesa redonda', cat: 'Cocina/Comedor', w: 1.1, d: 1.1, h: 0.75, color: wood, round: true, build: (w, d, h, c) => group(
    cyl(w / 2, 0.05, c, 0, h - 0.05), cyl(0.06, h - 0.05, c, 0, 0)) },
  chair: { name: 'Silla', cat: 'Cocina/Comedor', w: 0.45, d: 0.45, h: 0.9, color: '#b08d66', build: (w, d, h, c) => group(
    box(w, 0.05, d, c, 0, 0.45), box(w, 0.45, 0.05, c, 0, 0.45, -d / 2 + 0.025), box(0.04, 0.45, 0.04, c, -w / 2 + 0.03, 0, -d / 2 + 0.03),
    box(0.04, 0.45, 0.04, c, w / 2 - 0.03, 0, -d / 2 + 0.03), box(0.04, 0.45, 0.04, c, -w / 2 + 0.03, 0, d / 2 - 0.03), box(0.04, 0.45, 0.04, c, w / 2 - 0.03, 0, d / 2 - 0.03)) },
  desk: { name: 'Escritorio', cat: 'Despacho', w: 1.4, d: 0.7, h: 0.75, color: '#c9b79c', build: (w, d, h, c) => group(
    box(w, 0.04, d, c, 0, h - 0.04), box(0.04, h - 0.04, d, c, -w / 2 + 0.02, 0, 0), box(0.04, h - 0.04, d, c, w / 2 - 0.02, 0, 0)) },
  kitchen: { name: 'Módulo de cocina', cat: 'Cocina/Comedor', w: 1.2, d: 0.62, h: 0.92, color: '#e9e6df', build: (w, d, h, c) => group(
    box(w, h - 0.04, d, c), box(w, 0.04, d + 0.02, '#4a4a4a', 0, h - 0.04)) },
  hob: { name: 'Cocina con placa', cat: 'Cocina/Comedor', w: 0.6, d: 0.62, h: 0.92, color: '#e9e6df', build: (w, d, h, c) => group(
    box(w, h - 0.02, d, c), box(w - 0.06, 0.02, d - 0.08, '#202020', 0, h - 0.02), cyl(0.07, 0.01, '#555', -0.14, h, -0.1), cyl(0.07, 0.01, '#555', 0.14, h, -0.1),
    cyl(0.07, 0.01, '#555', -0.14, h, 0.12), cyl(0.07, 0.01, '#555', 0.14, h, 0.12)) },
  fridge: { name: 'Frigorífico', cat: 'Cocina/Comedor', w: 0.7, d: 0.7, h: 1.85, color: '#d8dadb', build: (w, d, h, c) => group(box(w, h, d, c, 0, 0, 0, 0.35), box(0.02, 0.5, 0.03, '#777', w / 2 - 0.08, 1.0, d / 2 + 0.01)) },
  toilet: { name: 'Inodoro', cat: 'Baño', w: 0.4, d: 0.7, h: 0.8, color: '#fafafa', build: (w, d, h, c) => group(
    box(w, 0.4, 0.5, c, 0, 0, 0.1, 0.3), box(w, 0.4, 0.2, c, 0, 0.4, -d / 2 + 0.1, 0.3)) },
  basin: { name: 'Lavabo', cat: 'Baño', w: 0.6, d: 0.45, h: 0.85, color: '#fafafa', build: (w, d, h, c) => group(
    box(w, 0.1, d, c, 0, h - 0.1, 0, 0.3), box(0.12, h - 0.1, 0.12, c, 0, 0, -d / 2 + 0.1, 0.3)) },
  bath: { name: 'Bañera', cat: 'Baño', w: 1.7, d: 0.75, h: 0.55, color: '#fafafa', build: (w, d, h, c) => group(
    box(w, h, d, c, 0, 0, 0, 0.3), box(w - 0.2, 0.02, d - 0.2, '#cfe6f3', 0, h - 0.01, 0, 0.1)) },
  shower: { name: 'Plato de ducha', cat: 'Baño', w: 0.9, d: 0.9, h: 0.1, color: '#f0f0f0', build: (w, d, h, c) => group(box(w, h, d, c, 0, 0, 0, 0.3)) },
  rug: { name: 'Alfombra', cat: 'Decoración', w: 2.0, d: 1.4, h: 0.02, color: '#a3b3b9', build: (w, d, h, c) => group(box(w, h, d, c, 0, 0, 0, 1)) },
  plant: { name: 'Planta', cat: 'Decoración', w: 0.5, d: 0.5, h: 1.1, color: '#4f8a4b', round: true, build: (w, d, h, c) => group(
    cyl(0.17, 0.3, '#a6674a', 0, 0, 0, 0.14), (() => { const s = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), mat(c)); s.position.y = 0.75; s.castShadow = true; return s; })()) },
  lamp: { name: 'Lámpara de pie', cat: 'Decoración', w: 0.35, d: 0.35, h: 1.6, color: '#f6e7b8', round: true, light: true, build: (w, d, h, c) => group(
    cyl(0.15, 0.03, '#333'), cyl(0.015, h - 0.3, '#333', 0, 0.03), cyl(0.17, 0.3, c, 0, h - 0.3, 0, 0.1)) },
};

export const CATEGORIES = [...new Set(Object.values(CATALOG).map(i => i.cat))];

/** Crea el objeto 3D de un mueble del proyecto. */
export function buildFurniture(item) {
  const def = CATALOG[item.type];
  if (!def) return new THREE.Group();
  const g = def.build(item.w, item.d, item.h, item.color || def.color);
  if (def.light) {
    const l = new THREE.PointLight(0xffe2a8, 0.9, 6, 1.6);
    l.position.set(0, item.h - 0.2, 0);
    g.add(l);
  }
  return g;
}

export function newFurniture(st, type, x, y, uid) {
  const d = CATALOG[type];
  return { id: uid(st), type, x, y, rot: 0, w: d.w, d: d.d, h: d.h, color: d.color };
}
