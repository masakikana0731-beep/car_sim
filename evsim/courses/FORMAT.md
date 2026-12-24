# コースファイルの形式（evsim-course/1）

`courses/<id>.json` に 1 コース。作る道具は下の「作り方」。手で書いてもよい。入っているコースの一覧は `README.md`（人が読む）と `index.json`（機械が読む）。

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
| region / license / lenRefSrc / quality | 参考（国、使う条件、公表の長さの出典、形・向き・スタート・道幅・標高それぞれの確かさ）。読み込みには使わない（2026-12-24） |

## 読み込み

- ブラウザ：画面の「コースを読み込む」でファイルを選ぶ（同じ形式なら何本でも）
- Node：`import { registerCourse } from './js/track.js'; registerCourse(JSON.parse(fs.readFileSync('courses/suzuka.json')))`
- CLI：`node tools/evsim_cli.mjs` の入力に `"courseFiles": ["courses/suzuka.json"]`

## 確かめ方

組み込みの岡山・暗峠をこの形式に書き出して読み直すと、ラップは 0.1〜0.5% の差で一致した（2026-12-11、sig 1）。

## 作り方（2026-12-24）

| 道具 | 何から | 読む一覧 |
|---|---|---|
| `tools/import_circuits.mjs --src <フォルダ>` | Open Racetrack DB（OpenStreetMap 由来）を手元に複製したもの。日本の標高は国土地理院、海外は粗い地形データ | `circuits.json` |
| `tools/fetch_pass.mjs` | 国土地理院の道路中心線と標高だけ。日本の道ならどこでも | `passes.json` |
| `tools/fetch_course.mjs` | OpenStreetMap（Overpass）と標高API | `sources.json` |

- どれも一覧に1件足せば新しいコースを作れる。`fetch_pass.mjs` は通る点を2〜3個、だいたいの緯度経度で書けばよい
- 作ったら `node tools/check_courses.mjs --write --only <id>` で確かめる（長さ・勾配・1本走らせる。`index.json` と `README.md` も直る）
- プロキシの中では `NODE_USE_ENV_PROXY=1` を付ける。取った地図と標高は `.cache/` に残る（git には入れない）
- `sources.json`・`circuits.json`・`passes.json`・`index.json` はコースではない。フォルダを丸ごと読むときは除く（`index.json` の `file` を使うのが楽）
