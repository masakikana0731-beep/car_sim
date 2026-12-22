// 変速機の区分と変速モデル（2026-12-12）
// veh.trans：'mt'（手動・Hパターン、シンクロ付き）｜'seq'（シーケンシャル・ドグ、レース用）｜'dct'（デュアルクラッチ）｜'at'（トルコン付きの段付きAT）｜'cvt'（トルコン付きCVT）
//  未設定は 'mt' と同じ扱い。'mt' と 'seq' の走りは 2026-12-11 までの計算と同じ（トルクを切る時間は ice.tCut、変速の間隔 0.3 s）。
//  'dct'・'at'・'cvt' だけ physics.js の powertrain がこのファイルの tmAxle を使う。
// 数値の出どころ：［出典］公表値・文献の式、［推定］Claude の見積もり。
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const tq = (ice, rpm) => { const T = ice.TQ, k = ice.scale ?? 1; if (rpm <= T[0][0]) return k * T[0][1]; for (let i = 1; i < T.length; i++) if (rpm <= T[i][0]) { const [r0, t0] = T[i - 1], [r1, t1] = T[i]; return k * (t0 + (t1 - t0) * (rpm - r0) / (r1 - r0)); } return k * T.at(-1)[1]; };

// 変速機ごとの決まり（どれも［推定］。tSh：変速でトルクが落ちる時間 s、cutK：その間に残る駆動の割合、minInt：変速の最短間隔（0.5 ms の刻み数）、eta：伝達効率の目安）
//  MT：街乗りのクラッチ＋レバー操作 0.25 s（今までの既定）。DCT：トルクの受け渡しで 0.1 s・8割残る。AT：トルクフェーズ＋イナーシャフェーズで 0.35 s・5割5分残る。
//  CVT：段がないので切れ目なし（下の dense で細かい段に置き換え、間隔 0.05 s）
export const TRANS = {
  mt: { n: 'MT（手動・Hパターン）', s: 'MT', clutch: 'dry', synchro: true, tc: false, cutK: 0, tSh: null, minInt: 600, pedal: true },
  seq: { n: 'シーケンシャル（ドグ・レース用）', s: 'シーケンシャル', clutch: 'race', synchro: false, tc: false, cutK: 0, tSh: null, minInt: 600, pedal: false },
  dct: { n: 'DCT（デュアルクラッチ）', s: 'DCT', clutch: 'dct', synchro: true, tc: false, cutK: .8, tSh: .1, minInt: 400, pedal: false },
  at: { n: 'AT（トルコン・段付き）', s: 'AT', clutch: 'wet', synchro: false, tc: true, cutK: .55, tSh: .35, minInt: 600, pedal: false, lockGear: 2, lockRpm: 1200 },
  cvt: { n: 'CVT（トルコン付き・無段）', s: 'CVT', clutch: 'wet', synchro: false, tc: true, cutK: 1, tSh: 0, minInt: 100, pedal: false, lockGear: 1, lockRpm: 1100, dense: 24 },
};
export const transKind = S => (S.veh?.trans && TRANS[S.veh.trans]) ? S.veh.trans : 'mt';
// physics.js が使うか：'dct'・'at'・'cvt' のとき
export const transActive = S => S.veh?.pt === 'ice' && S.ice && ['dct', 'at', 'cvt'].includes(transKind(S));

// 変速機を入れ替える：S.ice.alt[kind]（実車の別の変速機の公表値）があればギア比・最終減速比・効率をそれにする。
//  無い組み合わせは今のギア比のまま（仮の組み合わせ、res に est:true を付ける）。元の値は S.ice.base に残す。
export function setTrans(S, kind) {
  if (!S.ice || !TRANS[kind]) return S;
  const ice = S.ice;
  if (!ice.base) ice.base = { gears: [...ice.gears], final: ice.final, eta: ice.eta, tCut: ice.tCut, kind: S.veh.trans || 'mt' };
  const alt = ice.alt?.[kind] || (ice.base.kind === kind ? ice.base : null);
  const src = alt || ice.base;
  ice.gears = [...src.gears]; ice.final = src.final; ice.eta = src.eta ?? ice.base.eta; ice.tCut = src.tCut ?? ice.base.tCut;
  if (kind === 'cvt') {   // CVT：変速比の幅（gears＝[最大, 最小]）を細かい段に置き換える。走りの計画（GGV）も同じ段を使う
    const hi = Math.max(...src.gears), lo = Math.min(...src.gears), n = TRANS.cvt.dense;
    ice.cvtRange = [hi, lo]; ice.gears = Array.from({ length: n }, (_, i) => +(hi * (lo / hi) ** (i / (n - 1))).toFixed(4));
  } else delete ice.cvtRange;
  // AT・CVT の油圧ポンプの損失：クランクの摩擦に平均有効圧 0.15 bar を足す（2.4 L で 2000 rpm のとき約 0.6 kW）［推定：AT のポンプ損失 0.5〜1.5 kW という一般的な幅の下側］
  ice.fmepT = (kind === 'at' || kind === 'cvt') ? (S.veh.tmPump ?? .15) : 0;
  if (alt?.stall) ice.stall = alt.stall;
  S.veh.trans = kind; S.veh.transEst = !alt || !!alt.est; S.veh.transSrc = alt?.src ?? null;
  return S;
}

// ---------- トルクコンバーター ----------
// 容量係数 K＝N/√T（rpm/√(N·m)）。ストール回転（タービン停止で全開のときのエンジン回転）から K0 を決める［出典：トルコンの一般的な扱い。値は推定］
//  ストール回転：ice.stall（なければ レッドラインの 0.33 倍を 1800〜3000 rpm に収めた値）［推定：乗用車で 2000〜2800 rpm が多い］
//  トルク比 TR：速度比 SR＝0 で TR0（2.0）、カップリング点 SRc（0.87）で 1 まで直線［推定：乗用車のトルコンの代表値 1.8〜2.4］
//  K は SR≦SRc で一定、それより上は √((1−SRc)/(1−SR)) 倍に増える（SR＝1 で伝えるトルクが 0 になる近似）
export const TC = { TR0: 2.0, SRc: .87 };
export function tcK0(ice) {
  if (ice._K0) return ice._K0;
  const st = ice.stall ?? clamp(.33 * ice.redline, 1800, 3000);
  return (ice._K0 = st / Math.sqrt(Math.max(tq(ice, st), 1)));
}
const tcKof = (K0, sr) => sr <= TC.SRc ? K0 : K0 * Math.sqrt((1 - TC.SRc) / Math.max(1 - sr, 1e-3));
export const tcTR = sr => sr >= TC.SRc ? 1 : TC.TR0 - (TC.TR0 - 1) * sr / TC.SRc;
// タービン回転 nt [rpm]・アクセル開度 thr → エンジン回転 ne、エンジントルク Te、タービントルク Tt、滑りの損失 W
export function tcSolve(ice, thr, nt) {
  const K0 = tcK0(ice), idle = ice.idle, nmax = ice.redline + 300;
  const Tp = (n, s) => (n / tcKof(K0, s)) ** 2;
  if (thr <= .02) {   // アクセルオフ：エンジンはアイドル。タービンがアイドルより遅ければクリープ、速ければ弱いエンジンブレーキ
    const ne = Math.max(idle, Math.min(nt, idle)), sr = nt / ne;
    if (nt < idle) { const T = Tp(ne, sr); return { ne, Te: T, Tt: tcTR(sr) * T, loss: T * (ne - nt * tcTR(sr)) * Math.PI / 30 }; }
    return { ne: idle, Te: 0, Tt: 0, loss: 0, coast: true };
  }
  // エンジンはレッドラインを超えない（燃料カット）。レッドラインでもトルコンが受け取りきれないときは、エンジンのトルクはトルコンが受け取る分まで
  let lo = Math.max(nt, idle * .9), hi = Math.max(lo + 1, ice.redline);
  const f = n => thr * tq(ice, n) - Tp(n, Math.min(nt / n, .9999));
  if (f(hi) > 0) { const ne = hi, sr = Math.min(nt / ne, .9999), T = Math.min(thr * tq(ice, ne), Tp(ne, sr)); return { ne, Te: T, Tt: tcTR(sr) * T, loss: Math.max(0, T * (ne - nt * tcTR(sr))) * Math.PI / 30 }; }
  for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; f(m) > 0 ? lo = m : hi = m; }
  const ne = (lo + hi) / 2, sr = Math.min(nt / ne, 1), Te = thr * tq(ice, ne), Tt = tcTR(sr) * Te;
  return { ne, Te, Tt, loss: Math.max(0, Te * ne - Tt * nt) * Math.PI / 30 };
}

// physics.js の powertrain から呼ぶ（'dct'・'at'・'cvt'）。車輪の軸トルク（駆動輪の合計、N·m）を返し、P.rpm・P.Tcrank・P.tmLock・P.tcLoss を入れる
//  wD：駆動輪の回転 rad/s、vfade：最高速の手前で絞る係数、rgLift：アクセルオフのエンジンブレーキ（車輪 N·m、負）
export function tmAxle(P, o, wD, vfade, rgLift) {
  const ice = P.ice, K = P.tmK, gr = ice.gears[P.gear - 1] * ice.final, nt = wD * 60 / (2 * Math.PI) * ice.gears[P.gear - 1] * ice.final;
  P.rpmW = nt; P.tcLoss = 0;
  const der = P.iceDer ?? 1;
  const cutF = P.cut > 0 ? K.cutK : 1;
  if (!K.tc) {   // DCT：MT と同じ直結。変速中は cutK だけ残す
    const rpm = Math.max(nt, ice.idle); P.rpm = rpm; P.tmLock = true;
    if (o.thr > .02 && nt < ice.redline) { const Te = o.thr * tq(ice, Math.max(nt, P.gear === 1 ? (P.v.launchRpm ?? 2500) : ice.idle)) * der; P.Tcrank = P.Tin = Te * cutF; return Te * cutF * gr * ice.eta * vfade; }
    P.Tcrank = P.Tin = 0; return o.thr <= .02 && P.u > 2 && rpm > ice.idle * 1.2 ? rgLift : 0;
  }
  // トルコン付き：ロックアップの条件［推定：gear ≧ lockGear かつタービン回転 ≧ lockRpm。全開で2速以下の低回転（<0.45×レッドライン）はロックしない］
  const lock = P.gear >= K.lockGear && nt >= K.lockRpm && !(o.thr > .85 && P.gear <= 2 && nt < .45 * ice.redline);
  P.tmLock = lock;
  if (lock) {
    const rpm = Math.max(nt, ice.idle); P.rpm = rpm; P.tcWe = rpm * Math.PI / 30;
    if (o.thr > .02 && nt < ice.redline) { const Te = o.thr * tq(ice, rpm) * der; P.Tcrank = P.Tin = Te * cutF; return Te * cutF * gr * ice.eta * vfade; }
    P.Tcrank = P.Tin = 0; return o.thr <= .02 && P.u > 2 && rpm > ice.idle * 1.2 ? rgLift : 0;
  }
  if (P.v.tcDyn !== 'off' && o.thr > .02) {   // 2026-12-16：エンジンの慣性を数える（下の tcDyn）。'off' で従来の釣り合い
    const s = tcDyn(P, ice, o.thr, Math.max(nt, 0), der); P.rpm = s.ne; P.Tcrank = s.Te * cutF; P.tcLoss = s.loss * cutF; P.Tin = s.Tt * cutF;
    return s.Tt * cutF * gr * ice.eta * vfade;
  }
  const s = tcSolve(ice, o.thr, Math.max(nt, 0)); P.rpm = s.ne; P.Tcrank = s.Te * cutF * der; P.tcLoss = s.loss * cutF; P.Tin = s.coast ? 0 : s.Tt * cutF * der;
  P.tcWe = s.ne * Math.PI / 30;
  if (s.coast) return o.thr <= .02 && P.u > 2 ? rgLift * .3 : 0;   // 滑っているトルコンではエンジンブレーキが弱い［推定 3割］
  return s.Tt * cutF * der * gr * ice.eta * vfade;
}
// 2026-12-16：トルコンが滑っている間のエンジンの回転を、慣性の式で 1 刻みずつ進める（v.tcDyn、既定 'on'）。
//  Je·dωe/dt ＝ 開度×Te(ne)×der − ポンプのトルク Tp(ne, SR)。タービンには TR×Tp が出る。
//  従来（'off'）は毎刻み釣り合い（Te＝Tp）を解いていたので、エンジンの回転を上げるトルク（Je·dωe/dt）がどこからも引かれず、
//  physics.js の wheelInertia も滑っている間はエンジンの慣性を車輪に足さないため、エンジンの慣性が加速にまったく効いていなかった。
//  GR86 の1速なら Je 0.15×(3.538×3.909)² ≈ 29 kg·m²＝車輪で約300 kg 分。これが AT の 0-100 km/h が MT より速く出ていた主な原因。
//  刻み 0.5 ms（run.js の DT、physics.js の P.cut と同じ前提）。時定数は Je÷(dTp/dωe) ≈ 10〜100 ms なので陽的に進めて安定。
function tcDyn(P, ice, thr, nt, der) {
  const K0 = tcK0(ice), Je = P.v.Je ?? .15, h = 5e-4, idle = ice.idle, w30 = Math.PI / 30;
  let we = P.tcWe;
  if (!(we > 0)) we = tcSolve(ice, thr, nt).ne * w30;   // 走り出し：釣り合いの回転から
  const ne = we / w30, sr = Math.min(nt / ne, .9999);
  const Te = ne < ice.redline ? thr * tq(ice, Math.max(ne, idle)) * der : 0;   // レッドラインで燃料カット
  const Tp = (ne / tcKof(K0, sr)) ** 2, Tt = tcTR(sr) * Tp;
  P.tcWe = Math.max(idle * .9 * w30, we + (Te - Tp) / Je * h);
  return { ne, Te, Tt, loss: Math.max(0, Tp * ne - Tt * nt) * w30 };
}
// CVT の変速比の決め方（2026-12-12）：目標のエンジン回転に一番近い段（細かい段）を選ぶ。全開はトルク×回転が最大の回転、それ以外は開度に応じた回転
//  目標＝全開（開度 > v.wotThr 既定 0.6）：最高出力の回転、ふだん（燃費寄り）：1300＋(最高出力の回転−1300)×開度^1.5、
//  それ以外（スポーツ）：2500＋(最高出力の回転−2500)×開度。0.05 s ごとに最大 3 段まで動かす［推定：CVT の一般的な制御の形］
export function cvtPick(P, o, rpmOf, eco) {
  const K = P.tmK, ice = P.ice, n = ice.gears.length, thr = o.thr || 0;
  const tgt = thr > (P.cyc ? (P.v.wotThr ?? .6) : .6) ? K.nP : eco ? 1300 + (K.nP - 1300) * thr ** 1.5 : 2500 + (K.nP - 2500) * thr;
  let best = P.gear, d = Infinity;
  for (let k = 1; k <= n; k++) { const r = rpmOf(k); if (r > ice.redline - 100) continue; const e = Math.abs(r - Math.max(tgt, ice.idle * 1.4)); if (e < d) { d = e; best = k; } }
  return clamp(best, P.gear - 3, P.gear + 3);
}
export function tmInit(P, S) {
  const k = transKind(S), K = TRANS[k];
  let nP = S.ice.redline, pb = 0; for (let r = 1000; r <= S.ice.redline; r += 50) { const p = tq(S.ice, r) * r; if (p > pb) { pb = p; nP = r; } }
  P.tmK = { ...K, cutK: S.veh.tmCutK ?? K.cutK, tSh: S.veh.tmTsh ?? K.tSh, lockGear: S.veh.tmLockGear ?? K.lockGear, lockRpm: S.veh.tmLockRpm ?? K.lockRpm, nP };
  P.tmLock = true; P.tcLoss = 0;
}
