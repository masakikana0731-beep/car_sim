"""気温と気圧で、エンジンの出力とラップがどう変わるか。

    python intake.py 入力.json 出力.json

出力：吸った空気の量と、燃焼の熱力学（Cantera。圧縮 → 定容の燃焼の平衡 → 膨張）で、25 ℃・99 kPa のときとの比を出す。
自然吸気の換算の規格（ISO 1585：(99/p)^1.2 × (T/298)^0.6）とも並べる。ラップ：出力の比と、空気の密度で変わる抵抗を、最短ラップの計画に入れる。
"""
from __future__ import annotations

import math

import numpy as np

from common import chart, fmep, run, say

CR, WALL, TW, RES = 11.5, 0.25, 380.0, 0.05       # 圧縮比、吸気が通路の壁から受ける熱の割合、壁の温度 [K]、残りガスの割合（どれも推定）


def cycle(T_air, p):
    """1サイクルの図示仕事 ÷ 行程容積 [Pa]、圧縮の終わりの温度 [K]。燃料はプロパンで代用（空気の量と温度の効き方を見るため）。"""
    import cantera as ct
    g = ct.Solution("gri30.yaml")
    T1 = (T_air + WALL * (TW - T_air)) * (1 - RES) + 1000 * RES
    g.set_equivalence_ratio(1.1, "C3H8", "O2:1, N2:3.76")
    g.TP = T1, p
    u1, v1 = g.int_energy_mass, g.volume_mass
    g.SV = g.entropy_mass, v1 / CR
    u2, T2 = g.int_energy_mass, g.T
    g.UV = u2, v1 / CR
    g.equilibrate("UV")
    u3 = g.int_energy_mass
    s = g.entropy_mass
    g.SV = s, v1
    g.equilibrate("SV")
    return ((u1 - u2) + (u3 - g.int_energy_mass)) / (v1 - v1 / CR), T2


def ratio(ice, T, p, rpm):
    """正味の出力の比。図示仕事は実際の燃焼より大きいので、全開のトルクに合わせて縮め、摩擦は変わらないとする。"""
    a, b = cycle(T + 273.15, p)[0], cycle(298.15, 99e3)[0]
    Vd = ice["disp"] * 1e-3
    bmep = float(np.interp(rpm, *np.array(ice["TQ"]).T)) * 4 * math.pi / Vd
    f = float(fmep(ice, rpm))
    return ((bmep + f) * a / b - f) / bmep


def build(job):
    import minlap
    ice = job["ice"]
    n = np.linspace(2000, ice["redline"], 60)
    rp = float(n[(np.interp(n, *np.array(ice["TQ"]).T) * n).argmax()])
    Ts = np.array([-5, 5, 15, 25, 35, 45.0])
    k = np.array([ratio(ice, T, 101325, rp) for T in Ts]) / ratio(ice, 25, 101325, rp)
    iso = ((Ts + 273.15) / 298.15) ** -0.6
    say(0.3)
    P = np.array([101325, 95000, 90000, 85000.0])
    kp = np.array([ratio(ice, 25, p, rp) for p in P]) / ratio(ice, 25, 101325, rp)
    say(0.4)
    L = []
    for i, (T, f) in enumerate(zip(Ts, k)):
        s = minlap.solve(job, mod={"F": float(f), "CdA": 298.15 / (T + 273.15)})
        L.append(s["lap"] if s["ok"] else np.nan)
        say(0.4 + 0.09 * (i + 1))
    L = np.array(L)
    if not np.isfinite(L).all():
        raise RuntimeError("最短ラップの計画が解けませんでした")
    d = L - L[3]
    T2 = [cycle(T + 273.15, 101325)[1] - 273.15 for T in (5, 45)]
    return {"kpis": [["真夏 35 ℃ の出力（25 ℃ との比）", f"{(k[4] - 1) * 100:+.1f} %（規格の換算 {(iso[4] - 1) * 100:+.1f} %）"], ["真冬 5 ℃ の出力", f"{(k[1] - 1) * 100:+.1f} %（規格の換算 {(iso[1] - 1) * 100:+.1f} %）"], ["標高 約1000 m（90 kPa）の出力", f"{(kp[2] - 1) * 100:+.1f} %（規格の換算 {((90 / 101.325) ** 1.2 - 1) * 100:+.1f} %）"],
                     ["ラップへの効き目：35 ℃／5 ℃（25 ℃ との差）", f"{d[4]:+.2f}／{d[1]:+.2f} 秒"], ["圧縮の終わりの温度：5 ℃／45 ℃ の日", f"{T2[0]:.0f}／{T2[1]:.0f} ℃（高いほどノックしやすい）"]],
            "charts": [chart("出力（25 ℃＝100）", "気温 [℃]", "%", Ts, ["燃焼の計算", k * 100], ["ISO 1585 の換算", iso * 100]), chart("ラップの差（出力と空気抵抗）", "気温 [℃]", "秒", Ts, ["25 ℃ との差", d])],
            "notes": ["圧縮比 11.5、壁から受ける熱などは推定値で、この車のエンジンに合わせたものではありません。ターボ車や、ノックを避けて点火を遅らせる制御は入っていません。", "ラップは最短ラップの計画（質点の理想値）の差です。タイヤのグリップが気温で変わる分は入っていません。"]}


if __name__ == "__main__":
    run(build)
