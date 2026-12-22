#!/usr/bin/env node
// 天気で1周がどう変わるか（2026-12-14 おまかせ機能 A12）。天気の計算そのものは js/ext.js（veh.wx）のまま、表にするだけ
//  node tools/auto/weather.mjs <車,車> [course] [--json]
import { runAll, r1, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
const WX = ['', 'mild', 'hot', 'cold', 'drizzle', 'rain', 'heavy'], NAME = { '': '既定（乾燥・25℃）', mild: '晴れ20℃', hot: '真夏35℃', cold: '冬5℃', drizzle: '小雨2mm/h', rain: '雨10mm/h', heavy: '大雨40mm/h' };
export async function weather(cars, course = 'oka_lim') {
  const runs = cars.flatMap(c => WX.map(w => ({ id: c + '|' + w, car: c, course, set: w ? { 'veh.wx': w } : {} })));
  const out = await runAll({ runs }, { workers: 3 }), R = Object.fromEntries(out.runs.map(r => [r.id, r]));
  return cars.map(c => { const b = R[c + '|']?.res?.lap; return { car: c, rows: WX.map(w => { const q = R[c + '|' + w]?.res || {}; return { wx: w || 'base', name: NAME[w], lap: r1(q.lap, 2), d: r1(q.lap - b, 2), ok: !q.failed, tyreT: q.ext?.tyre?.Tmax ? Math.max(...q.ext.tyre.Tmax) : null }; }) }; });
}
async function main() {
  const [cars, course] = pos(); const o = await weather((cars || 'vitz,nvan,m3').split(','), course || 'oka_lim');
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  for (const c of o) { console.log(c.car); console.log(table(['天気', '1周 s', '差 s', 'タイヤ最高℃'], c.rows.map(r => [r.name, r.lap, r.d, r.tyreT ?? '—']))); console.log(''); }
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
