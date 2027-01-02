// 15自由度の車両運動モデル（EVレイアウト検討ツールの physStep を画面から切り離し、勾配・路面・パワートレインを足したもの）
// 自由度：車体の前後・横・ヨー、ばね上の上下・ピッチ・前後別ロール（ボディねじれ）、4輪のばね下上下、4輪の車輪回転
// 座標：ワールドは x・y（m、y は北＝左手系ではなく通常の右手系）、ヨー psi は左回り＋。車体内部は前方＋・左＋。
// 車輪の順：FL, FR, RL, RR
import { G, DEG, massProps, qHalf, airU } from './mass.js';
import { driveAxles } from './spec.js';
import { axleTqMax } from './motorfit.js';
import { mfForWheel, mfForces, mfCoef, mfTrail } from './tire_mf.js';
import { buildEmap, emapPower } from './emap.js';
import { createThermal, thermalStep } from './thermal.js';
import { batteryKwh } from './cycles.js';
import { createExt, extStep, batI } from './ext.js';
import { transActive, tmInit, tmAxle, cvtPick } from './trans.js';   // 変速機の区分（2026-12-12）：'dct'・'at'・'cvt' だけ使う。'mt'・'seq' は従来のまま
export { G, DEG };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const smo = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const MF = (B, C, D, E, x) => D * Math.sin(C * Math.atan(B * x - E * (B * x - Math.atan(B * x))));
const m2 = v => v / 1000;

// アッカーマン操舵：中心舵角 → 左右輪の実舵角
export function ack(dc, v) { const L = m2(v.L), T = m2(v.T); if (Math.abs(dc) < 1e-6) return [dc, dc, 0, 0]; const Rt = L / Math.tan(dc); return [Math.atan(L / (Rt - T / 2)), Math.atan(L / (Rt + T / 2)), 0, 0]; }
export function dcMax(v) { const L = m2(v.L), T = m2(v.T), di = v.steer * DEG; return Math.atan(L / (L / Math.tan(di) + T / 2)); }

// エンジントルク（N·m）
export function engineTorque(ice, rpm) {
  const T = ice.TQ, k = ice.scale ?? 1; for (let i = 1; i < T.length; i++) if (rpm <= T[i][0]) { const [r0, t0] = T[i - 1], [r1, t1] = T[i]; return k * (t0 + (t1 - t0) * (rpm - r0) / (r1 - r0)); }
  return k * T[T.length - 1][1];
}
// 駆動輪での最大駆動力（N）：速度 v（m/s）。速度計画と試験の目安に使う
export function driveForceMax(S, v) {
  const s = S.veh, R = m2(s.tr), drv = driveAxles(S);
  if (s.pt === 'ice') {
    const ice = S.ice; let best = 0;
    ice.gears.forEach(g => { const rpm = v / R * 60 / (2 * Math.PI) * g * ice.final; if (rpm > ice.redline) return; best = Math.max(best, engineTorque(ice, Math.max(rpm, 2500)) * g * ice.final * ice.eta / R); });
    return v * 3.6 >= s.vmax ? 0 : best;
  }
  const k = s.grK ?? 1, w = v / R; if (w * k > s.vmax / 3.6 * 1.1 / R) return 0;   // 減速比の倍率（2026-12-11）
  const f = drv[0] ? k * axleTqMax(s, 0, drv, w * k, R) : 0, r = drv[1] ? k * axleTqMax(s, 1, drv, w * k, R) : 0;
  return v * 3.6 >= s.vmax ? 0 : (f + r) / R;
}

// 速度計画用（2026-12-10）：全開加速のときのギア（エンジン車、driveForceMax と同じ選び方）と、
//  駆動系の回転の重さを車の質量に換算した値 [kg]（車輪4本＋エンジン×（ギア×最終減速比）² またはモーター。wheelInertia と同じ値）
// アクセルオフ回生（エンジン車はエンジンブレーキ）で実際に出る減速の力 [N]。ブレーキの力 Fb [N] を同時にかけると、
//  回生の出力の上限 rgP のうちブレーキの回生が先に使うので、アクセルオフの分は残りだけ（step の FrB・FrL と同じ考え方、2026-12-10）
export function liftForce(S, u, Fb, m) {
  const v = S.veh, L = (v.rgG || 0) * m * G; if (v.pt === 'ice' || v.liftCap === 'off') return L;
  const drv = driveAxles(S), share = (drv[0] ? v.bF : 0) + (drv[1] ? 1 - v.bF : 0), cap = (v.rgP || 0) * 1000 / Math.max(u, 1);
  return Math.max(0, Math.min(L, cap - Math.min(Fb * share, cap)));
}
export function bestGear(S, v) {
  const s = S.veh, R = m2(s.tr), ice = S.ice; if (s.pt !== 'ice' || !ice) return 0; let best = 0, gb = 1;
  ice.gears.forEach((g, k) => { const rpm = v / R * 60 / (2 * Math.PI) * g * ice.final; if (rpm > ice.redline) return; const f = engineTorque(ice, Math.max(rpm, 2500)) * g; if (f > best) { best = f; gb = k + 1; } });
  return gb;
}
export function driveMassEq(S, v) {
  const s = S.veh, R = m2(s.tr), drv = driveAxles(S); let J = 4 * (s.It || 0);
  if (s.drvI !== 'off') {
    if (s.pt === 'ice' && S.ice) { const g = S.ice.gears[bestGear(S, v) - 1] * S.ice.final; J += (s.Je ?? .15) * g * g; }
    else J += (drv[0] ? (s.JmF ?? 7e-4 * s.tqF) : 0) + (drv[1] ? (s.JmR ?? 7e-4 * s.tqR) : 0);
  }
  return J / (R * R);
}

export function createVehicle(S, opt = {}) {
  const v = S.veh, d = massProps(S);
  const L = m2(v.L), T = m2(v.T), a = m2(d.xcg), b = L - a, yc = m2(d.ycg), R = m2(v.tr), mu = v.mu, ms = d.m - 4 * mu, hp = d.hs - m2(v.rch), hrcF = m2(v.rchF ?? v.rch), hrcR = m2(v.rchR ?? v.rch);   // rchF/rchR：前後別のロールセンター高（なければ rch。2026-12-09 追加）
  const Fz0 = [d.cor.FL, d.cor.FR, d.cor.RL, d.cor.RR], k = [v.kf, v.kf, v.kr, v.kr].map(x => x * 1000);
  // Ix（2026-12-10、A2）：ロールの式は車全体の横G を使うので、ロール軸まわりの平行軸の項は (1−ms/m) 倍（従来は二重に数えて、ロールが揺れすぎていた）。v.rollI='axis' で従来
  const P = { S, v, d, L, T, a, b, R, mu, ms, m: d.m, Kus: d.KusRad, hs: d.hs, hp, hrc: m2(v.rch), hrcF, hrcR, hpF: d.hs - hrcF, hpR: d.hs - hrcR,
    Ix: Math.max(d.Ix, 100) + (v.rollI === 'axis' ? 1 : 1 - ms / d.m) * ms * hp * hp, Iy: Math.max(d.Iy, 300), Iz: d.Iz, dcm: dcMax(v), pf: b / L, srate: opt.srate ?? .9,
    xw: [a, a, -b, -b], yw: [T / 2 + yc, -T / 2 + yc, T / 2 + yc, -T / 2 + yc], Fz0, k, c: k.map((kk, i) => 2 * v.zeta * Math.sqrt(kk * Math.max(Fz0[i] / G - mu, 20))),
    kaF: v.arb / DEG * v.arbF / (T * T), kaR: v.arb / DEG * (1 - v.arbF) / (T * T), kt: v.kt * 1000, Ca: [v.Cf, v.Cf, v.Cr, v.Cr],
    drv: driveAxles(S), ice: v.pt === 'ice' ? S.ice : null, gear: 1, shiftT: 0, rpm: 0, cut: 0, regAx: [0, 0],
    u: 0, vv: 0, r: 0, x: 0, y: 0, psi: 0, z: 0, zd: 0, phi: 0, phid: 0, th: 0, thd: 0, pF: 0, pR: 0, pFd: 0, pRd: 0, tw: 0, Mtw: 0,
    dc: [0, 0, 0, 0], fyw: [0, 0, 0, 0], fxw: [0, 0, 0, 0], gam: [0, 0, 0, 0], toe: [0, 0, 0, 0], Mk: 0, zu: [0, 0, 0, 0], zud: [0, 0, 0, 0], w: [0, 0, 0, 0], al: [0, 0, 0, 0], spin: [0, 0, 0, 0],
    zr: [0, 0, 0, 0], zrN: [0, 0, 0, 0], sinG: 0, dl: [0, 0, 0, 0], delta: 0, Fz: [...Fz0], kap: [0, 0, 0, 0], use: [0, 0, 0, 0], defl: [0, 0, 0, 0], ax: 0, ay: 0, axK: 0, Fy: [0, 0],
    abs: [1, 1, 1, 1], absNow: false, tcsNow: false, esc: opt.esc ?? true, escNow: false, dist: 0, t: 0, o: { thr: 0, brk: 0, delta: 0 }, hold: false, zrInit: false,
    // エネルギー（J）：駆動用の電力量（正＝放電）、回生で戻った量、摩擦ブレーキで捨てた量
    Ebat: 0, Ereg: 0, Efric: 0, Pel: 0, Pmech: 0, Freg: 0 };
  // タイヤモデル：v.tyre＝'mf'（Magic Formula 5.2、既定）または 'simple'（2026-12-09 以前の簡略モデル）
  P.lsdT = [0, 0]; P.trl = [0, 0, 0, 0]; P.tcs = [1, 1, 1, 1]; P.Itw = [v.It, v.It, v.It, v.It];
  P.qh = qHalf(v);   // ρ/2（気温・気圧から。既定 0.6）
  P.mf = (v.tyre ?? 'mf') === 'mf' ? Fz0.map((f, i) => v.tir ? mfCoef(v.tir) : mfForWheel(v.fr, P.Ca[i], f, undefined, v.lsens)) : null; P._t = { fx: 0, fy: 0, dx: 1, dy: 1, kx: 0 };   // v.tir：.tir の係数をそのまま全輪に使う（照合用）
  // 電力：v.eff＝'map'（モーター＋インバーターの損失の表、既定）または 'const'（効率 etaM 一定、2026-12-09 以前）。電池は内部抵抗だけの簡易モデル
  P.emap = v.pt !== 'ice' && (v.eff ?? 'map') === 'map' ? buildEmap(S, P.drv, R) : null;
  if (P.emap) { const Vb = (v.mc?.vnom || v.vnom || 360), kwh = batteryKwh(S) || 60; P.bat = { V: Vb, kwh, R: .05 * (Vb / 360) ** 2 * 57.5 / kwh }; }
  P.therm = createThermal(P);
  P.grK = v.pt === 'ice' ? 1 : (v.grK ?? 1);
  P.iceDer = 1; P.Tax = 0; P.rpmW = 0; if (P.ice && transActive(S)) tmInit(P, S);   // 変速機（2026-12-12、trans.js）。P.iceDer：エンジンの熱で出力を絞る倍率（v.iceDerate＝'on' のときだけ 1 未満）
  P.ext = createExt(P); P.bq = [0, 0]; P.Tcrank = 0;   // 追加モデル（2026-12-11、ext.js）：タイヤの温度・摩耗、ブレーキのフェード、電池の SOC、燃料、天気   // 熱と出力制限（C3）。v.therm＝'off' でなし   // 内部抵抗：evinv の 50 mΩ（57.5 kWh・360 V）を容量と電圧で換算（推定）
  P.Ebl = 0;
  P.IxF = P.Ix * P.pf; P.IxR = P.Ix * (1 - P.pf); P.ktw = v.Ktw / DEG; P.ctw = 2 * (v.twZeta ?? .05) * Math.sqrt(P.ktw * P.IxF * P.IxR / (P.IxF + P.IxR));
  P.eAF = v.adF * d.hs / (L * Math.max(v.bF, .1)); P.eAR = v.adR * d.hs / (L * Math.max(1 - v.bF, .1)); P.sg = [1, -1, 1, -1];
  return P;
}
// 初期の位置・向き・速度
export function place(P, x, y, psi, u = 0) { P.x = x; P.y = y; P.psi = psi; P.u = u; P.vv = 0; P.r = 0; P.w = P.w.map(() => u / P.R); }
// 車輪のワールド座標（接地点）
export function wheelXY(P, i) { const c = Math.cos(P.psi), s = Math.sin(P.psi); return [P.x + P.xw[i] * c - P.yw[i] * s, P.y + P.xw[i] * s + P.yw[i] * c]; }

// 軸の最大駆動トルク（車輪、N·m）に、減速比の倍率 v.grK と電池の電圧の影響（P.vsc）を入れたもの（2026-12-11、ext）
//  減速比を k 倍：同じモーターで車輪のトルクが k 倍、モーターの回転が k 倍（最高回転は同じなので最高速は 1/k）［モーターと公表出力は同じと仮定］
//  電圧：端子電圧が下がると、モーターの曲線を回転の方向に縮める（PMSM の弱め界磁の始まりは電圧に比例、近似）
export function axleTqMaxX(P, ax, w) {
  const v = P.v, k = P.grK; if (k === 1 && P.vsc === 1) return axleTqMax(v, ax, P.drv, w, P.R);
  if (w * k > (v.vmax / 3.6) * 1.1 / P.R) return 0;   // モーターの最高回転：公表の最高速の 1.1 倍（axleTqMax と同じ考え）
  return k * axleTqMax(v, ax, P.drv, w * k * P.vsc, P.R);
}
// パワートレイン：駆動輪のトルク（各輪）を Td に入れる。回生ぶんの制動力 Freg を返す
function powertrain(P, o, Td, Fbrake) {
  const v = P.v, R = P.R, drv = P.drv, nAx = drv[0] + drv[1];
  Td.fill(0); P.Freg = 0; P.Pmech = 0;
  if (!nAx) return 0;
  const wF = (P.w[0] + P.w[1]) / 2, wR = (P.w[2] + P.w[3]) / 2, wD = (drv[0] * wF + drv[1] * wR) / nAx;
  const vfade = clamp((v.vmax - P.u * 3.6) / 4, 0, 1);
  if (P.ice) {
    const ice = P.ice, n = ice.gears.length, rpmOf = g => wD * 60 / (2 * Math.PI) * ice.gears[g - 1] * ice.final;
    P.shiftT -= 1; if (P.upHold > 0) P.upHold -= 1;
    if (P.shiftT <= 0) {
      // 自動変速：踏み込み時は駆動力が最大のギア、それ以外はレブの手前で上げ、低回転で下げる
      let g = P.gear;
      if (P.tmK?.dense) g = cvtPick(P, o, rpmOf, v.shift === 'eco' || (v.shift !== 'sport' && P.shiftEco));   // CVT（trans.js）
      else if (o.thr > (P.cyc ? (P.tmK ? Math.max(v.kickThr ?? .9, v.wotThr ?? .6) : (v.wotThr ?? .6)) : .6)) { let best = -1;   // v.wotThr：走行サイクルで「全開の変速」に切り替える開度（2026-12-11、N-VAN。既定 0.6）
        //  2026-12-12：AT・DCT（P.tmK）は走行サイクルでは開度 v.kickThr（既定 0.9）を超えたときだけ全開の変速（キックダウン）。0.6 だと 4→2→4 速を0.5秒ごとに繰り返していた（GR86 6AT の WLTC）。MT・シーケンシャルは従来のまま
        const fOf = k => engineTorque(ice, Math.max(rpmOf(k), 2500)) * ice.gears[k - 1]; for (let k = 1; k <= n; k++) { const r = rpmOf(k); if (r > ice.redline - (v.upMargin ?? 150)) continue; const f = fOf(k); if (f > best) { best = f; g = k; } }
        // 2026-12-10：シフトアップ直後にトルク切れで回転が落ち、下のギアのほうが駆動力が大きく見えて上げ下げを繰り返していた（GR86 で1周70回）。
        //  下げるのは、下のギアの回転がレブの700 rpm手前より低く、駆動力が5%以上大きいときだけ（ヒステリシス、v.gearHys＝'off' で従来）
        if (g < P.gear && v.gearHys !== 'off' && (rpmOf(g) > ice.redline - 700 || best < 1.05 * fOf(P.gear))) g = P.gear;
        // 2026-12-12：急な上り（暗峠）でシフトアップを早めたり、トルクが切れる時間を長くしたりすると、上げ下げを数百回くり返していた（N-VAN で 33→約310回）。
        //  v.gearHill＝'off' で従来。人の運転に近づける3つの決まり［推定：運転のしかたの目安で、実車の記録とは合わせていない］：
        //  (1) 坂を見たシフトアップ：上のギアに上げると、トルクが切れる間に落ちた速度で坂と空気・転がり抵抗に勝てないなら、今のギアのままレブまで引っ張る
        //  (2) 下げてよい回転は、上げる回転（レブ − upMargin）より 500 rpm 以上低いときだけ（ヒステリシスを upMargin に合わせる。既定の upMargin 150 では従来の 700 rpm のまま）
        //  (3) シフトアップから 1.0 秒は下げない。ただし今のギアの回転がレブの 35% を下回ったら下げる（坂で失速したとき）
        if (v.gearHill !== 'off' && g !== P.gear) {
          const upM = v.upMargin ?? 150, Rres = P.m * G * (P.sinG || 0) + (P.Faero || 0) + (P.Froll || 0);
          if (g > P.gear && P.u > 1 && Rres > 0) {
            const tc = P.tmK ? P.tmK.tSh : (ice.tCut ?? .25), u1 = Math.max(.5, P.u - Rres / P.m * tc), r1 = rpmOf(g) * u1 / P.u;
            const F1 = engineTorque(ice, Math.max(r1, ice.idle)) * ice.gears[g - 1] * ice.final * ice.eta * (P.iceDer ?? 1) / R;
            if (F1 < 1.02 * Rres && rpmOf(P.gear) < ice.redline) g = P.gear; }
          else if (g < P.gear && (rpmOf(g) > ice.redline - Math.max(700, upM + 500) || ((P.upHold || 0) > 0 && rpmOf(P.gear) > .35 * ice.redline))) g = P.gear; } }
      else if (v.shift === 'eco' || (v.shift !== 'sport' && P.shiftEco)) {
        // 燃費寄りの変速（2026-12-11）：アクセル開度に応じた回転で上げる（上げた後の回転が下げる回転より上のときだけ）。走行サイクルと「ふだんの運転」で使う
        //  上げる回転＝1800＋3000×開度、下げる回転＝1100＋1500×開度［推定：一般的なAT・ふだんのMT操作の目安］。v.shift＝'sport' で従来
        const up = (v.ecoUp ?? 1800) + (v.ecoUpK ?? 3000) * o.thr, dn = (v.ecoDn ?? 1100) + (v.ecoDnK ?? 1500) * o.thr;   // 4つの値は設定で変えられる（2027-01-01、PC の自動探索 pc/tune.py 用。既定は前と同じ）
        if (g < n && rpmOf(g) > up && rpmOf(g + 1) > dn + 200) g++; else if (g > 1 && rpmOf(g) < dn) g--;
        // 2026-12-17：ふだんの運転の急な上り（暗峠）で、MT が 1↔2 速を数 m ごとに上げ下げしていた（ヴィッツ 1周 420 回、N-VAN 174 回、GR86 148 回）。
        //  上げるとトルクが切れる間に坂で速さが落ち、運転手が踏み増して下げる回転（開度で上がる）を下回り、すぐ下げていた。上の全開の変速の (1)(3) と同じ考えを入れる：
        //  (1) 上げた後、切れる間に落ちた速さで、坂と抵抗に勝つのに要る開度での下げる回転より 200 rpm 上にいられるときだけ上げる（勝てないなら今のギアのまま）
        //  (3) 上げてから upHold（1.0 秒）は下げない。ただし 1100 rpm（開度 0 の下げる回転）を下回ったら下げる。v.ecoHill＝'off' で従来
        if (v.ecoHill !== 'off' && g !== P.gear) {
          const Rres = P.m * G * (P.sinG || 0) + (P.Faero || 0) + (P.Froll || 0), kdThr = P.cyc ? (P.tmK ? Math.max(v.kickThr ?? .9, v.wotThr ?? .6) : (v.wotThr ?? .6)) : .6;
          if (g > P.gear && P.u > 1 && Rres > 0) {
            const tc = P.tmK ? P.tmK.tSh : (ice.tCut ?? .25), u1 = Math.max(.5, P.u - Rres / P.m * tc), r1 = rpmOf(g) * u1 / P.u;
            const Fmax = engineTorque(ice, Math.max(r1, ice.idle)) * ice.gears[g - 1] * ice.final * ice.eta * (P.iceDer ?? 1) / R, need = Rres / Math.max(Fmax, 1);
            if (need > .8 * kdThr || r1 < 1100 + 1500 * need + 200) g = P.gear; }
          else if (g < P.gear && (P.upHold || 0) > 0 && rpmOf(P.gear) > 1100) g = P.gear; }
        while (g > 1 && rpmOf(g) < 1000) g--; if (rpmOf(g) > ice.redline - 300 && g < n) g++; }
      else if ((v.dsBrk ?? 'on') !== 'off' && o.brk > .05 && !P.tmK) {   // 2026-12-14（おまかせ A4）：ブレーキ中に1段ずつシフトダウン（ヒール＆トゥで回転を合わせる想定）。下のギアの回転が レブ−v.dsMargin（既定 1000 rpm）より低いときだけ。MT・シーケンシャルだけ。2026-12-14 ユーザーの指示で既定オン（v.dsBrk＝'off' で従来の「頂点で一気に落とす」）
        if (g > 1 && rpmOf(g - 1) < ice.redline - (v.dsMargin ?? 1000)) { g--; P.dsN = (P.dsN || 0) + 1; } }
      else { if (rpmOf(g) > ice.redline - 300 && g < n) g++; else if (g > 1 && rpmOf(g) < 1800) g--; while (g > 1 && rpmOf(g) < 1300) g--; }
      if (g > P.gear) P.upHold = 2000;   // 1.0 s（0.5 ms刻み）：上の (3)
      if (g !== P.gear) { if (P.tmK) { if (g > P.gear) P.cut = Math.round(P.tmK.tSh * 2000); P.gear = g; P.shiftT = P.tmK.minInt; }   // DCT・AT・CVT（trans.js）：トルクが落ちる時間と変速の間隔は変速機ごと
        else { if (g > P.gear) P.cut = Math.round((ice.tCut ?? .25) * 2000); P.gear = g; P.shiftT = 600; } }   // 0.3 s（0.5 ms刻み）は変えない。シフトアップは tCut 秒（既定0.25 s）トルクを切る
    }
    if (P.cut > 0) P.cut -= 1;
    if (P.tmK) {   // DCT・AT・CVT：trans.js が軸のトルク・エンジン回転・クランクのトルクを決める
      const Tax = tmAxle(P, o, wD, vfade, -v.rgG * (o.lift ?? 1) * P.m * G * R);
      for (let i = 0; i < 4; i++) { const ax = i < 2 ? 0 : 1; if (drv[ax]) Td[i] = Tax / nAx / 2; }
      P.Tax = Tax; P.Pmech = Tax * wD; return 0;
    }
    const rpm = rpmOf(P.gear); P.rpm = Math.max(rpm, ice.idle); P.rpmW = rpm;
    let Tax = 0;
    if (P.cut > 0) Tax = 0;
    else if (o.thr > .02 && rpm < ice.redline) Tax = o.thr * engineTorque(ice, Math.max(rpm, P.gear === 1 ? (v.launchRpm ?? 2500) : ice.idle)) * ice.gears[P.gear - 1] * ice.final * ice.eta * vfade * P.iceDer;   // v.launchRpm：発進でクラッチを滑らせて保つ回転（既定 2500、2026-12-12 に名前を付けただけ）
    else if (o.thr <= .02 && P.u > 2 && rpm > ice.idle * 1.2) Tax = -v.rgG * (o.lift ?? 1) * P.m * G * R;   // エンジンブレーキ
    for (let i = 0; i < 4; i++) { const ax = i < 2 ? 0 : 1; if (drv[ax]) Td[i] = Tax / nAx / 2; }
    P.Tcrank = Tax > 0 ? Tax / (ice.gears[P.gear - 1] * ice.final * ice.eta) : 0; P.Tax = Tax;
    P.Pmech = Tax * wD;
    return 0;
  }
  // EV：前後のモーター（出力・トルク上限）、回生（アクセルを離したとき＋ブレーキ時に優先）
  const H = P.therm, dB = P.dBms ?? 1, dF = (H ? H.der[0] * H.derB : 1) * dB, dR = (H ? H.der[1] * H.derB : 1) * dB;   // dB：電池の放電の上限（ext.js、2026-12-11）   // 熱による出力制限（C3）
  const mxF = drv[0] ? axleTqMaxX(P, 0, wF) : 0, mxR = drv[1] ? axleTqMaxX(P, 1, wR) : 0;   // モーターの性能曲線（2026-12-10）
  const TaF = o.thr * mxF * vfade * dF, TaR = o.thr * mxR * vfade * dR;
  // 4WD の前後配分（2026-12-10、A4）：トラクション制御で絞られた軸の分を、余裕のある軸へ回す（前ステップのすべりの結果を使う）
  let tF = TaF, tR = TaR;
  if (drv[0] && drv[1] && v.awdMode !== 'fixed' && o.thr > .02) {
    const cF = mxF * vfade * dF, cR = mxR * vfade * dR;
    const kF = (P.tcs[0] + P.tcs[1]) / 2, kR = (P.tcs[2] + P.tcs[3]) / 2, lostF = TaF * (1 - kF), lostR = TaR * (1 - kR);
    tR = Math.min(cR, TaR + lostF); tF = Math.min(cF, TaF + lostR);
  }
  Td[0] = Td[1] = tF / 2; Td[2] = Td[3] = tR / 2;
  // ブレーキ時の回生は、駆動輪の軸が受け持つ制動力（前後配分 bF）の範囲だけ。前後の配分を崩さない
  const share = (drv[0] ? v.bF : 0) + (drv[1] ? 1 - v.bF : 0), lift = o.thr <= .02 && P.u > 1 ? v.rgG * (o.lift ?? 1) * P.m * G : 0;   // o.lift：アクセルオフ回生の強さ 0〜1（省略時 1）
  const Fcap = v.rgP * 1000 / Math.max(P.u, 1) * Math.min(dF, dR), FrB = P.u > 1 ? Math.min(Fbrake * share, Fcap) : 0, FrL = P.u > 1 ? Math.min(lift, Math.max(Fcap - FrB, 0)) : 0;
  const ax0 = drv[0] ? v.bF / share : 0;   // 回生の前後の分け方（両軸駆動ならブレーキ配分どおり）
  P.regAx = [(FrB + FrL) * (drv[0] ? (drv[1] ? ax0 : 1) : 0), (FrB + FrL) * (drv[1] ? (drv[0] ? 1 - ax0 : 1) : 0)];
  for (let i = 0; i < 4; i++) Td[i] -= P.regAx[i < 2 ? 0 : 1] * R / 2;
  P.Freg = FrB + FrL;
  P.Pmech = 0; for (let i = 0; i < 4; i++) P.Pmech += Td[i] * P.w[i];   // 駆動（＋）と回生（−）の機械出力
  return FrB;
}

// 1ステップ進める。o = {thr, brk, delta}（brk は全制動力 / 車重、delta は中心舵角の目標 rad）
// env があれば env.update(P) が P.zrN（各輪の路面高さ、車体まわりの局所値 m）と P.sinG（上り＋の勾配の sin）、P.cosG（勾配の cos）、P.kv（縦の曲率 1/m、谷＋）を入れる
const _Td = [0, 0, 0, 0];
// ダンパー（2026-12-10、A2）：v.dmpR＝伸び側÷縮み側の減衰の比（既定 1＝従来の線形）、v.dmpK＝折れ点の速度 m/s（0＝折れなし）、
//  v.dmpH＝折れ点より速い側の減衰の倍率。伸び・縮みの平均が従来の係数 c（減衰比 zeta から計算）になるように分ける
function damp(P, i, dd) {
  const v = P.v, R = v.dmpR ?? 1, c = P.c[i] * (dd >= 0 ? 2 / (1 + R) : 2 * R / (1 + R)), vk = v.dmpK || 0, a = Math.abs(dd);
  return vk > 0 && a > vk ? Math.sign(dd) * c * (vk + (v.dmpH ?? 1) * (a - vk)) : c * dd;
}
// 空力マップ（2026-12-10、A3、係数はすべて推定）：車高とピッチでダウンフォースと前後の割合が変わり、ダウンフォースが増えると抗力も増える
//  v.aClH：ばねの縮み 1 mm あたりの ClA の増え方（割合、既定 0）、v.aBal：ピッチ（前下がり＋）1° あたりの前の割合 clF の増え方（既定 0）、
//  v.aCdCl：ClA が 1 増えたときの CdA の増え方（既定 0）
function aeroCl(P) {
  const v = P.v, ClA = v.ClA || 0, clF = v.clF ?? .45; if (!ClA || !(v.aClH || v.aBal)) return [ClA, clF];
  const comp = (P.defl[0] + P.defl[1] + P.defl[2] + P.defl[3]) / 4 * 1000;
  return [ClA * Math.min(1.5, Math.max(.5, 1 + (v.aClH || 0) * comp)), Math.min(.8, Math.max(.2, clF + (v.aBal || 0) * P.th / DEG))];
}
function aeroCdA(P) { const v = P.v; return v.aCdCl && v.ClA ? v.CdA + v.aCdCl * (aeroCl(P)[0] - v.ClA) : v.CdA; }
// LSD の種類（推定値）：kv＝回転差 1 rad/s あたりの移すトルク N·m、pre＝プリロード N·m、tbr＝トルク比
const LSD = { open: null, torsen: { kv: 300, pre: 0, tbr: 2.0 }, clutch: { kv: 600, pre: 150, tbr: 2.5 }, elsd: { kv: 800, pre: 50, tbr: 3.0 } };
// 駆動系の回転慣性を車輪に足す（2026-12-10、A4）：EV はモーターの回転子×減速比²（v.JmF・v.JmR、車輪側の値 kg·m²。なければ車輪トルク×7e-4 の推定）、
//  エンジン車はエンジン（v.Je、既定 0.15）×（ギア×最終減速比）²。差動の左右に半分ずつ（v.drvI＝'off' でなし）
function wheelInertia(P, o) {
  const v = P.v; if (v.drvI === 'off') return;
  for (let j = 0; j < 2; j++) {
    let J = 0;
    // エンジン車：ブレーキ・シフト中はクラッチを切るとみなす
    if (P.ice) { if (P.drv[j] && o.thr > .02 && P.cut <= 0 && !(P.tmK?.tc && !P.tmLock)) {   // トルコンが滑っているときはエンジンの慣性は車輪につながらない（2026-12-12）
      const g = P.ice.gears[P.gear - 1] * P.ice.final; J = (v.Je ?? .15) * g * g / (P.drv[0] + P.drv[1]); } }
    else J = ((j ? v.JmR : v.JmF) ?? 7e-4 * (j ? v.tqR : v.tqF)) || 0;
    P.Itw[2 * j] = P.Itw[2 * j + 1] = v.It + J / 2;
  }
}
export function step(P, dt, o, env) {
  wheelInertia(P, o);
  const v = P.v, R = P.R; P.o = o;
  P.delta += clamp(clamp(o.delta, -P.dcm, P.dcm) - P.delta, -P.srate * dt, P.srate * dt); const dA = ack(P.delta, v);
  // K&C：静的トー・バンプステア・横力コンプライアンス・操舵系のねじれ（SAT＋スクラブ半径×前後力）
  const RPM = DEG / .1, flt = Math.min(1, dt / .004);
  for (let i = 0; i < 4; i++) {
    const fr = i < 2, sg = P.sg[i], toe = (fr ? v.toeF : v.toeR) * DEG + (fr ? v.bsF : v.bsR) * RPM * P.defl[i];
    let tgt = fr ? -v.csF * DEG / 1000 * P.fyw[i] : v.csR * DEG / 1000 * P.fyw[i];
    if (fr) { const tp = P.trl[i], Mk = -(tp + v.mt / 1000) * P.fyw[i] - sg * v.ko / 1000 * P.fxw[i]; tgt += Mk / (v.Ks / DEG); }
    P.dc[i] += (tgt - P.dc[i]) * flt; P.toe[i] = toe; P.dl[i] = dA[i] - sg * toe + P.dc[i];
  }
  // 路面入力
  if (env) env.update(P); else { P.zrN.fill(0); P.sinG = 0; P.cosG = 1; P.kv = 0; }
  if (!P.zrInit) { for (let i = 0; i < 4; i++) P.zr[i] = P.zrN[i]; P.zrInit = true; }
  const zrd = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) { zrd[i] = (P.zrN[i] - P.zr[i]) / dt; P.zr[i] = P.zrN[i]; }
  // サスペンション（ばね・ダンパー・バンプストッパー・リバウンドストッパー）
  const Fs = [0, 0, 0, 0], df = [0, 0, 0, 0], jn = v.jnc / 1000, rb = v.reb / 1000;
  for (let i = 0; i < 4; i++) {
    const ph = i < 2 ? P.pF : P.pR, phd = i < 2 ? P.pFd : P.pRd, zs = P.z + P.yw[i] * ph - P.xw[i] * P.th, zsd = P.zd + P.yw[i] * phd - P.xw[i] * P.thd, d = P.zu[i] - zs, dd = P.zud[i] - zsd;
    let f = P.k[i] * d + damp(P, i, dd); if (d > jn) { const e = d - jn; f += P.k[i] * (6 * e + 1500 * e * e); } if (d < -rb) f += P.k[i] * 20 * (d + rb); Fs[i] = f; df[i] = d;
  }
  const aF = P.kaF * (df[0] - df[1]), aR = P.kaR * (df[2] - df[3]); Fs[0] += aF; Fs[1] -= aF; Fs[2] += aR; Fs[3] -= aR;
  // アンチダイブ／アンチリフト／アンチスクオット
  for (let i = 0; i < 4; i++) Fs[i] += i < 2 ? -P.fxw[i] * P.eAF : P.fxw[i] * P.eAR;
  // タイヤ縦力（路面追従）＋ロールセンターによる幾何学的荷重移動
  const Fzt = [0, 0, 0, 0], Fz = [0, 0, 0, 0]; for (let i = 0; i < 4; i++) Fzt[i] = Math.max(0, P.Fz0[i] + P.kt * (P.zr[i] - P.zu[i]) + 800 * (zrd[i] - P.zud[i]));
  const gF = P.Fy[0] * P.hrcF / P.T, gR = P.Fy[1] * P.hrcR / P.T; Fz[0] = Math.max(0, Fzt[0] - gF); Fz[1] = Math.max(0, Fzt[1] + gF); Fz[2] = Math.max(0, Fzt[2] - gR); Fz[3] = Math.max(0, Fzt[3] + gR);
  // 駆動・制動（回生を優先し、残りを摩擦ブレーキで前後配分）
  P.regAx = [0, 0]; const Fb = o.brk * P.m * G; powertrain(P, o, _Td, Fb);
  // 摩擦ブレーキ：各軸の受け持ち（前後配分）から、その軸の回生ぶん（ブレーキ由来のみ）を引く
  const rb0 = Math.min(P.regAx[0], Fb * v.bF), rb1 = Math.min(P.regAx[1], Fb * (1 - v.bF));
  const FfF = Math.max(0, Fb * v.bF - rb0), FfR = Math.max(0, Fb * (1 - v.bF) - rb1);
  const Tb = [FfF / 2 * R, FfF / 2 * R, FfR / 2 * R, FfR / 2 * R];
  // 横滑り防止（ESC、簡易版）：オーバーステアで横すべり角が大きいとき、外側の前輪にブレーキをかけ、駆動を弱める
  P.escNow = false;
  if (P.esc && P.u > 5) {
    const beta = Math.atan2(P.vv, P.u), ab = Math.abs(beta);
    if (beta * P.r < 0 && ab > 2.5 * DEG) { const k = clamp((ab - 2.5 * DEG) / (5 * DEG), 0, 1), out = P.r > 0 ? 1 : 0; Tb[out] += k * .7 * Fz[out] * v.fr * R; P.escNow = true; for (let i = 0; i < 4; i++) if (_Td[i] > 0) _Td[i] *= 1 - .7 * k; }
  }
  if (P.ext?.br) for (let i = 0; i < 4; i++) Tb[i] *= P.bf[i < 2 ? 0 : 1];   // ブレーキのフェード（ext.js）
  // LSD（2026-12-10、A4）：左右の回転差を減らす向きにトルクを移す。上限＝プリロード＋(TBR−1)/(TBR+1)×軸のトルク。v.lsdF・v.lsdR（'open' 既定、'torsen'、'clutch'、'elsd'）
  for (let j = 0; j < 2; j++) {
    const L = LSD[(j ? v.lsdR : v.lsdF) || 'open']; if (!L || !P.drv[j]) continue;
    const a = 2 * j, Tax = _Td[a] + _Td[a + 1], dw = P.w[a] - P.w[a + 1], tbr = (j ? v.tbrR : v.tbrF) ?? L.tbr;
    const cap = L.pre + (tbr - 1) / (tbr + 1) * Math.abs(Tax), tr = clamp(L.kv * dw, -cap, cap);
    _Td[a] -= tr / 2; _Td[a + 1] += tr / 2; P.lsdT[j] = tr;
  }
  P.TdAx = [_Td[0] + _Td[1], _Td[2] + _Td[3]];   // 前後の軸の駆動トルク（車輪側、N·m）。インバーター評価に使う
  let SFx = 0, SFy = 0, Mz = 0; const Fya = [0, 0], bq = P.bq; bq[0] = bq[1] = 0; P.absNow = false; P.tcsNow = false; let Pfric = 0;
  for (let i = 0; i < 4; i++) {
    const c = Math.cos(P.dl[i]), s = Math.sin(P.dl[i]), vx = P.u - P.r * P.yw[i], vy = P.vv + P.r * P.xw[i];
    const vxw = vx * c + vy * s, vyw = -vx * s + vy * c, den = Math.max(Math.abs(vxw), 2);
    P.al[i] += (Math.abs(vxw) + .3) / v.sig * (Math.atan2(-vyw, Math.max(Math.abs(vxw), .5)) - P.al[i]) * dt;
    const kap = (P.w[i] * R - vxw) / den, fz = Fz[i], fn = P.Fz0[i]; let Ck = 18 * Math.max(fz, 50); let fx = 0, fy = 0;
    if (fz > 1) {
      const mR = (P.muRd ?? 1) * P.wxMu * P.tg[i], mu = v.fr * mR * (1 - (v.lsens ?? .08) * (fz / fn - 1)), Ca = P.Ca[i] * Math.sin(2 * Math.atan(fz / (1.2 * fn))) / Math.sin(2 * Math.atan(1 / 1.2));
      // キャンバー：静的＋バンプ変化＋車体ロール（外倒れ＋）→ キャンバースラストを等価スリップ角として合成
      const fr = i < 2, gm = (fr ? v.cam0F : v.cam0R) * DEG + (fr ? v.cgF : v.cgR) * RPM * P.defl[i] - P.sg[i] * (fr ? P.pF : P.pR); P.gam[i] = gm;
      if (P.mf) {   // MF 5.2：複合すべり・荷重感度・キャンバーは係数のとおり（γ は左へ倒れる向きが正）
        const t = mfForces(P.mf[i], fz, kap, P.al[i], P.sg[i] * gm, mR, P._t); fx = t.fx; fy = t.fy; Ck = Math.max(t.kx, 5 * fz);
        if (P.w[i] > .1) fx -= .011 * fz; P.use[i] = Math.hypot(fx / t.dx, fy / t.dy);
      } else {
      const kp = Math.max(1 + kap, .05), sx = kap / kp, sy = (Math.tan(P.al[i]) + .12 * P.sg[i] * gm) / kp, sgm = Math.hypot(sx, sy);
      if (sgm > 1e-7) { const Dx = mu * fz * 1.05, Dy = mu * fz; fx = MF(Ck / (1.65 * Dx), 1.65, Dx, -.4, sgm) * sx / sgm; fy = MF(Ca / (1.3 * Dy), 1.3, Dy, -.6, sgm) * sy / sgm; }
      if (P.w[i] > .1) fx -= .011 * fz; P.use[i] = Math.hypot(fx, fy) / (mu * fz);
      }
    } else { P.use[i] = 0; P.gam[i] = 0; }
    P.fxw[i] = fx; P.fyw[i] = fy;
    // トレール（2026-12-22）：MF のタイヤでは MF 5.2 の形（荷重に比例、すべり角で減る。vdyn と同じ）。v.satMode＝'old' または簡略タイヤでは従来の tp×(1−使用率)
    P.trl[i] = P.mf && v.satMode !== 'old' ? (fz > 1 ? mfTrail(v.tp / 1000, fz, P.Fz0[i], P.al[i], P.muRd ?? 1) : 0) : v.tp / 1000 * Math.max(0, 1 - P.use[i]);
    const Msat = -P.trl[i] * fy;
    P.kap[i] = kap;
    // ABS・トラクションコントロール（回生トルクもスリップで弱める）
    // ABS（2026-12-10、A3）：すべり率を目標 −0.10 付近に保つ連続制御。低速でも効くよう、判定用のすべり率は分母の下限 0.5 m/s で計算
    //  （従来の入り切り式は 5 m/s 以下で減速が約2割落ちていた。v.absMode＝'old' で従来）
    if ((o.brk > 0 || _Td[i] < 0) && P.u > (v.absMode === 'old' ? 2 : .7)) {
      if (v.absMode === 'old') { if (kap < -.14) P.abs[i] = .45; else if (kap > -.07) P.abs[i] = Math.min(1, P.abs[i] + 3 * dt); }
      else { const kA = (P.w[i] * R - vxw) / Math.max(Math.abs(vxw), .5); P.abs[i] = Math.min(1, Math.max(.05, P.abs[i] + dt * 120 * (kA + .10) * (kA < -.10 ? 4 : 1))); }
    } else P.abs[i] = 1;
    // トラクション制御（2026-12-10、A4）：すべり率 0.10 を保つ連続制御（v.tcsMode＝'old' で従来の入り切り）
    let td = _Td[i];
    if (v.tcsMode === 'old') { if (kap > .15 && td > 0) { td *= .35; P.tcsNow = true; } }
    else if (td > 0) { P.tcs[i] = Math.min(1, Math.max(.05, P.tcs[i] + dt * 120 * (.10 - kap) * (kap > .10 ? 4 : 1))); td *= P.tcs[i]; if (P.tcs[i] < .98) P.tcsNow = true; } else P.tcs[i] = 1; if (td < 0) td *= P.abs[i]; if (P.abs[i] < 1) P.absNow = true;
    // 車輪回転（線形陰解法）
    const It = P.Itw[i], Dimp = 1 + dt * R * R * Ck / (It * den); let wn = P.w[i] + dt * (td - fx * R) / It / Dimp;
    // 2026-12-16：摩擦ブレーキのトルクも駆動トルクと同じく陰解法の係数 Dimp で割る。従来は割らずに引いていたため、タイヤが受け止める制動力が
    //  ブレーキの指令の Dimp 倍（0.5 ms 刻みで約 1.3〜2 倍、低速ほど大きい）になっていた（0.4G の踏みで 0.58G、0.7G で 0.9G）。v.brkImp＝'old' で従来
    const bd = Tb[i] * P.abs[i] / It * dt / (v.brkImp === 'old' ? 1 : Dimp); wn = wn > bd ? wn - bd : 0;
    const pb = Tb[i] * P.abs[i] * Math.abs(P.w[i]); Pfric += pb; bq[i < 2 ? 0 : 1] += pb; P.ps[i] = Math.abs(fx * (P.w[i] * R - vxw)) + Math.abs(fy * vyw); P.w[i] = wn; P.spin[i] += wn * dt;
    const Fx = fx * c - fy * s, Fy = fx * s + fy * c; SFx += Fx; SFy += Fy; Mz += P.xw[i] * Fy - P.yw[i] * Fx + Msat; Fya[i < 2 ? 0 : 1] += Fy;
  }
  P.Mk = 0; for (let i = 0; i < 2; i++) P.Mk += -(P.trl[i] + v.mt / 1000) * P.fyw[i] - P.sg[i] * v.ko / 1000 * P.fxw[i];
  P.Fy = Fya;
  { let t0 = 0, t1 = 0; for (let i = 0; i < 4; i++) { t0 += Tb[i]; t1 += Tb[i] * P.abs[i]; } P.bEff = t0 > 1 ? t1 / t0 : 1; }   // 2026-12-17：ABS が捨てずに残ったブレーキの割合（運転手の踏み増し用。物理には効かない）
  // 平面運動（勾配：重力の坂方向の成分。荷重移動はタイヤの前後力から出る）
  // 走行抵抗：空気（½ρ CdA v²、ρ=1.2）＋転がり抵抗（係数 crr＋crrV·u、なければ0.010。低速では弱める）
  const ua = airU(v, P.u), Faero = P.qh * aeroCdA(P) * ua * ua * Math.sign(ua), Froll = ((v.crr ?? .010) + (v.crrV || 0) * P.u) * P.m * G * Math.min(1, P.u / .5), Fa = Faero + Froll, gx = -G * P.sinG; P.Faero = Faero; P.Froll = Froll;   // 内訳はエネルギーの集計用（2026-12-11）   // crrV：速度に比例する分（per m/s、米EPAの走行抵抗の B 項。2026-12-09 追加）
  if (P.hold || (P.u < .05 && o.thr === 0)) { P.u = P.vv = P.r = 0; P.ax = P.ay = 0; P.axK = 0; }
  else { P.ax = (SFx - Fa) / P.m; P.ay = SFy / P.m; P.axK = P.ax + gx; P.u = Math.max(0, P.u + (P.axK + P.vv * P.r) * dt); P.vv += (P.ay - P.u * P.r) * dt; P.r += Mz / P.Iz * dt; }
  const cps = Math.cos(P.psi), sps = Math.sin(P.psi);
  P.x += (P.u * cps - P.vv * sps) * dt; P.y += (P.u * sps + P.vv * cps) * dt; P.psi += P.r * dt; P.dist += P.u * dt; P.t += dt;
  // ばね上（上下・前後別ロール・ピッチ）とばね下
  const mF = P.ms * P.pf, mR = P.ms - mF, Mtw = P.ktw * (P.pF - P.pR) + P.ctw * (P.pFd - P.pRd); P.Mtw = Mtw;
  let Fsum = 0, MxF = mF * P.hpF * (P.ay + G * P.pF) - Mtw, MxR = mR * P.hpR * (P.ay + G * P.pR) + Mtw, My = -P.ms * P.ax * P.hs + P.ms * G * P.hs * P.th;
  // 空気抵抗のピッチ（2026-12-22）：空気抵抗は路面ではなく風圧中心の高さ（v.hcp mm、なければばね上の重心高）にかかるので、一定速でも後ろへ荷重が移る（抗力×高さ÷WB）。
  //  従来は ax（空気抵抗を含む）だけでピッチを出していて、一定速では 0 だった。vdyn（cp_height）と同じ考え。v.aeroPitch＝'off' で従来
  if (v.aeroPitch !== 'off') My -= P.Faero * (v.hcp != null ? m2(v.hcp) : P.hs);
  // ダウンフォース：0.6×ClA×u²（ρ/2≈0.6）を前後の車軸位置に clF：1−clF で分け、ばね上を下へ押す（ばね・タイヤを通って輪荷重が増える）
  const [ClAe, clFe] = aeroCl(P), Fdn = P.qh * ClAe * ua * ua, FdF = Fdn * clFe, FdR = Fdn - FdF; P.Fdown = Fdn;
  // 勾配と縦の曲率（2026-12-10、A3）：路面に垂直な見かけの重力 gn＝G·cosθ＋u²·κv（谷で重く、峠の頂上で軽い）。静的なつり合いからの差 dG を上下に加える
  const dG = G * ((P.cosG ?? 1) - 1) + P.u * P.u * (P.kv || 0); P.gn = G + dG;
  Fsum -= Fdn + P.ms * dG; My += P.xw[0] * FdF + P.xw[2] * FdR;
  for (let i = 0; i < 4; i++) { Fsum += Fs[i]; if (i < 2) MxF += P.yw[i] * Fs[i]; else MxR += P.yw[i] * Fs[i]; My -= P.xw[i] * Fs[i]; P.zud[i] += ((Fzt[i] - P.Fz0[i]) - Fs[i] - P.mu * dG) / P.mu * dt; P.zu[i] += P.zud[i] * dt; }
  P.zd += Fsum / P.ms * dt; P.pFd += MxF / P.IxF * dt; P.pRd += MxR / P.IxR * dt; P.thd += My / P.Iy * dt; P.z += P.zd * dt; P.pF += P.pFd * dt; P.pR += P.pRd * dt; P.th += P.thd * dt;
  P.phi = P.pF * P.pf + P.pR * (1 - P.pf); P.phid = P.pFd * P.pf + P.pRd * (1 - P.pf); P.tw = P.pF - P.pR;
  P.Fz = Fz; P.defl = df;
  // エネルギー：EVは電池から見た電力（駆動は効率で割り、回生は掛ける）
  const eta = v.etaM || .9, Pm = P.Pmech;
  if (P.emap) {   // 表から：軸ごとの駆動力（車輪側）と車速 → 電池端子の電力。回生は負
    let Pdc = 0; const ax = P.emap.ax;
    for (let j = 0; j < 2; j++) if (ax[j]) { const wA = j ? (P.w[2] + P.w[3]) / 2 : (P.w[0] + P.w[1]) / 2; Pdc += emapPower(ax[j].map, P.TdAx[j] / R / P.grK, Math.abs(wA) * R * P.grK); }
    P.Pel = Pdc; P.Ebat += Pdc * dt; if (Pdc < 0) P.Ereg += -Pdc * dt;
    const I = P.bat.soc != null ? batI(P.bat, Pdc) : Pdc / P.bat.V; P.Ebl += I * I * P.bat.R * dt;   // 電池の内部の発熱（端子の電力量には含めない）
    thermalStep(P, dt);
  } else {
  P.Pel = P.ice ? 0 : (Pm >= 0 ? Pm / eta : Pm * eta);
  if (!P.ice) { P.Ebat += P.Pel * dt; if (Pm < 0) P.Ereg += -Pm * eta * dt; }
  }
  if (P.ice) P.Ebat += Math.max(Pm, 0) * dt;
  P.Efric += Pfric * dt;
  extStep(P, dt);
}
