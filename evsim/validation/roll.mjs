// ロールの揺れ（ステップ操舵 80km/h・ハンドル40°）の切り分け（2026-12-10、提案書 A2）。使い方: node validation/roll.mjs
import fs from 'fs';
import { defaults } from '../js/spec.js';
import { createVehicle, place, step, G, DEG } from '../js/physics.js';
const V = JSON.parse(fs.readFileSync(new URL('./out/vdyn.json', import.meta.url),'utf8')), ratio = V.steer_ratio;
const interp = (t, T, Y) => { if (t <= T[0]) return Y[0]; if (t >= T.at(-1)) return Y.at(-1); let lo = 0, hi = T.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; T[m] <= t ? lo = m : hi = m; } return Y[lo] + (Y[hi] - Y[lo]) * (t - T[lo]) / (T[hi] - T[lo]); };
function stepRoll(mod) {
  const S = defaults('gr86'); Object.assign(S.veh, mod.veh || {});
  const d = V.tests.step.data, v0 = 80/3.6; const P = createVehicle(S, { esc: false, srate: 6 }); if (mod.P) mod.P(P); place(P, 0, 0, 0, v0);
  let I=0, tPrev=null, thrHeld=null; const T=[], R=[], AY=[];
  const hold = () => { const dt = tPrev == null ? 0 : P.t - tPrev; tPrev = P.t; const e = v0 - P.u; I = Math.max(-2, Math.min(2, I + e * dt)); const c = .6 * e + .25 * I; return { thr: Math.max(0, Math.min(1, c)), brk: 0 }; };
  let n=0; while (P.t < 4) { const sw = interp(P.t, d.t, d.sw); let o; if (P.t < 1) { o = hold(); thrHeld = o.thr; } else o = { thr: thrHeld ?? .2, brk: 0 }; o.delta = sw / ratio; step(P, .0005, o); if (++n % 10 === 0) { T.push(P.t); R.push(P.phi/DEG); AY.push(P.ay/G); } }
  const ss = interp(3.5, T, R), pk = Math.max(...R), tp = T[R.indexOf(pk)];
  return { ss, os: (pk/ss-1)*100, tp: tp-1, rms: Math.sqrt(T.reduce((a,t,i)=>a+(R[i]-interp(t,d.t,d.phi.map(x=>x*180/Math.PI)))**2,0)/T.length) };
}
const vd = V.tests.step.data, vr = vd.phi.map(x=>x*180/Math.PI), vss = interp(3.5, vd.t, vr), vpk = Math.max(...vr);
console.log('vdyn: ss', vss.toFixed(2), 'os%', ((vpk/vss-1)*100).toFixed(1), 'tpk', (vd.t[vr.indexOf(vpk)]-1).toFixed(2));
const IxV = P => { P.Ix = 420 + P.ms * P.hp * P.hp; P.IxF = P.Ix * P.pf; P.IxR = P.Ix * (1 - P.pf); };
const IxS = P => { const k = 1 - P.ms / P.m; P.Ix = 420 + k * P.ms * P.hp * P.hp; P.IxF = P.Ix * P.pf; P.IxR = P.Ix * (1 - P.pf); };
const cases = [
 ['① 従来（平行軸を全部、二重に数える）', { veh: { rollI: 'axis' } }],
 ['② 修正（平行軸×(1−ms/m)）＝新しい既定', {}],
 ['③ ②＋vdyn と同じダンパー（縮み1900・伸び2900・折れ点）', { veh: { dmpR: 1.53, dmpK: .1, dmpH: .4, zeta: .3 * 2400 / 1894 } }],
 ['④ ③＋ばね上のロール慣性を vdyn と同じ 420', { veh: { dmpR: 1.53, dmpK: .1, dmpH: .4, zeta: .3 * 2400 / 1894 }, P: IxS }],
];
const out=[]; for (const [n, m] of cases) { const r = stepRoll(m); out.push({n, ...r}); console.log(n.padEnd(40), 'ss', r.ss.toFixed(2), 'os%', r.os.toFixed(1), 'tpk', r.tp.toFixed(2), 'rms', r.rms.toFixed(3)); }
fs.writeFileSync(new URL('./out/roll.json', import.meta.url), JSON.stringify({vdyn:{ss:vss,os:(vpk/vss-1)*100}, cases:out}));
