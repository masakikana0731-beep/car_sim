// evsim の US勾配が vdyn より大きい原因を切り分ける：パラメーターを1つずつ vdyn 側に寄せて、定常円旋回（vdyn と同じハンドル入力）を再計算
// 使い方: node validation/sensitivity.mjs
import fs from 'fs';
import { defaults } from '../js/spec.js';
import { createVehicle, place, step, G } from '../js/physics.js';
import { TIR_REP } from '../js/tire_mf.js';
const V = JSON.parse(fs.readFileSync(new URL('./out/vdyn.json', import.meta.url), 'utf8')), ratio = V.steer_ratio, L = 2.575;
const interp = (t, T, Y) => { if (t <= T[0]) return Y[0]; if (t >= T.at(-1)) return Y.at(-1); let lo = 0, hi = T.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; T[m] <= t ? lo = m : hi = m; } return Y[lo] + (Y[hi] - Y[lo]) * (t - T[lo]) / (T[hi] - T[lo]); };
function fit(x, y) { const n = x.length, mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n; let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; } return sxy / sxx; }
function ramp(mod) {
  const S = defaults('gr86'); Object.assign(S.veh, mod); const d = V.tests.ramp.data, v0 = 80 / 3.6;
  const P = createVehicle(S, { esc: false, srate: 6 }); place(P, 0, 0, 0, v0); let I = 0, tp = null; const X = [], Y = [], R = [];
  while (P.t < d.t.at(-1)) {
    const dt = tp == null ? 0 : P.t - tp; tp = P.t; const e = v0 - P.u; I = Math.max(-2, Math.min(2, I + e * dt)); const c = .6 * e + .25 * I;
    const sw = interp(P.t, d.t, d.sw); step(P, .0005, { thr: Math.max(0, Math.min(1, c)), brk: 0, delta: sw / ratio });
    if (Math.abs(P.ay) > .3 && Math.abs(P.ay) <= 4) { X.push(P.ay / G); Y.push((sw / ratio - L * P.ay / P.u ** 2) * 180 / Math.PI); R.push(Math.abs(P.phi) * 180 / Math.PI); }
  }
  return { US: fit(X, Y), roll: fit(X, R) };
}
function stepYaw(mod) {
  const S = defaults('gr86'); Object.assign(S.veh, mod); const d = V.tests.step.data, v0 = 80 / 3.6;
  const P = createVehicle(S, { esc: false, srate: 6 }); place(P, 0, 0, 0, v0); let I = 0, tp = null, th = .2, acc = 0, n = 0;
  while (P.t < 5) { let thr; if (P.t < 1) { const dt = tp == null ? 0 : P.t - tp; tp = P.t; const e = v0 - P.u; I = Math.max(-2, Math.min(2, I + e * dt)); thr = th = Math.max(0, Math.min(1, .6 * e + .25 * I)); } else thr = th;
    step(P, .0005, { thr, brk: 0, delta: interp(P.t, d.t, d.sw) / ratio }); if (P.t > 4.5) { acc += P.r; n++; } }
  return acc / n * 180 / Math.PI;
}
// MF5.2（.tir）から、静的荷重でのコーナリングスティフネス：Kya = PKY1·FNOMIN·sin(2·atan(Fz/(PKY2·FNOMIN)))
const kya = Fz => 21 * 4000 * Math.sin(2 * Math.atan(Fz / (1.8 * 4000)));
const FzF = 1270 * .53 / 2 * 9.81, FzR = 1270 * .47 / 2 * 9.81, Cf = Math.round(kya(FzF)), Cr = Math.round(kya(FzR));
const cases = [
  ['evsim GR86（そのまま）', {}],
  ['① 操舵系のねじれ・横力コンプライアンスをなくす（2026-12-22：tp は残す。tp は車体のヨーにかかるタイヤのセルフアライニングトルクでもあり、vdyn にもある）', { Ks: 1e9, csF: 0, csR: 0 }],
  [`② コーナリングスティフネスを MF の値に（前 ${Cf}・後 ${Cr} N/rad）`, { Cf, Cr }],
  ['①＋②', { Ks: 1e9, csF: 0, csR: 0, Cf, Cr }],
  ['③ タイヤを vdyn と同じ .tir そのまま（MF 5.2、2026-12-09 追加）', { tir: TIR_REP }],
  ['①＋③', { Ks: 1e9, csF: 0, csR: 0, tir: TIR_REP }],
  ['④ ロールセンター高を vdyn と同じ前 50・後 100 mm に', { rchF: 50, rchR: 100 }],
  ['①＋③＋④', { Ks: 1e9, csF: 0, csR: 0, tir: TIR_REP, rchF: 50, rchR: 100 }],
  ['（旧①）＋③＋④：tp も 0（2026-12-16 までの切り分け。タイヤのアライニングトルクまで消していた）', { Ks: 1e9, csF: 0, csR: 0, tp: 0, mt: 0, tir: TIR_REP, rchF: 50, rchR: 100 }],
  ['①＋③＋④＋⑤ トレールを vdyn の静的荷重の値 26 mm（.tir の QDZ1×R0×Fz/FNOMIN）に', { Ks: 1e9, csF: 0, csR: 0, tp: 26, tir: TIR_REP, rchF: 50, rchR: 100 }],
  ['①＋③＋④＋⑤＋⑥ 空気抵抗のピッチなし（aeroPitch off、2026-12-22 以前）', { Ks: 1e9, csF: 0, csR: 0, tp: 26, tir: TIR_REP, rchF: 50, rchR: 100, aeroPitch: 'off' }],
  ['①＋③＋④＋⑤＋⑦ スタビを旧換算 368 N·m/°（2026-12-22 以前）', { Ks: 1e9, csF: 0, csR: 0, tp: 26, tir: TIR_REP, rchF: 50, rchR: 100, arb: 368 }],
];
const out = cases.map(([n, m]) => ({ n, ...ramp(m), yawStep: stepYaw(m) }));
for (const o of out) console.log(`${o.n}: US ${o.US.toFixed(2)} °/G・ロール ${o.roll.toFixed(2)} °/G・ステップの定常ヨーレート ${o.yawStep.toFixed(1)} °/s`);
fs.writeFileSync(new URL('./out/sensitivity.json', import.meta.url), JSON.stringify({ vdyn_US: V.tests.ramp.metrics.understeer_deg_per_g, cases: out }, null, 1));
