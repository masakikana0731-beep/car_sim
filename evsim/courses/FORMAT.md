# コースファイルの形式（evsim-course/1）

`courses/<id>.json` に 1 コース。`tools/fetch_course.mjs` が作る。手で書いてもよい。

| キー | 中身 |
|---|---|
| format | `"evsim-course/1"`（必須） |
| id | 英数字。コースの id は `<id>_ref`・`<id>_lim`（周回）、`<id>_nor`・`<id>_lim`・`<id>_dn`（道） |
| name | 表示名 |
| closed | true＝周回コース、false＝両端のある道（上り向きに並べる。下りは自動で逆向き） |
| pts | `[緯度, 経度, 標高m]` を走る向きに並べた中心線。周回はコントロールラインから。10m おき程度 |
| width | 全幅 m。数値、または `[[通過距離m, 全幅m], ...]` の表。無ければ周回 12m・道 6m（推定） |
| surf | 任意。`[[通過距離m, "asphalt"|"concrete"|"cobblestone"], ...]` |
| vLimit | 任意。道の「ふだんの運転」の上限速度 km/h（既定 40） |
| sections | 任意。`[[通過距離m, "区間名"], ...]` |
| kerb | 任意。周回コースで、道幅（width）の端より外に使える縁石の幅 m（既定 0）。限界・お手本のラインは、車の中心が端から 半幅＋0.2（外側）／半幅（内側）−kerb まで寄る（2026-12-12） |
| sig | 任意。中心線をならす強さ（既定：周回 9、道 3。既にならした点なら 1） |
| courses | 任意。走らせ方の一覧を自分で決めるとき（COURSES と同じ形） |
| lenRef / lenOsm / source | 参考（公表の長さ、取った長さ、出典） |

## 読み込み

- ブラウザ：画面の「コースを読み込む」でファイルを選ぶ（同じ形式なら何本でも）
- Node：`import { registerCourse } from './js/track.js'; registerCourse(JSON.parse(fs.readFileSync('courses/suzuka.json')))`
- CLI：`node tools/evsim_cli.mjs` の入力に `"courseFiles": ["courses/suzuka.json"]`

## 確かめ方

組み込みの岡山・暗峠をこの形式に書き出して読み直すと、ラップは 0.1〜0.5% の差で一致した（2026-12-11、sig 1）。
