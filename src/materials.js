import * as THREE from 'three';

// Texturas procedurales (sin descargar nada): cada una cubre 1 m x 1 m y se repite.
const cache = new Map();

function canvasTex(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();

const MAKERS = {
  parquet: () => canvasTex(512, (g, S) => {
    const plank = S / 4;
    for (let r = 0; r < 4; r++) {
      const off = (r % 2) * (S / 4);
      for (let c = -1; c <= 2; c++) {
        const shade = 150 + rnd() * 40, x = c * (S / 2) + off;
        g.fillStyle = `rgb(${shade + 40},${shade},${shade - 50})`;
        g.fillRect(x, r * plank, S / 2, plank);
        g.strokeStyle = 'rgba(60,35,15,0.55)'; g.lineWidth = 2;
        g.strokeRect(x, r * plank, S / 2, plank);
      }
    }
    g.fillStyle = 'rgba(0,0,0,0.04)';
    for (let i = 0; i < 400; i++) g.fillRect(rnd() * S, rnd() * S, 30 + rnd() * 40, 1);
  }),
  wood_dark: () => canvasTex(512, (g, S) => {
    for (let r = 0; r < 5; r++) {
      const shade = 60 + rnd() * 25;
      g.fillStyle = `rgb(${shade + 25},${shade + 5},${shade - 15})`;
      g.fillRect(0, r * (S / 5), S, S / 5);
      g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 2;
      g.strokeRect(0, r * (S / 5), S, S / 5);
    }
  }),
  tile: () => canvasTex(512, (g, S) => {
    g.fillStyle = '#b9bcc0'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      const v = 178 + rnd() * 18;
      g.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      g.fillRect(i * (S / 2) + 3, j * (S / 2) + 3, S / 2 - 6, S / 2 - 6);
    }
  }),
  ceramic: () => canvasTex(512, (g, S) => {
    g.fillStyle = '#9d8f78'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const v = 214 + rnd() * 10;
      g.fillStyle = `rgb(${v},${v - 12},${v - 38})`;
      g.fillRect(i * (S / 4) + 2, j * (S / 4) + 2, S / 4 - 4, S / 4 - 4);
    }
  }),
  marble: () => canvasTex(512, (g, S) => {
    g.fillStyle = '#ecebe8'; g.fillRect(0, 0, S, S);
    g.strokeStyle = 'rgba(120,120,125,0.35)';
    for (let i = 0; i < 14; i++) {
      g.lineWidth = 1 + rnd() * 2;
      g.beginPath();
      let x = rnd() * S, y = 0;
      g.moveTo(x, y);
      while (y < S) { x += (rnd() - 0.5) * 60; y += 30 + rnd() * 30; g.lineTo(x, y); }
      g.stroke();
    }
    g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 3; g.strokeRect(0, 0, S, S);
  }),
  carpet: () => canvasTex(256, (g, S) => {
    g.fillStyle = '#8f9aa6'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 6000; i++) {
      const v = 120 + rnd() * 60;
      g.fillStyle = `rgba(${v},${v + 8},${v + 18},0.5)`;
      g.fillRect(rnd() * S, rnd() * S, 2, 2);
    }
  }),
  concrete: () => canvasTex(256, (g, S) => {
    g.fillStyle = '#a7a8a6'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 3000; i++) {
      const v = 140 + rnd() * 50;
      g.fillStyle = `rgba(${v},${v},${v},0.35)`;
      g.fillRect(rnd() * S, rnd() * S, 3, 3);
    }
  }),
};

/** Material de suelo con textura a escala real (1 textura = 1 m; las baldosas más pequeñas ya vienen en la imagen). */
export function floorMaterial(key) {
  if (cache.has(key)) return cache.get(key);
  const make = MAKERS[key] || MAKERS.parquet;
  const map = make();
  const m = new THREE.MeshStandardMaterial({ map, roughness: key === 'marble' ? 0.25 : 0.7 });
  cache.set(key, m);
  return m;
}

const colorCache = new Map();
export function paint(color, opts = {}) {
  const k = color + (opts.side || '') + (opts.roughness || '');
  if (!colorCache.has(k)) {
    colorCache.set(k, new THREE.MeshStandardMaterial({ color, roughness: opts.roughness ?? 0.9, side: opts.side ?? THREE.FrontSide }));
  }
  return colorCache.get(k);
}

export const glass = new THREE.MeshPhysicalMaterial({
  color: 0xbfe0f5, transparent: true, opacity: 0.28, roughness: 0.05, metalness: 0, side: THREE.DoubleSide,
});
export const frameMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 });
export const woodMat = new THREE.MeshStandardMaterial({ color: 0x9c7448, roughness: 0.6 });
