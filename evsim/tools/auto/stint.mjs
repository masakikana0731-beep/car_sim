#!/usr/bin/env node
// 何周も続けて走ると、どこから落ちるか（2026-12-14 おまかせ機能 A7）
//  node tools/auto/stint.mjs <車> [course] [--laps 8] [--set json] [--json]
// 周ごとのタイム、その周の最高温度（エンジン車：水温・油温・ミッション油・クラッチ／EV：素子・電池・出力の絞り）、最後のタイヤ・ブレーキの状態、使った燃料・電気
import { runDeep, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
export async function stint(car, course = 'oka_lim', laps = 8, set = {}) {
  const o = await runDeep({ car, course, laps, set }), L = o.log, ice = !!o.S.ice;
  // 周の境目：計測中の距離が戻ったところ
  const per = []; let cur = null, smax = -1;
  for (const r of L) { if (!r.meas) continue; if (!cur || r.s < smax - 50) { cur = { rows: [] }; per.push(cur); smax = -1; } smax = Math.max(smax, r.s); cur.rows.push(r); }
  const mx = (rows, f) => { let m = -Infinity; for (const r of rows) { const x = f(r); if (x != null && x > m) m = x; } return m === -Infinity ? null : r1(m); };
  const lapT = o.res.laps || [];
  const rows = per.map((p, i) => ice ? { lap: i + 1, t: r1(lapT[i], 2), Tc: mx(p.rows, r => r.ic?.Tc), To: mx(p.rows, r => r.ic?.To), Ttr: mx(p.rows, r => r.ic?.Ttr), Tcl: mx(p.rows, r => r.ic?.Tcl), vmax: mx(p.rows, r => r.v) }
    : { lap: i + 1, t: r1(lapT[i], 2), Tj: mx(p.rows, r => r.Tj), Tb: mx(p.rows, r => r.Tb), derMin: r1(Math.min(...p.rows.map(r => r.der ?? 1)), 2), vmax: mx(p.rows, r => r.v) });
  const best = Math.min(...rows.map(r => r.t).filter(Boolean)); for (const r of rows) r.d = r1(r.t - best, 2);
  const ex = o.res.ext || {};
  return { car, course, laps, ice, rows, end: { tyre: ex.tyre ? { T: ex.tyre.T, grip: ex.tyre.grip, W: ex.tyre.W } : null, brake: ex.brake ? { T: ex.brake.T, fade: ex.brake.fade } : null },
    fuelL: r1(o.res.fuelL, 2), Ekwh: r1(o.res.Ekwh, 2), failed: !!o.res.failed };
}
async function main() {
  const [car, course] = pos(); if (!car) { console.error('使い方: node tools/auto/stint.mjs <車> [course] [--laps 8]'); process.exit(2); }
  const o = await stint(car, course || 'oka_lim', +arg('laps', 8), JSON.parse(arg('set', '{}')));
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(`${car} ${o.course} ${o.laps}周` + (o.failed ? '（途中で止まった）' : ''));
  if (o.ice) console.log(table(['周', 'タイム', '最速との差', '水温', '油温', 'ミッション油', 'クラッチ', '最高速'], o.rows.map(r => [r.lap, r.t, r.d, r.Tc, r.To, r.Ttr, r.Tcl, r.vmax])));
  else console.log(table(['周', 'タイム', '最速との差', '素子℃', '電池℃', '出力の絞り(最小)', '最高速'], o.rows.map(r => [r.lap, r.t, r.d, r.Tj, r.Tb, r.derMin, r.vmax])));
  console.log('最後：タイヤ', JSON.stringify(o.end.tyre), '／ブレーキ', JSON.stringify(o.end.brake), o.ice ? (o.fuelL != null ? `／燃料 ${o.fuelL} L` : '') : `／電気 ${o.Ekwh} kWh`);
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
