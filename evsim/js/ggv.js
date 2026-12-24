// g-g-v 線図（車速ごとの、前後加速度と横加速度の限界）を車両モデルの準静的なつり合いから作る（2026-12-10、提案書 B1）
//  4輪の荷重（静的＋前後・横の荷重移動＋ダウンフォース）、タイヤの最大摩擦（MF 5.2 のピーク μ と荷重感度）、
//  ブレーキの前後配分 bF、駆動軸と前後モーターの力の比、モーター・エンジンの駆動力の上限、空気抵抗・転がり抵抗を使う。
//  横力によるタイヤの抵抗（Σ Fy·sin α）も駆動力に足す。
//  省略：過渡（ロール・ピッチの遅れ）、キャンバー、LSD（ABS・TCS が輪ごとに効くとして、軸ごとの摩擦の楕円で見る）、勾配による荷重の変化
import { G } from './mass.js';
import { driveAxles } from './spec.js';
import { mfForWheel, mfCoef } from './tire_mf.js';
import { driveForceMax, createVehicle, place, step, liftForce, dcMax } from './physics.js';
import { axleTqMax } from './motorfit.js';
import { DEG, qHalf } from './mass.js';
import { comboCal, comboK } from './combocal.js';

const m2 = x => x / 1000;
// 運転ロボットのブレーキ指令の上限（run.js、車重×G の倍数）。ダウンフォースの大きい車の高速域では、タイヤより先にこちらで決まる
export const BRK_CMD = 1.3;
// 指令の上限 [N]（2026-12-10）：タイヤのμ（fr。一般タイヤ≒1〜1.15 では従来どおり）とダウンフォースに比例させる。
//  以前は全車 1.3G 一定で、GT3・FE は高速の減速が実車より大幅に弱かった（GT3 岡山の 180 km/h 超で約 1.6G）。v.brkCap='old' で従来
export function brkCap(S, u, m) { const v = S.veh; if (v.brkCap === 'old') return BRK_CMD * m * G; const k = Math.max(1, (v.fr || 1) / 1.15); return BRK_CMD * k * (m * G + qHalf(v) * (v.ClA || 0) * u * u); }

// muScale：タイヤの摩擦の使い方（お手本 0.85、限界 0.95 など）
export function buildGGV(S, d, muScale = 1, opt = {}) {
  const v = S.veh, L = m2(v.L), T = m2(v.T), a = m2(d.xcg), b = L - a, h = m2(d.zcg), m = d.m;
  const hrcF = m2(v.rchF ?? v.rch), hrcR = m2(v.rchR ?? v.rch), arm = d.hs - (hrcF * b + hrcR * a) / L, ms = d.ms, rsF = d.rsF;
  const Fz0 = [d.cor.FL, d.cor.FR, d.cor.RL, d.cor.RR], Ca = [v.Cf, v.Cf, v.Cr, v.Cr];
  const mf = (v.tyre ?? 'mf') === 'mf';
  const K = mf ? Fz0.map((f, i) => v.tir ? mfCoef(v.tir) : mfForWheel(v.fr, Ca[i], f)) : null;
  // ピーク μ（荷重 fz での、縦・横）
  const muX = (i, fz) => !K ? v.fr : Math.max(.1, (K[i].PDX1 + K[i].PDX2 * (fz - K[i].Fz0) / K[i].Fz0) * K[i].LMUX);
  const muY = (i, fz) => !K ? v.fr : Math.max(.1, (K[i].PDY1 + K[i].PDY2 * (fz - K[i].Fz0) / K[i].Fz0) * K[i].LMUY);
  const drv = driveAxles(S), bF = v.bF ?? .65, R = m2(v.tr), ice = v.pt === 'ice';
  const qh = qHalf(v), ua = u => Math.max(0, u + (v.wind || 0)), res = u => qh * v.CdA * ua(u) ** 2 + ((v.crr ?? .010) + (v.crrV || 0) * u) * m * G;
  const fz = new Float64Array(4);
  // ピークすべり角（rad）の目安：2.68·μ·Fz/Cα（運転ロボットの ALPK と同じ式）
  const ALPK = [0, 2].map(i => 2.68 * v.fr * Fz0[i] / Ca[i]);
  // 速度 u、前後加速度 ax、横加速度 ay（すべて m/s²、ay≥0）で4輪がもつか
  function ok(u, ax, ay) {
    const Fd = qh * (v.ClA || 0) * ua(u) ** 2, FdF = Fd * (v.clF ?? .45), FdR = Fd - FdF;
    const dLon = m * ax * h / L / 2;
    const dLatF = (ms * ay * arm * rsF + m * ay * (b / L) * hrcF) / T, dLatR = (ms * ay * arm * (1 - rsF) + m * ay * (a / L) * hrcR) / T;
    fz[0] = Fz0[0] + FdF / 2 - dLon - dLatF; fz[1] = Fz0[1] + FdF / 2 - dLon + dLatF;   // 0,2＝内輪（ay≥0 のとき左旋回の左）
    fz[2] = Fz0[2] + FdR / 2 + dLon - dLatR; fz[3] = Fz0[3] + FdR / 2 + dLon + dLatR;
    for (let i = 0; i < 4; i++) if (fz[i] <= 50) return false;
    // 横力によるタイヤの抵抗（すべり角の分だけ横力が後ろ向きの成分をもつ）：Σ Fy·sin α、α はピークすべり角を使い具合で比例配分
    const fyA0 = m * ay * b / L, fyA1 = m * ay * a / L;
    const aF = ALPK[0] * Math.min(1, fyA0 / Math.max(muY(0, Fz0[0]) * (fz[0] + fz[1]) * muScale, 1)), aR = ALPK[1] * Math.min(1, fyA1 / Math.max(muY(2, Fz0[2]) * (fz[2] + fz[3]) * muScale, 1));
    const Fx = m * ax + res(u) + fyA0 * Math.sin(aF) + fyA1 * Math.sin(aR);
    let fxA = [0, 0];
    if (Fx >= 0) {
      if (Fx > driveForceMax(S, u)) return false;
      if (ice) fxA = drv[0] && drv[1] ? [Fx / 2, Fx / 2] : drv[0] ? [Fx, 0] : [0, Fx];
      else {
        const gk = v.grK ?? 1, w = u / R, cF = drv[0] ? gk * axleTqMax(v, 0, drv, w * gk, R) : 0, cR = drv[1] ? gk * axleTqMax(v, 1, drv, w * gk, R) : 0, c = cF + cR;   // gk：減速比の倍率（2026-12-11）
        if (c <= 0) return false; fxA = [Fx * cF / c, Fx * cR / c];
      }
    } else { { const bc = brkCap(S, u, m); if (-Fx > bc + liftForce(S, u, bc, m)) return false; } fxA = [Fx * bF, Fx * (1 - bF)]; }   // ブレーキの指令の上限（運転ロボット）
    // 軸ごとに必要な横力（ヨーのつり合い）
    const fyA = [fyA0, fyA1];
    for (let ax2 = 0; ax2 < 2; ax2++) {
      let cap = 0;
      // ブレーキは ABS、駆動は TCS（空転する内輪にブレーキ）が輪ごとに効くので、軸の2輪をまとめた摩擦の楕円で見る
      { let DX = 0, DY = 0; for (let s = 0; s < 2; s++) { const i = ax2 * 2 + s; DX += muX(i, fz[i]) * fz[i] * muScale; DY += muY(i, fz[i]) * fz[i] * muScale; }
        const r = fxA[ax2] / DX; if (Math.abs(r) > 1) return false; cap = DY * Math.sqrt(1 - r * r); }
      if (fyA[ax2] > cap) return false;
    }
    return true;
  }
  const bis = (f, lo, hi) => { if (!f(lo)) return lo; if (f(hi)) return hi; for (let k = 0; k < 26; k++) { const c = (lo + hi) / 2; if (f(c)) lo = c; else hi = c; } return lo; };
  const VMAX = Math.max(10, v.vmax / 3.6), NU = 48, du = VMAX / (NU - 1), NY = 17;
  const AY = new Float64Array(NU), AX = [], BX = [];   // AY：最大横G、AX/BX：横G の割合 j/(NY-1) での最大加速・減速（正の値）
  for (let k = 0; k < NU; k++) {
    const u = Math.max(k * du, 1), ax0 = -res(u) / m;   // 惰行（駆動力ゼロ）を中心に横の限界を探す
    AY[k] = bis(ay => ok(u, ax0, ay), 0, 4 * G);
    const ra = new Float64Array(NY), rb = new Float64Array(NY);
    for (let j = 0; j < NY; j++) {
      const ay = AY[k] * j / (NY - 1) * .999;
      ra[j] = Math.max(0, bis(ax => ok(u, ax, ay), ax0, 3 * G));
      rb[j] = bis(bx => ok(u, -bx, ay), -ax0, 4 * G);
    }
    AX.push(ra); BX.push(rb);
  }
  const at = (arr, u) => { const x = Math.min(Math.max(u / du, 0), NU - 1.001), i = Math.floor(x), f = x - i; return arr[i] * (1 - f) + arr[i + 1] * f; };
  const at2 = (tab, u, ay) => {
    const x = Math.min(Math.max(u / du, 0), NU - 1.001), i = Math.floor(x), f = x - i, ymax = at(AY, u);
    const yy = Math.min(Math.max(ymax > 0 ? ay / ymax : 1, 0), 1) * (NY - 1), j = Math.min(Math.floor(yy), NY - 2), g = yy - j;
    const r = k => tab[k][j] * (1 - g) + tab[k][j + 1] * g;
    return r(i) * (1 - f) + r(i + 1) * f;
  };
  // 横の限界を物理モデルで確かめて縮める：一定速度でゆっくり操舵を増やしたときの最大横加速度（準定常）÷ 線図の値
  //  （線図にないキャンバー・トー・K&C・内輪の駆動などの影響をまとめて入れる。μ の使い方 muScale はそのまま掛ける）
  const cal0 = opt.cal === false ? null : latCal(S, VMAX, u => at(AY, u) / muScale, muScale), cal = cal0 && cal0.length ? cal0 : null, kLat = u => !cal ? 1 : u <= cal[0].u ? cal[0].k : u >= cal.at(-1).u ? cal.at(-1).k : (() => { for (let i = 1; i < cal.length; i++) if (u <= cal[i].u) { const A = cal[i - 1], B = cal[i], f = (u - A.u) / (B.u - A.u); return A.k + (B.k - A.k) * f; } })();
  const gg = {
    du, NU, VMAX, AY, AX, BX, cal,
    ayMax: u => at(AY, u) * kLat(u),                      // 最大横加速度（m/s²）
    axMax: (u, ay) => at2(AX, u, ay / kLat(u)),           // 横加速度 ay のときの最大加速度（空気抵抗・転がり抵抗を差し引いた正味）
    bxMax: (u, ay) => at2(BX, u, ay / kLat(u)),           // 同じく最大減速度（空気抵抗・転がり抵抗を含む正味、正の値）
  };
  // 2026-12-14：曲がりながらの加速・減速の限界も物理モデルで確かめて掛ける（combocal.js）。μ の使い方 1.0 の線図で測った倍率を
  //  どの muScale の線図にも使う。v.comboCal＝'off' で従来（楕円の式そのまま）
  if (opt.combo === false || S.veh.comboCal === 'off' || opt.cal === false) return gg;
  const ref = muScale === 1 ? gg : buildGGV(S, d, 1, { ...opt, combo: false });
  const cc = comboCal(S, ref, brkCap), ax0 = gg.axMax, bx0 = gg.bxMax, fr = (u, ay) => Math.abs(ay) / Math.max(gg.ayMax(u), 1e-3);
  // 'acc'＝加速だけ、'brk'＝減速だけ掛ける（どちらが効いているかを調べる用）
  const cm = S.veh.comboCal, uA = cm !== 'brk', uB = cm !== 'acc';
  return { ...gg, combo: cc, axMax: (u, ay) => ax0(u, ay) * (uA ? comboK(cc.a, u, fr(u, ay), true) : 1), bxMax: (u, ay) => bx0(u, ay) * (uB ? comboK(cc.b, u, fr(u, ay)) : 1) };
}

// 準定常の横の限界（物理モデル）。同じ SPEC では使い回す
const CAL = new Map();
//  refAy(u)：線図の横の限界（μ そのまま）。速度を保てない車（出力不足）もあるので、その時点の速度での比 ay/refAy(u) の最大を使う
// 2026-12-12：覚えておく鍵に muScale（限界 1.0・お手本 0.92）を入れた。以前は入っておらず、同じ車で お手本→限界 の順に走らせると限界でも
//  お手本の線図で測った補正を使い回していた（岡山の限界が走らせる順番で 0.1 s ほど変わった）
const latKey = (S, tag) => JSON.stringify([S.veh, S.comps.map(c => c.vis ? [c.m, c.x, c.y, c.z, c.cat] : 0), S.ice || 0, tag]);
// 先に別スレッドで済ませた試験の結果（js/prep.js、2026-12-23）。ここに無い車速はその場で計算するので、結果はどちらでも同じ
export const LAT_PRE = new Map();
export const latTestKey = (S, tag, V) => latKey(S, tag) + '|' + V;
// latCal がこれから行う試験の車速の一覧。覚えてあれば null
export function latTodo(S, VMAX, tag = 1) {
  if (CAL.has(latKey(S, tag))) return null;
  const L = []; for (const kmh of LAT_KMH) { const V = Math.min(kmh / 3.6, VMAX * .9); if (L.length && V <= L.at(-1) + 1) continue; L.push(V); } return L;
}
const LAT_KMH = [40, 90, 160];
// 車速 V での試験1回。最大の横G の比 best と、そのときの時刻 tb（＝舵角 °）
export function latTest(S, V, refAy) {
  const P = createVehicle(S, { esc: false }); place(P, 0, 0, 0, V);
  let best = 0, tb = 0, t = 0; const dt = .0005, dCap = latCap(S);   // 2026-12-12：20° より大きく切れる車は最大舵角まで
  while (t < dCap + 2) {
    const e = V - P.u, o = { thr: Math.max(0, Math.min(1, e * .8)), brk: e < -.3 ? Math.min(.3, -e * .2) : 0, delta: Math.min(t, dCap) * DEG };
    step(P, dt, o); t += dt;
    if (t > 1 && P.u > V * .7) { const k = Math.abs(P.ay) / Math.max(refAy(P.u), 1e-3); if (k > best) { best = k; tb = t; } }
    if (Math.abs(Math.atan2(P.vv, P.u)) > .3 || (best > .3 && t - tb > 2)) break;   // 横G が2秒増えなければ打ち切り
  }
  return { best, tb };
}
const latCap = S => S.veh.latCalSteer === 'old' ? 20 : Math.max(20, dcMax(S.veh) / DEG);
export function latCal(S, VMAX, refAy, tag = 1) {
  const key = latKey(S, tag);
  if (CAL.has(key)) return CAL.get(key).map(c => ({ ...c }));
  const out = [], dStop = dcMax(S.veh) / DEG, dCap = latCap(S);
  for (const kmh of LAT_KMH) {
    const V = Math.min(kmh / 3.6, VMAX * .9); if (out.length && V <= out.at(-1).u + 1) continue;
    const pk = key + '|' + V, { best, tb } = LAT_PRE.get(pk) || latTest(S, V, refAy); LAT_PRE.delete(pk);
    // 2026-12-12：横G が車の最大舵角に着いたところで最大になったときは、タイヤの限界ではなく
    //  切れ角の限界（40 km/h で小さい半径を回ろうとしたため）。実際のコーナーの半径とは関係ないので使わない（グリップの大きい F2004・GT3 で
    //  低速の横の限界が 4割・2割 低く出ていた）。v.latCalSteer＝'old' で従来
    if (S.veh.latCalSteer !== 'old' && best > .1 && Math.min(tb, dCap) >= dStop - .5) continue;
    if (best > .1) out.push({ u: V, k: Math.min(1.05, Math.max(.6, best)) });
  }
  if (CAL.size > 50) CAL.clear(); CAL.set(key, out);
  return out.map(c => ({ ...c }));
}
