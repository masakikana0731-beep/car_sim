// モーター定数を車種ごとに逆算（提案書 C2、2026-12-10）
// 公表値（軸の最大トルク・最大出力・最高速・電池の公称電圧）に合うように、代表 IPM（MC_REF）と同じ形のまま
// 磁石磁束 ψm・インダクタンスの大きさ（Ld・Lq を同じ倍率）・最大電流 Imax を、制約つきの最小二乗（Nelder–Mead）で求める。
// 仮定（推定）：
//  - 減速比・タイヤ半径・ギア効率は evinv の値（lt_engine.defaults）。モーターは軸に1台
//  - 極対数・突極比（Lq/Ld）は代表 IPM のまま。巻線抵抗はインダクタンスと同じ倍率（巻数²に比例）
//  - 磁気飽和：q 軸電流で Lq が下がる（Imax で 25% 低下、lqs）。磁石：温度 80 °C、温度係数 −0.11 %/K（ネオジム磁石の一般的な値、未確認）
//  - 合わせる値：低速の最大トルク、最大出力（最高回転までの最大）、最高回転でも出力の半分以上（弱め界磁で回る）
//  - 特性電流 ψm/Ld が Imax の約 0.9 倍（弱め界磁が効く設計）に寄るよう弱く拘束
// 公称電圧 vnom は車ごとの値（spec の vnom、推定を含む）。なければ 360 V
import { LT } from './lt_engine.js';
import { MC_REF } from './parts.js';
const Q0 = LT.defaults(), CACHE = new Map();
export const MFIT = { lqs: .25, tmag: 80, amag: -.0011, ich: .9 };
// 計算に使う直流電圧（2026-12-10）：電池の開放電圧（SOC 80%、evinv の表で公称の約1.04倍）から、その軸の最大出力で流れる電流による
//  内部抵抗（evinv の 50 mΩ）の電圧降下を引いた値。インバーターの計算（runOne）が実際に使う電圧に合わせる（以前は公称の95%で、
//  走りの計算のほうが電圧が低く「電圧が足りない点」が出ていた）。mc.vload がなければ公称の95%（「付け替え」で選んだ定数）
export function vLoad(vnom, PkW) {
  const D = [[0, .88], [.1, .94], [.5, 1], [.9, 1.05], [1, 1.08]], s = (Q0.soc0 ?? 80) / 100; let f = 1;
  for (let i = 0; i < D.length - 1; i++) if (s >= D[i][0] && s <= D[i + 1][0]) f = D[i][1] + (D[i + 1][1] - D[i][1]) * (s - D[i][0]) / (D[i + 1][0] - D[i][0]);
  const ocv = vnom * f, R = (Q0.r_int ?? 50) * 1e-3, P = PkW * 1000 * 1.05;   // 1.05：インバーター・モーターの損失のぶん（推定）
  return .985 * (ocv + Math.sqrt(Math.max(ocv * ocv - 4 * R * P, .25 * ocv * ocv))) / 2;   // .985：走るうちに SOC が下がる分などの余裕（推定）
}
export const mcV = mc => mc.vload ?? mc.vnom * .95;

function evalMc(mc, rpmMax, nId = 60) {
  const Q = { ...Q0, pp: mc.pp, psi: mc.psi, ld: mc.ld, lq: mc.lq, rs: mc.rs, imax: mc.imax, ocv_nom: mc.vnom, lqs: mc.lqs, tmag: mc.tmag, amag: mc.amag, n_id: nId }, V = mcV(mc);
  const tmax = rpm => { let lo = 0, hi = 4000; for (let i = 0; i < 22; i++) { const x = (lo + hi) / 2; LT.motorOp(Q, x, rpm * Math.PI / 30, V).feasible ? lo = x : hi = x; } return lo; };
  let P = 0; const n = 8; for (let k = 1; k <= n; k++) { const r = rpmMax * k / n; P = Math.max(P, tmax(r) * r * Math.PI / 30 / 1000); }
  const Pend = tmax(rpmMax) * rpmMax * Math.PI / 30 / 1000;
  return { T: tmax(300), P, Pend };
}
// tgt：{ T: モーター軸の最大トルク N·m, P: kW, rpm: 最高回転数, vnom: V }
export function fitMotor(tgt) {
  const key = JSON.stringify([Math.round(tgt.T), Math.round(tgt.P), Math.round(tgt.rpm / 50), Math.round(tgt.vnom)]);
  if (CACHE.has(key)) return CACHE.get(key);
  const r0 = MC_REF, sv = tgt.vnom / r0.vnom;
  const vload = +vLoad(tgt.vnom, tgt.P).toFixed(1), mk = x => { const lam = Math.exp(x[1]); return { pp: r0.pp, psi: r0.psi * Math.exp(x[0]), ld: r0.ld * lam, lq: r0.lq * lam, rs: r0.rs * lam, imax: r0.imax * Math.exp(x[2]), vnom: tgt.vnom, vload, lqs: MFIT.lqs, tmag: MFIT.tmag, amag: MFIT.amag }; };
  const f = x => {
    const m = mk(x), e = evalMc(m, tgt.rpm), ich = m.psi / (m.ld * m.imax);
    return (e.T / tgt.T - 1) ** 2 + (e.P / tgt.P - 1) ** 2 + 4 * Math.max(0, .5 - e.Pend / tgt.P) ** 2 + .02 * Math.log(ich / MFIT.ich) ** 2;
  };
  // 初期値：電圧に合わせて巻数を変えた形（ψ∝V、L∝V²、I∝1/V）を、トルクと出力の比で伸ばす
  const ref = evalMc({ ...r0, lqs: MFIT.lqs, tmag: MFIT.tmag, amag: MFIT.amag }, 15000), st = Math.log(tgt.T / ref.T);
  let S = [[Math.log(sv) + st / 2, 2 * Math.log(sv), -Math.log(sv) + st / 2]];
  for (let k = 0; k < 3; k++) { const p = S[0].slice(); p[k] += .3; S.push(p); }
  let F = S.map(f);
  for (let it = 0; it < 90; it++) {   // Nelder–Mead
    const o = F.map((v, i) => i).sort((a, b) => F[a] - F[b]); S = o.map(i => S[i]); F = o.map(i => F[i]);
    if (F[3] - F[0] < 1e-7) break;
    const c = [0, 1, 2].map(k => (S[0][k] + S[1][k] + S[2][k]) / 3), at = t => c.map((v, k) => v + t * (S[3][k] - v));
    const xr = at(-1), fr = f(xr);
    if (fr < F[0]) { const xe = at(-2), fe = f(xe); [S[3], F[3]] = fe < fr ? [xe, fe] : [xr, fr]; }
    else if (fr < F[2]) { S[3] = xr; F[3] = fr; }
    else { const xc = at(fr < F[3] ? -.5 : .5), fc = f(xc); if (fc < Math.min(fr, F[3])) { S[3] = xc; F[3] = fc; } else for (let i = 1; i < 4; i++) { S[i] = S[i].map((v, k) => S[0][k] + .5 * (v - S[0][k])); F[i] = f(S[i]); } }
  }
  const mc = mk(S[0]), e = evalMc(mc, tgt.rpm, 300);
  const out = { mc: Object.fromEntries(Object.entries(mc).map(([k, v]) => [k, typeof v === 'number' ? +v.toPrecision(4) : v])), fit: { T: e.T, P: e.P, Pend: e.Pend, err: F[0] }, tgt };
  CACHE.set(key, out); return out;
}
// 車の軸 i（0 前・1 後）のモーター定数。v.mc（「付け替え」で選んだ値）があればそれ、v.mcFit==='off' なら代表 IPM
export function axleMc(v, i, drvAx) {
  if (v.mc) return { ...MC_REF, ...v.mc };
  if (v.mcFit === 'off') return { ...MC_REF };
  const p = i ? v.pR : v.pF, tq = i ? v.tqR : v.tqF, bF = v.bF ?? .65;
  const sh = drvAx ? (drvAx[i] ? (i ? 1 - bF : bF) / ((drvAx[0] ? bF : 0) + (drvAx[1] ? 1 - bF : 0) || 1) : 0) : 0;
  // 公表の出力は、車の物理では車輪の出力の上限として使っている。インバーターの計算はモーター軸＝車輪÷ギア効率なので、出力もギア効率で割って合わせる
  //  （トルクは以前から ÷ギア効率。2026-12-10、解析モードで動作点が外形線を約3%はみ出していた）
  const P = Math.max((p || 0) / Q0.geff, sh * (v.rgP || 0)); if (!(P > 0)) return { ...MC_REF };
  const rpm = Math.max(3000, v.vmax / 3.6 * 1.03 / Q0.rw * Q0.gear * 30 / Math.PI);
  // トルクの公表値がない軸（回生だけの軸など）は、最高回転の 1/3 から定出力になるとして決める（推定）
  const T = tq > 0 ? tq / (Q0.gear * Q0.geff) : P * 1000 / (rpm / 3 * Math.PI / 30);
  return fitMotor({ T, P, rpm, vnom: v.vnom || 360 }).mc;
}

// 軸の最大駆動トルク（車輪、N·m）を、その軸のモーター（上の逆算値、または「付け替え」の値）の性能曲線から（2026-12-10）。
//  以前の物理は「公表トルク」と「公表出力÷車輪の回転」の小さいほう（角ばった線）で、モーターの曲線（電圧で決まる、肩が丸い）より少し大きく、
//  解析モードで動作点が外形線をはみ出していた。インバーターの計算と同じ換算（evinv の減速比・ギア効率・車輪半径、電圧は公称の95%）。
//  公表値の角ばった線も上限に残す。v.drvCurve＝'rect' で従来。R＝車の車輪半径 [m]、w＝車輪の回転 [rad/s]
const TQC = new WeakMap();
export function axleTqMax(v, ax, drvAx, w, R) {
  const rect = Math.min(ax ? v.tqR : v.tqF, (ax ? v.pR : v.pF) * 1000 / Math.max(w, 1));
  if (v.drvCurve === 'rect' || !(rect > 0)) return rect;
  const sig = [v.pF, v.tqF, v.pR, v.tqR, v.vmax, v.vnom, v.rgP, v.bF, v.mcFit, v.mc ? JSON.stringify(v.mc) : ''].join(',');
  let c = TQC.get(v); if (!c || c.sig !== sig) { c = { sig, t: [null, null] }; TQC.set(v, c); }
  if (!c.t[ax]) {
    const mc = axleMc(v, ax, drvAx), Q = { ...Q0, pp: mc.pp, psi: mc.psi, ld: mc.ld, lq: mc.lq, rs: mc.rs, imax: mc.imax, ocv_nom: mc.vnom, lqs: mc.lqs, tmag: mc.tmag, amag: mc.amag }, V = mcV(mc);
    const rpmMax = Math.max(3000, (v.vmax / 3.6) * 1.1 / Q0.rw * Q0.gear * 30 / Math.PI), n = 128, tq = new Float64Array(n);
    for (let i = 0; i < n; i++) { const wm = Math.max(rpmMax * i / (n - 1), 1) * Math.PI / 30; let lo = 0, hi = 4000; for (let k = 0; k < 22; k++) { const x = (lo + hi) / 2; LT.motorOp(Q, x, wm, V).feasible ? lo = x : hi = x; } tq[i] = lo; }
    c.t[ax] = { rpmMax, tq, n };
  }
  // 出力（トルク×回転）で補間：弱め界磁の曲線で、トルクの線形補間が上に出ないように
  const t = c.t[ax], rpm = w * R / Q0.rw * Q0.gear * 30 / Math.PI, x = Math.min(rpm / t.rpmMax, 1) * (t.n - 1), k = Math.min(t.n - 2, Math.floor(x)), f = x - k;
  const Tm = k === 0 ? t.tq[0] * (1 - f) + t.tq[1] * f : (t.tq[k] * k * (1 - f) + t.tq[k + 1] * (k + 1) * f) / x, Fw = Tm * Q0.gear * Q0.geff / Q0.rw;   // モーター軸 → 車輪の力（evinv の換算）
  return Math.min(rect, Fw * R);
}
