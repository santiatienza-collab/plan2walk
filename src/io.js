import { wallGeom, detectRooms, FLOORS } from './model.js';
import { CATALOG } from './furniture.js';

export function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const safeName = s => (s || 'proyecto').trim().replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'proyecto';

/* ---------------- proyecto ---------------- */
export function serializeProject(store, withImage = true) {
  return JSON.stringify({ format: 'plan2walk', version: 1, state: store.state, image: withImage ? store.imageURL || null : null });
}

export function parseProject(text) {
  const o = JSON.parse(text);
  if (o.format !== 'plan2walk' || !o.state) throw new Error('El archivo no es un proyecto de Plan2Walk');
  return o;
}

/* ---------------- enlace de cliente ---------------- */
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function pipe(bytes, stream) {
  const w = stream.writable.getWriter();
  w.write(bytes);
  w.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export async function encodeShare(state) {
  const json = JSON.stringify(state, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
  const out = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'));
  return b64url(out);
}

export async function decodeShare(code) {
  const out = await pipe(unb64url(code), new DecompressionStream('deflate-raw'));
  return JSON.parse(new TextDecoder().decode(out));
}

/* ---------------- SVG ---------------- */
export function toSVG(st) {
  const k = st.scale * 100; // 1 m = 100 unidades
  const vs = Object.values(st.vertices);
  const pad = 60;
  const x0 = Math.min(...vs.map(v => v.x)) * k - pad, y0 = Math.min(...vs.map(v => v.y)) * k - pad;
  const x1 = Math.max(...vs.map(v => v.x)) * k + pad, y1 = Math.max(...vs.map(v => v.y)) * k + pad;
  const f = n => (n * k).toFixed(1);
  const esc = s => String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const det = detectRooms(st);
  let body = '';
  for (const wl of st.walls) {
    const g = wallGeom(st, wl), h = wl.t / 2;
    const pts = [[g.ax + g.nx * h, g.ay + g.ny * h], [g.bx + g.nx * h, g.by + g.ny * h], [g.bx - g.nx * h, g.by - g.ny * h], [g.ax - g.nx * h, g.ay - g.ny * h]];
    body += `<polygon points="${pts.map(p => f(p[0]) + ',' + f(p[1])).join(' ')}" fill="#2f353d"/>\n`;
  }
  for (const o of st.openings) {
    const wl = st.walls.find(w => w.id === o.wall);
    if (!wl) continue;
    const g = wallGeom(st, wl), half = o.width / st.scale / 2, cx = g.ax + g.ux * g.len * o.pos, cy = g.ay + g.uy * g.len * o.pos;
    const ang = (Math.atan2(g.uy, g.ux) * 180) / Math.PI;
    body += `<g transform="translate(${f(cx)} ${f(cy)}) rotate(${ang.toFixed(2)})"><rect x="${f(-half)}" y="${f(-wl.t / 2 - 0.3)}" width="${f(half * 2)}" height="${f(wl.t + 0.6)}" fill="#fff" stroke="#2f353d" stroke-width="1.5"/>`;
    if (o.type === 'window' || o.type === 'glass') body += `<line x1="${f(-half)}" y1="0" x2="${f(half)}" y2="0" stroke="#2f353d" stroke-width="1.5"/>`;
    if (o.type === 'door') body += `<path d="M ${f(-half)} 0 L ${f(-half)} ${f(half * 2)} A ${f(half * 2)} ${f(half * 2)} 0 0 0 ${f(half)} 0" fill="none" stroke="#2f353d" stroke-width="1"/>`;
    body += '</g>\n';
  }
  for (const it of st.furniture) {
    body += `<g transform="translate(${f(it.x)} ${f(it.y)}) rotate(${it.rot})"><rect x="${(-it.w * 50).toFixed(1)}" y="${(-it.d * 50).toFixed(1)}" width="${(it.w * 100).toFixed(1)}" height="${(it.d * 100).toFixed(1)}" fill="#fff" fill-opacity=".8" stroke="#5f6b78" stroke-width="1"/></g>\n`;
  }
  for (const r of det.rooms) {
    if (!r.valid) continue;
    body += `<text x="${f(r.x)}" y="${f(r.y)}" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="600" fill="#1c2733">${esc(r.name)}</text>`;
    body += `<text x="${f(r.x)}" y="${(r.y * k + 18).toFixed(1)}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#4a5663">${r.area.toFixed(1)} m²</text>\n`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0.toFixed(1)} ${y0.toFixed(1)} ${(x1 - x0).toFixed(1)} ${(y1 - y0).toFixed(1)}" width="${((x1 - x0) / 100).toFixed(2)}m" height="${((y1 - y0) / 100).toFixed(2)}m">\n<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${(x1 - x0).toFixed(1)}" height="${(y1 - y0).toFixed(1)}" fill="#fff"/>\n<title>${esc(st.name)}</title>\n${body}</svg>`;
}

/* ---------------- DXF (R12, unidades: metros) ---------------- */
export function toDXF(st) {
  const layers = { MUROS: 7, PUERTAS: 3, VENTANAS: 5, MOBILIARIO: 8, ESTANCIAS: 2 };
  const m = n => (n * st.scale).toFixed(4);
  const out = [];
  const push = (...a) => out.push(...a.map(String));
  const line = (layer, x1, y1, x2, y2) => push(0, 'LINE', 8, layer, 10, m(x1), 20, m(-y1), 30, 0, 11, m(x2), 21, m(-y2), 31, 0);
  const text = (layer, x, y, h, s) => push(0, 'TEXT', 8, layer, 10, m(x), 20, m(-y), 30, 0, 40, h, 1, s);
  for (const wl of st.walls) {
    const g = wallGeom(st, wl), h = wl.t / 2;
    const P = [[g.ax + g.nx * h, g.ay + g.ny * h], [g.bx + g.nx * h, g.by + g.ny * h], [g.bx - g.nx * h, g.by - g.ny * h], [g.ax - g.nx * h, g.ay - g.ny * h]];
    for (let i = 0; i < 4; i++) line('MUROS', P[i][0], P[i][1], P[(i + 1) % 4][0], P[(i + 1) % 4][1]);
  }
  for (const o of st.openings) {
    const wl = st.walls.find(w => w.id === o.wall);
    if (!wl) continue;
    const g = wallGeom(st, wl), half = o.width / st.scale / 2, cx = g.ax + g.ux * g.len * o.pos, cy = g.ay + g.uy * g.len * o.pos, h = wl.t / 2;
    const layer = o.type === 'window' || o.type === 'glass' ? 'VENTANAS' : 'PUERTAS';
    for (const s of [-1, 1]) line(layer, cx + g.ux * half * s + g.nx * h, cy + g.uy * half * s + g.ny * h, cx + g.ux * half * s - g.nx * h, cy + g.uy * half * s - g.ny * h);
    if (o.type === 'window' || o.type === 'glass') line(layer, cx - g.ux * half, cy - g.uy * half, cx + g.ux * half, cy + g.uy * half);
  }
  for (const it of st.furniture) {
    const a = (it.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), w = it.w / st.scale / 2, d = it.d / st.scale / 2;
    const P = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, y]) => [it.x + x * c - y * s, it.y + x * s + y * c]);
    for (let i = 0; i < 4; i++) line('MOBILIARIO', P[i][0], P[i][1], P[(i + 1) % 4][0], P[(i + 1) % 4][1]);
  }
  for (const r of detectRooms(st).rooms) {
    if (r.valid) text('ESTANCIAS', r.x, r.y, 0.18, `${r.name} ${r.area.toFixed(1)} m2`);
  }
  const header = ['0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', Object.keys(layers).length];
  for (const [n, c] of Object.entries(layers)) header.push('0', 'LAYER', '2', n, '70', 0, '62', c, '6', 'CONTINUOUS');
  header.push('0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
  return header.join('\n') + '\n' + out.join('\n') + '\n0\nENDSEC\n0\nEOF\n';
}

export { FLOORS, CATALOG };
