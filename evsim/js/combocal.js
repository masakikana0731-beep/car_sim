// 曲がりながらの加速・減速の限界を物理モデルで確かめる（2026-12-14、解説マップの提案「曲がりながらの加速・減速の限界も物理で確かめる」）
//  g-g-v 線図（ggv.js）は軸ごとの摩擦の楕円で「横G を使いながら、あとどれだけ加速・減速できるか」を出しているが、
//  物理モデル（physics.js）の 4輪・荷重移動・TCS/ABS・回転部分の慣性などとずれていた。
//  一定の横G（横の限界の 0・3・6・8.5 割）を保ったまま、アクセルを 1.5 秒（ブレーキは 0.8 秒）かけて踏み増し、
//  横G を 95% 以上保てていた 0.2 秒間の速度の変化の最大 ÷ 線図の値 を倍率 k とする。
//  ハンドルの保ち方を 2 通り試し（横G の誤差で舵角を足す／ねらいの曲率についていく）、大きいほうを使う
//  （どちらも「その横G でそこまで加速・減速できた」という実証なので、大きいほうが限界に近い）。
//  加速は真っすぐ（横G 0）の値で割った比だけ使う：物理の直線の加速は線図の 0.8〜0.95 倍だが、これは線図が回転部分の重さを入れていないため
//  （計画は track.js の aPow で別に入れている。計画の上限と比べると物理は 0.95〜0.99 倍）。二重に数えないよう比だけ使う。
//  減速は真っすぐの値も含めてそのまま使う。
//  車速 30・60・110・180 km/h（最高速の 8 割まで）。μ の使い方 1.0 の線図で測り、お手本・限界の線図にも同じ倍率を掛ける
import { createVehicle, place, step, dcMax } from './physics.js';
import { G } from './mass.js';
import { TABLE } from './combo_table.js';

const FR = [0, .3, .6, .85];
export function comboTest(S, gg, brkCap, V0, frac, mode, how) {
  const dt = .0005, Lw = S.veh.L / 1000, dStop = dcMax(S.veh);
  const P = createVehicle(S, { esc: false }), Vs = mode === 'acc' ? V0 : V0 * 1.3; place(P, 0, 0, 0, Vs);
  const spd = () => Math.hypot(P.u, P.vv), ayT = () => frac * gg.ayMax(spd()), TR = mode === 'acc' ? 1.5 : .8;
  let g = 1, delta = how ? 0 : (frac ? Math.atan(Lw * ayT() / (Vs * Vs)) : 0), t = 0, thrH = 0, phase = 0, t1 = 0, best = null; const buf = [];
  while (t < 12) {
    const e = Vs - spd(); let thr = 0, brk = 0; const at = ayT();
    if (phase === 0) { thrH = Math.max(0, Math.min(1, thrH + e * 2 * dt)); thr = Math.max(0, Math.min(1, thrH + e * .5)); }
    else { const r = Math.min(1, (t - t1) / TR); if (mode === 'acc') thr = Math.max(thrH, r); else brk = r * brkCap(S, spd(), P.m) / (P.m * G); }
    const ay = Math.abs(P.ay), ea = at - ay; let d = 0;
    if (frac && !how) { delta += .03 * ea * dt * (phase ? 3 : 1); delta = Math.max(-dStop, Math.min(delta, dStop)); d = delta + .004 * ea; }
    if (frac && how) { const u = Math.max(spd(), 2); g = Math.max(.3, Math.min(6, g + 1.5 * (ea / at) * dt * (phase ? 2 : 1))); d = Math.min(dStop, g * Math.atan(Lw * at / (u * u)) * (1 + .3 * ea / at)); }
    step(P, dt, { thr, brk, delta: d }); t += dt;
    if (phase === 0 && t > (frac ? 4 : 1.5) && Math.abs(ea) <= .03 * at + .05 && Math.abs(e) < .2) { phase = 1; t1 = t; }
    if (phase === 1) {
      buf.push([t, spd(), ay, at]); while (buf.length && t - buf[0][0] > .2) buf.shift();
      if (t - t1 > .25) {
        const a0 = buf[0], a1 = buf.at(-1), acc = (a1[1] - a0[1]) / (a1[0] - a0[0]) * (mode === 'acc' ? 1 : -1);
        let ok = true; if (frac) for (const b of buf) if (b[2] < .95 * b[3]) { ok = false; break; }
        if (ok && (!best || acc > best.acc)) best = { acc, u: (a0[1] + a1[1]) / 2, ay: buf.reduce((s, b) => s + b[2], 0) / buf.length };
        if (t - t1 > TR + .3 || spd() < 3 || spd() > Vs * 1.6 || Math.abs(Math.atan2(P.vv, P.u)) > .3) break;
      }
    }
  }
  if (!best || best.acc <= 0) return null;
  const ref = mode === 'acc' ? gg.axMax(best.u, best.ay) : gg.bxMax(best.u, best.ay);
  return ref > .3 ? { u: best.u, f: best.ay / Math.max(gg.ayMax(best.u), 1e-3), k: best.acc / ref } : null;
}

// 先に別スレッドで済ませた試験の結果（js/prep.js、2026-12-23）。鍵は comboKey と試験の条件。ここに無い試験はその場で計算するので、結果はどちらでも同じ
export const COMBO_PRE = new Map();
export const comboTestKey = (key, V, f, mode, how) => key + '|' + V + '|' + f + '|' + mode + '|' + how;
// comboCal がこれから行う試験の一覧 [車速, 横G の割合, 向き, 舵の保ち方]。表や記憶があって試験が要らなければ null
export function comboTodo(S, VMAX) {
  const key = comboKey(S); if (CAL.has(key) || (TABLE[hashKey(key)] && S.veh.comboTable !== 'off')) return null;
  const L = []; let last = -Infinity;
  for (const kmh of COMBO_KMH) { const V = Math.min(kmh / 3.6, VMAX * .8); if (V <= last + 3) continue; last = V; for (const mode of ['acc', 'brk']) for (const f of FR) for (const how of [0, 1]) L.push([V, f, mode, how]); }
  return L;
}
const COMBO_KMH = [30, 60, 110, 180];
const CAL = new Map();
// 運転手だけの設定（限界線図には関係しない）は鍵から外す。入れると、切り替えただけで前もって計算した表が使えなくなり、タイムがずれる（2026-12-22）
const DRIVER_KEYS = new Set(['drvCut', 'fwdLift']);
export const noDriverKeys = (k, v) => DRIVER_KEYS.has(k) ? undefined : v;
export function comboKey(S) { return JSON.stringify([S.veh, S.comps.map(c => c.vis ? [c.m, c.x, c.y, c.z, c.cat] : 0), S.ice || 0], noDriverKeys); }
// FNV-1a（32 bit）2 本＋長さ。表を引く鍵
export function hashKey(k) { let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995; for (let i = 0; i < k.length; i++) { const c = k.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x5bd1e995) >>> 0; } return a.toString(36) + b.toString(36) + k.length.toString(36); }
// gg：μ の使い方 1.0、この補正なしの線図。返り値 { a: 加速の行, b: 減速の行 }、行＝{ u, pts:[{ u, f, k }] }
export function comboCal(S, gg, brkCap) {
  const key = comboKey(S);
  if (CAL.has(key)) return CAL.get(key);
  // 2026-12-14：最初から入っている車（PRESETS の既定値）は前もって計算した表（combo_table.js、tools/combo_table.mjs で作る）を使う。
  //  1台 約 5〜7 秒かかる試験を省く。諸元を1つでも変えると鍵が変わり、その場で計算する（表が古くなっても結果は正しいまま、遅くなるだけ）
  const tb = TABLE[hashKey(key)]; if (tb && S.veh.comboTable !== 'off') { CAL.set(key, tb); return tb; }
  const out = { a: [], b: [] };
  const test = (V, f, mode, how) => { const k = comboTestKey(key, V, f, mode, how), r = COMBO_PRE.has(k) ? COMBO_PRE.get(k) : comboTest(S, gg, brkCap, V, f, mode, how); COMBO_PRE.delete(k); return r; };
  for (const kmh of COMBO_KMH) {
    const V = Math.min(kmh / 3.6, gg.VMAX * .8); if (out.a.length && V <= out.a.at(-1).u0 + 3) continue;
    for (const [mode, arr] of [['acc', out.a], ['brk', out.b]]) {
      const row = { u0: V, pts: [] };
      for (const f of FR) {
        const r = [test(V, f, mode, 0), test(V, f, mode, 1)].filter(Boolean).sort((x, y) => y.k - x.k)[0];
        if (r) row.pts.push(r);
      }
      if (row.pts.length) { row.u = row.pts.reduce((s, p) => s + p.u, 0) / row.pts.length; row.pts.sort((x, y) => x.f - y.f); arr.push(row); }
    }
  }
  out.a.sort((x, y) => x.u - y.u); out.b.sort((x, y) => x.u - y.u);
  if (CAL.size > 50) CAL.clear(); CAL.set(key, out);
  return out;
}
// 倍率：速度の行ごとに横G の割合 f で直線補間（範囲の外は端の値）、行の間は速度で直線補間。測れていなければ 1。0.5〜1.6 に収める
export const K_LO = .5, K_HI = 1.6;
// rel：真っすぐ（横G 0）の値で割った比を使う（加速。直線の加速の大きさは線図のまま、横G による減り方だけ合わせる）
export function comboK(rows, u, f, rel = false) {
  if (!rows || !rows.length) return 1;
  const kf0 = row => { const p = row.pts; if (f <= p[0].f) return p[0].k; if (f >= p.at(-1).f) return p.at(-1).k; for (let i = 1; i < p.length; i++) if (f <= p[i].f) { const A = p[i - 1], B = p[i]; return A.k + (B.k - A.k) * (f - A.f) / Math.max(B.f - A.f, 1e-6); } return 1; };
  const kf = row => rel ? (row.pts[0].f < .1 ? kf0(row) / row.pts[0].k : 1) : kf0(row);
  let k; const R = rows;
  if (u <= R[0].u) k = kf(R[0]); else if (u >= R.at(-1).u) k = kf(R.at(-1));
  else for (let i = 1; i < R.length; i++) if (u <= R[i].u) { const w = (u - R[i - 1].u) / (R[i].u - R[i - 1].u); k = kf(R[i - 1]) * (1 - w) + kf(R[i]) * w; break; }
  return Math.min(K_HI, Math.max(K_LO, k ?? 1));
}
