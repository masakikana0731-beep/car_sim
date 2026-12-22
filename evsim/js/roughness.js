// 路面の細かい凹凸（ISO 8608 の路面の等級、2026-12-10）
// 標高データ（約±15 m でならした起伏）より短い波長の凹凸を、ISO 8608 のパワースペクトル密度から作る。
//  Gd(n) = Gd(n0)·(n/n0)^-2、n0 = 0.1 cycle/m。等級の幾何平均 Gd(n0)：A 16、B 64、C 256、D 1024（×10⁻⁶ m³）
//  波長 0.33〜20 m（n = 0.05〜3 cycle/m）を、対数で等間隔の正弦波 160 本の和で作る（位相は固定の乱数＝毎回同じ路面）。
//  タイヤの接地面が短い凹凸をならす効果は、長さ 0.2 m の移動平均（sinc の倍率）で近似。
//  左右の輪の通り道：波長 5 m より長い分は左右共通、短い分は左右で別（ISO には左右の相関の決まりがないので簡略化、推定）
// 等級の割り当て（推定）：サーキット（岡山）は A よりなめらかとして Gd(n0) 4×10⁻⁶（A の下限側、数値の出典なし）、暗峠はアスファルト B・コンクリート C・石畳 D（路面の種類は OSM の surface）
export const ROUGH = { n0: .1, nLo: .05, nHi: 3, nW: 160, nCommon: .2, dx: .1, patch: .2 };
export const ROUGH_GD = { track: 4e-6, A: 16e-6, B: 64e-6, C: 256e-6, D: 1024e-6 };
export const SURF_CLASS = { asphalt: 'B', concrete: 'C', cobblestone: 'D' };

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// 長さ len [m] の道の、左右の凹凸（等級 A を基準、m）。closed＝周回コース（始まりと終わりがつながるよう、周期を道の長さに合わせる）
export function makeRough(len, seed = 1, closed = false) {
  const R = ROUGH, N = Math.ceil(len / R.dx) + 1, L = new Float32Array(N), Rt = new Float32Array(N), rnd = rng(seed);
  const lo = Math.log(R.nLo), hi = Math.log(R.nHi), dl = (hi - lo) / R.nW;
  for (let k = 0; k < R.nW; k++) {
    let n = Math.exp(lo + (k + .5) * dl); const dn = n * dl;
    if (closed) n = Math.max(1, Math.round(n * len)) / len;
    const q = Math.PI * n * R.patch, env = q > 1e-6 ? Math.abs(Math.sin(q) / q) : 1;   // タイヤの接地面（長さ約0.2 m）が短い凹凸をならす分
    const A = env * Math.sqrt(2 * ROUGH_GD.A * Math.pow(n / R.n0, -2) * dn), w = 2 * Math.PI * n, pL = 2 * Math.PI * rnd(), pR = n < R.nCommon ? pL : 2 * Math.PI * rnd();
    for (let i = 0; i < N; i++) { const x = i * R.dx; L[i] += A * Math.sin(w * x + pL); Rt[i] += A * Math.sin(w * x + pR); }
  }
  return { L, R: Rt, N, dx: R.dx, len, closed };
}
// 等級 cls の倍率（振幅。等級が1つ上がると Gd が4倍＝振幅2倍）
export const classGain = cls => Math.sqrt((ROUGH_GD[cls] ?? ROUGH_GD.A) / ROUGH_GD.A);
// s [m] の位置の凹凸（side 0 左・1 右）。線形補間
export function roughAt(rf, s, side) {
  const a = side ? rf.R : rf.L; let x = s / rf.dx;
  if (rf.closed) { const n = rf.N - 1; x = ((x % n) + n) % n; } else x = Math.min(Math.max(x, 0), rf.N - 1.001);
  const k = Math.floor(x), f = x - k; return a[k] * (1 - f) + a[Math.min(k + 1, rf.N - 1)] * f;
}
