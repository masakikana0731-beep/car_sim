#!/usr/bin/env node
// サーキットの取り込み（2026-12-24）：Open Racetrack DB（https://github.com/markthebault/open-racetrack-db、OpenStreetMap 由来、ODbL）から courses/<id>.json（evsim-course/1）を作る
//  使い方：node tools/import_circuits.mjs --src <クローンしたフォルダ> [<id> …]（id を省くと courses/circuits.json の全部） [--out フォルダ]
//  形　：同 DB の trace（OSM の点そのもの）。日本は標高を国土地理院の数値標高モデルから取り直す。ほかの国は同 DB の標高（Mapzen Terrain Tiles を約 79 m の格子で取ったもの）
//  使わないもの：同 DB の timing（スタート位置。出どころの再配布の条件が確かめられていない）、border（道の端。衛星写真由来で条件がまちまち）
//  道幅：同 DB の roadWidthM は、出どころのライセンスが公開のもの（OPENW）だけ使う。無ければ書かない（読み込み側の既定 12 m になる）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dist, fill, profile, smooth, stat, steep } from './gsi.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), CDIR = path.join(HERE, '..', 'courses');
const OPENW = new Set(['public-domain', 'CC-BY-4.0', 'Etalab-2.0', 'OGL-3.0', 'OGL-ON-1.0', 'dl-de/by-2-0']);
const RJ = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const STEP = 10;
// 求心 Catmull-Rom（track.js と同じ）で点の間を補い、STEP m おきに取り直す。戻り値に元の点の距離も返す
function centri(p0, p1, p2, p3, t) { const d = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) ** .5 || 1e-4, t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3), u = t1 + (t2 - t1) * t, L = (a, b, x, y) => [0, 1].map(k => (y - u) / (y - x) * a[k] + (u - x) / (y - x) * b[k]); const A = L(p0, p1, 0, t1), B = L(p1, p2, t1, t2), C = L(p2, p3, t2, t3); return L(L(A, B, 0, t2), L(B, C, t1, t3), t1, t2); }
function resample(V) {
  const n = V.length, la0 = V[0][0], kx = Math.cos(la0 * Math.PI / 180) * 111319.49, ky = 111319.49, P = V.map(p => [(p[1] - V[0][1]) * kx, (p[0] - la0) * ky]), D = [], at = [];
  for (let i = 0; i < n; i++) { at.push(D.length); for (let k = 0; k < 40; k++) D.push(centri(P[(i + n - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n], k / 40)); } D.push(D[0]);
  const cum = [0]; for (let i = 1; i < D.length; i++) cum.push(cum[i - 1] + Math.hypot(D[i][0] - D[i - 1][0], D[i][1] - D[i - 1][1]));
  const L = cum.at(-1), N = Math.round(L / STEP), out = []; let j = 0;
  for (let k = 0; k < N; k++) { const s = L * k / N; while (cum[j + 1] < s) j++; const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1), x = D[j][0] + (D[j + 1][0] - D[j][0]) * f, y = D[j][1] + (D[j + 1][1] - D[j][1]) * f; out.push([la0 + y / ky, V[0][1] + x / kx]); }
  return { out, L, vs: at.map(i => cum[i]) };
}
const area = P => { let a = 0; const c = Math.cos(P[0][0] * Math.PI / 180); for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += ((p[1] - P[0][1]) * (q[0] - P[0][0]) - (q[1] - P[0][1]) * (p[0] - P[0][0])) * c; } return a; };   // ＋＝左回り
// 使った OSM の線：trace の隣り合う 2 点を、同 DB が控えている OSM の線（sources/<場所>/*.json）と座標で突き合わせ、名前・橋・一方通行と、線に沿う向きかどうかを写す
function segments(src, trackId, V) {
  const dir = path.join(src, 'sources', trackId); if (!fs.existsSync(dir)) return []; const M = new Map(), K = (a, b) => a.map(x => x.toFixed(7)).join() + '|' + b.map(x => x.toFixed(7)).join();
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'import.json')) { let j; try { j = RJ(path.join(dir, f)); } catch (e) { continue; } const N = new Map((j.elements || []).filter(e => e.type === 'node').map(e => [e.id, e]));
    for (const w of j.elements || []) if (w.type === 'way' && w.tags?.highway) { const g = w.geometry || (w.nodes || []).map(i => N.get(i)); for (let i = 1; i < g.length; i++) if (g[i - 1] && g[i]) { const a = [+g[i - 1].lat, +g[i - 1].lon], b = [+g[i].lat, +g[i].lon]; M.set(K(a, b), [w, true]); if (!M.has(K(b, a))) M.set(K(b, a), [w, false]); } } }
  const out = []; for (let i = 0; i < V.length; i++) { const h = M.get(K(V[i], V[(i + 1) % V.length])); if (!h) continue; const l = out.at(-1); if (l && l.way === h[0].id && l.fwd === h[1] && l.i1 === i) l.i1 = i + 1; else out.push({ way: h[0].id, tags: h[0].tags, fwd: h[1], i0: i, i1: i + 1 }); } return out;
}
// 直線の候補（向きの変わりが 10 m あたり 0.6 度以下で続く所）
function straights(P) {
  const n = P.length, h = i => { const a = P[(i + n) % n], b = P[(i + 1 + n) % n]; return Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]); }, bend = i => { let s = 0; for (let k = -2; k <= 2; k++) { let d = h(i + k) - h(i + k - 1); d = ((d + 3 * Math.PI) % (2 * Math.PI)) - Math.PI; s += d; } return Math.abs(s) / 5; };
  const ok = P.map((_, i) => bend(i) < .0105), out = []; let i = ok.indexOf(false); if (i < 0) return [];
  for (let k = 0; k < n;) { const a = (i + k) % n; if (!ok[a]) { k++; continue; } let m = 0; while (m < n && ok[(a + m) % n]) m++; out.push({ a, m }); k += m; } return out.sort((x, y) => y.m - x.m);
}
export async function importCircuit(c, src) {
  const cut = c.ord.lastIndexOf('/'), dir = path.join(src, 'data', c.ord.slice(0, cut)), lay = c.ord.slice(cut + 1), T = RJ(path.join(dir, 'track.json')), e = T.layouts.find(l => l.id === lay), g = RJ(path.join(dir, e.file)), m = g.metadata, md = m.model3d;
  if (m.license !== 'ODbL-1.0' || !m.closed) throw new Error(`対象外（${m.license}、closed ${m.closed}）`);
  let V = g.features.find(f => f.properties.role === 'trace').geometry.coordinates.map(p => [p[1], p[0]]); if (dist(V[0], V.at(-1)) < .5) V = V.slice(0, -1);
  const note = [], seg = segments(src, T.id, V), nV = V.length, { out, L, vs } = resample(V), vAt = i => i >= nV ? L : vs[i];
  const lenRaw = V.reduce((s, p, i) => s + dist(p, V[(i + 1) % nV]), 0);
  let P = out, n = P.length, step = L / n, Z, elevQ, elevSrc, elevCred;
  if (c.flat) ; else if (T.country.code === 'JP') {
    const hole = new Array(n).fill(false); let hl = 0;
    for (const s of seg) if (s.tags.bridge && s.tags.bridge !== 'no') { const a = vAt(s.i0) - 10, b = vAt(s.i1) + 10; hl += b - a; for (let i = 0; i < n; i++) { const x = i * step; if ((x > a && x < b) || (x + L > a && x + L < b) || (x - L > a && x - L < b)) hole[i] = true; } }
    for (const [la, lo, r] of c.bridge || []) for (let i = 0; i < n; i++) if (dist(P[i], [la, lo]) < r) hole[i] = true;
    const q = await profile(P, { closed: true, step, hole, sigma: 20 }); if (q) { Z = q.Z; const cut = steep(Z, step, .22, true); if (cut) note.push(`地面の勾配が 22% を超える ${cut.toFixed(0)} m は、地図の線と地形のずれ（のり面など）とみて前後をまっすぐ結んだ`); elevSrc = q.src; elevCred = '国土地理院 基盤地図情報（数値標高モデル）を加工して作成 https://maps.gsi.go.jp/development/ichiran.html#dem'; elevQ = '実測（航空レーザなどの地面の高さ。路面の測量ではない）'; note.push('標高は 10 m おき、中央値とガウス（σ20 m）でならした' + (hole.some(Boolean) ? `。橋の ${(hole.filter(Boolean).length * step).toFixed(0)} m は前後をまっすぐ結んだ` : '')); }
  } else if (md?.elevation?.length) {
    const E = md.elevation, LE = md.referenceLengthM || E.at(-1)[0]; let j = 0;
    Z = P.map((_, i) => { const s = i / n * LE; while (j < E.length - 2 && E[j + 1][0] <= s) j++; const f = (s - E[j][0]) / (E[j + 1][0] - E[j][0] || 1); return E[j][1] + (E[j + 1][1] - E[j][1]) * f; });
    Z = smooth(Z, true, step, 40); elevQ = '粗い（約 79 m 格子の地形データ。勾配は目安）'; elevCred = `${(md.terrain?.source?.attribution || ['Mapzen Terrain Tiles']).join(' / ')}（Open Racetrack DB 経由、https://github.com/tilezen/joerd/blob/master/docs/attribution.md）`; elevSrc = md.sources?.elevation; note.push('標高は約 79 m の格子（1 m 単位）から取ったものをガウス（σ40 m）でならした。細かい起伏は入っていない');
  }
  if (!Z) { Z = P.map(() => 0); elevCred = elevSrc = undefined; elevQ = 'データなし（0 で埋めた。平らなのはデータが無いため）'; note.push(c.flat || '標高のデータが無いので 0 m で埋めた。平らなコースという意味ではない'); }
  // 向き
  let one = 0; for (const s of seg) if (s.tags.oneway === 'yes') one += (s.fwd ? 1 : -1) * (vAt(s.i1) - vAt(s.i0));
  const ccw0 = area(P) > 0; let rev = false, dirQ;
  if (c.dir) { rev = (c.dir === 'ccw') !== ccw0; dirQ = `${c.dir === 'ccw' ? '左回り' : '右回り'}（${c.dirSrc || '指定'}）`; }
  else if (Math.abs(one) > L * .3) { rev = one < 0; dirQ = 'OSM の一方通行の向き'; }
  else dirQ = '未確認（地図の線の向きのまま）';
  // 名前の付いた区間（コース全体の名前は除く）
  let sec = []; const names = new Map(); for (const s of seg) if (s.tags.name) names.set(s.tags.name, (names.get(s.tags.name) || 0) + vAt(s.i1) - vAt(s.i0));
  if (names.size >= 3) for (const s of seg) if (s.tags.name && names.get(s.tags.name) < L * .3) sec.push([vAt(s.i0), vAt(s.i1), s.tags.name]);
  let wid = null, widN = 'データなし（道幅の値を持たない。読み込み側の既定 12 m で走る）'; const wl = e.roadWidthSource?.licenses || [];
  if (c.width) { wid = c.width; widN = c.widthNote; } else if (e.roadWidthM && wl.length && wl.every(x => OPENW.has(x))) { wid = e.roadWidthM; widN = `平均の幅（航空写真からの推定、Open Racetrack DB。全周同じ値。写真のライセンス：${wl.join('・')}）`; }
  // スタート：指定が無ければ一番長い直線の真ん中（推定）
  if (rev) { P = [...P].reverse(); Z.reverse(); sec = sec.map(([a, b, q]) => [L - b, L - a, q]).reverse(); }
  let k0, startQ;
  if (c.start) { let bd = 1e9; P.forEach((p, i) => { const d = dist(p, c.start); if (d < bd) { bd = d; k0 = i; } }); startQ = `${c.startSrc || '指定した点'}（コースまで ${bd.toFixed(0)} m）`; }
  else { const s = straights(P)[c.straight || 0]; k0 = (s.a + (s.m >> 1)) % n; startQ = `推定：${c.straight ? `${c.straight + 1} 番目に長い` : '一番長い'}直線（約 ${(s.m * step).toFixed(0)} m）の真ん中`; }
  P = [...P.slice(k0), ...P.slice(0, k0)]; Z = [...Z.slice(k0), ...Z.slice(0, k0)]; const s0 = k0 * step;
  const secs = []; for (const [a, , q] of sec.map(([a, b, q]) => [(a - s0 + L) % L, b, q]).sort((x, y) => x[0] - y[0])) if (secs.at(-1)?.[1] !== q) secs.push([Math.round(a), q]);
  const def = { format: 'evsim-course/1', id: c.id, name: c.name, region: c.region, closed: true, lenRef: c.lenRef ?? null, lenRefSrc: c.lenRefSrc, lenOsm: Math.round(lenRaw), width: wid ?? undefined, widthNote: widN, sections: secs.length > 1 ? secs : undefined,
    license: 'ODbL-1.0（https://opendatacommons.org/licenses/odbl/1-0/）', source: { osm: `© OpenStreetMap contributors（ODbL 1.0）、Open Racetrack DB 経由 https://github.com/markthebault/open-racetrack-db の data/${c.ord.slice(0, cut)}/${e.file}`, osmFetched: (T.sources.find(s => s.type === 'osm')?.retrievedAt || '').slice(0, 10) || undefined, elev: elevCred, elevSrc, converted: new Date().toISOString().slice(0, 10), notes: [...(c.notes || []), ...note] },
    quality: { shape: '地図の中心線（OSM。手描きの点）', dir: dirQ, start: startQ, width: widN, elev: elevQ },
    pts: P.map((p, i) => [+p[0].toFixed(7), +p[1].toFixed(7), +Z[i].toFixed(2)]) };
  return { def: JSON.parse(JSON.stringify(def)), info: { L, lenRaw, ccw: area(P) > 0, st: straights(P).slice(0, 3).map(s => Math.round(s.m * step)), seg: seg.length } };
}
async function main() {
  const a = process.argv.slice(2), take = k => { const i = a.indexOf(k); return i < 0 ? null : a.splice(i, 2)[1]; }, src = take('--src'), outD = take('--out') || CDIR, list = take('--list') || path.join(CDIR, 'circuits.json');
  if (!src) { console.error('使い方: node tools/import_circuits.mjs --src <open-racetrack-db のフォルダ> [<id> …]'); process.exit(2); }
  const S = RJ(list).courses; fs.mkdirSync(outD, { recursive: true });
  for (const c of a.length ? a.map(i => S.find(s => s.id === i)) : S.filter(s => !s.hold)) try {
    const { def, info: q } = await importCircuit(c, src); fs.writeFileSync(path.join(outD, c.id + '.json'), JSON.stringify(def)); const z = def.pts.map(p => p[2]);
    console.log(`${c.id}\t${Math.round(q.L)}\t${c.lenRef ?? '-'}\t${c.lenRef ? ((q.L / c.lenRef - 1) * 100).toFixed(1) + '%' : '-'}\t${q.ccw ? '左' : '右'}\t${def.quality.dir.slice(0, 12)}\t直線 ${q.st.join('/')}\t標高差 ${(Math.max(...z) - Math.min(...z)).toFixed(0)}\t幅 ${def.width ?? '-'}\t区間名 ${def.sections?.length ?? 0}`);
  } catch (e) { console.log(`${c?.id}\t失敗：${e.message}`); }
  console.error(`国土地理院への要求 ${stat.req} 本`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e); process.exit(1); });
