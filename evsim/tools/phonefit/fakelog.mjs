#!/usr/bin/env node
// 作り物の実走ログを作る（phonefit.mjs の動作確認用。2026-12-11 追加）
// シムで「本当の答え」（μの倍率・運転の余裕）を決めて数周走らせ、スマホの GPS と加速度センサーが記録しそうな形に崩して CSV にする。
//  node tools/phonefit/fakelog.mjs --car nvan --course oka_lim --fr 0.92 --margin 0.88 --laps 4 --gps 10 --imu 50 -o fake.csv
//  主な値：--spread 周ごとの余裕のばらつき（標準偏差、既定 0.02）  --gpsNoise 位置のゆっくりしたずれ m（既定 0.7）
//          --roll 横G 1G あたりの車体ロール°（既定 4、加速度センサーの横G が数%大きく出る原因）  --imu 0 で加速度なし
//          --format sensor（端末のままの3軸 m/s²）| racechrono（車の向きの G を GPS と同じ行に）| tab5（Tab5 ロガー、TAB5_LOG.md）  --seed 乱数の種
//          --noObd（tab5 で OBD なし）  --brakeAmp ブレーキ試験の踏み方（既定 1.5 = いっぱいに踏んで ABS が効く。1 は 1 G ぶんの踏み方）
import fs from 'fs';
import { runAll } from '../evsim_cli.mjs';
import { COURSES } from '../../js/track.js';
import { G, fromXY, geoOf } from './lib.mjs';
import { writeTab5 } from './tab5fake.mjs';

const args = process.argv.slice(2), f = {};
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === '-o') f.o = args[++i]; else if (a.startsWith('--')) f[a.slice(2)] = (i + 1 < args.length && !args[i + 1].startsWith('-')) ? args[++i] : true; }
const car = f.car || 'nvan', course = f.course || 'oka_lim', fr = +(f.fr ?? .92), margin = +(f.margin ?? .88), spread = +(f.spread ?? .02), nl = +(f.laps ?? 4);
const gpsHz = +(f.gps ?? 10), imuHz = +(f.imu ?? 50), gpsNoise = +(f.gpsNoise ?? .7), rollG = +(f.roll ?? 4), pitchG = +(f.pitch ?? 1.5), fmt = f.format || 'sensor';
let seed = +(f.seed ?? 1); const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, randn = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const C = COURSES.find(c => c.id === course); if (!C) throw new Error('コースがありません：' + course);
const geo = geoOf(C.track);
const muls = Array.from({ length: nl }, (_, k) => +(margin + spread * randn()).toFixed(4));
const R = await runAll({ runs: muls.map((m, k) => ({ id: 'lap' + k, car, course, set: { 'veh.fr*': fr, 'opt.planMul': m }, trace: imuHz > 0 ? 1 / Math.max(imuHz, gpsHz) : 1 / gpsHz })) }, { workers: Math.min(4, nl) });
// 周をつなげる
const rows = []; let tOff = 0;
for (const r of R.runs) {
  if (!r.ok) throw new Error(r.err); const c = r.trace.cols, I = k => c.indexOf(k);
  const m = r.trace.rows.filter(x => x[I('meas')]); const t0 = m[0][I('t')];
  for (const x of m) rows.push({ t: tOff + x[I('t')] - t0, x: x[I('x')], y: x[I('y')], v: x[I('v')] / 3.6, ax: x[I('ax')], ay: x[I('ay')], z: x[I('z')], gear: x[I('gear')], thr: x[I('thr')] });
  tOff = rows.at(-1).t + (m[1][I('t')] - m[0][I('t')]);
}
// 最後に「まっすぐの急ブレーキ」を1回（--brakeTest 速度 km/h、0 でなし）。最後の周の終わりの向きのまま、2 秒あけてつなぐ
const bt = +(f.brakeTest ?? 100), marks = [];
if (bt > 0) {
  const o = await runAll({ runs: [{ car, man: 'brake', opt: { amp: +(f.brakeAmp ?? 1.5), v: bt }, set: { 'veh.fr*': fr }, trace: .05, tmax: 6 }] }, { workers: 1 }), r = o.runs[0]; if (!r.ok) throw new Error(r.err);
  const c = r.trace.cols, I = k => c.indexOf(k), e = rows.at(-1), p = rows.at(-3), h = Math.atan2(e.y - p.y, e.x - p.x), t1 = e.t + 2;
  for (const x of r.trace.rows) { const fx = x[I('x')], fy = x[I('y')]; rows.push({ t: t1 + x[I('t')], x: e.x + fx * Math.cos(h) - fy * Math.sin(h), y: e.y + fx * Math.sin(h) + fy * Math.cos(h), v: x[I('v')] / 3.6, ax: x[I('ax')], ay: x[I('ay')], z: e.z, gear: x[I('gear')], thr: x[I('thr')] }); if (x[I('v')] < .5) break; }
  marks.push({ t: t1, m: 'brake' });
}
// Tab5 ロガーの形式（tab5log/1）：GPS・加速度＋角速度 100 Hz・OBD・気温気圧を 1 つのファイルに
if (fmt === 'tab5') {
  const ex = await runAll({ runs: [{ car, man: 'brake', norun: true, exportS: true }] }, { workers: 1 }), S = ex.runs[0].S;
  const txt = writeTab5(rows, { geo, gpsHz, imuHz: f.imu != null ? imuHz : 100, rnd, randn, gears: S.ice?.gears, final: S.ice?.final, R: S.veh.tr / 1000, idle: S.ice?.idle, gpsNoise, env: { baro: 1008, tair: 12, rh: 60 }, marks, car, obd: !f.noObd });
  fs.writeFileSync(f.o || 'fake.csv', txt);
  console.log(JSON.stringify({ file: f.o || 'fake.csv', format: 'tab5log/1', truth: { 'veh.fr*': fr, planMul: muls }, laps: R.runs.map(r => r.res.lap), gpsHz, imuHz: f.imu != null ? imuHz : 100, rows: txt.split('\n').length - 4 }));
  process.exit(0);
}
// 端末の向き（ホルダーに立てた想定）：ヨー 80°、ピッチ 65°、ロール 5°
const D = Math.PI / 180, rz = a => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]], ry = a => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]], rx = a => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
const mm = (A, B) => A.map((r, i) => B[0].map((_, j) => r.reduce((s, _, k) => s + A[i][k] * B[k][j], 0)));
const Rp = mm(mm(rz(80 * D), ry(65 * D)), rx(5 * D)), RpT = Rp[0].map((_, j) => Rp.map(r => r[j]));
const bias = [.2, -.15, .1];
// GPS のゆっくりしたずれ（時定数 4 s）＋小さな白いゆれ
let ex = 0, ey = 0; const tau = 4;
const out = []; let nextG = 0, nextI = 0;
const hdr = fmt === 'racechrono'
  ? ['Time (s)', 'Latitude', 'Longitude', 'Speed (m/s)', 'Altitude (m)', 'Lateral acceleration (G)', 'Longitudinal acceleration (G)']
  : ['time', 'latitude', 'longitude', 'speed', 'altitude', 'accX', 'accY', 'accZ'];
out.push(hdr.join(','));
let lastT = 0;
for (const r of rows) {
  const isG = r.t >= nextG - 1e-9, isI = imuHz > 0 && r.t >= nextI - 1e-9; if (!isG && !isI) continue;
  const dtg = r.t - lastT; lastT = r.t; const a = Math.exp(-dtg / tau); ex = a * ex + Math.sqrt(1 - a * a) * gpsNoise * randn(); ey = a * ey + Math.sqrt(1 - a * a) * gpsNoise * randn();
  let gpsCols = ['', '', '', ''];
  if (isG) { nextG += 1 / gpsHz; const [la, lo] = fromXY(geo, r.x + ex + .15 * randn(), r.y + ey + .15 * randn()); gpsCols = [la.toFixed(8), lo.toFixed(8), Math.max(0, r.v + .08 * randn()).toFixed(3), (r.z + 2 * randn()).toFixed(1)]; }
  if (fmt === 'racechrono') { if (!isG) continue; out.push([r.t.toFixed(3), ...gpsCols, (r.ay * (1 + rollG * D) + .03 * randn()).toFixed(4), (r.ax + .03 * randn()).toFixed(4)].join(',')); continue; }
  let acc = ['', '', ''];
  if (isI) {
    nextI += 1 / imuHz;
    const ph = rollG * r.ay * D, th = pitchG * r.ax * D;   // 外へロール・ブレーキで前のめり（センサーの軸が傾いて重力が混ざる）
    const fb = [r.ax * G - G * Math.sin(-th), r.ay * G + G * Math.sin(ph), G * Math.cos(ph) * Math.cos(th)];
    const fp = RpT.map(row => row[0] * fb[0] + row[1] * fb[1] + row[2] * fb[2]);
    acc = fp.map((v, j) => (v + bias[j] + .35 * randn()).toFixed(4));   // 0.035 G ほどの振動・ノイズ
  }
  out.push([r.t.toFixed(3), ...gpsCols, ...acc].join(','));
}
fs.writeFileSync(f.o || 'fake.csv', out.join('\n') + '\n');
const laps = R.runs.map(r => r.res.lap);
console.log(JSON.stringify({ file: f.o || 'fake.csv', truth: { 'veh.fr*': fr, planMul: muls }, laps, gpsHz, imuHz, rows: out.length - 1 }));
