#!/usr/bin/env node
// 最終減速比を変えると、サーキットと燃費はどう変わるか（2026-12-14 おまかせ機能 A6）
//  node tools/auto/gearopt.mjs <エンジン車> [course] [--from 0.85 --to 1.15 --n 7] [--cycle wltc] [--set json] [--json]
// ギア比（各段）はそのまま、最終減速比だけを倍率で振る。岡山（既定）の1周と WLTC の km/L を表にする。
import { runAll, loadSim, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
export async function gearOpt(car, course = 'oka_lim', { from = .85, to = 1.15, n = 7, cycle = 'wltc_jp', set = {} } = {}) {
  const sim = await loadSim(), S = sim.defaults(car); if (!S.ice) throw new Error('エンジン車だけ: ' + car);
  const f0 = S.ice.final, ks = Array.from({ length: n }, (_, i) => from + (to - from) * i / (n - 1));
  const runs = ks.flatMap((k, i) => [{ id: 'L' + i, car, course, set: { ...set, 'ice.final': f0 * k } }, { id: 'W' + i, car, cycle, set: { ...set, 'ice.final': f0 * k } }]);
  const out = await runAll({ runs }, { workers: 3 }), R = Object.fromEntries(out.runs.map(r => [r.id, r.res]));
  const rows = ks.map((k, i) => ({ k: r1(k, 3), final: r1(f0 * k, 3), lap: r1(R['L' + i]?.lap, 2), vmax: r1(R['L' + i]?.vmax_kmh), kmL: r1(R['W' + i]?.kmL, 2), shiftsNote: null }));
  const b = rows.find(r => Math.abs(r.k - 1) < 1e-6) || rows[Math.floor(n / 2)];
  for (const r of rows) { r.dLap = r1(r.lap - b.lap, 2); r.dKmL = r1(r.kmL - b.kmL, 2); }
  return { car, course, cycle, final0: f0, rows, best: rows.reduce((a, r) => r.lap < a.lap ? r : a) };
}
async function main() {
  const [car, course] = pos(); if (!car) { console.error('使い方: node tools/auto/gearopt.mjs <エンジン車> [course] [--from .85 --to 1.15 --n 7]'); process.exit(2); }
  const o = await gearOpt(car, course || 'oka_lim', { from: +arg('from', .85), to: +arg('to', 1.15), n: +arg('n', 7), cycle: arg('cycle', 'wltc_jp'), set: JSON.parse(arg('set', '{}')) });
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(`${car}：最終減速比 ${o.final0}（今）を振った結果。${o.course} の1周と ${o.cycle} の燃費`);
  console.log(table(['倍率', '最終減速比', '1周 s', '差 s', '最高速', `${o.cycle} km/L`, '差'], o.rows.map(r => [r.k, r.final, r.lap, r.dLap, r.vmax, r.kmL, r.dKmL])));
  console.log(`いちばん速い：${o.best.final}（${o.best.dLap} s・燃費 ${o.best.dKmL} km/L）`);
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
