#!/usr/bin/env node
// 実走ログから、タイヤの μ（veh.fr の倍率）と運転の余裕（opt.planMul）を合わせる（2026-12-11 追加）
//  node tools/phonefit/phonefit.mjs <車> <コース> <ログ.csv|gpx> [ほかのログ…] [--src auto|imu|car|gps] [--json 結果.json] [--set '{"veh.xx":1}']
//  例）node tools/phonefit/phonefit.mjs nvan oka_lim racechrono_session.csv --json fit.json
//      node tools/phonefit/phonefit.mjs nvan oka_lim Location.csv Accelerometer.csv   （Sensor Logger のように別ファイルでもよい）
//  列名が自動で見つからないとき：--cols '{"t":"Time (s)","lat":"Latitude","lon":"Longitude","v":"Speed (km/h)","ay":"Lateral acc (G)","ax":"Longitudinal acc (G)"}'
//
// 手順（README.md にくわしく）
//  1. ログをコースに重ねて周に分ける。加速度は「端末の3軸 → 車の向き」に回して倍率も合わせる（GPS の G と比べる）
//  2. シムの限界の走り（planMul=1）から、コーナーとまっすぐのブレーキの場所を決める
//  3. μ：まっすぐの強いブレーキ（ABS が効いている間）の減速度を GPS の速度の傾きで測り、同じ速さから止まるシムと比べる。
//     シムを μ を変えて走らせ直し、比が 1 になるまでくり返す。まっすぐ止まった記録がなければコーナーから「少なくともこれ以上」の値だけ出す
//  4. 運転の余裕：合わせた μ のシムで planMul を変えて、限界近くのコーナーの最低速度の2乗の比（中央値）が合うまでくり返す（--cornerBy ay で横G の山）
//  5. 確かめ：合わせた値のシムのラップ・速度の差。コーナーやブレーキを選び直す（ブートストラップ）で 90% の幅を出す
//  ほかの値：--brakeAmp 1.5（シムのブレーキ試験の踏み方）  --brakeMaxV 130（これより速い止まりはブレーキ試験に使わない）  --noGrade（坂の補正をしない）  --quiet
import fs from 'fs';
import path from 'path';
import { runAll } from '../evsim_cli.mjs';
import { COURSES } from '../../js/track.js';
import { isTab5, parseTab5, estLag } from './tab5.mjs';
import { parseLog, mergeLogs, mapToCourse, alignImu, gpsAccel, gpsWindow, rateOf, findZones, zonePeaks, simThroughChain, brakeEvents, gradeFix, speedSlope, median, quant, smoothT } from './lib.mjs';

const args = process.argv.slice(2), flags = {}, pos = [];
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a.startsWith('--')) { const k = a.slice(2); flags[k] = (i + 1 < args.length && !args[i + 1].startsWith('--')) ? args[++i] : true; } else pos.push(a); }
const [car, course, ...files] = pos;
if (!car || !course || !files.length) { console.error('使い方: node tools/phonefit/phonefit.mjs <車> <コース> <ログ…> [--src auto|imu|car|gps] [--json out.json]'); process.exit(2); }
const SET = flags.set ? JSON.parse(flags.set) : {}, F = (x, d = 3) => x == null || !Number.isFinite(x) ? '—' : x.toFixed(d), log = flags.quiet ? () => {} : console.log;
const C = COURSES.find(c => c.id === course); if (!C) throw new Error('コースがありません：' + course);
const warn = [];

// ── 1. 読む・重ねる ──
const parsed = files.map(f => { const tx = fs.readFileSync(f, 'utf8'); return isTab5(tx) ? parseTab5(tx) : parseLog(tx, flags.cols ? JSON.parse(flags.cols) : {}); });
// Tab5 ロガー（tab5log/1）の時刻の確かめ：GPS の通信の遅れ、OBD の車速の遅れ（GPS の速度と比べる）
const timing = [];
for (const q of parsed) if (q.meta?.version) {
  const o = { file: q.meta.version, gpsLatency: q.timing.gpsLatency, gpsTimeFixed: q.timing.gpsTimeFixed };
  if (q.obd?.vss?.length > 50) { const e = estLag(q.gps.map(p => p.t), q.gps.map(p => p.v * 3.6), q.obd.vss.map(p => p.t), q.obd.vss.map(p => p.v), 1.5); if (e) { o.obdVssLag = e.lag; o.obdVssR = e.r; } }
  timing.push(o);
}
const L0 = mergeLogs(parsed);
if (L0.gps.length < 20) throw new Error('GPS の点が少なすぎます（' + L0.gps.length + '）。列名は --cols で指定できます');
const gpsHz = rateOf(L0.gps.map(p => p.t)), imuHz = L0.imu.length ? rateOf(L0.imu.map(p => p.t)) : 0, carHz = L0.car.length ? rateOf(L0.car.map(p => p.t)) : 0;
const M = mapToCourse(L0.gps, C.track), { P, laps, T, L } = M;
if (!laps.length) throw new Error('コースを1周した記録が見つかりません（コースからのずれが大きいか、周の切れ目が取れない）。コース：' + C.track);
if (gpsHz < 4) warn.push(`GPS が ${F(gpsHz, 1)} Hz です。横G・減速度の山がつぶれます（シムにも同じつぶれをかけて比べますが、幅が広がります）。10 Hz 以上の GPS をおすすめします`);
const gT = P.map(p => p.t), gA = gpsAccel(P, gpsWindow(gpsHz)); if (!flags.noGrade) gradeFix(T, P, gA.ax);
// 距離 s をつなげて（周ごとに L を足す）時刻から引けるように
const sU = []; { let add = 0; for (let k = 0; k < P.length; k++) { if (k && P[k].s < P[k - 1].s - L / 2) add += L; sU.push(P[k].s + add); } }
const at = (arr, t) => { let lo = 0, hi = gT.length - 1; if (t <= gT[0]) return arr[0]; if (t >= gT[hi]) return arr[hi]; while (hi - lo > 1) { const m = (lo + hi) >> 1; gT[m] < t ? lo = m : hi = m; } return arr[lo] + (arr[hi] - arr[lo]) * (t - gT[lo]) / ((gT[hi] - gT[lo]) || 1); };
const vArr = P.map(p => p.v), lapAt = t => { for (const l of laps) if (t >= l.t0 && t < l.t1) return l.no; return 0; };

// 加速度の出どころを決める
let src = flags.src || 'auto', align = null;
if ((src === 'auto' || src === 'imu') && L0.imu.length > 100) {
  align = alignImu(L0.imu, gT, gA.ax, gA.ay, gpsWindow(gpsHz), gpsHz >= 4);
  if (align && (align.rmsG > .12 || align.kx < .7 || align.kx > 1.3 || align.ky < .7 || align.ky > 1.3)) { warn.push(`加速度センサーの向き合わせがうまくいっていません（残差 ${F(align.rmsG, 3)} G・倍率 前後 ${F(align.kx, 2)} 横 ${F(align.ky, 2)}）。走行中に端末が動いた可能性`); if (src === 'auto') align = null; }
}
let alignCar = null;
if ((src === 'auto' || src === 'car') && !(align && imuHz >= 10) && L0.car.length > 100) {
  // ロガーが出した横G・前後G も、倍率・ずれ・符号を GPS で確かめて直す（車体のロールで横G が数%大きく出るなど）
  alignCar = alignImu(L0.car.map(p => ({ t: p.t, a: [p.ax * 9.80665, p.ay * 9.80665, 9.80665] })), gT, gA.ax, gA.ay, gpsWindow(gpsHz), gpsHz >= 4);
}
if (src === 'auto') src = align && imuHz >= 10 ? 'imu' : L0.car.length > 100 ? 'car' : 'gps';
if (src === 'imu' && !align) throw new Error('加速度センサーの向きを合わせられません');
let rows;
if (src === 'gps') rows = P.map((p, k) => ({ t: p.t, s: p.s, v: p.v, ax: gA.ax[k], ay: gA.ay[k], lap: lapAt(p.t) }));
else { const A = src === 'imu' ? align.out : alignCar ? alignCar.out : L0.car; rows = A.filter(a => a.t >= gT[0] && a.t <= gT.at(-1)).map(a => ({ t: a.t, s: at(sU, a.t) % L, v: at(vArr, a.t), ax: a.ax, ay: a.ay, lap: lapAt(a.t) })); }
const W = src === 'gps' ? (gpsHz >= 4 ? .8 : 0) : .5;   // 山を測るときのならし幅 s（GPS 由来は差分の窓がならしを兼ねる）
const srcRate = src === 'gps' ? gpsHz : src === 'imu' ? imuHz : carHz;

const lapRows = laps.map(l => rows.filter(r => r.lap === l.no));
const bestLap = laps.reduce((b, l) => l.lap < b.lap ? l : b), medLapT = median(laps.map(l => l.lap));
log(`ログ：GPS ${F(gpsHz, 1)} Hz・加速度 ${imuHz ? F(imuHz, 0) + ' Hz（端末の向き）' : carHz ? F(carHz, 0) + ' Hz（車の向き）' : 'なし'}・使う加速度：${{ imu: '加速度センサー（向き合わせ済み）', car: 'ロガーの横G・前後G', gps: 'GPS から計算' }[src]}`);
log(`周：${laps.length}（全部で ${M.allLaps}）・ベスト ${F(bestLap.lap, 2)} s（${bestLap.no}周目）・中央値 ${F(medLapT, 2)} s`);
if (src === 'car' && alignCar) log(`ロガーの G の確かめ：倍率 前後 ${F(alignCar.kx, 3)} 横 ${F(alignCar.ky, 3)}・残差 ${F(alignCar.rmsG, 3)} G（GPS に合わせて直した）`);
for (const o of timing) log(`Tab5 の時刻：GPS ${o.gpsTimeFixed ? `は測った瞬間の時刻に直した（受け取りの遅れのばらつき ${F(o.gpsLatency * 1000, 0)} ms。いつも同じだけの遅れは GPS の時刻だけでは見えない）` : 'に測った瞬間の時刻（gps_tow）がないので受け取った時刻のまま'}${o.obdVssLag != null ? `・OBD の車速は GPS より ${F(o.obdVssLag * 1000, 0)} ms 遅れ（相関 ${F(o.obdVssR, 2)}）` : ''}`);
if (align) { const sa = align.out.filter(a => a.t >= gT[0] && a.t <= gT.at(-1)), e = estLag(gT, gA.ax, sa.map(a => a.t), sa.map(a => a.ax), .5); if (e) { timing.push({ imuLag: e.lag, imuR: e.r }); log(`加速度センサーと GPS の時刻のずれ：${F(e.lag * 1000, 0)} ms（相関 ${F(e.r, 2)}。100 ms を超えるなら時刻の付け方を見直す）`); if (Math.abs(e.lag) > .1) warn.push(`加速度センサーと GPS の時刻が ${F(e.lag * 1000, 0)} ms ずれています。ロガーの時刻の付け方を見直してください`); } }
if (align) log(`向き合わせ：残差 ${F(align.rmsG, 3)} G・倍率 前後 ${F(align.kx, 3)} 横 ${F(align.ky, 3)}（1 からのずれ＝車体の傾きや取り付けの影響。GPS に合わせて直した）`);

// ── 2〜4. シムと比べる ──
// シムのブレーキ試験の踏み方：1.5 = いっぱいに踏む（本物の ABS が効く強いブレーキに合わせる）。1 だと「1 G ぶん」の踏み方で、
//  μ の高い車（シムの N-VAN で μ の倍率 0.93 以上、Model 3 で 1.06 以上）は踏み方で頭打ちになり μ が分からない（2026-12-16 判明）
const BRAKE_AMP = +(flags.brakeAmp ?? 1.5);
const simRun = async (fr, pm, man) => {
  const run = man ? { car, man: 'brake', opt: { amp: BRAKE_AMP, v: man }, set: { ...SET, 'veh.fr*': fr }, trace: .05, tmax: 12 } : { car, course, set: { ...SET, 'veh.fr*': fr, 'opt.planMul': pm }, trace: .05 };
  const o = await runAll({ runs: [run] }, { workers: 1 });
  const r = o.runs[0]; if (!r.ok || r.res.failed) throw new Error('シムが失敗：' + (r.err || 'failed'));
  const c = r.trace.cols, I = k => c.indexOf(k), m = man ? r.trace.rows : r.trace.rows.filter(x => x[I('meas')]);
  const sim = m.map(x => ({ t: x[I('t')], s: x[I('s')], v: x[I('v')], ax: x[I('ax')], ay: x[I('ay')], x: x[I('x')], y: x[I('y')] }));
  return { lap: r.res.lap, sim, chain: simThroughChain(sim, src, srcRate, man || flags.noGrade ? null : T) };
};
let nSim = 0; const sim = async (fr, pm, man) => { nSim++; return simRun(fr, pm, man); };
// 3a. まっすぐの強いブレーキ（ログ全体から。アウトラップ・ピットロード手前でもよい）
//  減速度は GPS の速度の傾きで測る（加速度センサーは「どこが急ブレーキか」を見つけるのに使う）。坂の分は足す
const gradeAtT = t => { const k = Math.max(0, Math.min(P.length - 1, gT.findIndex(x => x >= t))); if (P[k].d > 20) return 0; const i = ((Math.round(P[k].s / T.ds) % T.N) + T.N) % T.N, g = T.GR?.[i] || 0; return g / Math.sqrt(1 + g * g); };
const evs = brakeEvents(rows, W || .3).map(e => { const q = speedSlope(gT, vArr, e.ta, e.tb); return { ...e, accPlateau: e.plateau, gps: q, plateau: q ? q.dec - (flags.noGrade ? 0 : gradeAtT((e.ta + e.tb) / 2)) : e.plateau, va: at(vArr, e.ta) * 3.6, vb: at(vArr, e.tb) * 3.6 }; });
// ブレーキ試験に使う止まり：決めた速さ以下（既定 130 km/h）の強い止まりを先に使う。コースの高速ブレーキ区間は
// シムの「まっすぐ止まる」とそろいにくい（速さの丸め・下り坂・ブレーキの温まりなど。理由はまだ確かめていない）
const brakeMaxV = +(flags.brakeMaxV ?? 130);
// ログに「brake」の印（Tab5 の画面のボタン）があれば、印の近く（印の 3 秒前〜15 秒後に踏み始めた止まり）を先に使う
const brakeMarks = (L0.marks || []).filter(m => /brake/i.test(m.m)).map(m => m.t);
const marked = brakeMarks.length ? evs.filter(e => e.v0 <= brakeMaxV + 5 && brakeMarks.some(t => e.ta >= t - 3 && e.ta <= t + 15)) : [];
const evPool = (() => { const low = marked.length ? marked : evs.filter(e => e.v0 <= brakeMaxV + 5); if (!low.length) return evs; const bl = low.reduce((b, e) => e.plateau > b.plateau ? e : b); return low.filter(e => e.plateau >= .9 * bl.plateau); })();
const bestEv = evPool.length ? evPool.reduce((b, e) => e.plateau > b.plateau ? e : b) : null;
const manV = bestEv ? Math.max(40, Math.min(170, Math.ceil((Math.max(bestEv.v0, bestEv.va || 0) + 8) / 10) * 10)) : 100;   // ログの止まりより少し上から止める
// シムの止まりは、ログの止まりと同じ速さの範囲（va→vb km/h）で傾きを測る（速いほど空気抵抗の分だけ減速が大きいので、範囲がずれると μ がずれる。2026-12-16）
const simEvWin = (S, va, vb) => { const sm = S.sim; let ta = null, tb = null; for (let k = 1; k < sm.length; k++) { if (ta == null && sm[k - 1].v >= va && sm[k].v < va) ta = sm[k].t; if (ta != null && sm[k - 1].v >= vb && sm[k].v < vb) { tb = sm[k].t; break; } } if (ta == null || tb == null || tb - ta < .3) return null; const dt = 1 / gpsHz, pts = []; let nx = sm[0].t; for (const r of sm) if (r.t >= nx - 1e-9) { pts.push(r); nx += dt; } const q = speedSlope(pts.map(r => r.t), pts.map(r => r.v / 3.6), ta, tb); return q ? { plateau: q.dec, ta, tb } : null; };
const simEv = S => { const e = brakeEvents(S.chain, W || .3); if (!e.length) return null; const dt = 1 / gpsHz, pts = []; let nx = S.sim[0].t; for (const r of S.sim) if (r.t >= nx - 1e-9) { pts.push(r); nx += dt; } const q = speedSlope(pts.map(r => r.t), pts.map(r => r.v / 3.6), e[0].ta, e[0].tb); return { ...e[0], plateau: q ? q.dec : e[0].plateau }; };
let fr = 1, itB = [], brakeCap = null;
// μ を変えたシムの止まりを何本か走らせて、ログの減速度と同じになる μ を探す（2026-12-16 書き直し）
//  シムの止まりは μ に対してなめらかでなく（ABS の動きで ±2% ほど段がつく）、μ が高いとブレーキの力そのもので頭打ちになる
//  （N-VAN は 0.93 G ほどで頭打ち）。1 本ずつ追いかけると行ったり来たりするので、まとめて走らせて直線で当てる
const evSim = S => (bestEv.va && simEvWin(S, bestEv.va, bestEv.vb)) || simEv(S);
if (bestEv && bestEv.plateau > .5) {
  const S1 = await sim(1, 1, manV), e1 = evSim(S1); itB.push({ fr: 1, sim: e1.plateau, obs: bestEv.plateau, r: bestEv.plateau / e1.plateau });
  const c = Math.max(.5, Math.min(2.5, bestEv.plateau / e1.plateau)), grid = [.9, .94, .97, 1, 1.03, 1.06, 1.1].map(k => +(c * k).toFixed(4));
  const Ss = await Promise.all(grid.map(f => sim(f, 1, manV)));
  grid.forEach((f, i) => { const e = evSim(Ss[i]); if (e) itB.push({ fr: f, sim: e.plateau, obs: bestEv.plateau, r: bestEv.plateau / e.plateau }); });
  const capV = Math.max(...itB.map(p => p.sim));
  // 頭打ち：いちばん高い μ 3 本の減速度がほぼ同じ
  const top = [...itB].sort((x, y) => y.fr - x.fr).slice(0, 3), flat = Math.max(...top.map(p => p.sim)) - Math.min(...top.map(p => p.sim)) < .01;
  if (flat && bestEv.plateau >= capV - .015) { brakeCap = capV; warn.push(`ログの止まり（${F(bestEv.plateau, 2)} G）がシムのブレーキの力の上限（${F(capV, 2)} G）に届いています。止まりは μ ではなくブレーキの力で決まっているので、μ はコーナーから出します（「少なくともこれ以上」）`); }
  else {
    const P = itB.filter(p => !(flat && p.sim >= capV - .01)).filter(p => Math.abs(p.sim - bestEv.plateau) < .08);
    const Q = P.length >= 3 ? P : itB.filter(p => !(flat && p.sim >= capV - .01));
    const n = Q.length, mx = Q.reduce((s, p) => s + p.fr, 0) / n, my = Q.reduce((s, p) => s + p.sim, 0) / n;
    const sl = Q.reduce((s, p) => s + (p.fr - mx) * (p.sim - my), 0) / Q.reduce((s, p) => s + (p.fr - mx) ** 2, 0);
    if (sl > .1) { fr = +(mx + (bestEv.plateau - my) / sl).toFixed(4); itB.push({ fr, sim: bestEv.plateau, obs: bestEv.plateau, r: 1, fitted: true, slope: sl }); }
    else warn.push('シムの止まりの減速度が μ でほとんど変わりません。μ はコーナーから出します');
  }
} else warn.push('まっすぐの強いブレーキ（減速 0.5 G 以上が 1 秒ほど）が記録にありません。μ はコーナーだけから出すので「少なくともこれ以上」の値になります');
const frBrake = itB.at(-1)?.fitted ? itB.at(-1).fr : NaN;
// 3b. コーナー（グリップで決まるコーナーだけ：シムの限界の走りで横G の山が最大の 80% 以上）
let S = await sim(Number.isFinite(frBrake) ? +frBrake.toFixed(4) : 1, 1); fr = Number.isFinite(frBrake) ? +frBrake.toFixed(4) : 1;
const zones = findZones(S.sim, T);
const peaksOf = rr => zonePeaks(rr, zones, L, W);
const obs = lapRows.map(peaksOf);   // obs[周][場所]
const best = (zid, key = 'peak') => Math.max(...obs.map(o => o[zid][key]).filter(Number.isFinite));
const sp0 = peaksOf(S.chain), mC = Math.max(...zones.map((z, k) => z.type === 'corner' ? sp0[k].peak : 0));
const cornerIdx = zones.map((z, k) => z.type === 'corner' && sp0[k].peak >= .8 * mC ? k : -1).filter(k => k >= 0);
// コーナーの比べ方：加速度があるときは横G の山、GPS だけのときは最低速度の2乗（GPS の向きから出す横G はゆれで山が大きく出るため。
// ドップラー速度は正確。シムの運転の余裕は横G の倍率なので、v² ∝ 横G で余裕に直せる。ただし走るラインの違いがそのまま入る）
const useV = flags.cornerBy ? flags.cornerBy === 'speed' : true;   // 既定は最低速度（作り物のログでは、どの記録の仕方でもこちらが安定した）。--cornerBy ay で横G の山
const cm = (o, sp) => useV ? (o.vmin / sp.vmin) ** 2 : o.peak / sp.peak;
const bestC = k => Math.max(...obs.map(o => useV ? o[k].vmin : o[k].peak).filter(Number.isFinite));
const cornerQ = Sx => { const sp = peaksOf(Sx.chain); return quant(cornerIdx.map(k => useV ? (bestC(k) / sp[k].vmin) ** 2 : bestC(k) / sp[k].peak), .85); };
let itC = [], muFrom = Number.isFinite(frBrake) ? 'brake' : 'corner';
for (let k = 0; k < 4; k++) {
  let q = cornerQ(S); itC.push({ fr, lap: S.lap, q });
  // ブレーキで μ を決めたときの確かめは、コーナーの真ん中の値で見る（1 か所だけシムが遅いコーナー（岡山のヘアピンなど）があると、
  //  上の方の値ではブレーキの μ を超えて見えてしまうため。2026-12-16）
  const qMid = muFrom === 'brake' ? (() => { const sp = peaksOf(S.chain); return median(cornerIdx.map(k => useV ? (bestC(k) / sp[k].vmin) ** 2 : bestC(k) / sp[k].peak)); })() : q;
  itC.at(-1).qMid = qMid;
  // ブレーキで決めた μ よりコーナーで速く走れている（＝ブレーキが限界まで踏めていなかった）ときだけ、コーナーで上げる
  //  （横G の測り方には ±3% ほどのくせが残るので、3% を超えたときだけ）
  if (muFrom === 'brake' && qMid <= 1.03) { if (q > 1.004) warn.push(`いちばん攻めたコーナーがブレーキで決めた μ の限界を ${F((q - 1) * 100, 1)}% 上回っています（コーナーの真ん中の値は ${F((qMid - 1) * 100, 1)}%。測り方のくせやシムのコーナーの走り方の差として、μ はブレーキの値のまま）`); break; }
  if (muFrom === 'brake') q = qMid;
  if (Math.abs(q - 1) < .004) { muFrom = 'corner'; break; }
  if (!(q > .6 && q < 1.6)) throw new Error(`コーナーの横G がシムと大きく食い違います（比 ${F(q, 2)}）。GPS のゆれが大きいか、コースや車の選び方が違う可能性があります`);
  muFrom = 'corner'; fr = +(fr * q).toFixed(4); S = await sim(fr, 1);
}
const frFit = fr, limitSim = S;
log(`μ の倍率（veh.fr×）：${F(frFit, 3)}  根拠：${muFrom === 'brake' ? `まっすぐの強いブレーキ（${F(bestEv.v0, 0)} km/h から、ABS が効いている間の平均 ${F(bestEv.plateau, 2)} G）` : 'いちばん攻めたコーナーの横G（「少なくともこれ以上」の値）'}`);
// 4. 運転の余裕：ベストラップの、グリップで決まるコーナーの山の中央値
const bi = laps.indexOf(bestLap);
const marginStat = (Sx, lapI) => { const sp = peaksOf(Sx.chain); return median(cornerIdx.map(k => cm(obs[lapI][k], sp[k]))); };
let pm = marginStat(limitSim, bi), Sm = null, pmIt = [];
for (let k = 0; k < 4; k++) {
  pm = +Math.min(1.1, Math.max(.4, pm)).toFixed(4); Sm = await sim(frFit, pm); const r = marginStat(Sm, bi); pmIt.push({ pm, lap: Sm.lap, r });
  if (Math.abs(r - 1) < .004) break; pm = pm * r;
}
const pmFit = pmIt.at(-1).pm * pmIt.at(-1).r;   // 最後の比で1歩だけ直した値（シムはその手前の値で走らせたもの）
// 周ごとの余裕（1次の近似：限界のシムに対する比 ÷ 合わせたときの比）
const kLin = pmIt.at(-1).pm / marginStat(limitSim, bi);
const perLap = laps.map((l, j) => ({ no: l.no, lap: l.lap, margin: marginStat(limitSim, j) * kLin }));
// コーナーごとの余裕（ベストラップ、限界のシムに対して）と最低速度の比
const spL = peaksOf(limitSim.chain);
const perCorner = zones.map((z, k) => z.type === 'corner' ? k : -1).filter(k => k >= 0).map(k => { const z = zones[k], o = obs[bi][k]; return { id: z.id, name: z.name, s0: z.s0, s1: z.s1, ratio: cm(o, spL[k]), ratioAy: o.peak / spL[k].peak, ratioV2: (o.vmin / (spL[k].vmin)) ** 2, obsAy: o.peak, simAy: spL[k].peak, obsV: o.vmin * 3.6, simV: spL[k].vmin * 3.6, bestAll: useV ? (bestC(k) / spL[k].vmin) ** 2 : bestC(k) / spL[k].peak, grip: cornerIdx.includes(k) }; });
const perBrake = zones.map((z, k) => z.type === 'brake' ? { id: z.id, name: z.name, s0: z.s0, s1: z.s1, obs: best(k), sim: spL[k].peak, ratio: best(k) / spL[k].peak } : null).filter(Boolean);
// 幅の目安：コーナーを選び直す（ブートストラップ。シムは走らせ直さず比で近似）。
//  μ は、ブレーキで決めたときは「2番目に強いブレーキ ÷ いちばん強いブレーキ」と加速度の倍率の不確かさ（±2%、推定）を足す
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const bMu = [], bPm = [], gripC = perCorner.filter(q => q.grip), spLim = peaksOf(limitSim.chain);
const evSorted = evPool.map(e => e.plateau).sort((x, y) => y - x).filter((x, i, a) => x >= .9 * a[0]);   // いちばん強いブレーキの 9 割以上のものだけ（コースのブレーキ区間は限界でないことが多い）
for (let b = 0; b < 400; b++) {
  const pc = gripC.map(() => gripC[Math.floor(rnd() * gripC.length)]);
  const sc = 1 + .02 * (2 * rnd() - 1);
  if (muFrom === 'brake') { const second = evSorted.length > 1 ? evSorted[1] / evSorted[0] : 1; bMu.push(frFit * sc * (second + (1 - second) * rnd())); }
  else bMu.push(frFit * sc * quant(pc.map(q => q.bestAll), .85));
  bPm.push(pmFit * median(pc.map(q => q.ratio)) / median(gripC.map(q => q.ratio)));
}
const ci = a => [quant(a, .05), quant(a, .95)];
// 確かめ：合わせた値で走らせたシムとベストラップの速度の差
const vAt = (arr, s) => { let lo = 0, hi = arr.length - 1; if (s < arr[0].s || s > arr[hi].s) return NaN; while (hi - lo > 1) { const m = (lo + hi) >> 1; arr[m].s < s ? lo = m : hi = m; } return arr[lo].v + (arr[hi].v - arr[lo].v) * (s - arr[lo].s) / ((arr[hi].s - arr[lo].s) || 1); };
const bestP = P.slice(bestLap.i0, bestLap.i1 + 1); let e2 = 0, ed = 0, ne = 0;
for (const p of bestP) { const v = vAt(Sm.sim, p.s); if (Number.isFinite(v)) { const d = p.v * 3.6 - v; e2 += d * d; ed += d; ne++; } }
const check = { simLap: Sm.lap, logLap: bestLap.lap, dLap: Sm.lap - bestLap.lap, vRms: Math.sqrt(e2 / ne), vMean: ed / ne };

log(`運転の余裕（planMul）：ベストラップ ${F(pmFit, 3)}（90% の幅 ${F(ci(bPm)[0])}〜${F(ci(bPm)[1])}）・周ごと ${perLap.map(q => F(q.margin, 3)).join(' / ')}`);
const altAy = median(perCorner.filter(q => q.grip).map(q => q.ratioAy)), altV = median(perCorner.filter(q => q.grip).map(q => q.ratioV2));
log(`（見比べ）限界のシムに対するベストラップの比の中央値：最低速度の2乗 ${F(altV)}・横G の山 ${F(altAy)}${src === 'gps' ? '（横G は GPS の向きから計算＝ゆれで大きめに出る）' : ''}`);
log(`μ の倍率の 90% の幅：${F(ci(bMu)[0])}〜${F(ci(bMu)[1])}`);
log(`確かめ：合わせたシムのラップ ${F(check.simLap, 2)} s ／ ベスト ${F(check.logLap, 2)} s（差 ${F(check.dLap, 2)} s）・速度の差 RMS ${F(check.vRms, 1)} km/h`);
log(`コーナーごと（ベストラップ ÷ 合わせた μ の限界のシム。余裕は${useV ? '最低速度の比の2乗' : '横G の山の比'}）：`);
for (const q of perCorner) log(`  ${q.grip ? '' : '（速度で決まる）'}${(q.name || '#' + q.id).padEnd(10, '　')} 横G ${F(q.obsAy, 2)}/${F(q.simAy, 2)} G  余裕 ${F(q.ratio, 2)}  最低速度 ${F(q.obsV, 0)}/${F(q.simV, 0)} km/h`);
if (brakeMarks.length) log(marked.length ? `ブレーキの印 ${brakeMarks.length} 個の近くの止まりを使いました` : 'ブレーキの印はありましたが、近くに強い止まりが見つからないので、ログ全体から選びました');
log('まっすぐの強いブレーキ（GPS の速度の傾き）：' + (evs.length ? evs.map(e => `${F(e.v0, 0)}→${F(e.v1, 0)} km/h ${F(e.plateau, 2)} G`).join('・') : 'なし'));
log('（参考）コースのブレーキ区間（全周でいちばん強い減速度 ÷ シムの限界の走り。シムの運転者は毎回限界まで踏むとは限らないので μ には使わない）：' + perBrake.map(q => `${q.name || '#' + q.id} ${F(q.ratio, 2)}`).join('・'));
for (const w of warn) log('注意：' + w);
log(`（シムを ${nSim} 回走らせました）`);

if (flags.json) {
  // GG 図用に、ベストラップの点とシムの点を間引いて入れる
  const thin = (a, n) => a.filter((_, i) => i % Math.max(1, Math.floor(a.length / n)) === 0);
  const gg = { log: thin(lapRows[bi], 600).map(r => [+r.ay.toFixed(3), +r.ax.toFixed(3)]), sim: thin(limitSim.chain, 600).map(r => [+r.ay.toFixed(3), +r.ax.toFixed(3)]) };
  const speed = { log: thin(bestP, 500).map(p => [+p.s.toFixed(0), +(p.v * 3.6).toFixed(1)]), sim: thin(Sm.sim, 500).map(r => [+r.s.toFixed(0), +r.v.toFixed(1)]), lim: thin(limitSim.sim, 500).map(r => [+r.s.toFixed(0), +r.v.toFixed(1)]) };
  fs.writeFileSync(flags.json, JSON.stringify({ format: 'phonefit/1', car, course, files: files.map(f => path.basename(f)), src, gpsHz, imuHz, carHz, laps: laps.map(l => ({ no: l.no, lap: l.lap })),
    fit: { 'veh.fr*': frFit, planMul: pmFit, muFrom, cornerBy: useV ? 'speed' : 'ay', muCI: ci(bMu), pmCI: ci(bPm) }, brakeEvents: evs, brakeTestV: manV, iterBrake: itB, iterCorner: itC, iterPm: pmIt, perLap, perCorner, perBrake, check, align: align && { kx: align.kx, ky: align.ky, rmsG: align.rmsG }, timing, warn, gg, speed }, null, 1));
  log('結果：' + flags.json);
}
