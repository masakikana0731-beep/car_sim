#!/usr/bin/env node
// 峠・ドライブウェイの取得（2026-12-24）：国土地理院の道路中心線（ベクトルタイル提供実験）と標高（数値標高モデル）だけで courses/<id>.json（evsim-course/1）を作る
//  使い方：node tools/fetch_pass.mjs <id> [<id> …]  … courses/passes.json の道を取る   --all 全部   --list 一覧   --try '{"id":…}' 登録前の試し
//  Overpass（OpenStreetMap）が使えないときでも日本の道はこれで取れる。道筋は via の点（だいたいでよい。近くの道に寄せる）を順に結ぶ最短の道
//  国土地理院のデータは名前が付いていないことが多いので、道の種類（rdCtg）・有料かどうか（tollSect）・幅員区分で寄せ方を選ぶ
//  プロキシの中では NODE_USE_ENV_PROXY=1 が要る（Node 22.21 以上）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { roads, tileOf, dist, profile, elev, stat, steep } from './gsi.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), CDIR = path.join(HERE, '..', 'courses');
// 幅員区分の代表値（track.js の暗峠と同じ。区分の中のどこかは分からないので推定）。13m 以上は片側2車線の1方向分ではなく全幅
const RNK = { '3m未満': 2.9, '3m-5.5m未満': 4.0, '5.5m-13m未満': 6.0, '13m-19.5m未満': 13, '19.5m以上': 19.5 };
const key = c => c[0].toFixed(7) + ',' + c[1].toFixed(7);
class Net {
  constructor(pref) { this.adj = new Map(); this.pos = new Map(); this.done = new Set(); this.seen = new Set(); this.pref = pref || {}; }
  w(p) {   // 道の通りやすさ（1＝通りやすい）
    if (/庭園路|徒歩道|石段/.test(p.type || '') || /徒歩道|石段/.test(p.state || '')) return 0;
    if (/高速自動車国道/.test(p.rdCtg || '')) return 0;   // 峠道に高速道路は使わない
    let k = p.rnkWidth === '3m未満' ? 2.5 : p.rnkWidth === '3m-5.5m未満' ? 1.3 : 1; const q = this.pref;
    if (q.ctg && !new RegExp(q.ctg).test(p.rdCtg)) k *= 4; if (q.toll != null && (p.tollSect === '有料') !== q.toll) k *= 4; if (q.width && !new RegExp(q.width).test(p.rnkWidth)) k *= 4;
    return k;
  }
  async tile(x, y) {
    const k = x + ',' + y; if (this.done.has(k)) return; this.done.add(k);
    for (const f of await roads(x, y)) {
      const w = this.w(f.p); if (!w) continue;
      for (let i = 0; i < f.c.length; i++) { const a = key(f.c[i]); if (!this.pos.has(a)) { this.pos.set(a, [f.c[i][1], f.c[i][0]]); this.adj.set(a, []); } if (i) { const b = key(f.c[i - 1]), e = a < b ? a + b : b + a; if (a === b || this.seen.has(e)) continue; this.seen.add(e); const L = dist(this.pos.get(a), this.pos.get(b)); this.adj.get(a).push({ to: b, L, c: L * w, p: f.p }); this.adj.get(b).push({ to: a, L, c: L * w, p: f.p }); } }
    }
  }
  async near(u) {   // 線はタイルの境で切れているので、境の点は両側を読む
    const p = this.pos.get(u), h = 2e-7; for (const q of new Set([[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([i, j]) => tileOf(p[0] + i * h, p[1] + j * h).join()))) await this.tile(...q.split(',').map(Number));
  }
  async around(pt, r = 1) { const [x, y] = tileOf(pt[0], pt[1]); for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) await this.tile(x + i, y + j); }
  async snap(pt) {   // 近くの、条件に合う道の点
    await this.around(pt); let b = null, bd = 1e9;
    for (const [k, p] of this.pos) { const m = Math.min(...this.adj.get(k).map(e => e.c / Math.max(e.L, 1e-6))), d = dist(p, pt) * (m > 3 ? 5 : m); if (d < bd) { bd = d; b = k; } }
    if (!b) throw new Error(`近くに道がありません：${pt}`); return { k: b, d: dist(this.pos.get(b), pt) };
  }
  async route(A, B) {   // A*（タイルは要るところだけ取る）
    const g = new Map([[A, 0]]), prev = new Map(), H = [[0, A]], fin = new Set(), T = this.pos.get(B);
    const push = x => { H.push(x); let i = H.length - 1; while (i) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p; } };
    const pop = () => { const t = H[0], l = H.pop(); if (H.length) { H[0] = l; for (let i = 0; ;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < H.length && H[a][0] < H[m][0]) m = a; if (b < H.length && H[b][0] < H[m][0]) m = b; if (m === i) break; [H[m], H[i]] = [H[i], H[m]]; i = m; } } return t; };
    let n0 = this.done.size;
    while (H.length) {
      const [, u] = pop(); if (fin.has(u)) continue; fin.add(u); if (u === B) break;
      await this.near(u); if (this.done.size - n0 > 900) throw new Error('探す範囲が広がりすぎました（via を足す）');
      for (const e of this.adj.get(u)) { const c = g.get(u) + e.c; if (c < (g.get(e.to) ?? 1e18)) { g.set(e.to, c); prev.set(e.to, [u, e]); push([c + dist(this.pos.get(e.to), T), e.to]); } }
    }
    if (!prev.has(B) && A !== B) throw new Error('道がつながりません'); const out = []; for (let u = B; u !== A;) { const [v, e] = prev.get(u); out.push({ a: v, b: u, e }); u = v; } return out.reverse();
  }
}
// 有料道路を丸ごと：via[0] の近くの有料の線から、有料の線だけでつながる範囲を全部たどり、いちばん離れた両端を結ぶ
async function tollWhole(net, pt, maxKm) {
  const isT0 = e => e.p.tollSect === '有料' && !/高速|国道/.test(e.p.rdCtg), isT = e => isT0(e) && e.p.rdCtg === ctg; let s = null, ctg = null;
  for (let r = 1; r <= 4 && !s; r++) { await net.around(pt, r); let bd = 1e9; for (const [k, p] of net.pos) if (net.adj.get(k).some(isT0)) { const d = dist(p, pt); if (d < bd) { bd = d; s = k; } } }
  if (!s) throw new Error('近くに有料の道がありません'); ctg = net.adj.get(s).find(isT0).p.rdCtg;
  const far = async (A, load) => { const g = new Map([[A, 0]]), prev = new Map(), Q = [A]; let F = A;
    while (Q.length) { let bi = 0; for (let i = 1; i < Q.length; i++) if (g.get(Q[i]) < g.get(Q[bi])) bi = i; const u = Q.splice(bi, 1)[0]; if (g.get(u) > maxKm * 1000) continue; F = u; if (load) await net.near(u);
      for (const e of net.adj.get(u)) if (isT(e)) { const c = g.get(u) + e.L; if (c < (g.get(e.to) ?? 1e18) - 1e-6) { if (!g.has(e.to)) Q.push(e.to); g.set(e.to, c); prev.set(e.to, [u, e]); } } }
    return { F, prev }; };
  const A = (await far(s, true)).F, { F: B, prev } = await far(A, true), out = []; for (let u = B; u !== A;) { const [v, e] = prev.get(u); out.push({ a: v, b: u, e }); u = v; } return out.reverse();
}
export async function fetchPass(src) {
  const net = new Net(src.prefer), S = [], note = []; let seg = [];
  if (src.toll) seg = await tollWhole(net, src.via[0], (src.lenRef || 40000) * 1.6 / 1000); else { for (const v of src.via) { const s = await net.snap(v); S.push(s.k); if (s.d > 200) note.push(`via ${v.join(',')} は道から ${s.d.toFixed(0)} m 離れていた`); }
  for (let i = 1; i < S.length; i++) seg.push(...await net.route(S[i - 1], S[i])); }
  // via に寄り道した行き止まり（行って同じ道を戻る）を取り除く
  for (let ch = true; ch;) { ch = false; for (let i = 1; i < seg.length; i++) if (seg[i].b === seg[i - 1].a) { seg.splice(i - 1, 2); ch = true; break; } }
  // 等間隔 10 m に取り直し、道の属性を写す
  const P = [net.pos.get(seg[0].a), ...seg.map(s => net.pos.get(s.b))], cum = [0]; for (const s of seg) cum.push(cum.at(-1) + s.e.L);
  const L = cum.at(-1), n = Math.round(L / 10), pts = [], at = []; let j = 0;
  for (let k = 0; k <= n; k++) { const s = L * k / n; while (j < seg.length - 1 && cum[j + 1] < s) j++; const f = (s - cum[j]) / (seg[j].e.L || 1); pts.push([P[j][0] + (P[j + 1][0] - P[j][0]) * f, P[j][1] + (P[j + 1][1] - P[j][1]) * f]); at.push(seg[j].e.p); }
  const step = L / n, hole = at.map(p => /橋|高架|トンネル/.test(p.state || '')), hl = hole.filter(Boolean).length * step;
  const pr = await profile(pts, { closed: false, step, hole, sigma: 15, side: true }); if (!pr) throw new Error('標高が取れません');
  const gmax = src.gmax ?? .16, cut = steep(pr.Z, step, gmax, false, .11); if (cut) note.push(`地面の勾配が ${(gmax * 100).toFixed(0)}% を超える ${cut.toFixed(0)} m は、橋や切り土で道と地形がずれた所とみて、前後をまっすぐ結んだ（上限 ${(gmax * 100).toFixed(0)}% は推定）`);
  let Z = pr.Z, wid = []; at.forEach((p, i) => { const w = RNK[p.rnkWidth] ?? null; const s = Math.round(i * step); if (!wid.length || wid.at(-1)[1] !== (w ?? wid.at(-1)[1])) wid.push([s, w ?? 6]); });
  for (let i = 1; i < wid.length;) { const e = wid[i + 1]?.[0] ?? L; if (e - wid[i][0] < 40) { wid.splice(i, 1); if (wid[i] && wid[i][1] === wid[i - 1][1]) wid.splice(i, 1); } else i++; }
  if (Z.at(-1) < Z[0] && !src.keepDir) { pts.reverse(); Z.reverse(); wid = wid.map(([a, w], k) => [Math.round(k + 1 < wid.length ? L - wid[k + 1][0] : 0), w]).reverse(); note.push('via と逆向き（低い方から上り）に並べた'); }
  const cat = {}; at.forEach(p => { const k = `${p.rdCtg}・${p.rnkWidth}・${p.tollSect}`; cat[k] = (cat[k] || 0) + step; });
  let up = 0, dn = 0; for (let i = 1; i < Z.length; i++) { const d = Z[i] - Z[i - 1]; d > 0 ? up += d : dn -= d; }
  const def = { format: 'evsim-course/1', id: src.id, name: src.name, closed: false, lenRef: src.lenRef ?? null, lenRefSrc: src.lenRefSrc, lenSrc: Math.round(L), vLimit: src.vLimit ?? 40, width: wid, widthNote: '国土地理院の幅員区分の代表値（3m未満→2.9、3〜5.5m→4.0、5.5〜13m→6.0。区分の中のどこかは分からないので推定）',
    region: src.region, license: 'PDL1.0（国土地理院コンテンツ利用規約）',
    source: { road: '国土地理院 ベクトルタイル提供実験（道路中心線）を加工して作成 https://github.com/gsi-cyberjapan/experimental_rdcl', elev: '国土地理院 基盤地図情報（数値標高モデル）を加工して作成 https://maps.gsi.go.jp/development/ichiran.html#dem', elevSrc: pr.src, fetched: new Date().toISOString().slice(0, 10),
      notes: [...(src.notes || []), `標高は 10 m おき、左右 15 m の中で道らしい平らな所の高さを選び（線のずれの補正。平均 ${pr.off.toFixed(1)} m 横）、中央値とガウス（σ15 m）でならした。橋・トンネル ${hl.toFixed(0)} m は前後をまっすぐ結んだ`, `制限速度 ${src.vLimit ?? 40} km/h は推定`, ...note] },
    quality: { shape: '測量図の道路中心線', start: '両端は推定（区間の取り方）', width: '区分の代表値（推定）', elev: '実測（数値標高モデル）' },
    pts: pts.map((p, i) => [+p[0].toFixed(7), +p[1].toFixed(7), +Z[i].toFixed(2)]) };
  for (const k of Object.keys(def)) if (def[k] === undefined) delete def[k];
  return { def, info: { L, up, dn, z0: Z[0], z1: Z.at(-1), zmax: Math.max(...Z), cat, note, step, raw: pr.raw } };
}
async function main() {
  const a = process.argv.slice(2), f = path.join(CDIR, 'passes.json'), S = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).courses : []; let list;
  const out = a.includes('--out') ? a.splice(a.indexOf('--out'), 2)[1] : CDIR;
  if (!a.length || a[0] === '--list') { for (const s of S) console.log(`${s.id.padEnd(20)} ${s.name}${s.lenRef ? `（約 ${(s.lenRef / 1000).toFixed(1)} km）` : ''}`); return; }
  if (a[0] === '--try') list = [JSON.parse(a[1])].flat(); else list = a[0] === '--all' ? S : a.map(id => S.find(s => s.id === id) || (() => { throw new Error('passes.json に無い id: ' + id); })());
  for (const src of list) try {
    const { def, info: q } = await fetchPass(src); fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, src.id + '.json'), JSON.stringify(def));
    console.log(`${src.id} ${src.name}：${(q.L / 1000).toFixed(2)} km${src.lenRef ? `（公表 ${(src.lenRef / 1000).toFixed(1)}、${((q.L / src.lenRef - 1) * 100).toFixed(1)}%）` : ''} 標高 ${q.z0.toFixed(0)}→${q.z1.toFixed(0)}（最高 ${q.zmax.toFixed(0)}）上り ${q.up.toFixed(0)} 下り ${q.dn.toFixed(0)} m　${Object.entries(q.cat).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => k + ' ' + (v / 1000).toFixed(1)).join('、')} ${q.note.join('／')}`);
  } catch (e) { console.log(`${src.id} ${src.name}：失敗 ${e.message}`); }
  console.error(`要求 ${stat.req} 本、手元 ${stat.hit} 本`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e); process.exit(1); });
