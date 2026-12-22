#!/usr/bin/env node
// 解析ツール（2026-12-11）。どれも tools/evsim_cli.mjs と同じ「設定の書き方」（veh.xx・tgt.xx・TH.xx・opt.xx）で車を変える。
//  node tools/analyze.mjs energy  <車> <コース|wltc>            エネルギーの行き先（空気・転がり・タイヤ・ブレーキ・坂・駆動系）
//  node tools/analyze.mjs sens    <車> <コース> [--keys k1,k2] [--rel 0.05]   1つずつ ±rel 動かしたときのラップ・電力量の変化（感度）
//  node tools/analyze.mjs best    <車> <コース>                 運転の余裕（planMul）を振った走りの区間ベストをつないだ「理論ベスト」
//  node tools/analyze.mjs diff    <車A> <車B> <コース> [--setA json] [--setB json]  タイム差を区間と「ブレーキ・コーナー・加速・全開」に分ける
//  node tools/analyze.mjs opt     <車> <コース> --key veh.grK --range 0.8,1.3 [--goal lap|energy|mix]  1つの値を最適化（黄金分割）
//  node tools/analyze.mjs fit     <車> <コース> <記録.csv|gpx> [--mu]  スマホ・RaceChrono の記録に合う運転の余裕（と μ）を探す
//  共通：--set '{"veh.fr*":1.05}'（車の変更）、--workers N、--json（結果を JSON で出す）
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { runAll } from './evsim_cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), J = f => pathToFileURL(path.join(HERE, '..', 'js', f)).href;
const args = process.argv.slice(2), flags = {}, pos = [];
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a.startsWith('--')) { const k = a.slice(2); flags[k] = (i + 1 < args.length && !args[i + 1].startsWith('--')) ? args[++i] : true; } else pos.push(a); }
const W = +flags.workers || 4, SET = flags.set ? JSON.parse(flags.set) : {}, F = (x, d = 2) => x == null || !Number.isFinite(x) ? '—' : x.toFixed(d);
const spec = c => c === 'wltc' || c === 'jc08' || c === 'nedc' || c?.startsWith('cyc:') ? { cycle: c.replace(/^cyc:/, '') } : { course: c };
const courseFiles = flags.courses ? String(flags.courses).split(',') : [];
const go = (runs, base = {}) => runAll({ runs, base, courseFiles }, { workers: W }).then(o => o.runs);
const out = x => { if (flags.json) console.log(JSON.stringify(x, null, 1)); };

// 運転の局面：ブレーキ（brk>0.05）、コーナー（|ay|>0.3G でブレーキなし）、全開（thr>0.95）、加速（thr>0.05）、その他（惰行）
const phase = (thr, brk, ay) => brk > .05 ? 'ブレーキ' : Math.abs(ay) > .3 && thr < .95 ? 'コーナー' : thr > .95 ? '全開' : thr > .05 ? '加速' : '惰行';

async function energy([car, c]) {
  const [r] = await go([{ car, ...spec(c), set: SET }]); if (!r.ok) throw new Error(r.err);
  const e = r.res.ext?.energy; out(e);
  if (flags.json) return;
  const tot = e.mechDrive, rows = [['空気抵抗', e.aero], ['転がり抵抗', e.roll], ['タイヤの滑り', e.tireSlip], ['摩擦ブレーキの熱', e.brakeFriction], ['坂を上った分（下りは−）', e.grade], ['速度の変化', e.kinetic], ['その他（ダンパーなど）', e.other]];
  console.log(`${car} ${c}：車輪に出した仕事 ${F(tot, 3)} kWh${e.mechRegen != null ? `・回生で戻した ${F(e.mechRegen, 3)} kWh` : `・エンジンブレーキ ${F(e.engineBrake, 3)} kWh`}`);
  for (const [n, x] of rows) console.log(`  ${n.padEnd(14, '　')} ${F(x, 3).padStart(7)} kWh  ${F(100 * x / tot, 0).padStart(4)}%`);
  if (e.driveLoss != null) console.log(`  電池から出た ${F(e.batOut, 3)} kWh・戻った ${F(e.batIn, 3)} kWh・モーターとインバーターの損失 ${F(e.driveLoss, 3)} kWh`);
  if (r.res.fuelL != null) console.log(`  燃料 ${F(r.res.fuelL, 3)} L`);
}

async function sens([car, c]) {
  const rel = +flags.rel || .05, keys = flags.keys ? String(flags.keys).split(',') : ['veh.fr', 'veh.CdA', 'veh.crr', 'tgt.m', 'veh.pF', 'veh.pR', 'veh.tqF', 'veh.tqR', 'veh.Cf', 'veh.Cr', 'veh.kf', 'veh.kr', 'veh.rgP', 'opt.planMul'];
  const { defaults } = await import(J('spec.js')), S0 = defaults(car);
  const use = keys.filter(k => !k.startsWith('veh.') || (S0.veh[k.slice(4)] ?? 0) !== 0);
  const runs = [{ id: 'base', car, ...spec(c), set: SET }];
  for (const k of use) for (const s of [-1, 1]) {
    const set = { ...SET }; if (k.startsWith('veh.')) set[k + '*'] = 1 + s * rel; else if (k === 'opt.planMul') set['opt.planMul'] = 1 + s * rel * .4; else if (k.startsWith('tgt.')) { const { massProps } = await import(J('mass.js')); const d = massProps(S0); const b = { m: d.m, h: d.hs * 1000, Iz: d.Iz, front: d.front / 100 }[k.slice(4)]; set[k] = b * (1 + s * rel); }
    runs.push({ id: `${k}:${s}`, car, ...spec(c), set });
  }
  const R = await go(runs), b = R[0].res, by = Object.fromEntries(R.map(r => [r.id, r.res])), m = spec(c).cycle ? 'whkm' : 'lap';
  const tab = use.map(k => { const lo = by[`${k}:-1`], hi = by[`${k}:1`], d = x => (hi?.[x] - lo?.[x]) / 2; return { key: k, dLap: d(m), dE: d('Ekwh'), lo: lo?.[m], hi: hi?.[m], fail: !!(lo?.failed || hi?.failed) }; }).sort((a, b) => Math.abs(b.dLap) - Math.abs(a.dLap));
  out({ base: b, rel, tab });
  if (flags.json) return;
  console.log(`${car} ${c}：基準 ${m === 'lap' ? F(b.lap, 3) + ' s' : F(b.whkm, 1) + ' Wh/km'}、各項目を ±${rel * 100}%（運転の余裕は ±${rel * 40}%）動かしたときの変化（+側−−側の半分）`);
  for (const t of tab) console.log(`  ${t.key.padEnd(14)} ${m === 'lap' ? 'ラップ' : '電費'} ${(t.dLap >= 0 ? '+' : '') + F(t.dLap, 3)}${m === 'lap' ? ' s' : ''}  電力量 ${(t.dE >= 0 ? '+' : '') + F(t.dE, 3)} kWh${t.fail ? '  （走り切れない側あり）' : ''}`);
}

async function best([car, c]) {
  const muls = (flags.muls ? String(flags.muls).split(',').map(Number) : [.94, .96, .98, 1, 1.02, 1.04, 1.06]);
  const R = await go(muls.map(x => ({ id: String(x), car, ...spec(c), set: { ...SET, 'opt.planMul': x } })));
  const ok = R.filter(r => r.ok && !r.res.failed && r.res.secs?.length), n = ok[0]?.res.secs.length || 0;
  if (!ok.length) throw new Error('走り切れた走りがありません');
  const bestLap = ok.reduce((a, r) => r.res.lap < a.res.lap ? r : a), secs = [];
  for (let k = 0; k < n; k++) { const b = ok.reduce((a, r) => r.res.secs[k].t < a.res.secs[k].t ? r : a); secs.push({ n: b.res.secs[k].n, t: b.res.secs[k].t, mul: +b.id, own: bestLap.res.secs[k].t }); }
  const ideal = secs.reduce((a, s) => a + s.t, 0); out({ bestLap: { mul: +bestLap.id, lap: bestLap.res.lap }, ideal, secs, laps: ok.map(r => ({ mul: +r.id, lap: r.res.lap })) });
  if (flags.json) return;
  console.log(`${car} ${c}：いちばん速い1周 ${F(bestLap.res.lap, 3)} s（運転の余裕 ${bestLap.id}）、区間ベストをつなぐと ${F(ideal, 3)} s（${F(ideal - bestLap.res.lap, 3)} s）`);
  for (const r of ok) console.log(`   余裕 ${r.id.padEnd(5)} ${F(r.res.lap, 3)} s`);
  for (const s of secs) console.log(`  ${s.n.padEnd(10, '　')} ${F(s.t, 3)} s（余裕 ${s.mul}）  いちばん速い周では ${F(s.own, 3)} s  差 ${F(s.t - s.own, 3)}`);
}

// タイム差の分解：同じ距離 s でそろえ、dt = ds/vA − ds/vB を A の局面に割り当てる（コースのみ）
async function diff([a, b, c]) {
  const sa = flags.setA ? JSON.parse(flags.setA) : SET, sb = flags.setB ? JSON.parse(flags.setB) : SET;
  const [A, B] = await go([{ id: 'A', car: a, course: c, set: sa, trace: .05 }, { id: 'B', car: b, course: c, set: sb, trace: .05 }]);
  for (const r of [A, B]) if (!r.ok || r.res.failed) throw new Error(`${r.id} が走り切れませんでした ${r.err || ''}`);
  const prep = r => { const I = k => r.trace.cols.indexOf(k); const L = []; for (const x of r.trace.rows) { if (!x[I('meas')]) continue; if (L.length && x[I('s')] < L.at(-1).s - 50) break; L.push({ t: x[I('t')], s: x[I('s')], v: x[I('v')] / 3.6, thr: x[I('thr')], brk: x[I('brk')], ay: x[I('ay')] }); } return L; };
  const PA = prep(A), PB = prep(B), at = (P, s, k) => { let lo = 0, hi = P.length - 1; if (s <= P[0].s) return P[0][k]; if (s >= P[hi].s) return P[hi][k]; while (hi - lo > 1) { const m = (lo + hi) >> 1; P[m].s < s ? lo = m : hi = m; } const f = (s - P[lo].s) / ((P[hi].s - P[lo].s) || 1); return P[lo][k] + (P[hi][k] - P[lo][k]) * f; };
  if (PA.length < 10 || PB.length < 10) throw new Error('計測中の記録がありません');
  const s1 = Math.min(PA.at(-1).s, PB.at(-1).s), s0 = Math.max(PA[0].s, PB[0].s), ds = 2, by = {}; let tot = 0;
  for (let s = s0; s < s1; s += ds) { const va = Math.max(at(PA, s, 'v'), .5), vb = Math.max(at(PB, s, 'v'), .5), d = ds / va - ds / vb, ph = phase(at(PA, s, 'thr'), at(PA, s, 'brk'), at(PA, s, 'ay')); by[ph] = (by[ph] || 0) + d; tot += d; }
  const secs = A.res.secs?.map((q, k) => ({ n: q.n, a: q.t, b: B.res.secs[k]?.t, d: q.t - (B.res.secs[k]?.t ?? NaN) }));
  out({ lapA: A.res.lap, lapB: B.res.lap, byPhase: by, secs });
  if (flags.json) return;
  console.log(`${a} ${F(A.res.lap, 3)} s − ${b} ${F(B.res.lap, 3)} s ＝ ${F(A.res.lap - B.res.lap, 3)} s（距離でそろえた合計 ${F(tot, 3)} s）`);
  console.log('  局面ごと（A の運転の局面で分けた。＋は A が遅い）'); for (const [k, x] of Object.entries(by).sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]))) console.log(`    ${k.padEnd(5, '　')} ${(x >= 0 ? '+' : '') + F(x, 3)} s`);
  if (secs) { console.log('  区間ごと'); for (const q of secs) console.log(`    ${q.n.padEnd(10, '　')} ${F(q.a, 3)} / ${F(q.b, 3)}  ${(q.d >= 0 ? '+' : '') + F(q.d, 3)}`); }
}

// 1つの値の最適化（黄金分割。ラップ・電力量・その組み合わせ）。例：--key veh.grK --range 0.8,1.3（減速比の倍率）
async function opt([car, c]) {
  const key = flags.key || 'veh.grK', [lo0, hi0] = String(flags.range || '0.8,1.3').split(',').map(Number), goal = flags.goal || 'lap', iters = +flags.iters || 8;
  const cost = r => !r.ok || r.res.failed ? 1e9 : goal === 'energy' ? r.res.Ekwh : goal === 'mix' ? r.res.lap * (1 + (+flags.w || .1) * r.res.Ekwh) : (r.res.lap ?? r.res.whkm);
  const mem = new Map(), evalAt = async xs => { const need = xs.filter(x => !mem.has(x)); if (need.length) { const R = await go(need.map(x => ({ id: String(x), car, ...spec(c), set: { ...SET, [key]: x } }))); R.forEach((r, i) => mem.set(need[i], r)); } return xs.map(x => mem.get(x)); };
  // まず粗く 5 点を並列で、次に一番良い点のまわりを黄金分割で詰める
  let xs = Array.from({ length: 5 }, (_, i) => lo0 + (hi0 - lo0) * i / 4); let R = await evalAt(xs); let k = R.reduce((b, r, i) => cost(r) < cost(R[b]) ? i : b, 0);
  let a = xs[Math.max(0, k - 1)], b = xs[Math.min(4, k + 1)]; const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < iters; i++) { const x1 = b - g * (b - a), x2 = a + g * (b - a); const [r1, r2] = await evalAt([x1, x2]); if (cost(r1) < cost(r2)) b = x2; else a = x1; }
  const all = [...mem.entries()].sort((p, q) => p[0] - q[0]), bx = all.reduce((p, q) => cost(q[1]) < cost(p[1]) ? q : p);
  out({ key, goal, best: { x: bx[0], res: bx[1].res }, tried: all.map(([x, r]) => ({ x, lap: r.res?.lap, Ekwh: r.res?.Ekwh, whkm: r.res?.whkm, failed: r.res?.failed })) });
  if (flags.json) return;
  if (new Set(all.map(([, r]) => r.res?.lap ?? r.res?.whkm)).size === 1) console.log(`※ ${key} を変えても結果が同じでした（この車では使われていない値かもしれません。エンジン車の減速比は ice.final か ice.gears*）`);
  console.log(`${car} ${c}：${key} の最適（${goal}）＝ ${F(bx[0], 4)}  ラップ ${F(bx[1].res.lap, 3)} s・電力量 ${F(bx[1].res.Ekwh, 3)} kWh（${all.length} 回計算）`);
  for (const [x, r] of all) console.log(`   ${F(x, 4)}  ${r.res?.failed ? '走り切れない' : `${F(r.res?.lap ?? r.res?.whkm, 3)}  ${F(r.res?.Ekwh, 3)} kWh`}`);
}

// 記録に合わせる：運転の余裕（planMul）を振って、同じ距離の速度の RMS が最小のものを選ぶ。--mu でタイヤの μ の倍率も振る
async function fit([car, c, file]) {
  const { parsePhoneLog, phoneToCourse, compareWithSim } = await import(J('phonelog.js')), { COURSES, getTrack, registerCourse } = await import(J('track.js'));
  for (const f of courseFiles) registerCourse(JSON.parse(fs.readFileSync(f, 'utf8')));
  const C = COURSES.find(x => x.id === c); if (!C) throw new Error('コースがありません: ' + c);
  const ph = phoneToCourse(parsePhoneLog(fs.readFileSync(file, 'utf8')), C.track), T = getTrack(C.track);
  console.log(`記録：${ph.n} 点、コースの上 ${F(ph.onTrack * 100, 0)}%、${Number.isFinite(ph.lap) ? 'ラップ ' + F(ph.lap, 2) + ' s' : 'ラップは取れず'}`);
  const muls = flags.muls ? String(flags.muls).split(',').map(Number) : [.7, .75, .8, .85, .9, .95, 1], mus = flags.mu ? [.85, .925, 1, 1.075, 1.15] : [1];
  const runs = []; for (const m of muls) for (const u of mus) runs.push({ id: `${m}|${u}`, car, course: c, set: { ...SET, 'opt.planMul': m, ...(u !== 1 ? { 'veh.fr*': u } : {}) }, trace: .1 });
  const R = await go(runs), res = [];
  for (const r of R) { if (!r.ok || r.res.failed) continue; const I = k => r.trace.cols.indexOf(k), L = r.trace.rows.filter(x => x[I('meas')]).map(x => ({ x: x[I('s')], v: x[I('v')] })); const cmp = compareWithSim(ph, L, T); res.push({ mul: +r.id.split('|')[0], mu: +r.id.split('|')[1], lap: r.res.lap, rms: cmp?.rms, dv: cmp?.dv }); }
  res.sort((a, b) => a.rms - b.rms); out({ phone: { lap: ph.lap, n: ph.n, onTrack: ph.onTrack }, fits: res });
  if (flags.json) return;
  console.log('速度の差の RMS が小さい順（運転の余裕・μ の倍率・シムのラップ）'); for (const q of res.slice(0, 8)) console.log(`  余裕 ${q.mul}  μ×${q.mu}  RMS ${F(q.rms, 1)} km/h  平均の差 ${F(q.dv, 1)} km/h  ラップ ${F(q.lap, 2)} s`);
  // 細かい推定：μ×1 の列で、いちばん良い点と両隣を放物線でつなぐ
  const one = res.filter(q => q.mu === 1).sort((a, b) => a.mul - b.mul), k = one.reduce((b, q, i) => q.rms < one[b].rms ? i : b, 0);
  if (k > 0 && k < one.length - 1) { const [a, b, c] = [one[k - 1], one[k], one[k + 1]], d = (a.rms - 2 * b.rms + c.rms); if (d > 0) console.log(`運転の余裕の推定（放物線）：${F(b.mul + (b.mul - a.mul) * (a.rms - c.rms) / (2 * d), 3)}`); }
  else if (one.length) console.log('いちばん良いのが振った範囲の端です。--muls で範囲を広げてください');
  console.log('※ 運転の余裕と μ はどちらもコーナーの速さを変えるので、速度の記録だけでは分けにくい（--mu の結果は目安）');
}

const CMD = { energy, sens, best, diff, opt, fit };
const cmd = pos.shift();
if (!CMD[cmd]) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 10).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(cmd ? 2 : 0); }
CMD[cmd](pos).catch(e => { console.error('エラー：' + (e?.message || e)); process.exit(1); });
