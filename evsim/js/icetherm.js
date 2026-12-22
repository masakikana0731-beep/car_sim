// エンジン車の熱と負担（2026-12-12）：EV の「インバーターの寿命の消費」に代わるもの
// 走りながら（0.5 ms ごと）数えるもの：
//  熱：冷却水・エンジンオイル・変速機の油（MT のギアオイル／AT・CVT・DCT の ATF）・ヘッド（バルブの間）・ピストンの頂面・排気・触媒・クラッチ
//  出来事：変速ごとのシンクロの仕事・クラッチの滑りの仕事・ドグの当たり・トルコンの滑り、発進の半クラッチ、LSD の板の仕事
//  積み重ね：回転の疲れ（慣性の力 ∝ 回転²）、ギアの歯の曲げと面の疲れ（ギアごと）、最終減速、低回転で強く踏んだ時間、ノックしやすい時間、
//            オイルの片寄り（横G が続く時間）、オイル・ATF の劣化（温度で速さが倍々に変わる）、ブレーキパッドの減り（温度で増える）、回転×負荷の分布
// 換算（WLTC の何 km 分か、基準=100）は icewear.js。数値の出どころ：［出典］文献・公表値、［推定］Claude の見積もり（実車で合わせていない）
// v.iceTh＝'off' で全部なし。走りに効くのは v.iceDerate＝'on'（水温・油温が上がりすぎたら出力を絞る）のときだけ。既定は走りを変えない
import { engineTorque } from './physics.js';
import { transKind } from './trans.js';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PI30 = Math.PI / 30;
// 摩擦平均有効圧 [bar]（ext.js の燃料と同じ Heywood の式）
const fmep = (ice, rpm) => { const N = rpm / 1000; return (.97 + .15 * N + .05 * N * N) * (ice.fmepK ?? 1) + (ice.fmepT ?? 0); };
export const ICE_TH = {
  // 熱の行き先［推定：Heywood 12章のエネルギー収支（全負荷で冷却水 2〜3割・排気 3〜4割）に収まるように分けた］
  exh: .65,          // 図示仕事にならなかった燃料の熱のうち排気へ
  oilF: .02, oilFr: .1,   // オイルへ：燃料の熱の 2%＋摩擦の 1割（ピストンの冷却・軸受）
  // 決め方（インバーターの素子を「実車の決め方」で決めたのと同じ考え）［推定］
  TcFull: 112,       // 最高出力を 0.6×最高速で出し続け、外気 40℃ のとき冷却水がこの温度でつり合うようにラジエーターの大きさを決める
  dToFull: 40,       // 同じとき、オイルが冷却水より 40 K 高くなるようにオイル→水の熱の通りやすさを決める（オイルクーラーなし）
  thOpen: [82, 95],  // サーモスタットの開き始めと全開［推定：一般的な乗用車の値］
  fan: [98, 94],     // 電動ファンの入・切
  // 部品の温度（1次遅れ）。全負荷での冷却水・オイルからの温度差と時定数［推定：アルミヘッドのバルブの間 250〜300℃、ピストン頂面 280〜320℃ の文献の幅から］
  head: { dT: 150, tau: 4 }, pist: { dT: 180, tau: 6 }, egt: { lo: 380, hi: 520, ex: .6, cut: 150, tau: 1.5 }, cat: { off: 60, tau: 30, hot: 900 },
  // クラッチ［推定］：熱容量（フライホイールとプレッシャープレートの表面の分）、空気への冷え、傷み始める温度
  clutch: { C200: 1800, hA0: 6, hAu: .4, lim: { dry: 250, race: 450, dct: 180 }, cap: 1.4, teK: .3 },
  // シンクロ［推定］：入力軸側の慣性 J_in＝0.0035＋4.5e-5×最大トルク kg·m²、同期にかかる時間 0.2 s
  syn: { J0: .0035, Jk: 4.5e-5, t: .2 },
  // オイルの片寄り［推定］：続けてこの G を超えると片寄りが始まる（ふつうのオイルパン／仕切り付き／ドライサンプ）、続く時間 1.5 s から数える
  sump: { wet: .95, baffle: 1.15, dry: Infinity, hold: 1.5 },
  // ギアの歯の S-N の傾き［出典：ISO 6336-6 の曲げ 8.74、面圧 13.22（応力は荷重の 1/2 乗なのでトルクでは 6.61）。規格本文は未確認、覚えている値］
  kRoot: 8.74, kFlank: 6.61,
  kRev: 10,          // 回転の疲れ：慣性の応力 ∝ 回転²、S-N の傾き 5 → 回転の 10 乗［推定］
  // 劣化の速さが倍になる温度の上がり幅［出典：酸化の目安「10℃で2倍」（アレニウス）、ATF の「20°F（約11℃）で寿命が半分」は業界の目安］
  oil: { ref: 100, dbl: 10 }, atf: { ref: 80, dbl: 11 }, gearOil: { ref: 90, dbl: 10 },
  pad: { ref: 200, dbl: 100 },   // パッドの減り：200℃ から 100℃ ごとに倍［推定。最初 50℃ ごとにしたら、岡山3周でパッドの7割を使う計算になり、サーキットで数日もつ実感と合わないので緩めた］
  derate: { Tc: [112, 120], To: [145, 155], min: .7 },   // v.iceDerate＝'on' のとき［推定］
};
const H = ICE_TH;
// 最大出力の回転と値（TQ の表から）
function peakPower(ice) { let best = 0, nP = ice.redline; for (let n = 1000; n <= ice.redline; n += 50) { const p = engineTorque(ice, n) * n * PI30; if (p > best) { best = p; nP = n; } } return [best, nP]; }
function heatSplit(Pf, Pb, Pfr) {
  const gas = Math.max(0, Pf - Pb - Pfr), Qe = H.exh * gas, Qo = H.oilF * Pf + H.oilFr * Pfr;
  return [Math.max(0, Pf - Pb - Qe - Qo), Qo, Qe];   // 冷却水、オイル、排気
}
// 変速機ごとの決まり：油の量 L、ケースの重さ kg、油→水の熱交換 W/K［推定］
const TRV = { mt: [2.2, 35, 0, 'gearOil'], seq: [3, 40, 0, 'gearOil'], dct: [6, 70, 60, 'atf'], at: [7, 60, 60, 'atf'], cvt: [7, 60, 60, 'atf'] };

// ---- 冷えた始動（2026-12-14、v.soakT を書いたときだけ。既定の計算は変わらない） ----
// 摩擦：fmep ∝ (油の動粘度)^n。n＝0.24［出典：Shayler らの「摩擦の指数」ガソリン 0.19〜0.24（ノッティンガム大の博士論文）。上の端をとった］
// 油：0W-20 相当 ν40＝44.5、ν100＝8.7 cSt［推定：市販 0W-20 の代表値］を ASTM D341（Walther の式）でつなぐ。温かい基準 90℃。
// 効く温度＝オイルと冷却水の平均［推定：軸受けはオイル、ピストンリングとシリンダー壁は冷却水に近い］。90℃より上では 1（温まった後は元の計算のまま）
export const COLD = { n: .24, nu40: 44.5, nu100: 8.7, Tref: 90, catT: 25, catK: .6, enrT: [25, 50], enrK: .04 };
const walther = (a, b) => { const y = t => Math.log10(Math.log10(t + .7)), x = T => Math.log10(T + 273.15), B = (y(a) - y(b)) / (x(100) - x(40)), A = y(a) + B * x(40); return T => 10 ** (10 ** (A - B * x(T))) - .7; };
const nuOil = walther(COLD.nu40, COLD.nu100), nuRef = nuOil(COLD.Tref);
export function coldFric(X) { const T = .5 * (X.To + X.Tc); return T >= COLD.Tref ? 1 : (nuOil(T) / nuRef) ** COLD.n; }
// 燃料の上乗せ［推定］：始動から 25 s は触媒を温めるため点火を遅らせる（燃料 1.6 倍）。冷却水 25→50℃ の間は少し濃いめ（最大 4%）
export function coldEnr(X) { if (!X.enr) return 1; const a = X.tRun < COLD.catT ? 1 + COLD.catK : 1, e = 1 + COLD.enrK * clamp((COLD.enrT[1] - X.Tc) / (COLD.enrT[1] - COLD.enrT[0]), 0, 1); return a * e; }

export function createIceTherm(P) {
  const v = P.v, ice = P.ice, kind = transKind(P.S);
  const Tmax = Math.max(...ice.TQ.map(t => t[1])) * (ice.scale ?? 1), disp = ice.disp ?? Math.max(.5, Tmax / 100), Vd = disp * 1e-3;
  const [Pmax, nP] = peakPower(ice), etaI = ice.etaI ?? .34;
  const PfrF = fmep(ice, nP) * 1e5 * Vd * nP / 120, PfF = (Pmax + PfrF) / etaI, [QcF, QoF] = heatSplit(PfF, Pmax, PfrF);
  const uRef = .6 * v.vmax / 3.6, Ta0 = 40;
  const tr = TRV[kind] || TRV.mt, clutchKind = kind === 'dct' ? 'dct' : kind === 'seq' ? 'race' : (kind === 'mt' ? 'dry' : null);
  const mCool = 3 + 1.5 * disp, mBlk = 25 + 25 * disp, mOil = .85 * (ice.oilL ?? 2.5 + .8 * disp);
  const soak = v.soakT, T0 = soak ?? v.iceT0 ?? 90;   // v.soakT：冷えた始動（2026-12-14）。書けば水・オイル・変速機・触媒・クラッチ・部品が全部この温度から始まる
  const X = {
    kind, Tmax, disp, Vd, Pmax, nP, PfF, Je: v.Je ?? .15, Jin: (H.syn.J0 + H.syn.Jk * Tmax) * (kind === 'seq' ? .6 : 1),
    Cc: 4180 * mCool + 900 * mBlk, Co: 2000 * mOil + 900 * 8, Ctr: tr[0] * .88 * 1900 + tr[1] * 900 * .5, Ktr: tr[2], trOil: tr[3],
    UA0: (QcF + QoF) / (H.TcFull - Ta0) * (v.radK ?? 1), Kow: QoF / H.dToFull, uRef,
    UAoc: (v.oilCool === 'on' || ice.oilCool) ? .6 * QoF / 70 : 0,
    UAtc: (kind === 'seq' || kind === 'dct' || v.transCool === 'on') && v.transCool !== 'off' ? .5 * .035 * Pmax / 50 : 0,   // 変速機の油のクーラー［推定：全出力の損失の半分を油と外気の差 50 K で捨てる大きさ］
    Ccl: clutchKind ? H.clutch.C200 * Math.sqrt(Tmax / 200) * (clutchKind === 'race' ? .7 : clutchKind === 'dct' ? 1.4 : 1) : 0, clutchKind, clLim: clutchKind ? H.clutch.lim[clutchKind] : 0,
    sumpG: H.sump[ice.sump || (v.fr >= 1.5 ? 'dry' : 'wet')], sumpKind: ice.sump || (v.fr >= 1.5 ? 'dry' : 'wet'),
    q: v.revMatch ?? .6, ddc: v.dDeclutch === 'on', launch: v.launchRpm ?? 2500,
    // 状態
    Tc: T0, To: v.oilT0 ?? T0 + 5, Ttr: v.transT0 ?? 70, Th: T0 + 10, Tp: (v.oilT0 ?? T0 + 5) + 20, Te: 450, Tcat: v.catT0 ?? 450, Tcl: v.clutchT0 ?? 60, fan: false, n: 0, acc: 0,
    ...(soak != null ? { To: soak, Ttr: soak, Th: soak, Tp: soak, Te: soak, Tcat: soak, Tcl: soak, cold: true, tRun: 0, enr: v.coldEnr !== 'off' } : {}),
    g: P.gear, rw: 0, pend: null, sumpT: 0, ev: [],
    // 積み重ね
    D: { rev: 0, revs: 0, lug: 0, lugT: 0, knock: 0, oilH: 0, trH: 0, catT900: 0, catT950: 0, sumpEv: 0, sumpT: 0, overT: 0, lsd: [0, 0], pad: [0, 0], cut: 0,
      clutch: { launch: 0, up: 0, dn: 0, tc: 0, max: 0, Tmax: 0, tHot: 0 }, syn: [], synMax: [], dog: [], shiftE: [], root: [], flank: [], coast: [], fd: 0, belt: 0,
      ups: 0, dns: 0, wrong: { n: 0, max: 0, over: 0 }, tHot: { Tc110: 0, To140: 0, To150: 0, Ttr120: 0, Ttr130: 0 }, peak: { Tc: T0, To: T0, Ttr: 70, Th: 0, Tp: 0, Te: 0, Tcat: 0, Tcl: 0 } },
    hist: { nb: 12, lb: 10, t: new Float64Array(120), f: new Float64Array(120) },
  };
  const ng = ice.gears.length; for (const k of ['syn', 'synMax', 'dog', 'shiftE', 'root', 'flank', 'coast']) X.D[k] = new Array(ng).fill(0);
  return X;
}

// physics.step → extStep の最後から呼ぶ
export function iceThermStep(P, dt) {
  const X = P.ext.it, D = X.D, ice = P.ice, v = P.v, o = P.o || {}, rpm = P.rpm, rw = P.rpmW || rpm, g = P.gear;
  if (X.cold) X.tRun += dt;
  const Tc = P.Tcrank || 0, thr = o.thr || 0, Tmax = X.Tmax;
  // ---- 変速の出来事 ----
  if (g !== X.g) {
    const up = g > X.g, r0 = X.rw, dw = (rw - r0) * PI30, gi = g - 1, K = X.kind, Jin = X.Jin;
    if (up) D.ups++; else D.dns++;
    const Esyn = .5 * Jin * dw * dw;
    if (K === 'mt' || K === 'dct') { const e = Esyn * (K === 'dct' ? .5 : 1) * (!up && X.ddc ? .1 : 1); D.syn[gi] += e; if (e > D.synMax[gi]) D.synMax[gi] = e; }
    if (K === 'seq') D.dog[gi] += Esyn;
    if (K === 'mt') {
      if (up) X.pend = { r0: Math.max(r0, ice.idle), n: P.cut, g };   // クラッチをつなぐのはトルクを切り終わったとき（下）
      else { const e = .5 * X.Je * (dw * (1 - X.q)) ** 2; addClutch(X, e, 'dn'); X._cl = e; }
      // H パターンの入れ間違い（2026-12-12）：同じ列の2つ下のギア（4→2、5→3、3→1 など）に入れたときの回転［推定：1-2・3-4・5-6 の並び］
      if (g >= 3) { const r = r0 * ice.gears[g - 3] / ice.gears[X.g - 1]; D.wrong.n++; if (r > D.wrong.max) D.wrong.max = r; if (r > 1.1 * ice.redline) D.wrong.over++; }
    } else if (K === 'seq') {
      if (!up) {} // 自動ブリッピングでドグだけ（上で数えた）
    } else if (K === 'dct' || K === 'at') {
      const dwe = Math.abs(dw), tS = P.tmK?.tSh ?? .2, e = up ? Tc * dwe * tS / 2 + .5 * X.Je * dwe * dwe : .5 * .5 * X.Je * dwe * dwe + Tc * dwe * tS / 4;
      D.shiftE[gi] += e; if (K === 'dct') addClutch(X, e, up ? 'up' : 'dn'); else X.acc += e;   // AT：変速用のクラッチの熱は ATF へ
    }
    if (X.ev.length < 3000) X.ev.push({ t: +P.t.toFixed(2), a: X.g, b: g, r0: Math.round(r0), r1: Math.round(rw), syn: +Esyn.toFixed(1) });
    X.g = g;
  }
  if (X.pend && P.cut <= 0) {   // MT のシフトアップ：トルクを切っている間、エンジンは摩擦で回転が落ちる。つなぐとき回転の差をクラッチが滑って埋める
    const p = X.pend, tc = p.n * dt, Tfr = fmep(ice, p.r0) * 1e5 * X.Vd / (4 * Math.PI);
    const we = Math.max(ice.idle * PI30, p.r0 * PI30 - Tfr / X.Je * tc), wi = rw * PI30, d = we - wi;
    const cap = H.clutch.cap * Tmax, Te = H.clutch.teK * thr * engineTorque(ice, Math.max(rw, ice.idle));
    const e = .5 * X.Je * d * d * (d > 0 ? cap / Math.max(cap - Te, .2 * cap) : cap / (cap + Te));
    addClutch(X, e, 'up'); X.pend = null; const L = X.ev.at(-1); if (L) { L.we = Math.round(we / PI30); L.cl = +e.toFixed(1); }
  }
  X.rw = rw;
  // ---- 半クラッチ（発進・アイドルより遅いとき）、トルコンの滑り ----
  if (X.clutchKind && thr > .02 && Tc > 0) {
    const hold = g === 1 ? X.launch : ice.idle;
    if (rw < hold) { const e = Tc * (hold - Math.max(rw, 0)) * PI30 * dt; addClutch(X, e, 'launch'); }
  }
  if (P.tcLoss) { D.clutch.tc += P.tcLoss * dt; X.acc += P.tcLoss * dt; }
  // ---- 積み重ね（毎ステップ） ----
  const revE = rpm / 60 * dt; D.revs += revE; D.rev += revE * (rpm / ice.redline) ** H.kRev;
  if (rw > ice.redline) D.overT += dt;
  const revIn = Math.max(rw, 0) / 60 * dt;
  if (Tc > 0 && P.cut <= 0) {
    // 歯車・ベルトが受けるのは変速機の入力のトルク（2026-12-16）：トルコンが滑っている間はタービンのトルク（TR 倍、P.Tin）。
    //  従来はエンジンのトルク（P.Tcrank）で数えていて、トルコンの増幅が歯車の負担に入っていなかった。v.gearTq＝'crank' で従来
    const Tg = v.gearTq === 'crank' ? Tc : (P.Tin ?? Tc), x = Tg / Tmax; D.root[g - 1] += revIn * x ** H.kRoot; D.flank[g - 1] += revIn * x ** H.kFlank;
    const xf = Tg * ice.gears[g - 1] / (Tmax * ice.gears[0]); D.fd += revIn / ice.gears[g - 1] * xf ** H.kRoot;
    if (ice.cvtRange) D.belt += revIn * x ** 8;
    const lugN = Math.max(1.5 * ice.idle, .28 * ice.redline);
    if (rpm < lugN && x > .6) { D.lugT += dt; D.lug += dt * x * (.5 * ice.redline / Math.max(rpm, ice.idle)); }
    const Tav = engineTorque(ice, Math.max(rpm, ice.idle)), Ta = P.ext.wx.airT;
    if (rpm < .45 * ice.redline && Tc / Math.max(Tav, 1) > .85) D.knock += dt * (1 + Math.max(0, (X.Tc - 90) / 20)) * (1 + Math.max(0, (Ta - 25) / 25));
  } else if ((P.Tax || 0) < 0 && rw > 0) { const x = -P.Tax / (ice.gears[g - 1] * ice.final) / Tmax; D.coast[g - 1] += revIn * x ** H.kFlank; }
  // LSD の板の仕事
  for (let j = 0; j < 2; j++) if (P.lsdT[j]) D.lsd[j] += Math.abs(P.lsdT[j] * (P.w[2 * j] - P.w[2 * j + 1])) * dt;
  // ブレーキパッド
  const br = P.ext.br; if (br) for (let j = 0; j < 2; j++) D.pad[j] += P.bq[j] * dt * 2 ** ((br.T[j] - H.pad.ref) / H.pad.dbl);
  // オイルの片寄り
  const gh = Math.hypot(P.ay || 0, P.ax || 0) / 9.81;
  if (gh > X.sumpG) { X.sumpT += dt; if (X.sumpT > H.sump.hold) { if (X.sumpT - dt <= H.sump.hold) D.sumpEv++; D.sumpT += dt; } } else X.sumpT = 0;
  // 回転×負荷の分布（時間と燃料）
  const hb = X.hist, ib = Math.min(hb.nb - 1, Math.floor(rpm / ice.redline * hb.nb)), lb = Math.min(hb.lb - 1, Math.max(0, Math.floor(Tc / Tmax * hb.lb))), k = ib * hb.lb + lb;
  hb.t[k] += dt; hb.f[k] += (P.Pfuel || 0) * dt;
  // ---- 熱（10 ステップごと） ----
  X.acc += 0; X.n++;
  if (!X._q) X._q = [0, 0, 0, 0, 0];
  const Pf = P.Pfuel || 0, Pb = P.Pbrk || 0, Pfr = P.Pfr || 0, [qc, qo] = heatSplit(Pf, Pb, Pfr), etaG = Math.min(1, ice.eta / .96);
  const qtr = (X.kind === 'at' || X.kind === 'cvt' ? .04 : .035) * Pb;   // 変速機の歯車・軸受・油のかき混ぜの損失：伝える出力の 3.5%（AT・CVT 4%）［推定］
  X._q[0] += qc * dt; X._q[1] += qo * dt; X._q[2] += qtr * dt; X._q[3] += Pf * dt;
  if (X.n >= 10) thermUpdate(P, X, X.n * dt);
}
function addClutch(X, e, k) {
  const D = X.D.clutch; D[k] += e; if (e > D.max) D.max = e;
  if (X.clutchKind && X.clutchKind !== 'dct') X.Tcl += e / X.Ccl;
  else if (X.clutchKind === 'dct') { X.Tcl += e / X.Ccl; }
  else X.acc += e;
}
function thermUpdate(P, X, h) {
  const v = P.v, D = X.D, Ta = P.ext.wx.airT, u = P.u, q = X._q;
  const Qc = q[0] / h, Qo = q[1] / h, Qtr = q[2] / h + X.acc / h, Pf = q[3] / h; q.fill(0); X.acc = 0; X.n = 0;
  // 冷却水
  if (X.Tc > H.fan[0]) X.fan = true; else if (X.Tc < H.fan[1]) X.fan = false;
  const f = clamp((X.Tc - H.thOpen[0]) / (H.thOpen[1] - H.thOpen[0]), .03, 1), ue = Math.max(u, X.fan ? 8 : 0), gU = ((ue + 3) / (X.uRef + 3)) ** .8;
  const Qrad = X.UA0 * gU * f * (X.Tc - Ta), Qow = X.Kow * (X.To - X.Tc), Qtw = X.Ktr * (X.Ttr - X.Tc);
  const Qsump = (3 + .6 * u) * (X.To - Ta), Qoc = X.UAoc * gU * (X.To - Ta) * clamp((X.To - 95) / 15, 0, 1);
  X.Tc += (Qc + Qow + Qtw - Qrad) / X.Cc * h;
  X.To += (Qo - Qow - Qsump - Qoc) / X.Co * h;
  // 変速機の油（MT はギアオイル、AT・CVT・DCT は ATF。ATF は水と熱交換）。DCT の湿式クラッチは油で冷やす
  let qcl = 0;
  if (X.clutchKind) {
    const hA = X.clutchKind === 'dct' ? 60 : H.clutch.hA0 + H.clutch.hAu * u, Tamb = X.clutchKind === 'dct' ? X.Ttr : Ta + 30;
    qcl = hA * (X.Tcl - Tamb); X.Tcl -= qcl / X.Ccl * h; if (X.clutchKind !== 'dct') qcl = 0;
  }
  X.Ttr += (Qtr + qcl - (6 + 2 * u) * (X.Ttr - Ta) - X.UAtc * gU * Math.max(0, X.Ttr - Ta) - Qtw) / X.Ctr * h;   // ケースから空気へ＋（レース用・DCT）油のクーラー
  // 部品
  const qn = clamp(Pf / X.PfF, 0, 1.2), a = x => 1 - Math.exp(-h / x);
  X.Th += (X.Tc + H.head.dT * qn ** .8 - X.Th) * a(H.head.tau);
  X.Tp += (X.To + H.pist.dT * qn ** .8 - X.Tp) * a(H.pist.tau);
  X.Te += ((Pf > 0 ? H.egt.lo + H.egt.hi * qn ** H.egt.ex : H.egt.cut) - X.Te) * a(H.egt.tau);
  X.Tcat += ((Pf > 0 ? X.Te - H.cat.off : 250) - X.Tcat) * a(H.cat.tau);
  // 記録
  const pk = D.peak; for (const k of ['Tc', 'To', 'Ttr', 'Th', 'Tp', 'Te', 'Tcat', 'Tcl']) if (X[k] > pk[k]) pk[k] = X[k];
  if (X.Tcl > X.clLim && X.clutchKind) D.clutch.tHot += h;
  const t = D.tHot; if (X.Tc > 110) t.Tc110 += h; if (X.To > 140) t.To140 += h; if (X.To > 150) t.To150 += h; if (X.Ttr > 120) t.Ttr120 += h; if (X.Ttr > 130) t.Ttr130 += h;
  if (X.Tcat > H.cat.hot) D.catT900 += h; if (X.Tcat > 950) D.catT950 += h;
  D.oilH += h / 3600 * 2 ** ((X.To - H.oil.ref) / H.oil.dbl);
  const TR = H[X.trOil]; D.trH += h / 3600 * 2 ** ((X.Ttr - TR.ref) / TR.dbl);
  // 出力を絞る（v.iceDerate＝'on' のときだけ）
  if (v.iceDerate === 'on') {
    const r = H.derate, k1 = 1 - (1 - r.min) * clamp((X.Tc - r.Tc[0]) / (r.Tc[1] - r.Tc[0]), 0, 1), k2 = 1 - (1 - r.min) * clamp((X.To - r.To[0]) / (r.To[1] - r.To[0]), 0, 1);
    P.iceDer = Math.min(k1, k2); if (P.iceDer < 1) D.cut += h;
  }
}
// 計測の始まり（コースのコントロールラインを越えたとき、run.js）：積み重ねだけ 0 に戻す。温度はそのまま続ける
export function iceThermMark(P) {
  const X = P.ext.it, D = X.D, ng = P.ice.gears.length, T0 = { Tc: X.Tc, To: X.To, Ttr: X.Ttr, Th: X.Th, Tp: X.Tp, Te: X.Te, Tcat: X.Tcat, Tcl: X.Tcl };
  Object.assign(D, { rev: 0, revs: 0, lug: 0, lugT: 0, knock: 0, oilH: 0, trH: 0, catT900: 0, catT950: 0, sumpEv: 0, sumpT: 0, overT: 0, lsd: [0, 0], pad: [0, 0], cut: 0, fd: 0, belt: 0, ups: 0, dns: 0,
    clutch: { launch: 0, up: 0, dn: 0, tc: 0, max: 0, Tmax: 0, tHot: 0 }, wrong: { n: 0, max: 0, over: 0 }, tHot: { Tc110: 0, To140: 0, To150: 0, Ttr120: 0, Ttr130: 0 }, peak: T0 });
  for (const k of ['syn', 'synMax', 'dog', 'shiftE', 'root', 'flank', 'coast']) D[k] = new Array(ng).fill(0);
  X.hist.t.fill(0); X.hist.f.fill(0); X.T0 = T0; X.ev = [];
}
// 記録用（run.js の logStep）
export const iceLogFields = X => X ? { Tc: +X.Tc.toFixed(1), To: +X.To.toFixed(1), Ttr: +X.Ttr.toFixed(1), Th: +X.Th.toFixed(1), Tp: +X.Tp.toFixed(1), Te: +X.Te.toFixed(0), Tcat: +X.Tcat.toFixed(0), Tcl: +X.Tcl.toFixed(1) } : null;
export function iceThermSummary(P) {
  const X = P.ext.it; if (!X) return null;
  const D = X.D, r = (x, n = 3) => +x.toPrecision(n);
  return { kind: X.kind, Tmax: X.Tmax, Pmax: r(X.Pmax / 1000), nP: X.nP, sump: X.sumpKind, clutchKind: X.clutchKind, Ccl: r(X.Ccl), Jin: r(X.Jin), radUA0: r(X.UA0), Kow: r(X.Kow), oilCooler: X.UAoc > 0,
    T: { Tc: r(X.Tc), To: r(X.To), Ttr: r(X.Ttr), Tcl: r(X.Tcl) }, peak: Object.fromEntries(Object.entries(D.peak).map(([k, x]) => [k, r(x)])), tHot: Object.fromEntries(Object.entries(D.tHot).map(([k, x]) => [k, r(x)])),
    rev: D.rev, revs: D.revs, overT: D.overT, lug: D.lug, lugT: D.lugT, knock: D.knock, oilH: D.oilH, trH: D.trH, trOil: X.trOil, catT900: D.catT900, catT950: D.catT950, sumpEv: D.sumpEv, sumpT: D.sumpT, derateT: D.cut,
    clutch: { ...D.clutch }, syn: [...D.syn], synMax: [...D.synMax], dog: [...D.dog], shiftE: [...D.shiftE], root: [...D.root], flank: [...D.flank], coast: [...D.coast], fd: D.fd, belt: D.belt,
    lsd: [...D.lsd], pad: [...D.pad], ups: D.ups, dns: D.dns, wrong: { ...D.wrong }, ev: X.ev.slice(0, 400), hist: { nb: X.hist.nb, lb: X.hist.lb, t: [...X.hist.t].map(x => +x.toFixed(3)), fuelMJ: [...X.hist.f].map(x => +(x / 1e6).toFixed(4)) } };
}
