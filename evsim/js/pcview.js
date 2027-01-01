// PC（pc/server.py）で計算した結果を、いつもの3D・計器・ロガー・結果表で見る（2027-01-01）。
//  pc/server.py から開くと、上部の「PC計算」ボタンから計算を頼める。公開ページでは、載せると決めた結果（results/）があるときだけボタンが出て、見ることだけできる。
//  再生のしくみ：ブラウザの走行オブジェクト（createRun）はそのまま使い、物理の1ステップの代わりに、記録から読んだ状態を P に入れる（run.js の R.feed）。
//  ラップ・区間タイム・ロガー・集計は、ブラウザ版と同じコードがその P を見て計算する。
import { createRun } from './run.js';
import { massProps } from './mass.js';
import { nearest, extGeo } from './track.js';
import { GEO } from './phonelog.js';
import { TH } from './thermal.js';
import { BRK, FUEL, iceDisp } from './ext.js';
import { inverterEval } from './inverter.js';
import { buildEmap } from './emap.js';
import { driveAxles } from './spec.js';
import { mfForWheel, mfCoef } from './tire_mf.js';
import { driveForceMax } from './physics.js';
import { axleTqMax, axleMc, mcV } from './motorfit.js';
import { LT } from './lt_engine.js';
import { buildGGV } from './ggv.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r5 = A => Array.from(A, x => +x.toFixed(5));

/** ブラウザが作ったコースとラインを、PC に渡す仕事の形にする */
export function makeJob(S, spec, name) {
  const R = createRun(S, spec), T = R.T, d = massProps(S), N = T.N;
  if (T.open) throw new Error('今は周回コース（岡山など）だけです');
  const MU = R.plan.MU;
  return { format: 'evsim-pc-job/1', kind: 'lap14', name, cls: S.cls, spec, S, car: { m: d.m, front: d.front / 100, h: d.zcg / 1000, Iz: d.Iz, CdA: S.veh.CdA }, halfWidth: S.veh.Wd / 2000,
    line: { X: r5(R.path.X), Y: r5(R.path.Y), sinG: r5(Array.from(T.GR, g => g / Math.hypot(1, g))), mu: MU ? r5(MU) : Array(N).fill(1), cx: r5(T.X), cy: r5(T.Y), nx: r5(T.NX), ny: r5(T.NY), hw: r5(T.HWa) } };
}

/** 最短ラップの最適化（minlap.py）に渡す仕事。限界線図は表にして渡す */
export function minlapJob(S, spec, name) {
  const J = makeJob(S, spec, name), R = createRun(S, spec), d = massProps(S), g = R.prof.gg, v = S.veh, P = R.P;
  if (!g) throw new Error('この走り方には限界線図がありません（「限界」か「お手本」を選ぶ）');
  const vtop = v.vmax / 3.6 - .5, u = Array.from({ length: 28 }, (_, i) => 3 + (Math.max(vtop, 30) - 3) * i / 27), f = [0, .2, .4, .55, .7, .8, .88, .94, 1], tab = F => r5(f.flatMap(q => u.map(x => F(x, g.ayMax(x) * q))));
  let t = 0; for (let i = 0; i < R.T.N; i++) { const j = (i + 1) % R.T.N; t += 2 * Math.hypot(R.path.X[j] - R.path.X[i], R.path.Y[j] - R.path.Y[i]) / (R.prof.V[i] + R.prof.V[j]); }
  // ax・bx は [f][u] の順に並べる（Python 側は u が先に回る並び）
  return { ...J, kind: 'minlap', V: r5(R.prof.V), K: r5(R.prof.K), lapPlan: t, ggv: { vtop, u: r5(u), f, ay: r5(u.map(x => g.ayMax(x))), ax: tab((x, a) => g.axMax(x, a)), bx: tab((x, a) => g.bxMax(x, a)) },
    car: { ...J.car, L: v.L / 1000, T: v.T / 1000, R: P.R, rsF: d.rsF, rollGrad: d.rollGrad, pitchGrad: d.pitchGrad } };
}

/** 電池の温度（battery.py）に渡す仕事。R：最後まで走った記録（EV のコースか走行モード） */
export function batteryJob(R, reps, name) {
  const P = R?.P, b = P?.bat; if (!b || P.ice || R.pc || !R.finished || R.failed) throw new Error('先に、EV でコースか台上を最後まで走らせてください');
  const L = R.log.filter(r => r.meas), v = R.S.veh, k = b.kwh;
  return { format: 'evsim-pc-job/1', kind: 'battery', name: `${name} ×${reps}`, cls: R.S.cls, spec: R.spec, S: null, reps, t: L.map(r => +r.t.toFixed(3)), P: L.map(r => +r.Pel.toFixed(3)),
    bat: { kwh: k, V: b.V, R: b.R0 ?? b.R, soc0: v.soc0 ?? .9, T0: v.Tb0 ?? 30, cb: TH.cb, kgPerKwh: TH.kgPerKwh },
    cool: { UAb: TH.UAb, uaK: 2, UAch: 2 * TH.UAb, Tch: TH.Tbt - 5, Tbt: TH.Tbt, Qb: TH.Qb, lpm: 20, vol: 8 } };   // uaK・UAch・流量・水の量は推定
}

/** タイヤとブレーキの温度（heat.py）に渡す仕事。R：最後まで走った記録。Es・Eb はタイヤの滑りとブレーキの仕事の積算 [J] */
export function heatJob(R, reps, name) {
  const P = R?.P, X = P?.ext; if (!X?.ty || !X.br || R.pc || !R.finished || R.failed) throw new Error('先に、コースか台上を最後まで走らせてください');
  const L = R.log.filter(r => r.meas && r.Es), K = X.ty.K, B = X.br.B, n = x => +x.toFixed(2);
  return { format: 'evsim-pc-job/1', kind: 'heat', name: `${name} ×${reps}`, cls: R.S.cls, spec: R.spec, S: null, reps, t: L.map(r => +r.t.toFixed(3)), u: L.map(r => +(r.v / 3.6).toFixed(3)),
    Es: [0, 1, 2, 3].map(i => L.map(r => n(r.Es[i]))), Eb: [0, 1].map(j => L.map(r => n(r.Eb[j]))), Fz: [0, 1, 2, 3].map(i => L.map(r => n(r.Fz[i] * 9.81))),
    tyre: { lo: K.win[0], hi: K.win[1], cold: K.cold, hot: K.hot, C: K.C, a: K.a, b: K.b, hr: K.hr, kw: K.kw, wl: K.wl, T0: K.win[0] + 15, kPa: R.S.veh.pTire ?? 230 }, brake: { on: B.on, full: B.full, duct: B.duct, mF: X.br.md[0], mR: X.br.md[1], c: BRK.c, eps: BRK.eps, A: BRK.A, floor: BRK.floor, T0: 80 }, air: { Ta: X.wx.airT, Tr: X.wx.trackT } };
}

/** 素子の温度と電池の電圧も軸にした損失の表（loss3d.py）。[温度][電圧][車速][駆動力] の順 */
export const LOSS_AX = { Tj: [25, 60, 100, 140, 175], Vk: [.8, .9, 1, 1.1], nv: 24, nf: 33 };
export function lossJob(R, reps, name) {
  const J = batteryJob(R, reps, name), P = R.P, L = R.log.filter(r => r.meas), g = LOSS_AX, drv = driveAxles(R.S), r0 = x => Math.round(Math.max(-9e6, Math.min(9e6, x || 0))), M = g.Tj.map(t => g.Vk.map(v => buildEmap(R.S, drv, P.R, t, v, g.nv, g.nf).ax));
  const ax = [0, 1].filter(i => M[0][0][i]), key = ['FxF', 'FxR'];
  return { ...J, kind: 'loss3d', v: L.map(r => +(r.v / 3.6).toFixed(3)), F: ax.map(i => L.map(r => +r[key[i]].toFixed(1))), Tj: g.Tj, Vk: g.Vk, nv: g.nv, nf: g.nf,
    ax: ax.map(i => { const m = M[0][0][i], all = k => M.flatMap(a => a.flatMap(b => Array.from(b[i].map[k], r0))); return { k: m.k, dV: m.map.dV, Fmax: m.map.Fmax, P: all('P'), Li: all('Li'), Lm: all('Lm') }; }),
    th: { Rj: TH.Rj, Cj: TH.Cj, Rw: TH.Rw, Cw: TH.Cw, Cc: TH.Cc, UA0: TH.UA0, UAv: TH.UAv, UAb: TH.UAb, Ta: R.S.veh.airT ?? 25 } };
}
/** 周回を重ねたときのタイム（stint.py）。直前に走ったコースの計画（最短ラップ）と熱を合わせて渡す */
export function stintJob(R, reps, name) {
  if (!R || R.kind !== 'course' || !R.res?.lap && !(R.log || []).length) throw new Error('先に、周回コースを最後まで走らせてください');
  const S = JSON.parse(JSON.stringify(R.S)), H = heatJob(R, reps, name), L = R.log.filter(r => r.meas), ev = !R.P.ice, fu = R.P.ext?.fu;
  return { ...minlapJob(S, { ...R.spec, laps: 1 }, name), kind: 'stint', name: H.name, S: null, reps, heat: H, lap0: L.at(-1).t - L[0].t, mass: R.P.m, fuel: ev || !fu ? 0 : fu.L * .745 * (L.at(-1).t - L[0].t) / R.t, ev: ev ? batteryJob(R, 1, name) : null };
}
const iceOf = S => { const i = S.ice; if (S.veh.pt !== 'ice' || !i) throw new Error('エンジン車を選んでください'); return { TQ: i.TQ, gears: i.gears, final: i.final, eta: i.eta, redline: i.redline, idle: i.idle, disp: iceDisp(i), etaI: i.etaI ?? FUEL.etaI, fmepK: i.fmepK ?? 1, tCut: i.tCut ?? .25 }; };
/** 吸気の温度と気圧（intake.py）、変速中の動き（clutch.py） */
export const intakeJob = (S, spec, name) => ({ ...minlapJob(S, spec, name), kind: 'intake', S: null, ice: iceOf(S) });
export const clutchJob = (S, name) => { const d = massProps(S), v = S.veh, t = v.trans || 'mt'; if (t !== 'mt' && t !== 'seq') throw new Error('MT かシーケンシャルの車だけです'); return { format: 'evsim-pc-job/1', kind: 'clutch', name: name.split('：')[0] + '：変速', cls: S.cls, spec: {}, S: null, ice: iceOf(S), body: { m: d.m, R: (v.tr || 320) / 1000, CdA: v.CdA, crr: v.crr ?? .01, It: v.It ?? 1.1 } }; };
/** 車とタイヤの寸法（chassis.py の計算：限界線図 envelope、ABS abs、予測制御 mpc） */
function chassisOf(S) {
  const v = S.veh, d = massProps(S), L = v.L / 1000, ax = driveAxles(S), R = v.tr / 1000, K = ['PCX1', 'PDX1', 'PDX2', 'PEX1', 'PKX1', 'PKX3', 'RBX1', 'RBX2', 'PCY1', 'PDY1', 'PDY2', 'PEY1', 'PEY2', 'PKY1', 'PKY2', 'RBY1', 'RBY2', 'Fz0'], ty = (C, f) => { const k = v.tir ? mfCoef(v.tir) : mfForWheel(v.fr, C, f, undefined, v.lsens); return Object.fromEntries(K.map(q => [q, k[q]])); };
  const f = (d.cor.FL + d.cor.FR) / 2, r = (d.cor.RL + d.cor.RR) / 2, u = Array.from({ length: 28 }, (_, i) => 3 + (v.vmax / 3.6 - 3) * i / 27), share = ax[0] && ax[1] ? (v.pt === 'ice' ? .5 : axleTqMax(v, 0, ax, 20 / R, R) / (axleTqMax(v, 0, ax, 20 / R, R) + axleTqMax(v, 1, ax, 20 / R, R))) : ax[0] ? 1 : 0, lsd = { torsen: [0, 2], clutch: [150, 2.5], elsd: [50, 3] };
  return { m: d.m, L, a: d.xcg / 1000, h: d.zcg / 1000, T: v.T / 1000, R, Iz: d.Iz, It: v.It ?? 1.1, CdA: v.CdA, ClA: v.ClA || 0, clF: v.clF ?? .45, crr: v.crr ?? .01, bF: v.bF ?? .65, steer: v.steer * Math.PI / 180, ms: d.ms, arm: d.hs - ((v.rchF ?? v.rch) * (L - d.xcg / 1000) + (v.rchR ?? v.rch) * d.xcg / 1000) / 1000 / L, rsF: d.rsF, rcF: (v.rchF ?? v.rch) / 1000, rcR: (v.rchR ?? v.rch) / 1000, FzF: f, FzR: r, sig: v.sig ?? .45, share,
    lsdF: lsd[v.lsdF] || [0, 1], lsdR: lsd[v.lsdR] || [0, 1], u: r5(u), Fmax: u.map(x => +driveForceMax(S, x).toFixed(1)), tF: ty(v.Cf, f), tR: ty(v.Cr, r) };
}
export const envJob = (S, name) => { const d = massProps(S), g = buildGGV(S, d, 1), u = [60, 120, 180].map(k => k / 3.6).filter(x => x < S.veh.vmax / 3.6 * .9), f = Array.from({ length: 11 }, (_, i) => i / 10); return { format: 'evsim-pc-job/1', kind: 'envelope', name: name.split('：')[0] + '：限界', cls: S.cls, spec: {}, S: null, ch: chassisOf(S), us: r5(u), fs: f, ay: r5(u.map(x => g.ayMax(x))), ax: r5(u.flatMap(x => f.map(q => g.axMax(x, g.ayMax(x) * q)))), bx: r5(u.flatMap(x => f.map(q => g.bxMax(x, g.ayMax(x) * q)))) }; };
export const absJob = (S, name) => ({ format: 'evsim-pc-job/1', kind: 'abs', name: name.split('：')[0] + '：ABS', cls: S.cls, spec: {}, S: null, ch: chassisOf(S) });
/** サスの形の種類［一般に知られている分類］。beam＝左右がつながった形 */
const SUS = { gr86: ['strut', 'dw'], m3: ['dw', 'dw'], atto3: ['strut', 'dw'], i5n: ['strut', 'dw'], gt3: ['dw', 'dw'], fe3: ['dw', 'dw'], f2004: ['dw', 'dw'] };
export function kcJob(S, name) {
  const v = S.veh, d = massProps(S), L = v.L / 1000, [f, r] = SUS[S.cls] || ['strut', 'beam'], g = (kind, front) => ({ kind, front: +front, R: v.tr / 1000, T: v.T / 1000, trail: front ? v.mt / 1000 : 0, scrub: front ? v.ko / 1000 : .02, rc: (front ? v.rchF ?? v.rch : v.rchR ?? v.rch) / 1000, cam: front ? v.cgF : v.cgR, toe: front ? v.bsF : v.bsR, lon: front ? v.adF * d.hs / (L * v.bF) : -v.adR * d.hs / (L * (1 - v.bF)), Fz: (front ? d.cor.FL + d.cor.FR : d.cor.RL + d.cor.RR) / 2 });
  return { format: 'evsim-pc-job/1', kind: 'kc', name: name.split('：')[0] + '：サス', cls: S.cls, spec: {}, S: null, F: g(f, true), R: g(r, false) };
}
/** コースの標高・左右の傾き・形（course.py） */
export function courseJob(S, spec, name) {
  const R = createRun(S, spec), T = R.T, id = String(T.id), geo = GEO[id] || extGeo(id); if (!geo) throw new Error('この場所の位置が登録されていません（岡山・暗峠・鈴鹿だけ）');
  const b = T.open ? { format: 'evsim-pc-job/1', line: { X: r5(R.path.X), Y: r5(R.path.Y), sinG: Array(T.N).fill(0), mu: Array(T.N).fill(1), cx: r5(T.X), cy: r5(T.Y), nx: r5(T.NX), ny: r5(T.NY), hw: r5(T.HWa) }, K: r5(R.prof.K) } : minlapJob(S, spec, name);
  return { ...b, kind: 'course', name: name.split('：').slice(1).join('：') || name, cls: S.cls, spec, S: null, closed: T.open ? 0 : 1, Z: r5(T.Z), geo: { lat0: geo.lat0, lon0: geo.lon0, ax: geo.ax, bx: geo.bx, ay: geo.ay, by: geo.by } };
}
/** 車のデータの検査（carcheck.py） */
export function carJob(S, name) {
  const v = S.veh, d = massProps(S), ice = v.pt === 'ice';
  return { format: 'evsim-pc-job/1', kind: 'carcheck', name: name.split('：')[0] + '：データの検査', cls: S.cls, spec: {}, S: null, ice: ice ? iceOf(S) : null, car: { L: v.L, T: v.T, tr: v.tr, CdA: v.CdA, crr: v.crr ?? .01, h: d.zcg, fr: v.fr, Cf: v.Cf, Cr: v.Cr, bF: v.bF, kf: v.kf, kr: v.kr, zeta: v.zeta, vmax: v.vmax, etaM: v.etaM ?? .9, m: d.m, Iz: d.Iz, a: d.xcg, mu: v.mu, P: (v.pF || 0) + (v.pR || 0), pF: v.pF || 0, pR: v.pR || 0, tqF: v.tqF || 0, tqR: v.tqR || 0 } };
}
/** モーターの電流制御（motor.py）。前後にモーターがある車は、出力の大きいほう */
export function motorJob(S, name) {
  const v = S.veh, ax = driveAxles(S), i = ax[1] && (v.pR || 0) >= (ax[0] ? v.pF || 0 : 0) ? 1 : 0; if (v.pt === 'ice') throw new Error('EV を選んでください');
  const mc = axleMc(v, i, ax), q = LT.defaults(), P = (i ? v.pR : v.pF) || 0, rpm = v.vmax / 3.6 * 1.03 / q.rw * q.gear * 30 / Math.PI, T = axleTqMax(v, i, ax, 5, v.tr / 1000) / (q.gear * q.geff);
  return { format: 'evsim-pc-job/1', kind: 'motor', name: name.split('：')[0] + (i ? '：後モーター' : '：前モーター'), cls: S.cls, spec: {}, S: null, mc: { pp: mc.pp, psi: mc.psi, ld: mc.ld, lq: mc.lq, rs: mc.rs, imax: mc.imax, vload: mcV(mc), lqs: mc.lqs ?? 0, tmag: mc.tmag ?? 20, amag: mc.amag ?? 0 }, rpmMax: rpm, Tmax: T, Pmax: P };
}
export const mpcJob = (S, spec, name) => ({ ...minlapJob(S, spec, name), kind: 'mpc', ch: chassisOf(S) });
/** エンジンの暖まり方（warm.py）。R：最後まで走った記録（台上の WLTC など） */
export function warmJob(R, name) {
  if (!R || R.pc || !R.finished || R.failed || !R.P.ice) throw new Error('先に、エンジン車でコースか台上（WLTC など）を最後まで走らせてください');
  const L = R.log.filter(r => r.meas && r.rpm != null), k = Math.max(1, Math.ceil(L.length / 20000)), A = L.filter((_, i) => i % k === 0), n = f => A.map(r => +f(r).toFixed(3));
  if (A.length < 20) throw new Error('エンジンの記録がありません'); return { format: 'evsim-pc-job/1', kind: 'warm', name, cls: R.S.cls, spec: R.spec, S: null, ice: iceOf(R.S), vmax: R.S.veh.vmax, t: n(r => r.t), v: n(r => r.v / 3.6), rpm: n(r => r.rpm), Tq: n(r => Math.max(0, r.Tq || 0)), thr: n(r => r.thr || 0) };
}
/** 実際の日の天気（weather.py）。場所は公開のコースの位置だけ */
const PLACE = { oka: [34.915, 134.221], kur: [34.664, 135.667], suz: [34.843, 136.541] };
export function weatherJob(S, spec, name, day) {
  const k = Object.keys(PLACE).find(p => (spec.course || '').startsWith(p)); if (!k) throw new Error('この場所の位置が登録されていません（岡山・暗峠・鈴鹿だけ）'); if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('日付を選んでください');
  return { ...tuneJob(S, spec, `${name}：${day}`, 'weather'), day, lat: PLACE[k][0], lon: PLACE[k][1] };
}
/** インバーターの寿命（life.py）に渡す仕事。素子の温度の時系列は、ブラウザ版の評価（inverter.js）の値 */
export async function lifeJob(R, name) {
  if (!R || R.pc || !R.finished || R.failed || R.P.ice) throw new Error('先に、EV でコースか台上を最後まで走らせてください');
  const o = await inverterEval(R.log, R.S, () => new Promise(r => setTimeout(r)), undefined, { full: true }); if (!o) throw new Error('この走りでは、インバーターの温度を計算できません');
  const LQ = ['ibond', 'vclass', 'dbond', 'tonmax', 'la', 'minrange', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6'];
  return { format: 'evsim-pc-job/1', kind: 'life', name, cls: R.S.cls, spec: R.spec, S: null, dist: o.dist,
    dev: Object.entries(o.dev).map(([n, d]) => { const a = d.per.reduce((x, y) => y.D > x.D ? y : x); return { n, axle: a.n, epe20: d.lifeQ.life === 'epe20', D: a.D, q: Object.fromEntries(LQ.map(k => [k, d.lifeQ[k]])), t: Array.from(a.t, x => +x.toFixed(2)), Tj: Array.from(a.full.Tj, x => +x.toFixed(3)) }; }) };
}
/** 設定の自動探索（tune.py）に渡す仕事。計算は PC の Node.js が、ブラウザ版と同じ式で行う */
export const tuneJob = (S, spec, name, kind) => { if (kind === 'shift' && S.veh.pt !== 'ice') throw new Error('エンジン車を選んでください'); return { format: 'evsim-pc-job/1', kind, name: kind === 'shift' ? name.split('：')[0] + '：WLTC の変速' : name, cls: S.cls, spec, S }; };

/** 走行オブジェクト R を、PC の記録の再生に替える */
export function attach(R, result) {
  const C = Object.fromEntries(result.cols.map((c, i) => [c, i])), L = result.rows, P = R.P, T = R.T, X = R.X;
  const four = k => [0, 1, 2, 3].map(i => C[k + i]), q = Object.fromEntries(['Fz', 'defl', 'use', 'al', 'kap', 'w', 'gam', 'fxw', 'fyw', 'dl', 'zu'].map(k => [k, four(k)]));
  let k = 0;
  P.ext = null; P.therm = null; P.Ebat = P.Ereg = NaN; P.tcsNow = P.escNow = P.absNow = false; P.tw = 0;   // PC 側で計算していない値は出さない
  R.feed = h => {
    const t = R.t + h; while (k < L.length - 2 && L[k + 1][0] < t) k++;
    const a = L[k], b = L[k + 1], f = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))), v = c => a[c] + (b[c] - a[c]) * f;
    const x0 = P.x, y0 = P.y;
    P.x = v(C.x); P.y = v(C.y); P.psi = v(C.psi); P.u = v(C.u); P.vv = v(C.vv); P.r = v(C.r); P.ax = v(C.ax); P.ay = v(C.ay); P.phi = v(C.phi); P.th = v(C.th); P.z = v(C.z);
    P.delta = v(C.delta); P.o = { thr: v(C.thr), brk: Math.max(0, v(C.brk)), delta: P.delta }; P.gear = a[C.gear]; P.rpm = P.rpmW = v(C.rpm);
    for (const n in q) P[n] = q[n].map(v); for (const i of [1, 3]) P.gam[i] *= -1;   // キャンバーは左右とも「上が内側＝負」にそろえる
    for (let i = 0; i < 4; i++) P.spin[i] += P.w[i] * h;
    const Tax = v(C.Tax); P.TdAx = [0, Tax]; P.Pel = Tax * (P.w[2] + P.w[3]) / 2; P.Tcrank = NaN;
    P.dist += Math.hypot(P.x - x0, P.y - y0); P.t = t;
    const i = X.ti = nearest(T, P.x, P.y, X.ti, 12); X.off = (P.x - T.X[i]) * T.NX[i] + (P.y - T.Y[i]) * T.NY[i];
    const g = T.GR[i]; P.sinG = g / Math.hypot(1, g);
    if (k >= L.length - 2 && t >= b[0]) R.finished = true;
  };
  P.x = L[0][C.x]; P.y = L[0][C.y]; P.psi = L[0][C.psi]; R.feed(0);
  R.pc = true; return R;
}

const CSS = `#pcDlg{border:1px solid var(--line);border-radius:12px;background:var(--panel,Canvas);color:inherit;padding:16px;width:min(620px,calc(100vw - 24px));max-height:88vh;overflow:auto;box-sizing:border-box}
#pcDlg::backdrop{background:#0006}#pcDlg h3{margin:0 0 6px}#pcDlg h4{margin:14px 0 4px;font-size:13px}#pcDlg .pcJ{border-top:1px solid var(--line);padding:10px 0;display:grid;gap:6px}#pcDlg .pcR{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#pcDlg .pcR b{flex:1;min-width:150px}#pcDlg progress{width:100%;height:8px}#pcDlg small{color:var(--mute)}#pcDlg .pcK{display:grid;grid-template-columns:1fr auto;gap:4px 12px;font-size:14px}#pcDlg svg{width:100%;height:auto;display:block}#pcDlg svg text{fill:var(--mute);font-size:11px}
#pcDlg .pcL{display:flex;gap:14px;flex-wrap:wrap;font-size:12px}#pcDlg .pcL i{display:inline-block;width:16px;height:3px;vertical-align:middle;margin-right:5px}#pcDlg input{width:64px}#pcDlg summary{cursor:pointer;padding:6px 0}#pcDlg .pcQ{width:200px;height:200px;display:block}#pcDlg .pcB{display:grid;grid-template-columns:1fr auto;gap:3px 12px;font-size:13px;margin:8px 0}#pcDlg .pcB i{grid-column:1/-1;height:8px;min-width:2px;border-radius:4px;background:var(--mintInk)}`;
const COL = ['var(--mintInk)', '#e07b00', '#7b8794', '#3b7dd8'];

/** 折れ線の図（結果の report.charts の1つ） */
function chart(c) {
  const W = 580, H = 190, l = 44, b = 26, all = c.ys.flatMap(y => y[1]), x0 = c.x[0], x1 = c.x.at(-1), lo = Math.min(...all), hi = Math.max(...all), st = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(s => (hi - lo) / s <= 5) || 1000;
  const y0 = Math.floor(lo / st) * st, y1 = Math.max(Math.ceil(hi / st) * st, y0 + st), X = v => l + (v - x0) / (x1 - x0) * (W - l - 8), Y = v => 8 + (1 - (v - y0) / (y1 - y0)) * (H - b - 8);
  let g = ''; for (let v = y0; v <= y1 + 1e-9; v += st) g += `<line x1="${l}" x2="${W - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
  for (let i = 0; i <= 4; i++) { const v = x0 + (x1 - x0) * i / 4; g += `<text x="${X(v)}" y="${H - 8}" text-anchor="${i === 4 ? 'end' : 'middle'}">${x1 - x0 > 50 ? Math.round(v) : v.toFixed(1)}</text>`; }
  return `<h4>${esc(c.title)}（縦 ${esc(c.yl)}、横 ${esc(c.xl)}）</h4><div class="pcL">${c.ys.map((y, i) => `<span><i style="background:${COL[i]}"></i>${esc(y[0])}</span>`).join('')}</div>
   <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title)}">${g}${c.ys.map((y, i) => `<polyline fill="none" stroke="${COL[i]}" stroke-width="1.8" points="${y[1].map((v, k) => X(c.x[k]).toFixed(1) + ',' + Y(v).toFixed(1)).join(' ')}"/>`).join('')}</svg>`;
}
/** 横棒の図（report.bars の1つ）。items：[名前, 割合 0〜1, 表示] */
const bars = c => `<h4>${esc(c.title)}</h4>${c.items.map(b => `<div class="pcB"><span>${esc(b[0])}</span><b class="num">${esc(b[2])}</b><i style="width:${Math.min(100, Math.max(0, +b[1] * 100))}%"></i></div>`).join('')}`;
const report = r => `<div class="pcK">${r.kpis.map(k => `<span>${esc(k[0])}</span><b class="num">${esc(k[1])}</b>`).join('')}</div>${(r.bars || []).map(bars).join('')}${r.charts.map(chart).join('')}${r.notes.map(n => `<p class="msg">${esc(n)}</p>`).join('')}`;

/** 走行の記録を、再生しなくても見られるグラフと数値にする（計測区間だけ） */
export function lapReport(result) {
  const C = Object.fromEntries(result.cols.map((c, i) => [c, i])), A = result.rows, lap = result.lap, t1 = A.at(-1)[0], L = lap ? A.filter(r => r[0] >= t1 - lap - .3) : A, v = r => Math.hypot(r[C.u], r[C.vv]) * 3.6;
  let s = 0; const S = L.map((r, i) => s += i ? Math.hypot(r[C.x] - L[i - 1][C.x], r[C.y] - L[i - 1][C.y]) : 0), k = Math.max(1, Math.ceil(L.length / 500)), p = F => L.filter((_, i) => i % k === 0).map(F), x = S.filter((_, i) => i % k === 0);
  const top = F => L.reduce((m, r) => Math.max(m, F(r)), -1e9), low = L.reduce((m, r) => Math.min(m, v(r)), 1e9), g = 9.81, kpis = [['ラップ', lap ? lap.toFixed(2) + ' 秒' : '—'], ['最高速／最低速', `${top(v).toFixed(0)}／${low.toFixed(0)} km/h`], ['最大の横G', (top(r => Math.abs(r[C.ay])) / g).toFixed(2) + ' G'], ['最大の加速／減速', `${(top(r => r[C.ax]) / g).toFixed(2)}／${(top(r => -r[C.ax]) / g).toFixed(2)} G`], ['全開の割合', (L.filter(r => r[C.thr] > .95).length / L.length * 100).toFixed(0) + ' %']];
  if (result.offMax != null) kpis.push(['道からのはみ出し', (+result.offMax).toFixed(2) + ' m']);
  const c = (title, yl, ys) => ({ title, yl, xl: '距離 [m]', x, ys });
  return { kpis, notes: [], charts: [c('速さ', 'km/h', [['速さ', p(v)]]), c('アクセルとブレーキ', '%', [['アクセル', p(r => r[C.thr] * 100)], ['ブレーキ', p(r => Math.max(0, r[C.brk]) * 100)]]), c('横Gと前後G', 'G', [['横', p(r => r[C.ay] / g)], ['前後', p(r => r[C.ax] / g)]])] };
}
// 端末に保存した結果（公開ページで開いたファイル）。この端末のブラウザの中だけに残る
const store = (() => {
  const mem = new Map(); let dbp; const open = () => dbp ||= new Promise(ok => { try { const q = indexedDB.open('evsim-pc', 1); q.onupgradeneeded = () => q.result.createObjectStore('r'); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); } catch (e) { ok(null); } });
  const tx = async (mode, f) => { const d = await open(); return d && new Promise((ok, ng) => { const q = f(d.transaction('r', mode).objectStore('r')); q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error); }); };
  return { all: async () => { for (const r of await tx('readonly', s => s.getAll()).catch(() => null) || []) mem.set(r.meta.id, r); return [...mem.values()].sort((a, b) => a.meta.id < b.meta.id ? 1 : -1); }, put: async r => { mem.set(r.meta.id, r); await tx('readwrite', s => s.put(r, r.meta.id)).catch(() => { }); }, del: async id => { mem.delete(id); await tx('readwrite', s => s.delete(id)).catch(() => { }); } };
})();
const readFile = async f => {
  let r; try { r = JSON.parse(await f.text()); } catch (e) { } const m = r?.meta, q = r?.result;
  if (r?.format !== 'evsim-pc-result/1' || !/^[\w-]{1,60}$/.test(m?.id) || !Array.isArray(m.tries) || !q || (q.rows && !(Array.isArray(q.rows) && Array.isArray(q.cols)))) throw new Error('PC計算の結果のファイルではありません');
  m.local = true; return r;
};

/** api：{ S(), spec(), kind(), name(), run(), play(job, result, 並べるか) } */
export async function initPc(api) {
  let info = null, call; const NAMES = { lap14: '14自由度で走らせる', minlap: '最短ラップの最適化', battery: '電池の温度（連続走行）', heat: 'タイヤとブレーキの温度', stint: '周回を重ねたときのタイム', loss3d: '温度と電圧で変わる電費', life: 'インバーターの寿命', envelope: '4輪の限界とブレーキ配分', abs: 'ABS の設計と曲がり方の応答', mpc: '予測制御で走らせる', kc: 'サスの形', motor: 'モーターの電流制御', course: 'コースの標高と傾き', carcheck: '車のデータの検査', intake: '気温と気圧の影響', clutch: '変速中の動き', warm: 'エンジンの暖まり方', weather: '実際の日の天気', tune: 'セッティングの自動探索', shift: '変速の自動探索', lapspread: 'ラップのぶれ幅', batspread: '電池の温度のぶれ幅' };
  if (location.protocol === 'http:') try { const r = await fetch('/api/info'), j = r.ok ? await r.json() : {}; if (j.app === 'evsim-pc/1') info = j; } catch (e) { }
  if (info) call = async (u, body) => { const r = await fetch('/api/jobs' + u, body == null ? undefined : { method: 'POST', headers: { 'X-Evsim': '1' }, body }), j = await r.json(); if (!r.ok) throw new Error(j.err || r.status); return j; };
  else {
    let L = []; try { L = (await import('../results/index.js')).default; } catch (e) { }
    call = async u => { const A = await store.all(); return u ? A.find(r => '/' + r.meta.id === u) || (await import(`../results${u.replace(/[^\w/-]/g, '')}.js`)).default : [...A.map(r => r.meta), ...L.filter(m => !A.some(r => r.meta.id === m.id))]; };
  }
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  const btn = document.createElement('button'); btn.id = 'pcBtn'; btn.className = 'btn'; btn.textContent = 'PC計算'; btn.title = 'PC の Python で計算した結果を見る';
  document.querySelector('#clsBtn').after(btn);
  const D = document.createElement('dialog'); D.id = 'pcDlg'; const go = (k, t) => `<button class="btn" data-x="go" data-k="${k}">${t}</button>`;
  D.innerHTML = `<div class="pcR"><h3 style="flex:1">PC計算（Python）</h3><button class="btn" data-x="close" aria-label="閉じる">×</button></div>
   <div id="pcMain">${!info ? `<p class="msg">PC の Python で計算した結果を見ます。PC の画面の「保存」で作ったファイルを選ぶと、ここで再生できます。ファイルはこの端末の中だけで使い、どこにも送りません。</p><div class="pcR"><button class="btn pri" data-x="file">結果のファイルを開く</button><input type="file" id="pcFile" hidden></div>` : `<p class="msg">いま選んでいる車とコースを PC で計算します。計算中もブラウザ版は使えます。</p>
   <details id="pcAsk"><summary><b>計算を頼む</b></summary>
   <div class="pcJ"><div class="pcR"><b>14自由度で走らせる</b>${go('lap14', '計算する')}</div><small>GR86 と周回コース。1〜2分</small></div>
   <div class="pcJ"><div class="pcR"><b>最短ラップの最適化</b>${go('minlap', '計算する')}</div><small>ラインと速さを同時に決める。全車種、周回コース。数秒</small></div>
   <div class="pcJ"><div class="pcR"><b>タイヤとブレーキの温度</b><label>くり返し <input class="inp" id="pcRepsH" type="number" min="1" max="50" value="10"> 回</label>${go('heat', '温度')}${go('stint', 'タイムの変化')}</div><small>直前に最後まで走らせた走りを続けて流す。「タイムの変化」は、タイヤの熱・摩耗、燃料の減り、電池の出力制限で、周ごとのタイムがどう変わるかを出す（周回コース）。数秒〜1分</small></div>
   <div class="pcJ"><div class="pcR"><b>ラップのぶれ幅</b>${go('lapspread', '計算する')}</div><small>グリップや車重などの推定値を同時に振り、どれが一番効くかを見る。全車種、周回コース。数十秒</small></div>
   <div class="pcJ"><div class="pcR"><b>電池の温度</b><label>くり返し <input class="inp" id="pcReps" type="number" min="1" max="50" value="5"> 回</label>${go('battery', '計算する')}${go('batspread', 'ぶれ幅')}${go('loss3d', '電費の変化')}</div><small>直前に最後まで走らせた EV の電力を続けて流す。「ぶれ幅」は発熱や冷却の推定値を振って、どれが効くかを見る。「電費の変化」は、素子の温度と電池の電圧で損失が変わる分を入れる。数秒〜1分</small></div>`}
${!info ? '' : `
   <div class="pcJ"><div class="pcR"><b>インバーターの寿命</b>${go('life', '計算する')}</div><small>直前に最後まで走らせた EV の素子の温度から、何 km もつかを規格の数え方（ASTM E1049）で出す。数秒</small></div>
   <div class="pcJ"><div class="pcR"><b>自動探索</b>${go('tune', 'セッティング')}${go('shift', '変速（燃費）')}</div><small>セッティング：ばね・スタビ・ブレーキ配分などを変えて、選んだコースで一番速い組み合わせを探す。変速：エンジン車の WLTC の燃料が一番少ない回転を探す。2〜10分</small></div>
   <div class="pcJ"><div class="pcR"><b>限界と制御</b>${go('envelope', '限界と配分')}${go('abs', 'ABS')}${go('mpc', '予測制御で走る')}</div><small>限界と配分：4輪の荷重・舵・滑り・デフを同時に解いた限界と、一番よく止まるブレーキ配分。ABS：効かせ方の設計と止まる距離、ハンドルへの応答。予測制御：先を読みながらタイヤの限界の中で計画どおりに走らせる（再生できる、周回コース）。数秒〜3分</small></div>
   <div class="pcJ"><div class="pcR"><b>部品の中身</b>${go('kc', 'サスの形')}${go('motor', 'モーターの制御')}</div><small>サスの形：アームの位置から、大きく動いたときのキャンバー・トー・ロールセンターと、アームの力。モーターの制御：スイッチングまで入れた、トルクの立ち上がりと脈動（EV）。1〜30秒</small></div>
   <div class="pcJ"><div class="pcR"><b>データの確かめ</b>${go('course', 'コースの標高')}${go('carcheck', '車のデータ')}</div><small>コースの標高：国土地理院の標高から、高低差・勾配・左右の傾きを読み、今のデータとくらべる（PC がネットから取る。岡山・暗峠・鈴鹿）。車のデータ：値の範囲と、値どうしのつじつまを調べる</small></div>
   <div class="pcJ"><div class="pcR"><b>エンジン車</b>${go('intake', '気温と気圧')}${go('clutch', '変速中')}${go('warm', '暖まり方')}</div><small>気温と気圧：暑さや標高で出力とラップがどう変わるか（周回コース）。変速中：クラッチの滑りから、変速の時間・ショック・熱。暖まり方：直前の走行を冷えた状態から始めたときの水温・油温と燃料。数秒</small></div>
   <div class="pcJ"><div class="pcR"><b>実際の日の天気</b><input class="inp" id="pcDay" type="date" style="width:150px">${go('weather', '計算する')}</div><small>その日の観測値（気温・気圧・雨）で、1時間ごとのタイムを出す。路面の濡れと乾きも入れる。PC がネットから観測値を取る（送るのはコースの位置と日付だけ）。岡山・暗峠・鈴鹿。1〜3分</small></div></details>`}
   ${info ? phone() : ''}<p class="msg" id="pcMsg" role="status"></p><div id="pcList"></div></div><div id="pcRep" hidden></div>`;
  document.body.append(D);
  const pf = D.querySelector('#pcFile'); if (pf) pf.onchange = async () => { const f = pf.files[0]; pf.value = ''; if (f) try { const r = await readFile(f); await store.put(r); msg(`「${r.meta.name}」を開きました`); list(); } catch (e) { msg(e.message); } };
  function phone() {
    if (!info.own) return ''; const P = info.phone || [];
    return `<details class="pcJ"><summary><b>スマホで見る</b></summary>${P.length ? P.map(p => `<p class="msg">${esc(p.name)}：カメラで読み取ると、この画面がそのまま開きます。この QR コードは人に見せないでください。</p>${p.qr ? `<img class="pcQ" alt="スマホで開く QR コード" src="data:image/svg+xml,${encodeURIComponent(p.qr)}">` : ''}<small>${esc(p.url)}</small>`).join('') : '<p class="msg">PC の黒い窓を閉じ、pc フォルダの start_phone.bat で起動し直すと、ここに QR コードが出ます。</p>'}<p class="msg">外出先では、結果の「保存」でファイルにし、スマホで公開ページの「PC計算」から開きます。</p></details>`;
  }
  let seen = null;
  const $ = s => D.querySelector(s), msg = s => { $('#pcMsg').textContent = s; }, view = rep => { $('#pcMain').hidden = rep; $('#pcRep').hidden = !rep; D.scrollTop = 0; };
  const line = t => t.state === 'ok' ? `${t.lap.toFixed(2)} 秒` : t.state === 'ng' ? (/はみ出した/.test(t.why) ? 'はみ出し' : '走り切れず') : t.state === 'run' ? `${Math.round(t.p * 100)}%` : '待ち';
  let timer = 0;
  async function list() {
    clearTimeout(timer); if (!D.open) return;
    try {
      const J = await call('');
      if (seen == null && $('#pcAsk')) $('#pcAsk').open = !J.length; seen = J.length;   // 結果があれば、一覧をすぐ見せる
      $('#pcList').innerHTML = J.map(m => { const k = m.kind || 'lap14', lap = k === 'lap14', p = m.tries.reduce((a, t) => a + (t.state === 'ok' || t.state === 'ng' ? 1 : t.p), 0) / m.tries.length, b = (x, t, c = '') => `<button class="btn${c}" data-x="${x}" data-id="${esc(m.id)}">${t}</button>`;
        return `<div class="pcJ"><div class="pcR"><b>${esc(m.name)}</b><small>${esc(NAMES[k])}・${esc(m.created)}</small></div>
        ${m.state === 'run' ? `<progress value="${p}"></progress>` : ''}${lap ? `<small>グリップの使い方ごと：${m.tries.map(t => `${Math.round(t.use * 100)}%＝${line(t)}`).join('、')}</small>` : ''}
        <div class="pcR">${m.best != null ? b('rep', lap ? 'データ' : '結果', lap ? '' : ' pri') + (k !== 'lap14' && k !== 'minlap' ? '' : b('play', '再生', lap ? ' pri' : '') + b('cmp', 'ブラウザ版と並べて再生')) : `<small>${{ run: '計算中', stop: '途中で止まりました', fail: lap ? 'どれも走り切れませんでした' : esc(m.tries[0].why) }[m.state] || ''}</small>`}${info ? (m.best != null ? b('save', '保存') + (info.own ? b(m.picked ? 'unpick' : 'pick', m.picked ? '公開版から外す' : '公開版に載せる') : '') : '') + b('del', m.state === 'run' ? '中止' : '削除') : m.local ? b('forget', 'この端末から消す') : ''}</div></div>`; }).join('') || '<p class="msg">まだ結果はありません。</p>';
      if (J.some(m => m.state === 'run')) timer = setTimeout(list, 1500);
    } catch (e) { msg('PC につながりません：' + e.message); timer = setTimeout(list, 5000); }
  }
  btn.onclick = () => { view(false); D.showModal(); msg(''); list(); };
  if (info && !info.own) btn.click();   // スマホから PC につないだときは、結果の一覧から始める
  const make = k => {
    if (k === 'stint') return stintJob(api.run(), Math.round(+$('#pcRepsH').value) || 1, api.ranName());
    if (k === 'loss3d') return lossJob(api.run(), Math.round(+$('#pcReps').value) || 1, api.ranName());
    if (k === 'life') return lifeJob(api.run(), api.ranName());
    if (k === 'warm') return warmJob(api.run(), api.ranName());
    if (k === 'clutch') return clutchJob(JSON.parse(JSON.stringify(api.S())), api.name());
    if (k === 'shift') return tuneJob(JSON.parse(JSON.stringify(api.S())), {}, api.name(), k);
    if (k === 'heat') return heatJob(api.run(), Math.round(+$('#pcRepsH').value) || 1, api.ranName());
    if (k === 'battery' || k === 'batspread') return { ...batteryJob(api.run(), Math.round(+$('#pcReps').value) || 1, api.ranName()), kind: k };
    if (api.kind() !== 'course') throw new Error('コースの走りを選んでください'); if (k === 'lap14' && api.S().cls !== 'gr86') throw new Error('GR86 を選んでください');
    const a = [JSON.parse(JSON.stringify(api.S())), { ...api.spec(), laps: 1 }, api.name()];
    if (k === 'tune') return tuneJob(...a, k);
    if (k === 'envelope') return envJob(a[0], a[2]);
    if (k === 'abs') return absJob(a[0], a[2]);
    if (k === 'mpc') return mpcJob(...a);
    if (k === 'course') return courseJob(...a);
    if (k === 'carcheck') return carJob(a[0], a[2]);
    if (k === 'kc') return kcJob(a[0], a[2]);
    if (k === 'motor') return motorJob(a[0], a[2]);
    if (k === 'intake') return intakeJob(...a);
    if (k === 'weather') return weatherJob(...a, $('#pcDay').value);
    return k === 'lap14' ? makeJob(...a) : { ...minlapJob(...a), kind: k };
  };
  D.onclick = async e => {
    if (e.target === D) return D.close(); const b = e.target.closest('[data-x]'); if (!b) return; const a = b.dataset.x, id = b.dataset.id;
    if (a === 'close') return D.close(); if (a === 'back') return view(false);
    if (a === 'file') return $('#pcFile').click();
    b.disabled = true;
    try {
      if (a === 'go') {
        const miss = info.kinds[b.dataset.k].missing; if (miss.length) throw new Error(`PC に ${miss.join('、')} がありません。pip install -r pc/requirements.txt を実行してください`);
        msg('データを渡しています…'); await new Promise(r => setTimeout(r, 30)); await call('', JSON.stringify(await make(b.dataset.k))); msg('');
      } else if (a === 'forget') await store.del(id);
      else if (a === 'save') {
        const r = await call('/' + id), u = URL.createObjectURL(new Blob([JSON.stringify(r)], { type: 'application/json' })), l = document.createElement('a'); l.href = u; l.download = `evsim_${r.job.cls}_${r.meta.kind || 'lap14'}_${id}.json`; l.click(); setTimeout(() => URL.revokeObjectURL(u), 9e3); msg('ファイルに保存しました');
      } else if (a === 'del') await call(`/${id}/delete`, '');
      else if (a === 'pick' || a === 'unpick') { await call(`/${id}/${a}`, ''); msg(a === 'pick' ? '載せる結果に選びました。Claude に「PC の結果を公開版に載せて」と頼むと反映されます' : '外しました'); }
      else {
        msg('結果を読んでいます…'); const r = await call('/' + id); msg('');
        if (a === 'rep') { $('#pcRep').innerHTML = `<div class="pcR"><button class="btn" data-x="back">← 一覧</button><b>${esc(r.meta.name)}</b></div>${r.result.rows?.length ? report(lapReport(r.result)) : ''}${r.result.report ? report(r.result.report) : ''}`; return view(true); }
        D.close(); return await api.play(r.job, r.result, a === 'cmp', r.meta.kind || 'lap14');
      }
      await list();
    } catch (x) { msg(x.message); } finally { b.disabled = false; }
  };
}
