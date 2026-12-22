#!/usr/bin/env node
// 作り物の「ニュートラル惰行（コーストダウン）」のログを Tab5 の形式で作る（coastfit.mjs の動作確認用。2026-12-16 追加）
// まっすぐな道を往復して、100 km/h ほどからギアをニュートラルにして 30 km/h まで惰行する。坂と風を入れて、往復で消えるかを見る
//  node tools/phonefit/fakecoast.mjs --car nvan --crr 0.012 --cda 0.80 --pairs 3 --grade 0.4 --wind 2 -o coast.csv
//  --grade 行きの上り坂 %（帰りは下り）  --wind 行きの向かい風 m/s  --mass 本当の重さ kg（既定はシムの車の重さ）
//  --gps 10  --v0 100  --v1 30  --baro 1008 --tair 12 --rh 60  --seed 1  --noVd（GPS の上下の速さを書かない）
//  --oneway（片道だけ）  --noMarks（印なし）  --noEnv（気圧・気温なし）  --noObd（OBD なし）
import fs from 'fs';
import { runAll } from '../evsim_cli.mjs';
import { massProps } from '../../js/mass.js';
import { COURSES } from '../../js/track.js';
import { G, geoOf } from './lib.mjs';
import { writeTab5 } from './tab5fake.mjs';
import { qHalfOf } from './tab5.mjs';

const args = process.argv.slice(2), f = {};
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '-o') f.o = args[++i]; else if (a.startsWith('--')) f[a.slice(2)] = (i + 1 < args.length && !args[i + 1].startsWith('-')) ? args[++i] : true; }
const car = f.car || 'nvan', crr = +(f.crr ?? .012), CdA = +(f.cda ?? .80), pairs = +(f.pairs ?? 3), grade = +(f.grade ?? .4) / 100, wind = +(f.wind ?? 2);
const v0 = +(f.v0 ?? 100) / 3.6, v1 = +(f.v1 ?? 30) / 3.6, gpsHz = +(f.gps ?? 10), env = { baro: +(f.baro ?? 1008), tair: +(f.tair ?? 12), rh: +(f.rh ?? 60) };
let seed = +(f.seed ?? 1); const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, randn = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const ex = await runAll({ runs: [{ car, man: 'brake', norun: true, exportS: true }] }, { workers: 1 }), S = ex.runs[0].S, v = S.veh;
const m = +(f.mass ?? massProps(S).m), R = v.tr / 1000, mEff = m + 4 * (v.It || 0) / (R * R), crrV = v.crrV || 0, qh = qHalfOf(env.baro, env.tair, env.rh);
const geo = geoOf(COURSES.find(c => c.id === 'oka_lim').track);

const rows = [], marks = []; let t = 0, x = 0;
const y0 = 5000;   // コースから 5 km 北のまっすぐな道（作り物）
for (let k = 0; k < (f.oneway ? 1 : 2) * pairs; k++) {
  const dir = f.oneway || k % 2 === 0 ? 1 : -1, sinG = dir * grade, w = dir * wind;   // 行き：上り・向かい風、帰り：下り・追い風
  const z = xx => grade * xx;
  let u = v0, dt = .01;
  // 一定速で 4 秒（5 速、アクセル少し）
  for (let s = 0; s < 4; s += dt) { rows.push({ t, x, y: y0, v: u, ax: sinG, ay: 0, z: z(x), gear: 5, thr: .35, yaw: 0 }); t += dt; x += dir * u * dt; }
  marks.push({ t, m: 'coast' });
  // ニュートラルで惰行
  const tc0 = t;
  while (u > v1 && t - tc0 < 180) {   // 下り坂で速度が落ちきらないときは 180 秒で打ち切る
    const ua = Math.max(0, u + w), F = qh * CdA * ua * ua + (crr + crrV * u) * m * G + m * G * sinG, a = -F / mEff;
    rows.push({ t, x, y: y0, v: u, ax: (a + G * sinG) / G, ay: 0, z: z(x), gear: 0, thr: 0, yaw: 0 });
    u += a * dt; x += dir * u * dt; t += dt;
  }
  marks.push({ t, m: 'coast_end' });
  // ゆっくり止まって、向きを変える（記録の切れ目）
  for (; u > 0; u -= .15 * G * dt) { rows.push({ t, x, y: y0, v: u, ax: -.15 + sinG, ay: 0, z: z(x), gear: 2, thr: 0, yaw: 0 }); t += dt; x += dir * u * dt; }
  t += 30;
}
const txt = writeTab5(rows, { geo, gpsHz, imuHz: 50, rnd, randn, gears: S.ice?.gears, final: S.ice?.final, R, idle: S.ice?.idle, gpsNoise: .5, env: f.noEnv ? null : env, marks: f.noMarks ? [] : marks, obd: !f.noObd, car, note: 'fake_coast' });
const out = f.noVd ? txt.split('\n').map((l, i) => { if (i < 2 || !l) return l; const c = l.split(','); if (i === 2) return l; c[7] = ''; return c.join(','); }).join('\n') : txt;
fs.writeFileSync(f.o || 'coast.csv', out);
console.log(JSON.stringify({ file: f.o || 'coast.csv', truth: { 'veh.crr': crr, 'veh.CdA': CdA, crrV, mass: m, mEff: +mEff.toFixed(1), qh: +qh.toFixed(4), grade: grade * 100, wind }, runs: (f.oneway ? 1 : 2) * pairs }));
