"""エンジンの暖まり方：冷却水・金属・オイルの熱の回路と、サーモスタットの開き方。冷えた始動での燃料の増え方を出す。

    python warm.py 入力.json 出力.json

直前の走行（回転・トルク・車速）をそのまま使い、始めの温度だけを変える。冷却水の比熱・密度は CoolProp（エチレングリコール50%）、
オイルの粘度は 0W-20 相当を ASTM D341 の式で温度につなぎ、摩擦は動粘度の 0.24 乗（ブラウザ版 icetherm.js と同じ）。
"""
from __future__ import annotations

import math

import numpy as np

from battery import coolant_table
from common import chart, fmep, run, say

DT = 0.25
OPEN = (82.0, 95.0)                      # サーモスタットの開き始めと全開
NU40, NU100 = 44.5, 8.7


def visc(T):
    y = lambda n: math.log10(math.log10(n + 0.7))
    x = lambda t: math.log10(t + 273.15)
    B = (y(NU40) - y(NU100)) / (x(100) - x(40))
    return 10 ** (10 ** (y(NU40) + B * x(40) - B * np.log10(np.asarray(T, float) + 273.15))) - 0.7


def solve(job, T0, Ta):
    ice = job["ice"]
    t = np.array(job["t"]) - job["t"][0]
    g = np.arange(0, t[-1], DT)
    at = lambda k: np.interp(g, t, np.array(job[k], float))
    v, rpm, Tq, thr = at("v"), at("rpm"), at("Tq"), at("thr")
    Vd = ice["disp"] * 1e-3
    Pb, Pf0 = Tq * rpm * math.pi / 30, fmep(ice, rpm) * Vd * rpm / 120
    cut = (thr <= 0.02) & (v > 2) & (rpm > ice["idle"] * 1.2)
    Tt, cp, rho = coolant_table()
    mB, mO, Vc = 25 + 22 * ice["disp"], 2.5 + 0.9 * ice["disp"], (2.5 + 1.6 * ice["disp"]) / 1000     # エンジンの金属 [kg]、オイル [kg]、エンジン側の冷却水 [m³]（推定）
    nref = float(visc(90))
    M = W = O = T0
    o = np.zeros((len(g), 5))
    fuel = 0.0
    for i in range(len(g)):
        nu = float(visc(max(0.5 * (O + W), -20)))
        fr = (nu / nref) ** 0.24
        Pf = 0.0 if cut[i] else (Pb[i] + Pf0[i] * fr) / ice["etaI"]
        gas = max(Pf - Pb[i] - Pf0[i] * fr, 0)
        qo, qm = 0.02 * Pf + 0.1 * Pf0[i] * fr, max(Pf - Pb[i] - 0.65 * gas - 0.02 * Pf - 0.1 * Pf0[i] * fr, 0)
        c_, ro = np.interp(W, Tt, cp), np.interp(W, Tt, rho)
        flow = (0.1 + 0.25 * rpm[i] / 1000) / 1000 * ice["disp"] / 2                            # ポンプの流量 [m³/s]
        op = min(max((W - OPEN[0]) / (OPEN[1] - OPEN[0]), 0), 1)
        UA = (180 + 75 * v[i]) * ice["disp"] / 2.0                                              # ラジエーター [W/K]（推定）
        C = flow * ro * c_ * max(op, 1e-3)
        qr = op * C / max(op, 1e-3) * (1 - math.exp(-UA / max(C, 1))) * (W - Ta)
        hmw, hmo, ha = 900 * ice["disp"] / 2, 220 * ice["disp"] / 2, 8 + 1.0 * v[i]             # 金属→水、金属→オイル、表面→空気 [W/K]（推定）
        a, b = hmw * (M - W), hmo * (M - O)
        M += (qm - a - b - ha * (M - Ta)) / (mB * 850) * DT
        W += (a - qr) / (Vc * ro * c_) * DT
        O += (qo + b - 0.5 * ha * (O - Ta)) / (mO * 2100) * DT
        fuel += Pf * DT
        o[i] = W, O, fr, op, fuel
    return g, o, v


def build(job):
    Ts = [-10.0, 0.0, 10.0, 23.0]
    R = [solve(job, T, T) for T in Ts]
    hot = solve(job, 88.0, 23.0)
    say(0.8)
    L = lambda o: o[-1, 4] / (32.0e6)
    base = L(hot[1])
    km = hot[2].sum() * DT / 1000
    hit = lambda o, g: next((f"{g[i] / 60:.1f} 分" for i in range(len(g)) if o[i, 0] >= 80), "届かない")
    g, o, _ = R[3]
    k = [["温まった状態で始めた燃料", f"{base:.3f} L（{km / base:.1f} km/L）"]]
    for T, q in zip(Ts, R):
        k.append([f"{T:.0f} ℃ で冷えた始動", f"燃料 {(L(q[1]) / base - 1) * 100:+.1f} %、水温80 ℃ まで {hit(q[1], q[0])}"])
    return {"kpis": k + [["オイルの摩擦（23 ℃ の始動直後、温まった状態＝1）", f"{o[0, 2]:.2f} 倍"]],
            "charts": [chart("温度（23 ℃ で始動）", "時間 [分]", "℃", g / 60, ["冷却水", o[:, 0]], ["オイル", o[:, 1]], d=1), chart("冷却水の温度", "時間 [分]", "℃", g / 60, ["−10 ℃", R[0][1][:, 0]], ["10 ℃", R[2][1][:, 0]], ["23 ℃", R[3][1][:, 0]], d=1), chart("サーモスタットの開き（23 ℃）", "時間 [分]", "%", g / 60, ["開き", o[:, 3] * 100], d=0)],
            "notes": ["金属の重さ、水とオイルの量、熱の通りやすさ、ラジエーターの大きさは、排気量から決めた推定値です。実車の水温の上がり方と合わせるまで、時間は目安です。", "触媒を温めるための点火の遅れ、濃いめの燃料、暖房に使う熱は入っていません。実際の冷えた始動の増え方は、これより大きくなります。"]}


if __name__ == "__main__":
    run(build)
