# 車体の作り方（Blender）

`js/body3d/*.js`（描画専用の車体）を作り直すための道具。アプリを動かすだけなら要らない。

- `cars.py`：車種ごとの寸法・輪郭・灯火など。形を直すときは、まずここ。
- `carlib.py`：共通の道具（車体の曲面、窓、くぼみ、陰りの焼き込み、面を減らす処理）。
- `glb2js.py`：できた GLB を、`js/body3d.js` が読む形に詰める。

```
python3.13 -m venv v && v/bin/pip install bpy numpy          # Blender 5.3.1 で確認
v/bin/python cars.py gr86 /tmp/gr86                           # /tmp/gr86.glb（--blend で Blender のファイルも残す）
v/bin/python glb2js.py /tmp/gr86.glb ../../js/body3d/gr86.js
```

- 車種の名前：gr86 kei sakura nvan nvane vitz std atto3 i5n m3 pre gt3 fe3 f2004。Model 3 AWD は m3 と同じ形を使う。
- `cars.py` の寸法（全長・全幅・全高・軸距など）を変えたら、`js/body3d.js` の `CAR` の表も同じ値に直す。
- 形は公表寸法に合わせた近似で、図面・実車の計測データ・他人の3Dモデル・ロゴは使っていない。
- 走りの計算（CdA など）は、この形を使わない。
