/* The breakable city. Rules only at the top (no drawing), drawing hooks underneath.
   Same idea as the Unreal version: an untouched building is one cheap box. The first hard hit swaps it for 3.5 m chunks.
   Then two checks decide what happens, never a recorded fall:
     hold():   can each chunk still pass its weight to the ground?
     stress(): how hard is each chunk squeezed, given what is left and where the weight sits? */
(function () {
const T = window.THREE, { lin } = window.Models;
const C = 3.5, GW = 240, HALF = GW / 2, PITCH = 46, EDGE = 118, HN = 121, G = 9.8, HP = 100, SAFETY = 1.65;
const rnd = (a, b) => a + Math.random() * (b - a);

class City {
  constructor(scene, fx) {
    this.scene = scene; this.fx = fx; this.map = new Int16Array(GW * GW); this.H = new Float32Array(HN * HN); this.list = []; this.blocks = []; this.v = new T.Vector3(); this.q = new T.Quaternion(); this.m4 = new T.Matrix4(); this.one = new T.Vector3(C, C, C);
    this.mat = window.HQ ? window.UM.facade() : facade(); this.cube = new T.BoxGeometry(1, 1, 1); this.zero = new T.Matrix4().makeScale(0, 0, 0); this.heapMesh();
  }
  /* Parts bolted to a chunk ride with it when it falls and come loose when it breaks */
  bolt(b, i, it) { (b.items = b.items || {})[i] = (b.items[i] || []).concat(it); }
  unbolt(b, i, x, y, z, vx, vy, vz) { const l = b.items && b.items[i]; if (l) { b.items[i] = null; for (const it of l) this.fx.loose(it, x, y, z, vx, vy, vz); } }
  /* 25 blocks. seed keeps the town the same for the length of one round. */
  build() {
    for (const b of this.list) if (b.mesh) { this.scene.remove(b.mesh); b.mesh.geometry.dispose(); }
    if (this.shell) this.scene.remove(this.shell);
    this.map.fill(-1); this.H.fill(0); this.base = null; this.list = []; this.blocks = []; this.fallen = 0; this.parks = []; this.solidDirty = true; this.shadowDirty = true; this.heapDirty = true;
    const walls = ['#8c5a47', '#a3917a', '#7d8486', '#74493b', '#9a9288', '#66717a', '#b0a08a'];
    const put = (x, z, w, d, h) => { const n = w * d * h, b = { x, z, w, d, h, n, left: n, hp: null, id: this.list.length, col: lin(walls[Math.random() * walls.length | 0]), style: h > 7 ? 1 : Math.random() < .3 ? 1 : 0, seed: Math.random() * 90 | 0, top: new Int8Array(w * d).fill(h), awake: false, unstable: 0 }; this.list.push(b); for (let i = 0; i < w * C; i++) for (let k = 0; k < d * C; k++) this.map[(x + i + HALF) + GW * (z + k + HALF)] = b.id; };
    for (let i = 0; i < 5; i++) for (let k = 0; k < 5; k++) {
      const x = (i - 2) * PITCH - 14, z = (k - 2) * PITCH - 14, mid = 2.9 - Math.hypot(i - 2, k - 2), h = () => Math.max(3, Math.min(11, Math.round(3.4 + mid * 1.5 + rnd(-1.6, 3.2)))), r = Math.random();
      if (i === 2 && k === 2 || r < .07) { this.parks.push([x + 14, z + 14]); continue; }
      if (r < .3) { put(x, z, 4, 8, h()); put(x + 14, z, 4, 4, h()); put(x + 14, z + 14, 4, 4, h()); }
      else if (r < .5) { put(x, z, 8, 4, h()); put(x, z + 14, 4, 4, h()); put(x + 14, z + 14, 4, 4, h()); }
      else if (r < .64) { put(x, z, 4, 4, h()); put(x + 14, z, 4, 4, h()); put(x + 7, z + 14, 6, 4, h()); }
      else for (const a of [0, 14]) for (const c of [0, 14]) put(x + a, z + c, 4, 4, h());
    }
    /* Skyline outside the fence: scenery only */
    const sky = []; for (let i = 0; i < 64; i++) { const a = i / 64 * Math.PI * 2, r = rnd(158, 215), w = rnd(14, 30), h = rnd(20, 88); sky.push([Math.sin(a) * r, Math.cos(a) * r, w, rnd(14, 30), h]); }
    const n = this.list.length + sky.length, g = this.cube.clone(), at = attrs(g, n), M = new T.InstancedMesh(g, this.mat, n); this.shell = M; M.castShadow = M.receiveShadow = true; M.frustumCulled = false;
    this.list.forEach((b, i) => { const D = [b.w * C, b.h * C, b.d * C]; M.setMatrixAt(i, this.m4.compose(this.v.set(b.x + D[0] / 2, D[1] / 2, b.z + D[2] / 2), this.q.identity(), new T.Vector3(...D))); at(i, [0, D[1] / 2, 0], D, D, b); });
    sky.forEach(([x, z, w, d, h], k) => { const i = this.list.length + k, D = [w, h, d]; M.setMatrixAt(i, this.m4.compose(this.v.set(x, h / 2, z), this.q.identity(), new T.Vector3(...D))); at(i, [0, h / 2, 0], D, D, { col: lin(walls[k % 7]), style: k % 3 ? 1 : 0, seed: k }); });
    this.scene.add(M); this.floors = this.list.length;
  }
  /* Open country: hills in place of streets, and a few small buildings on flat pads */
  wild(L) {
    for (const b of this.list) if (b.mesh) { this.scene.remove(b.mesh); b.mesh.geometry.dispose(); } if (this.shell) this.scene.remove(this.shell);
    this.map.fill(-1); this.list = []; this.blocks = []; this.fallen = 0; this.parks = []; this.solidDirty = this.shadowDirty = true; this.heapDirty = false; this.hg.setDrawRange(0, 0);
    for (let k = 0; k < HN; k++) for (let i = 0; i < HN; i++) this.H[i + HN * k] = L.h(i * 2 - HALF, k * 2 - HALF); for (const [x, z, w, d] of L.huts) for (let k = 0; k < HN; k++) for (let i = 0; i < HN; i++) { const a = i * 2 - HALF, b = k * 2 - HALF, q = Math.hypot(Math.max(x - a, 0, a - x - w * C), Math.max(z - b, 0, b - z - d * C)); if (q < 9) this.H[i + HN * k] *= q < 3 ? 0 : (q - 3) / 6; } this.base = this.H.slice();
    const cols = [['#b59a78', '#a4604a', '#c2ad8c'], ['#6e4c31', '#5d402b', '#7a5636']][L.wood]; L.huts.forEach(([x, z, w, d, h, st], j) => { const n = w * d * h, b = { x, z, w, d, h, n, left: n, hp: null, id: j, col: lin(cols[j % 3]), style: st, seed: 7 + j * 11, top: new Int8Array(w * d).fill(h), awake: false, unstable: 0 }; this.list.push(b); for (let i = 0; i < Math.floor(w * C); i++) for (let k = 0; k < Math.floor(d * C); k++) this.map[(x + i + HALF) + GW * (z + k + HALF)] = j; });
    const n = Math.max(1, this.list.length), g = this.cube.clone(), at = attrs(g, n), M = new T.InstancedMesh(g, this.mat, n); this.shell = M; M.castShadow = M.receiveShadow = true; M.frustumCulled = false; if (!this.list.length) M.setMatrixAt(0, this.zero);
    this.list.forEach((b, i) => { const D = [b.w * C, b.h * C, b.d * C]; M.setMatrixAt(i, this.m4.compose(this.v.set(b.x + D[0] / 2, D[1] / 2, b.z + D[2] / 2), this.q.identity(), new T.Vector3(...D))); at(i, [0, D[1] / 2, 0], D, D, b); }); this.scene.add(M);
  }
  at(x, z) { const a = Math.floor(x) + HALF, b = Math.floor(z) + HALF; return a < 0 || b < 0 || a >= GW || b >= GW ? -1 : this.map[a + GW * b]; }
  solid(x, y, z) { const i = this.at(x, z); if (i < 0 || y < 0) return false; const b = this.list[i], cy = y / C | 0; if (cy >= b.h) return false; if (!b.awake) return true; return b.hp[((x - b.x) / C | 0) + b.w * (((z - b.z) / C | 0) + b.d * cy)] > 0; }
  /* Height you could stand on from above */
  topH(x, z) { const i = this.at(x, z), g = this.ground(x, z); if (i < 0) return g; const b = this.list[i]; return Math.max(g, b.top[((x - b.x) / C | 0) + b.w * ((z - b.z) / C | 0)] * C); }
  ground(x, z) { const a = (x + HALF) / 2, b = (z + HALF) / 2, i = Math.max(0, Math.min(HN - 2, a | 0)), k = Math.max(0, Math.min(HN - 2, b | 0)), u = Math.min(1, Math.max(0, a - i)), v = Math.min(1, Math.max(0, b - k)), H = this.H, o = i + HN * k; return (H[o] * (1 - u) + H[o + 1] * u) * (1 - v) + (H[o + HN] * (1 - u) + H[o + HN + 1] * u) * v; }
  ray(o, d, max) { const s = .4; for (let t = 0; t < max; t += s) { const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t; if (this.solid(x, y, z)) { let a = Math.max(0, t - s), b = t; for (let k = 0; k < 4; k++) { const m = (a + b) / 2; this.solid(o.x + d.x * m, o.y + d.y * m, o.z + d.z * m) ? b = m : a = m; } return { t: a, wall: true }; } if (y <= this.ground(x, z)) return { t, wall: false }; } return null; }

  wake(b) {
    b.awake = true; b.hp = new Float32Array(b.n).fill(HP); b.fall = new Uint8Array(b.n); b.base = []; const L = b.w * b.d; for (let y = 0; y < b.h; y++) b.base[y] = (b.h - y) * L / L;
    this.shell.setMatrixAt(b.id, this.zero); this.shell.instanceMatrix.needsUpdate = true;
    const g = this.cube.clone(), at = attrs(g, b.n), M = b.mesh = new T.InstancedMesh(g, this.mat, b.n), D = [b.w * C, b.h * C, b.d * C]; M.castShadow = M.receiveShadow = true; M.frustumCulled = false; this.q.identity();
    for (let i = 0; i < b.n; i++) { const p = this.pos(b, i); M.setMatrixAt(i, this.m4.compose(this.v.set(...p), this.q, this.one)); at(i, [p[0] - b.x - D[0] / 2, p[1], p[2] - b.z - D[2] / 2], [C, C, C], D, b); }
    this.scene.add(M); this.shadowDirty = true;
  }
  pos(b, i) { return [b.x + (i % b.w + .5) * C, ((i / (b.w * b.d) | 0) + .5) * C, b.z + (((i / b.w | 0) % b.d) + .5) * C]; }
  hide(b, i) { b.mesh.setMatrixAt(i, this.zero); b.mesh.instanceMatrix.needsUpdate = true; this.shadowDirty = true; }
  gone(b, i) { b.hp[i] = 0; b.left--; b.dirty = true; b.live = 6; const L = b.w * b.d, c = i % L; let y = b.h; while (y > 0 && !(b.hp[c + L * (y - 1)] > 0)) y--; b.top[c] = y; if (!b.down && b.left < b.n * .3) { b.down = true; this.fallen++; } if (y === 0) this.solidDirty = true; }
  crush(b, i, vx, vy, vz) { const p = this.pos(b, i); this.gone(b, i); this.hide(b, i); this.fx.debris(p[0], p[1], p[2], vx, vy, vz, b.col, 2); this.heap(p[0], p[2], .5); this.unbolt(b, i, p[0], p[1], p[2], vx, vy, vz); }

  blast(x, y, z, R, P) {
    if (P < 100) return; const seen = new Set();
    for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { for (const s of [.45, 1]) { const i = this.at(x + a * R * s, z + c * R * s); if (i >= 0) seen.add(i); } }
    for (const id of seen) {
      const b = this.list[id]; if (y - R > b.h * C) continue; let hits = null;
      const A = (v, n) => Math.max(0, Math.min(n - 1, v)), x0 = A(Math.floor((x - R - b.x) / C), b.w), x1 = A(Math.floor((x + R - b.x) / C), b.w), z0 = A(Math.floor((z - R - b.z) / C), b.d), z1 = A(Math.floor((z + R - b.z) / C), b.d), y0 = A(Math.floor((y - R) / C), b.h), y1 = A(Math.floor((y + R) / C), b.h);
      for (let k = y0; k <= y1; k++) for (let c = z0; c <= z1; c++) for (let a = x0; a <= x1; a++) { const dx = b.x + (a + .5) * C - x, dy = (k + .5) * C - y, dz = b.z + (c + .5) * C - z, q = Math.hypot(dx, dy, dz); if (q < R) (hits = hits || []).push([a + b.w * (c + b.d * k), P * (1 - (q / R) ** 2), dx, dy, dz, q]); }
      if (!hits) continue; if (!b.awake) this.wake(b);
      for (const [i, dm, dx, dy, dz, q] of hits) if (b.hp[i] > 0) { b.hp[i] -= dm; b.live = 6; b.dirty = true; if (b.hp[i] <= 0) { b.hp[i] = 1; const k = 7 / (q + 1); this.crush(b, i, -dx * k * .6, Math.abs(dy) * k + 3, -dz * k * .6); } }
    }
    for (const B of this.blocks) for (const e of B.cells) if (!e.dead && Math.hypot(e.wx - x, e.wy - y, e.wz - z) < R * .7) this.shed(B, e, 4);
  }
  /* 1. Follow weight from the ground up. Sideways steps are limited, so floors can only hang so far out. */
  hold(b) {
    const { w, d, h, n, hp } = b, L = w * d, reach = new Uint8Array(n).fill(9); let cur = []; for (let i = 0; i < L; i++) if (hp[i] > 0) { reach[i] = 0; cur.push(i); }
    for (let r = 0; r <= 2; r++) { const nx = []; for (let k = 0; k < cur.length; k++) { const i = cur[k]; if (reach[i] !== r) continue; const x = i % w, z = (i / w | 0) % d, y = i / L | 0, go = (j, c) => { if (hp[j] > 0 && r + c <= 2 && reach[j] > r + c) { reach[j] = r + c; (c ? nx : cur).push(j); } }; if (y < h - 1) go(i + L, 0); if (y) go(i - L, 1); if (x) go(i - 1, 1); if (x < w - 1) go(i + 1, 1); if (z) go(i - w, 1); if (z < d - 1) go(i + w, 1); } cur = nx; }
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) if (hp[s] > 0 && reach[s] === 9 && !seen[s]) {
      const q = [s]; seen[s] = 1; for (let k = 0; k < q.length; k++) { const i = q[k], x = i % w, z = (i / w | 0) % d, y = i / L | 0, go = j => { if (hp[j] > 0 && reach[j] === 9 && !seen[j]) { seen[j] = 1; q.push(j); } }; if (y < h - 1) go(i + L); if (y) go(i - L); if (x) go(i - 1); if (x < w - 1) go(i + 1); if (z) go(i - w); if (z < d - 1) go(i + w); }
      if (q.length < 5) { for (const i of q) this.crush(b, i, 0, 0, 0); continue; }
      const c = [0, 0, 0], P = q.map(i => { const p = this.pos(b, i); c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; return p; }); for (let k = 0; k < 3; k++) c[k] /= q.length;
      const B = { b, p: new T.Vector3(...c), q: new T.Quaternion(), v: new T.Vector3(), w: new T.Vector3(), age: 0, rest: 0, n: q.length, size: 0, cells: q.map((i, k) => { const o = new T.Vector3(P[k][0] - c[0], P[k][1] - c[1], P[k][2] - c[2]); return { i, o, wx: P[k][0], wy: P[k][1], wz: P[k][2] }; }) };
      for (const e of B.cells) B.size = Math.max(B.size, e.o.length()); const e = b.lean || [0, 0], k = .1; B.w.set(e[1] * k, 0, -e[0] * k).clampLength(0, .3);
      for (const i of q) this.gone(b, i); this.blocks.push(B); this.fx.groan(c[0], c[1], c[2], q.length);
    }
  }
  /* 2. Each storey is a cut: the weight above, spread over what is left. Off-centre weight squeezes the near side, which tips the building toward the damage. */
  stress(b, dt) {
    const { w, d, h, hp } = b, L = w * d; let W = 0, Wx = 0, Wz = 0; b.unstable = 0;
    for (let y = h - 1; y >= 0; y--) {
      const o = y * L; let A = 0, X = 0, Z = 0; for (let i = 0; i < L; i++) if (hp[o + i] > 0) { const a = .3 + .7 * hp[o + i] / HP; A += a; X += a * (i % w); Z += a * (i / w | 0); }
      if (A && W) {
        X /= A; Z /= A; let Ix = A, Iz = A; for (let i = 0; i < L; i++) if (hp[o + i] > 0) { const a = .3 + .7 * hp[o + i] / HP, x = i % w - X, z = (i / w | 0) - Z; Ix += a * x * x; Iz += a * z * z; }
        const ex = Wx / W - X, ez = Wz / W - Z, allow = SAFETY * Math.max((h - 1 - y), .3 * h);
        for (let i = 0; i < L; i++) if (hp[o + i] > 0) { const s = W * (1 / A + ex * (i % w - X) / Ix + ez * ((i / w | 0) - Z) / Iz) / allow; if (s > 1) { b.unstable = Math.max(b.unstable, s); b.lean = [ex, ez]; hp[o + i] -= Math.min(260, 45 + (s - 1) * 160) * dt; b.live = 6; if (Math.random() < .12) { const p = this.pos(b, o + i); this.fx.dust(p[0], p[1], p[2], 2.2, 1.2); } if (hp[o + i] <= 0) { hp[o + i] = 1; this.crush(b, o + i, 0, 0, 0); } } }
      }
      for (let i = 0; i < L; i++) if (hp[o + i] > 0) { W++; Wx += i % w; Wz += i / w | 0; }
    }
  }
  shed(B, e, sp) { e.dead = true; B.n--; this.hide(B.b, e.i); this.unbolt(B.b, e.i, e.wx, e.wy, e.wz, B.v.x * .4, 2, B.v.z * .4); this.fx.debris(e.wx, Math.max(.4, e.wy), e.wz, B.v.x * .3, sp * .25, B.v.z * .3, B.b.col, B.cells.length > 60 ? 1 : 2); this.heap(e.wx, e.wz, .5); this.fx.crushed(e.wx, e.wy, e.wz, sp); }
  move(B, dt) {
    B.age += dt; B.v.y -= G * dt; B.p.addScaledVector(B.v, dt); const wl = B.w.length(); if (wl > 1e-4) { this.q.setFromAxisAngle(this.v.copy(B.w).multiplyScalar(1 / wl), wl * dt); B.q.premultiply(this.q).normalize(); }
    const hit = []; let cx = 0, cz = 0; const sp = B.v.length(), M = B.b.mesh;
    for (const e of B.cells) { if (e.dead) continue; this.v.copy(e.o).applyQuaternion(B.q).add(B.p); e.wx = this.v.x; e.wy = this.v.y; e.wz = this.v.z; M.setMatrixAt(e.i, this.m4.compose(this.v, B.q, this.one)); const its = B.b.items && B.b.items[e.i]; if (its) { this.m5 = this.m5 || new T.Matrix4(); this.u1 = this.u1 || new T.Vector3(1, 1, 1); this.m4.compose(this.v, B.q, this.u1); for (const it of its) { it.m.setMatrixAt(it.i, this.m5.multiplyMatrices(this.m4, it.rel)); it.m.instanceMatrix.needsUpdate = true; } }
      const low = e.wy - 1.5; if (low < this.ground(e.wx, e.wz)) { hit.push(e); cx += e.wx; cz += e.wz; } else if (this.solid(e.wx, low, e.wz)) { e.on = true; hit.push(e); cx += e.wx; cz += e.wz; } }
    M.instanceMatrix.needsUpdate = true; this.shadowDirty = true;
    if (hit.length) {
      cx = cx / hit.length - B.p.x; cz = cz / hit.length - B.p.z; const f = Math.min(1, hit.length / Math.max(3, B.n * .22)), I = B.size * B.size * .5 + 6;
      let k = 0; for (const e of hit) { if (e.on) { e.on = false; const j = this.at(e.wx, e.wz); if (j >= 0) { const o = this.list[j]; if (!o.awake) this.wake(o); const y = (e.wy - 1.5) / C | 0, i = ((e.wx - o.x) / C | 0) + o.w * (((e.wz - o.z) / C | 0) + o.d * y); if (o.hp[i] > 0) { o.live = 6; o.dirty = true; o.hp[i] -= 14 + sp * 11; if (o.hp[i] <= 0) { o.hp[i] = 1; this.crush(o, i, 0, 0, 0); } } } } if (k < 9 && (sp > 2.2 || B.age > 5) && Math.random() < .75) { this.shed(B, e, sp); k++; } }
      const j = Math.max(0, -B.v.y) * (.25 + .75 * f) * .62; B.v.y += j; B.v.x *= .97; B.v.z *= .97; B.w.x += -cz * j / I; B.w.z += cx * j / I; B.w.multiplyScalar(.99); if (B.w.length() > 1.3) B.w.setLength(1.3); if (sp > 3) this.fx.thud(B.p.x, B.p.z, sp, B.n);
    }
    if (B.v.length() < 1.6 && hit.length) B.rest += dt; if (B.n < 5 || B.rest > .5 || B.age > 9) { let k = 0; for (const e of B.cells) if (!e.dead && k++ < 6) this.shed(B, e, 2); }
    return B.n > 0;
  }
  heap(x, z, v) { for (let k = 0; k < 3; k++) { const a = Math.round((x + rnd(-3.6, 3.6) + HALF) / 2), b = Math.round((z + rnd(-3.6, 3.6) + HALF) / 2); if (a < 1 || b < 1 || a > HN - 2 || b > HN - 2) continue; let o = a + HN * b, lo = o; for (const q of [o - 1, o + 1, o - HN, o + HN]) if (this.H[q] < this.H[lo] - .5) lo = q; this.H[lo] = Math.min(3.2 + (this.base ? this.base[lo] : 0), this.H[lo] + v * .52); } this.heapDirty = true; }
  step(dt) {
    this.tick = (this.tick || 0) + dt; const go = this.tick >= .1; if (go) this.tick -= .1;
    if (go) for (const b of this.list) if (b.awake && b.left > 0 && b.live > 0) { b.live -= .1; this.stress(b, .1); if (b.dirty) { b.dirty = false; this.hold(b); } }
    if (this.blocks.length) this.blocks = this.blocks.filter(B => this.move(B, dt));
  }
  /* Rubble you can walk over: one shared surface, only drawn where there is a heap */
  heapMesh() {
    const n = HN * HN, p = new Float32Array(n * 3), g = this.hg = new T.BufferGeometry(), N = new Float32Array(n * 3); for (let k = 0; k < HN; k++) for (let i = 0; i < HN; i++) { p[(i + HN * k) * 3] = i * 2 - HALF; p[(i + HN * k) * 3 + 2] = k * 2 - HALF; }
    g.setAttribute('position', new T.BufferAttribute(p, 3)); g.setAttribute('normal', new T.BufferAttribute(N, 3)); g.setIndex(new T.BufferAttribute(new Uint16Array((HN - 1) * (HN - 1) * 6), 1)); g.setDrawRange(0, 0);
    const m = window.HQ ? window.UM.heap() : new T.MeshLambertMaterial({ color: lin('#8d857a') }); if (!window.HQ) m.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP=position;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;float hs(vec2 p){return fract(sin(dot(p,vec2(12.9,78.2)))*43758.5);}').replace('#include <color_fragment>', 'float a_=hs(floor(vP.xz*1.7+vP.y)),b_=hs(floor(vP.zx*4.3+3.));diffuseColor.rgb*=.5+.45*a_+.3*b_;if(a_>.86)diffuseColor.rgb*=vec3(1.05,.68,.55);'); };
    const M = new T.Mesh(g, m); M.frustumCulled = false; M.receiveShadow = true; this.scene.add(M);
  }
  heapDraw() {
    if (this.base) { this.fx.ground(); return; }
    const H = this.H, g = this.hg, p = g.attributes.position.array, N = g.attributes.normal.array, I = g.index.array; let c = 0;
    for (let k = 0; k < HN - 1; k++) for (let i = 0; i < HN - 1; i++) { const o = i + HN * k; if (H[o] + H[o + 1] + H[o + HN] + H[o + HN + 1] > .02) { I[c++] = o; I[c++] = o + HN; I[c++] = o + 1; I[c++] = o + 1; I[c++] = o + HN; I[c++] = o + HN + 1; for (const q of [o, o + 1, o + HN, o + HN + 1]) { p[q * 3 + 1] = H[q] - .03; const a = (H[q - 1] || 0) - (H[q + 1] || 0), b = (H[q - HN] || 0) - (H[q + HN] || 0), l = Math.hypot(a, 4, b); N[q * 3] = a / l; N[q * 3 + 1] = 4 / l; N[q * 3 + 2] = b / l; } } }
    g.setDrawRange(0, c); g.attributes.position.needsUpdate = g.attributes.normal.needsUpdate = g.index.needsUpdate = true;
  }
}
function attrs(g, n) {
  const A = ['aC', 'aS', 'aD', 'aK'].map((k, i) => { const s = i === 3 ? 4 : 3, a = new T.InstancedBufferAttribute(new Float32Array(n * s), s); g.setAttribute(k, a); return a; });
  return (i, c, s, d, b) => { A[0].setXYZ(i, ...c); A[1].setXYZ(i, ...s); A[2].setXYZ(i, ...d); A[3].setXYZW(i, b.col.r, b.col.g, b.col.b, b.style * 100 + b.seed); };
}
/* Walls are painted by the graphics chip from each point's place in its building, so a box, its chunks and the falling pieces all match without any image files. */
function facade() {
  const m = new T.MeshLambertMaterial({ color: '#ffffff' });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aC,aS,aD;attribute vec4 aK;varying vec3 vP,vO,vD,vW;varying vec4 vK;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP=position*aS+aC;vO=normal;vD=aD;vK=aK;vW=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vP,vO,vD,vW;varying vec4 vK;vec3 glow_=vec3(0.);
      float h1(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
      float h2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
      float bar(float x,float a,float b,float w){return smoothstep(a-w,a+w,x)-smoothstep(b-w,b+w,x);}
      vec3 paint(){
        vec3 n=abs(vO);float hut=step(199.5,vK.w),style=step(99.5,vK.w),seed=floor(mod(vK.w+.25,100.));
        if(n.y>.5){float g=h1(floor(vP.xz*2.));if(vP.y>vD.y-.05&&vO.y>0.){float e=min(vD.x*.5-abs(vP.x),vD.z*.5-abs(vP.z));vec3 r=mix(vec3(.17,.165,.16),vec3(.23,.22,.21),g*.4);return e<.45?vK.rgb*.8:r;}return vec3(.3,.285,.26)*(.75+.3*g);}
        bool xf=n.x>.5;float u=xf?vP.z:vP.x,edge=xf?vD.x*.5-abs(vP.x):vD.z*.5-abs(vP.z),v=vP.y;float fv=fract(v/3.5),fl=floor(v/3.5);
        float w=fwidth(v)/3.5+fwidth(u)/3.5;
        if(edge>.06){float slab=1.-bar(fv,.09,.93,.02);float g=h1(floor(vec2(u,v)*1.6));vec3 room=mix(vec3(.10,.09,.08),vec3(.2,.18,.15),g*.5)*(.6+.8*fv);float pil=1.-bar(fract((u+vD.x)/3.5),.08,.92,.02);return mix(room,vec3(.38,.36,.33)*(.8+.3*g),max(slab,pil*.7));}
        float half_=xf?vD.z*.5:vD.x*.5;float U=u+half_;vec3 wall=vK.rgb*(.92+.12*h1(floor(vec2(u*1.2,v*2.5))+seed));
        float bay=style>.5?1.1666:1.75,fu=fract(U/bay),cu=floor(U/bay);
        float win=style>.5?bar(fu,.07,.93,w)*bar(fv,.2,.94,w):bar(fu,.24,.76,w)*bar(fv,.28,.8,w);
        if(style<.5){float br=smoothstep(.12,.0,w)*.1;wall*=1.-br*step(.86,fract(v*3.6));wall=mix(wall,vec3(.42,.39,.35),bar(fv,.225,.28,w)*bar(fu,.18,.82,w)+(1.-bar(fv,.03,1.1,w))*.5);}else wall=mix(wall,vec3(.30,.31,.32),.55);
        if(fl<.5){float fs=fract(U/3.5);win=bar(fs,.06,.94,w)*bar(v/3.5,.1,.72,w);wall=mix(vec3(.12,.12,.12),wall,step(.8,v/3.5));float aw=bar(v/3.5,.74,.84,w);float id=floor(U/7.+seed);wall=mix(wall,mix(vec3(.24,.06,.05),vec3(.05,.13,.16),h1(vec2(id,seed))),aw);}
        float fr_=0.;if(fl>.5&&style<.5)fr_=max(1.-bar(fu,.275,.725,w)*bar(fv,.315,.765,w),max(bar(fv,.53,.56,w),bar(fu,.488,.512,w)));else if(fl>.5)fr_=1.-bar(fu,.1,.9,w)*bar(fv,.235,.91,w);fr_*=1.-smoothstep(.08,.3,w);
        float dirt=h2(vec2(u*1.9,v*.22)+seed)*.6+h2(vec2(u*.35,v*.3)+seed*2.)*.4;wall*=.80+.34*dirt;if(v>vD.y-.7){win=0.;wall*=1.12-.45*bar(v,vD.y-.66,vD.y-.52,w*3.5);}
        float r=h1(vec2(cu,fl)+seed);vec3 V=normalize(vW-cameraPosition);float up=clamp(.35-V.y*.9,0.,1.);
        vec3 gl=mix(vec3(.035,.05,.06),vec3(.34,.40,.44),up*(.35+.35*r));vec3 rf=reflect(V,vO);gl+=vec3(.20,.22,.23)*smoothstep(.45,.75,h2(rf.xz/(abs(rf.y)+.25)*1.6))*(.25+.75*(1.-abs(dot(V,vO))));gl=mix(gl,style>.5?vec3(.10,.105,.11):vec3(.40,.38,.34),fr_);if(r>.8)gl=mix(gl,vec3(.42,.38,.3),.45);if(r>.965){glow_=vec3(.5,.34,.14)*win;}
        if(hut>.5){float pl=v*3.3;wall=vK.rgb*(.65+.5*h1(vec2(floor(pl),seed+floor(U/3.1))))*(1.-.5*smoothstep(.86,.97,fract(pl)));win=bar(fract(U/3.5),.33,.67,w)*bar(fv,.38,.72,w);}wall*=mix(.72,1.,smoothstep(0.,5.,v));
        return mix(wall,gl,win);}`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb=paint();').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance+=glow_;');
  };
  return m;
}
Object.assign(City, { C, PITCH, EDGE, HALF });
window.City = City;
})();
