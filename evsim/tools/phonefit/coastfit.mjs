#!/usr/bin/env node
// ニュートラル惰行（コーストダウン）のログから、空気抵抗 CdA と転がり抵抗 crr を合わせる（2026-12-16 追加）
//  node tools/phonefit/coastfit.mjs <車> <ログ…> [--mass 本当の重さ kg] [--json 結果.json] [--qh ρ/2] [--seg auto|mark|obd]
//  例）node tools/phonefit/coastfit.mjs nvan coast_day1.csv --mass 1010 --json coast.json
//
// やり方
//  1. 惰行の区間を見つける：ログの印（mark 列の coast〜coast_end）→ なければ OBD（回転数がアイドル・アクセル全閉）→ なければ GPS だけ（ゆっくり減速するまっすぐ）
//  2. GPS のドップラー速度の傾きから減速度、GPS の上下の速さ（vd）から坂を出す
//  3. 力の釣り合い  m_eff·(−dv/dt) − m·g·sinθ = crr·m·g（＋crrV·u·m·g）＋ (ρ/2)·CdA·(u ± 風)²  を、往復をまとめて最小二乗で解く
//     往復があれば、残った坂と風（行きと帰りで符号が逆）も一緒に解いて消す
//  4. 区間を選び直して（ブートストラップ）90% の幅を出す
// m_eff は車の重さ＋車輪 4 本の回転の重さ（シムと同じ It/R²）。ニュートラルなのでエンジンの回転の重さは入れない
import fs from 'fs';
import { runAll } from '../evsim_cli.mjs';
import { massProps } from '../../js/mass.js';
import { parseLog, median, quant, smoothT, G } from './lib.mjs';
import { isTab5, parseTab5, series, qHalfOf } from './tab5.mjs';

const args = process.argv.slice(2), flags = {}, pos = [];
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a.startsWith('--')) { const k = a.slice(2); flags[k] = (i + 1 < args.length && !args[i + 1].startsWith('--')) ? args[++i] : true; } else pos.push(a); }
const [car, ...files] = pos; if (!car || !files.length) { console.log('使い方：node tools/phonefit/coastfit.mjs <車> <ログ…> [--mass kg] [--json 結果.json]'); process.exit(1); }
const F = (x, d = 3) => x == null || !Number.isFinite(x) ? '—' : x.toFixed(d), log = flags.quiet ? () => {} : console.log, warn = [];

const ex = await runAll({ runs: [{ car, man: 'brake', norun: true, exportS: true }] }, { workers: 1 }), S = ex.runs[0].S, V = S.veh;
const mSim = massProps(S).m, m = +(flags.mass ?? mSim), R = V.tr / 1000, mEff = m + 4 * (V.It || 0) / (R * R), crrV = V.crrV || 0;
if (!flags.mass) warn.push(`重さはシムの車の ${F(mSim, 0)} kg を使いました。乗った人・荷物・燃料を足した本当の重さを --mass で入れてください（重さが 5% ずれると CdA が 5% ずれます。crr は重さあたりなのでほとんど変わりません）`);

// ── 1. 読む・区間を探す ──
const segs = [], envAll = { baro: [], tair: [], rh: [] }; let hasVd = false;
for (const file of files) {
  const tx = fs.readFileSync(file, 'utf8'), q = isTab5(tx) ? parseTab5(tx) : { ...parseLog(tx), marks: [], obd: {}, env: {} };
  const gps = q.gps.filter(p => Number.isFinite(p.v)); if (gps.length < 50) { warn.push(`${file}：GPS の速度が少なすぎます`); continue; }
  for (const k of ['baro', 'tair', 'rh']) for (const p of q.env?.[k] || []) envAll[k].push(p.v);
  if (gps.some(p => Number.isFinite(p.vd))) hasVd = true;
  const T = gps.map(p => p.t), Vv = gps.map(p => p.v);
  const ranges = [];
  const mode = flags.seg || 'auto';
  // (a) 印
  if ((mode === 'auto' || mode === 'mark') && q.marks?.length) {
    let a = null; for (const mk of q.marks) { if (/^coast$/i.test(mk.m)) a = mk.t; else if (/^coast_end$/i.test(mk.m) && a != null) { ranges.push([a, mk.t, 'mark']); a = null; } }
  }
  // (b) OBD：回転数がアイドル近く（ニュートラル）かつアクセル全閉が 8 秒以上
  if (!ranges.length && (mode === 'auto' || mode === 'obd') && q.obd?.rpm?.length > 50) {
    const rpm = series(q.obd.rpm), tps = q.obd.tps?.length ? series(q.obd.tps) : () => NaN, idle = median(q.obd.rpm.map(p => p.v).filter(x => x < 1200)) || 800;
    const tpsMin = q.obd.tps?.length ? quant(q.obd.tps.map(p => p.v), .02) : NaN;
    let a = null;
    for (let k = 0; k < T.length; k++) {
      const n = rpm(T[k]), th = tps(T[k]), on = Number.isFinite(n) && n < idle * 1.2 && Vv[k] > 25 / 3.6 && !(th > tpsMin + 2);
      if (on && a == null) a = T[k]; if (!on && a != null) { if (T[k] - a > 8) ranges.push([a, T[k], 'obd']); a = null; }
    }
  }
  // (c) GPS だけ：まっすぐで、減速度 0.005〜0.12 G がなめらかに 10 秒以上
  if (!ranges.length && mode !== 'mark' && mode !== 'obd') {
    const dv = smoothT(T, Vv.map((v, k) => k ? (v - Vv[k - 1]) / ((T[k] - T[k - 1]) || 1) : 0), 1.5);
    let a = null;
    for (let k = 1; k < T.length; k++) {
      const d = -dv[k] / G, on = d > .005 && d < .12 && Vv[k] > 25 / 3.6;
      if (on && a == null) a = T[k]; if (!on && a != null) { if (T[k] - a > 10) ranges.push([a, T[k], 'gps']); a = null; }
    }
    if (ranges.length) warn.push('惰行の区間を GPS だけで探しました（印も OBD もない）。ブレーキを軽く踏んでいた所が混ざると crr が大きく出ます。mark 列の印をおすすめします');
  }
  for (const [ta, tb, how] of ranges) {
    const P = gps.filter(p => p.t >= ta + 1 && p.t <= tb - .5 && p.v > 20 / 3.6); if (P.length < 30) continue;
    // まっすぐか（向きの変化が 8° 以内）
    const hd = P.map(p => p.hdg).filter(Number.isFinite);
    let turn = 0; if (hd.length > 5) { const d = (a, b) => ((b - a + 540) % 360) - 180; turn = Math.abs(d(median(hd.slice(0, 5)), median(hd.slice(-5)))); }
    if (turn > 8) { warn.push(`${F(ta, 0)} s からの区間は向きが ${F(turn, 0)}° 変わるので外しました（まっすぐな道で）`); continue; }
    segs.push({ file, how, ta, tb, P, hdg: hd.length ? median(hd) : null });
  }
}
if (!segs.length) throw new Error('惰行の区間が見つかりません。mark 列に coast と coast_end の印を入れるか、--seg を指定してください');

// ── 2. 減速度と坂 ──
const pts = [];   // {seg, u, dec(m/s²), sinG}
segs.forEach((sg, si) => {
  const t = sg.P.map(p => p.t), u = sg.P.map(p => p.v), n = t.length;
  const vdS = hasVd ? smoothT(t, sg.P.map(p => Number.isFinite(p.vd) ? p.vd : 0), 2.0) : null;
  const hw = .75;   // 傾きを測る窓の半分 s
  for (let k = 0; k < n; k++) {
    if (t[k] - t[0] < hw || t[n - 1] - t[k] < hw) continue;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, c = 0;
    for (let j = k; j >= 0 && t[k] - t[j] <= hw; j--) { const x = t[j] - t[k]; sx += x; sy += u[j]; sxx += x * x; sxy += x * u[j]; c++; }
    for (let j = k + 1; j < n && t[j] - t[k] <= hw; j++) { const x = t[j] - t[k]; sx += x; sy += u[j]; sxx += x * x; sxy += x * u[j]; c++; }
    const slope = (c * sxy - sx * sy) / (c * sxx - sx * sx); if (!Number.isFinite(slope)) continue;
    const sinG = vdS ? Math.max(-.15, Math.min(.15, -vdS[k] / Math.max(u[k], 1))) : 0;
    if (k % 2) continue;   // 隣どうしはほぼ同じなので間引く
    pts.push({ seg: si, u: sy / c, dec: -slope, sinG });
  }
});
// 向き：最初の区間の向きに近いものを +1、反対を −1（向きがなければ全部 +1）
const h0 = segs.find(s => s.hdg != null)?.hdg;
segs.forEach(s => { s.dir = h0 == null || s.hdg == null ? 1 : Math.abs(((s.hdg - h0 + 540) % 360) - 180) < 90 ? 1 : -1; });
const both = segs.some(s => s.dir > 0) && segs.some(s => s.dir < 0);
if (!both) warn.push('片道だけです。坂と風が消せないので、crr と CdA に坂と風の分が混ざります。同じ場所を往復してください');
if (!hasVd) warn.push('GPS の上下の速さ（vd）がありません。坂は往復の平均でしか消せません');

// ρ/2
const qh = +(flags.qh ?? (qHalfOf(median(envAll.baro), median(envAll.tair), median(envAll.rh)) ?? .6));
if (!flags.qh && !envAll.baro.length) warn.push('気圧・気温の記録がないので、空気の密度はシムの既定（ρ = 1.2）を使いました。気温が 10℃ ちがうと CdA が 3〜4% ずれます');

// ── 3. 最小二乗 ──
// y = m_eff·dec − m·g·sinθ − crrV·u·m·g = A + C·u² + s·(D + E·u)
function solve(P) {
  const cols = both ? 4 : 2, X = [], Y = [];
  for (const p of P) { const s = segs[p.seg].dir, y = mEff * p.dec - m * G * p.sinG - crrV * p.u * m * G; X.push(both ? [1, p.u * p.u, s, s * p.u] : [1, p.u * p.u]); Y.push(y); }
  const A = Array.from({ length: cols }, () => new Array(cols).fill(0)), b = new Array(cols).fill(0);
  for (let k = 0; k < X.length; k++) for (let i = 0; i < cols; i++) { b[i] += X[k][i] * Y[k]; for (let j = 0; j < cols; j++) A[i][j] += X[k][i] * X[k][j]; }
  // ガウスの消去法
  for (let i = 0; i < cols; i++) { let p = i; for (let r = i + 1; r < cols; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r; [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]; for (let r = i + 1; r < cols; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < cols; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; } }
  const x = new Array(cols).fill(0); for (let i = cols - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < cols; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  const [a0, c2, d0 = 0, e1 = 0] = x, w = c2 > 0 ? e1 / (2 * c2) : 0;
  const crr = (a0 - c2 * w * w) / (m * G), CdA = c2 / qh;
  let rs = 0; for (let k = 0; k < X.length; k++) { const yh = X[k].reduce((s, v, i) => s + v * x[i], 0); rs += (Y[k] - yh) ** 2; }
  return { crr, CdA, wind: w, gradeLeft: d0 / (m * G) * 100, rmsN: Math.sqrt(rs / X.length) };
}
const fit = solve(pts);
// ブートストラップ（区間ごと）
let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const bc = [], bd = [];
for (let b = 0; b < 300; b++) {
  const pick = segs.map(() => Math.floor(rnd() * segs.length)); const P = []; for (const si of pick) for (const p of pts) if (p.seg === si) P.push(p);
  const dirs = new Set(pick.map(i => segs[i].dir)); if (both && dirs.size < 2) continue;
  try { const r = solve(P); if (Number.isFinite(r.crr) && Number.isFinite(r.CdA)) { bc.push(r.crr); bd.push(r.CdA); } } catch { }
}
const ci = a => a.length > 20 ? [quant(a, .05), quant(a, .95)] : null, cC = ci(bc), cD = ci(bd);

// ── おまけ：OBD の車速と回転数の確かめ（同じファイルに OBD があれば） ──
const obdChk = [];
for (const file of files) {
  const tx = fs.readFileSync(file, 'utf8'); if (!isTab5(tx)) continue; const q = parseTab5(tx);
  if (q.obd.vss.length > 30) { const gv = series(q.gps.map(p => ({ t: p.t, v: p.v * 3.6 }))), r = []; for (const p of q.obd.vss) { const g = gv(p.t); if (g > 40) r.push(p.v / g); } if (r.length > 20) obdChk.push({ file, vssRatio: median(r) }); }
}

// ── 出力 ──
log(`惰行の区間：${segs.length}（${[...new Set(segs.map(s => ({ mark: '印', obd: 'OBD', gps: 'GPS だけ' })[s.how]))].join('・')}で検出）・${both ? '往復あり' : '片道だけ'}・坂：${hasVd ? 'GPS の上下の速さ' : '往復の平均だけ'}`);
log(`重さ ${F(m, 0)} kg（回転の分を入れて ${F(mEff, 0)} kg）・空気の密度 ρ = ${F(2 * qh, 3)} kg/m³`);
log(`CdA（空気抵抗）：${F(fit.CdA, 3)} m²${cD ? `（90% の幅 ${F(cD[0], 3)}〜${F(cD[1], 3)}）` : ''}　シムの今の値 ${F(V.CdA, 3)}`);
log(`crr（転がり抵抗）：${F(fit.crr, 4)}${cC ? `（90% の幅 ${F(cC[0], 4)}〜${F(cC[1], 4)}）` : ''}　シムの今の値 ${F(V.crr ?? .010, 4)}${crrV ? `（速さに比例する分 crrV ${crrV} はシムの値のまま）` : ''}`);
if (both) log(`往復で消した分：風 ${F(fit.wind, 1)} m/s（行きの向かい風を＋）・坂の残り ${F(fit.gradeLeft, 2)} %`);
log(`当てはまり：力の残差 RMS ${F(fit.rmsN, 0)} N`);
for (const o of obdChk) log(`OBD の車速 ÷ GPS の速度：${F(o.vssRatio, 3)}（1 からのずれ＝メーターの誤差やタイヤの外径。回転数からギア比を確かめるときに使う）`);
for (const w of warn) log('注意：' + w);
log(`シムに入れるなら：--set '{"veh.CdA":${F(fit.CdA, 3)},"veh.crr":${F(fit.crr, 4)}}'`);
if (flags.json) { fs.writeFileSync(flags.json, JSON.stringify({ format: 'coastfit/1', car, fit: { 'veh.CdA': fit.CdA, 'veh.crr': fit.crr, CdACI: cD, crrCI: cC }, wind: fit.wind, gradeLeft: fit.gradeLeft, rmsN: fit.rmsN, mass: m, mEff, qh, both, hasVd, segs: segs.map(s => ({ file: s.file, how: s.how, ta: s.ta, tb: s.tb, dir: s.dir, v0: s.P[0].v * 3.6, v1: s.P.at(-1).v * 3.6 })), obd: obdChk, warn }, null, 1)); log('結果：' + flags.json); }
