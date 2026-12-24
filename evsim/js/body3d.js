// Blender で作った車体（2026-12-24）。描画だけで、CdA などの計算には関わらない。作り方は tools/blender/README.md。
// 形のデータは js/body3d/*.js（絵は使わず、陰りを頂点の色に焼いてある）。選んだ車の分だけ読み込む。
import * as THREE from 'three';

// 作ったときの寸法[mm]。車両設定で寸法を変えたときは、ここからの差だけ伸縮する
const D = (f, fo, OL, Wd, Ht, L, tr, gc) => ({ f, fo, OL, Wd, Ht, L, tr, gc });
const CAR = {
  kei: D('kei', 560, 3395, 1475, 1780, 2520, 279, 150), std: D('std', 880, 4450, 1800, 1550, 2700, 330, 160), pre: D('pre', 900, 4980, 1900, 1460, 3000, 345, 140),
  gr86: D('gr86', 845, 4265, 1775, 1310, 2575, 315, 130), m3: D('m3', 850, 4720, 1850, 1441, 2875, 334, 140), m3awd: D('m3', 850, 4720, 1850, 1441, 2875, 334, 138),
  sakura: D('sakura', 500, 3395, 1475, 1655, 2495, 279, 145), atto3: D('atto3', 900, 4455, 1875, 1615, 2720, 346, 175), i5n: D('i5n', 830, 4715, 1940, 1585, 3000, 363, 142),
  gt3: D('gt3', 980, 4650, 2040, 1200, 2650, 355, 75), vitz: D('vitz', 760, 3660, 1660, 1485, 2370, 292, 120), nvan: D('nvan', 560, 3395, 1475, 1945, 2520, 268, 155), nvane: D('nvane', 560, 3395, 1475, 1950, 2520, 281, 165),
  fe3: D('fe3', 1100, 5016, 1700, 1023, 2970, 340, 55), f2004: D('f2004', 1000, 4545, 1796, 959, 3050, 330, 45),
};
const src = new Map(), wait = new Map(), cache = new Map();

/** 形のデータを読み込む（同じ車は1回だけ）。読めなければ false。呼ぶ側は従来の車体（carbody.js）を使う */
export function loadBody(cls) {
  const c = CAR[cls]; if (!c) return Promise.resolve(false); if (src.has(c.f)) return Promise.resolve(true);
  if (!wait.has(c.f)) wait.set(c.f, import(`./body3d/${c.f}.js`).then(m => { src.set(c.f, decode(m.default)); return true; }).catch(e => { console.warn('車体の形を読み込めませんでした', e); wait.delete(c.f); return false; }));
  return wait.get(c.f);
}
export const hasBody = cls => !!CAR[cls] && src.has(CAR[cls].f);

function decode(J) {
  const s = atob(J.d), b = new Uint8Array(s.length); for (let i = 0; i < b.length; i++) b[i] = s.charCodeAt(i);
  let o = 0; const take = (T, n) => { const a = new T(b.buffer, o, n); o += Math.ceil(a.byteLength / 4) * 4; return a; };
  return J.parts.map(p => {
    const q = take(Uint16Array, p.v * 3), pos = new Float32Array(p.v * 3), nor = take(Int8Array, p.v * 3), ao = take(Uint8Array, p.v), col = new Uint8Array(p.v * 3), idx = take(Uint16Array, p.i);
    for (let i = 0; i < q.length; i++) { pos[i] = J.lo[i % 3] + q[i] / 65535 * (J.hi[i % 3] - J.lo[i % 3]); col[i] = ao[i / 3 | 0]; }
    return { ...p, pos, nor, col, idx };
  });
}
// 折れ線の対応表 A→B。端より外は、端の傾きのまま伸ばす
const pw = (x, A, B) => { let i = 0; while (i < A.length - 2 && x > A[i + 1]) i++; return B[i] + (x - A[i]) * (B[i + 1] - B[i]) / (A[i + 1] - A[i]); };
/** 寸法に合わせて伸縮する。前端・前輪まわり・車輪の間・後輪まわり・後端に分け、車輪まわりの形は保つ。高さはタイヤ外径の変化も見込む */
function warp(pos, r, v, open) {
  const a = r.tr + 85, b = open ? a : v.tr + 85, xa = [-r.fo, -a, a, r.L - a, r.L + a, r.OL - r.fo], xb = [-v.fo, -b, b, v.L - b, v.L + b, v.OL - v.fo];
  const h = open ? r.Ht * .5 : r.tr * 2 + 40, dz = v.gc - r.gc, za = [r.gc, h, r.Ht], zb = [v.gc, h + dz + (open ? 0 : 2 * (v.tr - r.tr)), v.Ht], ky = v.Wd / r.Wd, o = new Float32Array(pos.length);
  // 極端な寸法で前後が逆転しないよう、最低限の間を空ける
  for (const B of [xb, zb]) for (let i = 1; i < B.length; i++) B[i] = Math.max(B[i], B[i - 1] + 20);
  for (let i = 0; i < o.length; i += 3) { o[i] = pw(pos[i] * 1000, xa, xb) / 1000; o[i + 1] = pw(pos[i + 1] * 1000, za, zb) / 1000; o[i + 2] = pos[i + 2] * ky; }
  return o;
}
/** carbody.js の buildBody と同じ形で返す。loadBody が済んだ車だけ呼ぶ。hi＝塗装とガラスに透明な層のつやを足す */
export function meshBody(cls, v, paint, hi = true) {
  const r = CAR[cls], key = [r.f, r.gc, v.fo, v.OL, v.Wd, v.Ht, v.L, v.tr, v.gc].join(); let G = cache.get(key);
  if (!G) {
    G = src.get(r.f).map(p => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(warp(p.pos, r, v, cls === 'fe3' || cls === 'f2004'), 3)); g.setAttribute('normal', new THREE.BufferAttribute(p.nor, 3, true)); g.setAttribute('color', new THREE.BufferAttribute(p.col, 3, true)); g.setIndex(new THREE.BufferAttribute(p.idx, 1)); return { p, g }; });
    cache.set(key, G); if (cache.size > 4) { const k = cache.keys().next().value; for (const x of cache.get(k)) x.g.dispose(); cache.delete(k); }
  }
  const group = new THREE.Group(), mats = [];
  for (const { p, g } of G) {
    const coat = hi && /^(paint2?|glass)$/.test(p.n), main = p.n === 'paint', m = { vertexColors: true, side: THREE.DoubleSide, transparent: true, roughness: main ? (hi ? .42 : .28) : p.r, metalness: main ? .3 : p.m };
    const mat = coat ? new THREE.MeshPhysicalMaterial({ ...m, clearcoat: 1, clearcoatRoughness: .04 }) : new THREE.MeshStandardMaterial(m);
    if (main) mat.color.set(paint); else mat.color.setRGB(...p.c); mat.emissive.setRGB(...p.e);
    const q = new THREE.Mesh(g, mat); q.userData.keep = true; q.castShadow = q.receiveShadow = true; mats.push(mat); group.add(q);
  }
  return { group, mats, solidOnly: [] };
}
