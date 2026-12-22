#!/usr/bin/env node
// シムの走りを「スマホ・ロガーの記録」の形の CSV に書き出す（2026-12-14 おまかせ機能 A11）
//  node tools/auto/export_log.mjs <車> [course] [--out file.csv] [--hz 10] [--noise 0] [--seed 1] [--check]
// 列：time(s), lat, lon, altitude(m), speed(km/h), lateral_g, longitudinal_g, throttle, brake, gear, rpm, distance(m)
// 使いみち：①自分の走りの記録と同じ道具（RaceChrono・表計算）でシムを見る ②記録の読み込み（js/phonelog.js）の確認。--noise で GPS の誤差（m、ガウス）を足せる
// --check：書いた CSV を js/phonelog.js でもう一度読み、シムと重ねて速度のずれ（km/h）を出す（往復の確認）
import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
import { runDeep, loadSim, ROOT, r1, arg, flag, pos } from './core.mjs'; import { isMain } from './core.mjs';
const DEG = Math.PI / 180, RE = 6378137;
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
export async function exportLog(car, course = 'oka_lim', { hz = 10, noise = 0, seed = 1, set = {} } = {}) {
  const sim = await loadSim(), PL = await import(pathToFileURL(path.join(ROOT, 'js', 'phonelog.js')).href);
  const C = sim.COURSES.find(q => q.id === course); if (!C) throw new Error('コースがありません: ' + course);
  const g = PL.GEO[C.track] || sim.extGeo?.(C.track); if (!g) throw new Error('このコースは緯度経度に戻せません: ' + course);
  const o = await runDeep({ car, course, set }), R = rng(seed), gauss = () => Math.sqrt(-2 * Math.log(R() || 1e-9)) * Math.cos(2 * Math.PI * R());
  const lines = ['time,lat,lon,altitude,speed (km/h),lateral_g,longitudinal_g,throttle,brake,gear,rpm,distance'];
  let last = -1e9, d0 = null;
  for (const r of o.log) {
    if (r.t - last < 1 / hz - 1e-9) continue; last = r.t;
    const x = r.x + (noise ? noise * gauss() : 0), y = r.y + (noise ? noise * gauss() : 0);
    const xe = (x - g.bx) / g.ax, ys = (-y - g.by) / g.ay, lat = g.lat0 - ys / (DEG * RE), lon = g.lon0 + xe / (DEG * RE * Math.cos(g.lat0 * DEG));
    if (d0 == null) d0 = r.s;
    lines.push([r.t.toFixed(2), lat.toFixed(7), lon.toFixed(7), (r.z ?? 0).toFixed(1), r.v.toFixed(2), (r.ay ?? 0).toFixed(3), (r.ax ?? 0).toFixed(3), (r.thr ?? 0).toFixed(2), (r.brk ?? 0).toFixed(2), r.gear ?? '', r.rpm != null ? Math.round(r.rpm) : '', (r.s - d0).toFixed(1)].join(','));
  }
  const csv = lines.join('\n') + '\n';
  // 往復の確認
  const ph = PL.phoneToCourse(PL.parsePhoneLog(csv), C.track), L = o.log.filter(r => r.meas).map(r => ({ x: r.s, v: r.v })), c = PL.compareWithSim(ph, L, sim.getTrack(C.track));
  return { csv, rows: lines.length - 1, lapSim: r1(o.res.lap, 2), check: { lap: r1(ph.lap, 2), nLaps: ph.nLaps, onTrack: r1(ph.onTrack, 3), rms_kmh: r1(c?.rms, 2), dv_kmh: r1(c?.dv, 2) } };
}
async function main() {
  const [car, course] = pos(); if (!car) { console.error('使い方: node tools/auto/export_log.mjs <車> [course] [--out f.csv] [--hz 10] [--noise 0]'); process.exit(2); }
  const o = await exportLog(car, course || 'oka_lim', { hz: +arg('hz', 10), noise: +arg('noise', 0), seed: +arg('seed', 1), set: JSON.parse(arg('set', '{}')) });
  const out = arg('out', `${car}_${course || 'oka_lim'}_sim.csv`); fs.writeFileSync(out, o.csv);
  console.log(`${out}：${o.rows} 行（シムの1周 ${o.lapSim} s）`);
  if (flag('check')) console.log(`読み直し：1周 ${o.check.lap} s・${o.check.nLaps} 周・コースの上 ${o.check.onTrack}・速度のずれ RMS ${o.check.rms_kmh} km/h（平均 ${o.check.dv_kmh}）`);
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
