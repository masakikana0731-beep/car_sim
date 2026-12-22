#!/usr/bin/env node
// コース取得ツール（2026-12-11）：PC で動かして courses/<id>.json（evsim-course/1）を作る。
//  道の形：OpenStreetMap（Overpass API、© OpenStreetMap contributors, ODbL）
//  標高　：国土地理院 標高API（getelevation.php）
//  使い方：node tools/fetch_course.mjs <id>        … courses/sources.json の 1 件を取る
//          node tools/fetch_course.mjs --all       … 全部
//          node tools/fetch_course.mjs --list      … 一覧
//   オプション：--reverse（走る向きを逆に）、--overpass-file f.json（地図を手元のファイルから）、--no-elev（標高 0 で試す）、
//               --step 20（標高を取る間隔 m）、--wait 150（標高API の間隔 ms）、--endpoint URL（Overpass の別サーバー）
//  取った地図と標高は courses/.cache/ に残すので、やり直しは速い。できたら courses/<id>.svg（形と標高のグラフ）で形を確かめる。
//  必要：Node.js 18 以上（fetch が入っている版）。ほかのパッケージは使わない。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), CDIR = path.join(ROOT, 'courses'), CACHE = path.join(CDIR, '.cache');
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const GSI = 'https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php';
const R = 6378137, D = Math.PI / 180;
export const dist = (a, b) => { const x = (b.lon - a.lon) * D * R * Math.cos((a.lat + b.lat) / 2 * D), y = (b.lat - a.lat) * D * R; return Math.hypot(x, y); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 取得
async function overpass(q, endpoint) {
  for (let k = 0; k < 4; k++) {
    const r = await fetch(endpoint || OVERPASS, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'evsim-course-fetch/1' }, body: 'data=' + encodeURIComponent(q) });
    if (r.ok) return r.json();
    console.warn(`  Overpass ${r.status}、${5 * (k + 1)} 秒待ってやり直し`); await sleep(5000 * (k + 1));
  }
  throw new Error('Overpass から取れませんでした（混んでいるときは時間をおいて、または --endpoint で別サーバー）');
}
async function elevation(lat, lon) {
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(`${GSI}?lon=${lon.toFixed(7)}&lat=${lat.toFixed(7)}&outtype=JSON`, { headers: { 'User-Agent': 'evsim-course-fetch/1' } });
      if (r.ok) { const j = await r.json(); const z = Number(j.elevation); return Number.isFinite(z) ? { z, src: j.hsrc } : { z: NaN, src: '-' }; }
    } catch (e) { /* やり直し */ }
    await sleep(1000 * (k + 1));
  }
  return { z: NaN, src: 'error' };
}
const bboxStr = b => b.map(x => x.toFixed(6)).join(',');

// ---- 道のつながり（ノード id でつなぐ）
export function buildGraph(ways, { weight = () => 1 } = {}) {
  const pos = new Map(), adj = new Map(), uadj = new Map();
  const add = (m, a, e) => { if (!m.has(a)) m.set(a, []); m.get(a).push(e); };
  for (const w of ways) {
    const ns = w.nodes, g = w.geometry; if (!ns || !g || ns.length !== g.length) continue;
    const ow = w.tags?.oneway, fwd = ow !== '-1', bwd = !(ow === 'yes' || ow === '1' || ow === 'true' || w.tags?.junction === 'roundabout') || ow === '-1', k = weight(w);
    for (let i = 0; i < ns.length; i++) pos.set(ns[i], g[i]);
    for (let i = 0; i + 1 < ns.length; i++) {
      const a = ns[i], b = ns[i + 1], L = dist(g[i], g[i + 1]);
      if (fwd) add(adj, a, { to: b, L, c: L * k, way: w.id, f: 1 }); if (bwd) add(adj, b, { to: a, L, c: L * k, way: w.id, f: -1 });
      add(uadj, a, { to: b, L, c: L * k, way: w.id, f: 1 }); add(uadj, b, { to: a, L, c: L * k, way: w.id, f: -1 });
    }
  }
  return { pos, adj, uadj };
}
export function dijkstra(adj, src, dst = null) {
  const dd = new Map([[src, 0]]), prev = new Map(), done = new Set(), H = [[0, src]];
  const push = x => { H.push(x); let i = H.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p; } };
  const pop = () => { const t = H[0], l = H.pop(); if (H.length) { H[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < H.length && H[a][0] < H[m][0]) m = a; if (b < H.length && H[b][0] < H[m][0]) m = b; if (m === i) break; [H[m], H[i]] = [H[i], H[m]]; i = m; } } return t; };
  while (H.length) {
    const [c, u] = pop(); if (done.has(u)) continue; done.add(u); if (u === dst) break;
    for (const e of adj.get(u) || []) { const nc = c + e.c; if (nc < (dd.get(e.to) ?? Infinity)) { dd.set(e.to, nc); prev.set(e.to, u); push([nc, e.to]); } }
  }
  const pathTo = t => { if (!dd.has(t)) return null; const p = [t]; while (p[0] !== src) p.unshift(prev.get(p[0])); return p; };
  return { dd, pathTo };
}
const nearestNode = (pos, ll, set = null) => { let b = null, bd = Infinity; for (const [id, p] of pos) { if (set && !set.has(id)) continue; const d = dist(p, ll); if (d < bd) { bd = d; b = id; } } return [b, bd]; };
const pathLen = (pos, p) => { let s = 0; for (let i = 1; i < p.length; i++) s += dist(pos.get(p[i - 1]), pos.get(p[i])); return s; };

// 道（両端のある道）：名前の合う道の中で、いちばん遠い2点を結ぶ（一方通行も守る）。from/to があればそれを使う
export function routeRoad(ways, src, { elevOf } = {}) {
  const pen = w => /motorway|trunk|primary|secondary|tertiary/.test(w.tags?.highway || '') ? 1 : /unclassified|residential|road/.test(w.tags?.highway || '') ? 1.6 : 4;
  const G = buildGraph(ways, { weight: pen });
  let A, B;
  if (src.from && src.to) { A = nearestNode(G.pos, { lat: src.from[0], lon: src.from[1] })[0]; B = nearestNode(G.pos, { lat: src.to[0], lon: src.to[1] })[0]; }
  else {
    // いちばん大きいつながりの中で、2回のダイクストラで端と端を探す（木の直径の求め方）
    const any = [...G.uadj.keys()].sort((a, b) => (G.uadj.get(b).length - G.uadj.get(a).length))[0];
    let r = dijkstra(G.uadj, any); A = [...r.dd].reduce((m, x) => x[1] > m[1] ? x : m)[0];
    r = dijkstra(G.uadj, A); B = [...r.dd].reduce((m, x) => x[1] > m[1] ? x : m)[0];
  }
  return { G, A, B };
}
export function routeDirected(G, A, B) {
  let p = dijkstra(G.adj, A, B).pathTo(B), oneway = true;
  if (!p) { p = dijkstra(G.uadj, A, B).pathTo(B); oneway = false; }
  return { p, oneway };
}

// 周回コース：つながりを分かれ道（3本以上）でまとめ、単純な輪をすべて数えて、全長が公式の長さに近い輪を選ぶ
export function routeCircuit(ways, src) {
  const G = buildGraph(ways), U = G.uadj, deg = id => (U.get(id) || []).length;
  const junc = new Set([...U.keys()].filter(id => deg(id) !== 2));
  // 分かれ道どうしを結ぶ鎖（edges）。分かれ道の無い輪はそのまま候補にする
  const edges = [], seen = new Set(), ekey = (a, b, w) => a < b ? `${a}-${b}-${w}` : `${b}-${a}-${w}`;
  for (const j of junc) for (const e0 of U.get(j)) {
    if (seen.has(ekey(j, e0.to, e0.way))) continue;
    const nodes = [j], fw = []; let prev = j, cur = e0, L = 0;
    for (;;) {
      seen.add(ekey(prev, cur.to, cur.way)); nodes.push(cur.to); L += cur.L; fw.push(cur.f);
      if (junc.has(cur.to)) break;
      const nx = U.get(cur.to).find(e => e.to !== prev || U.get(cur.to).length === 1); if (!nx) break; prev = cur.to; cur = nx;
      if (nodes.length > 1e6) break;
    }
    edges.push({ a: j, b: nodes.at(-1), L, nodes, fwd: fw.reduce((s, x) => s + x, 0) });
  }
  const cand = [];
  // 分かれ道の無い輪
  const inEdge = new Set(edges.flatMap(e => e.nodes));
  for (const id of U.keys()) if (!inEdge.has(id) && !junc.has(id)) {
    const nodes = [id]; let prev = null, cur = id, L = 0, fw = 0;
    for (;;) { const e = U.get(cur).find(x => x.to !== prev); if (!e) break; L += e.L; fw += e.f; prev = cur; cur = e.to; if (cur === id) break; nodes.push(cur); inEdge.add(cur); if (nodes.length > 1e6) break; }
    if (cur === id) cand.push({ nodes, L, fwd: fw });
  }
  // 単純な輪の列挙（分かれ道のグラフは小さい前提。上限 20 万歩）
  const J = new Map(); for (const [k, e] of edges.entries()) { for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) { if (!J.has(u)) J.set(u, []); J.get(u).push({ k, to: v }); } }
  let steps = 0; const used = new Set(), seenC = new Set();
  const dfs = (start, u, vis, list, L) => {
    if (++steps > 2e5) return;
    for (const { k, to } of J.get(u) || []) {
      if (used.has(k)) continue; const e = edges[k];
      if (to === start && list.length >= 1) { const ek = [...list, k], key = [...ek].sort((x, y) => x - y).join(','); if (!seenC.has(key)) { seenC.add(key); cand.push({ ek, L: L + e.L, start }); } continue; }
      if (vis.has(to) || to < start) continue;   // 同じ輪を何度も数えないよう、いちばん小さい id から始まる輪だけ
      used.add(k); vis.add(to); list.push(k); dfs(start, to, vis, list, L + e.L); list.pop(); vis.delete(to); used.delete(k);
    }
  };
  for (const s of J.keys()) { dfs(s, s, new Set([s]), [], 0); }
  // 自分に戻る鎖（a===b）も輪
  for (const [k, e] of edges.entries()) if (e.a === e.b && e.nodes.length > 2) cand.push({ ek: [k], L: e.L, start: e.a });
  if (!cand.length) throw new Error('輪になるコースが見つかりません（--overpass-file で中身を確かめる）');
  const target = src.lenRef || Math.max(...cand.map(c => c.L));
  cand.sort((a, b) => Math.abs(a.L - target) - Math.abs(b.L - target));
  const best = cand[0];
  // 輪を node の並びに直す
  let nodes, fwd;
  if (best.nodes) { nodes = best.nodes; fwd = best.fwd; }
  else {
    nodes = [best.start]; fwd = 0; let u = best.start;
    for (const k of best.ek) { const e = edges[k], f = e.a === u ? 1 : -1, ns = f > 0 ? e.nodes : [...e.nodes].reverse(); nodes.push(...ns.slice(1)); fwd += f * e.fwd; u = ns.at(-1); }
    nodes.pop();   // 始点の重複
  }
  return { G, nodes, L: best.L, fwd, cands: cand.slice(0, 5).map(c => Math.round(c.L)) };
}

// 折れ線を間隔 step で取り直す（緯度経度のまま、短い区間なので直線で補間）
export function resample(pts, step, closed) {
  const P = closed ? [...pts, pts[0]] : pts, cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + dist(P[i - 1], P[i]));
  const L = cum.at(-1), n = Math.max(2, Math.round(L / step)), out = []; let j = 0;
  for (let k = 0; k < (closed ? n : n + 1); k++) { const s = L * k / n; while (j < cum.length - 2 && cum[j + 1] < s) j++; const f = (s - cum[j]) / ((cum[j + 1] - cum[j]) || 1); out.push({ lat: P[j].lat + (P[j + 1].lat - P[j].lat) * f, lon: P[j].lon + (P[j + 1].lon - P[j].lon) * f, s }); }
  return { out, L };
}

// 道幅：OSM の width（m）か lanes（車線×3.0m＋路肩0.5m、推定）を通過距離で表にする。無い所は既定値
function widthTable(G, nodes, ways, def) {
  const W = new Map(ways.map(w => [w.id, w])), tab = []; let s = 0, last = null;
  const wOf = w => { const t = w?.tags || {}, x = parseFloat(t.width); if (Number.isFinite(x) && x > 1.5 && x < 40) return x; const l = parseInt(t.lanes); return Number.isFinite(l) && l > 0 ? l * 3.0 + .5 : null; };
  for (let i = 1; i < nodes.length; i++) {
    const e = (G.uadj.get(nodes[i - 1]) || []).find(x => x.to === nodes[i]); const w = wOf(W.get(e?.way)) ?? def;
    if (w !== last) { tab.push([Math.round(s), w]); last = w; } s += e ? e.L : dist(G.pos.get(nodes[i - 1]), G.pos.get(nodes[i]));
  }
  return tab.length ? tab : [[0, def]];
}

function svgPreview(def) {
  const P = def.pts, la0 = P[0][0], kx = Math.cos(la0 * D);
  const xs = P.map(p => p[1] * kx), ys = P.map(p => -p[0]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), sc = 560 / Math.max(x1 - x0, y1 - y0);
  const pl = P.map((p, i) => `${(20 + (xs[i] - x0) * sc).toFixed(1)},${(20 + (ys[i] - y0) * sc).toFixed(1)}`).join(' ');
  const z = P.map(p => p[2]).filter(Number.isFinite), zmin = Math.min(...z), zmax = Math.max(...z), n = P.length;
  const zl = P.map((p, i) => `${(20 + 560 * i / (n - 1)).toFixed(1)},${(760 - 140 * ((p[2] - zmin) / ((zmax - zmin) || 1))).toFixed(1)}`).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" font-family="sans-serif" font-size="13">
<rect width="600" height="800" fill="#fff"/><polyline points="${pl}" fill="none" stroke="#246" stroke-width="2"/>
<circle cx="${pl.split(' ')[0].split(',')[0]}" cy="${pl.split(' ')[0].split(',')[1]}" r="6" fill="#d33"/><text x="20" y="600">${def.name}　赤丸＝スタート　長さ ${(def.lenOsm / 1000).toFixed(3)} km${def.lenRef ? `（公表 ${(def.lenRef / 1000).toFixed(3)} km）` : ''}</text>
<polyline points="${zl}" fill="none" stroke="#a52" stroke-width="2"/><text x="20" y="790">標高 ${zmin.toFixed(0)}〜${zmax.toFixed(0)} m</text></svg>`;
}

export async function fetchCourse(src, opt = {}) {
  fs.mkdirSync(CACHE, { recursive: true });
  const cacheF = path.join(CACHE, src.id + '_osm.json');
  let osm;
  if (opt.overpassFile) osm = JSON.parse(fs.readFileSync(opt.overpassFile, 'utf8'));
  else if (fs.existsSync(cacheF) && !opt.refresh) osm = JSON.parse(fs.readFileSync(cacheF, 'utf8'));
  else {
    let bb = src.bbox;
    if (src.find) {   // 1段目：名前で場所を探して範囲を決める
      console.log(`  「${src.find}」の場所を探しています…`);
      const j = await overpass(`[out:json][timeout:60];nwr[name~"${src.find}"](${bboxStr(src.region)});out bb;`, opt.endpoint);
      const el = (j.elements || []).filter(e => e.bounds); if (!el.length) throw new Error(`「${src.find}」が見つかりません。sources.json に bbox を書いてください`);
      const b = el.reduce((m, e) => [Math.min(m[0], e.bounds.minlat), Math.min(m[1], e.bounds.minlon), Math.max(m[2], e.bounds.maxlat), Math.max(m[3], e.bounds.maxlon)], [90, 180, -90, -180]);
      const pad = .003; bb = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
    }
    const sel = src.closed ? `way["highway"="raceway"](${bboxStr(bb)});` : (src.wayIds ? `way(id:${src.wayIds.join(',')});` : `way["highway"]["name"~"${src.name_re}"](${bboxStr(bb || src.region)});`);
    console.log('  道の形を取っています…');
    osm = await overpass(`[out:json][timeout:90];(${sel});out body geom;`, opt.endpoint);
    fs.writeFileSync(cacheF, JSON.stringify(osm));
  }
  let ways = (osm.elements || []).filter(e => e.type === 'way' && e.geometry);
  if (src.closed) ways = ways.filter(w => !/pit|ピット|paddock|パドック|kart|カート/i.test(`${w.tags?.name || ''} ${w.tags?.description || ''} ${w.tags?.service || ''} ${w.tags?.raceway || ''}`) && (!src.excludeWays || !src.excludeWays.includes(w.id)));
  if (!ways.length) throw new Error('道が 1 本も取れませんでした');
  console.log(`  道 ${ways.length} 本`);
  let nodes, G, lenOsm, note = [];
  if (src.closed) {
    const r = routeCircuit(ways, src); G = r.G; nodes = r.nodes; lenOsm = r.L;
    note.push(`候補の輪の長さ（公表値に近い順）: ${r.cands.join(', ')} m`);
    if (r.fwd < 0) { nodes.reverse(); note.push('OSM の線の向きに合わせて逆回りにした'); }
    if (src.start) { const [s] = nearestNode(G.pos, { lat: src.start[0], lon: src.start[1] }, new Set(nodes)); const k = nodes.indexOf(s); nodes = [...nodes.slice(k), ...nodes.slice(0, k)]; }
    else {   // 一番長い直線の真ん中をスタートにする（コントロールラインはふつうメインストレート）
      const n = nodes.length, hd = i => { const a = G.pos.get(nodes[i]), b = G.pos.get(nodes[(i + 1) % n]); return Math.atan2(b.lat - a.lat, (b.lon - a.lon) * Math.cos(a.lat * D)); };
      let best = [0, 0], i0 = 0, L = 0;
      for (let i = 0; i < n; i++) { const dh = Math.abs(((hd(i) - hd(i0) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI); if (dh > .06) { i0 = i; L = 0; } L += dist(G.pos.get(nodes[i]), G.pos.get(nodes[(i + 1) % n])); if (L > best[1]) best = [i0, L]; }
      let k = best[0], acc = 0; while (acc < best[1] / 2) { acc += dist(G.pos.get(nodes[k % n]), G.pos.get(nodes[(k + 1) % n])); k++; }
      nodes = [...nodes.slice(k % n), ...nodes.slice(0, k % n)]; note.push(`スタート＝一番長い直線（${best[1].toFixed(0)} m）の真ん中（推定。sources.json の start で直せる）`);
    }
  } else {
    const r = routeRoad(ways, src); G = r.G;
    let { A, B } = r;
    if (!src.from) {   // 上り向きにする：両端の標高を先に取る
      if (!opt.noElev) { const za = (await elevation(G.pos.get(A).lat, G.pos.get(A).lon)).z, zb = (await elevation(G.pos.get(B).lat, G.pos.get(B).lon)).z; if (za > zb) [A, B] = [B, A]; note.push(`両端の標高 ${Math.min(za, zb).toFixed(0)} m → ${Math.max(za, zb).toFixed(0)} m（低い方から上り）`); }
    }
    const d = routeDirected(G, A, B); if (!d.p) throw new Error('両端がつながりません（名前の違う区間が挟まっている可能性。from/to を書いてください）');
    nodes = d.p; lenOsm = pathLen(G.pos, nodes); if (!d.oneway) note.push('上り向きの一方通行を守る道筋が無かったので、向きを無視してつないだ');
  }
  if (opt.reverse) nodes.reverse();
  const raw = nodes.map(id => G.pos.get(id)), { out, L } = resample(raw, opt.step || 10, !!src.closed);
  lenOsm = L;
  // 標高：step(既定20m)おきに取り、間は直線でつなぐ
  const zStep = opt.zstep || 20, every = Math.max(1, Math.round(zStep / (opt.step || 10))), zc = path.join(CACHE, src.id + '_elev.json');
  const zcache = fs.existsSync(zc) ? JSON.parse(fs.readFileSync(zc, 'utf8')) : {}, src2 = {};
  const Z = new Array(out.length).fill(NaN);
  if (!opt.noElev) {
    const idx = []; for (let i = 0; i < out.length; i += every) idx.push(i); if (idx.at(-1) !== out.length - 1) idx.push(out.length - 1);
    let k = 0;
    for (const i of idx) {
      const key = out[i].lat.toFixed(6) + ',' + out[i].lon.toFixed(6);
      if (!(key in zcache)) { const e = await elevation(out[i].lat, out[i].lon); zcache[key] = [e.z, e.src]; await sleep(opt.wait ?? 150); if (++k % 25 === 0) { fs.writeFileSync(zc, JSON.stringify(zcache)); process.stdout.write(`\r  標高 ${k}/${idx.length}`); } }
      Z[i] = zcache[key][0]; src2[zcache[key][1]] = (src2[zcache[key][1]] || 0) + 1;
    }
    fs.writeFileSync(zc, JSON.stringify(zcache)); process.stdout.write('\n');
    // 取れなかった点（海・橋の上で -----）は前後から補う
    const ok = Z.map((z, i) => [i, z]).filter(([, z]) => Number.isFinite(z));
    if (!ok.length) throw new Error('標高が 1 点も取れませんでした');
    for (let i = 0; i < Z.length; i++) if (!Number.isFinite(Z[i])) { let a = null, b = null; for (const q of ok) { if (q[0] <= i) a = q; if (q[0] >= i) { b = q; break; } } a ??= b; b ??= a; Z[i] = a[0] === b[0] ? a[1] : a[1] + (b[1] - a[1]) * (i - a[0]) / (b[0] - a[0]); }
  } else Z.fill(0);
  const def = {
    format: 'evsim-course/1', id: src.id, name: src.name, closed: !!src.closed, lenRef: src.lenRef ?? null, lenOsm: Math.round(lenOsm),
    vLimit: src.vLimit, width: src.width_m ? [[0, src.width_m]] : widthTable(G, nodes, ways, src.closed ? 12 : 6), widthNote: src.width_m ? (src.widthNote || '推定') : 'OSM の width/lanes から（lanes は 3.0m×車線＋0.5m の推定）。無い所は既定（周回 12m・道 6m、推定）',
    sections: src.sections, source: { osm: '© OpenStreetMap contributors (ODbL)', elev: '国土地理院 標高API', elevSrc: src2, fetched: new Date().toISOString().slice(0, 10), notes: [...(src.notes || []), ...note] },
    pts: out.map((p, i) => [+p.lat.toFixed(7), +p.lon.toFixed(7), +Z[i].toFixed(2)]),
  };
  if (!def.sections) delete def.sections; if (def.vLimit == null) delete def.vLimit;
  return def;
}

async function main() {
  const a = process.argv.slice(2), opt = {}, ids = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--reverse') opt.reverse = true; else if (x === '--no-elev') opt.noElev = true; else if (x === '--refresh') opt.refresh = true;
    else if (x === '--overpass-file') opt.overpassFile = a[++i]; else if (x === '--step') opt.step = +a[++i]; else if (x === '--zstep') opt.zstep = +a[++i];
    else if (x === '--wait') opt.wait = +a[++i]; else if (x === '--endpoint') opt.endpoint = a[++i]; else ids.push(x);
  }
  const S = JSON.parse(fs.readFileSync(path.join(CDIR, 'sources.json'), 'utf8')).courses;
  if (!ids.length || ids[0] === '--list') { for (const s of S) console.log(`${s.id.padEnd(14)} ${s.name}${s.lenRef ? `（約 ${(s.lenRef / 1000).toFixed(2)} km）` : ''}`); return; }
  const list = ids[0] === '--all' ? S : ids.map(id => S.find(s => s.id === id) || (() => { throw new Error('sources.json に無い id: ' + id); })());
  for (const src of list) {
    console.log(`■ ${src.id} ${src.name}`);
    try {
      const def = await fetchCourse(src, opt);
      fs.writeFileSync(path.join(CDIR, src.id + '.json'), JSON.stringify(def));
      fs.writeFileSync(path.join(CDIR, src.id + '.svg'), svgPreview(def));
      const zs = def.pts.map(p => p[2]);
      console.log(`  できた：courses/${src.id}.json　長さ ${(def.lenOsm / 1000).toFixed(3)} km${def.lenRef ? `（公表 ${(def.lenRef / 1000).toFixed(3)} km、差 ${((def.lenOsm / def.lenRef - 1) * 100).toFixed(1)}%）` : ''}　標高 ${Math.min(...zs).toFixed(0)}〜${Math.max(...zs).toFixed(0)} m`);
      for (const n of def.source.notes) console.log('  ・' + n);
      if (def.lenRef && Math.abs(def.lenOsm / def.lenRef - 1) > .05) console.log('  ※ 公表の長さと 5% 以上ちがいます。courses/' + src.id + '.svg で形を確かめてください');
    } catch (e) { console.log('  失敗：' + e.message); }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e); process.exit(1); });
