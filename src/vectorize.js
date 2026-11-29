// Convierte la máscara de paredes (píxeles) en muros vectoriales: segmentos con grosor,
// conectados por vértices compartidos, rectos y alineados con los ejes cuando procede.

/** Distancia (en píxeles) de cada celda de pared al fondo más cercano (chamfer 3-4). */
function distInside(mask, w, h) {
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!d[i]) continue;
    let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + 1);
    if (y > 0) {
      v = Math.min(v, d[i - w] + 1);
      if (x > 0) v = Math.min(v, d[i - w - 1] + 1.4142);
      if (x < w - 1) v = Math.min(v, d[i - w + 1] + 1.4142);
    }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (!d[i]) continue;
    let v = d[i];
    if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
    if (y < h - 1) {
      v = Math.min(v, d[i + w] + 1);
      if (x < w - 1) v = Math.min(v, d[i + w + 1] + 1.4142);
      if (x > 0) v = Math.min(v, d[i + w - 1] + 1.4142);
    }
    d[i] = v;
  }
  return d;
}

/** Adelgazamiento de Zhang-Suen: deja un esqueleto de 1 px por el eje de cada pared. */
function thin(src, w, h) {
  const img = Uint8Array.from(src);
  for (let x = 0; x < w; x++) { img[x] = 0; img[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { img[y * w] = 0; img[y * w + w - 1] = 0; }
  const del = [];
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let i = 0; i < img.length; i++) {
    if (!img[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = Math.max(1, y0); y <= Math.min(h - 2, y1); y++) {
        for (let x = Math.max(1, x0); x <= Math.min(w - 2, x1); x++) {
          const i = y * w + x;
          if (!img[i]) continue;
          const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
          const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (A !== 1) continue;
          if (pass === 0) { if (p2 * p4 * p6 || p4 * p6 * p8) continue; }
          else if (p2 * p4 * p8 || p2 * p6 * p8) continue;
          del.push(i);
        }
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
  return img;
}

const N8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** Simplificación Ramer-Douglas-Peucker de una polilínea. */
function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

const median = arr => {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
};

/**
 * mask: 1 = pared. Devuelve { vertices:[{x,y}], walls:[{a,b,t}] } en píxeles.
 */
export function vectorize(mask, w, h) {
  const dt = distInside(mask, w, h);
  const sk = thin(mask, w, h);

  // --- nodos del esqueleto: extremos, uniones y puntos aislados
  const nodeId = new Int32Array(w * h).fill(-1);
  const isNode = new Uint8Array(w * h);
  const ring = i => {
    const x = i % w, y = (i / w) | 0;
    const v = N8.map(([dx, dy]) => {
      const nx = x + dx, ny = y + dy;
      return nx < 0 || ny < 0 || nx >= w || ny >= h ? 0 : sk[ny * w + nx];
    });
    let B = 0, A = 0;
    for (let k = 0; k < 8; k++) { B += v[k]; if (!v[k] && v[(k + 1) % 8]) A++; }
    return { B, A };
  };
  const skPix = [];
  for (let i = 0; i < sk.length; i++) {
    if (!sk[i]) continue;
    skPix.push(i);
    const { B, A } = ring(i);
    if (B <= 1 || A >= 3) isNode[i] = 1;
  }
  // agrupar píxeles de unión contiguos en un solo nodo
  const clusters = [];
  const clusterOf = (start) => {
    const id = clusters.length, stack = [start], members = [];
    nodeId[start] = id;
    while (stack.length) {
      const p = stack.pop();
      members.push(p);
      const x = p % w, y = (p / w) | 0;
      for (const [dx, dy] of N8) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (isNode[q] && nodeId[q] < 0) { nodeId[q] = id; stack.push(q); }
      }
    }
    let sx = 0, sy = 0;
    for (const p of members) { sx += p % w; sy += (p / w) | 0; }
    clusters.push({ x: sx / members.length + 0.5, y: sy / members.length + 0.5, members });
  };
  for (const i of skPix) if (isNode[i] && nodeId[i] < 0) clusterOf(i);

  const neigh = i => {
    const x = i % w, y = (i / w) | 0, out = [];
    for (const [dx, dy] of N8) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (sk[q]) out.push(q);
    }
    return out;
  };

  // --- recorrer las aristas del esqueleto
  const visited = new Uint8Array(w * h);
  const edges = [];
  const trace = startPix => {
    const startCluster = nodeId[startPix];
    for (const q0 of neigh(startPix)) {
      if (visited[q0]) continue;
      if (nodeId[q0] >= 0) {
        if (nodeId[q0] !== startCluster) edges.push({ a: startCluster, b: nodeId[q0], pts: [] });
        continue;
      }
      const path = [q0];
      visited[q0] = 1;
      let prev = startPix, cur = q0, end = -1;
      for (let guard = 0; guard < 200000; guard++) {
        const cand = neigh(cur).filter(q => q !== prev);
        let next = -1;
        const nodeCand = cand.find(q => nodeId[q] >= 0 && !(nodeId[q] === startCluster && path.length < 3));
        if (nodeCand !== undefined) { end = nodeId[nodeCand]; break; }
        for (const q of cand) if (!visited[q] && nodeId[q] < 0) { next = q; break; }
        if (next < 0) break;
        visited[next] = 1;
        path.push(next);
        prev = cur;
        cur = next;
      }
      if (end >= 0) edges.push({ a: startCluster, b: end, pts: path });
      else edges.push({ a: startCluster, b: -1, pts: path });
    }
  };
  for (const c of clusters.slice()) for (const p of c.members) trace(p);
  // lazos cerrados sin nodos
  for (const i of skPix) {
    if (visited[i] || nodeId[i] >= 0) continue;
    // ¿tiene vecinos sin visitar suficientes para ser un lazo?
    let size = 0;
    const st = [i], seen = new Set([i]);
    while (st.length && size < 40) {
      const p = st.pop(); size++;
      for (const q of neigh(p)) if (!visited[q] && nodeId[q] < 0 && !seen.has(q)) { seen.add(q); st.push(q); }
    }
    if (size < 12) { visited[i] = 1; continue; }
    clusters.push({ x: (i % w) + 0.5, y: ((i / w) | 0) + 0.5, members: [i] });
    nodeId[i] = clusters.length - 1;
    isNode[i] = 1;
    visited[i] = 1;
    trace(i);
  }

  // --- construir el grafo de muros
  const vertices = clusters.map(c => ({ x: c.x, y: c.y }));
  const walls = [];
  for (const e of edges) {
    const pa = vertices[e.a];
    const pb = e.b >= 0 ? vertices[e.b] : null;
    const pts = [[pa.x, pa.y]];
    for (const p of e.pts) pts.push([(p % w) + 0.5, ((p / w) | 0) + 0.5]);
    if (pb) pts.push([pb.x, pb.y]);
    if (pts.length < 2) continue;
    const ts = e.pts.map(p => 2 * dt[p] - 1);
    const tAll = Math.max(2, median(ts) || 2 * dt[clusters[e.a].members[0]] - 1);
    const simp = rdp(pts, Math.max(1.5, 0.3 * tAll));
    // aristas sin nodo final: crear un vértice libre al final
    let endIdx = e.b;
    if (endIdx < 0) {
      const last = simp[simp.length - 1];
      vertices.push({ x: last[0], y: last[1] });
      endIdx = vertices.length - 1;
    }
    let prevIdx = e.a;
    for (let k = 1; k < simp.length; k++) {
      const isLast = k === simp.length - 1;
      let idx;
      if (isLast) idx = endIdx;
      else { vertices.push({ x: simp[k][0], y: simp[k][1] }); idx = vertices.length - 1; }
      if (idx !== prevIdx) {
        // grosor de este tramo: mediana de los píxeles más cercanos
        const sa = simp[k - 1], sb = simp[k];
        const tt = [];
        for (const p of e.pts) {
          const px = (p % w) + 0.5, py = ((p / w) | 0) + 0.5;
          const dx = sb[0] - sa[0], dy = sb[1] - sa[1], L2 = dx * dx + dy * dy || 1;
          const u = ((px - sa[0]) * dx + (py - sa[1]) * dy) / L2;
          if (u < 0.15 || u > 0.85) continue;
          if (Math.abs((px - sa[0]) * dy - (py - sa[1]) * dx) / Math.sqrt(L2) > 2) continue;
          tt.push(2 * dt[p] - 1);
        }
        walls.push({ a: prevIdx, b: idx, t: Math.max(2, tt.length ? median(tt) : tAll) });
      }
      prevIdx = idx;
    }
  }
  return cleanGraph({ vertices, walls });
}

/* ---------------------------------------------------------------------------------------- */
/* Limpieza geométrica del grafo                                                            */
/* ---------------------------------------------------------------------------------------- */

const wallLen = (g, k) => {
  const A = g.vertices[g.walls[k].a], B = g.vertices[g.walls[k].b];
  return Math.hypot(B.x - A.x, B.y - A.y);
};

function degrees(g) {
  const deg = new Array(g.vertices.length).fill(0);
  for (const wl of g.walls) { deg[wl.a]++; deg[wl.b]++; }
  return deg;
}

/** Fusiona vértices muy cercanos y elimina muros degenerados. */
function mergeClose(g, dist) {
  const n = g.vertices.length, parent = Array.from({ length: n }, (_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = g.vertices[i], b = g.vertices[j];
    if (Math.abs(a.x - b.x) < dist && Math.abs(a.y - b.y) < dist && Math.hypot(a.x - b.x, a.y - b.y) < dist) {
      parent[find(j)] = find(i);
    }
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  }
  const map = new Array(n), verts = [];
  for (const mem of groups.values()) {
    let sx = 0, sy = 0;
    for (const i of mem) { sx += g.vertices[i].x; sy += g.vertices[i].y; }
    verts.push({ x: sx / mem.length, y: sy / mem.length });
    for (const i of mem) map[i] = verts.length - 1;
  }
  const seen = new Set(), walls = [];
  for (const wl of g.walls) {
    const a = map[wl.a], b = map[wl.b];
    if (a === b) continue;
    const key = a < b ? a + '_' + b : b + '_' + a;
    if (seen.has(key)) continue;
    seen.add(key);
    walls.push({ a, b, t: wl.t });
  }
  return { vertices: verts, walls };
}

/** Quita ramitas cortas del esqueleto (artefactos en esquinas y extremos). */
function pruneSpurs(g) {
  for (let round = 0; round < 4; round++) {
    const deg = degrees(g);
    let removed = false;
    g.walls = g.walls.filter((wl, k) => {
      const spur = (deg[wl.a] === 1 && deg[wl.b] >= 3) || (deg[wl.b] === 1 && deg[wl.a] >= 3);
      if (spur && wallLen(g, k) < Math.max(8, 1.6 * wl.t)) { removed = true; return false; }
      return true;
    });
    if (!removed) break;
  }
  return g;
}

/** Ajusta a 0º/90º lo casi recto y alinea muros paralelos próximos. */
function orthogonalize(g, tolDeg = 8) {
  const V = g.vertices, tol = Math.tan((tolDeg * Math.PI) / 180);
  const kind = g.walls.map(wl => {
    const dx = Math.abs(V[wl.b].x - V[wl.a].x), dy = Math.abs(V[wl.b].y - V[wl.a].y);
    if (dy <= dx * tol) return 'h';
    if (dx <= dy * tol) return 'v';
    return '';
  });
  for (let it = 0; it < 6; it++) {
    g.walls.forEach((wl, k) => {
      if (kind[k] === 'h') { const y = (V[wl.a].y + V[wl.b].y) / 2; V[wl.a].y = V[wl.b].y = y; }
      else if (kind[k] === 'v') { const x = (V[wl.a].x + V[wl.b].x) / 2; V[wl.a].x = V[wl.b].x = x; }
    });
  }
  // alinear: valores muy parecidos de y (muros horizontales) y de x (verticales) se unifican
  const align = (axis, ofKind) => {
    const verts = new Set();
    g.walls.forEach((wl, k) => { if (kind[k] === ofKind) { verts.add(wl.a); verts.add(wl.b); } });
    const arr = [...verts].sort((p, q) => V[p][axis] - V[q][axis]);
    let group = [];
    const flush = () => {
      if (group.length > 1) {
        const m = group.reduce((s, i) => s + V[i][axis], 0) / group.length;
        for (const i of group) V[i][axis] = m;
      }
      group = [];
    };
    for (const i of arr) {
      if (group.length && V[i][axis] - V[group[group.length - 1]][axis] > 3.5) flush();
      group.push(i);
    }
    flush();
  };
  align('y', 'h');
  align('x', 'v');
  return g;
}

/** Quita vértices intermedios colineales de grado 2 con el mismo grosor. */
function simplifyCollinear(g) {
  let changed = true;
  while (changed) {
    changed = false;
    const inc = g.vertices.map(() => []);
    g.walls.forEach((wl, k) => { inc[wl.a].push(k); inc[wl.b].push(k); });
    for (let v = 0; v < g.vertices.length && !changed; v++) {
      if (inc[v].length !== 2) continue;
      const [k1, k2] = inc[v];
      const w1 = g.walls[k1], w2 = g.walls[k2];
      const o1 = w1.a === v ? w1.b : w1.a, o2 = w2.a === v ? w2.b : w2.a;
      if (o1 === o2) continue;
      const P = g.vertices[v], A = g.vertices[o1], B = g.vertices[o2];
      const cr = Math.abs((A.x - P.x) * (B.y - P.y) - (A.y - P.y) * (B.x - P.x)) / (Math.hypot(B.x - A.x, B.y - A.y) || 1);
      if (cr < 1.2 && Math.abs(w1.t - w2.t) < 3) {
        g.walls[k1] = { a: o1, b: o2, t: (w1.t + w2.t) / 2 };
        g.walls.splice(k2, 1);
        changed = true;
      }
    }
  }
  return g;
}

/** Elimina vértices sin muros y reindexa. */
function compact(g) {
  const used = new Set();
  for (const wl of g.walls) { used.add(wl.a); used.add(wl.b); }
  const map = new Map(), vertices = [];
  g.vertices.forEach((v, i) => { if (used.has(i)) { map.set(i, vertices.length); vertices.push(v); } });
  return { vertices, walls: g.walls.map(wl => ({ a: map.get(wl.a), b: map.get(wl.b), t: wl.t })) };
}

/** Grosores parecidos se unifican (un plano real usa pocos grosores). */
function unifyThickness(g) {
  const ts = g.walls.map(w => w.t).sort((a, b) => a - b);
  const centers = [];
  for (const t of ts) {
    const c = centers.find(c => Math.abs(c.v - t) <= Math.max(1.5, 0.2 * c.v));
    if (c) { c.sum += t; c.n++; c.v = c.sum / c.n; } else centers.push({ v: t, sum: t, n: 1 });
  }
  for (const wl of g.walls) {
    const c = centers.reduce((b, c) => (Math.abs(c.v - wl.t) < Math.abs(b.v - wl.t) ? c : b));
    wl.t = Math.round(c.v * 10) / 10;
  }
  return g;
}

/** Prolonga los extremos libres lo que el adelgazamiento les quitó (media pared). */
function extendFreeEnds(g) {
  const deg = degrees(g);
  g.walls.forEach(wl => {
    for (const [end, other] of [[wl.a, wl.b], [wl.b, wl.a]]) {
      if (deg[end] !== 1) continue;
      const E = g.vertices[end], O = g.vertices[other];
      const L = Math.hypot(E.x - O.x, E.y - O.y) || 1;
      const ext = wl.t * 0.5;
      E.x += ((E.x - O.x) / L) * ext;
      E.y += ((E.y - O.y) / L) * ext;
    }
  });
  return g;
}

function cleanGraph(g0) {
  let g = pruneSpurs(g0);
  g = compact(g);
  g = mergeClose(g, 3.5);
  g = pruneSpurs(g);
  g = compact(g);
  g = simplifyCollinear(g);
  orthogonalize(g);
  g = mergeClose(g, 2.5);
  g = simplifyCollinear(g);
  g = compact(g);
  unifyThickness(g);
  extendFreeEnds(g);
  // quitar muros diminutos aislados (restos)
  const deg = degrees(g);
  g.walls = g.walls.filter((wl, k) => !(deg[wl.a] === 1 && deg[wl.b] === 1 && wallLen(g, k) < Math.max(10, 2.2 * wl.t)));
  return compact(g);
}
