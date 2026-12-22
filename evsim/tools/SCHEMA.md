# evsim の受け渡し（Python などから使う）

シムは Node.js（22 以上）で動きます。外のプログラムとは **JSON を渡して JSON（か CSV）を受け取る** だけです。

```
node tools/evsim_cli.mjs 入力.json -o 結果.json [--csv 要約.csv] [--workers N]
node tools/evsim_cli.mjs - < 入力.json            # 標準入力から。結果は標準出力
node tools/evsim_cli.mjs --list                    # 車・コース・サイクル・設定できる項目の一覧
```

`--workers` は同時に走らせる数（既定：CPU の数−1、最大 8）。1本の走りは 1 コアで動きます。

## 入力（evsim-run/1）

```json
{
  "format": "evsim-run/1",
  "base": { "car": "m3", "set": { "veh.crr*": 1.1 } },
  "courseFiles": ["courses/suzuka.json"],
  "runs": [
    { "id": "基準", "course": "oka_lim" },
    { "id": "重い", "course": "oka_lim", "set": { "tgt.m": 1950 } },
    { "id": "雨",   "course": "oka_lim", "set": { "veh.wx": "rain" } },
    { "id": "WLTC", "cycle": "wltc", "life": true },
    { "id": "記録", "course": "oka_lim", "trace": 0.1 }
  ]
}
```

| キー | 意味 |
|---|---|
| `base` | すべての走りに共通の設定（各走りの値が優先。`set` と `opt` は混ぜる） |
| `courseFiles` | 外から読むコースのファイル（evsim-course/1、`courses/FORMAT.md`）。入力ファイルからの相対パス |
| `runs[].id` | 名前（省略すると番号） |
| `runs[].car` | 車（`--list` の `cars`：kei std pre gr86 m3 sakura m3awd atto3 i5n gt3 fe3 vitz nvan nvane） |
| `runs[].course` / `cycle` / `man` | どれか1つ。コース（`oka_lim` など）、走行モード（`wltc` `jc08` など）、運動の試験（`--list` の `maneuvers`） |
| `runs[].laps` | 周回数（既定 1） |
| `runs[].set` | 車の変更（下の表） |
| `runs[].opt` | 走らせ方（`planMul` 運転の余裕（コーナーで使う横Gの倍率）、`style` 運転の型、`esc` など） |
| `runs[].life` | true でインバーターの寿命の消費も計算（EV のみ） |
| `runs[].trace` | 数値（秒）を入れるとその間隔で記録を返す（0.1 なら 10 Hz） |
| `runs[].tmax` | 打ち切り時間（秒） |
| `runs[].params` | 合わせた係数のファイル（evsim-params/1、下）。場所（入力ファイルからの相対）か中身。配列なら後ろが優先。`base` にも書ける |
| `runs[].log` | 実走の記録（スマホ・RaceChrono の CSV、GPX）。コースの走りだけ。結果に `log`（下）が付く |
| `runs[].exportS` | true で、設定を当てた車のデータ `S` と走らせ方 `opt` を結果に付ける |
| `runs[].norun` | true で走らせず、`S`・`opt`（と `log` の読み取り）だけ返す。速い |

### set の書き方

| 書き方 | 例 | 意味 |
|---|---|---|
| `veh.名前` | `"veh.CdA": 0.55` | 車の値を置きかえる（名前は `--list` の `vehKeys`） |
| `veh.名前*` | `"veh.fr*": 1.05` | 車の値に掛ける |
| `tgt.m` `tgt.front` `tgt.h` `tgt.Iz` | `"tgt.m": 1950` | 質量 kg・前の重さの割合（0〜1）・重心高 mm・ヨー慣性 kg·m²。部品の重さを合わせ直す |
| `TH.名前` | `"TH.Tamb": 35` | 熱の設定（`--list` の `thKeys`） |
| `ice.tq*` `ice.gears*` `ice.final` `ice.final*` `ice.redline` | `"ice.final": 4.3` | エンジン車：トルクの倍率、全段の倍率、最終減速比など |
| `opt.名前` | `"opt.planMul": 0.9` | `runs[].opt` と同じ |

天候は `"veh.wx"`：mild hot cold drizzle rain heavy（または `veh.rain` 雨量 mm/h・`veh.airT`・`veh.trackT`）。

知らない名前はその走りだけエラーになります（`ok: false`、`err` に理由）。

値の優先順：`base.params` → `base.set` → `runs[].params` → `runs[].set`（後ろが勝つ）。`opt` も同じ。車は `runs[].car` → params の `car` → `base.car`。

## 合わせた係数（evsim-params/1）— Python からシムに戻すとき

```json
{ "format": "evsim-params/1", "car": "m3",
  "set": { "veh.fr*": 1.04 },
  "opt": { "planMul": 0.918 },
  "meta": { "name": "岡山 12/14", "source": "記録.csv", "rms_kmh": 0.93, "created": "…", "by": "python" } }
```

`set` と `opt` は上の `runs[].set`・`runs[].opt` と同じ書き方。`meta` は自由（シムは名前を結果の `paramsUsed` に残すだけ）。
Python では `evsim.save_params()` で書き、`{"params": "ファイル.json"}` で使う。

ブラウザに戻すとき：`evsim.export_preset()` が「自作の車」の書き出しと同じ形（`evsim-presets`）のファイルを作る。画面の「読み込み」で入る。走らせ方（`opt`、運転の余裕など）は車のデータに入らないので、画面で別に合わせる（ファイルの `meta.opt_not_included` に控えあり）。

## 出力（evsim-result/1）

```json
{ "format": "evsim-result/1", "wall_s": 12.3,
  "runs": [ { "id": "基準", "ok": true, "wall_s": 4.1,
              "res": { "lap": 121.58, "Ekwh": 2.95, "whkm": 791, "vmax_kmh": 205, "secs": [{"n":"1コーナー","t":12.56}], "ext": {...} },
              "life": { "SiC": { "D": 8.8e-6, "tjPeak_C": 131, "loss_Wh": 92, "repeatsToFailure": 113494 }, "IGBT": {...} },
              "trace": { "cols": ["t","s","v",...], "units": ["s","m","km/h",...], "rows": [[0,0,120,...], ...] } } ] }
```

`res` の主な項目（ない項目は省く）

| 項目 | 単位 | 意味 |
|---|---|---|
| `lap` / `laps` | s | 1周目のタイム / 各周 |
| `failed` | | 走り切れなかった（コースアウトなど） |
| `Ekwh` / `Eregkwh` | kWh | 電池から出した量 / 回生で戻した量（エンジン車は燃料を電気に換算しない） |
| `dist_km` `whkm` | km, Wh/km | 距離と電費 |
| `kmL` `fuelL` | km/L, L | エンジン車の燃費と燃料 |
| `vmax_kmh` `ayMax_g` `axMax_g` `Pmax_kW` `t100` `offMax_m` | | 最高速・最大横G・最大前後G・最大出力・0-100 km/h・道の端からのはみ出し |
| `secs` | s | 区間タイム |
| `therm` | | 温度（インバーター・モーター・電池） |
| `ext` | | 天候・タイヤ温度・ブレーキ・電池・燃料の詳しい値。`ext.energy` はエネルギーの行き先（kWh） |

出力の先頭の `sim` は、シムの js ファイルの指紋（12 桁）。js が変わると変わるので、どの版の計算かが分かる。`cli` は CLI の版（今は `evsim-cli/1.1`）。

`log` を付けた走りの結果：`log.rms_kmh`（同じ距離での速度の差の二乗平均）、`dv_kmh`（記録−シムの平均）、`dz_m`（標高の差の平均）、`lap`（記録から取った最速の1周）、`onTrack`（コースの上に乗った点の割合）、`sv`（距離にそろえた記録 `[s m, v km/h, alt m]`、多くても 2000 点）。

`trace.cols`：t 時刻、s 距離、v 速度、thr アクセル、brk ブレーキ、ax ay 前後・横G、Pel 電力、gear、z 標高、off 中心線からのずれ、Tj Tb 素子・電池の温度、der 出力の絞り、meas 計測中（1）、x y 位置（m）

## Python から

`tools/python/evsim.py`（pandas があれば表で返す。なくても動く）

```python
import evsim
rs = evsim.run([{"car": "m3", "course": "oka_lim"}, {"car": "gr86", "course": "oka_lim"}])
print([r["res"]["lap"] for r in rs])

df = evsim.sweep({"car": "m3", "course": "oka_lim"}, {"veh.fr*": [0.95, 1, 1.05], "tgt.m": [1750, 1850, 1950]})
print(df[["veh.fr*", "tgt.m", "lap", "Ekwh"]])

tr = evsim.trace_table(evsim.run([{"car": "m3", "course": "oka_lim", "trace": 0.1}])[0])   # 記録を表に
```

Node の場所は環境変数 `EVSIM_NODE` で変えられます。例は `tools/python/example_sweep.py`。

### Python の道具（2026-12-12 追加）

| 関数 | すること |
|---|---|
| `fit(make_run, cost, bounds, n=5, rounds=3)` | 係数を合わせる。n×n の格子をまとめて並列に回し、良い所へ狭めて rounds 回。scipy 不要 |
| `split_x(x)` | fit の結果を `set` と `opt` に分ける |
| `save_params(path, set, opt, car, meta)` / `load_params(path)` | evsim-params/1 の読み書き |
| `export_preset(path, [("名前", 走り), ...])` | ブラウザの「自作の車」に読み込めるファイルを書く |
| `log_table(r)` | `log` 付きの結果から、距離にそろえた実走の記録を表に |
| `resample(rows, on="s", step=5)` | 記録を距離（または時刻 `on="t"`）の等間隔にそろえる |
| `to_modelica_table(rows, path, cols, name)` | OpenModelica の CombiTimeTable が読む `#1` 形式の表に書く（OpenModelica での読み込みは未確認） |

往復の例は `tools/python/example_fit_roundtrip.py`：作り物の記録（答え：グリップ×1.04、運転の余裕 0.92）から、Python が 73 本回して グリップ×1.04・余裕 0.918 を見つけ、JSON に保存 → シムに戻して記録との速度の差 0.93 km/h（元の値のままだと 1.55 km/h）。4 コアで約 2 分半（2026-12-12、クラウドで確認）。

注意：グリップと運転の余裕はどちらもコーナーの速さを変えるので、記録によっては分けきれない。作り物では分けられたが、本物の記録で分けられるかは未確認。

## 解析の道具（tools/analyze.mjs）

```
node tools/analyze.mjs energy gr86 oka_lim                 エネルギーの行き先
node tools/analyze.mjs sens m3 oka_lim                     感度（各項目 ±5%）
node tools/analyze.mjs best m3 oka_lim                     運転の余裕を振った区間ベスト
node tools/analyze.mjs diff m3 gr86 oka_lim                タイム差を局面・区間に分ける
node tools/analyze.mjs opt gr86 oka_lim --key ice.final --range 3.4,4.8
node tools/analyze.mjs fit m3 oka_lim 記録.csv [--mu]      スマホ・RaceChrono の記録に合う運転の余裕
```

どれも `--set '{"veh.fr*":1.05}'`・`--workers N`・`--json`・`--courses a.json,b.json` が使えます。
