// 国土地理院のタイルを読む共通部品（2026-12-24）：標高（基盤地図情報 数値標高モデル）と道路中心線（ベクトルタイル提供実験）
//  標高：dem5a（航空レーザ 5m）→ dem5b → dem5c（写真測量 5m）→ dem（10m、地形図の等高線）の順に、ある所を使う。4点の間を距離で補間
//  道路：experimental_rdcl（z16、GeoJSON）。幅員区分 rnkWidth、橋・トンネル state、名前 name / comName が付いている
//  取ったタイルは courses/.cache/gsi/ に残す（やり直しで取り直さない）。要求は 1 本ずつ、間をあける
//  使う条件：標高（基盤地図情報）は出典の明示で利用可（国土地理院「地図の利用手続パンフレット」）。
//   道路中心線は国土地理院コンテンツ利用規約（公共データ利用規約 PDL1.0）で利用可（https://github.com/gsi-cyberjapan/experimental_rdcl）。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CACHE = path.join(HERE, '..', 'courses', '.cache', 'gsi');
const BASE = 'https://cyberjapandata.gsi.go.jp/xyz', WAIT = +(process.env.GSI_WAIT || 200);
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const stat = { req: 0, hit: 0 };
let last = 0;
async function get(layer, z, x, y, ext) {
  const f = path.join(CACHE, layer, `${z}_${x}_${y}.${ext}`);
  if (fs.existsSync(f)) { stat.hit++; const t = fs.readFileSync(f, 'utf8'); return t === '' ? null : t; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  for (let k = 0; k < 5; k++) {
    const w = last + WAIT - Date.now(); if (w > 0) await sleep(w); last = Date.now(); stat.req++;
    try {
      const r = await fetch(`${BASE}/${layer}/${z}/${x}/${y}.${ext}`, { headers: { 'User-Agent': 'evsim-course-fetch/1' }, signal: AbortSignal.timeout(30000) });
      if (r.status === 404) { fs.writeFileSync(f, ''); return null; }   // 無いタイルも覚えておく
      if (r.ok) { const t = await r.text(); fs.writeFileSync(f, t); return t; }
    } catch (e) { /* やり直し */ }
    await sleep(2000 * (k + 1));
  }
  throw new Error(`国土地理院のタイルが取れません：${layer}/${z}/${x}/${y}`);
}
const fx = (lon, z) => (lon + 180) / 360 * 2 ** z, fy = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
const mem = new Map();
async function demTile(layer, z, x, y) {
  const k = `${layer}/${x}/${y}`; if (mem.has(k)) return mem.get(k);
  const t = await get(layer, z, x, y, 'txt'); let a = null;
  if (t) { a = new Float32Array(65536).fill(NaN); t.trim().split('\n').forEach((l, r) => l.split(',').forEach((v, c) => { if (v !== 'e' && r < 256 && c < 256) a[r * 256 + c] = +v; })); }
  if (mem.size > 400) mem.delete(mem.keys().next().value); mem.set(k, a); return a;
}
const LAYERS = [['dem5a', 15, '5m（レーザ）'], ['dem5b', 15, '5m（写真測量）'], ['dem5c', 15, '5m（写真測量）'], ['dem', 14, '10m（等高線）']];
/** 1点の標高 {z, src}。無ければ {z:NaN, src:'-'} */
export async function elev(lat, lon) {
  for (const [layer, z, src] of LAYERS) {
    const px = fx(lon, z) * 256 - .5, py = fy(lat, z) * 256 - .5, x0 = Math.floor(px), y0 = Math.floor(py), u = px - x0, v = py - y0; let s = 0, w = 0;
    for (const [dx, dy, q] of [[0, 0, (1 - u) * (1 - v)], [1, 0, u * (1 - v)], [0, 1, (1 - u) * v], [1, 1, u * v]]) {
      const X = x0 + dx, Y = y0 + dy, T = await demTile(layer, z, X >> 8, Y >> 8), h = T ? T[(Y & 255) * 256 + (X & 255)] : NaN; if (Number.isFinite(h)) { s += h * q; w += q; }
    }
    if (w > .5) return { z: s / w, src };
  }
  return { z: NaN, src: '-' };
}
export const tileOf = (lat, lon, z = 16) => [Math.floor(fx(lon, z)), Math.floor(fy(lat, z))];
/** 道路中心線の 1 タイル（z16）の線の配列 [{c:[[lon,lat],...], p:属性}] */
export async function roads(x, y) {
  const t = await get('experimental_rdcl', 16, x, y, 'geojson'); if (!t) return [];
  return JSON.parse(t).features.filter(f => f.geometry?.type === 'LineString').map(f => ({ c: f.geometry.coordinates, p: f.properties }));
}
// ---- 標高の仕上げ
const R = 6378137, D = Math.PI / 180;
export const dist = (a, b) => Math.hypot((b[1] - a[1]) * D * R * Math.cos((a[0] + b[0]) / 2 * D), (b[0] - a[0]) * D * R);
/** 山道用：地図の線は実際の道から数 m ずれることがあり、レーザの標高では道の横の斜面を拾ってしまう。左右 ±15 m を 3 m おきに読み、
 *  「横断方向に平ら・前後の勾配が小さい・線から遠くない」道筋を動的計画法で選び、その高さを返す（重みは推定）。hole の点は NaN */
async function bench(pts, step, hole, src) {
  const n = pts.length, O = [-15, -12, -9, -6, -3, 0, 3, 6, 9, 12, 15], m = O.length, H = [], J = []; let C = null;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], kx = D * R * Math.cos(pts[i][0] * D), ky = D * R, tx = (b[1] - a[1]) * kx, ty = (b[0] - a[0]) * ky, l = Math.hypot(tx, ty) || 1, h = new Float64Array(m).fill(NaN);
    if (!hole[i]) for (let k = 0; k < m; k++) { const e = await elev(pts[i][0] + O[k] * tx / l / ky, pts[i][1] - O[k] * ty / l / kx); h[k] = e.z; if (k === 5) src[e.src] = (src[e.src] || 0) + 1; }
    const q = new Float64Array(m), from = new Int8Array(m), p = H.at(-1), dead = hole[i] || !h.every(Number.isFinite);
    for (let k = 0; k < m; k++) {
      const x = k ? k < m - 1 ? (h[k + 1] - h[k - 1]) / 6 : (h[k] - h[k - 1]) / 3 : (h[1] - h[0]) / 3; let best = 1e18, bi = k;
      if (!C) best = 0; else for (let j = 0; j < m; j++) { const g = p && !dead && Number.isFinite(p[j]) ? (h[k] - p[j]) / step : 0, c = C[j] + 10 * g * g + .08 * Math.abs(k - j); if (c < best) { best = c; bi = j; } }
      q[k] = best + (dead ? 0 : .5 * Math.abs(x)) + .004 * Math.abs(O[k]); from[k] = bi;
    }
    C = q; H.push(dead ? null : h); J.push(from);
  }
  const Z = new Array(n).fill(NaN); let k = C.indexOf(Math.min(...C)), off = 0; for (let i = n - 1; i >= 0; i--) { if (H[i]) { Z[i] = H[i][k]; off += Math.abs(O[k]); } k = J[i][k]; } return { Z, off: off / n };
}
/** 点列（[lat,lon]、ほぼ等間隔 step m）の標高。hole[i]＝true（橋・トンネル）の点は地面ではなく前後をまっすぐ結ぶ。中央値 ±1点→ガウス σ m でならす */
export async function profile(pts, { closed, step, hole = [], sigma = 15, side = false }) {
  const n = pts.length, src = {}, B = side ? await bench(pts, step, hole, src) : null, Z = B ? B.Z : new Array(n);
  if (!B) for (let i = 0; i < n; i++) { if (hole[i]) { Z[i] = NaN; continue; } const e = await elev(pts[i][0], pts[i][1]); Z[i] = e.z; src[e.src] = (src[e.src] || 0) + 1; }
  if (!Z.some(Number.isFinite)) return null;
  fill(Z, closed); return { Z: smooth(Z, closed, step, sigma), raw: Z, src, off: B?.off };
}
export function fill(Z, closed) {
  const n = Z.length, ok = Z.map((z, i) => [i, z]).filter(q => Number.isFinite(q[1])); if (ok.length === n) return Z;
  const E = closed ? [[ok.at(-1)[0] - n, ok.at(-1)[1]], ...ok, [ok[0][0] + n, ok[0][1]]] : ok; let j = 0;
  for (let i = 0; i < n; i++) if (!Number.isFinite(Z[i])) { while (j < E.length - 1 && E[j + 1][0] <= i) j++; const a = E[j][0] <= i ? E[j] : E[0], b = E[j][0] <= i ? E[Math.min(j + 1, E.length - 1)] : E[0]; Z[i] = b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (i - a[0]) / (b[0] - a[0]); }
  return Z;
}
export function smooth(Z, closed, step, sigma) {
  const n = Z.length, w = i => closed ? (i % n + n) % n : i < 0 ? 0 : i >= n ? n - 1 : i, M = Z.map((_, i) => [Z[w(i - 1)], Z[i], Z[w(i + 1)]].sort((a, b) => a - b)[1]);
  if (!(sigma > 0)) return M; const h = Math.ceil(3 * sigma / step), g = []; for (let o = -h; o <= h; o++) g.push(Math.exp(-.5 * (o * step / sigma) ** 2));
  // 両端のある道は、端の点を軸に折り返した値（2·端−内側）を使い、端の勾配が寝ないようにする
  const at = i => closed ? M[w(i)] : i < 0 ? 2 * M[0] - M[Math.min(n - 1, -i)] : i >= n ? 2 * M[n - 1] - M[Math.max(0, 2 * (n - 1) - i)] : M[i];
  return M.map((_, i) => { let s = 0, q = 0; for (let o = -h; o <= h; o++) { s += at(i + o) * g[o + h]; q += g[o + h]; } return s / q; });
}
// 勾配が lim を超える所と、その前後（勾配が back に戻るまで、片側 300 m まで）を、前後をまっすぐ結んだ値に替える。戻り値＝替えた長さ m
export function steep(Z, step, lim, closed, back = .08) {
  const n = Z.length, w = i => closed ? (i % n + n) % n : Math.min(n - 1, Math.max(0, i)), g = i => Math.abs(Z[w(i + 1)] - Z[w(i)]) / step, bad = new Array(n).fill(false); let c = 0;
  for (let i = 0; i < n; i++) if (g(i) > lim) { let a = i, b = i; while (g(a) > back && i - a < 30) a--; while (g(b) > back && b - i < 30) b++; for (let k = a + 1; k <= b; k++) bad[w(k)] = true; }
  // となり合う替えた所の間が 60 m より短ければ（山の頂上など）まとめて替える
  for (let i = 0; i < n; i++) if (bad[i] && !bad[w(i + 1)]) for (let k = 2; k <= 6; k++) if (bad[w(i + k)]) { for (let j = 1; j < k; j++) bad[w(i + j)] = true; break; }
  for (let i = 0; i < n; i++) if (bad[i]) { Z[i] = NaN; c += step; } if (c) { fill(Z, closed); const S = smooth(Z, closed, step, 20); for (let i = 0; i < n; i++) Z[i] = S[i]; } return c;
}
