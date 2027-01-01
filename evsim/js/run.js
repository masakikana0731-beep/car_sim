// 走行の実行：試験（平坦路のパターン）と実コース。リアルタイム表示とまとめて測る（画面なし）の両方で使う
import { G, DEG, createVehicle, place, step, smo, driveForceMax, liftForce } from './physics.js';
import { massProps, roadLoad } from './mass.js';
import { coursePlan, nearest, TRACKDATA } from './track.js';
import { CYCLES, batteryKwh } from './cycles.js';
import { BRK_CMD, brkCap } from './ggv.js';
import { makeRough, roughAt, classGain, SURF_CLASS } from './roughness.js';
const RCACHE = new Map();
import { createMPC } from './mpc.js';
import { extSummary } from './ext.js';
import { iceLogFields, iceThermMark } from './icetherm.js';   // エンジンの熱と負担（2026-12-12）
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const DT = .0005;
// エンジン車の参考燃費用（どれも仮定）：エンジンの平均の正味熱効率、ガソリンの発熱量 32.0 MJ/L、アイドリング 0.7 L/h
export const ICE_EFF = .25, FUEL_MJ = 32.0, IDLE_LH = .7;
const SLP = 3;   // スラローム1周期 [s]
// 開いた道（暗峠）のライン追従の前方注視距離 Ld = clamp(LDA + LDB·u, LDM, 26) [m]。狭い道でコーナーの内側を切らないよう短め（2026-12-09 調整）
const LDA = 2, LDB = .4, LDM = 3;
export const DRV = { ca: 4, cb: .5, cmax: 26, ldR: 2.5, ldV: 40, kd: .5, kLate: 10, tLate: .1, useT: .99, useK: .95, useT0: .97, useK0: .85, mLate: .98, exOff: .5, vRec: .08, ppFF: 1, tff: .1 };   // kLate・tLate・mLate：計画より遅いときのブレーキの遅らせ方（mLate＝計画の減速の線より2%下をねらう余裕）。useT・useK：駆動輪の使用率が useT を越えたらアクセルを useK 倍（useT0・useK0 は veh.drvCut＝'off' の従来の値）
// タイヤの横力が最大になる横すべり角（physics.js の MF：C=1.3、E=-0.6、B=Ca/(C·D) から、ピークは B·tanα ≒ 2.06 → tanα ≒ 2.68·μFz/Ca）
const ALPK = 2.68;
// 限界走行の走り方（全開のときの味付け）。std＝標準、under＝アンダー気味（速めに進入しブレーキを残さない＝前が先に限界、早めにアクセル）、
// over＝オーバー気味（ブレーキを残して向きを変え、横すべりを許して強めに踏む＝後ろが先に限界）
export const STYLES = {
  std: { n: '標準', lat: 1, trail: 1, fpk: 1, rpk: 1.15, beta: 10, tc: 1, ff: 1 },
  under: { n: 'アンダー気味', lat: 1, trail: .85, fpk: 1.2, rpk: .95, beta: 6, tc: .95, ff: 1.15 },
  over: { n: 'オーバー気味', lat: 1, trail: 1.5, fpk: .9, rpk: 1.6, beta: 16, tc: 1.1, ff: .85 },
};   // 閉じたコースの前方注視距離 Ld = clamp(ca + cb·u, 6, cmax)、kd＝ヨーレートの減衰

export const MANEUVERS = [
  { id: 'slalom', name: 'スラローム（横G 正弦波）' }, { id: 'brake', name: '急制動' }, { id: 'accel', name: '全開加速' },
  { id: 'trail', name: 'ブレーキング＋旋回（複合）' }, { id: 'lock', name: '据え切り＋対角ストローク' }, { id: 'bump', name: '段差乗り越し' }];

// ピュアパシュート：ワールド座標の目標点へ向ける舵角
function pursuitTo(P, tx, ty, Ld) {
  const dx = tx - P.x, dy = ty - P.y, c = Math.cos(P.psi), s = Math.sin(P.psi), xv = dx * c + dy * s, yv = -dx * s + dy * c;
  return Math.atan(2 * P.L * Math.sin(Math.atan2(yv, xv)) / Ld);
}
const spd = (P, Vt) => { const e = Vt - P.u; return e >= 0 ? { thr: clamp(e * .6, 0, 1), brk: 0 } : { thr: 0, brk: clamp(-e * .25, 0, .6) }; };

// ---------- 平坦路の試験（EVレイアウト検討ツールの走行パターン） ----------
function maneuverRun(S, mn, o) {
  const P = createVehicle(S, { esc: o.esc ?? false }), A = Math.max(o.amp ?? .7, 0), V0 = Math.max(o.v ?? 60, 0) / 3.6, rec = { stops: [], t100: 0 };
  const X = { mn, A, V0, ph: 0, pt: 0, Y0: 0, kk: 0, bumpH: Math.max(o.bump ?? 60, 0) / 1000 };
  let psi = 0; if (mn === 'slalom' && V0 > .5) { X.Y0 = A * G * SLP * SLP / (4 * Math.PI * Math.PI); X.kk = 2 * Math.PI / (V0 * SLP); psi = Math.atan(X.Y0 * X.kk); }
  place(P, 0, 0, psi, mn === 'lock' || mn === 'accel' ? 0 : V0); P.hold = mn === 'lock';
  const pursuit = (pyf, Ld) => pursuitTo(P, P.x + Ld, pyf(P.x + Ld), Ld);
  const str = () => pursuit(() => 0, Math.max(6, P.u * .8));
  const driver = dt => {
    X.pt += dt; const c = X.pt;
    switch (mn) {
      case 'slalom': return { ...spd(P, V0), delta: X.Y0 ? pursuit(s => X.Y0 * Math.sin(X.kk * s), Math.max(5, P.u * .55)) : 0 };
      case 'brake':
        if (X.ph === 0) { if (c > 1.5) { X.ph = 1; X.pt = 0; X.sb = { d: P.dist, v: P.u }; } return { ...spd(P, V0), delta: str() }; }
        if (X.ph === 1) { if (P.u < .05) { X.ph = 2; X.pt = 0; rec.stops.push({ v: X.sb.v, d: P.dist - X.sb.d }); } return { thr: 0, brk: A, delta: str() }; }
        if (c > 1) { X.ph = 0; X.pt = 0; P.u = V0; P.w = P.w.map(() => V0 / P.R); } return { thr: 0, brk: A, delta: 0 };
      case 'accel': {
        const Vm = Math.max(V0, 100 / 3.6);
        if (X.ph === 0) { if (P.u >= 100 / 3.6 && !X.t100) { X.t100 = c; rec.t100 = c; } if (P.u >= Vm || c > 25) { X.ph = 1; X.pt = 0; } return { thr: 1, brk: 0, delta: str() }; }
        if (c > .8) { X.ph = 0; X.pt = 0; X.t100 = 0; P.u = P.vv = P.r = 0; P.w = [0, 0, 0, 0]; P.gear = 1; } return { thr: 0, brk: .3, delta: str() };
      }
      case 'trail':
        if (X.ph === 0) { if (c > 1.5) { X.ph = 1; X.pt = 0; const Vc = Math.max(P.u - .5 * A * G, 4), ay = .9 * A; X.dT = clamp(P.L * ay * G / (Vc * Vc) + P.Kus * ay, -P.dcm, P.dcm); X.vh = Vc; } return { ...spd(P, V0), delta: str() }; }
        if (X.ph === 1) { if (c > 4) { X.ph = 2; X.pt = 0; } return { ...(c < 1.0 ? { thr: 0, brk: .5 * A } : spd(P, X.vh)), delta: X.dT * smo(.3, 1.2, c) }; }
        { if (c > 5) { X.ph = 0; X.pt = 0; } const sp = spd(P, c < 1.6 ? X.vh : V0); sp.thr = Math.min(sp.thr, .45); return { ...sp, delta: X.dT * (1 - smo(0, 1.4, c)) }; }
      case 'lock': return { thr: 0, brk: .2, delta: P.dcm * Math.sin(2 * Math.PI * P.t / 4) };
      default: return { ...spd(P, V0), delta: str() };
    }
  };
  const v = S.veh, c0 = Math.cos(0);
  const env = {
    update(P) {
      P.sinG = 0;
      for (let i = 0; i < 4; i++) {
        if (mn === 'lock') { const j = Math.sin(2 * Math.PI * P.t / 3); P.zrN[i] = [v.jnc, -v.reb, -v.reb, v.jnc][i] * 1.15 * j / 1000; continue; }
        if (mn === 'bump') { const xw = P.x + P.xw[i] * Math.cos(P.psi) - P.yw[i] * Math.sin(P.psi), q = xw - 15; if (q < 0) { P.zrN[i] = 0; continue; } const r = q - Math.floor(q / 25) * 25; P.zrN[i] = r < .5 ? X.bumpH * Math.sin(Math.PI * r / .5) : 0; continue; }
        P.zrN[i] = 0;
      }
    }
  };
  return { P, X, rec, driver, env, kind: 'man' };
}

// ---------- 実コース ----------
// ドライバー：ライン追従（ピュアパシュート＋アンダーステア補正）、速度は計画値に前向き制御＋P制御
function courseRun(S, cid, o) {
  const ST = STYLES[o.style] || STYLES.std, d = massProps(S), plan = coursePlan(cid, S, d, { ...o, latMul: ST.lat * (o.planMul || 1) }), { T, path, prof, C } = plan, N = T.N, P = createVehicle(S, { srate: 1.6, esc: o.esc ?? true }); P.shiftEco = C.mode === 'pace';   // ふだんの運転は燃費寄りの変速
  const wrap = i => T.open ? clamp(i, 0, N - 1) : ((i % N) + N) % N;
  const head = i => { const j = wrap(i + 1), k = wrap(i - 1); return Math.atan2(path.Y[j] - path.Y[k], path.X[j] - path.X[k]); };
  // 閉じたコース：コントロールライン（index 0）の約300m手前から計画速度で走り出し、ラインを2回通過する間を計測
  // 開いた道：スタート地点に停止した状態から、ゴール地点まで
  let i0 = T.open ? T.startI : wrap(-150);
  place(P, path.X[i0], path.Y[i0], head(i0), T.open ? 0 : prof.V[i0]);
  const pathT = { N, open: T.open, X: path.X, Y: path.Y };
  const X = { i: i0, lapStart: null, E0: 0, Er0: 0, lapEnd: null, done: false, sPrev: 0, laps: 0, lastI: i0, ti: i0, off: 0 };
  const ds = T.ds, zAt = s => { const u = s / ds, k = Math.floor(u), f = u - k; return T.Zs[wrap(k)] * (1 - f) + T.Zs[wrap(k + 1)] * f; };
  // 路面の細かい凹凸（ISO 8608、2026-12-10）。o.rough＝'off'（または v.rough='off'）でなし。等級は roughness.js（推定）
  let RF = null, RG = null;
  if ((o.rough ?? 'iso') !== 'off' && S.veh.rough !== 'off') {
    const key = T.id + ':' + T.N; RF = RCACHE.get(key); if (!RF) { let h = 7; for (const ch of String(T.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; RF = makeRough(T.N * ds, h, !T.open); RCACHE.set(key, RF); }
    // 2026-12-14：サーキット（周回する閉じたコース）は全部 'track' の等級。以前は id が okayama で始まるコースだけで、鈴鹿・モンツァは公道の等級 B
    //  （振幅 4 倍）になっていた（F2004 で直線でも輪荷重が 50 ms で 30〜540 kg と揺れていた）。v.roughCls＝'old' で従来
    const circ = S.veh.roughCls === 'old' ? /^okayama/.test(T.id) : !T.open;
    const raw = Float64Array.from({ length: N }, (_, i) => classGain(circ ? 'track' : SURF_CLASS[T.SURF?.[i]] || 'B'));
    RG = Float64Array.from(raw, (_, i) => { let a = 0; for (let k = -10; k <= 10; k++) a += raw[wrap(i + k)]; return a / 21; });
  }
  const env = {
    update(P) {
      // 路面：車体の位置の勾配と、各輪の位置での標高の、勾配の平面からのずれ（クレストやくぼみ）
      const i = X.ti, s = i * ds + (P.x - T.X[i]) * T.TX[i] + (P.y - T.Y[i]) * T.TY[i], c = Math.cos(P.psi - Math.atan2(T.TY[i], T.TX[i]));
      const z0 = zAt(s), gr = (zAt(s + 1) - zAt(s - 1)) / 2, gp = T.GR[i];
      P.sinG = gp / Math.sqrt(1 + gp * gp) * c; P.cosG = 1 / Math.sqrt(1 + gp * gp);
      const L = 6, zpp = (zAt(s + L) - 2 * z0 + zAt(s - L)) / (L * L); P.kv = zpp / Math.pow(1 + gp * gp, 1.5) * c * c; if (S.veh.vert === 'old') { P.cosG = 1; P.kv = 0; }   // 縦の曲率（谷＋）。車が道に斜めのときは c² で弱める
      for (let k = 0; k < 4; k++) { const xs = P.xw[k] * c; P.zrN[k] = zAt(s + xs) - z0 - gr * xs; }
      if (RF) { const g = RG[i]; for (let k = 0; k < 4; k++) P.zrN[k] += g * roughAt(RF, s + P.xw[k] * c, k & 1); }   // 細かい凹凸（ISO 8608）
      P.muRd = plan.MU ? plan.MU[i] : 1;   // 路面のμの倍率（B3、o.road：'dry'／'wet'）
    }
  };
  const Kus = P.Kus, m = P.m;
  if ((o.driver ?? 'mpc') === 'mpc' && S.veh.driver !== 'pp') X.mpc = createMPC(P, S, T, path, prof, wrap);   // 既定は予見制御（2026-12-10）。o.driver＝'pp'（または v.driver＝'pp'）で従来のピュアパシュートだけ
  // 軸 ax（0 前・1 後）の、横力が最大になる横すべり角 [rad]（荷重によるμ・コーナリングパワーの変化も入れる）
  const alpk = ax => { const i = 2 * ax, fz = ((P.Fz[i] || 0) + (P.Fz[i + 1] || 0)) / 2, fn = (P.Fz0[i] + P.Fz0[i + 1]) / 2, mu = S.veh.fr * (P.muRd ?? 1) * (P.muX ?? 1) * (1 - (S.veh.lsens ?? .08) * (fz / fn - 1)),
    ca = P.Ca[i] * Math.sin(2 * Math.atan(fz / (1.2 * fn))) / Math.sin(2 * Math.atan(1 / 1.2)); return clamp(Math.atan(ALPK * mu * fz / Math.max(ca, 1)), 2 * DEG, 15 * DEG); };
  // 2026-12-15：ライン追従の曲がり＝ラインの曲率（すぐ先）＋ずれの戻し。従来のピュアパシュートは Ld 先の点へ弦で向かうため、
  //  まっすぐからコーナーに入る手前で、注視点がコーナーの中に入ったとたんに曲がり始め、ターンインの 30〜60 m 前からコース中央へ寄っていた
  //  （F2004 鈴鹿 デグナー・ヘアピン・シケインで、ラインは外いっぱいなのに車は 2〜3 m 内側から曲がり始めていた）。
  //  新しい式：曲がり＝（今から DRV.tff 秒先までのラインの曲率の平均）＋ 2・(注視点の横ずれ − ラインに乗っていたときの注視点の横ずれ)／距離²。
  //  ラインに乗っていれば曲がりはラインの曲率そのもの、ずれたときの戻しはピュアパシュートと同じ強さ。一定の半径の円ではピュアパシュートと同じ値。DRV.ppFF＝0 で従来
  const ppKap = (x, y, psi, hi, jL, u) => {
    const dx = path.X[jL] - x, dy = path.Y[jL] - y, cc = Math.cos(psi), sn = Math.sin(psi), xv = dx * cc + dy * sn, yv = -dx * sn + dy * cc, D = Math.hypot(xv, yv) || 1;
    if (!DRV.ppFF || T.open || !prof.K) return 2 * Math.sin(Math.atan2(yv, xv)) / D;
    const a = wrap(hi - 1), b = wrap(hi + 1), tx = path.X[b] - path.X[a], ty = path.Y[b] - path.Y[a], tl = Math.hypot(tx, ty) || 1;
    const y0 = ((path.X[jL] - path.X[hi]) * -ty + (path.Y[jL] - path.Y[hi]) * tx) / tl;
    const n = Math.max(0, Math.round(u * DRV.tff / ds)); let kf = 0; for (let o = 0; o <= n; o++) kf += prof.K[wrap(hi + o)]; kf /= n + 1;
    return kf + 2 * (yv - y0) / (D * D);
  };
  const driver = dt => {
    const i = X.ti = nearest(T, P.x, P.y, X.ti, 12);
    X.i = nearest(pathT, P.x, P.y, X.i, 12);
    const ii = X.i, u = Math.max(P.u, .5);
    // 中心線からの横ずれ（コース外の判定用）
    X.off = (P.x - T.X[i]) * T.NX[i] + (P.y - T.Y[i]) * T.NY[i];
    // 舵：ピュアパシュート（前方 Ld）＋アンダーステア勾配の補正
    let Ld = T.open ? clamp(LDA + LDB * u, LDM, 26) : clamp(DRV.ca + DRV.cb * u, 6, DRV.cmax);
    // 2026-12-14：コーナーの中は前方注視距離を ldR·√(半径) までにする（長いままだと曲がりの手前から内側へ切り込み、縁石の外へ出て減速していた：
    //  F2004 モンツァのレズモ2、鈴鹿ヘアピン）。速いところ（ldV m/s＝144km/h より上）では効きを ldV／速さ に弱める（強いとパラボリカで外へふくらむ）。ldR＝0 で従来
    if (!T.open && DRV.ldR > 0 && prof.K) { let km = 0; for (let o = 0, n = Math.round(Ld / ds); o <= n; o++) km = Math.max(km, Math.abs(prof.K[wrap(ii + o)]) * (DRV.ldV ? Math.min(1, DRV.ldV / Math.max(u, 1)) : 1)); if (km > 0) Ld = clamp(Math.min(Ld, DRV.ldR * Math.sqrt(1 / km)), 6, Ld); }
    const j = wrap(ii + Math.round(Ld / ds));
    const dx = path.X[j] - P.x, dy = path.Y[j] - P.y, cc = Math.cos(P.psi), sn = Math.sin(P.psi), xv = dx * cc + dy * sn, yv = -dx * sn + dy * cc;
    const kap = ppKap(P.x, P.y, P.psi, ii, j, u);
    const delta = Math.atan(P.L * kap) + ST.ff * Kus * u * u * kap / G - DRV.kd * clamp((u - 15) / 15, 0, 1) * (P.r - u * kap) * P.L / u;   // 高速だけ：ヨーレートが狙いより大きい分を戻す（ハイゲインの車の蛇行を防ぐ）
    // 前輪の横すべり角を、横力が最大になる付近までに抑える（切りすぎると前輪が押し出され、かえって曲がらない）
    // 予見制御（B2、既定）：上の舵角からのずらし量の候補ごとに、予測の中でも同じ追従を続けて先の動きを予測し、ラインに一番近い候補を選ぶ
    let dOut = X.mpc ? X.mpc.steer(dt, delta, ii, { Ld, kff: ST.ff * Kus / G, kd: DRV.kd, kapF: ppKap }) : delta;
    if (P.u > 8) { const b0 = (P.vv + P.a * P.r) / P.u, apk = ST.fpk * alpk(0); dOut = clamp(dOut, b0 - apk, b0 + apk); }
    // 速度：少し先の計画速度と計画加速度
    // 2026-12-17：公道（とふだんの運転）で計画が減速しているところでは、速さの誤差を 0.25 秒先ではなく、ブレーキの効き始めの遅れ（tLate 秒）だけ先の計画速度と比べる。
    //  計画の加速度 aff を先回りで足しているのに、比べる相手も 0.25 秒先だと先回りが二重になり、車は「計画が 0.25 秒後に出す速さ」を追って、
    //  減速 a のところで計画より a×0.25 秒ぶん遅くなっていた（0.85G で約 7 km/h。暗峠の Model 3 でコーナーの最低速度が計画より平均 4.2 km/h 低い）。
    //  サーキットは下の「ブレーキを遅らせる」側（late、tLate 秒先と比べる）が計画より遅いときを受け持つので変えない（変えると計画より速いときの取り戻しが弱まり、
    //  曲がりながらのブレーキで計画の減速が出せない車がコーナーへ速く入りすぎた：FE・Model 3 AWD が岡山で 0.7〜0.9 秒遅く）。veh.drvRef＝'off' で従来
    // 2026-12-17 夕：公道では、計画の速さ・加速度を道の点の間でなめらかにつないで読む（車が今いる点の間の位置まで含める）。
    //  点ごとに読むと、車が次の点へ進むたびに目標が階段状に変わり、ブレーキペダルが 1 秒に 8 回ほど細かく揺れていた（上の drvRef で 0.1 秒先と比べるようにしてから少し強まった）。
    //  2026-12-17 午後：サーキットにも入れた（ユーザーの指示）。ラップは 0.04〜0.27 秒遅くなった（計画の速さに近いままコーナーへ入るようになり、Model 3 AWD は岡山の1か所で
    //  曲がりきれず減速）。合わせた GT3・F2004 は spec.js でグリップを合わせ直した。veh.drvInterp＝'off' で従来、'road' で公道だけ（12-17 昼の状態）
    const fI = (S.veh.drvInterp !== 'off' && (S.veh.drvInterp !== 'road' || T.open)) ? (() => { const k = wrap(ii + 1), tx = path.X[k] - path.X[ii], ty = path.Y[k] - path.Y[ii], l2 = tx * tx + ty * ty; return l2 > 0 ? clamp(((P.x - path.X[ii]) * tx + (P.y - path.Y[ii]) * ty) / l2, -.5, .5) : 0; })() : null;
    const pAt = (A, o) => { if (fI == null) return A[wrap(ii + Math.round(o))]; const q = ii + fI + o, k = Math.floor(q), f = q - k; return A[wrap(k)] * (1 - f) + A[wrap(k + 1)] * f; };
    const vm = X.vmul ?? 1, aff = fI == null ? prof.Acc[ii] : pAt(prof.Acc, 0);
    const Vb = pAt(prof.V, fI == null ? Math.max(1, Math.round(u * DRV.tLate / ds)) : Math.max(1, u * DRV.tLate / ds)) * vm * DRV.mLate;
    const tRef = aff < 0 && (T.open || C.pace) && S.veh.drvRef !== 'off' ? DRV.tLate : .25, jo = Math.max(tRef < .2 ? 1 : 3, fI == null ? Math.round(u * tRef / ds) : u * tRef / ds), Vt = pAt(prof.V, jo) * vm;   // vm：曲がりきれなかったコーナーでは目標速度を下げる
    // 計画より遅いまま減速区間に入ったときは、計画の減速の線（＝自分の速度でのブレーキの開始点）に当たるまでブレーキを遅らせる（2026-12-10）。
    // 以前は計画のブレーキ点で計画の減速度で減速していたため、遅れが取り戻せずに毎コーナー積み上がっていた
    //  目標速度は、ブレーキの効き始めの遅れの分（tLate 秒）だけ先の計画速度の mLate 倍
    const late = aff < 0 && Vb > P.u && !C.pace && !T.open && S.veh.drvLate !== 'off';   // サーキットだけ（狭い公道ではブレーキを遅らせない）
    const acmd = C.pace ? Math.min(aff + 2.2 * (Vt - P.u), C.pace.acc * 1.3) : late ? aff + DRV.kLate * (Vb - P.u) : aff + 2.2 * (Vt - P.u);   // ふだんの運転は計画の加速度を大きく超えない（発進でいきなり全開にしない）
    const Fa = P.Faero != null ? P.Faero + P.Froll : roadLoad(S.veh, P.u, m, P.qh), F = m * acmd + Fa + m * G * P.sinG;   // 2026-12-14 案1：走行抵抗は物理が直前に計算した値（前は 0.6·CdA·u²＋0.011·m·G の固定式）
    let thr = 0, brk = 0;
    if (F >= 0) thr = clamp(F / Math.max(driveForceMax(S, P.u), 1), 0, 1);
    else { const lift = S.veh.rgG * m * G; if (-F < lift) thr = .021; else { let L = lift; for (let k = 0; k < 2; k++) L = liftForce(S, P.u, Math.max(0, -F - L), m); brk = clamp((-F - L) / (m * G), 0, brkCap(S, P.u, m) / (m * G)); } }   // ブレーキ中に実際に残るアクセルオフ回生だけを差し引く
    if (T.open && P.u < 1 && !X.done) {   // 発進：全開・お手本は強めに踏む。ふだんの運転は計画の加速度ぶんだけ（急発進しない）
      const kick = C.pace ? (m * C.pace.acc + m * G * Math.max(P.sinG, 0) + (S.veh.crr ?? .010) * m * G) / Math.max(driveForceMax(S, P.u), 1) : .6;
      thr = Math.max(thr, Math.min(.6, kick)); brk = 0; }
    // 運転の安定化（ドライバー＋横滑り防止の簡易版）：横すべり角が大きいときはアクセルを戻し、カウンターを当てる
    const beta = P.u > 3 ? Math.atan2(P.vv, P.u) : 0, ab = Math.abs(beta) / DEG;
    // 後輪の横すべり角が、横力のピークの rpk 倍を越えたらアクセルを戻す（＝後ろが流れすぎ）。
    // 以前は車体の横すべり角 β > 2.5° で戻していたが、低速のヘアピンでは滑っていなくても β は幾何学的に大きい（≒ 後軸までの距離／半径）ため、不要に戻していた
    const arr = P.u > 3 ? Math.abs((P.al[2] + P.al[3]) / 2) / alpk(1) : 0, ovr = Math.max(0, arr - ST.rpk);
    const bx = P.u > 3 ? Math.abs(beta - Math.atan(P.b * P.r / P.u)) / DEG : 0;   // 幾何学的な分を引いた β
    // 2026-12-22：前輪駆動（後輪を駆動しない車）は、後輪が流れてもここではアクセルを戻さない（戻すと後輪の荷重が抜けて回りやすい）。
    //  車体の横すべり角が大きいときに戻す次の行は、回りすぎの安全のため全車に残す。veh.fwdLift＝'off' で従来
    const fwd = P.drv[0] && !P.drv[1] && S.veh.fwdLift !== 'off';
    if (ovr > 0 && !fwd) thr *= clamp(1 - ovr / .5, 0, 1);
    if (bx > ST.beta) thr *= clamp(1 - (bx - ST.beta) / 4, 0, 1);
    // 駆動輪の摩擦円：横力に使っている分を除いた残りの縦力までに駆動を抑える（なめらかなトラクション制御）。
    // 以前は使用率 97% 超で 0.7 倍にする入り切りで、ハイパワーの後輪駆動（Formula E など）が直線でも「滑る→戻す」を繰り返して蛇行していた
    if (thr > 0 && !P.ice) {
      let avail = 0; for (const ax of [0, 1]) { if (!P.drv[ax]) continue; const Fz = (P.Fz[2 * ax] || 0) + (P.Fz[2 * ax + 1] || 0), Fy = Math.abs(P.Fy?.[ax] || 0), cap = ST.tc * S.veh.fr * (P.muRd ?? 1) * (P.muX ?? 1) * Fz; avail += Math.sqrt(Math.max(0, cap * cap - Fy * Fy)); }
      const cap = clamp(avail / Math.max(driveForceMax(S, P.u), 1), .15, 1); X.tcap = X.tcap == null ? cap : X.tcap + (cap - X.tcap) * .02; thr = Math.min(thr, X.tcap);
    }
    const useD = Math.max(...P.use.filter((_, k) => P.drv[k < 2 ? 0 : 1])) || 0;
    // 2026-12-22：絞りを 97%・0.85 倍から 99%・0.95 倍に弱めた。絞りすぎて出口の加速が計画に届かず、踏み直しも増えていた。veh.drvCut＝'off' で従来
    const oldCut = S.veh.drvCut === 'off', useT = oldCut ? DRV.useT0 : DRV.useT, useK = oldCut ? DRV.useK0 : DRV.useK;
    if (useD > useT && thr > .3) thr = Math.max(.3, thr * useK);
    // 摩擦円：横Gが出ている間は、ブレーキの強さを残りのグリップ以内に抑える。横滑りが大きいときはブレーキも緩める
    const fzG = P.Fz ? (P.Fz[0] + P.Fz[1] + P.Fz[2] + P.Fz[3]) / (m * G) : 1, cap = .95 * S.veh.fr * (P.muRd ?? 1) * (P.muX ?? 1) * Math.max(1, fzG || 1);   // ダウンフォースで増えた分のグリップも使える
    const ayg = Math.abs(P.ay) / G, capT = cap * (S.veh.capT ?? DRV.capT ?? 1), gg = prof.gg, mf = (P.muRd ?? 1) * (P.muX ?? 1);
    // 2026-12-14 案2：ブレーキしながら曲がるときに残せるブレーキは、計画と同じ限界線図（g-g-v）の「この横Gでの最大減速度」から、走行抵抗の分を引いた量。
    //  倍率 DRV.ggB（既定 .95＝計画の後ろ向き計算の BRK_EFF と同じ。合わせ込みではない）。路面（muRd）とタイヤ温度（muX）の倍率を掛ける。線図がないとき（ふだんの運転・plan≠ggv）と veh.brkRoom＝'old' は前の摩擦円（0.95·fr、veh.capT 倍）
    const roomG = gg && S.veh.brkRoom !== 'old' ? Math.max(.141, (mf * (DRV.ggB ?? .95) * gg.bxMax(P.u, Math.abs(P.ay) / mf) - (P.Faero != null ? P.Faero + P.Froll : roadLoad(S.veh, P.u, m, P.qh)) / m) / G) : Math.sqrt(Math.max(.02, capT * capT - ayg * ayg));
    let room = Math.min(brkCap(S, P.u, m) / (m * G), ST.trail * roomG);   // 2026-12-14：capT＝ブレーキしながら曲がるときに使う摩擦円の大きさの倍率（車ごとに veh.capT、既定 1＝従来どおり）。F2004 は .8（鈴鹿ヘアピンでブレーキが残りすぎて限界を超え、外へふくらんでいた）
    // 曲がりきれない（前輪が限界で、ヨーレートが狙いに届かない）ときは、横に使っていても速度を落とすのを優先する
    if (P.u > 8 && Math.abs(kap) > 1e-3 && Math.abs(P.r) < .8 * Math.abs(u * kap) && Math.max(P.use[0], P.use[1]) > .95 ) X.us = Math.min(.4, (X.us || 0) + dt); else X.us = Math.max(0, (X.us || 0) - 3 * dt);
    const eP = Math.abs((P.x - path.X[ii]) * T.NX[i] + (P.y - path.Y[ii]) * T.NY[i]);
    X.vmul = X.us > .15 && eP > 1 ? Math.max(.82, vm - .4 * dt) : Math.min(1, vm + DRV.vRec * dt);
    if (X.us > .15) { thr = Math.min(thr, .05); if (P.u > prof.V[ii] * X.vmul) { brk = Math.max(brk, .35); room = Math.max(room, .45); } }   // アクセルを抜き、計画より速ければブレーキも
    // 道からはみ出しかけたら（車の中心が道の端から exOff m 以上外）アクセルを抜いて減速し、目標速度も下げる（2026-12-10、狭い公道で戻れなくなるのを防ぐ）
    const exo = Math.abs(X.off) - T.HWa[i] - (TRACKDATA.line === 'car' && T.kerb || 0);   // 2026-12-12：縁石を使える幅（コースの kerb）までは道のうち
    if (exo > DRV.exOff && P.u > 5) { thr = Math.min(thr, .05); X.vmul = Math.max(.6, X.vmul - .8 * dt); }
    // 2026-12-17：ブレーキの効き（ABS が捨てずに残したブレーキの割合）が落ちたら、その分だけ踏み増す。曲がりながらのブレーキでは内輪が浮き気味になり
    //  ABS が内輪の分を捨てるため、指令（ペダル＝減速の G）どおりに減速しない（サクラ・軽の岡山 2150 m 付近で指令の 7〜8 割）。限界線図の room は
    //  「実際の減速」の上限なので、ペダルの上限も同じ倍率で上げる。実際の減速が room を超えることはない。veh.brkFb＝'off' で従来
    if (S.veh.brkFb !== 'off') {
      const e0 = X.bE ?? 1;
      if (P.u > 5 && P.bEff != null) X.bE = e0 + (clamp(P.bEff, .5, 1) - e0) * Math.min(1, dt / .15);
      else X.bE = Math.min(1, e0 + 2 * dt);
      if (brk > 0) { brk = Math.min(brk / X.bE, brkCap(S, P.u, m) / (m * G)); room /= X.bE; }
    }
    brk = Math.min(brk, room); if (ovr > .2) brk *= clamp(1 - (ovr - .2) / .6, .2, 1);
    return { thr, brk, delta: dOut };
  };
  return { P, X, plan, T, path, prof, C, driver, env, kind: 'course' };
}

// ---------- シャシダイナモ（試験モードの車速をなぞる。平坦・直線・無風） ----------
// ドライバー：少し先の目標車速と目標加速度の前向き制御＋P制御。補機の電力 aux[kW] は電池の消費に足す
function cycleRun(S, cid, o) {
  const C = CYCLES.find(c => c.id === cid), V = C.v, tEnd = V.length - 1, P = createVehicle(S, { esc: false }), m = P.m, aux = Math.max(+o.aux || 0, 0) * 1000;
  place(P, 0, 0, 0, 0); P.shiftEco = true; P.cyc = true;   // 走行サイクルは燃費寄りの変速（2026-12-11）。P.cyc：走行サイクル中（v.wotThr を使う）
  const vAt = t => { const k = clamp(Math.floor(t), 0, tEnd), f = clamp(t - k, 0, 1); return (V[k] * (1 - f) + V[Math.min(k + 1, tEnd)] * f) / 3.6; };
  const X = { C, tEnd, kwh: +o.kwh > 0 ? +o.kwh : batteryKwh(S), err: 0, errT: 0, aux, Eaux: 0, ph: [], phI: 0, E0: 0, d0: 0, Er0: 0 };
  const driver = dt => {
    const t = P.t, vt = vAt(t + .3), at = (vAt(t + .8) - vAt(t - .2)) / 1;
    const e = vAt(t) - P.u; X.err = Math.max(X.err, Math.abs(e) * 3.6); X.e2 = (X.e2 || 0) + e * e * 12.96 * dt; if (Math.abs(e) * 3.6 > 2) X.errT += dt;
    X.Eaux += aux * dt; if (P.u < .3) X.tStop = (X.tStop || 0) + dt;
    // フェーズごとの集計
    const ph = C.phases[X.phI]; if (ph && t >= ph[1]) { X.ph.push({ n: ph[0], E: P.Ebat + X.Eaux - X.E0, Er: P.Ereg - X.Er0, d: P.dist - X.d0 }); X.E0 = P.Ebat + X.Eaux; X.Er0 = P.Ereg; X.d0 = P.dist; X.phI++; }
    const delta = pursuitTo(P, P.x + Math.max(6, P.u), 0, Math.max(6, P.u));
    if (vt < .05 && P.u < .3) return { thr: 0, brk: .3, delta };
    const acmd = at + 2.0 * (vt - P.u), F = m * acmd + (P.Faero != null ? P.Faero + P.Froll : roadLoad(S.veh, P.u, m, P.qh));   // 2026-12-14 案1：物理と同じ走行抵抗
    let thr = 0, brk = 0;
    if (F >= 0) thr = clamp(F / Math.max(driveForceMax(S, P.u), 1), 0, 1);
    // 減速：まずアクセルオフの回生（エンジン車はエンジンブレーキ）を必要な分だけ、足りない分をブレーキで
    let lift = 0; if (F < 0) { const Lm = Math.max(S.veh.rgG * m * G, 1); lift = clamp(-F / Lm, 0, 1); brk = clamp((-F - Lm) / (m * G), 0, 1); }
    return { thr, brk, delta, lift };
  };
  const env = { update(P) { P.sinG = 0; for (let i = 0; i < 4; i++) P.zrN[i] = 0; } };
  return { P, X, driver, env, kind: 'cyc', C };
}

// 走行オブジェクト：tick(dt) でリアルタイムに進め、log に 0.05 秒ごとの記録を残す
// 気温・風（画面の欄、2026-12-10）：車の設定は変えずに、この走りだけ S.veh に重ねる
export const withEnv = (S, spec) => spec.airT != null || spec.wind != null ? { ...S, veh: { ...S.veh, ...(spec.airT != null ? { airT: spec.airT } : {}), ...(spec.wind != null ? { wind: spec.wind } : {}) } } : S;
export function createRun(S, spec) {
  S = withEnv(S, spec);
  const R = spec.course ? courseRun(S, spec.course, spec) : spec.cycle ? cycleRun(S, spec.cycle, spec) : maneuverRun(S, spec.man, spec);
  R.S = S; R.nLaps = Math.max(1, spec.laps | 0); R.t = 0; R.log = []; R.nextLog = 0; R.finished = false;
  R.res = { vmax: 0, vmin: Infinity, ay: 0, ax: 0, axMax: 0, beta: 0, roll: 0, pitch: 0, use: 0, minFz: Infinity, abs: false, tcs: false, yaw: 0, tw: 0, Mtw: 0, Mk: 0, dc: 0, lift: false, bot: false, maxJ: -Infinity, minJ: Infinity, offMax: -9, offT: 0, Pmax: 0, Pregen: 0 };
  return R;
}
function logStep(R) {
  const P = R.P, X = R.X, res = R.res, v = P.v, jn = P.defl.map(x => x * 1000);
  const beta = P.u > 1 ? Math.atan2(P.vv, P.u) / DEG : 0;
  // 計測区間だけ集計（コースは計測中のみ）
  const meas = R.kind !== 'course' || X.timing;
  if (meas) {
    res.vmax = Math.max(res.vmax, P.u * 3.6); res.vmin = Math.min(res.vmin, P.u * 3.6); res.ay = Math.max(res.ay, Math.abs(P.ay) / G); res.ax = Math.min(res.ax, P.ax / G); res.axMax = Math.max(res.axMax, P.ax / G);
    res.beta = Math.max(res.beta, Math.abs(beta)); res.roll = Math.max(res.roll, Math.abs(P.phi) / DEG); res.pitch = Math.max(res.pitch, Math.abs(P.th) / DEG);
    res.use = Math.max(res.use, ...P.use); res.minFz = Math.min(res.minFz, ...P.Fz.map(f => f / G)); if (P.absNow) res.abs = true; if (P.tcsNow) res.tcs = true; if (P.escNow) res.esc = true;
    res.yaw = Math.max(res.yaw, Math.abs(P.r) / DEG); res.tw = Math.max(res.tw, Math.abs(P.tw) / DEG); res.Mtw = Math.max(res.Mtw, Math.abs(P.Mtw)); res.Mk = Math.max(res.Mk, Math.abs(P.Mk));
    res.dc = Math.max(res.dc, ...P.dc.map(x => Math.abs(x) / DEG)); if (P.Fz.some(f => f < 1)) res.lift = true;
    if (jn.some(j => j > v.jnc + .5 || j < -v.reb - .5)) res.bot = true; res.maxJ = Math.max(res.maxJ, ...jn); res.minJ = Math.min(res.minJ, ...jn);
    if (R.kind === 'course') { const ex = Math.abs(X.off) - R.T.HWa[X.ti] + R.S.veh.Wd / 2000; res.offMax = Math.max(res.offMax, ex); if (ex > 0) res.offT = (res.offT || 0) + .05; }   // 車体の端が道の端を越えた量 [m] と時間 [s]
    res.Pmax = Math.max(res.Pmax, P.Pel / 1000); res.Pregen = Math.min(res.Pregen, P.Pel / 1000);
  }
  const s = R.kind === 'course' ? R.sAlong() : P.dist;
  R.log.push({ t: R.t, s, v: P.u * 3.6, thr: P.o.thr, brk: P.o.brk, ay: P.ay / G, ax: P.ax / G, beta, roll: P.phi / DEG, pitch: P.th / DEG, delta: P.delta / DEG, Pel: P.Pel / 1000, gear: P.gear, use: Math.max(...P.use), x: P.x, y: P.y, psi: P.psi, z: R.kind === 'course' ? R.zNow() : 0, FxF: (P.TdAx?.[0] || 0) / P.R, FxR: (P.TdAx?.[1] || 0) / P.R, sinG: P.sinG || 0, off: R.kind === 'course' ? X.off : 0, ti: R.kind === 'course' ? X.ti : 0, abs: P.absNow, tcs: P.tcsNow, esc: P.escNow, Fz: P.Fz.map(f => f / G), jn, meas, ...(P.ext?.ty && P.ext.br ? { Es: [...P.ext.ty.Ex], Eb: [...P.ext.br.Q] } : {}), ...(P.therm ? { Tj: Math.max(P.therm.Tj[0], P.therm.Tj[1]), Tw: Math.max(P.therm.Tw[0], P.therm.Tw[1]), Tc: P.therm.Tc, Tb: P.therm.Tb, der: Math.min(P.therm.der[0], P.therm.der[1]) * P.therm.derB } : {}), ...(P.ext?.it ? { rpm: P.rpm, rpmW: P.rpmW, Tq: P.Tcrank, lock: P.tmLock, ic: iceLogFields(P.ext.it) } : {}) });
}
// コースのスタートからの距離（m）。閉じたコースはコントロールラインからの距離
function installCourse(R) {
  const T = R.T, N = T.N;
  R.sAlong = () => { const i = R.X.ti; return T.open ? (i - T.startI) * T.ds : i * T.ds; };
  R.zNow = () => T.Z[R.X.ti];
}
export function tick(R, dt) {
  if (!(dt > 0)) return;
  if (R.finished) return;
  if (R.kind === 'course' && !R.sAlong) installCourse(R);
  const n = Math.max(1, Math.round(dt / DT)), h = dt / n, P = R.P;
  for (let k = 0; k < n; k++) {
    if (R.feed) R.feed(h); else { const o = R.driver(h); step(P, h, o, R.env); } R.t += h;   // R.feed：PC で計算した記録の再生（pcview.js、2027-01-01）。なければ従来どおり
    if (R.kind === 'course') courseTiming(R);
    if (R.t >= R.nextLog) { logStep(R); R.nextLog += .05; }
    if (R.finished) break;
  }
  if (R.kind === 'man' && R.t > (R.tmax ?? 1e9)) R.finished = true;
  if (R.kind === 'cyc' && R.t >= R.X.tEnd) { R.finished = true; const X = R.X, ph = X.C.phases[X.phI]; if (ph) X.ph.push({ n: ph[0], E: P.Ebat + X.Eaux - X.E0, Er: P.Ereg - X.Er0, d: P.dist - X.d0 }); }
}
function courseTiming(R) {
  const X = R.X, T = R.T, P = R.P, N = T.N, i = X.ti;
  if (T.open) {
    if (!X.timing && X.lapStart == null) { X.timing = true; X.lapStart = 0; }
    if (i >= T.finishI && !X.done) { X.done = true; X.lapEnd = R.t; R.finished = true; X.timing = false; }
  } else {
    const crossed = X.lastI > N * .8 && i < N * .2;
    // 周回数 spec.laps（既定 1。2026-12-10 C3：続けて走ったときの熱と出力制限を見るため）
    if (crossed) { if (X.lapStart == null) { X.lapStart = X.lapMark = R.t; X.timing = true; X.E0 = P.Ebat; X.Er0 = P.Ereg; X.lapT = []; if (P.ext) P.ext.E = null; if (P.ext?.it) iceThermMark(P); } else { X.lapT.push(R.t - X.lapMark); X.lapMark = R.t; if (X.lapT.length >= (R.nLaps || 1)) { X.lapEnd = R.t; X.done = true; X.timing = false; R.finished = true; } } }
  }
  X.lastI = i;
  // 失敗の判定：コース外へ大きく外れた、またはスピンした
  if (Math.abs(X.off) > T.HWa[X.ti] + 8 || (P.u > 5 && Math.abs(Math.atan2(P.vv, P.u)) > 35 * DEG)) { R.failed = true; R.finished = true; X.timing = false; }
  if (R.t > Math.max(900, T.length / 5)) { R.failed = true; R.finished = true; }   // 時間切れ：900 秒か、平均 18 km/h ぶんの長いほう（2026-12-24：10 km を超える峠やマン島で、走り切る前に打ち切られていた）
}
// 画面なしで最後まで走らせる
export function runToEnd(S, spec, tmax = 400) {
  const R = createRun(S, spec); R.tmax = tmax;
  while (!R.finished && R.t < tmax) tick(R, .05);
  return summarize(R);
}
// 区間タイム：計測区間の記録から、区間の始まり・終わりの距離を最初に越えた時刻を補間して求める
function sectionTimes(R) {
  const T = R.T, X = R.X; if (!T.secs || X.lapStart == null) return [];
  const L = []; let smax = -1; for (const r of R.log) { if (!r.meas) continue; if (r.s < smax - 50) break; smax = Math.max(smax, r.s); L.push(r); }   // 閉じたコースの1周の終わり（距離が0に戻る）で打ち切り
  const tEnd = X.lapT?.length ? X.lapStart + X.lapT[0] : X.lapEnd ?? null;   // 複数周のときは1周目
  const tAt = s => { for (let i = 1; i < L.length; i++) if (L[i].s >= s) { const a = L[i - 1], b = L[i]; return a.t + (b.t - a.t) * (s - a.s) / ((b.s - a.s) || 1); } return null; };
  const len = T.open ? (T.finishI - T.startI) * T.ds : T.N * T.ds;
  return T.secs.map(q => {
    const t0 = q.s0 <= 1 ? X.lapStart : tAt(q.s0), t1 = q.s1 >= len - 3 ? tEnd : tAt(q.s1); const seg = L.filter(r => r.s >= q.s0 && r.s < q.s1);
    return { n: q.n, s0: q.s0, s1: q.s1, t: t0 != null && t1 != null ? t1 - t0 : NaN, vmin: seg.length ? Math.min(...seg.map(r => r.v)) : NaN, vmax: seg.length ? Math.max(...seg.map(r => r.v)) : NaN };
  });
}
export function summarize(R) {
  const P = R.P, X = R.X, res = { ...R.res };
  if (R.kind === 'course') {
    res.lap = X.done && !R.failed ? X.lapEnd - X.lapStart : NaN; res.failed = !!R.failed; res.laps = X.lapT ? [...X.lapT] : [];   // 複数周のときの lap は合計
    const L = R.log.filter(r => r.meas);
    res.secs = sectionTimes(R);
    res.Ekwh = (P.Ebat - X.E0) / 3.6e6; res.Eregkwh = (P.Ereg - X.Er0) / 3.6e6; res.dist = L.length ? (L.at(-1).s - L[0].s + (R.T.open ? 0 : (L.at(-1).s < L[0].s ? R.T.N * R.T.ds : 0))) : 0;
  }
  if (R.kind === 'cyc') {
    // 電費・航続距離（電池の正味の消費＝駆動−回生＋補機）。エンジン車は駆動輪側の仕事から、平均効率を仮定した参考燃費
    const S = R.S, km = P.dist / 1000, E = (P.Ebat + X.Eaux) / 3.6e6, kwh = X.kwh;
    Object.assign(res, { cycle: X.C.id, dist: km, tcyc: R.t, Ekwh: E, Eregkwh: P.Ereg / 3.6e6, whkm: km > .01 ? E * 1000 / km : NaN, kwh, ice: !!P.ice,
      range: !P.ice && E > 0 ? kwh / E * km : NaN, errMax: X.err, errT: X.errT, errRms: Math.sqrt((X.e2 || 0) / Math.max(R.t, 1)), phases: X.ph.map(q => ({ ...q, whkm: q.d > 1 ? q.E / 3.6e3 / (q.d / 1000) : NaN })),
      kmL: P.ice && E > 0 ? km / (E * 3.6e6 / (S.ice?.eta || .9) / ICE_EFF / (FUEL_MJ * 1e6) + IDLE_LH * (X.tStop || 0) / 3600) : NaN });
    // 燃費（2026-12-11、ext.js の Willans の線）。従来の式は kmLold に残す
    if (P.ice && P.ext?.fu?.on) { res.kmLold = res.kmL; res.kmL = P.ext.fu.L > 0 ? km / P.ext.fu.L : NaN; res.fuelL = P.ext.fu.L; }
  }
  if (P.therm) res.therm = { ...P.therm.max, minDer: P.therm.minDer };
  const ex = extSummary(P); if (ex) res.ext = ex;   // 追加モデルの状態（タイヤ・ブレーキ・電池・燃料・天気）   // 熱（C3）：各温度の最高と、出力制限の最小倍率
  res.stops = R.rec?.stops || []; res.t100 = R.rec?.t100 || 0;
  return { R, res };
}
