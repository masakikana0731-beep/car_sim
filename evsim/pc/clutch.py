"""シフトアップの間の動き：エンジンと車を、滑るクラッチでつないだ2つの回転として解く（SciPy solve_ivp）。

    python clutch.py 入力.json 出力.json

ブラウザ版は「決まった時間だけトルクを切る」。ここでは、切る → 回転を合わせる → クラッチをつなぐ（滑りが止まるまで）を、慣性と摩擦から出す。
"""
from __future__ import annotations

import math

import numpy as np
from scipy.integrate import solve_ivp

from common import chart, fmep, run, say, torque

CAP = 1.4       # クラッチが伝えられるトルク（最大トルクの倍率）。推定
W = math.pi / 30


def gap(ice):
    """駆動が途切れる時間 [秒]：クラッチを切る 0.06＋ギアの入れ替え 0.12。切る時間が 0.1 秒以下の車はドグ式とみて 0.02（推定）。"""
    return 0.02 if ice["tCut"] <= 0.1 else 0.18


def inertia(ice):
    return 0.02 + 0.055 * ice["disp"]      # エンジン＋はずみ車 [kg·m²]（推定）


def shift(ice, b, g, ramp):
    """g 速 → g+1 速。ramp：クラッチをつなぐのにかける時間。返り値：時刻、車速、エンジン回転、加速度、滑りの熱 [J]。"""
    Je, Tm = inertia(ice), max(q[1] for q in ice["TQ"])
    i0, i1 = ice["gears"][g] * ice["final"], ice["gears"][g + 1] * ice["final"]
    M = b["m"] + 4 * b["It"] / b["R"] ** 2
    res = lambda v: 0.6 * b["CdA"] * v * v + b["crr"] * b["m"] * 9.81
    fric = lambda w: float(fmep(ice, w / W)) * ice["disp"] * 1e-3 / (4 * math.pi)
    w0 = (ice["redline"] - 150) * W
    v0 = w0 / i0 * b["R"]
    t1 = gap(ice)

    def parts(t, y):
        v, w = y[0], y[1]
        wc = v / b["R"] * i1
        cap = CAP * Tm * min(max((t - t1) / ramp, 0), 1)
        s = math.tanh((w - wc) / 2.0)                       # 滑りの向き（2 rad/s でなめらかに）
        drive = float(torque(ice, w / W)) if t > t1 + 0.3 * ramp else 0.0     # つなぎ始めてからアクセルを戻す
        Te = drive - (fric(w) if drive == 0 else 0)
        return v, w, wc, cap * s, Te

    def f(t, y):
        v, w, wc, Tc, Te = parts(t, y)
        F = Tc * i1 * ice["eta"] / b["R"]
        return [(F - res(v)) / M, (Te - Tc) / Je, max(Tc * (w - wc), 0)]
    T = np.linspace(0, t1 + ramp + 0.9, 900)
    s = solve_ivp(f, (0, T[-1]), [v0, w0, 0], method="LSODA", t_eval=T, max_step=2e-3, rtol=1e-6)
    a = np.array([f(t, y)[0] for t, y in zip(s.t, s.y.T)])
    slip = np.abs(s.y[1] - s.y[0] / b["R"] * i1)
    on = np.nonzero((s.t > t1 + 0.3 * ramp) & (slip < 3))[0]
    return s.t, s.y[0], s.y[1] / W, a, s.y[2, -1], float(s.t[on[0]]) if len(on) else float("nan"), v0, i1, M


def lost(ice, b, out):
    """途切れずに次のギアで加速した場合とくらべて失った速さが、駆動力を何秒切ったのと同じか（ブラウザ版の切る時間とくらべる値）。"""
    t, v, *_, v0, i1, M = out
    w = v0 / b["R"] * i1
    drag = 0.6 * b["CdA"] * v0 ** 2 + b["crr"] * b["m"] * 9.81
    F = float(torque(ice, w / W)) * i1 * ice["eta"] / b["R"]
    a1 = (F - drag) / (M + inertia(ice) * (i1 / b["R"]) ** 2)
    return (v0 + a1 * t[-1] - v[-1]) / (a1 + drag / M)


def build(job):
    ice, b = job["ice"], job["body"]
    ng = len(ice["gears"])
    ramps = np.array([0.01, 0.03, 0.06, 0.1, 0.15, 0.2, 0.3, 0.45])
    R = []
    for i, q in enumerate(ramps):
        o = shift(ice, b, 1 if ng > 2 else 0, float(q))
        R.append((lost(ice, b, o), np.abs(np.diff(np.convolve(o[3], np.ones(15) / 15, "valid")) / (o[0][1] - o[0][0])).max() / 9.81, o[4] / 1000, o[5]))
        say(0.5 * (i + 1) / len(ramps))
    R = np.array(R)
    rows, q0 = [], 0.03 if ice["tCut"] <= 0.1 else 0.15
    for g in range(ng - 1):
        o = shift(ice, b, g, q0)
        rows.append([f"{g + 1}→{g + 2} 速（つなぐ時間 {q0} 秒）", f"損 {lost(ice, b, o):.2f} 秒、滑りの熱 {o[4] / 1000:.1f} kJ"])
    o = shift(ice, b, 1 if ng > 2 else 0, q0)
    k2 = 1 if ng > 2 else 0
    eq = float(np.interp(ice["tCut"], R[:, 0], ramps)) if R[0, 0] <= ice["tCut"] <= R[-1, 0] else None
    return {"kpis": [["ブラウザ版で決めているトルクを切る時間", f"{ice['tCut']:.2f} 秒"], ["それに当たる、つなぐ時間", f"{eq:.2f} 秒" if eq else ("この計算では届かない（もっと速い変速）" if ice["tCut"] < R[0, 0] else "0.45 秒より長い")]] + rows,
            "charts": [chart(f"{k2 + 1}→{k2 + 2} 速の前後G", "時間 [秒]", "G", o[0], ["前後G", o[3] / 9.81], d=3), chart("エンジンの回転", "時間 [秒]", "rpm", o[0], ["回転", o[2]], d=0),
                       chart("つなぐ時間と、時間の損", "つなぐ時間 [秒]", "秒", ramps, ["時間の損", R[:, 0]]), chart("つなぐ時間と、ショック・熱", "つなぐ時間 [秒]", "G/秒・kJ", ramps, ["ショック（G/秒）", R[:, 1]], ["滑りの熱（kJ）", R[:, 2]])],
            "notes": ["はずみ車の重さ、クラッチの強さ、ギアを入れ替える時間（H パターン 0.18 秒、ドグ式 0.02 秒）は推定値です。駆動軸のねじれは入れていないので、ショックは目安です。", "レブ手前での全開のシフトアップです。"]}


if __name__ == "__main__":
    run(build)
