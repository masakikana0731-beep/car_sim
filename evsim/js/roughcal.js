// 荒れた路面でのブレーキの効き（2026-12-27）。限界線図（ggv.js・combocal.js）はなめらかな路面で測っているが、暗峠の物理は路面の凹凸
//  （roughness.js：アスファルト B・コンクリート C・石畳 D）を入れて走る。凹凸で輪荷重が細かく抜けると、ABS が抜けた輪のブレーキを捨て、
//  平均の減速が下がる。ばねが硬く車重の軽い車ほど大きい（F2004 は B で 0.82 倍、C で 0.65 倍。ふつうの車は B で 0.98、C で 0.93〜0.95 前後）。
//  計画がこれを知らず、F2004 は暗峠のコンクリート区間でコーナーに計画より速く入って外へふくらんでいた。
//  ここでは同じ車の物理モデルで、直線の全力ブレーキ（80→48 km/h）を なめらか／凹凸あり（乱数の違う4本の道）で行い、平均減速度の比を返す。合わせ込みの定数はない。
//  横の限界は、同じ条件の定常旋回でほとんど下がらなかった（F2004 で B 0.98〜0.99、C 0.97〜0.98）ので掛けない。
import { createVehicle, place, step } from './physics.js';
import { makeRough, roughAt, classGain } from './roughness.js';
const RC = new Map(), LC = new Map(), ROADS = [];
const keyOf = S => JSON.stringify([S.veh, S.comps.map(c => c.vis ? [c.m, c.x, c.y, c.z, c.cat] : 0), S.ice || 0]);
export const ROUGHCAL = { V: 80 / 3.6, end: .6, seeds: 4, len: 100, dt: .0005 };
function brakeTest(S, gain, rf) {
  const C = ROUGHCAL, P = createVehicle(S, { esc: false }); place(P, 0, 0, 0, Math.min(C.V, .9 * S.veh.vmax / 3.6)); const V0 = P.u;
  const env = rf ? { update(P) { for (let k = 0; k < 4; k++) P.zrN[k] = gain * roughAt(rf, 5 + P.dist + P.xw[k], k & 1); } } : undefined;
  let t = 0; while (P.u > V0 * C.end && t < 8) { step(P, C.dt, { thr: 0, brk: 3, delta: 0 }, env); t += C.dt; }
  return V0 * (1 - C.end) / t;
}
/** 路面の等級 cls（'B'・'C'・'D' など）での、全力ブレーキの平均減速度 ÷ なめらかな路面での値（1 以下） */
export function brakeOnRough(S, cls) {
  const key = keyOf(S);
  let e = RC.get(key); if (!e) { if (RC.size > 50) RC.clear(); RC.set(key, e = {}); }
  if (e[cls] == null) { e.a0 ??= brakeTest(S, 0, null); let a = 0; for (let i = 0; i < ROUGHCAL.seeds; i++) a += brakeTest(S, classGain(cls), ROADS[i] ??= makeRough(ROUGHCAL.len, 101 + i)); e[cls] = Math.min(1, a / ROUGHCAL.seeds / e.a0); }
  return e[cls];
}
// 最大舵角いっぱいで回れる曲がり（2026-12-27）。速いほど前輪のすべりの分だけ曲がりがゆるくなる。物理モデルで、最大舵角のまま一定速で回った2.5秒の後半の平均の曲率を測る
const LK_KMH = [8, 16, 24, 32, 40, 50, 60];
export function lockCurve(S) {
  const key = keyOf(S);
  if (LC.has(key)) return LC.get(key);
  const out = [], dt = ROUGHCAL.dt;
  for (const kmh of LK_KMH) {
    const V = kmh / 3.6, P = createVehicle(S, { esc: false }); place(P, 0, 0, 0, V); let t = 0, a = 0, n = 0;
    while (t < 2.5) { const e = V - P.u; step(P, dt, { thr: Math.max(0, Math.min(1, e * .8)), brk: e < -.3 ? Math.min(.3, -e * .2) : 0, delta: P.dcm * Math.min(1, t / .4) }); t += dt; if (t > 1.5) { a += Math.abs(P.r) / Math.max(Math.hypot(P.u, P.vv), .5); n++; } }
    const k = a / n; out.push({ u: V, k: out.length ? Math.min(k, out.at(-1).k) : k });
  }
  if (LC.size > 50) LC.clear(); LC.set(key, out); return out;
}
/** 曲率 k を最大舵角の中で回れるいちばん速い車速 [m/s]（表の一番上で足りれば Infinity、一番下でも足りなければ一番下の車速） */
export function lockSpeed(tab, k) {
  if (tab.at(-1).k >= k) return Infinity; if (tab[0].k <= k) return tab[0].u;
  for (let i = 1; i < tab.length; i++) if (tab[i].k < k) { const A = tab[i - 1], B = tab[i]; return A.u + (B.u - A.u) * (A.k - k) / Math.max(A.k - B.k, 1e-9); }
}
// 先に別スレッドで済ませた結果の受け渡し（js/prep_jobs.js）
export const hasRough = (S, cls) => RC.get(keyOf(S))?.[cls] != null, hasLock = S => LC.has(keyOf(S));
export const keepRough = (S, cls, k) => { const key = keyOf(S); let e = RC.get(key); if (!e) RC.set(key, e = {}); e[cls] ??= k; };
export const keepLock = (S, tab) => { const key = keyOf(S); if (!LC.has(key)) LC.set(key, tab); };
