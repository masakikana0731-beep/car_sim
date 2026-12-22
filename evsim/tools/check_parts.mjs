// 部品プリセットの確認（Node.js 18以上）：node tools/check_parts.mjs
// 普通（std）に各プリセットを1つずつ付け替え、質量・0-100km/h・岡山1周（お手本）を比べる
import { defaults } from '../js/spec.js';
import { massProps } from '../js/mass.js';
import { runToEnd } from '../js/run.js';
import { COURSES } from '../js/track.js';
import { SLOTS, applyPart } from '../js/parts.js';
const base = process.argv[2] || 'std', lap = process.argv.includes('--lap');
const c0 = COURSES[0];
function meas(S) {
  const d = massProps(S), a = runToEnd(S, { man: 'accel', v: 100 }, 30).res;
  let s = `${d.m.toFixed(0)} kg・前軸 ${d.front.toFixed(1)}%・US ${d.Kus.toFixed(2)}・0-100 ${Number.isFinite(a.t100) ? a.t100.toFixed(2) : '—'} s`;
  if (lap) { const r = runToEnd(S, { course: c0.id }, 600).res; s += `・${c0.name} ${r.failed ? '中断' : r.lap.toFixed(2) + ' s'}`; }
  return s;
}
console.log(`${base} そのまま: ${meas(defaults(base))}`);
for (const sl of SLOTS) {
  // 読み戻し→同じ値で付け替えても変わらないこと
  const S0 = defaults(base), r = sl.read(S0);
  if (r) { const S1 = defaults(base); applyPart(S1, sl.k, 'x', {}, r); const bad = Object.keys(S0.veh).filter(k => typeof S0.veh[k] === 'number' && Math.abs(S1.veh[k] - S0.veh[k]) > Math.max(.01 * Math.abs(S0.veh[k]), .011)); if (bad.length) console.log(`  ! ${sl.k}: 読み戻した値で付け替えると変わる項目 ${bad.join(',')}`); }
  for (const [id, n] of sl.presets) { const S = defaults(base); applyPart(S, sl.k, 'b:' + id); console.log(`  ${sl.n}｜${n}: ${meas(S)}`); }
  if (sl.none) { const S = defaults(base); applyPart(S, sl.k, 'none'); console.log(`  ${sl.n}｜なし: ${meas(S)}`); }
}
