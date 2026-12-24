#!/usr/bin/env node
// コースの確かめ（2026-12-24）：courses/*.json を registerCourse で読み、長さ・勾配・点の間隔を調べ、車で 1 本走らせる。結果を courses/index.json と courses/README.md に書く
//  使い方：node tools/check_courses.mjs [--dir フォルダ] [--norun] [--car gr86] [--workers 4] [--write]
//  合格：読める、閉じている、点の間隔が 1.5〜30 m、（公表の長さがあれば）差 5% 以内、最大勾配 25% 以内、完走し、道からはみ出しが 1 m 以内（はみ出しは res.offMax があるとき）
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { dist } from './gsi.mjs';
import { getTrack, registerCourse } from '../js/track.js';
import { runAll } from './evsim_cli.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), a = process.argv.slice(2), val = (k, d) => a.includes(k) ? a[a.indexOf(k) + 1] : d;
const DIR = path.resolve(val('--dir', path.join(HERE, '..', 'courses'))), CAR = val('--car', 'gr86'), files = fs.readdirSync(DIR).filter(f => f.endsWith('.json') && !['sources.json', 'circuits.json', 'passes.json', 'index.json'].includes(f)).sort();
const only = val('--only', null)?.split(','), rows = [];
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); if (only && !only.includes(d.id)) continue; const r = { id: d.id, name: d.name, region: d.region, closed: d.closed, lenRef: d.lenRef, bad: [], warn: [] };
  try {
    registerCourse(d); const T = getTrack(d.id), n = d.pts.length, g = []; for (let i = d.closed ? 0 : 1; i < n; i++) g.push(dist(d.pts[(i + n - 1) % n], d.pts[i]));
    r.len = Math.round(g.reduce((s, x) => s + x, 0)); r.gap = [Math.min(...g), Math.max(...g)]; const G = Array.from(T.GR); r.grMax = Math.max(...G.map(Math.abs)); const z = d.pts.map(p => p[2]); r.zMin = Math.min(...z); r.zMax = Math.max(...z);
    let k = 0; const KA = Array.from(T.K); r.rMin = 1 / Math.max(...KA.map(Math.abs)); for (const x of KA) if (Math.abs(x) > 1 / 7) k++; if (k) r.warn.push(`半径 7 m 未満の所が ${(k * T.ds).toFixed(0)} m`);
    if (r.gap[0] < 1.5 || r.gap[1] > 30) r.bad.push(`点の間隔 ${r.gap.map(x => x.toFixed(1)).join('〜')} m`);
    if (d.lenRef) { r.lenErr = r.len / d.lenRef - 1; if (Math.abs(r.lenErr) > .05 && d.closed) r.bad.push(`長さが公表と ${(r.lenErr * 100).toFixed(1)}% 違う`); else if (Math.abs(r.lenErr) > .015) r.warn.push(`長さが公表と ${(r.lenErr * 100).toFixed(1)}% 違う`); }
    if (r.grMax > .25) r.bad.push(`勾配 ${(r.grMax * 100).toFixed(0)}%`);
    r.quality = d.quality; r.width = d.width == null ? null : typeof d.width === 'number' ? d.width : `${Math.min(...d.width.map(w => w[1]))}〜${Math.max(...d.width.map(w => w[1]))}`; r.lenRefSrc = d.lenRefSrc; r.license = d.license; r.kb = Math.round(fs.statSync(path.join(DIR, f)).size / 1024);
  } catch (e) { r.bad.push('読めない：' + e.message); }
  rows.push(r);
}
if (!a.includes('--norun')) {
  const out = await runAll({ courseFiles: rows.map(r => path.join(DIR, r.id + '.json')), base: { car: CAR }, runs: rows.map(r => ({ id: r.id, course: r.id + (r.closed ? '_ref' : '_nor'), tmax: 6000 })) }, { workers: +val('--workers', Math.min(4, os.cpus().length)), onDone: (i, q) => process.stderr.write(`${rows[i].id} ${q.ok ? (q.res?.lap?.toFixed?.(1) ?? q.res?.t?.toFixed?.(1) ?? '?') : '×' + q.err}\n`) });
  const O = new Map((out.results || out.runs || out).map(q => [q.id, q])); for (const r of rows) { const q = O.get(r.id), x = q?.res; r.lap = !q ? undefined : !q.ok ? { car: CAR, err: q.err || q.error || '不明' } : x.failed ? { car: CAR, err: `コース外・スピン・時間切れ（${(x.dist_km ?? 0).toFixed(1)} km 走った）` } : { car: CAR, t: +(x.lap ?? x.t).toFixed(1), off: +(x.offMax_m ?? 0).toFixed(2), vmax: Math.round(x.vmax_kmh) }; }
}
for (const r of rows) console.log(r.id, r.len, r.lenErr != null ? (r.lenErr * 100).toFixed(1) + '%' : '-', 'G', (r.grMax * 100).toFixed(1), 'Rmin', r.rMin?.toFixed(1), r.gap?.map(x => x.toFixed(1)).join('-'), r.lap ? `${r.lap.t ?? '×'} s` : '', r.bad.join('、'), '|', r.warn.join('、'));
if (a.includes('--write')) write();
// 一覧：index.json に id ごとに重ね、README.md を作り直す（--only で少しずつ確かめてもよい）
function write() {
  const IX = path.join(DIR, 'index.json'), old = fs.existsSync(IX) ? JSON.parse(fs.readFileSync(IX, 'utf8')).courses : [], M = new Map(old.map(o => [o.id, o])), R3 = (x, n) => x == null ? undefined : +x.toFixed(n);
  for (const r of rows) {
    const o = M.get(r.id), lap = r.lap || (o?.len === r.len ? o.lap : undefined), q = r.quality || {}, lack = [];
    if (/データなし/.test(q.width || '')) lack.push('道幅'); if (/データなし/.test(q.elev || '')) lack.push('標高'); if (/未確認/.test(q.dir || '')) lack.push('走る向き'); if (!r.lenRef) lack.push('公表の長さ');
    if (lap?.err) r.bad.push('走り切れない：' + lap.err); if (lap?.off > 1) r.bad.push(`はみ出し ${lap.off} m`); if (!lap) r.bad.push('まだ走らせていない');
    M.set(r.id, { id: r.id, name: r.name, region: r.region, kind: r.closed ? 'circuit' : 'road', file: r.id + '.json', ok: !r.bad.length, bad: r.bad.length ? r.bad : undefined, warn: r.warn.length ? r.warn : undefined, lack, len: r.len, lenRef: r.lenRef ?? null, lenErr: R3(r.lenErr, 4), lenRefSrc: r.lenRefSrc, width: r.width ?? null, elev: q.elev?.split(/[（。]/)[0], zMin: R3(r.zMin, 1), zMax: R3(r.zMax, 1), gradeMax: R3(r.grMax, 3), quality: q, lap, kb: r.kb, license: r.license });
  }
  const C = [...M.values()].filter(c => fs.existsSync(path.join(DIR, c.file))).sort((x, y) => (x.kind + (x.region === '日本' ? 0 : 1) + x.region + x.id < y.kind + (y.region === '日本' ? 0 : 1) + y.region + y.id ? -1 : 1));
  fs.writeFileSync(IX, '{"_note":"tools/check_courses.mjs --write が作る一覧。ok＝そのまま使える、bad＝だめな理由、warn＝気をつける点、lack＝持っていないデータ、lap＝確かめに走らせた車とタイム（s。実車のタイムではない）","car":"' + CAR + '","courses":[\n' + C.map(c => JSON.stringify(c)).join(',\n') + '\n]}\n');
  const pc = x => x == null ? '' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`, esc = s => String(s ?? '').replace(/\|/g, '/');
  const tab = L => ['| id | 名前 | 長さ m | 公表との差 | 標高差 m | 標高 | 道幅 m | 確かめの走り s | 持っていないもの・注意 |', '|---|---|---|---|---|---|---|---|---|', ...L.map(c => `| ${c.id} | ${esc(c.name)}${c.region === '日本' || c.kind === 'road' ? '' : `（${c.region}）`} | ${c.len} | ${c.lenRef ? pc(c.lenErr) : '公表なし'} | ${c.lack.includes('標高') ? '−' : (c.zMax - c.zMin).toFixed(0)} | ${/実測/.test(c.elev) ? '実測' : /粗い/.test(c.elev) ? '粗い' : 'なし'} | ${c.width ?? '既定'} | ${c.lap?.t ?? '×'} | ${[...(c.bad || []).map(b => `**${b}**`), ...(c.lack.length ? [`なし：${c.lack.join('・')}`] : []), ...(c.warn || [])].map(esc).join('、')} |`)].join('\n');
  const jp = C.filter(c => c.kind === 'circuit' && c.region === '日本'), ab = C.filter(c => c.kind === 'circuit' && c.region !== '日本'), rd = C.filter(c => c.kind === 'road'), ok = L => `${L.length} 本（合格 ${L.filter(c => c.ok).length}）`;
  fs.writeFileSync(path.join(DIR, 'README.md'), `# コースデータの一覧\n\n\`node tools/check_courses.mjs --write\` が作る。手で直さない。中身の細かい出典と確かさは、各ファイルの \`source\`・\`quality\`、機械で読む一覧は \`index.json\`。\n\n- 国内サーキット ${ok(jp)}、海外サーキット ${ok(ab)}、日本の峠・有料道路 ${ok(rd)}\n- 合格の条件：読める、周回は長さが公表と 5% 以内、勾配 25% 以内、${CAR} で1本走り切って、はみ出しが 1 m 以内\n- 道の長さは、どこからどこまでを数えるか（枝線・取り付け道路を含むか）で公表と変わるので、差は注意として書くだけ\n- 「確かめの走り」はシミュレーターの ${CAR} が走り切った秒数（周回は「お手本」、道は「ふだんの運転」）。実車のタイムではない\n- 標高「実測」＝国土地理院の数値標高モデル（地面の高さで、路面の測量ではない）。「粗い」＝約 79 m 格子の世界地形データで、勾配は目安。「なし」＝0 m で埋めてあり、平らなコースという意味ではない\n- 道幅「既定」＝データなし（読み込み側の 12 m で走る）。サーキットの幅の数字は平均値、道は国土地理院の幅員区分の代表値（どちらも推定を含む）\n- スタート位置は、ほとんどのサーキットで推定（いちばん長い直線の中ほど）\n- 使う条件：サーキットは © OpenStreetMap contributors、ODbL 1.0。峠は国土地理院（出典を書けば使える）。詳しくは \`../THIRD_PARTY.md\`\n\n## 国内サーキット\n\n${tab(jp)}\n\n## 日本の峠・有料道路\n\n${tab(rd)}\n\n## 海外サーキット\n\n${tab(ab)}\n`);
  console.log(`一覧 ${C.length} 本（合格 ${C.filter(c => c.ok).length}）`);
}
