#!/usr/bin/env node
// グリップと運転の余裕の見分け方（2026-12-14 おまかせ機能 A3）
//  node tools/auto/tell.mjs <車> [コース=oka_lim] [--d 0.05] [--json]
// 影響度マップで1位・2位だった「タイヤのグリップ」と「運転の余裕」は、どちらもラップを同じくらい遅くするので、
// ラップタイムや区間タイムだけでは区別できない。ここでは、それぞれを同じ割合だけ下げた走りを作り、
// コーナーごとの「ブレーキの強さ（最大の減速G）」「最低速度」「立ち上がりの加速G」がどう変わるかの“指紋”を比べる。
// 実走の記録（GPS 10Hz 以上のロガー）で同じ3つを測れば、どちらが足りないかの見当がつく。
import { runDeep, lapLog, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
import { corners } from './corners.mjs';

function exitAcc(L, c) { const s0 = c.s, s1 = c.s + Math.max(20, c.fullThrAfter ?? 40); const w = L.filter(r => r.s >= s0 && r.s <= s1); return w.length ? Math.max(...w.map(r => r.ax)) : null; }
export async function tell(car, course, d = .05) {
  const runs = { base: {}, grip: { set: { 'veh.fr*': 1 - d } }, margin: { opt: { planMul: 1 - d } } }, R = {};
  for (const [k, x] of Object.entries(runs)) { const o = await runDeep({ car, course, ...x }), L = lapLog(o.log, o.R.T); R[k] = { lap: o.res.lap, L, C: corners(L, o.R.T, o.S) }; }
  const B = R.base.C, rows = B.map(c => {
    const f = k => R[k].C.reduce((best, q) => Math.abs(q.s - c.s) < Math.abs(best.s - c.s) ? q : best, R[k].C[0]);
    const g = f('grip'), m = f('margin');
    return { name: c.name, s: c.s, base: { dec: c.decG, vmin: c.vMin, acc: r1(exitAcc(R.base.L, c), 2) },
      grip: { dec: r1(g.decG - c.decG, 2), vmin: r1(g.vMin - c.vMin, 1), acc: r1(exitAcc(R.grip.L, g) - exitAcc(R.base.L, c), 2) },
      margin: { dec: r1(m.decG - c.decG, 2), vmin: r1(m.vMin - c.vMin, 1), acc: r1(exitAcc(R.margin.L, m) - exitAcc(R.base.L, c), 2) } };
  });
  const avg = (k, q) => { const a = rows.filter(r => r.base.dec > .3).map(r => r[k][q]).filter(x => x != null); return r1(a.reduce((p, x) => p + x, 0) / (a.length || 1), 3); };
  return { car, course, d, lap: { base: R.base.lap, grip: R.grip.lap, margin: R.margin.lap }, rows,
    summary: { grip: { dec: avg('grip', 'dec'), vmin: avg('grip', 'vmin'), acc: avg('grip', 'acc') }, margin: { dec: avg('margin', 'dec'), vmin: avg('margin', 'vmin'), acc: avg('margin', 'acc') } } };
}
async function main() {
  const [car, course = 'oka_lim'] = pos(); if (!car) { console.error('使い方: node tools/auto/tell.mjs <車> [コース] [--d 0.05]'); process.exit(2); }
  const o = await tell(car, course, +arg('d', .05));
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(`${car} ${course}：基準 ${r1(o.lap.base, 2)} s／グリップ −${o.d * 100}% ${r1(o.lap.grip, 2)} s／運転の余裕 −${o.d * 100}% ${r1(o.lap.margin, 2)} s`);
  console.log(table(['コーナー', '基準 減速G', '最低km/h', '立上りG', 'グリップ↓ 減速G', '最低', '立上り', '余裕↓ 減速G', '最低', '立上り'],
    o.rows.map(r => [r.name, r.base.dec, r.base.vmin, r.base.acc, r.grip.dec, r.grip.vmin, r.grip.acc, r.margin.dec, r.margin.vmin, r.margin.acc])));
  console.log(`\nブレーキで曲がるコーナーの平均：グリップ↓＝減速G ${o.summary.grip.dec}・最低 ${o.summary.grip.vmin} km/h・立上り ${o.summary.grip.acc} G／余裕↓＝減速G ${o.summary.margin.dec}・最低 ${o.summary.margin.vmin} km/h・立上り ${o.summary.margin.acc} G`);
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
