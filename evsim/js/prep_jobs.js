// 走らせる前の計算を小さな仕事に分ける（2026-12-23）。計算の式は持たず、track.js・ggv.js・combocal.js の関数を呼ぶだけ。
//  別スレッド（prep_worker.js）でも、画面のスレッドでも同じものが動く。結果は各ファイルの「先に済ませた結果」の置き場に入れ、
//  createRun はそれを拾う。入っていないものはその場で計算するので、どの道を通っても走行の結果は同じ
import { massProps } from './mass.js';
import { buildGGV, brkCap, latTodo, latTest, latTestKey, LAT_PRE } from './ggv.js';
import { comboTodo, comboTest, comboTestKey, comboKey, COMBO_PRE } from './combocal.js';
import { COURSES, GGV, getTrack, lineFor, hasLine, peekTrack, primeTrack, extDef, registerCourse, minRadius } from './track.js';
import { brakeOnRough, lockCurve, hasRough, hasLock, keepRough, keepLock } from './roughcal.js';
import { SURF_CLASS } from './roughness.js';
import { withEnv } from './run.js';

/** この車・この条件で要る仕事。S は気温・風を重ねる前のもの */
export function plan(S0, spec) {
  const C = spec.course && COURSES.find(c => c.id === spec.course); if (!C) return { track: [], lat: [], combo: [] };
  const S = withEnv(S0, spec), T = peekTrack(C.track), track = [], lat = [], combo = [];
  if (!T || C.line === 'line' && !hasLine(T, S.veh)) track.push({ k: 'track', id: C.track, def: extDef(C.track), T, veh: C.line === 'line' ? S.veh : null });
  if (C.mode !== 'pace' && (S.veh.plan ?? 'ggv') === 'ggv' && GGV.cal) {
    const VMAX = Math.max(10, S.veh.vmax / 3.6), on = S.veh.comboCal !== 'off', mu = C.mode === 'limit' ? GGV.lim : GGV.ref;
    for (const tag of new Set(on ? [mu, 1] : [mu])) for (const V of latTodo(S, VMAX, tag) || []) if (!LAT_PRE.has(latTestKey(S, tag, V))) lat.push({ k: 'lat', S, tag, V });
    // 開いた道（2026-12-27）：荒れた路面でのブレーキの効きと、切れ角の小さい車の最大舵角の試験（roughcal.js）。横の試験と同じ組で進める
    const D = extDef(C.track), open = D ? !D.closed : C.track.startsWith('kuragari');
    if (open && S.veh.planRough !== 'off' && S.veh.rough !== 'off' && (spec.rough ?? 'iso') !== 'off') for (const cls of new Set(Object.values(SURF_CLASS))) if (!hasRough(S, cls)) lat.push({ k: 'lat', S, tag: 'rough', V: cls });
    if (open && C.line === 'line' && S.veh.lineLock !== 'off' && !hasLock(S) && minRadius(S.veh, massProps(S)) > 6) lat.push({ k: 'lat', S, tag: 'lock', V: 0 });
    if (on) { const L = comboTodo(S, VMAX) || [], mark = L.length ? comboKey(S) : ''; for (const a of L) combo.push({ k: 'combo', S, a, mark }); }
  }
  return { track, lat, combo };
}
// 曲がりながらの試験に使う線図。同じ車の試験が続くので1つだけ覚えておく
let ref = null, bare = null;
export function doJob(j) {
  if (j.k === 'track') { if (j.def) registerCourse(j.def); if (j.T) primeTrack(j.id, j.T); const T = getTrack(j.id); if (j.veh) lineFor(T, j.veh); return T; }
  if (j.tag === 'rough') return brakeOnRough(j.S, j.V);
  if (j.tag === 'lock') return lockCurve(j.S);
  if (j.k === 'lat') { const k = latTestKey(j.S, j.tag, ''); if (bare?.k !== k) bare = { k, g: buildGGV(j.S, massProps(j.S), j.tag, { cal: false }) }; return latTest(j.S, j.V, u => bare.g.ayMax(u) / j.tag); }
  if (ref?.mark !== j.mark) { if (j.lat) for (const [k, v] of j.lat) LAT_PRE.set(k, v); ref = { mark: j.mark, g: buildGGV(j.S, massProps(j.S), 1, { combo: false }) }; }
  return comboTest(j.S, ref.g, brkCap, ...j.a);
}
/** 結果を置き場へ */
export function keep(j, out) {
  if (j.k === 'track') { const T = primeTrack(j.id, out); if (T !== out && out.lines) T.lines = { ...out.lines, ...T.lines }; }
  else if (j.tag === 'rough') keepRough(j.S, j.V, out);
  else if (j.tag === 'lock') keepLock(j.S, out);
  else if (j.k === 'lat') LAT_PRE.set(latTestKey(j.S, j.tag, j.V), out);
  else COMBO_PRE.set(comboTestKey(j.mark, ...j.a), out);
}
/** 線図の横の限界（μ1.0）の結果。曲がりながらの試験をする別スレッドへ渡す（latCal が使ったあとは消えるので、そのときは向こうで計算し直す） */
export const latShare = S => [...LAT_PRE].filter(([k]) => k.startsWith(latTestKey(S, 1, '')));
export const clearPre = () => { LAT_PRE.clear(); COMBO_PRE.clear(); };
