"""例：Python とシムの往復（2026-12-12）。PC では  python tools/python/example_fit_roundtrip.py

  1. 「実走の記録」を用意する（ここでは本物がないので、答えの分かっている作り物を作る）
  2. Python からシムを何十本も回して、記録に合うタイヤのグリップ（veh.fr*）と運転の余裕（planMul）を探す
  3. 見つけた値を evsim-params/1 の JSON に保存する
  4. その JSON をシムに戻して走らせ、合っているか確かめる
  5. ブラウザの「自作の車」に読み込めるファイルと、OpenModelica 用の表も書く

本物の記録を使うときは、手順1を飛ばして LOG にスマホ／RaceChrono の CSV（緯度・経度・時刻・速度の列）を入れる。
"""
import csv
import math
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import evsim

OUT = Path(__file__).parent / "out"
OUT.mkdir(exist_ok=True)
CAR, COURSE = "m3", "oka_lim"
TRUE = {"veh.fr*": 1.04, "opt.planMul": 0.92}   # 作り物の記録の「答え」
LOG = OUT / "fake_log_okayama.csv"              # 本物を使うならここを書き換える


def make_fake_log(path):
    """シムの走りを、スマホの記録のような CSV（time, lat, lon, speed km/h, alt）にする。位置に ±1 m、速度に ±1 km/h ほどの揺れを足す。"""
    r = evsim.run([{"car": CAR, "course": COURSE, "set": TRUE, "trace": 0.1}])[0]
    tr = evsim.trace_table(r)
    rows = tr.to_dict("records") if hasattr(tr, "to_dict") else tr
    # js/phonelog.js の GEO.okayama（コースの座標 ↔ 緯度経度）の逆
    lat0, lon0, ax, bx, ay, by = 34.9199087, 134.224408, 1.0000709, 262.04, .9932003, -506.995
    D, RE = math.pi / 180, 6378137
    rnd = random.Random(1)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["time", "lat", "lon", "speed (km/h)", "alt"])
        for q in rows:
            x, y = q["x"] + rnd.gauss(0, .7), q["y"] + rnd.gauss(0, .7)
            xe, ys = (x - bx) / ax, (-y - by) / ay
            lon = lon0 + xe / (D * RE * math.cos(lat0 * D))
            lat = lat0 - ys / (D * RE)
            w.writerow([f"{q['t']:.2f}", f"{lat:.7f}", f"{lon:.7f}", f"{q['v'] + rnd.gauss(0, .7):.2f}", f"{q['z']:.1f}"])
    return r["res"]["lap"]


if __name__ == "__main__":
    if not LOG.exists() or LOG.name.startswith("fake"):
        lap_true = make_fake_log(LOG)
        print(f"1. 作り物の記録: {LOG.name}（答え {TRUE}、ラップ {lap_true:.2f} s）")

    print("2. 記録に合う値を探す（速度の差の RMS が小さいもの）")
    fit = evsim.fit(lambda x: {"car": CAR, "course": COURSE, "set": x, "log": str(LOG)},
                    lambda r: r["log"]["rms_kmh"] if not r["res"].get("failed") else float("inf"),
                    {"veh.fr*": (0.90, 1.15), "opt.planMul": (0.80, 1.00)}, n=5, rounds=3)
    st, op = evsim.split_x(fit["x"])
    print(f"   見つけた値 {fit['x']}  RMS {fit['cost']:.2f} km/h")

    pf = OUT / "fit_m3_okayama.json"
    evsim.save_params(pf, st, op, car=CAR, meta={"name": "岡山 合わせ（例）", "source": LOG.name, "rms_kmh": round(fit["cost"], 3),
                                                  "method": "evsim.fit 格子 5×5×3回"})
    print(f"3. 保存: {pf.name}")

    r = evsim.run([{"id": "合わせた値", "course": COURSE, "params": str(pf), "log": str(LOG)},
                   {"id": "元の値", "car": CAR, "course": COURSE, "log": str(LOG)}], full=True)
    print(f"4. シムに戻して確認（シムの版 {r['sim']}）")
    for q in r["runs"]:
        print(f"   {q['id']}: ラップ {q['res']['lap']:.2f} s  記録との RMS {q['log']['rms_kmh']:.2f} km/h  記録のラップ {q['log']['lap']:.2f} s  使った params {q.get('paramsUsed')}")

    evsim.export_preset(OUT / "evsim_presets_fit.json", [("M3 岡山合わせ", {"course": COURSE, "params": str(pf)})])
    print("5. ブラウザ用: out/evsim_presets_fit.json（画面の「読み込み」で自作の車に入る。運転の余裕は入らない）")
    tr = evsim.trace_table(evsim.run([{"course": COURSE, "params": str(pf), "trace": 0.1}])[0])
    n = evsim.to_modelica_table(tr, OUT / "m3_okayama_modelica.txt", ["v", "Pel", "ax", "ay"], name="evsim")
    print(f"   OpenModelica 用: out/m3_okayama_modelica.txt（{n} 行、列 t v Pel ax ay）")
