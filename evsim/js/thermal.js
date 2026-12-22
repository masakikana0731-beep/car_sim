// 走行中の熱と出力制限（2026-12-10、提案書 C3）。値はすべて推定（実車の温度ログで合わせる前提）
//  節点：軸ごとのインバーター素子 Tj・モーター巻線 Tw、共通の冷却水 Tc、電池 Tb。外気 Ta（v.airT、既定 25 ℃）
//  損失：インバーター・モーターは電力マップ（emap.js、evinv のモデル）から、電池は内部抵抗の発熱
//  大きさ：代表モーター（約180 kW）1台あたりの値を、軸の台数 k で掛ける（熱容量×k、熱抵抗÷k）
//  出力制限：Tj 150→175 ℃、巻線 160→180 ℃ で軸のトルクを 100→30% に、電池 50→60 ℃ で両軸の出力を 100→30% に（直線）
import { emapLoss } from './emap.js';
export const TH = {
  Rj: .02, Cj: 250,            // 素子→冷却水 K/W、J/K（1台あたり。τ≈5 s）
  Rw: .012, Cw: 5000,          // 巻線→冷却水（τ≈60 s）
  Cc: 20000, UA0: 50, UAv: 8,  // 冷却水の熱容量、ラジエーター UA＝UA0＋UAv·車速（W/K、1台あたり。40 m/s で約 370 W/K）
  cb: 1000, kgPerKwh: 6.5, UAb: 300, Qb: 80, Tbt: 25,   // 電池：比熱 J/kgK、kg/kWh、冷却（チラー）UA W/K・上限 W/kWh・目標温度 ℃
  lim: { j: [150, 175], w: [160, 180], b: [50, 60] }, floor: .3,
};
const fd = (T, [a, b]) => Math.min(1, Math.max(TH.floor, 1 - (1 - TH.floor) * (T - a) / (b - a)));
export function createThermal(P) {
  const v = P.v; if (!P.emap || v.therm === 'off') return null;
  const ks = P.emap.ax.map(a => a ? a.k : 0), Ta = v.airT ?? 25, Tc0 = v.Tc0 ?? 40;
  return { ks, Ta, Tj: [Tc0, Tc0], Tw: [v.Tw0 ?? Tc0 + 20, v.Tw0 ?? Tc0 + 20], Tc: Tc0, Tb: v.Tb0 ?? 30, Cb: TH.cb * TH.kgPerKwh * (P.bat?.kwh || 60),
    der: [1, 1], derB: 1, max: { Tj: Tc0, Tw: Tc0 + 20, Tc: Tc0, Tb: v.Tb0 ?? 30 }, minDer: 1, L: [0, 0] };
}
const _l = [0, 0];
export function thermalStep(P, dt) {
  const H = P.therm; if (!H) return;
  let qc = 0;
  for (let j = 0; j < 2; j++) {
    const k = H.ks[j]; if (!k) continue;
    const wA = j ? (P.w[2] + P.w[3]) / 2 : (P.w[0] + P.w[1]) / 2;
    emapLoss(P.emap.ax[j].map, P.TdAx[j] / P.R / (P.grK ?? 1), Math.abs(wA) * P.R * (P.grK ?? 1), _l);
    const qj = (H.Tj[j] - H.Tc) / (TH.Rj / k), qw = (H.Tw[j] - H.Tc) / (TH.Rw / k);
    H.Tj[j] += (_l[0] - qj) / (TH.Cj * k) * dt; H.Tw[j] += (_l[1] - qw) / (TH.Cw * k) * dt; qc += qj + qw; H.L[j] = _l[0] + _l[1];
    H.der[j] = Math.min(fd(H.Tj[j], TH.lim.j), fd(H.Tw[j], TH.lim.w));
    H.max.Tj = Math.max(H.max.Tj, H.Tj[j]); H.max.Tw = Math.max(H.max.Tw, H.Tw[j]);
  }
  const K = H.ks[0] + H.ks[1], UA = (TH.UA0 + TH.UAv * P.u) * K;
  H.Tc += (qc - UA * (H.Tc - H.Ta)) / (TH.Cc * K) * dt;
  const I = P.bat.I ?? (P.Pel || 0) / P.bat.V, qb = I * I * P.bat.R;   // P.bat.I：ext.js の SOC モデルの電流（あれば）
  const qbc = Math.min(TH.UAb * Math.max(0, H.Tb - TH.Tbt), TH.Qb * (P.bat.kwh || 60));   // 電池の冷却（チラー）
  H.Tb += (qb - qbc) / H.Cb * dt;
  H.derB = fd(H.Tb, TH.lim.b);
  H.max.Tc = Math.max(H.max.Tc, H.Tc); H.max.Tb = Math.max(H.max.Tb, H.Tb);
  H.minDer = Math.min(H.minDer, H.der[0] * H.derB, H.der[1] * H.derB);
}
