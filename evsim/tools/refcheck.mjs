// 公開データとの自動照合（提案書 D2）：validation/data/reference.json の基準値と evsim を比べ、合否を出す
// 使い方：node tools/refcheck.mjs [--quick]   （--quick：シャシダイナモを省く）
// 出力：validation/out/refcheck.md と画面。合否は許容幅（tol）の中かどうか。「参考」は合否に数えない
// 変更のたびに走らせて、結果が大きく動いていないかを確かめる（回帰テスト）
import fs from 'fs';
import { defaults, PRESETS } from '../js/spec.js';
import { massProps } from '../js/mass.js';
import { runToEnd } from '../js/run.js';
const REF = JSON.parse(fs.readFileSync(new URL('../validation/data/reference.json', import.meta.url), 'utf8'));
const quick = process.argv.includes('--quick'), G = 9.81, rows = [];
const add = (kind, item, sim, ref, tol, note = '', info = false) => {
  const err = (sim - ref) / ref, ok = Number.isFinite(sim) && Math.abs(err) <= tol;
  rows.push({ kind, item, sim, ref, err, tol, ok, info, note });
};
// 1) 走行抵抗：evsim の F = 0.6·CdA·v² + crr·m·g（＋ブレーキ・駆動系の引きずりなし）と、EPA の目標係数（試験重量）を比べる
for (const r of REF.roadload) {
  const S = defaults(r.cls), v = S.veh, m = r.etw_lb * .4536;
  for (const kmh of [30, 60, 90, 120]) {
    const u = kmh / 3.6, mph = kmh / 1.609344, Fepa = (r.A + r.B * mph + r.C * mph * mph) * 4.44822, Fsim = .6 * v.CdA * u * u + ((v.crr ?? .010) + (v.crrV || 0) * u) * m * G;
    add('走行抵抗', `${r.name} ${kmh}km/h（N）`, Fsim, Fepa, REF.roadloadTol, `CdA ${v.CdA}・crr ${v.crr ?? .010}${v.crrV ? '＋' + v.crrV + '·v' : ''}・試験重量 ${m.toFixed(0)} kg`, r.only === 'info');
  }
}
// 2) 加速
for (const a of REF.accel) { const x = runToEnd(defaults(a.cls), { man: 'accel', v: 100 }, 30).res; add('0-100km/h', `${PRESETS[a.cls].s}（s）`, x.t100, a.t100, a.tol, a.note || ''); }
// 3) シャシダイナモの電費（電池から）。試験重量に合わせ、補機電力を足す
if (!quick) for (const c of REF.cycle) {
  const S = defaults(c.cls), d = massProps(S); S.veh.m0 += Math.round(REF.cycleCond.massKg - d.m);
  const rl = REF.cycleCond.roadload, mT = REF.cycleCond.massKg;   // 走行抵抗は試験車の EPA 目標係数に合わせる
  if (rl) Object.assign(S.veh, { crr: rl.A * 4.44822 / (mT * G), crrV: rl.B * 4.44822 / .44704 / (mT * G), CdA: rl.C * 4.44822 / .44704 ** 2 / .6 });
  const x = runToEnd(S, { cycle: c.cycle, aux: REF.cycleCond.auxKw }, 2500).res;
  add('電費', `${PRESETS[c.cls].s} ${c.cycle.toUpperCase()}（Wh/km）`, x.whkm, c.whkm, c.tol, `${c.note}。試験重量 ${REF.cycleCond.massKg} kg・補機 ${REF.cycleCond.auxKw} kW・走行抵抗は 2020 年式の EPA 係数`);
}
// 4) ラップタイム（参考）
for (const l of REF.lap) { const x = runToEnd(defaults(l.cls), { course: l.course }, 900).res, mid = (l.range[0] + l.range[1]) / 2; add('ラップ', `${PRESETS[l.cls].s} ${l.course}（s）`, x.lap, mid, (l.range[1] - l.range[0]) / 2 / mid, l.src, l.only === 'info'); }

const judged = rows.filter(r => !r.info), pass = judged.filter(r => r.ok).length;
const md = [`# 公開データとの照合（${new Date().toISOString().slice(0, 10)}、tools/refcheck.mjs）`, '', `合格 ${pass}／${judged.length}（参考 ${rows.length - judged.length} 件は数えない）。基準値の出典は validation/data/reference.json。`, '',
  '| 種類 | 項目 | evsim | 基準 | 差 | 許容 | 判定 | 備考 |', '|---|---|---:|---:|---:|---:|---|---|',
  ...rows.map(r => `| ${r.kind} | ${r.item} | ${r.sim.toFixed(1)} | ${r.ref.toFixed(1)} | ${(r.err * 100).toFixed(1)}% | ±${(r.tol * 100).toFixed(0)}% | ${r.info ? '参考' : r.ok ? '○' : '×'} | ${r.note} |`)];
fs.mkdirSync(new URL('../validation/out/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../validation/out/refcheck.md', import.meta.url), md.join('\n') + '\n');
console.log(md.join('\n'));
