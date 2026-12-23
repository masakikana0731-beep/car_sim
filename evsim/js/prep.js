// 走り出すまでの準備（2026-12-23）：重い計算を別スレッドに分けて進め、進み具合と残り時間の目安を知らせる。
//  計算の中身は prep_jobs.js。別スレッドが使えない環境では、同じ仕事を画面のスレッドで1つずつ、合間に画面を描き直しながら行う
import { plan, doJob, keep, latShare, clearPre } from './prep_jobs.js';

const KEY = 'evsim.prep.v1';
// 1つの仕事にかかる時間の目安 [ms]。最初だけこの値、2回目からはこの端末で測った値を使う
const T0 = { track: 1500, lat: 700, combo: 260, line: 600, scene: 900, draw: 900, meascourse: 9000, meascyc: 15000, measman: 1500 };
let seen = {}; try { seen = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { }
const cost = k => seen[k] > 0 ? seen[k] : T0[k] ?? 500;
const learn = (k, ms) => { seen[k] = seen[k] > 0 ? seen[k] * .5 + ms * .5 : ms; };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch (e) { } };

/** 画面を1回描かせてから続ける（描画が止まっている裏のタブでも進む） */
export const paint = () => new Promise(r => { let ok = 0; const f = () => { if (!ok++) { clearTimeout(t); setTimeout(r, 0); } }, t = setTimeout(f, 120); requestAnimationFrame(f); });
export class Cancelled extends Error { }

// ---- 別スレッドの組 ----
const MAXW = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
let pool = null, noWorker = false, seq = 0;
function start() {
  if (noWorker) return null; if (pool) return pool;
  pool = [];
  try { for (let i = 0; i < MAXW; i++) pool.push(spawn()); } catch (e) { pool = null; noWorker = true; }
  return pool;
}
function spawn() {
  const w = { w: new Worker(new URL('./prep_worker.js', import.meta.url), { type: 'module' }), cur: null };
  w.ready = new Promise((ok, ng) => {
    const t = setTimeout(() => ng(new Error('別スレッドが始まりません')), 15000);
    w.w.onmessage = ({ data: d }) => { if (d.ready) { clearTimeout(t); return ok(); } const c = w.cur; if (!c || c.id !== d.id) return; w.cur = null; d.err ? c.ng(new Error(d.err)) : c.ok(d); };
    w.w.onerror = e => { clearTimeout(t); const er = new Error(e.message || '別スレッドのエラー'); er.broken = true; ng(er); w.cur?.ng(er); w.cur = null; };
  });
  w.ready.catch(() => { });
  let last = w.ready;   // 1つの別スレッドには1つずつ渡す（先回りの仕事が残っていれば、終わるのを待つ）
  w.run = job => { const p = last.catch(() => { }).then(() => w.ready).then(() => new Promise((ok, ng) => { if (w.dead) return ng(new Cancelled()); const id = ++seq; w.cur = { id, ok, ng }; w.w.postMessage({ id, job }); })); last = p; return p; };
  return w;
}
const kill = () => { pool?.forEach(w => { w.dead = 1; w.w.terminate(); w.cur?.ng(new Cancelled()); w.cur = null; }); pool = null; };
/**
 * ページを開いたあとの手の空いた時間に別スレッドを起こし、いま選んでいる車とコースの準備を先に進めておく。
 * get()：{ S, spec }、今はしないなら null。選択が落ち着いてから（2回続けて同じ）、別スレッド1つだけで行う。
 * 長くかかる「曲がりながらの限界」（諸元を変えた車だけ要る）は、電池と発熱を考えて先回りしない
 */
export function warm(get) {
  start(); let was = '', done = '', on = false;
  setInterval(async () => {
    if (on || running || noWorker || document.hidden) return;
    const c = get(), key = c ? JSON.stringify([c.S.veh, c.S.comps, c.S.ice, c.spec]) : ''; if (!c || key === done || key !== was) { was = key; return; }
    on = true; done = key;
    try { const p = plan(JSON.parse(JSON.stringify(c.S)), c.spec); for (const j of [...p.track, ...p.lat]) { if (running || !start()) { done = ''; break; } const w = pool[pool.length - 1], x = await w.run(j); keep(j, x.out); learn(j.k, x.ms); } }
    catch (e) { }   // 先回りに失敗しても、走らせるときに計算し直すだけ
    finally { on = false; }
  }, 1500);
}

// 仕事の列を片付ける。each(job, ms) は1つ終わるごと
async function runJobs(jobs, each, sig) {
  const q = jobs.slice(), here = async () => { while (q.length) { sig.check(); const j = q.shift(), t = performance.now(); keep(j, doJob(j)); each(j, performance.now() - t); await paint(); } };
  if (!q.length) return;
  if (!start()) return here();
  await Promise.all(pool.map(async w => {
    while (q.length) {
      const j = q.shift();
      try { const r = await w.run(j); sig.check(); keep(j, r.out); each(j, r.ms); }
      catch (e) { if (e instanceof Cancelled) throw e; q.unshift(j); noWorker = true; return; }   // 別スレッドが動かないときは画面のスレッドへ回す
    }
  }));
  sig.check();
  if (q.length) { kill(); await here(); }
}

/**
 * 準備を最初から最後まで進める。
 * cars：[{ S, name }]（この車、比較する車）、steps：計算のあとに画面のスレッドで行う [{ k, n, f }]（f は { prog(割合), check() } を受け取れる）
 * view：{ open(rows), row(i, 状態, 補足), prog(割合, 残り秒), close() }。返り値 true＝終わった、false＝中止
 */
let running = null;
export const busy = () => !!running;
export function cancel() { if (running) { running.off = true; kill(); } }
export async function prepare(cars, spec, steps, view) {
  if (running) return false;
  const sig = running = { off: false, check() { if (this.off) throw new Cancelled(); } };
  const P = cars.map(c => plan(c.S, spec)), track = P[0].track.slice(), lat = [], combo = [], uniq = (L, j, key) => { if (!L.some(x => x._ === key)) { j._ = key; L.push(j); } };
  // 比較する車が同じ諸元なら1回で済ませる。幅の違う車のラインはこの車のコースができてから
  const track2 = P[1]?.track || [];
  P.forEach(p => { p.lat.forEach(j => uniq(lat, j, JSON.stringify([j.S.veh, j.S.comps, j.S.ice, j.tag, j.V]))); p.combo.forEach(j => uniq(combo, j, j.mark + j.a)); });
  const G = [
    { k: 'track', n: 'コースと走るラインを作る', jobs: track.length || track2.length ? 1 : 0, par: 1 },
    { k: 'lat', n: 'タイヤが横にどこまで耐えるか調べる', jobs: lat.length, par: MAXW },
    { k: 'combo', n: '曲がりながらの加速とブレーキの限界を調べる', jobs: combo.length, par: MAXW },
    ...steps.map(s => ({ ...s, jobs: 1, par: 1 })),
  ].filter(g => g.jobs);
  for (const g of G) g.done = g.sum = g.at = g.end = g.part = 0;
  const t0 = performance.now();
  // 残り時間 [ms]。始まった段は実測、まだの段は目安（前に測った値）で見積もる
  const left = () => { const now = performance.now(); let s = 0; for (const g of G) { if (g.end) continue; const par = noWorker ? 1 : Math.min(g.par, g.jobs), n = g.jobs - g.done, all = g.done >= 8 ? (now - g.at) / g.done * n : (g.sum + cost(g.k) * 4) / (g.done + 4) * n / par; if (g.part > .02) { s += (now - g.at) / g.part * (1 - g.part); continue; } s += g.jobs === 1 && g.at ? Math.max(all - (now - g.at), all * .08) : all; } return s; };
  let frac = 0; const show = () => { const l = left(), el = performance.now() - t0; frac = Math.max(frac, Math.min(.99, el / (el + l))); view.prog(frac, l / 1000, G.some(g => g.at && !g.end && g.jobs === 1 && !g.part && performance.now() - g.at > cost(g.k) * 1.6)); };
  const by = k => G.find(g => g.k === k), idx = g => G.indexOf(g);
  const on = g => { if (g && !g.at) { g.at = performance.now(); view.row(idx(g), 'on', g.jobs > 1 ? `0／${g.jobs}` : ''); show(); } };
  const off = g => { if (g && !g.end) { g.end = performance.now(); g.done = g.jobs; view.row(idx(g), 'ok', ((g.end - g.at) / 1000).toFixed(1) + ' 秒'); show(); } };
  const each = (j, ms) => { learn(j.k, ms); const g = by(j.k); if (!g) return; g.done++; g.sum += ms; if (g.jobs > 1) view.row(idx(g), 'on', `${g.done}／${g.jobs}`); if (g.done >= g.jobs) off(g); else show(); };
  view.open(G.map(g => g.n)); show();
  const tick = setInterval(show, 250);
  try {
    await paint();
    // コース（1本）と横の限界を同時に。曲がりながらの試験は横の限界を使うので、そのあと
    on(by('track')); on(by('lat'));
    await runJobs([...track, ...lat], (j, ms) => j.k === 'track' ? (learn('track', ms), track2.length || off(by('track'))) : each(j, ms), sig);
    if (track2.length) { await runJobs(plan(cars[1].S, spec).track, (j, ms) => learn('track', ms), sig); off(by('track')); }
    if (combo.length) { on(by('combo')); for (const j of combo) j.lat = latShare(j.S); await runJobs(combo, each, sig); }
    for (const s of steps) { const g = G.find(x => x.f === s.f); on(g); await paint(); sig.check(); const t = performance.now(); await s.f({ prog: f => { g.part = f; }, check: () => sig.check() }); learn(s.k, performance.now() - t); off(g); await paint(); }
    clearPre(); save(); view.prog(1, 0); return true;
  } catch (e) { if (e instanceof Cancelled || sig.off) return false; throw e; }
  finally { clearInterval(tick); running = null; view.close(); }
}
