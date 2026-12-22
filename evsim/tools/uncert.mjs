// 不確かさの見える化（提案書 D1）：推定値に幅を持たせ、結果がどれだけ動くかを調べる
//  1) 感度：推定パラメーターを1つずつ下限・上限に振る（トルネード図の元データ）
//  2) まとめて振る：全パラメーターを幅の中で乱数で同時に振り、結果の 5〜95% の幅（誤差帯）を出す
// 使い方：node tools/uncert.mjs [車種...] [--n 40] [--quick]
//   例：node tools/uncert.mjs m3 gt3      （既定は m3 と gt3）
//   --quick：WLTC を省く（コースと試験だけ）
// 出力：validation/out/uncert_<車種>.json と validation/out/uncert.md
// 幅はすべて推定（「この値は±何%くらい不確か」という見立て）。公表値（寸法・出力・車重）は幅を小さく、推定値は大きくしている。
import fs from 'fs';
import { defaults, PRESETS, calibrateBase } from '../js/spec.js';
import { massProps } from '../js/mass.js';
import { runToEnd } from '../js/run.js';

const args = process.argv.slice(2), opt = { n: 40, quick: false }, cars = [];
for (let i = 0; i < args.length; i++) { if (args[i] === '--n') opt.n = +args[++i]; else if (args[i] === '--quick') opt.quick = true; else cars.push(args[i]); }
if (!cars.length) cars.push('m3', 'gt3');

// パラメーターと幅（相対 rel＝±割合、abs＝±絶対値）。kind：veh＝車両設定、tgt＝質量・重心・慣性の目標、run＝走らせ方
const PARAMS = [
  { k: 'fr', n: 'タイヤのグリップ μ', rel: .10 },
  { k: 'Cf', n: '前タイヤのコーナリングスティフネス', rel: .20 },
  { k: 'Cr', n: '後タイヤのコーナリングスティフネス', rel: .20 },
  { k: 'h', kind: 'tgt', n: '重心高', rel: .10 },
  { k: 'Iz', kind: 'tgt', n: 'ヨー慣性', rel: .15 },
  { k: 'm', kind: 'tgt', n: '車重', rel: .03 },
  { k: 'front', kind: 'tgt', n: '前軸の荷重配分', abs: .02 },
  { k: 'kf', n: '前ばね', rel: .15 }, { k: 'kr', n: '後ばね', rel: .15 },
  { k: 'arb', n: 'スタビ剛性', rel: .25 },
  { k: 'zeta', n: 'ダンパーの減衰比', rel: .30 },
  { k: 'Ks', n: '操舵系のねじれ剛性', rel: .30 },
  { k: 'csF', n: '前の横力コンプライアンスステア', rel: .50 },
  { k: 'CdA', n: '空気抵抗 CdA', rel: .10 },
  { k: 'crr', n: '転がり抵抗係数', rel: .30 },
  { k: 'ClA', n: 'ダウンフォース ClA', rel: .20, only: v => (v.ClA || 0) > 0 },
  { k: 'etaM', n: 'モーター＋インバーター効率', abs: .03, only: v => v.pt !== 'ice' },
  { k: 'planMul', kind: 'run', n: '運転ロボットの速度計画（横G）', rel: .05 },
];
const OUT = [
  { k: 'lapRef', n: '岡山 お手本', u: 's', f: 2 }, { k: 'lapLim', n: '岡山 限界', u: 's', f: 2 }, { k: 'kur', n: '暗峠 全開', u: 's', f: 2 },
  { k: 't100', n: '0-100km/h', u: 's', f: 2 }, { k: 'stop', n: '60→0 停止距離', u: 'm', f: 2 }, { k: 'Kus', n: 'US勾配（準静的）', u: '°/G', f: 2 },
  { k: 'wltc', n: 'WLTC 電費', u: 'Wh/km', f: 1, ev: true },
];

function build(cls, mod) {
  const S = defaults(cls), v = S.veh, P = PRESETS[cls];
  if (v.crr == null) v.crr = .010;
  for (const [k, x] of Object.entries(mod)) if (k in v || k === 'crr' || k === 'ClA') v[k] = x;
  const tm = mod._tgt;
  if (tm) {
    if (P.target) calibrateBase(S, { ...P.target, ...tm });
    else {   // 目標のない車：ベース車体の値を直接ずらす（部品はそのまま）
      const d0 = massProps(S);
      if (tm.m) v.m0 = Math.round(v.m0 + (tm.m - d0.m));
      if (tm.h) v.h0 = Math.round(v.h0 + (tm.h - d0.hs * 1000) * d0.m / v.m0);
      if (tm.Iz) v.Iz0 = Math.round(Math.max(300, v.Iz0 + (tm.Iz - d0.Iz)));
      if (tm.front != null) v.x0 = Math.round(v.x0 - (tm.front - d0.front / 100) * v.L * d0.m / v.m0);
    }
  }
  return S;
}
function base(cls) { const S = defaults(cls), d = massProps(S), P = PRESETS[cls]; return { S, d, tgt: P.target || { m: d.m, front: d.front / 100, h: d.hs * 1000, Iz: d.Iz } }; }
function evaluate(cls, mod, runMod) {
  const S = build(cls, mod), d = massProps(S), r = {}, ro = { planMul: runMod.planMul ?? 1 };
  const lap = (c) => { const x = runToEnd(build(cls, mod), { course: c, ...ro }, 900).res; return x.failed ? NaN : x.lap; };
  r.lapRef = lap('oka_ref'); r.lapLim = lap('oka_lim'); r.kur = lap('kur_lim');
  r.t100 = runToEnd(build(cls, mod), { man: 'accel', v: 100 }, 30).res.t100 || NaN;
  r.stop = runToEnd(build(cls, mod), { man: 'brake', v: 60, amp: 1 }, 12).res.stops[0]?.d ?? NaN;
  r.Kus = d.Kus;
  if (!opt.quick && S.veh.pt !== 'ice') { const x = runToEnd(build(cls, mod), { cycle: 'wltc' }, 2000).res; r.wltc = x.whkm; }
  return r;
}
function modOf(cls, p, x, b) {   // x：-1〜+1（幅のどこか）
  const v = b.S.veh, mod = {}, run = {};
  if (p.kind === 'tgt') { const v0 = b.tgt[p.k]; mod._tgt = { [p.k]: p.rel ? v0 * (1 + x * p.rel) : v0 + x * p.abs }; }
  else if (p.kind === 'run') run[p.k] = 1 + x * (p.rel || 0);
  else { const v0 = v[p.k] ?? (p.k === 'crr' ? .010 : 0); mod[p.k] = p.rel ? v0 * (1 + x * p.rel) : v0 + x * p.abs; }
  return { mod, run };
}
const merge = (a, b) => ({ mod: { ...a.mod, ...b.mod, _tgt: { ...(a.mod._tgt || {}), ...(b.mod._tgt || {}) } }, run: { ...a.run, ...b.run } });
// 乱数（再現できるよう種を固定）
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pct = (a, q) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return NaN; const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

const md = [`# 不確かさの見える化（${new Date().toISOString().slice(0, 10)}、tools/uncert.mjs）`, '', '推定パラメーターの幅はすべて推定です。結果の幅は「この程度の不確かさがある」という目安で、実車との差ではありません。', ''];
for (const cls of cars) {
  if (!PRESETS[cls]) { console.log('不明な車種', cls); continue; }
  const b = base(cls), ps = PARAMS.filter(p => !p.only || p.only(b.S.veh)), outs = OUT.filter(o => !o.ev || (b.S.veh.pt !== 'ice' && !opt.quick));
  const t0 = Date.now(), r0 = evaluate(cls, {}, {});
  console.log(`${cls}: 基準`, JSON.stringify(r0));
  const sens = [];
  for (const p of ps) {
    const lo = modOf(cls, p, -1, b), hi = modOf(cls, p, 1, b);
    const rl = evaluate(cls, lo.mod, lo.run), rh = evaluate(cls, hi.mod, hi.run);
    sens.push({ k: p.k, n: p.n, w: p.rel ? `±${p.rel * 100}%` : `±${p.abs}`, lo: rl, hi: rh });
    console.log(`  ${p.n}: ` + outs.map(o => `${o.n} ${(rl[o.k] - r0[o.k]).toFixed(o.f)}/${(rh[o.k] - r0[o.k]).toFixed(o.f)}`).join('・'));
  }
  const mc = [];
  for (let j = 0; j < opt.n; j++) {
    let m = { mod: { _tgt: {} }, run: {} };
    for (const p of ps) m = merge(m, modOf(cls, p, 2 * rnd() - 1, b));
    mc.push(evaluate(cls, m.mod, m.run));
  }
  const band = {}; for (const o of outs) band[o.k] = { base: r0[o.k], p5: pct(mc.map(r => r[o.k]), .05), p50: pct(mc.map(r => r[o.k]), .5), p95: pct(mc.map(r => r[o.k]), .95), fail: mc.filter(r => !Number.isFinite(r[o.k])).length };
  const res = { cls, name: PRESETS[cls].s || PRESETS[cls].n, date: new Date().toISOString(), n: opt.n, params: ps.map(p => ({ k: p.k, n: p.n, rel: p.rel, abs: p.abs })), base: r0, sens, band, mc };
  fs.writeFileSync(new URL(`../validation/out/uncert_${cls}.json`, import.meta.url), JSON.stringify(res));
  console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  // 表：結果の幅、各結果に効くパラメーターの上位3つ
  md.push(`## ${res.name}（${cls}）`, '', `まとめて振った ${opt.n} 回の 5〜95% の幅：`, '', '| 結果 | 基準 | 5% | 95% | 幅（±%） | 効きの大きい推定値（上位3つ、±の変化） |', '|---|---:|---:|---:|---:|---|');
  for (const o of outs) {
    const bd = band[o.k], w = (bd.p95 - bd.p5) / 2 / Math.abs(bd.base) * 100;
    const top = sens.map(s => ({ n: s.n, d: Math.max(Math.abs(s.lo[o.k] - r0[o.k]), Math.abs(s.hi[o.k] - r0[o.k])) || 0 })).filter(s => Number.isFinite(s.d)).sort((a, c) => c.d - a.d).slice(0, 3);
    md.push(`| ${o.n}（${o.u}） | ${r0[o.k]?.toFixed(o.f)} | ${bd.p5.toFixed(o.f)} | ${bd.p95.toFixed(o.f)} | ${w.toFixed(1)} | ${top.map(t => `${t.n} ${t.d.toFixed(o.f)}`).join('、')}${bd.fail ? `（完走できなかった回 ${bd.fail}）` : ''} |`);
  }
  md.push('');
}
if (cars.length) fs.writeFileSync(new URL('../validation/out/uncert.md', import.meta.url), md.join('\n') + '\n');
console.log(md.join('\n'));
