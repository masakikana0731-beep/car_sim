"""実際の日の天気（meteostat の観測値）で、1時間ごとのタイムを出す。走りの計算は Node.js で、ブラウザ版と同じ式。

    python weather.py 入力.json 出力.json

路面の水：雨でたまり、流れ、乾く。たまった水の深さに合う雨の強さを、ブラウザ版の雨のモデルに渡す。
"""
from __future__ import annotations

import datetime as dt
import math
import os

import numpy as np

from common import chart, run, say

HOURS = range(8, 18)
TXD = 0.5                       # 路面のきめにたまる水 [mm]（ブラウザ版と同じ推定値）


def film(rain):
    """降り続いたときに、きめの上に出る水の深さ [mm]（Gallaway の式、ブラウザ版 ext.js と同じ）。"""
    if rain <= 0:
        return 0.0
    t, L, I = TXD / 25.4, 7 / 0.3048, rain / 25.4
    return max(0.0, 3.38e-3 * t ** 0.11 * L ** 0.43 * I ** 0.59 * 50 ** 0.42 - t) * 25.4


def evap(T, rh, wind, sun):
    """乾く速さ [mm/h]：湿り気の差と風（Dalton の式の形）＋日差し。"""
    es = 0.6108 * math.exp(17.27 * T / (T + 237.3))
    return 0.11 * (1 + 0.54 * wind) * es * (1 - min(rh, 100) / 100) + 0.45 * sun


def road(H):
    """1時間ごとの観測 → 各時刻の、路面の水 [mm] と、それに合う雨の強さ [mm/h]。10分ずつ進める。"""
    w, out = 0.0, []
    for h in H:
        for _ in range(6):
            w += h["rain"] / 6
            top = TXD + film(h["rain"])
            if w > top:
                w = top + (w - top) * math.exp(-(1 / 6) / 0.15)       # 余分は 10 分ほどで流れる（推定）
            w = max(0.0, w - evap(h["T"], h["rh"], h["wind"], h["sun"]) / 6)
        f = max(0.0, w - TXD)
        q = h["rain"]
        if w > 0.03 and film(q) < f:                                   # やんだ後も残っている水：同じ深さになる雨の強さを探す
            lo, hi = q, 200.0
            for _ in range(40):
                m = (lo + hi) / 2
                lo, hi = (m, hi) if film(m) < f else (lo, m)
            q = hi
        out.append((w, max(q, 0.1) if w > 0.03 else 0.0))
    return out


def fetch(lat, lon, day):
    import meteostat as ms
    d = dt.date.fromisoformat(day)
    if d >= dt.date.today():
        raise RuntimeError("観測値があるのは昨日までです")
    P = ms.Point(lat, lon)
    st = ms.stations.nearby(P, limit=4)
    # 観測値は世界時。日本の朝（前日の夜）から取る
    a = dt.datetime.combine(d, dt.time(0)) - dt.timedelta(hours=9)
    df = ms.interpolate(ms.hourly(st, a, a + dt.timedelta(hours=23)), P).fetch()
    if df is None or not len(df):
        raise RuntimeError("この日の観測値が見つかりませんでした")
    get = lambda r, k, v: float(r[k]) if k in r and r[k] == r[k] and r[k] is not None else v
    H = []
    for i, (t, r) in enumerate(df.iterrows()):
        h = (t + dt.timedelta(hours=9)).hour
        cloud = get(r, "cldc", 4) / 8
        rain = get(r, "prcp", 0)
        sun = max(0.0, math.sin(math.pi * (h - 6) / 12)) * (1 - 0.75 * cloud) * (0.3 if rain > 0 else 1) if 6 < h < 18 else 0.0
        H.append({"h": h, "T": get(r, "temp", 20), "rh": get(r, "rhum", 60), "rain": rain, "wind": get(r, "wspd", 7) / 3.6, "p": get(r, "pres", 1013), "sun": sun})
    return H


def build(job, H=None):
    import tune
    H = H or fetch(job["lat"], job["lon"], job["day"])
    say(0.1)
    W = road(H)
    X = [(h, w) for h, w in zip(H, W) if h["h"] in HOURS]
    if len(X) < 3:
        raise RuntimeError("昼の観測値が足りません")
    pool = tune.Pool(max(1, min(10, (os.cpu_count() or 2) - 2)))
    try:
        jobs = [{"S": job["S"], "run": {**job["spec"], "laps": 1}, "tmax": 900, "set": {"airT": round(h["T"], 1), "airP": h["p"], "trackT": round(h["T"] + 20 * h["sun"], 1), "rain": round(q, 2)}} for h, (w, q) in X]
        R = pool.map(jobs)
    finally:
        pool.close()
    if all(r.get("err") or r["failed"] for r in R):
        raise RuntimeError("どの時刻も走り切れませんでした：" + str(R[0].get("err") or ""))
    hh = [h["h"] for h, _ in X]
    lap = np.array([np.nan if r.get("err") or r["failed"] else r["lap"] for r in R])
    ok = np.isfinite(lap)
    a, b = int(np.nanargmin(lap)), int(np.nanargmax(lap))
    temp = [h["T"] for h, _ in X]
    name = lambda w: "乾いている" if w <= 0.03 else "湿っている" if w <= TXD else "水がたまっている"
    return {"kpis": [["一番速い時刻", f"{hh[a]} 時 {lap[a]:.2f} 秒（{temp[a]:.0f} ℃、路面は{name(X[a][1][0])}）"], ["一番遅い時刻", f"{hh[b]} 時 {lap[b]:.2f} 秒（{temp[b]:.0f} ℃、路面は{name(X[b][1][0])}）"], ["気温", f"{min(temp):.0f}〜{max(temp):.0f} ℃"], ["昼の雨の合計", f"{sum(h['rain'] for h, _ in X):.1f} mm"], ["走り切れなかった時刻", f"{int((~ok).sum())} 回"]],
            "charts": [chart("時刻ごとのタイム", "時", "秒", np.array(hh)[ok], ["タイム", lap[ok]]), chart("気温と路面", "時", "℃", hh, ["気温", temp], ["路面（推定）", [h["T"] + 20 * h["sun"] for h, _ in X]], d=1), chart("雨と路面の水", "時", "mm", hh, ["雨（1時間）", [h["rain"] for h, _ in X]], ["路面の水（推定）", [w for _, (w, _) in X]])],
            "notes": ["観測値：meteostat（近くの観測所の値から、コースの位置に補間）。山の中の峠やコースの実際の天気とは違うことがあります。", "路面の温度・水のたまり方・乾き方は推定です。風はタイムに入れていません。タイヤは乾いた路面用のままです。少しでも濡れていれば濡れた路面のグリップで計算するので、乾きかけの時刻は遅めに出ます。"]}


if __name__ == "__main__":
    run(build)
