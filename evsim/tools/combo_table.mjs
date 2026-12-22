// 最初から入っている車の「曲がりながらの限界の倍率」（combocal.js）を前もって計算して js/combo_table.js に書く（2026-12-14）
//  使い方：node tools/combo_table.mjs   諸元（spec.js）を変えたら作り直す（作り直さなくても結果は同じ、初回が遅くなるだけ）
import fs from 'fs'; import path from 'path'; import { fileURLToPath, pathToFileURL } from 'url';
const R0 = path.dirname(path.dirname(fileURLToPath(import.meta.url))), J = f => pathToFileURL(path.join(R0, 'js', f)).href;
fs.writeFileSync(path.join(R0, 'js/combo_table.js'), '// 前もって計算した曲がりながらの限界の倍率（combocal.js）。tools/combo_table.mjs で作り直す。手で編集しない\nexport const TABLE = {};\n');
const { defaults, PRESETS } = await import(J('spec.js')), { buildGGV } = await import(J('ggv.js')), { massProps } = await import(J('mass.js')), C = await import(J('combocal.js'));
const T = {}, ids = process.argv[2] ? process.argv[2].split(',') : Object.keys(PRESETS);
for (const id of ids) {
  const t0 = Date.now(), S = defaults(id); if (S.veh.comboCal === 'off') continue;
  const gg = buildGGV(S, massProps(S), 1, {}); if (!gg.combo) continue;
  const r = x => Math.round(x * 1e4) / 1e4, slim = rows => rows.map(R => ({ u0: r(R.u0), u: r(R.u), pts: R.pts.map(p => ({ u: r(p.u), f: r(p.f), k: r(p.k) })) }));
  T[C.hashKey(C.comboKey(S))] = { id, a: slim(gg.combo.a), b: slim(gg.combo.b) };
  console.error(id, ((Date.now() - t0) / 1000).toFixed(1) + 's');
}
fs.writeFileSync(path.join(R0, 'js/combo_table.js'), '// 前もって計算した曲がりながらの限界の倍率（combocal.js）。tools/combo_table.mjs で作り直す。手で編集しない\n// ' + new Date().toISOString() + '\nexport const TABLE = ' + JSON.stringify(T) + ';\n');
console.log(Object.keys(T).length + ' 台');
