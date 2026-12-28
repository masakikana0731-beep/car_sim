// コース周りの景色（2026-12-22）。路面の位置・道幅・高低は track.js の値のまま。
// 縁石の場所・ガードレール・木・地面の起伏は見た目のための推定で、実際の景色とは違う。走りの計算には使わない。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
const smo = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
import { treeDepth, leafEdge, grassMat, grassGeo, roadFx } from './shade.js';
import { treeTex, treeMat, treeGeo, nearTree, nearMat, field } from './nature.js';
const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const canvas = (w, h, f, srgb = 1) => { const c = document.createElement('canvas'); c.width = w; c.height = h; f(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
let TX = null;
function textures() {
  if (TX) return TX; const R = rng(7);
  const speck = (x, w, h, n, f, s = 2) => { for (let i = 0; i < n; i++) { x.fillStyle = f(); const a = R() * w, b = R() * h, q = .6 + R() * s; x.fillRect(a, b, q, q); } };
  const patch = (x, w, h, n, f, r) => { for (let i = 0; i < n; i++) { const a = R() * w, b = R() * h, q = r * (.4 + R()), c = f(); for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) { if (a + dx + q < 0 || a + dx - q > w || b + dy + q < 0 || b + dy - q > h) continue; const g = x.createRadialGradient(a + dx, b + dy, 0, a + dx, b + dy, q); g.addColorStop(0, c); g.addColorStop(1, c.replace(/[\d.]+\)$/, '0)')); x.fillStyle = g; x.fillRect(a + dx - q, b + dy - q, q * 2, q * 2); } } };
  return TX = {
    road: canvas(512, 512, (x, w, h) => { x.fillStyle = '#a9aaab'; x.fillRect(0, 0, w, h); patch(x, w, h, 26, () => R() < .5 ? 'rgba(70,72,75,.16)' : 'rgba(225,225,222,.14)', 110); speck(x, w, h, 30000, () => { const g = 105 + R() * 120 | 0; return `rgb(${g},${g},${g})`; }, 1.6); }),
    bump: canvas(512, 512, (x, w, h) => { x.fillStyle = '#777'; x.fillRect(0, 0, w, h); speck(x, w, h, 34000, () => { const g = 60 + R() * 170 | 0; return `rgb(${g},${g},${g})`; }, 2); }, 0),
    grass: canvas(512, 512, (x, w, h) => { x.fillStyle = '#6e8145'; x.fillRect(0, 0, w, h); patch(x, w, h, 40, () => R() < .5 ? 'rgba(60,82,34,.35)' : 'rgba(150,146,84,.28)', 90); for (let i = 0; i < 26000; i++) { x.fillStyle = `hsl(${68 + R() * 30} ${26 + R() * 18}% ${24 + R() * 24}%)`; x.fillRect(R() * w, R() * h, 1.2, 2 + R() * 4); } }),
    kerb: canvas(8, 128, (x) => { for (let i = 0; i < 2; i++) { x.fillStyle = i ? '#dcdcd6' : '#a52420'; x.fillRect(0, i * 64, 8, 64); } }),
    soft: canvas(64, 4, (x, w) => { const g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(.3, 'rgba(255,255,255,1)'); g.addColorStop(.7, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, w, 4); }),
    tuft: canvas(64, 64, (x) => { for (let i = 0; i < 26; i++) { const a = 8 + R() * 48; x.strokeStyle = `hsl(${70 + R() * 25} 36% ${46 + R() * 20}%)`; x.lineWidth = 3.4; x.beginPath(); x.moveTo(a, 64); x.quadraticCurveTo(a, 36, a + (R() - .5) * 26, 6 + R() * 26); x.stroke(); } }),
    film: canvas(512, 512, (x, w, h) => { x.fillStyle = 'rgb(92,92,92)'; x.fillRect(0, 0, w, h); patch(x, w, h, 34, () => R() < .5 ? 'rgba(40,40,40,.45)' : 'rgba(150,150,150,.4)', 120); }, 0),   // 水の膜のむら（暗いほどつやが出る）
  };
}
/** 濡れた路面の見た目（2026-12-24）。暗くして、つやを出し、空を弱く映す。見た目だけで、μ は track.js・ext.js が別に決める。
 *  映るのは空だけ（車や木は映らない）。木の並ぶところまで空が映ると白くなりすぎるので、映り込みは弱めにしてある */
export function setWet(grp, wet) {
  const r = grp.userData.road; if (!r || r.wet === wet) return; r.wet = wet; const m = r.mat;
  m.color.set(wet ? 0x74777b : 0xffffff); m.roughness = wet ? 1 : r.dry.roughness; m.roughnessMap = wet ? textures().film : null;
  m.envMapIntensity = wet ? .5 : 1; m.bumpScale = wet ? r.dry.bumpScale * .25 : r.dry.bumpScale;
  // 太陽の照り返しは、逆光で路面一面が白くなるので弱める
  m.onBeforeCompile = wet ? sh => { r.fx?.(sh); sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular *= .3;'); } : r.fx || (() => { });
  m.customProgramCacheKey = () => (wet ? 'wetroad' : '') + (r.fx ? r.key : ''); m.needsUpdate = true;
}
/** 路面から景色まで。add(mesh) で親に足す。opt: 画質の段階 */
export function buildScenery(T, path, grp, opt) {
  const N = T.N, Zs = T.Zs, z0 = T.z0, n = T.open ? N : N + 1, id = i => ((i % N) + N) % N, W = i => T.HWa[i], X = textures(), R = rng(T.id.length * 97 + 5), city = !!T.open;
  const at = (i, o, dz) => [T.X[i] + T.NX[i] * o, Zs[i] - z0 + dz, -(T.Y[i] + T.NY[i] * o)];
  // 帯：f(i) → [[横位置, 高さ, u, 色?], ...]、use(i) が偽のところは切る
  const strip = (f, mat, { use = null, vk = 1 / 4, cols = false, shadow = true } = {}) => { const pos = [], uv = [], col = [], idx = []; let prev = -1; for (let k = 0; k < n; k++) { const i = id(k); if (use && !use(i)) { prev = -1; continue; } const row = f(i), b = pos.length / 3; for (const [o, dz, u, c] of row) { pos.push(...at(i, o, dz)); uv.push(u, k * T.ds * vk); if (cols) col.push(...c); } if (prev >= 0) for (let j = 0; j < row.length - 1; j++) { const a = prev + j, d = b + j; idx.push(a, d, a + 1, a + 1, d, d + 1); } prev = b; }
    if (!idx.length) { mat.dispose(); return null; } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); if (cols) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals(); const m = new THREE.Mesh(g, mat); m.receiveShadow = shadow; grp.add(m); return m; };
  const M = o => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 1, ...o }), dec = k => ({ polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k * 2 });
  // 草地：新しい景色では、軽い材質にして大きなむらを重ねる
  const GR = (map, color) => opt.nature ? field(M({ map, color: 0xa3b795 })) : M({ map, color });
  { const an = opt.nature ? (opt.body ? 8 : 3) : X.grass.userData.an ??= X.grass.anisotropy; X.grass.userData.an ??= X.grass.anisotropy; if (X.grass.anisotropy !== an) { X.grass.anisotropy = an; X.grass.needsUpdate = true; } }
  // 路面：舗装の種類（アスファルト・コンクリート・石畳）で色を変える
  const SC = { asphalt: [.225, .222, .218], concrete: [.5, .485, .455], cobblestone: [.36, .335, .3] }, sc = i => SC[T.SURF[i]] || SC.asphalt;
  const road = M({ map: X.road, bumpMap: X.bump, bumpScale: opt.body ? 1.2 : 0, vertexColors: true, roughness: .9 }); grp.userData.road = { mat: road, wet: false, dry: { bumpScale: road.bumpScale, roughness: .9 } };
  if (opt.fx) { const r = grp.userData.road; r.fx = roadFx(city ? .62 : .3); r.key = 'fx' + city; road.onBeforeCompile = r.fx; road.customProgramCacheKey = () => r.key; }
  strip(i => [-1, -.5, 0, .5, 1].map(k => [k * W(i), 0, (k + 1) * W(i) / 4, sc(i)]), road, { cols: true });
  // 走行ラインのタイヤ跡（サーキットだけ）
  const po = i => (path.X[i] - T.X[i]) * T.NX[i] + (path.Y[i] - T.Y[i]) * T.NY[i];
  if (!city) strip(i => { const o = Math.max(-W(i) + 1.7, Math.min(W(i) - 1.7, po(i))); return [[o - 1.7, .006, 0], [o + 1.7, .006, 1]]; }, M({ color: 0x08090a, alphaMap: null, map: X.soft, transparent: true, opacity: .42, depthWrite: false, roughness: .75, ...dec(1) }));
  // 白線・縁石
  const white = () => M({ color: 0xe9e9e4, roughness: .65, ...dec(2) }), lw = city ? .12 : .15, li = city ? .14 : .25;
  for (const s of [1, -1]) strip(i => s > 0 ? [[W(i) - li - lw, .01, 0], [W(i) - li, .01, 1]] : [[-W(i) + li, .01, 0], [-W(i) + li + lw, .01, 1]], white(), city ? { use: i => W(i) > 2.2 } : {});
  if (!city) { const cv = new Float32Array(N); for (let i = 0; i < N; i++) { let m = 0; for (let o = -9; o <= 9; o++) m = Math.max(m, Math.abs(T.K[id(i + o)])); cv[i] = m; }
    for (const s of [1, -1]) strip(i => { const a = [[W(i) - .02, .012, 0], [W(i) + .55, .045, .5], [W(i) + 1.05, .02, 1]].map(([o, z, u]) => [s * o, z, u]); return s > 0 ? a : a.reverse(); }, M({ map: X.kerb, roughness: .6 }), { use: i => cv[i] > 1 / 210, vk: 1 / 3 }); }
  // お手本ライン（黄色の細い線）
  { const p = []; for (let k = 0; k < n; k++) { const i = id(k); p.push(new THREE.Vector3(path.X[i], Zs[i] - z0 + .03, -path.Y[i])); } const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), new THREE.LineBasicMaterial({ color: 0xf3c012, transparent: true, opacity: .75 })); l.name = 'ideal'; grp.add(l); }
  // スタート・ゴール（市松）
  for (const i of city ? [T.startI, T.finishI] : [0]) { const w = W(i) * 2 - .5, t = canvas(128, 16, (x) => { for (let a = 0; a < 16; a++) for (let b = 0; b < 2; b++) { x.fillStyle = (a + b) % 2 ? '#111' : '#eee'; x.fillRect(a * 8, b * 8, 8, 8); } }); const b = new THREE.Mesh(new THREE.PlaneGeometry(w, 1).rotateX(-Math.PI / 2), M({ map: t, roughness: .7, ...dec(3) })); b.position.set(...at(i, 0, .014)); b.rotation.set(0, Math.atan2(T.TY[i], T.TX[i]) + Math.PI / 2, 0); b.receiveShadow = true; grp.add(b); }

  // 地面：コースの点からの距離で高さを決める格子。コースのそばでは必ず路面より低くする
  const st = Math.max(2, Math.round((city ? 8 : 10) / T.ds)), P = []; for (let i = 0; i < N; i += st) P.push([T.X[i], T.Y[i], Zs[i] - z0, W(i)]);
  const C = 40, H = new Map(), hk = (a, b) => a * 5000 + b; P.forEach((p, k) => { const q = hk(Math.floor(p[0] / C), Math.floor(p[1] / C)); (H.get(q) || H.set(q, []).get(q)).push(k); });
  const wide = city ? 2.5 : 16, wob = (x, y) => Math.sin(x * .021 + 1.3) * Math.cos(y * .017) + (opt.nature ? .5 * Math.sin(x * .049 + y * .013) * Math.cos(y * .043 - x * .011) : .5 * Math.sin(x * .053 + y * .041));
  // 近くの点：最短距離と、そのまわりの高さ
  const near = (x, y, r = 2) => { const a = Math.floor(x / C), b = Math.floor(y / C); let d = 1e9, h = 0, low = 1e9, sw = 0, sz = 0, e = 1e9; for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const k of H.get(hk(a + i, b + j)) || []) { const p = P[k], q = Math.hypot(p[0] - x, p[1] - y), g = q - p[3]; if (g < e) { e = g; d = q; h = p[2]; } if (g < wide + 12) low = Math.min(low, p[2]); const w = 1 / (q * q + 30); sw += w; sz += w * p[2]; } return { d, e, h, low, z: sw ? sz / sw : null }; };
  const far = (x, y) => { let sw = 0, sz = 0, d = 1e9; for (let k = 0; k < P.length; k += 4) { const p = P[k], q = (p[0] - x) ** 2 + (p[1] - y) ** 2, w = 1 / (q + 400) ** 1.5; sw += w; sz += w * p[2]; d = Math.min(d, q); } return [sz / sw, Math.sqrt(d)]; };
  const ground = (x, y) => { const q = near(x, y), [zf, df] = far(x, y); if (q.z === null) return zf - 2 + wob(x, y) * Math.min(9, df * .035) + (city ? 0 : smo(120, 420, df) * 26); const base = q.low < 1e8 ? q.low - .75 : q.z - .9, k = smo(wide + 2, 75, q.e); return base * (1 - k) + (zf - 2 + wob(x, y) * Math.min(9, df * .035)) * k; };
  { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); } const mg = 420; x0 -= mg; x1 += mg; y0 -= mg; y1 += mg; const c = opt.body ? 9 : 14, nx = Math.ceil((x1 - x0) / c), ny = Math.ceil((y1 - y0) / c), pos = [], uv = [], idx = []; for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const x = x0 + i * c, y = y0 + j * c; pos.push(x, ground(x, y), -y); uv.push(x / 9, y / 9); } for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); const m = new THREE.Mesh(g, GR(X.grass, 0xb9c4a0)); m.receiveShadow = true; m.name = 'terrain'; grp.add(m); g.computeBoundingBox(); const t = X.grass.clone(); t.repeat.set(700, 700); t.needsUpdate = true; const f = new THREE.Mesh(new THREE.CircleGeometry(4500, 40).rotateX(-Math.PI / 2), GR(t, 0xb9c4a0)); f.position.set((x0 + x1) / 2, g.boundingBox.min.y - 1.5, -(y0 + y1) / 2); grp.add(f); }
  // 路肩の草：外側は地面の下まで下ろして、すき間を見せない
  const clear = (i, o, r) => { const x = T.X[i] + T.NX[i] * o, y = T.Y[i] + T.NY[i] * o; return near(x, y, 1).e > r; }, sho = city ? 2.2 : 15;
  for (const s of [1, -1]) strip(i => { const w = W(i), a = [[w - .02, -.012, w / 5], [w + sho * .5, city ? -.12 : -.06, (w + sho * .5) / 5], [w + sho, city ? -.45 : -.25, (w + sho) / 5], [w + sho + (city ? 2.5 : 6), -4, (w + sho + 6) / 5]].map(([o, z, u]) => [s * o, z, u]); return s > 0 ? a : a.reverse(); }, GR(X.grass, 0xc3cdac), { vk: 1 / 5 });
  // ガードレール：サーキットは路肩の外、峠は曲がりの外側だけ
  const ro = city ? .75 : 11.5, rh = city ? .72 : .78, ok = [1, -1].map(s => { const a = new Uint8Array(N); for (let i = 0; i < N; i++) a[i] = city ? +(clear(i, s * (W(i) + ro), .35) && (T.K[i] * s < -.012 || T.K[id(i + 8)] * s < -.012 || T.K[id(i - 8)] * s < -.012)) : +clear(i, s * (W(i) + ro), ro - 1.2); return a; });
  [1, -1].forEach((s, q) => { strip(i => { const o = s * (W(i) + ro), a = [[o, rh - .34, 0], [o - s * .05, rh - .25, .3], [o, rh - .17, .5], [o - s * .05, rh - .09, .7], [o, rh, 1]]; return s > 0 ? a : a.reverse(); }, M({ color: 0xc9cdd0, metalness: .55, roughness: .42 }), { use: i => ok[q][i] })?.geometry && 0; });
  const D = new THREE.Object3D(), post = []; [1, -1].forEach((s, q) => { for (let i = 0; i < N; i += 2) if (ok[q][i]) post.push(at(i, s * (W(i) + ro + .07), 0)); });
  const inst = (g, mat, L, f, shadow = true) => { if (!L.length) { g.dispose(); mat.dispose(); return; } const m = new THREE.InstancedMesh(g, mat, L.length); L.forEach((p, k) => { D.rotation.set(0, 0, 0); D.scale.set(1, 1, 1); f(p, D, k, m); D.updateMatrix(); m.setMatrixAt(k, D.matrix); }); m.castShadow = shadow; m.receiveShadow = true; m.computeBoundingSphere(); grp.add(m); return m; };
  // 遠くを描かずに済むよう、区画ごとに分けて置く
  const tiles = (L, size, f) => { const B = new Map(); for (const p of L) { const k = Math.floor(p[0] / size) + ',' + Math.floor(p[2] / size); (B.get(k) || B.set(k, []).get(k)).push(p); } B.forEach(f); };
  inst(new THREE.BoxGeometry(.09, 1.3, .09).translate(0, .1, 0), M({ color: 0x8d9194, metalness: .4, roughness: .5 }), post, (p, d) => d.position.set(...p), opt.body);
  // 木：針葉樹と広葉樹。葉のかたまりは面を荒らした球・円錐
  const rough = (g, k) => { g = g.index ? g.toNonIndexed() : g; const p = g.attributes.position, h = (x, y, z) => { const v = Math.sin(x * 12.9 + y * 78.2 + z * 37.7) * 43758.5; return v - Math.floor(v); }; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), q = 1 + (h(+x.toFixed(3), +y.toFixed(3), +z.toFixed(3)) - .5) * k; p.setXYZ(i, x * q, y + (q - 1) * .6, z * q); } { const v = new THREE.Vector3(); g.computeBoundingBox(); const c = g.boundingBox.getCenter(new THREE.Vector3()), fl = (g.computeVertexNormals(), g.attributes.normal); for (let i = 0; i < p.count; i++) { v.set(p.getX(i) - c.x, (p.getY(i) - c.y) * .8 + .25, p.getZ(i) - c.z).normalize(); fl.setXYZ(i, v.x * .72 + fl.getX(i) * .28, v.y * .72 + fl.getY(i) * .28, v.z * .72 + fl.getZ(i) * .28); } } return g; };
  const paint = (g, c) => { const n = g.attributes.position.count, a = new Float32Array(n * 3), k = new THREE.Color(c), y = g.attributes.position; g.computeBoundingBox(); const b = g.boundingBox; for (let i = 0; i < n; i++) { const t = .62 + .5 * (y.getY(i) - b.min.y) / (b.max.y - b.min.y); a[i * 3] = k.r * t; a[i * 3 + 1] = k.g * t; a[i * 3 + 2] = k.b * t; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  const hiT = opt.body, trunk = (h, r) => paint(new THREE.CylinderGeometry(r * .6, r, h, 6).toNonIndexed().translate(0, h / 2, 0), 0x5b4a3a);
  const cedar = mergeGeometries([trunk(2.4, .2), ...(hiT ? [[2, 2.1, 3.4], [3.6, 1.75, 3.2], [5.1, 1.35, 2.9], [6.6, .9, 2.6]] : [[2, 2, 5], [4.6, 1.3, 4.6]]).map(([y, r, h]) => paint(rough(new THREE.ConeGeometry(r, h, hiT ? 11 : 7, hiT ? 3 : 1), .34).translate(0, y + h / 2, 0), 0x39582c))]);
  const broad = mergeGeometries([trunk(2.6, .19), ...(hiT ? [[0, 4.4, 0, 2], [1.2, 3.7, .5, 1.4], [-1.1, 3.8, -.6, 1.45], [.2, 3.6, -1.2, 1.3], [-.4, 5.5, .5, 1.35]] : [[0, 4.3, 0, 2.2], [.7, 5.2, .4, 1.4]]).map(([x, y, z, r]) => paint(rough(new THREE.IcosahedronGeometry(r, hiT && r > 1.9 ? 2 : 1), .3).translate(x, y, z), 0x5d7a35))]);
  const tr = [[], []], band = city ? 34 : 60; for (let q = 0, k = 0; q < opt.trees * 5 && k < opt.trees; q++) { const i = R() * N | 0, s = R() < .5 ? 1 : -1, o = s * (W(i) + (city ? 3.4 : 18) + R() ** 1.7 * band), x = T.X[i] + T.NX[i] * o, y = T.Y[i] + T.NY[i] * o, e = near(x, y, 1).e; if (e < (city ? 3.1 : 17)) continue; const c = R() < (city ? .72 : .45) ? 0 : 1; tr[c].push([x, ground(x, y) - .25, -y, .75 + R() * .75, R() * 6.3, R(), e]); k++; }
  if (opt.nature) {   // 描いた木（js/nature.js）：遠くは板1枚、道のすぐ脇（峠）は葉のかたまりを立体に並べる
    const cl = new THREE.Color(), hue = p => cl.setHSL(.17 + p[5] * .08, .12, .82 + (p[5] * 7 % 1) * .18), near = [[], []], far = []; tr.forEach((A, c) => A.forEach(p => { if (p[6] < 11) near[c].push(p); else { p[6] = c * 2 + (p[5] > .5 ? 1 : 0); far.push(p); } })); cedar.dispose(); broad.dispose();
    const mt = treeMat(opt.sunDir), mn = nearMat(opt.sunDir), dp = opt.fx ? treeDepth(treeTex(), opt.sunDir, 6) : null; if (opt.ao) { leafEdge(mt); leafEdge(mn); } const cull = m => { m.receiveShadow = false; m.name = 'trees'; return m; };
    tiles(far, 260, L => { const m = cull(inst(treeGeo(L), mt, L, (p, d, k, im) => { const h = p[6] < 2 ? 10.5 : 8; d.position.set(p[0], p[1], p[2]); d.scale.set(p[3] * h * .52, p[3] * h * (.85 + p[5] * .4), 1); im.setColorAt(k, hue(p)); }, !!dp)); m.boundingSphere.radius += 14; if (dp) m.customDepthMaterial = dp; });
    near.forEach((A, c) => { if (A.length) { const g = nearTree(c); tiles(A, 120, L => cull(inst(g, mn, L, (p, d, k, im) => { d.position.set(p[0], p[1], p[2]); d.rotation.y = p[4]; d.scale.set(p[3], p[3] * (.85 + p[5] * .4), p[3]); im.setColorAt(k, hue(p)); }, !!dp))); } });
  } else { const cl = new THREE.Color(); [cedar, broad].forEach((g, c) => { let used = 0; tiles(tr[c], 180, L => { const m = inst(used++ ? g : g, M({ vertexColors: true, side: THREE.FrontSide, roughness: .95 }), L, (p, d, k, im) => { d.position.set(p[0], p[1], p[2]); d.rotation.y = p[4]; d.scale.set(p[3], p[3] * (.85 + p[5] * .4), p[3]); im.setColorAt(k, cl.setHSL(.2 + p[5] * .09, .22, .62 + p[5] * .25)); }); m.name = 'trees'; }); }); }
  // 道ばたの草（js/shade.js）：路肩の面の上に置く。1区画 40 m、近くの区画だけ描く（cullNear）
  if (opt.grass) { const L = [], w0 = city ? .8 : .85, w1 = sho - (city ? .1 : 1), len = N * T.ds, n = Math.min(150000, len * 2 * (w1 - w0) * (city ? 3.4 : 1.7) * opt.grass) | 0, h = d => d < sho * .5 ? -.012 + (city ? -.108 : -.048) * d / (sho * .5) : (city ? -.12 - .33 * (d / sho * 2 - 1) : -.06 - .19 * (d / sho * 2 - 1));
    for (let k = 0; k < n; k++) { const i = R() * N | 0, s = R() < .5 ? 1 : -1, d = w0 + R() ** 1.35 * (w1 - w0), o = s * (W(i) + d); if (!city && d < 1.9) { let c = 0; for (let j = -9; j <= 9; j += 3) c = Math.max(c, Math.abs(T.K[id(i + j)])); if (c > 1 / 230) continue; } if (!clear(i, o, city ? .12 : .3)) continue; const t = T.ds * (R() - .5), p = at(i, o, h(d) - .01); p[0] += T.TX[i] * t; p[2] -= T.TY[i] * t; L.push([...p, .55 + R() * .75, R() * 6.3, R()]); }
    const g = grassGeo(), mt = grassMat(), cl = new THREE.Color(), nearT = grp.userData.near = []; tiles(L, 40, A => { const m = inst(g, mt, A, (p, d, k, im) => { d.position.set(p[0], p[1], p[2]); d.rotation.y = p[4]; d.scale.set(p[3] + .25, p[3], p[3] + .25); im.setColorAt(k, cl.setHSL(.19 + p[5] * .06, .2, .74 + p[5] * .26)); }, false); m.name = 'grass'; nearT.push(m); }); } else grp.userData.near = null;
  // 草の束（高画質だけ）
  if (opt.tufts) { const g0 = new THREE.PlaneGeometry(.5, .32).translate(0, .14, 0), g = mergeGeometries([g0, g0.clone().rotateY(1.05), g0.clone().rotateY(2.1)]); { const nn = g.attributes.normal; for (let i = 0; i < nn.count; i++) nn.setXYZ(i, 0, 1, 0); } const L = []; for (let k = 0; k < opt.tufts; k++) { const i = R() * N | 0, s = R() < .5 ? 1 : -1, d = R() ** 2 * (city ? 2 : 9), o = s * (W(i) + (city ? .25 : 1.35) + d); if (!city && !clear(i, o, 1.3)) continue; L.push([...at(i, o, -.03 - d * (city ? .08 : .008)), .6 + R() * .8, R() * 6]); } tiles(L, 120, a => inst(g, new THREE.MeshStandardMaterial({ map: X.tuft, alphaTest: .3, side: THREE.DoubleSide, roughness: 1, color: 0xd2dcb4 }), a, (p, d) => { d.position.set(p[0], p[1], p[2]); d.rotation.y = p[4]; d.scale.setScalar(p[3]); }, false).receiveShadow = false); }
}
/** 近くの草だけ描く。毎コマ、描く直前に呼ぶ */
export function cullNear(grp, cam) { for (const m of grp.userData.near || []) m.visible = m.boundingSphere.center.distanceTo(cam.position) < 75 + m.boundingSphere.radius; }
/** 平坦路の試験場：広い舗装と遠くの草地 */
export function buildPad() { const X = textures(), g = new THREE.Group(), t = X.grass.clone(); t.repeat.set(160, 160); t.needsUpdate = true; const f = new THREE.Mesh(new THREE.CircleGeometry(1500, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: t, color: 0xb9c4a0, roughness: 1 })); f.position.y = -.35; g.add(f); return g; }
