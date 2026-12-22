// おまかせ機能（2026-12-14）の共通部分：シムを同じプロセスで走らせて、細かい記録（R.log）ごと受け取る。
// シム本体（js/*）は読み込むだけで書きかえない。設定の書き方は tools/evsim_cli.mjs の build と同じ（SCHEMA.md）。
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { build, runAll } from '../evsim_cli.mjs';
export { runAll };
export const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const J = f => pathToFileURL(path.join(ROOT, 'js', f)).href;
let SIM = null;
export async function loadSim() {
  if (SIM) return SIM;
  const spec = await import(J('spec.js')), mass = await import(J('mass.js')), run = await import(J('run.js')), th = await import(J('thermal.js')), track = await import(J('track.js')), trn = await import(J('trans.js')), phys = await import(J('physics.js')), iw = await import(J('icewear.js'));
  SIM = { ...spec, ...mass, ...run, ...th, ...track, ...trn, ...phys, ...iw };
  SIM.TH0 = { ...SIM.TH };
  return SIM;
}
const clone = o => JSON.parse(JSON.stringify(o));
// 1本走らせる。run = { car, course|cycle|man, set, opt, laps, tmax }
export async function runDeep(run) {
  const sim = await loadSim(); Object.assign(sim.TH, sim.TH0);
  const { S, opt, TH } = build(sim, run); Object.assign(sim.TH, TH);
  const spec = { ...opt, laps: run.laps || 1 };
  if (run.course) spec.course = run.course; else if (run.cycle) spec.cycle = run.cycle; else if (run.man) spec.man = run.man; else spec.course = 'oka_lim';
  const tmax = run.tmax || (spec.cycle ? 4000 : spec.man ? 60 : 900 * spec.laps);
  const S2 = clone(S), o = sim.runToEnd(S2, spec, tmax);
  return { S: S2, spec, res: o.res, R: o.R, log: o.R.log };
}
// 1周目の計測中の記録だけ（距離が0に戻ったところで切る）。T を渡すと、距離を中心線の点の間まで細かくする（記録の s は点の間隔 約2 m 刻みのため）
export function lapLog(log, T) {
  const L = []; let smax = -1; for (const r of log) { if (!r.meas) continue; if (r.s < smax - 50) break; smax = Math.max(smax, r.s); L.push(r); }
  if (T && T.TX) for (const r of L) { const i = r.ti, d = (r.x - T.X[i]) * T.TX[i] + (r.y - T.Y[i]) * T.TY[i]; r.s0 = r.s; r.s = r.s + Math.max(-T.ds, Math.min(T.ds, d)); }
  for (let i = 1; i < L.length; i++) if (L[i].s < L[i - 1].s) L[i].s = L[i - 1].s + 1e-6;   // 増える順にそろえる
  return L;
}
// 距離 s での時刻（線形補間）。L は距離の増える順
export function tAtS(L, s) { let lo = 0, hi = L.length - 1; if (s <= L[0].s) return L[0].t; if (s >= L[hi].s) return L[hi].t; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L[m].s <= s) lo = m; else hi = m; } const a = L[lo], b = L[hi]; return a.t + (b.t - a.t) * (s - a.s) / ((b.s - a.s) || 1); }
export function valAtS(L, s, k) { let lo = 0, hi = L.length - 1; if (s <= L[0].s) return L[0][k]; if (s >= L[hi].s) return L[hi][k]; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L[m].s <= s) lo = m; else hi = m; } const a = L[lo], b = L[hi], f = (s - a.s) / ((b.s - a.s) || 1); return a[k] + (b[k] - a[k]) * f; }
export const r1 = (x, d = 1) => x == null || !Number.isFinite(x) ? null : +x.toFixed(d);
export function arg(name, def) { const a = process.argv, i = a.indexOf('--' + name); return i < 0 ? def : a[i + 1]; }
export const flag = name => process.argv.includes('--' + name);
export function pos() { const a = process.argv.slice(2), o = []; for (let i = 0; i < a.length; i++) { if (a[i].startsWith('--')) { if (!['--json', '--quick', '--all'].includes(a[i])) i++; continue; } o.push(a[i]); } return o; }
// 表を文字で並べる
export function table(head, rows) {
  const w = s => [...String(s ?? '')].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
  const W = head.map((h, i) => Math.max(w(h), ...rows.map(r => w(r[i]))));
  const pad = (s, n) => String(s ?? '') + ' '.repeat(Math.max(0, n - w(s)));
  return [head.map((h, i) => pad(h, W[i])).join('  '), W.map(n => '-'.repeat(n)).join('  '), ...rows.map(r => r.map((c, i) => pad(c, W[i])).join('  '))].join('\n');
}
// 直接動かされたか（/mnt/project-files がリンクなので、実際の場所どうしで比べる）
import fs from 'fs';
export function isMain(url) { try { return fs.realpathSync(fileURLToPath(url)) === fs.realpathSync(process.argv[1]); } catch { return false; } }
