// 2つの走りの差を、コース図に色で出す（2027-01-01）。計算は変えない。記録（時刻・位置・速さ）をコースの中心線に写して、同じ場所どうしをくらべるだけ。
//  trace：{ name, lap, track, i0, t[], v[], o[] }。i はコースの点の番号（i0 から）、t は計測の始まりからの時刻 [s]、v は速さ [km/h]、o は中心線からのずれ [m]（法線 NX・NY の向き）。走っていない所は null
import { COURSES, getTrack, nearest } from './track.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const CA = '#3b7dd8', CB = '#e07b00';
const sg = (x, n) => (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toFixed(n);
export const trackId = spec => COURSES.find(c => c.id === spec?.course)?.track || null;

/** pts：[t, x, y, v km/h] の列（計測区間。周回コースは少し前から始まっていてもよい）→ コースの点ごとの値 */
export function project(track, pts) {
  const T = getTrack(track), N = T.N, L = N * T.ds, i0 = T.open ? T.startI : 0, n = T.open ? T.finishI - T.startI : N, Q = [];
  let h = -1, turn = 0, last = null, smax = -1e9;
  for (const [t, x, y, v] of pts) {
    h = nearest(T, x, y, h, 15); const dx = x - T.X[h], dy = y - T.Y[h], nx = T.NX[h], ny = T.NY[h];
    const a = T.open ? Math.max(0, h - 1) : (h - 1 + N) % N, b = T.open ? Math.min(N - 1, h + 1) : (h + 1) % N, tx = T.X[b] - T.X[a], ty = T.Y[b] - T.Y[a], q = Math.hypot(tx, ty) || 1;
    let s = h * T.ds + Math.max(-T.ds, Math.min(T.ds, (dx * tx + dy * ty) / q));
    if (!T.open) { if (last == null) { if (s > L / 2) turn = -1; } else if (s - last < -L / 2) turn++; else if (s - last > L / 2) turn--; last = s; s += turn * L; }
    if (s > smax + .01) { smax = s; Q.push([s, t, v, dx * nx + dy * ny]); }
  }
  if (Q.length < 2) throw new Error('計測区間の記録がありません');
  const base = T.open ? i0 * T.ds : Math.max(0, Math.floor((smax + 20) / L) - 1) * L;   // 何周も走った記録は、最後の1周
  const at = (s, k) => { const a = Q[k - 1], b = Q[k], f = (s - a[0]) / (b[0] - a[0]); return [1, 2, 3].map(j => a[j] + (b[j] - a[j]) * f); }, t = [], v = [], o = [];
  for (let i = 0, k = 1; i <= n; i++) {
    const s = base + i * T.ds; while (k < Q.length - 1 && Q[k][0] < s) k++;
    const r = s < Q[0][0] - 20 || s > smax + 20 ? null : at(s, k); t.push(r && r[0]); v.push(r && r[1]); o.push(r && r[2]);
  }
  const t0 = t.find(x => x != null) ?? 0, r = (A, d) => A.map(x => x == null ? null : +x.toFixed(d));
  return { track, i0, t: r(t.map(x => x == null ? null : x - t0), 3), v: r(v, 1), o: r(o, 2), full: t[0] != null && t[n] != null };
}
/** ブラウザ版の走行オブジェクト（再生中の PC の記録も同じ形） */
export function fromRun(R, name) {
  const p = project(trackId(R.spec), R.log.filter(r => r.meas).map(r => [r.t, r.x, r.y, r.v]));
  return { name, lap: p.full ? p.t.at(-1) : null, ...p };
}
/** PC の結果の記録 */
export function fromResult(r, name) {
  const C = Object.fromEntries(r.result.cols.map((c, i) => [c, i])), A = r.result.rows, t1 = A.at(-1)[0], lap = r.result.lap, L = lap ? A.filter(q => q[0] >= t1 - lap - .3) : A, k = Math.max(1, Math.round(L.length / 3000));
  const p = project(trackId(r.job.spec), L.filter((_, i) => i % k === 0 || i === L.length - 1).map(q => [q[0], q[C.x], q[C.y], Math.hypot(q[C.u], q[C.vv]) * 3.6]));
  return { name, lap: lap ?? null, ...p };
}

/** 同じ場所どうしの差。d：ここまでのタイム差 A−B [s]（＋なら A が遅い）、dv：速さの差 A−B [km/h]、secs：区間ごとのタイム差 */
export function compare(A, B) {
  if (A.track !== B.track) throw new Error('コースが違うので、くらべられません');
  const T = getTrack(A.track), ok = A.t.map((t, i) => t != null && B.t[i] != null), a = ok.indexOf(true), b = ok.lastIndexOf(true); if (b - a < 5) throw new Error('重なる区間がありません');
  const d = A.t.map((t, i) => ok[i] ? (t - A.t[a]) - (B.t[i] - B.t[a]) : null), dv = A.v.map((v, i) => ok[i] ? v - B.v[i] : null), lim = s => Math.min(b, Math.max(a, Math.round(s / T.ds)));
  const secs = (T.secs || [{ n: 'コース全体', s0: 0, s1: (A.t.length - 1) * T.ds }]).map(q => { const i = lim(q.s0), j = lim(q.s1); return { n: q.n, i, j, d: d[j] - d[i] }; }).filter(q => q.j - q.i > 2);
  return { T, a, b, d, dv, secs, total: d[b] };
}

export const CSS = `.dfM{width:100%;max-height:58vh;display:block;touch-action:pan-y;cursor:crosshair}.dfM path,.dfM line{vector-effect:non-scaling-stroke;fill:none;stroke-linecap:round;stroke-linejoin:round}#pcDlg .dfM text{font-weight:700;fill:var(--ink,currentColor)}.dfM .no{cursor:pointer}
.dfV{font-size:17px;font-weight:700;margin:10px 0 2px}.dfT{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.dfT .on{outline:2px solid var(--mintInk)}.dfK{display:flex;gap:4px 14px;flex-wrap:wrap;font-size:12px;align-items:center}.dfK i{display:inline-block;width:18px;height:6px;border-radius:3px;margin-right:5px;vertical-align:middle}
.dfC{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center;font-size:12px;margin:4px 0}.dfC b{display:block;font-size:17px}#pcDlg input.dfS{width:100%;height:32px;margin:0}
.dfR{display:grid;grid-template-columns:22px minmax(80px,1fr) 1.2fr 74px;gap:8px;align-items:center;width:100%;min-height:38px;border:0;border-top:1px solid var(--line);background:none;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer;padding:4px 0}.dfR u{position:relative;height:10px;background:linear-gradient(var(--line),var(--line)) center/1px 100% no-repeat}.dfR u i{position:absolute;top:0;height:100%;border-radius:3px}.dfR b{text-align:right}`;

/** コース図・区間の表・グラフを box に描く。chart：pcview.js の折れ線 */
export function render(box, A, B, chart) {
  const D = compare(A, B), { T, a, b, d, dv, secs } = D, N = T.N, id = i => T.open ? Math.min(N - 1, A.i0 + i) : i % N;
  const P = (i, o = 0) => { const k = id(i); return [T.X[k] + T.NX[k] * o, -(T.Y[k] + T.NY[k] * o)]; }, path = (i, j, o = () => 0, st = 1) => { let s = ''; for (let k = i; k <= j; k += st) { const p = P(k, o(k)); s += (s ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2); } const p = P(j, o(j)); return s + 'L' + p[0].toFixed(2) + ' ' + p[1].toFixed(2); };
  const sorted = dv.filter(x => x != null).map(Math.abs).sort((x, y) => x - y), top = Math.max(3, Math.ceil(sorted[Math.floor(sorted.length * .97)])), dm = Math.max(.02, ...secs.map(q => Math.abs(q.d)));
  let mode = 'v', zoom = null, cur = a; const who = x => x < 0 ? 'この走り' : '相手';
  // 色：青＝この走り（A）が速い、オレンジ＝相手（B）が速い。濃いほど差が大きい。ほぼ同じは灰色
  const level = i => { const q = mode === 'v' ? dv[i] / top : -(secs.find(s => i >= s.i && i < s.j)?.d ?? 0) / dm, m = Math.abs(q); return (m < .12 ? 0 : m < .4 ? 1 : m < .75 ? 2 : 3) * Math.sign(q); };
  const col = q => q > 0 ? CA : q < 0 ? CB : 'var(--mute)', op = q => [.35, .45, .75, 1][Math.abs(q)];
  box.innerHTML = `<p class="dfV">${Math.abs(D.total) < .005 ? '同じタイムです' : `${who(D.total)}のほうが <span class="num">${Math.abs(D.total).toFixed(2)} 秒</span> 速い`}</p>
   <div class="dfK"><span><i style="background:${CA}"></i>この走り：${esc(A.name)}${A.lap ? `（${A.lap.toFixed(2)} 秒）` : ''}</span><span><i style="background:${CB}"></i>相手：${esc(B.name)}${B.lap ? `（${B.lap.toFixed(2)} 秒）` : ''}</span></div>${A.full && B.full ? '' : '<p class="msg">どちらかが途中までの記録なので、両方が走った所だけをくらべています。</p>'}
   <div class="dfT"><button class="btn" data-m="v">速さの差</button><button class="btn" data-m="t">区間のタイム差</button><button class="btn" data-m="all" hidden>← コース全体</button></div>
   <svg class="dfM" role="img" aria-label="コース図。青はこの走り、オレンジは相手が速い所"></svg><div class="dfK" data-leg></div>
   <input class="dfS" type="range" step="1" aria-label="見る場所"><div class="dfC"></div>
   <h4>区間ごとのタイム差（押すと、その場所を拡大）</h4><div>${secs.map((q, k) => { const w = Math.abs(q.d) / dm * 50; return `<button class="dfR" data-s="${k}"><span>${k + 1}</span><span>${esc(q.n)}</span><u><i style="background:${q.d < 0 ? CA : CB};width:${w}%;${q.d < 0 ? `right:50%` : `left:50%`}"></i></u><b class="num">${sg(q.d, 2)} 秒</b></button>`; }).join('')}</div>
   <p class="msg">−（青）はこの走りが速く、＋（オレンジ）は遅い区間です。</p><div data-ch></div>`;
  const $ = s => box.querySelector(s), svg = $('.dfM'), sl = $('.dfS');
  const k = Math.max(1, Math.ceil((b - a) / 400)), X = [], ya = [], yb = [], yd = []; for (let i = a; i <= b; i += k) { X.push(i * T.ds); ya.push(A.v[i]); yb.push(B.v[i]); yd.push(d[i]); }
  $('[data-ch]').innerHTML = chart({ title: '速さ', yl: 'km/h', xl: '距離 [m]', x: X, ys: [['この走り', ya], ['相手', yb]], col: [CA, CB] }) + chart({ title: 'ここまでのタイム差（下がると、この走りが速い）', yl: '秒', xl: '距離 [m]', x: X, ys: [['この走り − 相手', yd]], col: ['var(--mute)'] });
  let u = 1;   // 図の1画素の長さ [m]
  function draw() {
    const z = zoom == null ? null : secs[zoom], i0 = z ? z.i : a, i1 = z ? z.j : b; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (let i = i0; i <= i1; i++) { const p = P(i); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const w = Math.max(x1 - x0, y1 - y0, 40), m = z ? 14 : w * .07; x0 -= m; y0 -= m; x1 += m; y1 += m; svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
    const W = box.clientWidth || 340; u = Math.max((x1 - x0) / W, (y1 - y0) / (innerHeight * .58)); svg.style.aspectRatio = `${x1 - x0}/${y1 - y0}`;
    let g = '';
    if (z) { const hw = k => T.HWa[id(k)]; g = `<path d="${path(i0, i1, k => hw(k))}" stroke="var(--mute)" stroke-width="1.5"/><path d="${path(i0, i1, k => -hw(k))}" stroke="var(--mute)" stroke-width="1.5"/><path d="${path(i0, i1, k => B.o[k] ?? 0)}" stroke="${CB}" stroke-width="3"/><path d="${path(i0, i1, k => A.o[k] ?? 0)}" stroke="${CA}" stroke-width="3"/>`; }
    else {
      g = `<path d="${path(a, b, undefined, 2)}" stroke="var(--line)" stroke-width="12"/>`;
      for (let i = a; i < b;) { const q = level(i); let j = i + 1; while (j < b && level(j) === q) j++; g += `<path d="${path(i, j)}" stroke="${col(q)}" stroke-opacity="${op(q)}" stroke-width="8" style="stroke-linecap:butt"/>`; i = j; }
      if (!T.open) { const h = 9 * u, p = P(0, h), q = P(0, -h); g += `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="var(--ink,currentColor)" stroke-width="3"/>`; }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; secs.forEach((q, n) => { const i = Math.round((q.i + q.j) / 2), o = 19 * u, p1 = P(i, o), p2 = P(i, -o), p = Math.hypot(p1[0] - cx, p1[1] - cy) > Math.hypot(p2[0] - cx, p2[1] - cy) ? p1 : p2; g += `<g class="no" data-s="${n}"><circle cx="${p[0]}" cy="${p[1]}" r="${13 * u}" fill="transparent"/><text x="${p[0]}" y="${p[1] + 4.5 * u}" text-anchor="middle" style="font-size:${13 * u}px">${n + 1}</text></g>`; });
    }
    svg.innerHTML = g + '<g data-cur></g>'; sl.min = i0; sl.max = i1; cur = Math.min(i1, Math.max(i0, cur)); sl.value = cur;
    box.querySelectorAll('[data-m]').forEach(e => e.classList.toggle('on', e.dataset.m === mode && !z)); $('[data-m=all]').hidden = !z;
    const sw = (c, o, t) => `<span><i style="background:${c};opacity:${o}"></i>${t}</span>`;
    $('[data-leg]').innerHTML = z ? `<b>${zoom + 1} ${esc(z.n)}</b>${sw(CA, 1, 'この走りのライン')}${sw(CB, 1, '相手のライン')}<span>灰色の線は道の端</span>` : sw(CA, 1, 'この走りが速い') + sw('var(--mute)', .35, 'ほぼ同じ') + sw(CB, 1, '相手が速い') + `<span>濃いほど差が大きい（一番濃い所は ${mode === 'v' ? `${(top * .75).toFixed(0)} km/h 以上` : `${(dm * .75).toFixed(2)} 秒以上`}）</span>`;
    mark();
  }
  function mark() {
    const pa = P(cur, zoom != null ? A.o[cur] ?? 0 : 0), pb = P(cur, B.o[cur] ?? 0), dot = (p, c, r) => `<circle cx="${p[0]}" cy="${p[1]}" r="${r * u}" fill="${c}" stroke="#fff" stroke-width="${2 * u}"/>`;
    svg.querySelector('[data-cur]').innerHTML = zoom != null ? dot(pb, CB, 6) + dot(pa, CA, 6) : dot(pa, '#111', 7);
    const q = secs.find(s => cur >= s.i && cur < s.j), dx = d[cur];
    $('.dfC').innerHTML = `<span style="color:${CA}">この走り<b class="num">${A.v[cur]?.toFixed(0) ?? '—'} km/h</b></span><span style="color:${CB}">相手<b class="num">${B.v[cur]?.toFixed(0) ?? '—'} km/h</b></span><span>ここまでの差<b class="num">${dx == null ? '—' : sg(dx, 2)} 秒</b></span><span style="grid-column:1/-1">${esc(q?.n || '')}（スタートから ${(cur * T.ds).toFixed(0)} m）</span>`;
  }
  const go = n => { zoom = n; if (n != null) cur = Math.round((secs[n].i + secs[n].j) / 2); draw(); };
  sl.oninput = () => { cur = +sl.value; mark(); };
  box.onclick = e => {
    const m = e.target.closest('[data-m]'), s = e.target.closest('[data-s]');
    if (m) { if (m.dataset.m !== 'all') mode = m.dataset.m; return go(null); }
    if (s) { go(+s.dataset.s); if (s.matches('.dfR')) svg.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    if (e.target.closest('.dfM')) { const M = svg.getScreenCTM(); if (!M) return; const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(M.inverse()); let bi = cur, bd = 1e18; for (let i = +sl.min; i <= +sl.max; i++) { const q = P(i), r = (q[0] - p.x) ** 2 + (q[1] - p.y) ** 2; if (r < bd) { bd = r; bi = i; } } cur = bi; sl.value = cur; mark(); }
  };
  draw(); return D;
}
