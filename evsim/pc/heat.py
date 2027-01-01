"""タイヤ（表面・中・空気の3層）とブレーキのディスク（表面・中の2層）の温度を、走りをくり返して解く。

    python heat.py 入力.json 出力.json

ブラウザ版の1回の走行の「タイヤの滑りの仕事」と「ブレーキの仕事」を、そのまま回数だけ流す。グリップが落ちても走り方は変えない
（落ちた分だけ遅くなることや、熱が減ることは入らない）。ブラウザ版は1輪・1枚に温度が1つ。ここでは層に分けるので、表面だけが熱い状態が出る。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

DT = 0.05
SB = 5.67e-8
# ---- 層に分けるための値（すべて推定）。全体の熱容量と冷えの合計は、ブラウザ版 ext.js と同じにする
SURF = 0.18          # タイヤの熱容量のうち表面の層（深さ約2 mm）の割合
K_SB = 17.0          # 表面と中の熱の通りやすさ [W/K]：ゴム 0.25 W/mK ÷ 約6 mm × 接地面の帯 0.4 m²
K_BG = 6.0           # 中と空気 [W/K]：内側の面 0.6 m² × 10 W/m²K
OUT_S = 0.7          # 走行風で冷える分のうち、表面（残りは側面＝中）
V_GAS = 0.035        # タイヤの中の空気 [m³]
D_SURF = 0.30        # ディスクの熱容量のうち、両面の表面 約2 mm の割合
K_D = 1100.0         # ディスクの表面と中 [W/K]：鋳鉄 50 W/mK ÷ 約5 mm × こする面 0.11 m²


def powers(job):
    """積算の仕事 [J] から、DT ごとの平均の熱 [W] にして、回数だけつなぐ。"""
    t = np.array(job["t"], float)
    t = t - t[0]
    n = int(t[-1] / DT)
    g = np.arange(n + 1) * DT
    d = lambda a: np.diff(np.interp(g, t, np.array(a, float))) / DT
    at = lambda a: np.interp(g[:-1], t, np.array(a, float))
    k = job["reps"]
    rep = lambda a: np.tile(a, (1, k))
    return n, rep(np.stack([d(a) for a in job["Es"]])), rep(np.stack([d(a) for a in job["Eb"]])), rep(np.stack([at(a) for a in job["Fz"]])), np.tile(at(job["u"]), k)


def solve(job, state=None, ks=1.0, kb=1.0, slow=1.0):
    """state：前の周の終わりの温度。ks・kb：タイヤとブレーキの仕事の倍率、slow：時間の伸び（stint.py が使う）。"""
    y, b, Ta, Tr = job["tyre"], job["brake"], job["air"]["Ta"], job["air"]["Tr"]
    n, ps, pb, Fz, u = powers(job)
    N, h = len(u), DT * slow
    ps, pb, u = ps * ks / slow, pb * kb / slow, u / slow
    md = np.array([b["mF"], b["mR"]]) * b["c"]
    Cs, Cb = y["C"] * SURF, y["C"] * (1 - SURF)
    p0 = y["kPa"] + 101.3                                                   # 絶対圧。走り出しの温度での値
    Cg = p0 * 1000 * V_GAS / (287 * (y["T0"] + 273.15)) * 718                # 空気の熱容量（定積）
    S, B, Ga = (np.full(4, float(y["T0"])) for _ in range(3))
    W = np.zeros(4)
    D, C = np.full(2, float(b["T0"])), np.full(2, float(b["T0"]))
    T1, D1 = np.full(4, float(y["T0"])), np.full(2, float(b["T0"]))           # ブラウザ版と同じ1つの温度
    if state:
        S, B, Ga, W, D, C, T1, D1 = (q.copy() for q in state)
    o = {k: np.zeros((N, 4)) for k in ("S", "B", "P", "T1", "g")} | {k: np.zeros((N, 2)) for k in ("D", "C", "D1", "f")}
    fade = lambda T: np.clip(1 - (1 - b["floor"]) * (T - b["on"]) / (b["full"] - b["on"]), b["floor"], 1)

    def grip(T, w):
        d = np.where(T < y["lo"], -y["cold"] * (y["lo"] - T), np.where(T > y["hi"], -y["hot"] * (T - y["hi"]), 0))
        return np.maximum(0.7, 1 + d) * (1 - y["wl"] * np.clip(w, 0, 1.5))
    rad = lambda T: b["eps"] * SB * b["A"] * ((T + 273.15) ** 4 - (Ta + 273.15) ** 4)
    for i in range(N):
        hA = y["a"] + y["b"] * u[i]
        slip, hyst = 0.5 * ps[:, i], 0.01 * Fz[:, i] * u[i]
        sb, bg = K_SB * (S - B), K_BG * (B - Ga)
        S = S + (slip - OUT_S * hA * (S - Ta) - y["hr"] * (S - Tr) - sb) / Cs * h
        B = B + (hyst + sb - bg - (1 - OUT_S) * hA * (B - Ta)) / Cb * h
        Ga = Ga + bg / Cg * h
        T1 = T1 + (slip + hyst - hA * (T1 - Ta) - y["hr"] * (T1 - Tr)) / y["C"] * h
        W = W + y["kw"] * ps[:, i] * h
        q, hd = 0.45 * pb[:, i], (5 + 1.8 * u[i]) * b["duct"]                 # 1枚あたり：軸の仕事の90%の半分
        dc = K_D * (D - C)
        D = D + (q - hd * (D - Ta) - rad(D) - dc) / (md * D_SURF) * h
        C = C + dc / (md * (1 - D_SURF)) * h
        D1 = D1 + (q - hd * (D1 - Ta) - rad(D1)) / md * h
        o["S"][i], o["B"][i], o["T1"][i], o["D"][i], o["C"][i], o["D1"][i] = S, B, T1, D, C, D1
        o["P"][i] = p0 * (Ga + 273.15) / (y["T0"] + 273.15) - 101.3
        o["g"][i], o["f"][i] = grip((S + B) / 2, W), fade(D)
    solve.state = (S, B, Ga, W, D, C, T1, D1)
    return n, o, W


WH = ["左前", "右前", "左後", "右後"]


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0 = time.time()
    n, o, W = solve(job)
    print(json.dumps({"p": 0.9}), flush=True)
    N, reps, y = len(o["S"]), job["reps"], job["tyre"]
    lap = lambda a, k: a[(k - 1) * n:k * n]
    h = int(o["S"].max(0).argmax())                       # いちばん熱くなる輪
    a = int(o["D"].max(0).argmax())
    g1, gn = lap(o["g"], 1).mean(), lap(o["g"], reps).mean()
    over = np.argmax(o["f"].min(1) < 0.999) if (o["f"] < 0.999).any() else None
    k = max(1, N // 600)
    x = [round(float(v), 3) for v in (np.arange(N) * DT / 60)[::k]]
    # 速い上下をならさずに見せるため、区間の最大（表面）と平均（中）をとる
    top = lambda v: [round(float(v[i:i + k].max()), 1) for i in range(0, N, k)]
    avg = lambda v: [round(float(v[i:i + k].mean()), 1) for i in range(0, N, k)]
    rep = {"kpis": [[f"タイヤの表面の最高（{WH[h]}）", f"{o['S'][:, h].max():.0f} ℃"], ["同じ輪の中の最高", f"{o['B'][:, h].max():.0f} ℃"], ["同（ブラウザ版の1つの温度）", f"{o['T1'][:, h].max():.0f} ℃"],
                    ["グリップの倍率（4輪の平均、1回目→最後）", f"{g1:.3f} → {gn:.3f}"], [f"空気圧（{WH[h]}、走り出し→最高）", f"{y['kPa']:.0f} → {o['P'][:, h].max():.0f} kPa"], ["摩耗（いちばん減る輪、溝を使い切り＝100%）", f"{W.max() * 100:.1f} %"],
                    [f"ブレーキの表面の最高（{'前' if a == 0 else '後'}）", f"{o['D'][:, a].max():.0f} ℃"], ["同（ブラウザ版の1つの温度）", f"{o['D1'][:, a].max():.0f} ℃"],
                    ["ブレーキの効きが落ち始める時刻", "落ちない" if over is None else f"{over * DT / 60:.1f} 分（{over // n + 1} 回目）"], ["効きの下がりの最大", f"{(1 - o['f'].min()) * 100:.0f} %"]],
           "charts": [{"title": f"タイヤの温度（{WH[h]}）", "xl": "時間 [分]", "yl": "℃", "x": x, "ys": [["表面", top(o["S"][:, h])], ["中", avg(o["B"][:, h])], ["ブラウザ版", avg(o["T1"][:, h])]]},
                      {"title": f"ブレーキのディスク（{'前' if a == 0 else '後'}）", "xl": "時間 [分]", "yl": "℃", "x": x, "ys": [["表面", top(o["D"][:, a])], ["中", avg(o["C"][:, a])], ["ブラウザ版", avg(o["D1"][:, a])]]}],
           "notes": ["熱の入り方・冷え方・層の分け方は、どれも推定値です。実車の赤外線や放射温度計の値で合わせるまで、絶対値は信用しないでください。", f"グリップは表面と中の平均が {y['lo']:.0f}〜{y['hi']:.0f} ℃ のとき1倍とする仮定です。", "同じ走りをくり返します。グリップやブレーキの効きが落ちても、走り方とタイムは変えていません。"]}
    out = {"ok": True, "fail": None, "lap": None, "offMax": None, "wall_s": round(time.time() - t0, 1), "report": rep}
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
