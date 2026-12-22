# Python との受け渡し：PC での使い方（Windows、2026-12-12）

前提：`car_sim_full/evsim` を `C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full` にコピー済み（`PC_SETUP.md` の 1.）。Node.js 22 以上と Python 3.9 以上。pandas はあれば表で返る（なくても動く）。

## 1. まず動くか

```bat
cd C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full
python tools\python\example_sweep.py
python tools\python\example_fit_roundtrip.py
```

2本目は「作り物の記録 → Python で係数を合わせる → JSON に保存 → シムに戻して確認」の往復。4コアで2〜3分。結果は `tools\python\out\` にできる。

## 2. 自分のスクリプトから

```python
import sys; sys.path.insert(0, r"C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full\tools\python")
import evsim

# 一括で回す
rs = evsim.run([{"car": "nvan", "course": "oka_lim"}, {"car": "nvan", "course": "oka_lim", "set": {"tgt.m": 1250}}])

# 実走の記録に合わせる（RaceChrono の CSV v3 やスマホの CSV。緯度・経度・時刻の列が要る）
f = evsim.fit(lambda x: {"car": "nvan", "course": "oka_lim", "set": x, "log": r"D:\logs\okayama.csv"},
              lambda r: r["log"]["rms_kmh"],
              {"veh.fr*": (0.85, 1.15), "opt.planMul": (0.75, 1.0)})
st, op = evsim.split_x(f["x"])
evsim.save_params("nvan_okayama.json", st, op, car="nvan", meta={"name": "岡山 実走"})

# 合わせた値で走らせる
evsim.run([{"course": "oka_lim", "params": "nvan_okayama.json", "trace": 0.1}])
```

## 3. 結果の戻し先

| 戻し先 | やり方 |
|---|---|
| シム（CLI・Python） | `"params": "ファイル.json"` を走りに書く |
| ブラウザの画面 | `evsim.export_preset("presets.json", [("名前", {"params": "ファイル.json"})])` → 画面の「読み込み」。運転の余裕は画面で別に設定 |
| OpenModelica | `evsim.to_modelica_table(trace, "x.txt", ["v", "Pel"])` → CombiTimeTable（`tableOnFile=true`、`tableName="tab1"`）。読み込みは未確認 |

形の説明は `tools/SCHEMA.md`。
