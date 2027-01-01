"""電池の電圧と温度（PyBaMM の電気化学モデル）と冷却水の回路（CoolProp の物性）を、走行の電力の記録で解く。

    python battery.py 入力.json 出力.json

ブラウザ版の1回の走行の電力（電池の出入り口、kW）を、指定の回数だけ続けて流す。電池の温度で出力を絞る前の電力なので、
「絞らずに走り続けたら何度になるか」を見る計算。

電池：SPMe（電解液つき単粒子モデル）。セルは公開の値で、電流がおだやかな車は LG M50（Chen 2020）、大きい車は NMC パウチ（Mohtat 2020）。
  車の電池の容量に合う本数で割って1セルにする。車のセルそのものではないので、発熱の大きさは「もしこのセルでできていたら」の値。比較用に、ブラウザ版と同じ内部抵抗の式でも解く。
冷却：電池 → 冷却水（エチレングリコール50%、比熱と密度は温度で変わる）→ チラー。UA と上限はブラウザ版 thermal.js の推定値を使う。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

LIM = (50.0, 60.0)      # 出力を絞り始める・絞り切る電池の温度（ブラウザ版と同じ推定値）
COOLANT = "INCOMP::MEG[0.5]"


def coolant_table():
    from CoolProp.CoolProp import PropsSI
    T = np.arange(-10, 91, 5.0)
    return T, np.array([PropsSI("C", "T", t + 273.15, "P", 2e5, COOLANT) for t in T]), np.array([PropsSI("D", "T", t + 273.15, "P", 2e5, COOLANT) for t in T])


def loop(job, t, heat):
    """電池と冷却水の2つの熱容量を、発熱 heat(時刻の番号, 電池の温度) [W] で進める。"""
    b, c = job["bat"], job["cool"]
    Tt, cp, rho = coolant_table()
    Cb = b["cb"] * b["kgPerKwh"] * b["kwh"]
    Tb, Tc = float(b["T0"]), float(b.get("Tc0", min(b["T0"], c["Tbt"] + 5)))
    out = np.zeros((len(t), 3))
    for i in range(len(t)):
        q = heat(i, Tb)
        out[i] = Tb, Tc, q
        if i + 1 == len(t):
            break
        dt = t[i + 1] - t[i]
        ro, c_ = np.interp(Tc, Tt, rho), np.interp(Tc, Tt, cp)
        mdot = c["lpm"] / 60000 * ro
        eff = 1 - np.exp(-c["UAb"] * c["uaK"] / max(mdot * c_, 1))             # 流量で頭打ちになる熱交換
        qc = eff * mdot * c_ * (Tb - Tc)
        qch = float(np.clip(c["UAch"] * (Tc - c["Tch"]), 0, c["Qb"] * b["kwh"]))   # チラー
        Tb += (q - qc) / Cb * dt
        Tc += (qc - qch) / (c["vol"] / 1000 * ro * c_) * dt
    return out


def electro(job, t, P):
    """PyBaMM で1セルを解き、本数を掛けて電池全体の発熱にする。返り値：熱の経過、電池の端子電圧、残量、セルの種類、発熱の関数。"""
    import pybamm
    pybamm.set_logging_level("ERROR")
    b = job["bat"]
    rms = float(np.sqrt((P ** 2).mean())) / b["kwh"]         # 電流の大きさ（1時間で使い切る電流を 1 とした、二乗平均）
    cell, label = ("Chen2020", "LG M50（円筒、容量重視）") if rms <= 1.2 else ("Mohtat2020", "NMC パウチ（ミシガン大、出力寄り）")
    par = pybamm.ParameterValues(cell)
    cap = par["Nominal cell capacity [A.h]"]
    vn = 3.65
    n = b["kwh"] * 1000 / (cap * vn)
    par.update({"Current function [A]": "[input]", "Lower voltage cut-off [V]": 1.5, "Upper voltage cut-off [V]": 4.8})
    model = pybamm.lithium_ion.SPMe({"calculate heat source for isothermal models": "true"})
    # 3つの温度で先に解いて補間する（発熱は温度でなめらかに変わる）。電圧が分かってから電流＝電力÷電圧 を直して解き直す
    grid, Q, V, S = [25.0, 40.0, 55.0], [], [], []
    for k, T in enumerate(grid):
        v = np.full(len(t), vn)
        for _ in range(3):
            I = P * 1000 / n / np.maximum(v, 2.0)
            q = par.copy()
            q.update({"Current function [A]": pybamm.Interpolant(t, I, pybamm.t), "Ambient temperature [K]": T + 273.15, "Initial temperature [K]": T + 273.15})
            sol = pybamm.Simulation(model, parameter_values=q, solver=pybamm.IDAKLUSolver()).solve([t[0], t[-1]], t_interp=t, initial_soc=b["soc0"])
            ts = sol["Time [s]"].entries
            if ts[-1] < t[-1] - 1:
                raise RuntimeError(f"{ts[-1] / 60:.1f} 分で電池の限界（空、または電圧の上下限）になりました。回数を減らしてください")
            g = lambda name: np.interp(t, ts, sol[name].entries)
            v0, v = v, g("Terminal voltage [V]")
            if np.abs(v - v0).max() < 0.02:
                break
        Q.append(g("Total heating [W]"))
        V.append(v)
        S.append(b["soc0"] - g("Discharge capacity [A.h]") / cap)
        print(json.dumps({"p": round(0.15 + 0.27 * (k + 1), 2)}), flush=True)
    Q, V, S = (np.array(a) for a in (Q, V, S))
    at = lambda A, i, T: float(np.interp(T, grid, A[:, i]))
    heat = lambda i, T: at(Q, i, T) * n
    o = loop(job, t, heat)
    Vc = np.array([at(V, i, T) for i, T in enumerate(o[:, 0])])
    return o, Vc / vn * b["V"], S[1], label, heat


def simple(job, t, P):
    """ブラウザ版と同じ考え方：内部抵抗 R（温度で変わる）× 電流²。電圧は公称のまま。"""
    b = job["bat"]
    I = P * 1000 / b["V"]
    return loop(job, t, lambda i, T: I[i] ** 2 * b["R"] * float(np.clip(np.exp(0.03 * (25 - T)), 0.6, 3)))


def series(job):
    """1回分の電力の記録を、0.5秒おきにして回数だけつなぐ。"""
    lt, lp = np.array(job["t"], float), np.array(job["P"], float)
    lt = lt - lt[0]
    one = np.arange(0, lt[-1], 0.5)
    P = np.tile(np.interp(one, lt, lp), int(job["reps"]))
    return np.arange(len(P)) * 0.5, P, one


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0 = time.time()
    t, P, one = series(job)
    print(json.dumps({"p": 0.1}), flush=True)
    fail, E, label = None, None, "セル"
    S0 = simple(job, t, P)
    try:
        E, V, soc, label, _ = electro(job, t, P)
    except Exception as e:  # PyBaMM の失敗は理由を画面に出す
        fail = str(e)[:200]
    hit = lambda T: next((f"{t[i] / 60:.1f} 分（{int(t[i] // (len(one) * 0.5)) + 1} 回目）" for i in range(len(t)) if T[i] >= LIM[0]), "届かない")
    k = max(1, len(t) // 500)
    ev = lambda a, d=2: [round(float(v), d) for v in np.asarray(a)[::k]]
    rep = {"kpis": [], "charts": [], "notes": ["電池のセルは公開データの " + label + " で代用しています。この車のセルではありません。", "冷却の強さ（UA・流量・チラーの上限）と熱容量は推定値です。温度の絶対値は、実車の温度の記録で合わせるまで信用しないでください。", "電力は出力を絞らない走行をくり返したものです。"]}
    if E is not None:
        rep["kpis"] = [["電池の最高温度（PyBaMM）", f"{E[:, 0].max():.1f} ℃"], ["同（ブラウザ版の抵抗の式）", f"{S0[:, 0].max():.1f} ℃"], [f"{LIM[0]:.0f} ℃（絞り始め）に届く時刻", hit(E[:, 0])], ["同（ブラウザ版の式）", hit(S0[:, 0])], ["終わりの残量", f"{soc[-1] * 100:.0f} %"], ["最低の電圧", f"{V.min():.0f} V"], ["平均の発熱（PyBaMM／ブラウザ版の式）", f"{E[:, 2].mean() / 1000:.2f}／{S0[:, 2].mean() / 1000:.2f} kW"]]
        x = ev(t / 60, 3)
        rep["charts"] = [{"title": "温度", "xl": "時間 [分]", "yl": "℃", "x": x, "ys": [["電池（PyBaMM）", ev(E[:, 0])], ["電池（ブラウザ版の式）", ev(S0[:, 0])], ["冷却水", ev(E[:, 1])]]},
                         {"title": "電池の電圧", "xl": "時間 [分]", "yl": "V", "x": x, "ys": [["端子電圧", ev(V, 1)]]}]
    out = {"ok": fail is None, "fail": fail, "lap": None, "offMax": None, "wall_s": round(time.time() - t0, 1), "report": rep}
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
