#!/usr/bin/env node
// エンジン車の負担の基準（WLTC を1回走った値）を作る（2026-12-12）：node tools/ice_ref.mjs [--workers 4]
//  車（エンジン車の全部）×変速機（mt・seq・dct・at・cvt）ごとに、暖まった状態で WLTC を1回。結果を js/icerefdata.js に書く
import fs from 'fs'; import path from 'path'; import { fileURLToPath, pathToFileURL } from 'url';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), J = f => pathToFileURL(path.join(ROOT, 'js', f)).href;
const strip = r => { const o = { ...r }; delete o.hist; delete o.ev; return o; };
if (isMainThread) {
  const { PRESETS } = await import(J('spec.js'));
  const cars = Object.keys(PRESETS).filter(k => PRESETS[k].veh?.pt === 'ice'), kinds = ['mt', 'seq', 'dct', 'at', 'cvt'];
  const jobs = cars.flatMap(c => kinds.map(k => ({ car: c, kind: k }))), nW = +(process.argv[process.argv.indexOf('--workers') + 1] || 4) || 4, out = {};
  let next = 0; await Promise.all(Array.from({ length: nW }, () => new Promise(res => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: {} });
    const go = () => { if (next >= jobs.length) { w.terminate(); res(); return; } w.postMessage(jobs[next++]); };
    w.on('message', m => { out[m.car + ':' + m.kind] = m.raw; console.error(m.car, m.kind, m.kmL?.toFixed?.(2), m.err || ''); go(); }); go();
  })));
  const keys = Object.keys(out).sort(), body = keys.map(k => `  ${JSON.stringify(k)}: ${JSON.stringify(out[k])},`).join('\n');
  fs.writeFileSync(path.join(ROOT, 'js', 'icerefdata.js'), `// エンジン車の負担の基準：WLTC を1回（暖まった状態で走り出し）走ったときの値。tools/ice_ref.mjs が作る（${new Date().toISOString().slice(0, 10)}）。手で直さない\n// 変速機を入れ替えた値（実車にない組み合わせ）も入っている。WLTC 換算 km の分母に使う\nexport const REF = {\n${body}\n};\n`);
} else {
  const { defaults } = await import(J('spec.js')), { runToEnd } = await import(J('run.js')), { setTrans } = await import(J('trans.js')), { iceRaw } = await import(J('icewear.js'));
  parentPort.on('message', ({ car, kind }) => {
    try { const S = defaults(car); setTrans(S, kind); const { R, res } = runToEnd(S, { cycle: 'wltc' }, 4000); const raw = iceRaw(res, R.log, res.dist); parentPort.postMessage({ car, kind, kmL: res.kmL, raw: { ...strip(raw), kmL: res.kmL } }); }
    catch (e) { parentPort.postMessage({ car, kind, err: String(e), raw: null }); }
  });
}
