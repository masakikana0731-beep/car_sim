// 実コース：中心線・標高・勾配・お手本ライン・速度計画（cars/index.html の buildTrack / buildRacingLine / speedProfile を関数化）
// ワールド座標は x 東・y 北（m）。元データは y が南向きなので、読み込み時に y を反転する。
import { CTRL, START_PT, CORNER_NAMES, OKZ, KURA, KURA_Z5, OKZ8, KURA_RDCL, KURA_SURF, OKA_GSIW } from './trackdata.js';
import { G, roadLoad } from './mass.js';
import { driveForceMax, driveMassEq, dcMax } from './physics.js';
import { driveAxles } from './spec.js';
import { buildGGV } from './ggv.js';
import { brakeOnRough, lockCurve, lockSpeed } from './roughcal.js';
import { SURF_CLASS } from './roughness.js';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const flip = p => [p[0], -p[1]];

function centripetal(p0, p1, p2, p3, t) {
  const tj = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), 0.5) || 1e-4;
  const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3), u = t1 + (t2 - t1) * t;
  const L = (a, b, ta, tb) => [(tb - u) / (tb - ta) * a[0] + (u - ta) / (tb - ta) * b[0], (tb - u) / (tb - ta) * a[1] + (u - ta) / (tb - ta) * b[1]];
  const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3), B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}
// 中心線を約2mおきに取り直す（閉じたコース、または open=true で両端のある道）
function buildCenter(ctrl, startPt, open, sig) {
  const n = ctrl.length, dense = [], C = i => open ? ctrl[clamp(i, 0, n - 1)] : ctrl[(i + n) % n];
  for (let i = 0; i < (open ? n - 1 : n); i++) { const p0 = C(i - 1), p1 = C(i), p2 = C(i + 1), p3 = C(i + 2); for (let k = 0; k < 60; k++) dense.push(centripetal(p0, p1, p2, p3, k / 60)); }
  dense.push(open ? ctrl[n - 1] : dense[0]);
  const cum = [0]; for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = cum[cum.length - 1], N = Math.round(total / 2), ds = total / N;
  const px = new Float64Array(N), py = new Float64Array(N); let j = 0;
  for (let i = 0; i < N; i++) { const s = i * ds; while (cum[j + 1] < s) j++; const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1); px[i] = dense[j][0] + (dense[j + 1][0] - dense[j][0]) * f; py[i] = dense[j][1] + (dense[j + 1][1] - dense[j][1]) * f; }
  let s0 = 0, bd = 1e18; const w = i => open ? clamp(i, 0, N - 1) : (i + N) % N;
  if (!open && startPt) for (let i = 0; i < N; i++) { const d = (px[i] - startPt[0]) ** 2 + (py[i] - startPt[1]) ** 2; if (d < bd) { bd = d; s0 = i; } }
  const X = new Float64Array(N), Y = new Float64Array(N), gw = []; for (let o = -sig; o <= sig; o++) gw.push(Math.exp(-o * o / (2 * sig * sig / 9)));
  const gs = gw.reduce((a, b) => a + b, 0);
  for (let i = 0; i < N; i++) { let sx = 0, sy = 0; for (let o = -sig; o <= sig; o++) { const jj = open ? clamp(i + o, 0, N - 1) : (i + s0 + o + 2 * N) % N; sx += px[jj] * gw[o + sig]; sy += py[jj] * gw[o + sig]; } X[i] = sx / gs; Y[i] = sy / gs; }
  const TX = new Float64Array(N), TY = new Float64Array(N), NX = new Float64Array(N), NY = new Float64Array(N), K = new Float64Array(N);
  for (let i = 0; i < N; i++) { const a = w(i - 1), b = w(i + 1); let tx = X[b] - X[a], ty = Y[b] - Y[a]; const l = Math.hypot(tx, ty) || 1; TX[i] = tx / l; TY[i] = ty / l; NX[i] = -TY[i]; NY[i] = TX[i]; }
  const raw = new Float64Array(N); for (let i = 0; i < N; i++) { const a = w(i - 2), b = w(i + 2); raw[i] = (TX[a] * TY[b] - TY[a] * TX[b]) / (4 * ds); }
  for (let i = 0; i < N; i++) { let s = 0; for (let o = -4; o <= 4; o++) s += raw[w(i + o)]; K[i] = s / 9; }
  return { N, ds, length: total, X, Y, TX, TY, NX, NY, K, open };
}
function gradeFromZ(T, z) {
  const N = T.N, w = i => T.open ? clamp(i, 0, N - 1) : (i + N) % N;
  for (let pass = 0; pass < 3; pass++) { const z2 = Float64Array.from(z); for (let i = 0; i < N; i++) z[i] = (z2[w(i - 1)] + 2 * z2[i] + z2[w(i + 1)]) / 4; }
  const g = new Float64Array(N), h = 5;
  for (let i = 0; i < N; i++) { const a = w(i - h), b = w(i + h), run = T.open ? (b - a) * T.ds : 2 * h * T.ds; g[i] = run > 0 ? (z[b] - z[a]) / run : 0; }
  return g;
}
export function nearest(T, x, y, hint = -1, win = 40) {
  const N = T.N; let best = -1, bd = 1e18;
  const scan = i => { const dx = x - T.X[i], dy = y - T.Y[i], d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } };
  if (hint >= 0) for (let o = -win; o <= win; o++) { const i = T.open ? hint + o : (hint + o + N) % N; if (i >= 0 && i < N) scan(i); }
  if (hint < 0 || bd > 60 * 60) { bd = 1e18; for (let i = 0; i < N; i++) scan(i); }
  return best;
}
// 最小曲率のライン（中心線から ±lim の中）
// lim, lim2：中心線からの横ずれの上限 [m]。数値か、点ごとの配列
// 2026-12-12：lim＝外側（コーナーの外）の上限、lim2＝内側（コーナーの内＝曲がる中心の側）の上限。以前は lim2 を使っておらず、内側も外側の上限で切っていた。
//  内か外かは中心線の曲がり（±30 m でならす）の向きで決める（曲率半径 1500 m より真っすぐなところは両側とも外側の上限）。TRACKDATA.line＝'old' で従来
function racingLine(T, lim, lim2) {
  const N = T.N, e = new Float64Array(N), open = T.open, L0 = typeof lim === 'number' ? () => lim : i => lim[i], LI = typeof lim2 === 'number' ? () => lim2 : i => lim2[i];
  let LP = L0, LN = L0;
  if (TRACKDATA.line !== 'old' && T.K) {
    const w = i => open ? clamp(i, 0, N - 1) : (i + N) % N, h = Math.max(1, Math.round(30 / T.ds)), Kc = new Float64Array(N), KTH = 1 / 1500;
    for (let i = 0; i < N; i++) { let a = 0; for (let o = -h; o <= h; o++) a += T.K[w(i + o)]; Kc[i] = a / (2 * h + 1); }
    LP = i => Kc[i] > KTH ? LI(i) : L0(i); LN = i => Kc[i] < -KTH ? LI(i) : L0(i);   // 法線の＋側＝進行方向の左。左に曲がる（K＞0）ときは左が内側
  }
  for (const k of [32, 16, 8, 4, 2, 1]) for (let it = 0; it < 160; it++) for (let i = 0; i < N; i++) {
    if (open && (i - 2 * k < 0 || i + 2 * k >= N)) continue;
    const a = (i - 2 * k + 2 * N) % N, b = (i - k + N) % N, c = (i + k) % N, d = (i + 2 * k) % N;
    const px = j => T.X[j] + T.NX[j] * e[j], py = j => T.Y[j] + T.NY[j] * e[j];
    const tx = (4 * (px(b) + px(c)) - (px(a) + px(d))) / 6, ty = (4 * (py(b) + py(c)) - (py(a) + py(d))) / 6;
    const want = (tx - T.X[i]) * T.NX[i] + (ty - T.Y[i]) * T.NY[i]; e[i] = clamp(e[i] + (want - e[i]) * 0.7, -LN(i), LP(i));
  }
  const X = new Float64Array(N), Y = new Float64Array(N);
  for (let i = 0; i < N; i++) { X[i] = T.X[i] + T.NX[i] * e[i]; Y[i] = T.Y[i] + T.NY[i] * e[i]; }
  // 2026-12-09：以前はここでxy をガウスでならしてから道幅で切り詰めていたが、切り詰めた所で曲率が折れて
  // ラインがガタガタになっていた。いまは上の「曲がりの2乗和を最小にする」反復（道幅の中に収める）を細かい刻みで追加で回すだけにする
  for (const k of [2, 1]) for (let it = 0; it < 600; it++) for (let i = 0; i < N; i++) {
    if (open && (i - 2 * k < 0 || i + 2 * k >= N)) continue;
    const a = (i - 2 * k + 2 * N) % N, b = (i - k + N) % N, c = (i + k) % N, d = (i + 2 * k) % N;
    const px = j => T.X[j] + T.NX[j] * e[j], py = j => T.Y[j] + T.NY[j] * e[j];
    const tx = (4 * (px(b) + px(c)) - (px(a) + px(d))) / 6, ty = (4 * (py(b) + py(c)) - (py(a) + py(d))) / 6;
    const want = (tx - T.X[i]) * T.NX[i] + (ty - T.Y[i]) * T.NY[i]; e[i] = clamp(e[i] + (want - e[i]) * 0.7, -LN(i), LP(i));
  }
  if (TRACKDATA.lineP > 2) peakLine(T, e, LP, LN, TRACKDATA.lineP);
  for (let i = 0; i < N; i++) { X[i] = T.X[i] + T.NX[i] * e[i]; Y[i] = T.Y[i] + T.NY[i] * e[i]; }
  return { X, Y, e };
}
// 2026-12-14：曲がりの山を低くするライン。最小曲率（Σκ²）のラインから始めて、Σ|κ|^p（既定 p＝3）を重み付き最小二乗のくり返しで小さくする
//  （重み＝|κ|^(p−2)、半径 300 m より真っすぐなところは同じ重み）。最小曲率は曲がりの合計を減らすため、遅いコーナーの頂点の半径を小さくしてしまう
//  （鈴鹿ヘアピン 14→12 m）。山を低くすると頂点の速度が上がり、岡山・鈴鹿・モンツァで全車 1〜2% 速くなった。TRACKDATA.lineP＝2 で従来
function peakLine(T, e, LP, LN, p) {
  const N = T.N, open = T.open, w = i => open ? clamp(i, 0, N - 1) : (i + N) % N, W = new Float64Array(N).fill(1);
  const px = j => T.X[j] + T.NX[j] * e[j], py = j => T.Y[j] + T.NY[j] * e[j];
  const K0 = TRACKDATA.lineK0 ?? 1 / 300, OUT = TRACKDATA.lineOuter ?? 8;
  for (let outer = 0; outer < OUT; outer++) {
    const X = new Float64Array(N), Y = new Float64Array(N); for (let i = 0; i < N; i++) { X[i] = px(i); Y[i] = py(i); }
    const { K } = pathCurv(T, X, Y); let mx = 0;
    for (let i = 0; i < N; i++) { W[i] = Math.pow(Math.max(Math.abs(K[i]), K0) / K0, p - 2); }
    { const W2 = Float64Array.from(W); for (let i = 0; i < N; i++) { let a = 0; for (let o = -2; o <= 2; o++) a += W2[w(i + o)]; W[i] = a / 5; } }
    for (const k of [4, 2, 1]) for (let it = 0; it < 200; it++) for (let i = 0; i < N; i++) {
      if (open && (i - 2 * k < 0 || i + 2 * k >= N)) continue;
      const a = w(i - 2 * k), b = w(i - k), c = w(i + k), d = w(i + 2 * k), cx = T.X[i], cy = T.Y[i], nx = T.NX[i], ny = T.NY[i];
      const kbx = px(a) - 2 * px(b) + cx, kby = py(a) - 2 * py(b) + cy, kix = px(b) - 2 * cx + px(c), kiy = py(b) - 2 * cy + py(c), kcx = cx - 2 * px(c) + px(d), kcy = cy - 2 * py(c) + py(d);
      const num = W[b] * (kbx * nx + kby * ny) - 2 * W[i] * (kix * nx + kiy * ny) + W[c] * (kcx * nx + kcy * ny), den = W[b] + 4 * W[i] + W[c];
      const want = -num / den; e[i] = clamp(e[i] + (want - e[i]) * 0.7, -LN(i), LP(i));
    }
  }
}
function pathCurv(T, X, Y) {
  const N = T.N, w = i => T.open ? clamp(i, 0, N - 1) : (i + N) % N, kraw = new Float64Array(N), K = new Float64Array(N), dsl = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = w(i - 3), b = w(i + 3), x1 = X[i] - X[a], y1 = Y[i] - Y[a], x2 = X[b] - X[i], y2 = Y[b] - Y[i];
    const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2), l3 = Math.hypot(X[b] - X[a], Y[b] - Y[a]);
    kraw[i] = l1 && l2 ? 2 * (x1 * y2 - y1 * x2) / (l1 * l2 * l3 || 1) : 0; const j = w(i + 1); dsl[i] = Math.max(Math.hypot(X[j] - X[i], Y[j] - Y[i]), 1e-3);
  }
  for (let i = 0; i < N; i++) { let s = 0; for (let o = -3; o <= 3; o++) s += kraw[w(i + o)]; K[i] = s / 7; }
  return { K, dsl };
}

// 速度計画：車のSPEC（グリップ・駆動力・空気抵抗・質量）と勾配から
//  mode: 'ref'＝お手本（グリップの約85%）、'limit'＝限界（約95%）、pace={lat,brk,acc,vtop}＝ふだんの運転（COURSES の pace）
// ブレーキの使い切り率：ABS の制御と荷重移動の遅れで、線図の最大減速度までは出ない（従来の計画の 0.95 と同じ扱い、推定）
const BRK_EFF = .95;
// g-g-v の使い切り率：線図は物理モデルで確かめた本当の限界なので、限界は 100%、お手本は 92%（従来のお手本とほぼ同じ速さになる値）
export const GGV = { lim: 1.0, ref: .92, cal: true };
const CREST = .5;
export function speedProfile(T, path, S, d, opt = {}) {
  const N = T.N, { K, dsl } = pathCurv(T, path.X, path.Y), V = new Float64Array(N), Acc = new Float64Array(N);
  const v = S.veh, m = d.m, pace = opt.pace, lim = opt.limit ? .95 : .85;
  const MUG = pace ? pace.lat : lim * v.fr * (opt.latMul || 1), VTOP = pace ? pace.vtop : v.vmax / 3.6 - .5, ABRK = pace ? pace.brk : lim * .95 * v.fr * G;
  const drv = driveAxles(S), share = (drv[0] ? d.front / 100 : 0) + (drv[1] ? 1 - d.front / 100 : 0);
  const cA = pace ? 0 : .6 * (v.ClA || 0) / m, dn = u => 1 + cA * u * u / G;   // ダウンフォースによるグリップの増え方
  const traction = v.fr * G * share * .95, aeMax = u => Math.max(.2, Math.min(traction * dn(u), driveForceMax(S, u) / m));
  const gs = i => T.GR[i] / Math.sqrt(1 + T.GR[i] ** 2), aLat0 = MUG * G, aLatU = u => aLat0 * dn(u);
  // g-g-v（2026-12-10、B1）：限界・お手本は車両モデルの準静的なつり合いから作った線図で計画する。v.plan＝'simple' で従来の摩擦円
  const mu0 = opt.mu ? i => opt.mu[i] : () => 1; let mu = mu0;   // 路面のμの倍率（B3）。ふだんの運転（pace）でも、濡れて上限が下がるところは下げる
  const gg = !pace && (v.plan ?? 'ggv') === 'ggv' ? buildGGV(S, d, opt.limit ? GGV.lim : GGV.ref, { cal: GGV.cal }) : null, lm = opt.latMul || 1;
  for (let i = 0; i < N; i++) {
    const k = Math.abs(K[i]);
    const mi = mu(i);
    // 2026-12-11：u²·κ ≦ ayMax(u) を満たす最大の u を二分法で（以前の8回の反復は、ダウンフォースのある車でゆるい曲がりの近くだと収束せず、
    //  グリップをわずかに変えただけで計画速度が 40 km/h 前後跳ぶことがあった：GT3 のラップが ±0.8 s ぶれる原因）。v.planSolve＝'iter' で従来
    if (gg) { let u = VTOP; if (k > 1e-5) { if (v.planSolve === 'iter') { for (let it = 0; it < 8; it++) u = Math.min(VTOP, Math.sqrt(gg.ayMax(u) * lm * mi / k)); }
      else if (VTOP * VTOP * k > gg.ayMax(VTOP) * lm * mi) { let lo = 0, hi = VTOP; for (let it = 0; it < 30; it++) { const x = (lo + hi) / 2; x * x * k <= gg.ayMax(x) * lm * mi ? lo = x : hi = x; } u = lo; } } V[i] = u; continue; }
    const ml = pace ? Math.min(1, mi * v.fr * .8 / MUG) : mi, den = k - MUG * ml * cA; V[i] = k > 1e-5 && den > 0 ? Math.min(VTOP, Math.sqrt(aLat0 * ml / den)) : VTOP;
  }
  // 切れ角の限界（2026-12-27）：最大舵角に近い曲がりでは、速いほど前輪のすべりの分だけ曲がりがゆるくなり、ラインの上を走れない。物理で測った
  //  「最大舵角で回れる曲がり」（roughcal.js の lockCurve）が足りる速さまでに抑える。最小回転半径に近い曲がりがない車・コースでは試験もせず、何も変えない。veh.lineLock＝'off' で従来
  if (gg && v.lineLock !== 'off' && path.lock) { const kn = LOCK.near / minRadius(v, d); let tab = null;
    for (let i = 0; i < N; i++) { const k = Math.abs(K[i]); if (k > kn) V[i] = Math.min(V[i], LOCK.ks * lockSpeed(tab ??= lockCurve(S), k * LOCK.kv)); } }
  // 縦の曲率（2026-12-10）：峠の頂上（凸）では v²·κv だけ車が軽くなり、グリップが減る（物理側は A3 で入っていたが計画には入っていなかった）。
  //  凸のところは、軽くなっても荷重が CREST（5割）残る速さまで。そのうえでグリップを荷重の割合で減らす。凹（谷）は増やさない。v.vert='old'・v.planCrest='off' で従来
  if (!pace && T.Zs && v.vert !== 'old' && v.planCrest !== 'off') {
    const wrapI = j => T.open ? clamp(j, 0, N - 1) : (j + N) % N, L = Math.max(1, Math.round(6 / T.ds)), KV = new Float64Array(N), NF = new Float64Array(N);
    for (let i = 0; i < N; i++) { const gp = T.GR[i]; KV[i] = (T.Zs[wrapI(i + L)] - 2 * T.Zs[i] + T.Zs[wrapI(i - L)]) / ((L * T.ds) ** 2) / Math.pow(1 + gp * gp, 1.5); }
    for (let i = 0; i < N; i++) {
      if (KV[i] < 0) { const V0 = V[i]; if (Math.abs(K[i]) > 1e-5 && V0 < VTOP) V[i] = V0 / Math.sqrt(1 - V0 * V0 * KV[i] / G); V[i] = Math.min(V[i], Math.sqrt((1 - CREST) * G / -KV[i])); }   // 横の限界：u² = V0²·(1 + u²κv/G) を解く
      NF[i] = clamp(1 + V[i] * V[i] * KV[i] / G, CREST, 1);
    }
    mu = i => mu0(i) * NF[i];
  }
  if (opt.v0At != null) V[opt.v0At] = .5;
  // 荒れた路面でのブレーキの効き（2026-12-27、roughcal.js）：凹凸を入れて走る開いた道で、限界線図の減速の上限に物理で測った比を掛ける。サーキットは
  //  なめらかで、グリップの値もそこで合わせてあるので掛けない。veh.planRough＝'off' で従来
  let kB = null; if (gg && T.open && v.planRough !== 'off' && v.rough !== 'off' && (opt.rough ?? 'iso') !== 'off') { const raw = Float64Array.from({ length: N }, (_, i) => brakeOnRough(S, SURF_CLASS[T.SURF?.[i]] || 'B'));
    kB = Float64Array.from(raw, (_, i) => { let a = 0; for (let o = -10; o <= 10; o++) a += raw[clamp(i + o, 0, N - 1)]; return a / 21; }); }
  const nx = i => T.open ? Math.min(i + 1, N - 1) : (i + 1) % N;
  // 2026-12-17 夕：コーナーの入口では、曲がりがきつくなっていくぶん車の向きを変える速さ（ヨーレート r＝u·κ）を上げる力が要る：r の増え方 ṙ＝u²·dκ/ds − κ·（減速）。
  //  この力（Iz·ṙ）は前輪の横力でまかなうので、前輪には横G に Iz·ṙ／(m·b) を足した分の横の力が要る（b：重心から後軸まで）。g-g-v（準静的）はこれを入れておらず、
  //  ブレーキしながら曲がり込むところで計画の減速が少し大きすぎた（Model 3 AWD が岡山 2350 m 付近で計画どおりに入ると、横G が 5% ほど足りず外へ 1.4 m ふくらんで減速。
  //  ほかの車は計画より 3〜6 km/h 遅く入っていたので表に出ていなかった）。後ろ向き計算（ブレーキ側）だけ、ṙ＞0 のときに「横G＋Iz·ṙ／(m·b)」で減速の上限を引く。
  //  近似：線図全体をこの横G で引くので、後輪が楽になる分は入れていない（少しだけ控えめ）。コーナーの出口（加速側）は 12-22 に下で入れた。veh.planYaw＝'off' で従来
  const yawI = v.planYaw === 'off' || !d.Iz ? 0 : d.Iz / (m * (v.L / 1000) * (d.front / 100));
  const Kd = i => { const w = j => T.open ? clamp(j, 0, N - 1) : (j + N) % N, a = w(i - 2), b = w(i + 2); let s = 0; for (let j = i - 2; j < i + 2; j++) s += dsl[w(j)]; return (Math.abs(K[b]) - Math.abs(K[a])) / Math.max(s, 1e-3); };
  // 2026-12-22：コーナーの出口側も（ユーザーの指示）。出口では曲がりがゆるんでいくぶんヨーレートを下げる（ṙ＜0）ので、その力は後輪の横力でまかなう：
  //  後輪には横G に Iz·|ṙ|／(m·a) を足した分の横の力が要る（a：重心から前軸まで）。前向き計算（加速側）で、ṙ＝u²·dκ/ds＋κ·（加速）が負で後輪が駆動輪のとき、
  //  逆に曲がりがきつくなりながら加速して（ṙ＞0）前輪が駆動輪のときは前輪の分を足し、その横G で加速の上限を引く。前輪駆動の出口のように駆動しない側が受け持つときは変えない
  //  （駆動輪は楽になるが、その分は入れていない）。岡山の出口では後輪の横の力が平均約2%増える。ただし出口で加速が計画に届かない主な理由は、後輪を使い切ったときに
  //  運転手がアクセルを絞る（DRV.useT・useK）ほうで、この分では加速の不足はほとんど縮まらない。veh.planYaw＝'entry' で入口だけ（12-17 夕の状態）、'off' で従来
  const yawR = v.planYaw === 'off' || v.planYaw === 'entry' || !d.Iz ? 0 : d.Iz / (m * (v.L / 1000) * (1 - d.front / 100));
  const yawF = yawR > 0 ? yawI : 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = N - 1; i >= 0; i--) { if (T.open && i === N - 1) continue; const vn = V[nx(i)], mi = mu(i), ay = vn * vn * Math.abs(K[i]), use = Math.min(1, ay / (aLatU(vn) * mi)); let ab = pace ? Math.min(ABRK, Math.max(.3, mi * v.fr * G * .8)) : gg ? Math.max(.3, BRK_EFF * (kB ? kB[i] : 1) * mi * gg.bxMax(vn, ay / lm / mi) + G * gs(i)) : Math.max(.3, ABRK * mi * dn(vn) * Math.sqrt(1 - use * use) + roadLoad(v, vn, m) / m + G * gs(i)); if (gg && yawI > 0) { const rd = vn * vn * Kd(i) - Math.abs(K[i]) * ab; if (rd > 0) ab = Math.min(ab, Math.max(.3, BRK_EFF * (kB ? kB[i] : 1) * mi * gg.bxMax(vn, (ay + rd * yawI) / lm / mi) + G * gs(i))); }
      V[i] = Math.min(V[i], Math.sqrt(vn * vn + 2 * ab * dsl[i])); }
    for (let i = 0; i < N; i++) { if (T.open && i === N - 1) continue; const u = V[i], j = nx(i), mi = mu(i), ay = u * u * Math.abs(K[i]), use = Math.min(1, ay / (aLatU(u) * mi)); let ae = (gg ? Math.max(.2, mi * gg.axMax(u, ay / lm / mi)) : Math.max(.2, (Math.min(aeMax(u), traction * mi * dn(u)) - .6 * v.CdA * u * u / m) * Math.sqrt(1 - use * use))) - G * gs(i); if (pace) ae = Math.min(pace.acc, ae);
      if (gg && yawR > 0) { const rd = u * u * Kd(i) + Math.abs(K[i]) * Math.max(0, ae), ye = rd < 0 && drv[1] ? -rd * yawR : rd > 0 && drv[0] ? rd * yawF : 0;
        if (ye > 0) ae = Math.min(ae, Math.max(.2, mi * gg.axMax(u, (ay + ye) / lm / mi)) - G * gs(i)); }
      // 2026-12-10：全開加速は駆動系の回転の重さの分だけ遅く（出力で決まるとき。v.planDrv＝'off' で従来）。
      //  変速のトルク切れも計画に入れてみたが、計画の変速位置が実際とずれてアクセルを戻してしまい、GR86 が約3秒遅くなったので入れていない
      if (!pace && v.planDrv !== 'off' && ae > 0) {
        const aPow = (driveForceMax(S, u) - roadLoad(v, u, m)) / (m + driveMassEq(S, u)) - G * gs(i); ae = Math.min(ae, Math.max(.2, aPow));
      }
      V[j] = Math.min(V[j], Math.sqrt(Math.max(.25, u * u + 2 * ae * dsl[i]))); }
  }
  for (let i = 0; i < N; i++) { const j = nx(i); Acc[i] = (V[j] * V[j] - V[i] * V[i]) / (2 * dsl[i]); }
  const A2 = Float64Array.from(Acc); for (let i = 0; i < N; i++) { let s = 0, n = 0; for (let o = -2; o <= 2; o++) { const j = T.open ? i + o : (i + o + N) % N; if (j >= 0 && j < N) { s += Acc[j]; n++; } } A2[i] = s / n; }
  return { V, Acc: A2, K, gg };   // gg：運転ロボットが曲がりながらのブレーキ量に使う（2026-12-14 案2）
}

// 区間ごとの道幅（全幅 m）。表は [区間の始まりの距離 m, 全幅 m]。区間の境目は約40mでなめらかにつなぐ
//  岡山：コース幅 12〜15m（公式の数値は確認できず、一般の投稿の値）。メインストレート15m、バックストレート14m、ほかは12mと仮定
//  暗峠（従来 kuragari_old）：資料が見つからず推定。ふもと5.5m、山の上り3.8m、峠付近3.0m。B3 では下の国土地理院の幅員区分を使う
// 暗峠の全開ラインの、中心線からのずれの上限＝半幅−KM [m]（幅の広い車でも車体が道に収まるように）
const KM = 1.3;
const WIDTH = {
  okayama: [[0, 15], [334, 12], [1428, 14], [2153, 12], [3435, 15]],
  kuragari_old: [[0, 5.5], [900, 3.8], [2650, 3.0]],
};
// B3（2026-12-10）：暗峠の道幅は国土地理院の道路中心線の幅員区分（rnkWidth）から。区分の代表値は推定
//  （5.5〜13m→6.0m、3〜5.5m→4.0m、3m未満→2.9m。区分の中のどこかは分からない）
const RNK_W = { '5.5m-13m未満': 6.0, '3m-5.5m未満': 4.0, '3m未満': 2.9 };
WIDTH.kuragari = KURA_RDCL.map(([a, c]) => [a, RNK_W[c]]);
// 路面の種類ごとのμの倍率（推定）。乾燥はアスファルトとコンクリートを同じ、石畳を少し低く。濡れは一般的な目安からの推定
import { wxOf, wetMu, waterFilm } from './ext.js';
export const SURF_MU = { dry: { asphalt: 1, concrete: 1, cobblestone: .85 }, wet: { asphalt: .75, concrete: .7, cobblestone: .55 } };
// コースデータの版：'gsi'＝B3 の取り直し（既定）、'old'＝従来（20mおきの標高・推定の道幅）
// line：限界・お手本のラインの道の端の余裕（2026-12-12）。'car'＝車幅と縁石に合わせる（既定）、'side'＝内側の余裕だけ直す（端の余裕は固定の 1.9／1.2 m）、'old'＝従来（両側とも 1.9 m）
export const TRACKDATA = { v: 'gsi', line: 'car', lineP: 3 };   // lineP：ラインの作り方（3＝曲がりの山を低くする、2026-12-14。2＝従来の最小曲率）
function widthArray(T, table, s0, rev, len) {
  const N = T.N, raw = new Float64Array(N), at = s => { let w = table[0][1]; for (const [a, ww] of table) if (s >= a) w = ww; return w; };
  for (let i = 0; i < N; i++) { let s = (i - s0) * T.ds; if (rev) s = len - s; if (!T.open) s = ((s % (N * T.ds)) + N * T.ds) % (N * T.ds); raw[i] = at(s) / 2; }
  const HW = new Float64Array(N), k = 10, wrap = j => T.open ? clamp(j, 0, N - 1) : (j + N) % N;
  for (let i = 0; i < N; i++) { let a = 0; for (let o = -k; o <= k; o++) a += raw[wrap(i + o)]; HW[i] = a / (2 * k + 1); }
  return HW;
}
// 岡山の道の両端（2026-12-10、trackdata の OKA_GSIW＝地理院の空中写真から測った値）を、中心線 T の法線方向のずれに直す。
//  戻り値：hw（点ごとの半幅 m、白線の幅として両側 0.15 m を足す）、c（道の真ん中の中心線からのずれ m）、ctrl（真ん中を通る制御点）
//  外れ値（幅 7 m 未満・18 m 超、判定できない点）は捨て、±24 m の中央値→±10 m の平均でならす。TRACKDATA.okw＝'off' で従来の表
const OKA_GEO = { lat0: 34.9199087, lon0: 134.224408, ax: 1.0000709, bx: 262.04, ay: .9932003, by: -506.995 };
function okaXY(lat, lon) { const g = OKA_GEO, D = Math.PI / 180, RE = 6378137, xe = (lon - g.lon0) * D * RE * Math.cos(g.lat0 * D), ys = -(lat - g.lat0) * D * RE; return [g.ax * xe + g.bx, -(g.ay * ys + g.by)]; }
function okaEdges(T) {
  const S = OKA_GSIW, M = S.length, E = [];
  for (let k = 0; k < M; k++) {
    const [la, lo, a, b] = S[k]; if (a == null || b == null || !(b - a >= 7 && b - a <= 18)) continue;
    const p = S[(k + M - 1) % M], q = S[(k + 1) % M], ky = 111320, kx = ky * Math.cos(la * Math.PI / 180);
    let tx = (q[1] - p[1]) * kx, ty = (q[0] - p[0]) * ky; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    const nE = -ty, nN = tx, e1 = okaXY(la + nN * a / ky, lo + nE * a / kx), e2 = okaXY(la + nN * b / ky, lo + nE * b / kx), c = okaXY(la, lo);
    E.push({ c, e1, e2 });
  }
  const N = T.N, lo = new Float64Array(N).fill(NaN), hi = new Float64Array(N).fill(NaN);
  for (const { c, e1, e2 } of E) {
    const i = nearest(T, c[0], c[1]); if (Math.hypot(c[0] - T.X[i], c[1] - T.Y[i]) > 10) continue;
    const d1 = (e1[0] - T.X[i]) * T.NX[i] + (e1[1] - T.Y[i]) * T.NY[i], d2 = (e2[0] - T.X[i]) * T.NX[i] + (e2[1] - T.Y[i]) * T.NY[i];
    lo[i] = Math.min(d1, d2); hi[i] = Math.max(d1, d2);
  }
  const med = (A, w) => Float64Array.from({ length: N }, (_, i) => { const v = []; for (let o = -w; o <= w; o++) { const x = A[(i + o + N) % N]; if (Number.isFinite(x)) v.push(x); } v.sort((a, b) => a - b); return v.length ? v[v.length >> 1] : NaN; });
  const avg = (A, w) => Float64Array.from({ length: N }, (_, i) => { let s = 0, n = 0; for (let o = -w; o <= w; o++) { const x = A[(i + o + N) % N]; if (Number.isFinite(x)) { s += x; n++; } } return n ? s / n : NaN; });
  let L = avg(med(lo, 12), 5), H = avg(med(hi, 12), 5);
  for (let r = 0; r < 4 && (L.some(x => !Number.isFinite(x))); r++) { L = avg(L, 20); H = avg(H, 20); }
  const hw = Float64Array.from({ length: N }, (_, i) => (H[i] - L[i]) / 2 + .15), c = Float64Array.from({ length: N }, (_, i) => (H[i] + L[i]) / 2);
  const ctrl = []; for (let i = 0; i < N; i += 5) ctrl.push([T.X[i] + T.NX[i] * c[i], T.Y[i] + T.NY[i] * c[i]]);
  return { hw, c, ctrl };
}
// ---- 外部コース（2026-12-11）：courses/*.json（evsim-course/1）を読み込んで走らせる。形式は courses/FORMAT.md
//  pts：[緯度, 経度, 標高m] を走る向きに並べた中心線（周回コースはコントロールラインから）。PC の tools/fetch_course.mjs で
//  OpenStreetMap（道の形）と国土地理院 標高API（標高）から作る。道幅は width（数値か [距離m, 全幅m] の表）、無ければ推定値
const EXT = {};
export function registerCourse(def) {
  if (!def || def.format !== 'evsim-course/1' || !Array.isArray(def.pts) || def.pts.length < 4) throw new Error('evsim-course/1 の形式ではありません');
  EXT[def.id] = def; for (const k of Object.keys(cache)) if (k.startsWith(def.id + ':') || k.startsWith(def.id + '_dn:')) delete cache[k];
  const list = def.courses || (def.closed
    ? [{ id: def.id + '_ref', name: def.name + ' 1周（お手本ライン）', line: 'line', mode: 'ref' }, { id: def.id + '_lim', name: def.name + ' 1周（限界）', line: 'line', mode: 'limit' }]
    : [{ id: def.id + '_nor', name: def.name + ' 上り：ふだんの運転', line: 'keep', mode: 'pace', pace: { lat: .3, brk: 2.5, acc: 1.5, vtop: def.vLimit ?? 40 } },
       { id: def.id + '_lim', name: def.name + ' 上り：全開（道幅いっぱい）', line: 'line', mode: 'limit' },
       { id: def.id + '_dn', name: def.name + ' 下り：ふだんの運転', dn: true, line: 'keep', mode: 'pace', pace: { lat: .3, brk: 2.5, acc: 1.2, vtop: def.vLimit ?? 40 } }]);
  for (const c of list) { const e = { ...c, track: c.track || (c.dn ? def.id + '_dn' : def.id), ext: def.id }; const k = COURSES.findIndex(x => x.id === e.id); if (k >= 0) COURSES[k] = e; else COURSES.push(e); }
  return list.map(c => c.id);
}
// スマホの記録を重ねるための座標の原点（phonelog.js の GEO と同じ形。下りも同じ原点＝上りの最初の点で、buildExt の dn は点を逆順にするので下りは最後の点）
export function extGeo(id) { const dn = id.endsWith('_dn'), d = EXT[id.replace(/_dn$/, '')]; if (!d) return null; const p = dn ? d.pts.at(-1) : d.pts[0]; return { lat0: p[0], lon0: p[1], ax: 1, bx: 0, ay: 1, by: 0 }; }
export function extCourses() { return Object.values(EXT).map(d => ({ id: d.id, name: d.name, closed: !!d.closed, n: d.pts.length, lenRef: d.lenRef })); }
function buildExt(def, dn) {
  const pts = dn ? [...def.pts].reverse() : def.pts, la0 = pts[0][0], lo0 = pts[0][1], D = Math.PI / 180, RE = 6378137, kx = RE * Math.cos(la0 * D) * D, ky = RE * D;
  let c = pts.map(p => [(p[1] - lo0) * kx, (p[0] - la0) * ky]);
  // 近すぎる点（1.5m未満）は捨てる（スプラインが暴れないように）
  { const q = [c[0]]; for (const p of c.slice(1)) if (Math.hypot(p[0] - q.at(-1)[0], p[1] - q.at(-1)[1]) >= 1.5) q.push(p); c = q; }
  const cum = [0]; for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
  const zs = pts.map(p => Number.isFinite(p[2]) ? p[2] : 0), Lp = cum.at(-1);
  let T, startI = 0, finishI = 0, Lrun;
  if (def.closed) { T = buildCenter(c, c[0], false, def.sig ?? 9); Lrun = T.N * T.ds; }
  else {
    const n = c.length, ext = (p, q, dd) => { const l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1; return [p[0] + (p[0] - q[0]) / l * dd, p[1] + (p[1] - q[1]) / l * dd]; };
    T = buildCenter([ext(c[0], c[1], 90), ext(c[0], c[1], 45), ...c, ext(c[n - 1], c[n - 2], 50), ext(c[n - 1], c[n - 2], 110)], null, true, def.sig ?? 3);
    startI = nearest(T, c[0][0], c[0][1]); finishI = nearest(T, c[n - 1][0], c[n - 1][1]); Lrun = (finishI - startI) * T.ds;
  }
  // 標高：元の点の通過距離に比例させて写す（中心線の長さと元の折れ線の長さのずれは比で吸収）
  const zAt = sm => { const u = clamp(sm, 0, Lp); let k = 0, a = 0, b = cum.length - 1; while (b - a > 1) { k = (a + b) >> 1; if (cum[k] <= u) a = k; else b = k; } const f = (u - cum[a]) / ((cum[b] - cum[a]) || 1); return zs[a] + (zs[b] - zs[a]) * f; };
  T.Z = new Float64Array(T.N); for (let i = 0; i < T.N; i++) T.Z[i] = zAt(clamp((i - startI) * T.ds, 0, Lrun) * Lp / Lrun);
  T.GR = gradeFromZ(T, T.Z);
  const wt = typeof def.width === 'number' ? [[0, def.width]] : Array.isArray(def.width) ? def.width : [[0, def.closed ? 12 : 6]];
  const wtab = dn ? wt.map(([a, w], k) => [k + 1 < wt.length ? Lp - wt[k + 1][0] : 0, w]).reverse() : wt;   // 下りは表を逆向きに
  T.HWa = widthArray(T, wtab.map(([a, w]) => [a * Lrun / Lp, w]), startI, false, Lrun);
  T.HW = Math.max(...T.HWa); T.id = def.id + (dn ? '_dn' : ''); T.name = def.name + (dn ? '（下り）' : ''); T.startI = startI; T.finishI = finishI; T.names = [];
  if (def.surf) { T.SURF = new Array(T.N); for (let i = 0; i < T.N; i++) { let sm = clamp((i - startI) * T.ds, 0, Lrun) * Lp / Lrun; if (dn) sm = Lp - sm; let k = def.surf[0][1]; for (const [a, kk] of def.surf) if (sm >= a) k = kk; T.SURF[i] = k; } }
  const mOut = def.closed ? 1.9 : KM, mIn = def.closed ? 1.2 : KM;
  T.line = racingLine(T, T.HWa.map(h => Math.max(h - mOut, 0)), T.HWa.map(h => Math.max(h - mIn, 0)));
  if (!def.closed) { const ke = T.HWa.map(h => Math.max(h - 1.45, 0)), KX = new Float64Array(T.N), KY = new Float64Array(T.N); for (let i = 0; i < T.N; i++) { KX[i] = T.X[i] + T.NX[i] * ke[i]; KY[i] = T.Y[i] + T.NY[i] * ke[i]; } T.keep = { X: KX, Y: KY, e: ke }; }
  const sec = def.sections || [[0, '全体']], up = sec.map(([a, n], k) => ({ n, s0: a * Lrun / Lp, s1: (k + 1 < sec.length ? sec[k + 1][0] * Lrun / Lp : Lrun) }));
  T.secs = dn ? up.reverse().map(q => ({ n: q.n, s0: Lrun - q.s1, s1: Lrun - q.s0 })) : up;
  T.src = def.source; T.lenRef = def.lenRef; T.kerb = def.closed ? (def.kerb ?? 0) : null;
  return T;
}
let cache = {};
const trackKey = id => id + ':' + TRACKDATA.v + ':' + TRACKDATA.line + ':' + TRACKDATA.lineP + ':' + (TRACKDATA.lineK0 ?? '') + ':' + (TRACKDATA.lineOuter ?? '');
// 別スレッドで作ったコースを受け取る・渡す（js/prep.js、2026-12-23）。中身は getTrack が作るものと同じ
export const peekTrack = id => cache[trackKey(id)] || null;
export const primeTrack = (id, T) => cache[trackKey(id)] ??= T;
export const extDef = id => EXT[id.replace(/_dn$/, '')] || null;
export function getTrack(id) {
  const ck = trackKey(id), nu = TRACKDATA.v !== 'old';
  if (cache[ck]) return cache[ck];
  let T;
  if (id === 'okayama') {
    T = buildCenter(CTRL.map(flip), flip(START_PT), false, 9);
    const ow = nu && TRACKDATA.okw !== 'off' ? okaEdges(T) : null;
    if (ow) T = buildCenter(ow.ctrl, flip(START_PT), false, 9);   // 中心線を、写真で測った道の真ん中へ寄せる
    const Z = new Float64Array(T.N), oz = (nu ? OKZ8 : OKZ).map(([x, y, z]) => [x, -y, z]);
    for (let i = 0; i < T.N; i++) { let b1 = 1e18, b2 = 1e18, z1 = 0, z2 = 0; for (const [x, y, z] of oz) { const dd = (x - T.X[i]) ** 2 + (y - T.Y[i]) ** 2; if (dd < b1) { b2 = b1; z2 = z1; b1 = dd; z1 = z; } else if (dd < b2) { b2 = dd; z2 = z; } } const w1 = 1 / (Math.sqrt(b1) + .5), w2 = 1 / (Math.sqrt(b2) + .5); Z[i] = (z1 * w1 + z2 * w2) / (w1 + w2); }
    T.Z = Z; T.GR = gradeFromZ(T, Z); T.HWa = ow ? okaEdges(T).hw : widthArray(T, WIDTH.okayama, 0, false); T.HW = Math.max(...T.HWa); T.id = id; T.name = '岡山国際サーキット'; T.startI = 0; T.finishI = 0;
    T.names = CORNER_NAMES.map(([n, p0, p1]) => ({ name: n, a: nearest(T, p0[0], -p0[1]), b: nearest(T, p1[0], -p1[1]) }));
    T.line = racingLine(T, T.HWa.map(h => h - 1.9), T.HWa.map(h => h - 1.2));
    T.kerb = 0;   // 岡山の道幅（写真で測った端）より外に縁石をどれだけ使えるかは調べていない
    // 区間：前のコーナーの出口から、そのコーナーの出口まで（最後はコントロールラインまで＝メインストレート）
    { const L = T.N * T.ds, ex = T.names.map(c => c.b * T.ds); T.secs = T.names.map((c, k) => ({ n: c.name, s0: k ? ex[k - 1] : 0, s1: ex[k] })); T.secs.push({ n: 'メインストレート', s0: ex.at(-1), s1: L }); }
  } else if (id === 'kuragari' || id === 'kuragari_dn') {
    // kuragari_dn：同じ道を峠から下る（制御点と標高を逆順に）
    const dn = id === 'kuragari_dn', c0 = KURA.ctrl.map(flip), c = dn ? c0.reverse() : c0, n = c.length;
    const ext = (p, q, dd) => { const l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1; return [p[0] + (p[0] - q[0]) / l * dd, p[1] + (p[1] - q[1]) / l * dd]; };
    const ctrl = [ext(c[0], c[1], 90), ext(c[0], c[1], 45), ...c, ext(c[n - 1], c[n - 2], 50), ext(c[n - 1], c[n - 2], 110)];
    T = buildCenter(ctrl, null, true, 3);
    const startI = nearest(T, c[0][0], c[0][1]), finishI = nearest(T, c[n - 1][0], c[n - 1][1]);
    const ZD = nu ? KURA_Z5 : KURA, scale = KURA.len / ((finishI - startI) * T.ds), zAt = sm => { const u = clamp(sm / ZD.zstep, 0, ZD.z.length - 1), k = Math.min(Math.floor(u), ZD.z.length - 2); return ZD.z[k] + (ZD.z[k + 1] - ZD.z[k]) * (u - k); };
    T.Z = new Float64Array(T.N); for (let i = 0; i < T.N; i++) { const sm = (i - startI) * T.ds * scale; T.Z[i] = zAt(dn ? KURA.len - sm : sm); }
    T.GR = gradeFromZ(T, T.Z); T.HWa = widthArray(T, nu ? WIDTH.kuragari : WIDTH.kuragari_old, startI, dn, (finishI - startI) * T.ds);
    if (nu) { const L = (finishI - startI) * T.ds; T.SURF = new Array(T.N); for (let i = 0; i < T.N; i++) { let sm = clamp((i - startI) * T.ds, 0, L); if (dn) sm = L - sm; let c = KURA_SURF[0][1]; for (const [a, k] of KURA_SURF) if (sm >= a) c = k; T.SURF[i] = c; } } T.HW = Math.max(...T.HWa); T.id = id; T.name = dn ? '暗峠（下り）' : '暗峠'; T.startI = startI; T.finishI = finishI; T.names = [];
    T.line = racingLine(T, T.HWa.map(h => Math.max(h - KM, 0)), T.HWa.map(h => Math.max(h - KM, 0)));
    const ke = T.HWa.map(h => Math.max(h - 1.45, 0)), KX = new Float64Array(T.N), KY = new Float64Array(T.N);   // 左側通行（進行方向の左＝法線の＋側）
    for (let i = 0; i < T.N; i++) { KX[i] = T.X[i] + T.NX[i] * ke[i]; KY[i] = T.Y[i] + T.NY[i] * ke[i]; }
    T.keep = { X: KX, Y: KY, e: ke };
    // 区間（上りの距離で定義。下りは逆順）。境目は道幅・勾配の変わり目とヘアピン（約2.3km）で、名前は便宜上のもの
    { const L = (finishI - startI) * T.ds, B = [[0, 'ふもと（住宅街）'], [900, '急坂①'], [1600, '急坂②'], [2250, 'ヘアピン'], [2400, '急坂③'], [2650, '峠の手前（狭い）']];
      const up = B.map(([a, n], k) => ({ n, s0: a, s1: k + 1 < B.length ? B[k + 1][0] : L }));
      T.secs = dn ? up.reverse().map(q => ({ n: q.n, s0: L - q.s1, s1: L - q.s0 })) : up; }
  } else if (EXT[id.replace(/_dn$/, '')]) T = buildExt(EXT[id.replace(/_dn$/, '')], id.endsWith('_dn'));
  else throw new Error('unknown track ' + id);
  // 路面の上下入力用の標高：元の標高は20mおきの値なので、折れ点が段差にならないよう約±30mでならす（B3 の5mおきの値では約±15m）
  { const N = T.N, w = i => T.open ? clamp(i, 0, N - 1) : (i + N) % N, sg = nu ? 4 : 8, Zs = new Float64Array(N); let ws = 0; const gw = []; for (let o = -3 * sg; o <= 3 * sg; o++) { gw.push(Math.exp(-o * o / (2 * sg * sg))); ws += gw.at(-1); }
    for (let i = 0; i < N; i++) { let a = 0; for (let o = -3 * sg; o <= 3 * sg; o++) a += T.Z[w(i + o)] * gw[o + 3 * sg]; Zs[i] = a / ws; } T.Zs = Zs; }
  if (!T.SURF) T.SURF = new Array(T.N).fill('asphalt');
  T.center = { X: T.X, Y: T.Y, e: new Float64Array(T.N) };
  T.z0 = T.Z.reduce((a, b) => Math.min(a, b), Infinity);
  return cache[ck] = T;
}

// コースの走らせ方（コース・ライン・速度計画）の一覧
// pace：ふつうの運転の速度計画（lat＝横G の上限[G]、brk＝減速[m/s²]、acc＝加速[m/s²]、vtop＝上限速度[km/h]）
//  値は一般的な運転の目安としての推定（ふだんの運転の横Gは0.2〜0.3G程度、急でないブレーキは2〜3m/s²程度と言われる）
export const COURSES = [
  { id: 'oka_ref', track: 'okayama', name: '岡山 1周（お手本ライン）', line: 'line', mode: 'ref' },
  { id: 'oka_lim', track: 'okayama', name: '岡山 1周（限界）', line: 'line', mode: 'limit' },
  { id: 'oka_ctr', track: 'okayama', name: '岡山 1周（コース中央）', line: 'center', mode: 'ref' },
  { id: 'kur_eco', track: 'kuragari', name: '暗峠 上り：ゆっくり（左側通行・〜20km/h）', line: 'keep', mode: 'pace', pace: { lat: .2, brk: 1.5, acc: .8, vtop: 20 } },
  { id: 'kur_nor', track: 'kuragari', name: '暗峠 上り：ふだんの運転（左側通行・〜30km/h）', line: 'keep', mode: 'pace', pace: { lat: .3, brk: 2.5, acc: 1.5, vtop: 30 } },
  { id: 'kur_lim', track: 'kuragari', name: '暗峠 上り：全開（道幅いっぱい・限界）', line: 'line', mode: 'limit' },
  { id: 'kur_dn', track: 'kuragari_dn', name: '暗峠 下り：ふだんの運転（回生・ブレーキの確認）', line: 'keep', mode: 'pace', pace: { lat: .3, brk: 2.5, acc: 1.2, vtop: 30 } },
];
// 車幅と縁石に合わせたライン（2026-12-12）：サーキット（T.kerb がある）の限界・お手本のラインは、車の中心が道の端から
//  外側は 半幅＋LINE_GAP.out−縁石、内側は 半幅＋LINE_GAP.in−縁石 より端へ寄らない。縁石＝コースの kerb [m]（道幅データの端より外に使える幅、既定 0）。
//  以前は車に関係なく外側 1.9 m（内側も 1.9 m：racingLine が内側の値を使っていなかった）。v.lineMrg＝[外, 内] [m] で車ごとに上書き、TRACKDATA.line＝'side'・'old' で固定。道（暗峠など）は従来のまま
export const LINE_GAP = { out: .2, in: 0 };
const lineMargin = (T, v) => { const hw = (v.Wd || 1800) / 2000; return Array.isArray(v.lineMrg) ? v.lineMrg : [hw + LINE_GAP.out - T.kerb, hw + LINE_GAP.in - T.kerb]; };
const lineKey = m => { const mo = Math.round(m[0] * 20) / 20, mi = Math.round(m[1] * 20) / 20; return { mo, mi, key: mo + '/' + mi }; };   // 5 cm 刻みで覚えておく
// この車幅のラインがもうあるか（js/prep.js）
export const hasLine = (T, v) => TRACKDATA.line !== 'car' || T.kerb == null || !!T.lines?.[lineKey(lineMargin(T, v)).key];
export function lineFor(T, v) {
  if (TRACKDATA.line !== 'car' || T.kerb == null) return T.line;
  const m = lineMargin(T, v);
  const { mo, mi, key } = lineKey(m);
  T.lines ??= {};
  return T.lines[key] ??= racingLine(T, T.HWa.map(h => Math.max(h - mo, 0)), T.HWa.map(h => Math.max(h - mi, 0)));
}
// 車の切れ角で回れるライン（2026-12-27）：最小曲率・山を低くするラインは車の最小回転半径を知らず、暗峠のヘアピン（約 2320 m）で中心線の内側いっぱいを
//  半径 6.7 m ほどで回るラインを作っていた。F2004（切れ角の上限 18.5°、重心の最小回転半径 9.2 m）と Formula E（20.2°、8.2 m）は、どんなに遅くてもこの上は走れず、
//  最大舵角のまま外へ出ていた。ここでは、曲がりがその車の最小回転半径（× LOCK.k の余裕）を越えるところだけ、手前と先の道幅も使って曲がりを広げ直す。
//  道幅に収まる形がなければ、端の余裕を LOCK.dw ずつゆるめて、曲がれる形のうち一番はみ出しの少ないものにする（はみ出す分は T の道幅と比べた量としてそのまま出る）。
//  足りている車（越えるところがない車）のラインはまったく変えない。veh.lineLock＝'off' で従来
export const LOCK = { k: .94, ext: 70, ws: .05, we: 1, its: 60, near: .5, kv: 1, ks: .75 };
export const minRadius = (v, d) => { const L = v.L / 1000, R = L / Math.tan(dcMax(v)); return Math.hypot(R, L - d.xcg / 1000); };   // 最大舵角での重心の回転半径 [m]（すべりなし）
function lockLine(T, path, v, d) {
  const N = T.N, kl = LOCK.k / minRadius(v, d), w = i => T.open ? clamp(i, 0, N - 1) : (i + N) % N;
  if (!path.e) return path;
  const kapE = (e, i) => { const a = w(i - 1), c = w(i + 1), x0 = T.X[a] + T.NX[a] * e(a), y0 = T.Y[a] + T.NY[a] * e(a), x1 = T.X[i] + T.NX[i] * e(i), y1 = T.Y[i] + T.NY[i] * e(i), x2 = T.X[c] + T.NX[c] * e(c), y2 = T.Y[c] + T.NY[c] * e(c);
    const ax = x1 - x0, ay = y1 - y0, bx = x2 - x1, by = y2 - y1; return 2 * (ax * by - ay * bx) / ((Math.hypot(ax, ay) * Math.hypot(bx, by) * Math.hypot(x2 - x0, y2 - y0)) || 1); };
  const E = Float64Array.from(path.e), bad = []; for (let i = 0; i < N; i++) if (Math.abs(kapE(j => E[j], i)) > kl) bad.push(i);
  if (!bad.length) return path;
  const M = Math.round(LOCK.ext / T.ds), seg = []; for (const i of bad) { const q = seg.at(-1); if (q && i - M <= q[1]) q[1] = i + M; else seg.push([i - M, i + M]); }
  const over = [];
  for (const [a0, b0] of seg) {
    const a = T.open ? Math.max(a0, 1) : a0, b = T.open ? Math.min(b0, N - 2) : b0, n = b - a + 1, id = k => w(a + k);
    const lim = Float64Array.from({ length: n }, (_, k) => Math.max(Math.abs(path.e[id(k)]), T.HWa[id(k)] - KM, 0));   // 端の余裕は元のラインと同じ
    const x = Float64Array.from({ length: n }, (_, k) => E[id(k)]), get = j => { const k = ((j - a) % N + N) % N; return k < n ? x[k] : E[j]; };
    // 減らすもの（2乗和）：曲がりの越え（重い）、端の余裕の越えの2乗（大きい越えほど重くして、いちばん大きいはみ出しを下げる）、曲がりの変化（軽い）。
    //  曲がり κ_i は両隣のずれだけで決まるので帯行列。レーベンバーグ・マーカート法。端の重みを軽くしていき、曲がりが収まったところで止める
    const K0 = new Float64Array(n), fix = k => k < 2 || k > n - 3, WK = 60 / kl;
    const eval_ = we => { let J = 0; for (let k = 1; k < n - 1; k++) K0[k] = kapE(get, id(k)); for (let k = 1; k < n - 1; k++) { const c = Math.max(0, Math.abs(K0[k]) - kl * .995) * WK, f = Math.max(0, Math.abs(x[k]) - lim[k]), q = we * f * f, r = k < n - 2 ? LOCK.ws / kl * (K0[k + 1] - K0[k]) : 0; J += c * c + q * q + r * r; } return J; };
    let ok = false;
    for (let we = LOCK.we; we > LOCK.we * 1e-4 && !ok; we *= .5) {
      let lam = 1e-3, J0 = eval_(we);
      for (let it = 0; it < LOCK.its; it++) {
        const H = Array.from({ length: n }, () => new Float64Array(9)), g = new Float64Array(n), h = 1e-5, D = [];
        for (let k = 0; k < n; k++) { const r = [0, 0, 0]; if (k > 0 && k < n - 1) for (let o = -1; o <= 1; o++) { const q = k + o; if (fix(q)) continue; const s = x[q]; x[q] = s + h; r[o + 1] = (kapE(get, id(k)) - K0[k]) / h; x[q] = s; } D.push(r); }
        const add = (r, i0, dv) => { for (let p = 0; p < dv.length; p++) if (dv[p]) { g[i0 + p] += r * dv[p]; for (let q = 0; q < dv.length; q++) H[i0 + p][4 + q - p] += dv[p] * dv[q]; } };
        for (let k = 1; k < n - 1; k++) {
          const sg = Math.sign(K0[k]), c = Math.abs(K0[k]) - kl * .995; if (c > 0) add(c * WK, k - 1, D[k].map(v => v * WK * sg));
          if (k < n - 2) { const q = LOCK.ws / kl; add(q * (K0[k + 1] - K0[k]), k - 1, [-D[k][0], D[k + 1][0] - D[k][1], D[k + 1][1] - D[k][2], D[k + 1][2]].map(v => v * q)); }
          const f = Math.abs(x[k]) - lim[k]; if (f > 0 && !fix(k)) add(we * f * f, k, [2 * we * f * Math.sign(x[k])]);
        }
        let done = true;
        for (let t = 0; t < 8; t++) {
          const Hl = H.map(r => { const q = Float64Array.from(r); q[4] += lam * (q[4] + 1e-3) + 1e-9; return q; }), dx = solveBand(Hl, g), x0 = Float64Array.from(x); let mx = 0;
          for (let k = 0; k < n; k++) if (!fix(k)) { const s = clamp(-dx[k], -.6, .6); x[k] += s; mx = Math.max(mx, Math.abs(s)); }
          const J1 = eval_(we); if (J1 < J0) { done = J0 - J1 < 1e-5 * J0 || mx < 1e-3; J0 = J1; lam = Math.max(lam / 5, 1e-7); break; } x.set(x0); lam *= 6; eval_(we);
        }
        if (done) break;
      }
      ok = true; for (let k = 1; k < n - 1; k++) if (Math.abs(K0[k]) > kl * 1.01) { ok = false; break; }
    }
    let dw = 0; for (let k = 0; k < n; k++) dw = Math.max(dw, Math.abs(x[k]) - lim[k]);
    for (let k = 0; k < n; k++) E[id(k)] = x[k];
    over.push({ s: (id(n >> 1) - T.startI) * T.ds, dw, ok });
  }
  const X = new Float64Array(N), Y = new Float64Array(N); for (let i = 0; i < N; i++) { X[i] = T.X[i] + T.NX[i] * E[i]; Y[i] = T.Y[i] + T.NY[i] * E[i]; }
  return { X, Y, e: E, lock: over };
}
// 帯（±4）の対称正定値の連立一次方程式 H·x＝g（コレスキー分解）
function solveBand(H, g) {
  const n = g.length, L = H.map(r => Float64Array.from(r)), x = Float64Array.from(g);
  for (let i = 0; i < n; i++) for (let j = Math.max(0, i - 4); j <= i; j++) { let s = H[i][4 + j - i]; for (let k = Math.max(0, i - 4, j - 4); k < j; k++) s -= L[i][4 + k - i] * L[j][4 + k - j]; L[i][4 + j - i] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j][4]; }
  for (let i = 0; i < n; i++) { for (let k = Math.max(0, i - 4); k < i; k++) x[i] -= L[i][4 + k - i] * x[k]; x[i] /= L[i][4]; }
  for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k <= Math.min(n - 1, i + 4); k++) x[i] -= L[k][4 + i - k] * x[k]; x[i] /= L[i][4]; }
  return x;
}
export function coursePlan(cid, S, d, opt = {}) {
  const C = COURSES.find(c => c.id === cid), T = getTrack(C.track), path0 = C.line === 'line' ? lineFor(T, S.veh) : T[C.line], path = S.veh.lineLock === 'off' || C.line !== 'line' ? path0 : lockLine(T, path0, S.veh, d);
  const pace = C.pace ? { ...C.pace, vtop: C.pace.vtop / 3.6 } : null;
  const tb = SURF_MU[opt.road || 'dry'] || SURF_MU.dry, MU = Float64Array.from(T.SURF, k => tb[k] ?? 1);
  const po = { limit: C.mode === 'limit', pace, v0At: T.open ? T.startI : null, latMul: !pace && opt.latMul ? opt.latMul : 1, mu: MU, rough: opt.rough };
  let prof = speedProfile(T, path, S, d, po);
  // 雨（2026-12-11、ext.js）：計画の速度での濡れた路面のμ（水膜・速度・ハイドロプレーニング）を掛けて計画し直す（6回、速度を半分ずつ寄せる）
  const wx = wxOf(S.veh);
  if (wx.rain > 0) { const h = waterFilm(wx.rain), p0 = S.veh.pTire ?? 230; let Vu = Float64Array.from(prof.V); for (let it = 0; it < 6; it++) { const M2 = Float64Array.from(MU, (m, i) => m * wetMu(wx.rain, Vu[i], p0, h)); prof = speedProfile(T, path, S, d, { ...po, mu: M2 }); Vu = Float64Array.from(Vu, (x, i) => .5 * x + .5 * prof.V[i]); } }   // 速度を半分ずつ寄せて収束させる
  return { C, T, path, prof, MU };
}
