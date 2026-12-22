#!/usr/bin/env node
// 全車の成績表（2026-12-14 おまかせ機能 A8）
//  node tools/auto/perf.mjs [車,車,...] [--set json] [--json]
// 0-100 km/h、100 km/h からの急制動の距離（ブレーキ踏力 1.5＝いちばん強く）、岡山の1周、WLTC の燃費・電費、最高速（エンジン車は計算、EV はリミッター）
import { runAll, runDeep, loadSim, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
import { gearChart } from './gearchart.mjs';
export async function perf(cars, set = {}) {
  const runs = cars.flatMap(c => [{ id: c + '|acc', car: c, man: 'accel', set, tmax: 30 }, { id: c + '|lap', car: c, course: 'oka_lim', set }, ...(c === 'f2004' || c === 'gt3' || c === 'fe3' ? [] : [{ id: c + '|wltc', car: c, cycle: 'wltc_jp', set }])]);
  const out = await runAll({ runs }, { workers: 3 }), R = Object.fromEntries(out.runs.map(r => [r.id, r]));
  const sim = await loadSim(), rows = [];
  for (const c of cars) {
    const S = sim.defaults(c), ice = S.veh.pt === 'ice', w = R[c + '|wltc']?.res;
    let top = null; if (ice) { try { top = (await gearChart(c, set)).top.kmh; } catch { } }
    const bk = await runDeep({ car: c, man: 'brake', set, opt: { v: 100, amp: 1.5 }, tmax: 8 }), st = bk.R.rec?.stops?.[0] ?? bk.res.stops?.[0];   // 急制動は記録の stops（要約には出ない）
    const lim = S.veh.vmax; if (top && lim) top = Math.min(top, lim);
    rows.push({ car: c, name: S.name || c, pt: S.veh.pt, t100: r1(R[c + '|acc']?.res?.t100, 2) || null, brake100_m: r1(st?.d), lap: r1(R[c + '|lap']?.res?.lap, 2),
      wltc: w ? (ice ? { kmL: r1(w.kmL) } : { whkm: r1(w.whkm, 0) }) : null, top: top ?? lim ?? null, topKind: ice ? '計算（レッドライン・抵抗・リミッターの低いほう）' : 'リミッター' });
  }
  return { sim: out.sim, rows };
}
async function main() {
  const sim = await loadSim(), cars = (pos()[0] || Object.keys(sim.PRESETS).join(',')).split(',');
  const o = await perf(cars, JSON.parse(arg('set', '{}')));
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(table(['車', '0-100 s', '100→0 m', '岡山 s', 'WLTC日本', '最高速 km/h'], o.rows.map(r => [r.car, r.t100 ?? '—', r.brake100_m ?? '—', r.lap ?? '—', r.wltc ? (r.wltc.kmL != null ? r.wltc.kmL + ' km/L' : r.wltc.whkm + ' Wh/km') : '—', r.top ?? '—'])));
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
