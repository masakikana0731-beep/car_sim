#!/usr/bin/env node
// 効く場所マップ（2026-12-14 おまかせ機能 A2）
//  node tools/auto/where.mjs <車> [コース=oka_lim] [--vars grip,margin,mass,power,aero] [--json]
// 値を1つ変えた走りと基準の走りを、コース上の同じ距離でそろえて引き算し、
// 「どのコーナーの、ブレーキ・頂点まで・立ち上がり・直線のどこで何秒変わったか」に分ける。
// 影響度マップは「1周で何秒」だけだったので、その秒がどこから来るかを見る道具。
import { runDeep, lapLog, tAtS, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
import { corners } from './corners.mjs';

export const VARS = {
  grip: { n: 'タイヤのグリップ −5%', set: () => ({ 'veh.fr*': .95 }) },
  margin: { n: '運転の余裕 −5%（コーナーで使う横G）', opt: () => ({ planMul: .95 }) },
  mass: { n: '重さ +5%', set: (S, m) => ({ 'tgt.m': m * 1.05 }) },
  power: { n: '出力 −10%', set: S => S.veh.pt === 'ice' ? { 'ice.tq*': .9 } : { 'veh.pF*': .9, 'veh.pR*': .9, 'veh.tqF*': .9, 'veh.tqR*': .9 } },
  aero: { n: '空気抵抗 +10%', set: () => ({ 'veh.CdA*': 1.1 }) },
};

export async function where(car, course, keys, base0 = {}) {
  const b = await runDeep({ car, course, ...base0 }), LB = lapLog(b.log, b.R.T), C = corners(LB, b.R.T, b.S);
  const m = LB.length ? b.S && (await import('./core.mjs')).loadSim().then(sim => sim.massProps(b.S).m) : null, mass = await m;
  const end = LB.at(-1).s;
  // 区間の区切り：直線 → ブレーキ（踏み始め〜頂点）→ 立ち上がり（頂点〜全開）
  const Z = []; let s = LB[0].s;
  for (const c of C) {
    const sb = c.sBrake ?? c.s, se = c.fullThrAfter != null ? c.s + c.fullThrAfter : c.s;
    if (sb > s + 5) Z.push({ k: '直線', n: `→${c.name}`, s0: s, s1: sb });
    if (c.s > sb + 1 && c.s > s) Z.push({ k: 'ブレーキ', n: c.name, s0: Math.max(sb, s), s1: c.s });
    if (se > c.s + 1) Z.push({ k: '立ち上がり', n: c.name, s0: Math.max(c.s, s), s1: se });
    s = Math.max(s, se);
  }
  if (end > s + 5) Z.push({ k: '直線', n: '→ゴール', s0: s, s1: end });
  const out = { base: b.res.lap, zones: Z.map(z => ({ ...z, s0: r1(z.s0, 0), s1: r1(z.s1, 0), tBase: r1(tAtS(LB, z.s1) - tAtS(LB, z.s0), 2) })), vars: [] };
  for (const k of keys) {
    const V = VARS[k]; if (!V) throw new Error('知らない変化: ' + k);
    const set = { ...(base0.set || {}), ...(V.set ? V.set(b.S, mass) : {}) }, opt = { ...(base0.opt || {}), ...(V.opt ? V.opt() : {}) };
    const o = await runDeep({ car, course, set, opt }), LV = lapLog(o.log, o.R.T);
    if (o.res.failed || !LV.length) { out.vars.push({ k, n: V.n, failed: true }); continue; }
    const d = Z.map(z => (tAtS(LV, z.s1) - tAtS(LV, z.s0)) - (tAtS(LB, z.s1) - tAtS(LB, z.s0)));
    const byK = {}; Z.forEach((z, i) => byK[z.k] = (byK[z.k] || 0) + d[i]);
    out.vars.push({ k, n: V.n, lap: o.res.lap, dLap: r1(o.res.lap - b.res.lap, 3), dZone: d.map(x => r1(x, 3)), byKind: Object.fromEntries(Object.entries(byK).map(([a, x]) => [a, r1(x, 3)])) });
  }
  return out;
}

async function main() {
  const [car, course = 'oka_lim'] = pos(); if (!car) { console.error('使い方: node tools/auto/where.mjs <車> [コース] [--vars grip,margin,mass,power,aero]'); process.exit(2); }
  const keys = String(arg('vars', 'grip,margin,mass,power,aero')).split(',');
  const o = await where(car, course, keys, { set: JSON.parse(arg('set', '{}')) });
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(`${car} ${course}：基準 ${r1(o.base, 2)} s`);
  const V = o.vars.filter(v => !v.failed);
  console.log(table(['区間', '場所', '基準 s', ...V.map(v => v.k)], o.zones.map((z, i) => [z.k, z.n, z.tBase, ...V.map(v => (v.dZone[i] >= 0 ? '+' : '') + v.dZone[i].toFixed(2))])));
  console.log('\n合計（局面ごと）');
  for (const v of V) console.log(`  ${v.n}：1周 ${v.dLap >= 0 ? '+' : ''}${v.dLap} s ＝ ` + Object.entries(v.byKind).map(([a, x]) => `${a} ${x >= 0 ? '+' : ''}${x}`).join('・'));
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
