// 最初から入っている車の「曲がりながらの限界の倍率」（combocal.js）を前もって計算して js/combo_table.js に書く（2026-12-14）
//  使い方：node tools/combo_table.mjs           作り直す（4並列で1〜2分）
//          node tools/combo_table.mjs --check   いまの表が、いまの計算と合っているかだけ調べる（合わなければ終了コード 1）
//  諸元（spec.js）や物理（physics.js・tire_mf.js・ggv.js・combocal.js など）を変えたら作り直す。
//  諸元が変わると鍵が外れて「遅くなるだけ」だが、物理だけ変えたときは鍵が合ったまま古い値が使われ、タイムがずれる（2026-12-22 に起きた）
//  2026-12-23：画面は気温・風の欄（既定 25 ℃・0 m/s）を S.veh に重ねるので鍵が合わず、画面では一度も表が使われていなかった。
//   CLI の条件（指定なし）と画面の既定の条件の2通りを作る。値は丸めない（その場で計算したときとタイムが完全に同じになる）
import fs from 'fs'; import os from 'os'; import path from 'path'; import { fork } from 'child_process'; import { fileURLToPath, pathToFileURL } from 'url';
const ME = fileURLToPath(import.meta.url), R0 = path.dirname(path.dirname(ME)), J = f => pathToFileURL(path.join(R0, 'js', f)).href, OUT = path.join(R0, 'js/combo_table.js');
const { defaults, PRESETS } = await import(J('spec.js')), C = await import(J('combocal.js')), { TABLE } = await import(J('combo_table.js')), { withEnv } = await import(J('run.js'));
const ENV = { cli: {}, ui: { airT: 25, wind: 0 } };
if (process.send) {   // 子：1台・1条件ずつ計算して返す
  const { buildGGV } = await import(J('ggv.js')), { massProps } = await import(J('mass.js'));
  for (const k of Object.keys(TABLE)) delete TABLE[k];
  process.on('message', ({ id, env }) => {
    const t0 = Date.now(), S = withEnv(defaults(id), ENV[env]), gg = S.veh.comboCal === 'off' ? {} : buildGGV(S, massProps(S), 1, {});
    process.send({ id, env, s: (Date.now() - t0) / 1000, key: C.hashKey(C.comboKey(S)), row: gg.combo ? { id, env, a: gg.combo.a, b: gg.combo.b } : null });
  });
  process.send({ ready: 1 });
} else {
  const check = process.argv.includes('--check'), jobs = Object.keys(PRESETS).flatMap(id => Object.keys(ENV).map(env => ({ id, env }))), order = jobs.map(j => j.id + j.env), got = [];
  await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, () => new Promise((res, rej) => {
    const p = fork(ME), next = () => { const j = jobs.shift(); if (j) p.send(j); else { p.disconnect(); res(); } };
    p.on('error', rej); p.on('exit', c => c && rej(new Error('子が止まりました ' + c)));
    p.on('message', m => { if (!m.ready) { console.error(m.id, m.env, m.s.toFixed(1) + 's'); if (m.row) got.push(m); } next(); });
  })));
  got.sort((a, b) => order.indexOf(a.id + a.env) - order.indexOf(b.id + b.env));
  const T = Object.fromEntries(got.map(m => [m.key, m.row]));
  if (check) {
    const bad = got.filter(m => JSON.stringify(TABLE[m.key]) !== JSON.stringify(m.row)).map(m => m.id + '/' + m.env);
    console.log(bad.length ? `古い、または無い：${bad.join(' ')}\n作り直してください：node tools/combo_table.mjs` : `${got.length} 件とも、いまの計算と一致`); process.exitCode = bad.length ? 1 : 0;
  } else {
    fs.writeFileSync(OUT, '// 前もって計算した曲がりながらの限界の倍率（combocal.js）。tools/combo_table.mjs で作り直す。手で編集しない\n// ' + new Date().toISOString() + '\nexport const TABLE = {\n' + Object.entries(T).map(([k, r]) => JSON.stringify(k) + ':' + JSON.stringify(r)).join(',\n') + '\n};\n');
    console.log(Object.keys(T).length + ' 件');
  }
}
