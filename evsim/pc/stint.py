"""周回を重ねたときの1周ごとのタイム：タイヤの熱と摩耗、燃料の減り、電池の出力制限を、速さの計画に入れる。

    python stint.py 入力.json 出力.json

1周ごとに、(1) 熱の計算（heat.py、電池は battery.py の簡単な式）→ (2) その周のグリップと出力 → (3) 最短ラップの計画（minlap.py）でタイム、を回す。
(3) は、グリップ・出力・車重を変えて先に何点か解いた表を補間する。タイムは、ブラウザ版の1周に、計画のタイムの比を掛けたもの。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from scipy.interpolate import RegularGridInterpolator

import battery
import heat
import minlap

LIM, FLOOR = battery.LIM, 0.3          # 電池 50→60 ℃ で出力 100→30%（ブラウザ版 thermal.js と同じ）


def say(p):
    print(json.dumps({"p": round(p, 2)}), flush=True)


def table(job, ev):
    """グリップと出力の倍率 → タイム。燃料で軽くなる効き目は、車重 −3% の1点から直線で。"""
    mus, Fs = [0.80, 0.88, 0.94, 1.0], [0.4, 0.7, 1.0] if ev else [1.0]
    T = np.zeros((len(mus), len(Fs)))
    n, k = T.size + 1, 0
    for i, m in enumerate(mus):
        for j, F in enumerate(Fs):
            r = minlap.solve(job, mod={"mu": m, "F": F})
            if not r["ok"]:
                raise RuntimeError(f"計画が解けませんでした（グリップ {m:.2f}、出力 {F:.1f}）")
            T[i, j] = r["lap"]
            k += 1
            say(0.7 * k / n)
    base = T[-1, -1]
    lite = minlap.solve(job, mod={"m": 0.97})
    dm = (base - lite["lap"]) / 0.03 / base if lite["ok"] else 0.0           # 車重が 1 割軽いと、タイムが dm×0.1 縮む
    f = RegularGridInterpolator((mus, Fs), T / base, bounds_error=False, fill_value=None) if ev else None
    return (lambda mu, F: float(f((max(mu, 0.7), max(F, 0.3)))) if ev else float(np.interp(mu, mus, T[:, 0] / base))), dm


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0, out = time.time(), {"ok": False, "fail": None, "lap": None, "offMax": None}
    try:
        ev, H = job["ev"], {**job["heat"], "reps": 1}
        ratio, dm = table(job, bool(ev))
        st, mu0, mu, F, slow, rows = None, None, 1.0, 1.0, 1.0, []
        if ev:
            bt, bP, _ = battery.series({**ev, "reps": 1})
            b = dict(ev["bat"])
        for n in range(job["reps"]):
            for _ in range(2):                                            # その周のグリップとタイムがかみ合うまで2回
                k = mu / (mu0 or 1.0)
                _, o, W = heat.solve(H, st, k, k * k if ev else k, slow)    # 力はグリップに比例、ブレーキの仕事は速さの2乗（≒グリップ）に比例
                w = o["g"].mean(0)
                mu = float(w.min() * 0.5 + w.mean() * 0.5)               # いちばん落ちた輪に引っぱられる分を半分見る（推定）
                mu0 = mu0 or mu
                if ev:
                    E = battery.loop({"bat": b, "cool": ev["cool"]}, bt * slow, lambda i, T: (bP[i] * F / slow * 1000 / b["V"]) ** 2 * b["R"] * float(np.clip(np.exp(0.03 * (25 - T)), 0.6, 3)))
                    F = float(np.clip(1 - (1 - FLOOR) * (E[:, 0] - LIM[0]) / (LIM[1] - LIM[0]), FLOOR, 1).mean())
                slow = ratio(mu / mu0, F) * (1 - dm * job["fuel"] * n / job["mass"])
            st = heat.solve.state
            if ev:
                b.update(T0=float(E[-1, 0]), Tc0=float(E[-1, 1]))
            rows.append((job["lap0"] * slow, mu / mu0, F, o["S"].max(), (o["S"] + o["B"]).mean() / 2, o["D"].max(), W.max() * 100, float(E[-1, 0]) if ev else 0, float(o["f"].min())))
            say(0.7 + 0.29 * (n + 1) / job["reps"])
        R = np.array(rows)
        N = list(range(1, len(R) + 1))
        c = lambda i, d=2: [round(float(v), d) for v in R[:, i]]
        best = int(R[:, 0].argmin())
        k = [["1周目（ブラウザ版のタイム）", f"{R[0, 0]:.2f} 秒"], ["一番速い周", f"{best + 1} 周目 {R[best, 0]:.2f} 秒"], ["最後の周", f"{R[-1, 0]:.2f} 秒（1周目から {R[-1, 0] - R[0, 0]:+.2f} 秒）"], ["合計", f"{R[:, 0].sum() / 60:.0f} 分 {R[:, 0].sum() % 60:.1f} 秒"],
             ["グリップ（1周目＝1）", f"{R[-1, 1]:.3f}"], ["いちばん減ったタイヤの摩耗", f"{R[-1, 6]:.0f} %"]]
        k += [["電池の温度（最後）", f"{R[-1, 7]:.1f} ℃"], ["出力（最後の周の平均）", f"{R[-1, 2] * 100:.0f} %"]] if ev else [["使った燃料で軽くなった分", f"{job['fuel'] * (len(R) - 1):.1f} kg"]]
        if R[:, 8].min() < 0.999:
            k.append(["ブレーキの効きの下がり（タイムには入れていない）", f"{(1 - R[:, 8].min()) * 100:.0f} %"])
        ch = [{"title": "1周ごとのタイム", "xl": "周", "yl": "秒", "x": N, "ys": [["タイム", c(0)]]}, {"title": "温度", "xl": "周", "yl": "℃", "x": N, "ys": [["タイヤ表面の最高", c(3, 1)], ["タイヤの平均", c(4, 1)]] + ([["電池", c(7, 1)]] if ev else [])}]
        if len(R) < 2:
            ch = []
        out.update(ok=True, report={"kpis": k, "charts": ch, "notes": ["タイヤの熱・摩耗とグリップの関係、電池の冷却は推定値です。周回を重ねたときの「変わり方の傾向」を見るためのものです。", "タイムの変わり方は、最短ラップの計画（質点の理想値）の比で出しています。運転の乱れ、ペース配分、渋滞は入っていません。"]})
    except Exception as e:      # 失敗の理由を画面に出す
        out["fail"] = str(e)[:200]
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    say(1)


if __name__ == "__main__":
    main()
