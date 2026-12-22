#!/usr/bin/env node
// コーナー診断（2026-12-14 おまかせ機能 A1）
//  node tools/auto/corners.mjs <車> [コース=oka_lim] [--set json] [--opt json] [--log 記録.csv] [--json]
// 1周の記録から、コーナーごとに「ブレーキを踏み始めた所・最低速度・全開に戻した所・タイヤをどれだけ使い切ったか」を出し、
// そのコーナーの速さを決めているもの（グリップ／運転の余裕／立ち上がりのトラクション／パワー）を印で付ける。
// --log を付けると、実走の記録の最低速度と比べて、コーナーごとの「グリップ×余裕」の目安を出す（(v実/vシム)²）。
import fs from 'fs';
import { runDeep, lapLog, r1, arg, flag, pos, table, loadSim } from './core.mjs'; import { isMain } from './core.mjs';

export function corners(L, T, S) {
  // 頂点の候補：前後 60 m の中で速度がいちばん低く、近くで横G 0.3G 以上（ブレーキで曲がるコーナー）
  // ＋前後 60 m の中で横G がいちばん大きく 0.5G 以上（全開や軽いアクセル戻しで抜けるコーナー）
  const N = L.length, win = (i, m) => { let a = i, b = i; while (a > 0 && L[i].s - L[a - 1].s <= m) a--; while (b < N - 1 && L[b + 1].s - L[i].s <= m) b++; return [a, b]; };
  const cand = [];
  for (let i = 1; i < N - 1; i++) {
    const [a, b] = win(i, 60); let mn = true, mx = true, ayNear = 0;
    for (let j = a; j <= b; j++) { if (L[j].v < L[i].v - 1e-9) mn = false; if (Math.abs(L[j].ay) > Math.abs(L[i].ay) + 1e-9) mx = false; if (Math.abs(L[j].s - L[i].s) < 15) ayNear = Math.max(ayNear, Math.abs(L[j].ay)); }
    if (mn && ayNear > .3) cand.push({ i, k: 'min' }); else if (mx && Math.abs(L[i].ay) > .5) cand.push({ i, k: 'ay' });
  }
  const ap = [];
  for (const c of cand) { const near = ap.find(q => Math.abs(L[q.i].s - L[c.i].s) < (c.k === 'ay' || q.k === 'ay' ? 60 : 30)); if (!near) ap.push(c); else if (c.k === 'min' && near.k === 'ay') { near.i = c.i; near.k = 'min'; } }
  const out = [];
  ap.forEach((c, n) => {
    const ia = c.i, a = L[ia], prevA = n ? ap[n - 1].i : 0, nextA = n < ap.length - 1 ? ap[n + 1].i : N - 1;
    // ブレーキを踏み始めた所：頂点から戻って、最後にアクセルを踏んでいた所（thr>0.3）の次でブレーキが入った所
    let ib = ia; while (ib > prevA && L[ib].brk <= .02 && L[ia].s - L[ib].s < 80) ib--;
    let ibs = -1;
    if (L[ib].brk > .02) { while (ib > prevA && L[ib - 1].thr <= .3) ib--; for (let j = ib; j <= ia; j++) if (L[j].brk > .02) { ibs = j; break; } }
    // 全開に戻した所
    let ie = ia; while (ie < nextA && L[ie].thr < .95) ie++; if (L[ie].thr < .95) ie = -1;
    const i0 = ibs >= 0 ? ibs : Math.max(prevA, ia - 20), i1 = ie >= 0 ? ie : Math.min(nextA, ia + 20), seg = L.slice(i0, i1 + 1);
    const useApex = Math.max(...L.slice(Math.max(0, ia - 4), ia + 5).map(r => r.use)), useAvg = seg.reduce((q, r) => q + r.use, 0) / seg.length;
    const ayPk = Math.max(...seg.map(r => Math.abs(r.ay)));
    const exit = ie >= 0 ? L.slice(ia, ie + 1) : [], tcsT = exit.filter(r => r.tcs).length * .05, useExit = exit.length ? Math.max(...exit.map(r => r.use)) : 0;
    const brakeSeg = ibs >= 0 ? L.slice(ibs, ia + 1) : [], dec = brakeSeg.length ? Math.max(...brakeSeg.map(r => -r.ax)) : 0, absT = brakeSeg.filter(r => r.abs).length * .05;
    const gIn = ibs >= 0 ? L[ibs].gear : a.gear, gMin = Math.min(...seg.map(r => r.gear || 99));
    const fz0 = L[0].Fz.reduce((q, f) => q + f, 0) / 4, fzMin = Math.min(...seg.map(r => Math.min(...r.Fz))) / fz0;
    const nm = T.secs?.find(q => a.s >= q.s0 && a.s < q.s1)?.n || '';
    const lim = c.k === 'ay' && a.thr > .95 ? '全開で抜ける' : useApex >= .95 ? 'グリップ' : useApex >= .88 ? 'ほぼグリップ' : '余裕あり';
    const ex = ie > ia ? (tcsT > .15 || useExit > .97 ? 'トラクション' : 'パワー') : '—';
    out.push({ name: nm, s: r1(a.s, 0), vEntry: r1(L[i0].v), sBrake: ibs >= 0 ? r1(L[ibs].s, 0) : null, brakeLen: ibs >= 0 ? r1(a.s - L[ibs].s, 0) : 0,
      decG: r1(dec, 2), absS: r1(absT, 2), vMin: r1(a.v), ayPk: r1(ayPk, 2), useApex: r1(useApex, 2), useAvg: r1(useAvg, 2), lim,
      fullThrAfter: ie > ia ? r1(L[ie].s - a.s, 0) : null, vExit: r1(L[i1].v), exitLim: ex, tcsS: r1(tcsT, 2), gearIn: gIn, gearApex: a.gear, gearMin: gMin === 99 ? null : gMin, rpm: a.rpm ? Math.round(a.rpm) : null, fzMinPct: r1(fzMin * 100, 0),
      t: r1(L[i1].t - L[i0].t, 2) });
  });
  return out;
}
// 1周の時間の使い方
export function phases(L) {
  const P = { ブレーキ: 0, コーナー: 0, 全開: 0, 加速: 0, 惰行: 0 }, G = {};
  for (let i = 1; i < L.length; i++) { const r = L[i], dt = r.t - L[i - 1].t; const k = r.brk > .05 ? 'ブレーキ' : Math.abs(r.ay) > .3 && r.thr < .95 ? 'コーナー' : r.thr > .95 ? '全開' : r.thr > .05 ? '加速' : '惰行'; P[k] += dt; if (r.gear) G[r.gear] = (G[r.gear] || 0) + dt; }
  const tot = L.at(-1).t - L[0].t, use = L.reduce((q, r) => q + (r.use > .95 ? .05 : 0), 0);
  return { tot, phase: P, gear: G, atLimit: use };
}

async function main() {
  const [car, course = 'oka_lim'] = pos(); if (!car) { console.error('使い方: node tools/auto/corners.mjs <車> [コース] [--set json] [--opt json] [--log 記録.csv] [--json]'); process.exit(2); }
  const set = JSON.parse(arg('set', '{}')), opt = JSON.parse(arg('opt', '{}'));
  const o = await runDeep({ car, course, set, opt }), T = o.R.T, L = lapLog(o.log, T), C = corners(L, T, o.S), ph = phases(L);
  let logCmp = null;
  if (arg('log')) {   // 実走の記録の最低速度と比べる
    const sim = await loadSim(), ph2 = await import('../../js/phonelog.js'), Cd = sim.COURSES.find(q => q.id === course);
    const pl = ph2.phoneToCourse(ph2.parsePhoneLog(fs.readFileSync(arg('log'), 'utf8')), Cd.track);
    logCmp = C.map(c => { const w = pl.L.filter(r => Math.abs(r.x - c.s) < 40); if (!w.length) return null; const vr = Math.min(...w.map(r => r.v)); return { name: c.name, s: c.s, vSim: c.vMin, vLog: r1(vr), gripXmargin: r1((vr / c.vMin) ** 2, 3) }; });
  }
  if (flag('json')) { console.log(JSON.stringify({ car, course, lap: o.res.lap, corners: C, phases: ph, log: logCmp }, null, 1)); return; }
  console.log(`${car} ${course}：1周 ${r1(o.res.lap, 2)} s`);
  console.log(table(['コーナー', '頂点m', '進入', '踏む長さm', '減速G', '最低', '横G', 'タイヤ使用', '決め手', '全開まで m', '立ち上がり', 'ギア 進入→最低', '軽い輪%'],
    C.map(c => [c.name, c.s, c.vEntry, c.brakeLen, c.decG, c.vMin, c.ayPk, c.useApex, c.lim, c.fullThrAfter ?? '—', c.exitLim, c.gearIn ? `${c.gearIn}→${c.gearMin}` : '', c.fzMinPct])));
  const P = ph.phase, tot = ph.tot;
  console.log('\n時間の使い方：' + Object.entries(P).map(([k, x]) => `${k} ${r1(x)} s（${r1(100 * x / tot, 0)}%）`).join('・') + `・タイヤを 95% 以上使っていた時間 ${r1(ph.atLimit)} s`);
  if (Object.keys(ph.gear).length > 1) console.log('ギアごとの時間：' + Object.entries(ph.gear).map(([g, x]) => `${g}速 ${r1(x)} s`).join('・'));
  if (logCmp) { console.log('\n実走の記録との比べ（最低速度）'); console.log(table(['コーナー', 'シム', '記録', '(記録/シム)²'], logCmp.filter(Boolean).map(c => [c.name, c.vSim, c.vLog, c.gripXmargin]))); }
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
