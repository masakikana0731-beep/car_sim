"""インバーターの素子の寿命。温度の上下を規格の数え方で数え、寿命の式に入れて、この走りをくり返すと何 km もつかを出す。

    python life.py 入力.json 出力.json

数え方：rainflow（ASTM E1049-85）。別の実装 fatpack でも数えて、食い違いを見る。寿命の式と係数はブラウザ版（lt_engine.js）と同じ：
SiC は EPE20 の式（ΔTj 10 K 未満は 10 K の寿命より短くしない）、IGBT は Bayerer の式。累積は Miner 則。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np


def cycles(t, x):
    """[幅, 回数（0.5か1）, 低い側の温度, 上がって下がるまでの時間]。"""
    import rainflow
    return np.array([[r, c, m - r / 2, 2 * abs(t[j] - t[i])] for r, m, c, i, j in rainflow.extract_cycles(x)])


def nf_epe20(d, lo, q):
    f = lambda v: v ** (np.exp(-(v - 26) / 13) - 3.581)
    return 1.31e10 * q["la"] * np.where(d < 10, np.maximum(f(d), f(10.0)), f(d)) * np.exp(1537 / (lo + 273.15))


def nf_bayerer(d, lo, per, q):
    ton = np.clip(per / 2, 0.1, q["tonmax"])
    return 9.34e14 * q["la"] * d ** q["b1"] * np.exp(q["b2"] / (lo + 273.15)) * ton ** q["b3"] * q["ibond"] ** q["b4"] * q["vclass"] ** q["b5"] * q["dbond"] ** q["b6"]


def damage(C, dev):
    C = C[C[:, 0] >= max(dev["q"]["minrange"], 0.5)]
    nf = nf_epe20(C[:, 0], C[:, 2], dev["q"]) if dev["epe20"] else nf_bayerer(C[:, 0], C[:, 2], C[:, 3], dev["q"])
    return C, C[:, 1] / nf


def main():
    import fatpack
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0, kpis, bars, charts = time.time(), [], [], []
    for d in job["dev"]:
        t, x = np.array(d["t"]), np.array(d["Tj"])
        C, D = damage(cycles(t, x), d)
        total = D.sum()
        life = 1 / total
        km = life * job["dist"]
        big = C[C[:, 0] >= 10][:, 1].sum()
        fp = fatpack.find_rainflow_ranges(x, k=256)
        sc = lambda v: f"{v / 1e4:.0f} 万" if v >= 1e5 else f"{v:,.0f} "
        kpis += [[f"{d['n']}（{d['axle']}）：この走りで使う寿命", f"{total * 100:.4f} %"], [f"{d['n']}：くり返したときの寿命", (f"{sc(km)}km（{sc(life)}回）" if km < 1e8 else "1億 km 以上")],
                 [f"{d['n']}：ブラウザ版の数え方との差", f"{(total / d['D'] - 1) * 100:+.1f} %" if d["D"] > 0 else "—"], [f"{d['n']}：温度の幅の最大（この計算／fatpack）", f"{C[:, 0].max():.1f}／{fp.max():.1f} K"], [f"{d['n']}：10 K 以上の上下の回数", f"{big:.0f} 回"]]
        edge = [0.5, 10, 20, 30, 40, 60, 80, 1e9]
        name = [f"{a:.0f}〜{b:.0f} K" if b < 1e8 else f"{a:.0f} K 以上" for a, b in zip(edge, edge[1:])]
        name[0] = "10 K 未満"
        sh = [(D[(C[:, 0] >= a) & (C[:, 0] < b)].sum() / total, C[(C[:, 0] >= a) & (C[:, 0] < b)][:, 1].sum()) for a, b in zip(edge, edge[1:])]
        bars.append({"title": f"{d['n']}：寿命を使っている温度の幅", "items": [[n, round(float(s), 4), f"{s * 100:.0f}%（{c:.0f} 回）"] for n, (s, c) in zip(name, sh) if c]})
        k = max(1, len(t) // 500)
        charts.append({"title": f"{d['n']} の素子の温度", "xl": "時間 [秒]", "yl": "℃", "x": [round(float(v), 1) for v in t[::k]], "ys": [["素子", [round(float(x[i:i + k].max()), 1) for i in range(0, len(x), k)]]]})
    rep = {"kpis": kpis, "bars": bars, "charts": charts, "notes": ["寿命の式の係数は代表的な素子のもので、この車の部品ではありません。素子の種類や走り方の比べ方に使い、km の絶対値は目安にしてください。", "はんだや電解液など、ほかの壊れ方は入っていません。", "1回の走行をそのままくり返す計算です。走り出しの冷えた状態から温まる上下も、毎回数えます。"]}
    Path(sys.argv[2]).write_text(json.dumps({"ok": True, "fail": None, "lap": None, "offMax": None, "wall_s": round(time.time() - t0, 1), "report": rep}, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
