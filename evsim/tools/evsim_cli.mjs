#!/usr/bin/env node
// evsim をコマンドで回す（2026-12-11）。Python などから JSON を渡して、結果を JSON / CSV で受け取るための入口。
//  使い方： node tools/evsim_cli.mjs in.json [-o out.json] [--csv out.csv] [--workers 4]
//           cat in.json | node tools/evsim_cli.mjs -          （標準入力から。結果は標準出力へ JSON）
//           node tools/evsim_cli.mjs --list                    （車・コース・走行サイクル・設定できる項目の一覧）
//  入力と出力の形は tools/SCHEMA.md。Python からの呼び方は tools/python/evsim.py
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), J = f => pathToFileURL(path.join(ROOT, 'js', f)).href;
const VERSION = 'evsim-cli/1.1';   // 1.1（2026-12-12）：params（evsim-params/1）、exportS、norun、出力に sim（js の指紋）

async function loadSim() {
  const spec = await import(J('spec.js')), mass = await import(J('mass.js')), run = await import(J('run.js')), th = await import(J('thermal.js')), inv = await import(J('inverter.js')), track = await import(J('track.js')), trn = await import(J('trans.js')), iw = await import(J('icewear.js')), cyc = await import(J('cycles.js'));
  return { ...spec, ...mass, ...run, ...th, ...inv, ...track, ...trn, ...iw, CYCLES: cyc.CYCLES, MANEUVERS: run.MANEUVERS };
}
const clone = o => JSON.parse(JSON.stringify(o));

// 設定の書き方（set の キー）
//  "veh.<名前>": 値     … S.veh の項目（例 "veh.fr": 1.1、"veh.wx": "rain"、"veh.devSize": "rule"）
//  "veh.<名前>*": 倍率   … 今の値に掛ける（例 "veh.CdA*": 0.9）
//  "tgt.m" / "tgt.front" / "tgt.h" / "tgt.Iz" … 車全体の質量 kg・前軸荷重比・重心高 mm・ヨー慣性 kg m²（部品の配置から合わせ直す）
//  "TH.<名前>": 値      … 熱モデルの定数（thermal.js の TH）
//  "ice.tq*": 倍率       … エンジンのトルク曲線全体に掛ける
//  "opt.<名前>": 値      … 走らせ方（planMul、style、road、airT、wind）
export function build(sim, run) {
  const S = sim.defaults(run.car || 'm3'), v = S.veh, set = run.set || {}, tg = {}, opt = { ...(run.opt || {}) }, TH = {};
  if (set['veh.trans'] != null) { if (!S.ice) throw new Error('エンジン車ではありません: veh.trans'); if (!sim.TRANS[set['veh.trans']]) throw new Error('知らない変速機: ' + set['veh.trans'] + '（mt・seq・dct・at・cvt）'); sim.setTrans(S, set['veh.trans']); }   // 変速機の入れ替え（2026-12-12）：ほかの ice.* より先に
  for (const [k, x] of Object.entries(set)) {
    const [g, ...rest] = k.split('.'), n = rest.join('.');
    if (k === 'veh.trans') continue;
    if (g === 'veh') { if (n.endsWith('*')) { const b = n.slice(0, -1); v[b] = (v[b] ?? 0) * x; } else v[n] = x; }
    else if (g === 'tgt') tg[n] = x;
    else if (g === 'TH') TH[n] = x;
    else if (g === 'ice') {   // ice.tq*（トルクの倍率）、ice.gears*（全段の倍率）、ice.gears（配列）、ice.final / ice.final*、ice.redline など
      if (!S.ice) throw new Error('エンジン車ではありません: ' + k);
      if (n === 'tq*') S.ice.TQ = S.ice.TQ.map(([r, q]) => [r, q * x]);
      else if (n === 'gears*') S.ice.gears = S.ice.gears.map(q => q * x);
      else if (n.endsWith('*')) { const b = n.slice(0, -1); if (typeof S.ice[b] !== 'number') throw new Error('知らない設定: ' + k); S.ice[b] *= x; }
      else { if (!(n in S.ice)) throw new Error('知らない設定: ' + k); S.ice[n] = x; }
    }
    else if (g === 'opt') opt[n] = x;
    else throw new Error('知らない設定: ' + k);
  }
  if (Object.keys(tg).length) {
    const P = sim.PRESETS[S.cls], d = sim.massProps(S);
    if (P.target) sim.calibrateBase(S, { ...P.target, ...tg });
    else {
      if (tg.m != null) v.m0 = v.m0 + (tg.m - d.m);
      if (tg.h != null) v.h0 = v.h0 + (tg.h - d.hs * 1000) * d.m / v.m0;
      if (tg.Iz != null) v.Iz0 = Math.max(300, v.Iz0 + (tg.Iz - d.Iz));
      if (tg.front != null) v.x0 = v.x0 - (tg.front - d.front / 100) * v.L * d.m / v.m0;
    }
  }
  return { S, opt, TH };
}

const num = x => (typeof x === 'number' ? (Number.isFinite(x) ? +x.toPrecision(6) : null) : x);
function summary(res, S, kind) {
  const dkm = res.dist == null ? null : kind === 'course' ? res.dist / 1000 : res.dist;   // コースは m、サイクルは km で入っている
  const o = {
    lap: num(res.lap), laps: res.laps?.map(num), failed: !!res.failed, vmax_kmh: num(res.vmax), ayMax_g: num(res.ay), axMax_g: num(res.axMax),
    Ekwh: num(res.Ekwh), Eregkwh: num(res.Eregkwh), dist_km: num(dkm), whkm: num(res.whkm ?? (dkm ? res.Ekwh * 1000 / dkm : null)),
    kmL: num(res.kmL), fuelL: num(res.fuelL), Pmax_kW: num(res.Pmax), t100: num(res.t100), offMax_m: num(res.offMax),
    secs: res.secs?.map(q => ({ n: q.n, t: num(q.t) })),
  };
  if (res.therm) o.therm = Object.fromEntries(Object.entries(res.therm).map(([k, x]) => [k, Array.isArray(x) ? x.map(num) : num(x)]));
  if (res.ext) o.ext = JSON.parse(JSON.stringify(res.ext, (k, x) => typeof x === 'number' ? num(x) : x));
  o.car = S.cls; o.pt = S.veh.pt;
  for (const k of Object.keys(o)) if (o[k] == null) delete o[k];
  return o;
}
const TRACE_KEYS = ['t', 's', 'v', 'thr', 'brk', 'ax', 'ay', 'Pel', 'gear', 'z', 'off', 'Tj', 'Tb', 'der', 'meas', 'x', 'y'];

export async function runOne(sim, run, TH0) {
  if (run._err) throw new Error(run._err);
  const r1 = await runOne0(sim, run, TH0); if (run.paramsUsed) r1.paramsUsed = run.paramsUsed; return r1;
}
async function runOne0(sim, run, TH0) {
  const t0 = Date.now();
  Object.assign(sim.TH, TH0);
  const { S, opt, TH } = build(sim, run); Object.assign(sim.TH, TH);
  const spec = { ...opt, laps: run.laps || 1 };
  if (run.course) spec.course = run.course; else if (run.cycle) spec.cycle = run.cycle; else if (run.man) spec.man = run.man; else spec.course = 'oka_lim';
  const ph = run.log ? await readLog(sim, run.log, spec.course) : null;   // 実走の記録（スマホ・RaceChrono の CSV／GPX）をコースの距離に合わせる
  if (run.norun) { const o = { id: run.id, ok: true, S: clone(S), opt, wall_s: +((Date.now() - t0) / 1000).toFixed(2) }; if (ph) o.log = logInfo(ph); return o; }   // 走らせず、設定を当てた車のデータだけ返す
  const tmax = run.tmax || (spec.cycle ? 4000 : spec.man ? 60 : 900 * spec.laps);
  const o = sim.runToEnd(clone(S), spec, tmax), out = { id: run.id, ok: true, res: summary(o.res, S, spec.course ? 'course' : spec.cycle ? 'cycle' : 'man') };
  if (run.life && S.veh.pt !== 'ice') {
    const ie = await sim.inverterEval(o.R.log, S, null), per = spec.course ? spec.laps : 1;
    out.life = Object.fromEntries(Object.entries(ie.dev).map(([k, d]) => [k, { D: num(d.D), tjPeak_C: num(d.tjPeak), loss_Wh: num(d.loss_Wh), repeatsToFailure: num(per / (d.D || 1e-300)) }]));
    out.life.note = 'D＝この走り1回で使う寿命の割合（Miner 則）。repeatsToFailure＝1周（サイクルは1回）あたりの D から出した、壊れるまでの回数';
  }
  if (run.life && S.veh.pt === 'ice') {   // エンジン車の負担（2026-12-12、icetherm.js・icewear.js）
    const dkm = spec.course ? (o.res.dist || 0) / 1000 : spec.cycle ? o.res.dist : (o.R.P.dist || 0) / 1000;
    const raw = sim.iceRaw(o.res, o.R.log, dkm), kind = S.veh.trans || 'mt';
    out.ice = { trans: kind, transEst: !!S.veh.transEst, metrics: sim.iceEval(raw, sim.iceRef(S.cls, kind))?.map(m => ({ k: m.k, n: m.n, x: num(m.x), wltcKm: num(m.wltcKm), lifePct: num(m.lifePct), ok: m.ok })),
      raw: JSON.parse(JSON.stringify(raw, (k, x) => typeof x === 'number' ? num(x) : x)), note: 'wltcKm＝同じ車・変速機で WLTC を走ったときの何 km 分の負担か。lifePct＝ふつうの交換の目安に対して何 % 使うか（オイル・クラッチ・ATF・パッド・タイヤだけ）' };
  }
  if (run.trace) {
    const step = typeof run.trace === 'number' ? run.trace : 0.5; let last = -1e9; const rows = [];
    for (const r of o.R.log) if (r.t - last >= step - 1e-9) { last = r.t; rows.push(TRACE_KEYS.map(k => k === 'meas' ? (r.meas ? 1 : 0) : num(r[k] ?? null))); }
    out.trace = { cols: TRACE_KEYS, units: ['s', 'm', 'km/h', '0-1', '0-1', 'g', 'g', 'kW', '', 'm', 'm', '°C', '°C', '0-1', '1=計測中', 'm', 'm'], rows };
  }
  if (ph) { const L = o.R.log.filter(r => r.meas).map(r => ({ x: r.s, v: r.v })), c = sim._cmp(ph, L, sim.getTrack(sim.COURSES.find(q => q.id === spec.course).track)); out.log = { ...logInfo(ph), rms_kmh: num(c?.rms), dv_kmh: num(c?.dv), dz_m: num(c?.dz), nCmp: c?.n }; }
  if (run.exportS) { out.S = clone(S); out.opt = opt; }   // 設定を当てた車のデータ（ブラウザの「自作の車」に読み込める形の中身）
  out.wall_s = +((Date.now() - t0) / 1000).toFixed(2);
  return out;
}

// 実走の記録：phonelog.js で読み、コースの距離 s（m）と速度 v（km/h）の列にする
async function readLog(sim, file, course) {
  if (!course) throw new Error('log はコースの走りだけ（course を指定）');
  if (!sim._ph) { const m = await import(J('phonelog.js')); sim._ph = m; sim._cmp = m.compareWithSim; }
  const C = sim.COURSES.find(q => q.id === course); if (!C) throw new Error('コースがありません: ' + course);
  const ph = sim._ph.phoneToCourse(sim._ph.parsePhoneLog(fs.readFileSync(file, 'utf8')), C.track);
  if (!ph?.L?.length) throw new Error('記録がコースの上に乗りませんでした: ' + file);
  return ph;
}
function logInfo(ph) { const step = Math.max(1, Math.ceil(ph.L.length / 2000)); return { n: ph.n, lap: num(ph.lap), nLaps: ph.nLaps, onTrack: num(ph.onTrack), cols: ['s', 'v', 'alt'], sv: ph.L.filter((_, i) => i % step === 0).map(r => [num(r.x), num(r.v), num(r.alt ?? null)]) }; }

// evsim-params/1：Python などで合わせた係数のファイル。{ format, car?, set:{...}, opt:{...}, meta:{...} }
//  base.params / runs[].params に、ファイルの場所（入力ファイルからの相対）か、中身をそのまま書く。配列で複数も可（後ろが優先）
function loadParams(p, dir) {
  if (p == null) return [];
  if (Array.isArray(p)) return p.flatMap(q => loadParams(q, dir));
  const o = typeof p === 'string' ? JSON.parse(fs.readFileSync(path.resolve(dir, p), 'utf8')) : p;
  if (o.format && o.format !== 'evsim-params/1') throw new Error('params の format は evsim-params/1: ' + (typeof p === 'string' ? p : ''));
  return [o];
}
function withParams(r, dir) {
  const P = loadParams(r.params, dir); if (!P.length) return r;
  const set = {}, opt = {}; let car;
  for (const o of P) { Object.assign(set, o.set || {}); Object.assign(opt, o.opt || {}); if (o.car) car = o.car; }
  const { params, ...rest } = r;
  return { ...rest, car: r.car ?? car, set: { ...set, ...(r.set || {}) }, opt: { ...opt, ...(r.opt || {}) }, paramsUsed: P.map(o => o.meta?.name || o.meta?.source || '(名前なし)') };
}
// シムの js の指紋（どの版の計算かを結果に残す）
function simHash() {
  const h = crypto.createHash('sha1'), d = path.join(ROOT, 'js');
  for (const f of fs.readdirSync(d).filter(f => f.endsWith('.js')).sort()) h.update(f).update(fs.readFileSync(path.join(d, f)));
  return h.digest('hex').slice(0, 12);
}

function toCSV(results) {
  const cols = ['id', 'ok', 'car', 'lap', 'failed', 'vmax_kmh', 'Ekwh', 'Eregkwh', 'dist_km', 'whkm', 'kmL', 'fuelL', 'life_SiC_D', 'life_IGBT_D', 'wall_s', 'err'];
  const q = x => x == null ? '' : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x);
  return [cols.join(','), ...results.map(r => cols.map(c => q(c === 'id' || c === 'ok' || c === 'wall_s' || c === 'err' ? r[c] : c === 'life_SiC_D' ? r.life?.SiC?.D : c === 'life_IGBT_D' ? r.life?.IGBT?.D : r.res?.[c])).join(','))].join('\n') + '\n';
}

async function listAll() {
  const sim = await loadSim(), S0 = sim.defaults('m3');
  return { cars: Object.keys(sim.PRESETS), courses: sim.COURSES.map(c => ({ id: c.id, name: c.name })), cycles: (sim.CYCLES || []).map(c => ({ id: c.id, name: c.name })), maneuvers: (sim.MANEUVERS || []).map(m => ({ id: m.id, name: m.name })), vehKeys: Object.keys(S0.veh), thKeys: Object.keys(sim.TH) };
}

// ---- 並列：worker_threads で走りを分ける（1本ずつ順に渡す）
if (!isMainThread) {
  const sim = await loadSim(), TH0 = { ...sim.TH };
  for (const f of workerData.courseFiles || []) sim.registerCourse(JSON.parse(fs.readFileSync(f, 'utf8')));
  parentPort.on('message', async run => { let r; try { r = await runOne(sim, run, TH0); } catch (e) { r = { id: run.id, ok: false, err: String(e?.message || e) }; } parentPort.postMessage(r); });
  parentPort.postMessage({ ready: true });
}

export async function runAll(input, { workers = 1, onDone } = {}) {
  const dir = input._dir || '.', base = withParams(input.base || {}, dir), files = (input.courseFiles || []).map(f => path.resolve(dir, f));
  const runs = input.runs.map((r0, i) => { let r; try { r = withParams(r0, dir); } catch (e) { r = { ...r0, params: undefined, _err: String(e?.message || e) }; }
    const pu = [...(base.paramsUsed || []), ...(r.paramsUsed || [])];
    return { ...base, ...r, car: r.car ?? base.car, set: { ...(base.set || {}), ...(r.set || {}) }, opt: { ...(base.opt || {}), ...(r.opt || {}) }, id: r.id ?? String(i), paramsUsed: pu.length ? pu : undefined, log: (r.log ?? base.log) ? path.resolve(dir, r.log ?? base.log) : undefined }; });
  const results = new Array(runs.length);
  const n = Math.max(1, Math.min(workers, runs.length));
  if (n === 1) {
    const sim = await loadSim(), TH0 = { ...sim.TH }; for (const f of files) sim.registerCourse(JSON.parse(fs.readFileSync(f, 'utf8')));
    for (let i = 0; i < runs.length; i++) { try { results[i] = await runOne(sim, runs[i], TH0); } catch (e) { results[i] = { id: runs[i].id, ok: false, err: String(e?.message || e) }; } onDone?.(i, results[i]); }
  } else {
    let next = 0;
    await Promise.all(Array.from({ length: n }, () => new Promise((res, rej) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { courseFiles: files } }); let cur = -1;
      const feed = () => { if (next >= runs.length) { w.terminate(); res(); return; } cur = next++; w.postMessage(runs[cur]); };
      w.on('message', m => { if (m.ready) return feed(); results[cur] = m; onDone?.(cur, m); feed(); });
      w.on('error', rej);
    })));
  }
  return { format: 'evsim-result/1', cli: VERSION, sim: simHash(), created: new Date().toISOString(), runs: results };
}

async function main() {
  const a = process.argv.slice(2); let inF = null, outF = null, csvF = null, workers = null;
  for (let i = 0; i < a.length; i++) { if (a[i] === '-o') outF = a[++i]; else if (a[i] === '--csv') csvF = a[++i]; else if (a[i] === '--workers') workers = +a[++i]; else if (a[i] === '--list') { console.log(JSON.stringify(await listAll(), null, 1)); return; } else inF = a[i]; }
  if (!inF) { console.error('使い方: node tools/evsim_cli.mjs in.json [-o out.json] [--csv out.csv] [--workers N]   （- で標準入力）'); process.exit(2); }
  const txt = inF === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(inF, 'utf8'), input = JSON.parse(txt);
  if (input.format && input.format !== 'evsim-run/1') throw new Error('入力の format は evsim-run/1');
  input._dir = inF === '-' ? process.cwd() : path.dirname(path.resolve(inF));
  const W = workers ?? input.workers ?? Math.max(1, Math.min(os.cpus().length - 1, 8));
  const t0 = Date.now(), total = input.runs.length; let k = 0;
  const out = await runAll(input, { workers: W, onDone: () => { k++; if (outF || csvF) process.stderr.write(`\r${k}/${total}`); } });
  out.wall_s = +((Date.now() - t0) / 1000).toFixed(1);
  if (outF || csvF) process.stderr.write('\n');
  const js = JSON.stringify(out);
  if (outF) fs.writeFileSync(outF, js); if (csvF) fs.writeFileSync(csvF, toCSV(out.runs));
  if (!outF) process.stdout.write(js + '\n');
}
if (isMainThread && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
