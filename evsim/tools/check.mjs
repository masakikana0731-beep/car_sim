// 物理と実コースの確認（Node.js 18以上）：node tools/check.mjs
import { defaults, PRESETS } from '../js/spec.js';
import { massProps } from '../js/mass.js';
import { runToEnd } from '../js/run.js';
import { COURSES } from '../js/track.js';
const only = process.argv.slice(2);
for (const cls of Object.keys(PRESETS)) {
  if (only.length && !only.includes(cls)) continue;
  const S = defaults(cls), d = massProps(S);
  const a = runToEnd(S, { man: 'accel', v: 100 }, 30).res, b = runToEnd(S, { man: 'brake', v: 60, amp: 1 }, 12).res;
  console.log(`${cls}: ${d.m.toFixed(0)} kg・前軸 ${d.front.toFixed(1)}%・US勾配 ${d.Kus.toFixed(2)} °/G・0-100 ${a.t100.toFixed(2)} s・60→0 ${b.stops[0]?.d.toFixed(1)} m`);
  for (const c of COURSES) { const r = runToEnd(S, { course: c.id }, 900).res; console.log(`   ${c.name}: ${r.failed ? '中断' : r.lap.toFixed(2) + ' s'}・最高 ${r.vmax.toFixed(0)} km/h・${r.Ekwh.toFixed(2)} kWh`); }
}
