// evsim（js/physics.js、15自由度）で、vdyn と同じ入力の試験を走らせる。
// 使い方: node validation/run_evsim.mjs [validation/out/vdyn.json] [validation/out/evsim.json]
// ハンドル角は vdyn が記録した値をそのまま再生（開ループ）。舵角＝ハンドル角÷ステアリング比（13.5）。
// 速度保持は vdyn と同じ PI（kp 0.6・ki 0.25、ブレーキ側 0.15）。ブレーキは vdyn の全制動トルク 6500 N·m をタイヤ半径で力に換算。
import fs from 'fs';
import { fileURLToPath } from 'url';
import { defaults } from '../js/spec.js';
import { createVehicle, place, step, G, DEG } from '../js/physics.js';
const inp = process.argv[2] || fileURLToPath(new URL('./out/vdyn.json', import.meta.url)), outp = process.argv[3] || fileURLToPath(new URL('./out/evsim.json', import.meta.url));
const V = JSON.parse(fs.readFileSync(inp, 'utf8')), ratio = V.steer_ratio;
const S = defaults('gr86'), DT = .0005;
const interp = (t, T, Y) => { if (t <= T[0]) return Y[0]; if (t >= T.at(-1)) return Y.at(-1); let lo = 0, hi = T.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; T[m] <= t ? lo = m : hi = m; } return Y[lo] + (Y[hi] - Y[lo]) * (t - T[lo]) / (T[hi] - T[lo]); };
function run(name, mode) {
  const d = V.tests[name].data, v0 = V.tests[name].speed_kmh / 3.6, tEnd = mode === 'brake' ? 10 : d.t.at(-1);
  const P = createVehicle(S, { esc: false, srate: 6 }); place(P, 0, 0, 0, v0);
  const Fbrk = V.brake_torque / P.R / (P.m * G);   // ペダル1.0 のときの brk（全制動力÷車重）
  let I = 0, tPrev = null, thrHeld = null; const rec = { t: [], sw: [], u: [], v: [], r: [], ay: [], ax: [], phi: [], theta: [], X: [], Y: [], Fz: [], delta: [] };
  const hold = () => { const dt = tPrev == null ? 0 : P.t - tPrev; tPrev = P.t; const e = v0 - P.u; I = Math.max(-2, Math.min(2, I + e * dt)); const c = .6 * e + .25 * I; return { thr: Math.max(0, Math.min(1, c)), brk: Math.max(0, Math.min(1, -c * .15)) * Fbrk }; };
  let n = 0;
  while (P.t < tEnd - 1e-9) {
    const sw = interp(P.t, d.t, d.sw); let o;
    if (mode === 'brake') o = { thr: 0, brk: P.t > .5 ? Fbrk : 0, delta: 0 };
    else if (mode === 'step') { if (P.t < 1.0) { o = hold(); thrHeld = o.thr; } else o = { thr: thrHeld ?? .2, brk: 0 }; o.delta = sw / ratio; }
    else { o = hold(); o.delta = sw / ratio; }
    step(P, DT, o); n++;
    if (n % 10 === 0) {
      rec.t.push(+P.t.toFixed(4)); rec.sw.push(sw); rec.u.push(P.u); rec.v.push(P.vv); rec.r.push(P.r); rec.ay.push(P.ay); rec.ax.push(P.ax); rec.phi.push(P.phi); rec.theta.push(P.th);
      rec.X.push(P.x); rec.Y.push(P.y); rec.Fz.push(P.Fz.map(f => +f.toFixed(1))); rec.delta.push(P.delta);
      if (mode === 'brake' && P.u < 1) break;
    }
  }
  return { data: rec };
}
const out = { vehicle: 'evsim GR86 preset', tests: { ramp: run('ramp', 'ramp'), step: run('step', 'step'), dlc: run('dlc', 'dlc'), brake: run('brake', 'brake') } };
fs.mkdirSync(fileURLToPath(new URL('./out/', import.meta.url)), { recursive: true });
fs.writeFileSync(outp, JSON.stringify(out)); console.log('saved', outp);
