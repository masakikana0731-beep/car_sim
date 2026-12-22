// インバーターの損失・温度・寿命（cars/inverter/evinv の JS 移植 lt_engine.js を使う）
// 走行の記録（前後の軸の駆動力・車速）から、軸ごとにインバーター1台として計算する。
// 仮定（推定）：
//  - モーターの dq 定数は「モーター定数」プリセット（S.veh.mc、既定は evinv の代表 IPM）。素子は evinv の SiC / IGBT の代表値。
//  - 車ごとの大きさの違いは「同じ設計を並べた台数 k」で表す。k = max(軸の出力 / 基準の出力, 軸のトルク / 基準のトルク)。
//    1台あたりの駆動力 = 軸の駆動力 / k、損失 = 1台の損失 × k。温度・寿命は1台ぶん（電流密度が同じなら同じ）。
//  - 冷却水は1つの熱容量（S.veh.cool）。初期水温から、損失（インバーター＋モーター）と放熱（車速で増える）で変化する。
//    前後の軸が1つの冷却系を共有するとして、1台あたりの熱容量・放熱は全体を台数の合計で割った値。
//  - 寿命は Bayerer 式（ボンドワイヤ）。Tj の変動をレインフロー法で数え、この走り1回で寿命の何割を使うかを出す。
import { LT } from './lt_engine.js';
import { INV_DATA } from './invdata.js';
import { MC_REF, COOL_STD } from './parts.js';
import { axleMc, mcV } from './motorfit.js';
import { driveAxles } from './spec.js';

export const INV_DT = .1;
export const INV_COND = { Tw0: 40, Tamb: 25 };   // 既定の試験条件：初期水温・外気温 ℃
const Q0 = LT.defaults();

// モーター定数 → evinv のパラメーター。基準のトルク（低速の最大）と出力（高速の最大）を求める
const REF = new Map();
export function motorQ(mc) {
  const m = { ...MC_REF, ...(mc || {}) };
  const Q = { ...Q0, pp: m.pp, psi: m.psi, ld: m.ld, lq: m.lq, rs: m.rs, imax: m.imax, ocv_nom: m.vnom, lqs: m.lqs, tmag: m.tmag, amag: m.amag };
  const key = JSON.stringify(m);
  if (!REF.has(key)) {
    const V = mcV(m), tmax = rpm => { let lo = 0, hi = 3000; for (let i = 0; i < 26; i++) { const x = (lo + hi) / 2; LT.motorOp(Q, x, rpm * Math.PI / 30, V).feasible ? lo = x : hi = x; } return lo; };
    let P = 0; for (const r of [6000, 9000, 12000, 15000]) P = Math.max(P, tmax(r) * r * Math.PI / 30 / 1000);
    REF.set(key, { T: tmax(500), P });
  }
  return { Q, ref: REF.get(key), mc: m };
}

function axleMission(L, key, k) {
  const t0 = L[0].t, tEnd = L.at(-1).t, n = Math.floor((tEnd - t0) / INV_DT) + 1;
  const t = new Float64Array(n), v = new Float64Array(n), w = new Float64Array(n), g = new Float64Array(n), idx = new Int32Array(n);
  let j = 0, f = 0, dist = 0; const a = Math.exp(-INV_DT / Q0.tau_s);
  for (let i = 0; i < n; i++) {
    const tt = t0 + i * INV_DT; while (j < L.length - 2 && L[j + 1].t < tt) j++;
    const p = L[j], q = L[j + 1] || p, r = q.t > p.t ? Math.min(Math.max((tt - p.t) / (q.t - p.t), 0), 1) : 0;
    t[i] = i * INV_DT; v[i] = Math.max(0, (p.v + (q.v - p.v) * r) / 3.6); idx[i] = r < .5 ? j : j + 1;
    const F = (p[key] + (q[key] - p[key]) * r) / k; f = i ? f * a + F * (1 - a) : F; w[i] = f;   // 駆動力の平滑化（evinv と同じ τ）
    g[i] = p.sinG || 0; if (i) dist += v[i] * INV_DT;
  }
  return { t, v, wheel: w, grade: g, distKm: dist / 1000, idx, t0 };
}

// R.log と車両 S から評価。cond＝{Tw0, Tamb}、opt.full＝時系列も返す。エンジン車・記録が短いときは null
export async function inverterEval(log, S, pause, cond = INV_COND, opt = {}) {
  const v = S.veh; if (S.ice || v.pt === 'ice' || !log) return null;
  lifeSel = v.lifeSiC || null;
  // 素子の大きさ（2026-12-11）：v.devSize＝'rule' で実車の決め方（devSizeRule：全負荷の全点で Tj≦175℃、冷却水 65℃）。既定（'fixed'）は従来の代表素子のまま。
  //  数値 N を書けばその倍率。opt.devN があればそちらが優先
  if (opt.devN == null && v.devSize === 'rule') { const R = devSizeRuleCached(S); opt = { ...opt, devN: (dev, ai) => R?.[ai]?.[dev]?.N ?? 1 }; }
  else if (opt.devN == null && typeof v.devSize === 'number') opt = { ...opt, devN: v.devSize };
  const L = log.filter(r => r.meas); if (L.length < 20) return null;
  const cl = { ...COOL_STD, ...(v.cool || {}) }, drv = driveAxles(S);
  // 実際に駆動・回生した軸だけ。C2（2026-12-10）：モーターは軸ごとに公表値から逆算（v.mc を選んだときはそれ）
  const ax = [['前', 'FxF', v.pF, v.tqF, 0], ['後', 'FxR', v.pR, v.tqR, 1]].filter(a => (a[2] > 0 || drv[a[4]]) && L.some(r => Math.abs(r[a[1]]) > 1));
  if (!ax.length) return null;
  const MQ = ax.map(a => motorQ(axleMc(v, a[4], drv)));
  const bF = v.bF ?? .65, shr = i => drv[i] ? (i ? 1 - bF : bF) / ((drv[0] ? bF : 0) + (drv[1] ? 1 - bF : 0) || 1) : 0;   // 回生の受け持ち（emap と同じ）
  const ks = ax.map(([, , p, tq, ai], i) => { const { Q, ref } = MQ[i]; return Math.max((p || 0) / ref.P, (tq || 0) / (ref.T * Q.gear * Q.geff), shr(ai) * (v.rgP || 0) / ref.P, .05); }), ksum = ks.reduce((a, b) => a + b, 0);
  const im = ax.reduce((b, a, i) => (a[2] || 0) > (ax[b][2] || 0) ? i : b, 0), { Q, ref, mc } = MQ[im];   // 表示用：出力の大きい軸のモーター
  const cool = { C: cl.C * 1000 / ksum, UA0: cl.UA0 / ksum, UAv: cl.UAv / ksum, UAmax: cl.UAmax / ksum, Tamb: cond.Tamb };
  const out = { cond: { ...cond }, mc, cool: cl, ref, axles: ax.map((a, i) => ({ n: a[0], k: ks[i], mc: MQ[i].mc })), dev: {}, Q, L };
  for (const dev of LT.DEVS) {
    const d = { loss_Wh: 0, mot_Wh: 0, tjPeak: -Infinity, tjMax: -Infinity, D: 0, en: 0, ed: 0, infeas: 0, Ipk: 0, twMax: -Infinity, twEnd: 0, per: [] };
    for (let i = 0; i < ax.length; i++) {
      const [nm, key] = ax[i], k = ks[i], Q = devScale(MQ[i].Q, typeof opt.devN === 'function' ? opt.devN(dev, ax[i][4]) : opt.devN);
      if (pause) await pause();
      const mis = axleMission(L, key, k), r = LT.runOne(Q, INV_DATA, mis, dev, cond.Tw0, { cool, full: true });
      const Qd = lifeQ(Q, dev), D = LT.damageFromCycles(r.cyc, Qd), cap = LT.capEval(r, Q, r.coolMax ?? cond.Tw0);   // C4：SiC は SiC 向けの寿命式、DC リンクコンデンサの寿命も
      let pm = 0; for (let j = 1; j < mis.t.length; j++) pm += r.full.Pmot[j] * INV_DT;
      d.loss_Wh += r.loss_Wh * k; d.en += r.en * k; d.ed += r.ed * k; d.mot_Wh += pm / 3600 * k;
      d.tjPeak = Math.max(d.tjPeak, r.tjPeak); d.tjMax = Math.max(d.tjMax, r.tjMax); d.D = Math.max(d.D, D); d.infeas = Math.max(d.infeas, r.infeas); d.Ipk = Math.max(d.Ipk, r.Ipk);
      d.twMax = Math.max(d.twMax, r.coolMax); d.twEnd = r.coolEnd; d.lifeQ = Qd;
      if (cap && Number.isFinite(cap.life)) { d.capLife = Math.max(d.capLife || 0, cap.life); d.capThs = Math.max(d.capThs ?? -Infinity, cap.Ths); d.capIrms = Math.max(d.capIrms || 0, cap.Irms); }
      d.per.push({ n: nm, k, loss_Wh: r.loss_Wh * k, tjPeak: r.tjPeak, D, full: opt.full ? r.full : null, t: mis.t, t0: mis.t0, idx: mis.idx, ops: r.ops });
    }
    d.eff = d.en / Math.max(d.ed, 1e-9); d.tjmax = dev === 'SiC' ? Q.sic_tjmax : Q.igbt_tjmax;
    out.dev[dev] = d;
  }
  out.dist = L.length > 1 ? L.reduce((s, r, i) => i ? s + (r.v + L[i - 1].v) / 7.2 * (r.t - L[i - 1].t) : 0, 0) / 1000 : 0;
  return out;
}

// 寿命式（C4、2026-12-10）：SiC は既定で SiC MOSFET モジュールの式（lt_engine の 'epe20'）。S.veh.lifeSiC='bayerer' か INV_LIFE.sic='bayerer' で従来の Bayerer 式
export const INV_LIFE = { sic: 'epe20' };
let lifeSel = null;
// 影響度の計算用（2026-12-11）：素子の大きさ N 倍（並列の数・チップ面積）。オン抵抗と熱抵抗を 1/N にする。スイッチング損失は電流あたりほぼ同じとみなして変えない
function devScale(Q, N) { if (!N || N === 1) return Q; return { ...Q, sic_rds: Q.sic_rds / N, sic_rjc: Q.sic_rjc / N, sic_rch: Q.sic_rch / N, igbt_rce: Q.igbt_rce / N, igbt_rd: Q.igbt_rd / N, igbt_rjc: Q.igbt_rjc / N, igbt_rjcd: Q.igbt_rjcd / N, igbt_rch: Q.igbt_rch / N }; }
function lifeQ(Q, dev) { const m = lifeSel ?? INV_LIFE.sic; return dev === 'SiC' && m === 'epe20' ? { ...Q, life: 'epe20' } : Q; }
// 区間ごとの寿命消費（軸ごとに数えて大きいほう）。segs＝[{n, ta, tb}]（記録の時刻）。opt.full で計算した結果が必要
export function damageBySeg(dv, segs, Q) {
  return segs.map(sg => {
    let D = 0;
    for (const ax of dv.per) {
      if (!ax.full) continue;
      const i0 = Math.max(0, Math.floor((sg.ta - ax.t0) / INV_DT)), i1 = Math.min(ax.t.length, Math.ceil((sg.tb - ax.t0) / INV_DT));
      if (i1 - i0 < 3) continue;
      const cyc = LT.rainflow(ax.full.Tj.subarray(i0, i1), ax.t.subarray(i0, i1)), flat = [];
      for (const c of cyc) if (c[0] >= .5) flat.push(c[0], c[1], c[2], c[3]);
      D = Math.max(D, LT.damageFromCycles(flat, dv.lifeQ || Q));
    }
    return { ...sg, D };
  });
}

// モーター1台の性能の外形（最大トルク×回転数）。力行と回生（回生はトルクを負で探す）。電圧は mcV（逆算した定数は負荷時の電圧、motorQ と同じ）。推定の dq 定数による
const ENV = new Map();
export function motorEnvelope(mc, rpmMax, n = 48) {
  const { Q, mc: m } = motorQ(mc), key = JSON.stringify(m) + '|' + Math.round(rpmMax);
  if (ENV.has(key)) return ENV.get(key);
  const V = mcV(m), Tcap = 1.5 * Q.pp * Q.imax * (Q.psi * 1e-3 + Math.abs(Q.lq - Q.ld) * 1e-3 * Q.imax) * 1.2;
  const find = (rpm, sg) => { const wm = Math.max(rpm, 1) * Math.PI / 30; let lo = 0, hi = Tcap; for (let i = 0; i < 24; i++) { const x = (lo + hi) / 2; LT.motorOp(Q, sg * x, wm, V).feasible ? lo = x : hi = x; } return lo; };
  const rpm = [], mot = [], gen = [];
  for (let i = 0; i < n; i++) { const r = rpmMax * i / (n - 1); rpm.push(r); mot.push(find(r, 1)); gen.push(-find(r, -1)); }
  const e = { rpm, mot, gen, V }; ENV.set(key, e); return e;
}

// 素子の大きさを実車の決め方で決める（2026-12-11、影響度の計算用）
// 出典のあるところ：全負荷（力行・回生の最大トルク×回転数の外形）の全点で、冷却水（ヒートシンク）65℃のときの定常の接合温度が
//   最大接合温度 175℃ を超えない最小の大きさにする（arXiv 2507.03573 のチップ面積の決め方、Infineon HybridPACK Drive の定格条件 Tf=65℃・Tvj,max=175℃）。
// 仮定（推定）：余裕 margin＝0 K（論文も明示の余裕なし）。大きさ N 倍でオン抵抗・熱抵抗が 1/N（devScale と同じ。論文は熱抵抗が面積の −0.4 乗）。
//   電流の波打ち（低速で大きい）は入れず平均の損失で見る。外形は車の仕様（軸のトルク・出力・回生の出力の上限）とモーターの外形の小さいほう。
const SZC = new Map();
export function devSizeRuleCached(S) { const v = S.veh, key = JSON.stringify([v.pF, v.tqF, v.pR, v.tqR, v.rgP, v.bF, v.vmax, v.vnom, v.drv, v.mcFit, v.mc || 0]); if (!SZC.has(key)) SZC.set(key, devSizeRule(S)); return SZC.get(key); }
export const SIZE_RULE = { Tcool: 65, margin: 0, npt: 40 };
export function devSizeRule(S, rule = SIZE_RULE) {
  const v = S.veh; if (S.ice || v.pt === 'ice') return null;
  const drv = driveAxles(S), bF = v.bF ?? .65, shr = i => drv[i] ? (i ? 1 - bF : bF) / ((drv[0] ? bF : 0) + (drv[1] ? 1 - bF : 0) || 1) : 0;
  const G = Q0.gear, eta = Q0.geff, rw = Q0.rw, fsw = Q0.fsw * 1e3, out = {};
  for (const ai of [0, 1]) {
    const p = ai ? v.pR : v.pF, tq = ai ? v.tqR : v.tqF, rg = shr(ai) * (v.rgP || 0);
    if (!(p > 0 || drv[ai])) continue;
    const { Q, ref } = motorQ(axleMc(v, ai, drv)), V = mcV({ ...MC_REF, ...axleMc(v, ai, drv) });
    const k = Math.max((p || 0) / ref.P, (tq || 0) / (ref.T * G * eta), rg / ref.P, .05);
    const cap = (T, wm) => { if (LT.motorOp(Q, T, wm, V).feasible) return T; let lo = 0, hi = Math.abs(T); for (let i = 0; i < 22; i++) { const x = (lo + hi) / 2; LT.motorOp(Q, Math.sign(T) * x, wm, V).feasible ? lo = x : hi = x; } return Math.sign(T) * lo; };
    const pts = [];
    for (let j = 1; j <= rule.npt; j++) {
      const ww = v.vmax * 1.03 / 3.6 * j / rule.npt / rw, wm = ww * G;
      const Tw = Math.min(tq > 0 ? tq : Infinity, (p || 0) * 1000 / ww) / k;
      if (Tw > 0) pts.push([cap(Tw / (G * eta), wm), wm]);
      if (rg > 0) pts.push([cap(-rg * 1000 / ww * eta / G / k, wm), wm]);
    }
    const ops = pts.map(([T, wm]) => ({ T, wm, op: LT.motorOp(Q, T, wm, V) }));
    const pw = new Float64Array(72), pd = new Float64Array(72);
    const tjAt = (dev, N) => {
      const Qn = devScale(Q, N), dv = LT.deviceOf(dev, Qn, INV_DATA), sum = z => z.r.reduce((a, b) => a + b, 0);
      const rjc = sum(dv.zjc), rch = sum(dv.zch), rjd = dv.zjcd ? sum(dv.zjcd) : 0;
      let mx = -Infinity, at = null;
      for (const o of ops) {
        let TjS = rule.Tcool + 20, TjD = TjS, ps = 0, pdd = 0;
        for (let it = 0; it < 6; it++) {
          [ps, pdd] = LT.lossAt(dv, fsw, o.op.I, Math.min(o.op.M, Q.mmax), o.op.phi, V, Math.min(TjS, 250), Math.min(TjD, 250), pw, pd);
          const Tc = rule.Tcool + rch * (ps + pdd); TjS = Tc + rjc * ps; TjD = dv.zjcd ? Tc + rjd * pdd : -Infinity;
        }
        const tj = Math.max(TjS, TjD); if (tj > mx) { mx = tj; at = { T: o.T, rpm: o.wm * 30 / Math.PI, I: o.op.I, gen: o.T < 0 }; }
      }
      return { tj: mx, at };
    };
    const r = { k, pts: ops.length, Imax: Math.max(...ops.map(o => o.op.I)) };
    for (const dev of LT.DEVS) {
      const lim = (dev === 'SiC' ? Q.sic_tjmax : Q.igbt_tjmax) - rule.margin;
      let lo = Math.log(.02), hi = Math.log(50);
      for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; tjAt(dev, Math.exp(m)).tj > lim ? lo = m : hi = m; }
      const N = Math.exp(hi); r[dev] = { N, tj1: tjAt(dev, 1).tj, at: tjAt(dev, N).at };
    }
    out[ai] = r;
  }
  return out;
}
