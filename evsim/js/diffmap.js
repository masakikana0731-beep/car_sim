// 2つの走りの差を、コース図に色で出す（2027-01-01）。計算は変えない。記録（時刻・位置・速さ）をコースの中心線に写して、同じ場所どうしをくらべるだけ。
//  trace：{ name, lap, track, i0, t[], v[], o[], b[], a[] }。i はコースの点の番号（i0 から）、t は計測の始まりからの時刻 [s]、v は速さ [km/h]、o は中心線からのずれ [m]（法線 NX・NY の向き）、b・a はブレーキとアクセル（0〜1）。走っていない所は null
import { COURSES, getTrack, nearest } from './track.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const CA = '#3b7dd8', CB = '#e07b00';   // 速くなった・遅くなった
const sg = (x, n) => (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toFixed(n);
export const trackId = spec => COURSES.find(c => c.id === spec?.course)?.track || null;

/** pts：[t, x, y, v km/h, ブレーキ, アクセル] の列（計測区間。周回コースは少し前から始まっていてもよい）→ コースの点ごとの値 */
export function project(track, pts) {
  const T = getTrack(track), N = T.N, L = N * T.ds, i0 = T.open ? T.startI : 0, n = T.open ? T.finishI - T.startI : N, Q = [];
  let h = -1, turn = 0, last = null, smax = -1e9;
  for (const [t, x, y, v, br, ac] of pts) {
    h = nearest(T, x, y, h, 15); const dx = x - T.X[h], dy = y - T.Y[h], nx = T.NX[h], ny = T.NY[h];
    const a = T.open ? Math.max(0, h - 1) : (h - 1 + N) % N, b = T.open ? Math.min(N - 1, h + 1) : (h + 1) % N, tx = T.X[b] - T.X[a], ty = T.Y[b] - T.Y[a], q = Math.hypot(tx, ty) || 1;
    let s = h * T.ds + Math.max(-T.ds, Math.min(T.ds, (dx * tx + dy * ty) / q));
    if (!T.open) { if (last == null) { if (s > L / 2) turn = -1; } else if (s - last < -L / 2) turn++; else if (s - last > L / 2) turn--; last = s; s += turn * L; }
    if (s > smax + .01) { smax = s; Q.push([s, t, v, dx * nx + dy * ny, br, ac]); }
  }
  if (Q.length < 2) throw new Error('計測区間の記録がありません');
  const base = T.open ? i0 * T.ds : Math.max(0, Math.floor((smax + 20) / L) - 1) * L;   // 何周も走った記録は、最後の1周
  const at = (s, k) => { const a = Q[k - 1], b = Q[k], f = (s - a[0]) / (b[0] - a[0]); return [1, 2, 3, 4, 5].map(j => a[j] + (b[j] - a[j]) * f); }, t = [], v = [], o = [], b = [], a = [];
  for (let i = 0, k = 1; i <= n; i++) {
    const s = base + i * T.ds; while (k < Q.length - 1 && Q[k][0] < s) k++;
    const r = s < Q[0][0] - 20 || s > smax + 20 ? null : at(s, k); t.push(r && r[0]); v.push(r && r[1]); o.push(r && r[2]); b.push(r && r[3]); a.push(r && r[4]);
  }
  const t0 = t.find(x => x != null) ?? 0, r = (A, d) => A.map(x => x == null ? null : +x.toFixed(d));
  return { track, i0, t: r(t.map(x => x == null ? null : x - t0), 3), v: r(v, 1), o: r(o, 2), b: r(b, 2), a: r(a, 2), full: t[0] != null && t[n] != null };
}
/** ブラウザ版の走行オブジェクト（再生中の PC の記録も同じ形） */
export function fromRun(R, name) {
  const p = project(trackId(R.spec), R.log.filter(r => r.meas).map(r => [r.t, r.x, r.y, r.v, r.brk, r.thr]));
  return { name, lap: p.full ? p.t.at(-1) : null, ...p };
}
/** PC の結果の記録 */
export function fromResult(r, name) {
  const C = Object.fromEntries(r.result.cols.map((c, i) => [c, i])), A = r.result.rows, t1 = A.at(-1)[0], lap = r.result.lap, L = lap ? A.filter(q => q[0] >= t1 - lap - .3) : A, k = Math.max(1, Math.round(L.length / 3000));
  const p = project(trackId(r.job.spec), L.filter((_, i) => i % k === 0 || i === L.length - 1).map(q => [q[0], q[C.x], q[C.y], Math.hypot(q[C.u], q[C.vv]) * 3.6, Math.max(0, q[C.brk]), q[C.thr]]));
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

const num = x => typeof x === 'number' ? +x.toFixed(3) : x, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 2つの走りで変えたもの：[名前, 基準, 今回] の列。x：{ how, car, S, spec }。VF は画面の入力欄の一覧（名前と単位）、N は選択肢の名前 */
export function changes(A, B, VF, N = {}) {
  const L = [], add = (n, b, a, u = '') => same(a, b) || L.push([n, `${num(b) ?? '—'}`, `${num(a) ?? '—'}${u && u !== '-' && u !== '0-1' ? ' ' + u : ''}`]), P = A.spec || {}, Q = B.spec || {};
  add('計算のしかた', B.how, A.how);
  const nm = (k, v) => N[k]?.[v] ?? v; for (const [k, n, u, d] of [['course', '走り方'], ['style', '曲がり方の味つけ', '', 'std'], ['road', '路面', '', 'dry'], ['rough', '路面の凹凸', '', 'iso'], ['driver', '運転', '', 'mpc'], ['airT', '気温', '℃', 25], ['wind', '風', 'm/s', 0]]) add(n, nm(k, Q[k] ?? d), nm(k, P[k] ?? d), u);
  const a = A.S, b = B.S; if (!a || !b) return L;
  if (a.cls !== b.cls) { add('車', B.car || b.cls, A.car || a.cls); return L; }   // 車が違えば、値は全部違う
  const names = new Map(VF.flatMap(g => g[1]).map(f => [f[0], f])); let more = 0;
  for (const k of new Set([...Object.keys(b.veh), ...Object.keys(a.veh)])) { if (k === 'airT' || k === 'wind' || same(a.veh[k], b.veh[k])) continue; const f = names.get(k); if (f && typeof (a.veh[k] ?? b.veh[k]) !== 'object') add(f[1], b.veh[k], a.veh[k], f[2]); else more++; }
  add('最終減速比', b.ice?.final, a.ice?.final); if (!same({ ...a.ice, final: 0 }, { ...b.ice, final: 0 })) more++;
  const key = c => c.id + c.name, ca = new Map((a.comps || []).map(c => [key(c), c])), cb = new Map((b.comps || []).map(c => [key(c), c]));
  for (const [k, c] of cb) { const d = ca.get(k); if (!d) { L.push([`部品 ${c.name}`, 'あり', '外した']); continue; } const q = ['x', 'y', 'z'].filter(e => Math.abs(c[e] - d[e]) > .5); if (q.length) L.push([`部品 ${c.name} の位置`, q.map(e => `${e.toUpperCase()} ${Math.round(c[e])}`).join('・'), q.map(e => `${e.toUpperCase()} ${Math.round(d[e])}`).join('・') + ' mm']); add(`部品 ${c.name} の重さ`, c.m, d.m, 'kg'); if (c.vis !== d.vis) add(`部品 ${c.name}`, c.vis ? 'あり' : 'なし', d.vis ? 'あり' : 'なし'); }
  for (const [k, c] of ca) if (!cb.has(k)) L.push([`部品 ${c.name}`, 'なし', '足した']);
  if (more) L.push([`ほかの設定 ${more} 項目`, '', '変更あり']); return L;
}

/** 区間 q で、今回の走りが基準からどう変わったか（大きい順の文）。how：アクセルの意味が同じ計算どうしなら true */
export function facts(D, A, B, q, how) {
  const ds = D.T.ds, R = [], look = W => {
    let m = q.i; for (let i = q.i; i <= q.j; i++) if (W.v[i] < W.v[m]) m = i; let x = q.i; for (let i = q.i; i <= q.j; i++) if (W.v[i] > W.v[x]) x = i;
    let b = null, best = 0; for (let i = Math.max(D.a, q.i - Math.round(120 / ds)), s = -1; i <= m + 1; i++) { const on = i <= m && W.b?.[i] > .1; if (on && s < 0) s = i; if (!on && s >= 0) { if (i - s > best) { best = i - s; b = s; } s = -1; } }   // いちばん長く踏んだブレーキの始まり
    let g = null; if (m < q.j - 2) for (let i = m; i <= q.j; i++) if (W.a?.[i] > .9) { g = i; break; } return { lo: W.v[m], hi: W.v[x], m, b: best * ds >= 8 ? b : null, g, end: W.v[q.j] };
  }, a = look(A), b = look(B), put = (w, t) => w >= 1 && R.push([w, t]), d0 = x => x.toFixed(0);
  const corner = Math.min(a.lo, b.lo) < Math.max(a.hi, b.hi) * .8;
  if (corner) put(Math.abs(a.lo - b.lo) / 1, `一番遅い所の速さ ${d0(b.lo)} → <b>${d0(a.lo)} km/h</b>`);
  if (a.b != null && b.b != null && Math.abs(a.b - b.b) * ds < 80) { const m = (a.b - b.b) * ds; put(Math.abs(m) / 4, `ブレーキの開始が <b>${d0(Math.abs(m))} m ${m > 0 ? '奥' : '手前'}</b>`); }
  if (how && a.g != null && b.g != null && Math.abs(a.g - b.g) * ds < 120) { const m = (a.g - b.g) * ds; put(Math.abs(m) / 5, `全開にする所が <b>${d0(Math.abs(m))} m ${m < 0 ? '手前' : '奥'}</b>`); }
  put(Math.abs(a.hi - b.hi) / 2, `一番速い所の速さ ${d0(b.hi)} → <b>${d0(a.hi)} km/h</b>`);
  return { a, b, L: R.sort((x, y) => y[0] - x[0]).slice(0, 3).map(x => x[1]) };
}

export const CSS = `.dfM{width:100%;max-height:52vh;display:block;touch-action:pan-y}.dfM path,.dfM line{vector-effect:non-scaling-stroke;fill:none;stroke-linecap:round;stroke-linejoin:round}#pcDlg .dfM text{font-weight:700;fill:var(--ink,currentColor)}.dfM .no{cursor:pointer}
#pcDlg .dfB{margin:18px 0 6px;font-size:15px}.dfV{font-size:22px;font-weight:700;margin:14px 0 0}.dfU{color:${CA}}.dfD{color:${CB}}.dfK{display:flex;gap:4px 14px;flex-wrap:wrap;font-size:12px;align-items:center}.dfK i{display:inline-block;width:18px;height:6px;border-radius:3px;margin-right:5px;vertical-align:middle}
.dfH{display:grid;grid-template-columns:minmax(90px,auto) 1fr;gap:6px 12px;font-size:14px;border:1px solid var(--line);border-radius:10px;padding:10px 12px}.dfH span{color:var(--mute)}.dfH s{text-decoration:none;color:var(--mute)}
.dfP{display:grid;grid-template-columns:28px 1fr auto;gap:2px 8px;width:100%;text-align:left;border:1px solid var(--line);border-radius:10px;background:none;color:inherit;font:inherit;padding:10px 12px;margin:0 0 8px;cursor:pointer}.dfP>i{font-style:normal;font-weight:700;width:22px;height:22px;border-radius:50%;background:var(--ink,#111);color:var(--panel,#fff);display:grid;place-items:center;font-size:13px}.dfP>b{font-size:15px}.dfP ul{grid-column:2/-1;margin:4px 0 0;padding-left:18px;font-size:13px}.dfP small{grid-column:2/-1}
.dfC{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center;font-size:12px;margin:4px 0}.dfC b{display:block;font-size:17px}#pcDlg input.dfS{width:100%;height:32px;margin:0}
.dfR{display:grid;grid-template-columns:minmax(80px,1fr) 1.2fr 74px;gap:8px;align-items:center;width:100%;min-height:38px;border:0;border-top:1px solid var(--line);background:none;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer;padding:4px 0}.dfR u{position:relative;height:10px;background:linear-gradient(var(--line),var(--line)) center/1px 100% no-repeat}.dfR u i{position:absolute;top:0;height:100%;border-radius:3px}.dfR b{text-align:right}`;

/** 差の画面を box に描く。A＝今回、B＝基準。ch：変えたもの（changes の結果）、chart：pcview.js の折れ線 */
export function render(box, A, B, ch, chart) {
  const D = compare(A, B), { T, a, b, d, secs } = D, N = T.N, id = i => T.open ? Math.min(N - 1, A.i0 + i) : i % N, how = A.how === B.how;
  const P = (i, o = 0) => { const k = id(i); return [T.X[k] + T.NX[k] * o, -(T.Y[k] + T.NY[k] * o)]; }, path = (i, j, o = () => 0) => { let s = ''; for (let k = i; k <= j; k++) { const p = P(k, o(k)); s += (s ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2); } return s; };
  const dm = Math.max(.05, ...secs.map(q => Math.abs(q.d))), cls = x => x < 0 ? 'dfU' : 'dfD', word = x => `${Math.abs(x).toFixed(2)} 秒 ${x < 0 ? '速い' : '遅い'}`, LA = 'var(--ink,currentColor)', LB = 'var(--mute)';
  const top = secs.map((q, n) => ({ ...q, n })).filter(q => Math.abs(q.d) >= Math.max(.02, dm * .25)).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 3);
  let zoom = null, cur = a;
  const place = (q, k) => { const f = facts(D, A, B, q, how); return `<button class="dfP" data-s="${q.n}"><i>${k + 1}</i><b>${esc(q.nm ?? secs[q.n].n)}</b><b class="num ${cls(q.d)}">${word(q.d)}</b>${f.L.length ? `<ul>${f.L.map(x => `<li>${x}</li>`).join('')}</ul>` : '<small>区間の全体で、少しずつ差がついています</small>'}</button>`; };
  const shown = ch.slice(0, 6), rest = ch.slice(6), row = c => `<span>${esc(c[0])}</span><b><s>${esc(c[1])}${c[1] ? ' → ' : ''}</s>${esc(c[2])}</b>`;
  box.innerHTML = `<p class="dfV">${Math.abs(D.total) < .005 ? '同じタイムです' : `今回のほうが <span class="num ${cls(D.total)}">${word(D.total)}</span>`}</p><p class="msg num" style="margin-top:2px">${A.lap && B.lap ? `基準 ${B.lap.toFixed(2)} 秒 → 今回 ${A.lap.toFixed(2)} 秒` : '途中までの記録なので、両方が走った所だけをくらべています'}</p>
   <h4 class="dfB">変えたもの</h4>${ch.length ? `<div class="dfH">${shown.map(row).join('')}</div>${rest.length ? `<details><summary>ほか ${rest.length} 項目</summary><div class="dfH">${rest.map(row).join('')}</div></details>` : ''}` : `<p class="msg">${A.S && B.S ? '車も設定も同じです。' : '設定の記録がない走りなので、分かりません。'}</p>`}
   <h4 class="dfB">どこで差がついたか</h4><div class="dfK" data-leg style="scroll-margin-top:64px"></div><svg class="dfM" role="img" aria-label="コース図。青は今回が速くなった区間、オレンジは遅くなった区間"></svg><div data-z hidden><input class="dfS" type="range" step="1" aria-label="見る場所"><div class="dfC"></div><button class="btn" data-all>← コース全体に戻る</button></div>
   <h4 class="dfB">差が大きい所${top.length ? '（押すと拡大）' : ''}</h4>${top.map(place).join('') || '<p class="msg">はっきり差がついた区間はありません。</p>'}
   <details><summary>くわしく見る（全部の区間とグラフ）</summary>${secs.map((q, k) => { const w = Math.abs(q.d) / dm * 50; return `<button class="dfR" data-s="${k}"><span>${esc(q.n)}</span><u><i style="background:${q.d < 0 ? CA : CB};width:${w}%;${q.d < 0 ? 'right:50%' : 'left:50%'}"></i></u><b class="num">${sg(q.d, 2)} 秒</b></button>`; }).join('')}<p class="msg">−（青）は今回が速く、＋（オレンジ）は遅い区間です。</p><div data-ch></div></details>`;
  const $ = s => box.querySelector(s), svg = $('.dfM'), sl = $('.dfS');
  const k = Math.max(1, Math.ceil((b - a) / 400)), X = [], ya = [], yb = [], yd = []; for (let i = a; i <= b; i += k) { X.push(i * T.ds); ya.push(A.v[i]); yb.push(B.v[i]); yd.push(d[i]); }
  $('[data-ch]').innerHTML = chart({ title: '速さ', yl: 'km/h', xl: '距離 [m]', x: X, ys: [['基準', yb], ['今回', ya]], col: ['#9aa3ad', 'var(--mintInk)'] }) + chart({ title: 'ここまでのタイム差（下がると、今回が速い）', yl: '秒', xl: '距離 [m]', x: X, ys: [['今回 − 基準', yd]], col: ['var(--mintInk)'] });
  let u = 1;   // 図の1画素の長さ [m]
  const sw = (c, o, t) => `<span><i style="background:${c};opacity:${o}"></i>${t}</span>`;
  function draw() {
    const z = zoom == null ? null : secs[zoom], i0 = z ? z.i : a, i1 = z ? z.j : b; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (let i = i0; i <= i1; i++) { const p = P(i); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const w = Math.max(x1 - x0, y1 - y0, 40), m = z ? 14 : w * .09; x0 -= m; y0 -= m; x1 += m; y1 += m; svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
    u = Math.max((x1 - x0) / (box.clientWidth || 340), (y1 - y0) / (innerHeight * .52)); svg.style.aspectRatio = `${x1 - x0}/${y1 - y0}`; let g = '';
    if (z) {
      const hw = k => T.HWa[id(k)], f = facts(D, A, B, z, how), tick = (i, o, c, w) => { if (i == null || i < i0) return ''; const h = 11 * u, p = P(i, o - h), q = P(i, o + h); return `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="${c}" stroke-width="${w}"/>`; };
      g = `<path d="${path(i0, i1, hw)}" stroke="var(--mute)" stroke-opacity=".55" stroke-width="1.5"/><path d="${path(i0, i1, k => -hw(k))}" stroke="var(--mute)" stroke-opacity=".55" stroke-width="1.5"/><path d="${path(i0, i1, k => B.o[k] ?? 0)}" stroke="${LB}" stroke-width="2.5" stroke-dasharray="6 6"/><path d="${path(i0, i1, k => A.o[k] ?? 0)}" stroke="${LA}" stroke-width="3"/>${tick(f.b.b, B.o[f.b.b] ?? 0, LB, 4)}${tick(f.a.b, A.o[f.a.b] ?? 0, '#d33', 4)}`;
    } else {
      for (const q of secs) { const m = Math.abs(q.d) / dm; g += `<path d="${path(q.i, q.j)}" stroke="var(--line)" stroke-width="12"/><path d="${path(q.i, q.j)}" stroke="${m < .12 ? 'var(--mute)' : q.d < 0 ? CA : CB}" stroke-opacity="${m < .12 ? .35 : m < .4 ? .45 : m < .75 ? .75 : 1}" stroke-width="8" style="stroke-linecap:butt"/>`; }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; top.forEach((q, n) => { const i = Math.round((q.i + q.j) / 2), o = 24 * u, p1 = P(i, o), p2 = P(i, -o), p = Math.hypot(p1[0] - cx, p1[1] - cy) > Math.hypot(p2[0] - cx, p2[1] - cy) ? p1 : p2; g += `<g class="no" data-s="${q.n}"><circle cx="${p[0]}" cy="${p[1]}" r="${20 * u}" fill="transparent"/><circle cx="${p[0]}" cy="${p[1]}" r="${11 * u}" style="fill:var(--ink,#111)"/><text x="${p[0]}" y="${p[1] + 4.6 * u}" text-anchor="middle" style="font-size:${13 * u}px;fill:var(--panel,#fff)">${n + 1}</text></g>`; });
    }
    svg.innerHTML = g + '<g data-cur></g>'; $('[data-z]').hidden = !z;
    $('[data-leg]').innerHTML = z ? `<b>${esc(z.n)}</b>${sw(LA, 1, '今回のライン')}${sw(LB, .7, '基準のライン（点線）')}${sw('#d33', 1, 'ブレーキの開始（灰色は基準）')}` : sw(CA, 1, '今回が速い') + sw('var(--mute)', .35, 'ほぼ同じ') + sw(CB, 1, '今回が遅い') + '<span>濃いほど差が大きい</span>';
    if (z) { sl.min = i0; sl.max = i1; sl.value = cur; mark(); }
  }
  function mark() {
    const pa = P(cur, A.o[cur] ?? 0), pb = P(cur, B.o[cur] ?? 0), dot = (p, c, r) => `<circle cx="${p[0]}" cy="${p[1]}" r="${r * u}" style="fill:${c};stroke:var(--panel,#fff);stroke-width:${2 * u}"/>`; svg.querySelector('[data-cur]').innerHTML = dot(pb, LB, 6) + dot(pa, LA, 6);
    $('.dfC').innerHTML = `<span>基準<b class="num">${B.v[cur]?.toFixed(0) ?? '—'} km/h</b></span><span>今回<b class="num">${A.v[cur]?.toFixed(0) ?? '—'} km/h</b></span><span>区間に入ってからの差<b class="num">${d[cur] == null ? '—' : sg(d[cur] - d[secs[zoom].i], 2)} 秒</b></span>`;
  }
  const go = n => { zoom = n; if (n != null) { let m = secs[n].i; for (let i = m; i <= secs[n].j; i++) if (A.v[i] < A.v[m]) m = i; cur = m; } draw(); };   // 始めは一番遅い所を指す
  sl.oninput = () => { cur = +sl.value; mark(); };
  box.onclick = e => { if (e.target.closest('[data-all]')) return go(null); const s = e.target.closest('[data-s]'); if (s) { go(+s.dataset.s); if (s.tagName === 'BUTTON') $('[data-leg]').scrollIntoView({ block: 'start', behavior: 'smooth' }); } };
  draw(); return D;
}
