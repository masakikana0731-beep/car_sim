// 走行中の電力マップ（提案書 C1、2026-12-09）：軸の駆動力と車速 → 電池端子の電力（DC）
// これまでの「機械出力 ÷ 効率 etaM（一定）」の代わりに、インバーター評価と同じ evinv のモデル（lt_engine.js）で
// モーター（dq：MTPA・弱め界磁、銅損・鉄損）＋インバーター（素子の導通・スイッチング損失）を計算した表を引く。
// 仮定（推定）：
//  - 大きさの換算はインバーター評価（inverter.js）と同じ「代表モーターを k 台並べる」。減速比・タイヤ半径・ギア効率も evinv の値
//  - 素子の温度は一定（TJ）。電池の電圧は公称（SOC による変化はこの表には入れない）
//  - 素子は v.dev（'SiC' か 'IGBT'）。なければ etaM が 0.9 未満なら IGBT、それ以外は SiC
import { LT } from './lt_engine.js';
import { INV_DATA } from './invdata.js';
import { motorQ } from './inverter.js';
import { axleMc } from './motorfit.js';
const TJ = 80, NV = 64, NF = 81, CACHE = new Map();

export function emapDevice(v) { return v.dev || ((v.etaM ?? .9) < .9 ? 'IGBT' : 'SiC'); }
// 軸ごとの表。key＝モーター定数・素子・軸の大きさ
//  tj・vk・nv・nf（2027-01-01）：素子の温度・電池電圧の倍率・表の細かさ。PC の計算（pc/loss3d.py）に渡す表を作るときだけ変える。既定は前と同じ
function axleMap(Q, ref, k, dev, Fmax, vmax, tj = TJ, vk = 1, nv = NV, nf = NF) {
  const key = JSON.stringify([Q.pp, Q.psi, Q.ld, Q.lq, Q.rs, Q.imax, Q.ocv_nom, Q.lqs, Q.tmag, dev, k.toFixed(4), Math.round(Fmax), Math.round(vmax), tj, vk, nv, nf]);
  if (CACHE.has(key)) return CACHE.get(key);
  const dv = LT.deviceOf(dev, Q, INV_DATA), fsw = Q.fsw * 1e3, pw = new Float64Array(72), pd = new Float64Array(72), Vdc = Q.ocv_nom * vk;
  const rw = Q.rw, Gr = Q.gear, eta = Q.geff, dV = vmax / (nv - 1), dF = 2 * Fmax / (nf - 1), P = new Float64Array(nv * nf), Li = new Float64Array(nv * nf), Lm = new Float64Array(nv * nf);
  for (let a = 0; a < nv; a++) for (let b = 0; b < nf; b++) {
    const vv = a * dV, F = (-Fmax + b * dF) / k;   // 1台ぶんの駆動力
    const T = F >= 0 ? F * rw / (Gr * eta) : F * rw * eta / Gr, wm = vv / rw * Gr, op = LT.motorOp(Q, T, wm, Vdc);
    const [ps, pdd] = LT.lossAt(dv, fsw, op.I, Math.min(op.M, Q.mmax), op.phi, Vdc, tj, tj, pw, pd);
    P[a * nf + b] = k * (op.Pac + 6 * (ps + pdd));   // 電池端子の電力（軸ぜんぶ、W）
    Li[a * nf + b] = k * 6 * (ps + pdd); Lm[a * nf + b] = k * Math.max(0, op.Pac - T * wm);   // 損失（W）：インバーター、モーター（熱の計算に使う、C3）
  }
  const m = { P, Li, Lm, dV, dF, Fmax, vmax };
  CACHE.set(key, m); return m;
}
// 車の表：軸ごとに {k, map}。エンジン車・駆動軸なしは null
export function buildEmap(S, drv, R, ...grid) {
  const v = S.veh; if (v.pt === 'ice') return null;
  const dev = emapDevice(v), vmax = Math.max(20, v.vmax / 3.6 * 1.05);
  const ax = [[v.pF, v.tqF], [v.pR, v.tqR]].map(([p, tq], i) => {
    if (!(p > 0) && !(tq > 0) && !drv[i]) return null;
    const { Q, ref } = motorQ(axleMc(v, i, drv)), fref = ref.T * Q.gear * Q.geff;   // C2：軸ごとに公表値から逆算したモーター（v.mc を選んだときはそれ）
    // 回生だけの軸（Formula E の前など）もあるので、回生で受け持つ電力（ブレーキ配分で按分、2026-12-10）でも大きさを決める
    const bF = v.bF ?? .65, sh = drv[i] ? (i ? 1 - bF : bF) / ((drv[0] ? bF : 0) + (drv[1] ? 1 - bF : 0) || 1) : 0;
    const k = Math.max((p || 0) / ref.P, (tq || 0) / fref, sh * (v.rgP || 0) / ref.P, .05);
    // 表の駆動力の範囲：駆動の最大（トルク上限）と回生の最大（回生電力の上限を低速で使う力）の大きいほう、余裕 1.3 倍
    const Fmax = 1.3 * Math.max((tq || 0) / R, (v.rgP || 0) * 1000 / 3, 2000);
    return { k, map: axleMap(Q, ref, k, dev, Fmax, vmax, ...grid) };
  });
  return { dev, ax };
}
// 双一次補間。範囲の外は端の値（駆動力は端で直線に延ばす）
export function emapPower(m, F, vv) {
  const x = Math.min(Math.max(vv / m.dV, 0), (NV - 1) - 1e-9), a = Math.floor(x), fa = x - a;
  const yy = (F + m.Fmax) / m.dF, y = Math.min(Math.max(yy, 0), (NF - 1) - 1e-9), b = Math.floor(y), fb = y - b, P = m.P, i = a * NF + b;
  const p0 = P[i] * (1 - fb) + P[i + 1] * fb, p1 = P[i + NF] * (1 - fb) + P[i + NF + 1] * fb;
  let p = p0 * (1 - fa) + p1 * fa;
  if (yy > NF - 1 || yy < 0) { const s = ((P[i + 1] - P[i]) * (1 - fa) + (P[i + NF + 1] - P[i + NF]) * fa) / m.dF; p += s * (yy < 0 ? yy * m.dF : (yy - (NF - 1)) * m.dF); }
  return p;
}
// 損失（W）：[インバーター, モーター]。範囲の外は端の値（熱の計算用、2026-12-10 C3）
export function emapLoss(m, F, vv, out) {
  const x = Math.min(Math.max(vv / m.dV, 0), (NV - 1) - 1e-9), a = Math.floor(x), fa = x - a;
  const y = Math.min(Math.max((F + m.Fmax) / m.dF, 0), (NF - 1) - 1e-9), b = Math.floor(y), fb = y - b, i = a * NF + b;
  const g = A => (A[i] * (1 - fb) + A[i + 1] * fb) * (1 - fa) + (A[i + NF] * (1 - fb) + A[i + NF + 1] * fb) * fa;
  out[0] = g(m.Li); out[1] = g(m.Lm); return out;
}
