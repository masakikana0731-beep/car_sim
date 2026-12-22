// 追加モデル（2026-12-11、car_sim_full）：タイヤの温度と摩耗、ブレーキの温度とフェード、電池の SOC と電圧、エンジンの燃料（Willans）、天気と雨
// どれも v（S.veh）の設定で切り替え。'off' または未設定で従来の動き（下の各項目に書いた既定値を参照）。
// 数値の出どころ：［出典］は文献の式・値、［推定］は私（Claude）の見積もり。実車のログで合わせる前提。
import { qHalf } from './mass.js';
import { createIceTherm, iceThermStep, iceThermSummary, coldFric, coldEnr } from './icetherm.js';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerpTab = (D, x) => { if (x <= D[0][0]) return D[0][1]; for (let i = 1; i < D.length; i++) if (x <= D[i][0]) { const [x0, y0] = D[i - 1], [x1, y1] = D[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return D[D.length - 1][1]; };

// ---------- 天気 ----------
// v.wx：プリセット名（下の WX）。v.airT・v.trackT・v.rain（mm/h）を個別に書けばそちらが優先。v.wx 未設定かつ rain なしなら従来（乾燥・気温25℃の扱い）
export const WX = {
  mild: { n: '晴れ・20℃', airT: 20, trackT: 30, rain: 0 },
  hot: { n: '真夏・35℃', airT: 35, trackT: 55, rain: 0 },
  cold: { n: '冬・5℃', airT: 5, trackT: 8, rain: 0 },
  drizzle: { n: '小雨（2 mm/h）', airT: 15, trackT: 17, rain: 2 },
  rain: { n: '雨（10 mm/h）', airT: 15, trackT: 16, rain: 10 },
  heavy: { n: '大雨（40 mm/h）', airT: 15, trackT: 15, rain: 40 },
};
export function wxOf(v) {
  const p = WX[v.wx] || {}; const airT = v.airT ?? p.airT, rain = v.rain ?? p.rain ?? 0;
  return { airT: airT ?? 25, trackT: v.trackT ?? p.trackT ?? (airT != null ? airT + 10 : 35), rain, on: !!(v.wx || v.rain || v.trackT != null) };
}
// 水膜の厚さ [mm]：Gallaway の式（FHWA の水はね・ハイドロプレーニングの手引きで使われる形）［出典］
//  WFD[in] = 3.38e-3·TXD^0.11·L^0.43·I^0.59·(1/S)^0.42 − TXD（TXD：きめ深さ in、L：排水長 ft、I：雨量 in/h、S：横断勾配）
//  きめ深さ 0.5 mm・排水長 7 m・横断勾配 2% は［推定］（サーキットの一般的な値として）
export function waterFilm(rain, o = {}) {
  if (!(rain > 0)) return 0;
  const TXD = (o.txd ?? .5) / 25.4, L = (o.drainM ?? 7) / .3048, I = rain / 25.4, S = o.slope ?? .02;
  return Math.max(0, 3.38e-3 * TXD ** .11 * L ** .43 * I ** .59 * (1 / S) ** .42 - TXD) * 25.4;
}
// 雨の路面のμの倍率（乾燥＝1）。u [m/s]、p タイヤ空気圧 [kPa]
//  60 km/h の濡れた路面：濡れているだけで 0.80、水膜 0.5 mm 以上で 0.70（従来の SURF_MU.wet は 0.75）［推定］
//  速度の影響：Penn State モデル μ(v)=μ0·exp(−PNG·v/100) の形［出典］、PNG＝0.3（1/100 km/h）は［推定］。60 km/h を基準（f0）にする
//  ハイドロプレーニング：Horne の式 Vp[km/h]＝6.36·√p[kPa]（深い水膜）［出典］。薄い水膜では (2.5/h)^0.25 倍に上がる［推定］
//  Vp の 80% から下がり始め、Vp で 0.1 倍［推定］
export function wetMu(rain, u, p = 230, wfd = null) {
  if (!(rain > 0)) return 1;
  const h = wfd ?? waterFilm(rain), kmh = u * 3.6, f0 = .80 - .10 * Math.min(1, h / .5);   // 路面が濡れているだけで 0.80、水膜 0.5 mm 以上で 0.70［推定］
  const vp = 6.36 * Math.sqrt(p) * Math.max(1, (2.5 / Math.max(h, .05)) ** .25), hp = kmh < .8 * vp ? 1 : clamp(1 - .9 * (kmh - .8 * vp) / (.2 * vp), .1, 1);
  return Math.min(1, f0 * Math.exp(-.3 * (kmh - 60) / 100)) * hp;   // 60 km/h で f0（従来の濡れた路面 0.75 と同じ）
}

// ---------- タイヤの温度と摩耗 ----------
// 1輪に1つの温度（トレッド表面と中の平均のつもり）と摩耗量 W（0＝新品、1＝使える溝を使い切り）。
// 熱：すべりの仕事の 50%（|Fx·すべり速度|＋|Fy·横すべり速度|）＋転がりのヒステリシス（0.01·Fz·u）［推定］
// 冷え：空気 hA＝a＋b·u [W/K]、路面との熱伝導 hr [W/K]［推定］
// グリップ：温度の窓の中は 1、外は1℃ごとに cold/hot の割合で下がる（下限 0.7）。摩耗で最大 wl 下がる［推定］
// v.tyreT：'off' で温度・摩耗なし（従来）。v.tyreK：'street'｜'semi'｜'slick'（なければ fr から：<1.2 street、<1.5 semi、それ以上 slick）
// v.tyreT0：走り出しのタイヤ温度 ℃（既定は窓の下限＋15＝温まった状態。冷えたタイヤは気温などを入れる）。v.tyreW0：走り出しの摩耗（既定 0）
export const TYRE = {
  street: { win: [45, 95], cold: .004, hot: .003, C: 8000, a: 4, b: 1.2, hr: 15, kw: 1 / 100e6, wl: .04 },
  semi: { win: [60, 105], cold: .005, hot: .004, C: 8000, a: 4, b: 1.2, hr: 15, kw: 1 / 90e6, wl: .05 },
  slick: { win: [80, 110], cold: .006, hot: .005, C: 9000, a: 4, b: 1.2, hr: 15, kw: 1 / 120e6, wl: .06 },
};
export const tyreKind = v => v.tyreK || (v.fr < 1.2 ? 'street' : v.fr < 1.5 ? 'semi' : 'slick');
export function tyreGrip(K, T, W) {
  const [lo, hi] = K.win, d = T < lo ? -K.cold * (lo - T) : T > hi ? -K.hot * (T - hi) : 0;
  return Math.max(.7, 1 + d) * (1 - K.wl * clamp(W, 0, 1.5));
}

// ---------- ブレーキの温度とフェード ----------
// 軸ごとに1枚のディスク（左右の平均）。熱容量＝ディスク質量×460 J/kgK（鋳鉄）［出典：鋳鉄の比熱］
// ディスク質量：前 0.0055×車重、後 0.004×車重（1枚、kg）［推定：乗用車の 320〜380 mm ディスクで 8〜12 kg 程度］。v.bdF・v.bdR で上書き
// 冷え：対流 hA＝5＋1.8·u（レース用はダクトで 2 倍）、放射 εσA(T⁴−Ta⁴)（ε 0.55、A 0.15 m²）［推定］
// フェード：パッドの μ が onset から full まで直線で下がり、full で 0.65 倍［推定：一般のパッドの耐熱 400〜500℃、レース用 650℃以上という目安から］
// v.brkT：'off' で温度・フェードなし（従来）。v.brkT0：走り出しのディスク温度（既定 80℃）
export const BRK = { street: { on: 450, full: 650, duct: 1 }, race: { on: 650, full: 850, duct: 2 }, c: 460, eps: .55, A: .15, sb: 5.67e-8, floor: .65 };

// ---------- 電池 ----------
// v.batM：'soc'（既定、SOC で開放電圧と内部抵抗が変わる）／'off'（従来：電圧一定・抵抗一定）
// 開放電圧の形：NMC は evinv の表（motorfit.vLoad と同じ）［出典：evinv］、LFP は平らな形［推定］。v.chem：'nmc'（既定）｜'lfp'
// 内部抵抗：従来の値（evinv の 50 mΩ を容量・電圧で換算）×v.batRk（倍率、既定 1）×SOC 20% 以下で最大 1.5 倍×温度（25℃基準で 1℃低いごとに 3% 増、0.6〜3 倍）［推定］
// 出力：端子電圧がモーターの曲線を計算した電圧（SOC 80%・全出力）より下がると、弱め界磁が早く始まる（回転を電圧の比で伸ばして曲線を引く近似）［推定］
// v.soc0：走り出しの SOC（0〜1、既定 0.9）
export const OCV = { nmc: [[0, .88], [.1, .94], [.5, 1], [.9, 1.05], [1, 1.08]], lfp: [[0, .9], [.05, .96], [.15, .985], [.5, 1], [.9, 1.01], [1, 1.05]] };
export const ocvOf = (chem, soc) => lerpTab(OCV[chem] || OCV.nmc, clamp(soc, 0, 1));
function batR(P, b) {
  const H = P.therm, Tb = H ? H.Tb : 25;
  return b.R0 * (P.v.batRk ?? 1) * (1 + .5 * clamp((.2 - b.soc) / .2, 0, 1)) * clamp(Math.exp(.03 * (25 - Tb)), .6, 3);
}
// 電力 Pdc [W] を出すときの端子電圧と電流
function batVI(ocv, R, Pdc) {
  const d = ocv * ocv - 4 * R * Pdc, I = d > 0 ? (ocv - Math.sqrt(d)) / (2 * R) : ocv / (2 * R);
  return [ocv - I * R, I];
}

export const batI = (b, Pdc) => batVI(b.V * ocvOf(b.chem, b.soc), b.R, Pdc)[1];

// ---------- エンジンの燃料（Willans の線）----------
// 燃料の出力＝（正味の出力＋摩擦の出力）÷図示効率 ηi。摩擦平均有効圧 fmep[bar]＝0.97＋0.15·(N/1000)＋0.05·(N/1000)²
//  （Heywood「Internal Combustion Engine Fundamentals」13章の火花点火機関の相関式）［出典］
// ηi：0.34（GR86 の WLTC 公表値に合わせた値。自然吸気ガソリンの一般的な範囲 0.33〜0.38 の中）［1点合わせの推定］。S.ice.etaI で上書き。排気量 S.ice.disp [L]（なければ最大トルク÷100 N·m/L で推定）
// 減速（アクセルオフでエンジンブレーキ中）は燃料カット。ガソリン 32.0 MJ/L（従来の値）、密度 0.745 kg/L［出典：一般値］
// v.fuelM：'willans'（既定）／'old'（従来：正味熱効率 25% 一定＋アイドル 0.7 L/h）
// v.fuelL0：走り出しの燃料 [L]。書けば、燃えた分だけ車が軽くなる（慣性だけ。輪荷重の静的な配分は変えない近似）
export const FUEL = { MJ: 32.0, rho: .745, etaI: .34 };   // ηi 0.34：GR86 の WLTC 公表 11.8 km/L に対して 12.9 km/L（冷間始動は入れていない）になる値に合わせた（2026-12-11、燃費寄りの変速と一緒に）
export const iceDisp = ice => ice.disp ?? Math.max(.5, Math.max(...ice.TQ.map(t => t[1])) / 100);

export function createExt(P) {
  const v = P.v, w = wxOf(v), X = { wx: w };
  P.wxMu = 1; P.tg = [1, 1, 1, 1]; P.bf = [1, 1]; P.ps = [0, 0, 0, 0]; P.muX = 1; P.vsc = 1; P.dBms = 1;
  X.wfd = waterFilm(w.rain);
  if (w.on && v.airT == null) { P.qh = qHalf({ ...v, airT: w.airT }); if (P.therm) P.therm.Ta = w.airT; }   // 天気の気温を空気の密度と冷却に
  if (v.tyreT !== 'off') {
    const K = TYRE[tyreKind(v)] || TYRE.street, T0 = v.tyreT0 ?? K.win[0] + 15;
    X.ty = { K, T: [T0, T0, T0, T0], W: [0, 0, 0, 0].map(() => v.tyreW0 ?? 0), Tmax: [T0, T0, T0, T0], Ex: [0, 0, 0, 0] };
    for (let i = 0; i < 4; i++) P.tg[i] = tyreGrip(K, T0, X.ty.W[i]);
  }
  if (v.brkT !== 'off') {
    const B = v.fr >= 1.5 ? BRK.race : BRK.street, T0 = v.brkT0 ?? 80;
    X.br = { B, T: [T0, T0], Tmax: [T0, T0], md: [v.bdF ?? .0055 * P.m, v.bdR ?? .004 * P.m], Q: [0, 0] };
  }
  if (P.bat && v.batM !== 'off') {
    const chem = v.chem || 'nmc', b = P.bat; b.R0 = b.R; b.chem = chem; b.soc = clamp(v.soc0 ?? .9, 0, 1); b.soc0 = b.soc; b.Vt = b.V * ocvOf(chem, b.soc); b.Vmin = b.Vt; b.socMin = b.soc;
    // 曲線を計算した電圧（SOC 80%・最大出力のとき）。出力はこれとの比で弱め界磁を早める
    const Pmax = ((v.pF || 0) + (v.pR || 0)) * 1000 * 1.05; b.Vref = batVI(b.V * ocvOf(chem, .8), b.R0 * (v.batRk ?? 1), Pmax)[0];
  }
  if (P.ice && v.iceTh !== 'off') X.it = createIceTherm(P);   // エンジンの熱と負担（2026-12-12、icetherm.js）。v.iceTh＝'off' でなし。走りには v.iceDerate＝'on' のときだけ効く
  if (P.ice) { X.fu = { on: (v.fuelM ?? 'willans') === 'willans', L: 0, disp: iceDisp(P.ice), etaI: P.ice.etaI ?? FUEL.etaI, m0: P.m }; X.fuelL0 = v.fuelL0; }
  return X;
}
// physics.step の最後に呼ぶ
export function extStep(P, dt) {
  // エネルギーの行き先（2026-12-11）：空気・転がり・タイヤの滑り・摩擦ブレーキ・坂・駆動系（電気→機械の損失）の積算 [J]
  { const E = P.ext.E || (P.ext.E = { aero: 0, roll: 0, slip: 0, brake: 0, grade: 0, mechDrive: 0, mechRegen: 0, elecOut: 0, elecIn: 0, t: 0, ke0: .5 * P.m * P.u * P.u });
    const u = P.u; E.aero += (P.Faero || 0) * u * dt; E.roll += (P.Froll || 0) * u * dt; E.grade += P.m * 9.81 * (P.sinG || 0) * u * dt;
    for (let i = 0; i < 4; i++) E.slip += (P.ps?.[i] || 0) * dt; E.brake += ((P.bq?.[0] || 0) + (P.bq?.[1] || 0)) * dt;
    const pm = P.ice ? (P.Pmech || 0) : (P.Pmech || 0); if (pm > 0) E.mechDrive += pm * dt; else E.mechRegen -= pm * dt;
    const pe = P.Pel || 0; if (pe > 0) E.elecOut += pe * dt; else E.elecIn -= pe * dt; E.t += dt; }

  const X = P.ext, v = P.v; if (!X) return;
  // 天気
  if (X.wx.rain > 0) P.wxMu = wetMu(X.wx.rain, P.u, v.pTire ?? 230, X.wfd);
  // タイヤ
  const ty = X.ty;
  if (ty) {
    const K = ty.K, hA = K.a + K.b * P.u, Ta = X.wx.airT, Tr = X.wx.trackT;
    for (let i = 0; i < 4; i++) {
      const q = .5 * P.ps[i] + .01 * (P.Fz[i] || 0) * P.u, T = ty.T[i];
      ty.T[i] += (q - hA * (T - Ta) - K.hr * (T - Tr)) / K.C * dt; ty.W[i] += K.kw * P.ps[i] * dt; ty.Ex[i] += P.ps[i] * dt;
      if (ty.T[i] > ty.Tmax[i]) ty.Tmax[i] = ty.T[i];
      P.tg[i] = tyreGrip(K, ty.T[i], ty.W[i]);
    }
  }
  P.muX = P.wxMu * (P.tg[0] + P.tg[1] + P.tg[2] + P.tg[3]) / 4;
  // ブレーキ
  const br = X.br;
  if (br) {
    const B = br.B, Ta = X.wx.airT;
    for (let j = 0; j < 2; j++) {
      const T = br.T[j], C = br.md[j] * BRK.c, hA = (5 + 1.8 * P.u) * B.duct, Tk = T + 273.15, Tak = Ta + 273.15;
      const qo = hA * (T - Ta) + BRK.eps * BRK.sb * BRK.A * (Tk ** 4 - Tak ** 4);
      br.T[j] += (.9 * P.bq[j] / 2 - qo) / C * dt; br.Q[j] += P.bq[j] * dt;   // 1枚あたり：軸の熱の半分
      if (br.T[j] > br.Tmax[j]) br.Tmax[j] = br.T[j];
      P.bf[j] = br.T[j] <= B.on ? 1 : Math.max(BRK.floor, 1 - (1 - BRK.floor) * (br.T[j] - B.on) / (B.full - B.on));
    }
  }
  // 電池
  const b = P.bat;
  if (b && b.soc != null) {
    const ocv = b.V * ocvOf(b.chem, b.soc); b.R = batR(P, b);
    const [Vt, I] = batVI(ocv, b.R, P.Pel || 0); b.Vt = Vt; b.I = I;
    b.soc -= ocv * I * dt / (b.kwh * 3.6e6); if (b.soc < b.socMin) b.socMin = b.soc;
    P.vsc = clamp(b.Vref / Math.max(Vt, 1), 1, 3);
    // 電池の放電の上限（BMS）：端子電圧が下限（公称の 0.82 倍＝NMC 3.0 V/セル相当）を割らない電力まで。駆動トルクを絞る［推定］
    const Vlo = b.V * (v.vCut ?? .82), Pmx = Vlo * Math.max(0, ocv - Vlo) / b.R; b.Pmax = Pmx;
    if ((P.Pel || 0) <= Pmx * 1.02 && Vt < b.Vmin) b.Vmin = Vt;   // 最低電圧は BMS が絞った後の値で記録（絞る直前の1ステップは数えない）
    if ((P.Pel || 0) > Pmx) P.dBms = clamp(P.dBms * Pmx / P.Pel, .02, 1); else P.dBms = Math.min(1, P.dBms + dt * 5);   // 超えたらすぐ絞り、ゆっくり戻す   // 公表の曲線より上には伸ばさない（SOC が高いときの上ぶれはソフトで止めると仮定）
  }
  // 燃料
  const fu = X.fu;
  if (fu) {
    const ice = P.ice, wE = P.rpm * Math.PI / 30, Pb = Math.max(0, P.Tcrank || 0) * wE, N = P.rpm / 1000;
    const ck = X.it?.cold ? coldFric(X.it) : 1;   // 冷えた始動（v.soakT、2026-12-14）：油が冷たいほど摩擦が大きい。既定は 1
    const Pfr = ((.97 + .15 * N + .05 * N * N) * (ice.fmepK ?? 1) * ck + (ice.fmepT ?? 0)) * 1e5 * fu.disp * 1e-3 * P.rpm / 120;   // ice.fmepT：AT・CVT の油圧ポンプの損失 bar（trans.js の setTrans が入れる。MT は 0）   // ice.fmepK：摩擦の倍率（2026-12-11、N-VAN の公表燃費に合わせるため。既定 1＝元のまま）
    const cutoff = (P.o?.thr ?? 0) <= .02 && P.u > 2 && P.rpm > ice.idle * 1.2;
    const Pf = cutoff ? 0 : (Pb + Pfr) / fu.etaI * (X.it?.cold ? coldEnr(X.it) : 1); fu.L += Pf * dt / (FUEL.MJ * 1e6);
    P.Pfuel = Pf; P.Pfr = Pfr; P.Pbrk = Pb;   // エンジンの熱と負担（icetherm.js、2026-12-12）が使う
    if (X.fuelL0 != null) { const dm = Pf * dt / (FUEL.MJ * 1e6) * FUEL.rho; P.m -= dm; P.ms -= dm; }
  }
  if (X.it) iceThermStep(P, dt);
}
// まとめ（summarize で使う）
export function extSummary(P) {
  const X = P.ext; if (!X) return null; const o = {};
  if (X.ty) o.tyre = { T: X.ty.T.map(t => +t.toFixed(1)), Tmax: X.ty.Tmax.map(t => +t.toFixed(1)), W: X.ty.W.map(w => +w.toFixed(5)), grip: P.tg.map(g => +g.toFixed(4)), kind: tyreKind(P.v), EslipMJ: X.ty.Ex.map(e => +(e / 1e6).toFixed(3)) };
  if (X.br) o.brake = { T: X.br.T.map(t => +t.toFixed(0)), Tmax: X.br.Tmax.map(t => +t.toFixed(0)), fade: P.bf.map(f => +f.toFixed(3)), heatMJ: X.br.Q.map(q => +(q / 1e6).toFixed(3)) };
  if (P.bat?.soc != null) o.bat = { soc0: P.bat.soc0, soc: +P.bat.soc.toFixed(4), socMin: +P.bat.socMin.toFixed(4), Vmin: +P.bat.Vmin.toFixed(1), Vnom: P.bat.V, R: +P.bat.R.toFixed(4), chem: P.bat.chem };
  if (P.ext.E) { const E = P.ext.E, k = 1 / 3.6e6, r = x => +(x * k).toFixed(4), ke = .5 * P.m * P.u * P.u - E.ke0;
    o.energy = { unit: 'kWh', aero: r(E.aero), roll: r(E.roll), tireSlip: r(E.slip), brakeFriction: r(E.brake), grade: r(E.grade), kinetic: r(ke), mechDrive: r(E.mechDrive), [P.ice ? 'engineBrake' : 'mechRegen']: r(E.mechRegen),
      batOut: r(E.elecOut), batIn: r(E.elecIn), driveLoss: P.ice ? null : r(E.elecOut - E.mechDrive + E.mechRegen - E.elecIn),
      other: r(E.mechDrive - E.mechRegen - (E.aero + E.roll + E.slip + E.brake + E.grade + ke)) };   // other：車輪の出力のうち、上のどれにも数えていない分（ダンパー・車輪の回転の出入りなど。サーキットで1割前後）
  }
  if (X.it) o.ice = iceThermSummary(P);
  if (X.fu) o.fuel = { L: +X.fu.L.toFixed(4), model: X.fu.on ? 'willans' : 'old', disp: X.fu.disp, massKg: +(P.m).toFixed(1) };
  if (X.wx.on) o.wx = { ...X.wx, wfd: +X.wfd.toFixed(3) };
  return o;
}
