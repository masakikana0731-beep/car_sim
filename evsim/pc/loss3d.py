"""素子の温度と電池の電圧で変わる損失を入れて、同じ走りをくり返したときの電費を出す。

    python loss3d.py 入力.json 出力.json

ブラウザ版の損失の表は、素子 80 ℃・電池の電圧は公称で固定。ここでは [温度][電圧][車速][駆動力] の4つの軸の表（ブラウザ版と同じモーター・素子の式で作る）を補間し、
素子・巻線・冷却水・電池の温度と、電池の残量・電圧を、損失とつないで進める。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from scipy.interpolate import RegularGridInterpolator

DT = 0.2
OCV = np.array([[0, .88], [.1, .94], [.5, 1], [.9, 1.05], [1, 1.08]])        # ext.js の NMC と同じ


def solve(job, fixed=False):
    """fixed=True：ブラウザ版と同じ（80 ℃・公称電圧）で固定。"""
    b, h, c = job["bat"], job["th"], job["cool"]
    t = np.array(job["t"], float)
    t -= t[0]
    g = np.arange(0, t[-1], DT)
    at = lambda a: np.tile(np.interp(g, t, np.array(a, float)), job["reps"])
    v, F, P0 = at(job["v"]), [at(f) for f in job["F"]], at(job["P"])
    N, A = len(v), job["ax"]
    sh = (len(job["Tj"]), len(job["Vk"]), job["nv"], job["nf"])
    tab = [RegularGridInterpolator((job["Tj"], job["Vk"], np.arange(job["nv"]) * a["dV"], np.linspace(-a["Fmax"], a["Fmax"], job["nf"])), np.stack([np.array(a[k], float).reshape(sh) for k in ("P", "Li", "Lm")], -1), bounds_error=False, fill_value=None) for a in A]
    ks = np.array([a["k"] for a in A])
    # 補機など、表に入っていない電力は、ブラウザ版の記録との差から（一定の値）
    v_ = np.clip(v, 0, (job["nv"] - 1) * A[0]["dV"])
    lim = [np.clip(f, -a["Fmax"], a["Fmax"]) for f, a in zip(F, A)]
    std = sum(T(np.column_stack([np.full(N, 80.0), np.full(N, 1.0), v_, f]))[:, 0] for T, f in zip(tab, lim))
    aux = float(np.median(P0 * 1000 - std))
    Tj, Tw, Tc, Tb, soc = np.full(len(A), 40.0), np.full(len(A), 60.0), 40.0, b["T0"], b["soc0"]
    o = np.zeros((N, 6))
    V = b["V"]
    for i in range(N):
        vk = np.clip(V / b["V"], job["Vk"][0], job["Vk"][-1])
        r = np.array([T([[80.0 if fixed else np.clip(Tj[j], job["Tj"][0], job["Tj"][-1]), 1.0 if fixed else vk, v_[i], lim[j][i]]])[0] for j, T in enumerate(tab)])
        P = r[:, 0].sum() + aux
        R = b["R"] * np.clip(np.exp(0.03 * (25 - Tb)), 0.6, 3)
        E = b["V"] * np.interp(soc, OCV[:, 0], OCV[:, 1])
        I = (E - np.sqrt(max(E * E - 4 * R * P, 0))) / (2 * R)
        V = E - I * R
        qj, qw = (Tj - Tc) / (h["Rj"] / ks), (Tw - Tc) / (h["Rw"] / ks)
        Tj = Tj + (r[:, 1] - qj) / (h["Cj"] * ks) * DT
        Tw = Tw + (r[:, 2] - qw) / (h["Cw"] * ks) * DT
        Tc += (qj.sum() + qw.sum() - (h["UA0"] + h["UAv"] * v[i]) * ks.sum() * (Tc - h["Ta"])) / (h["Cc"] * ks.sum()) * DT
        Tb += (I * I * R - min(h["UAb"] * max(0, Tb - c["Tbt"]), c["Qb"] * b["kwh"])) / (b["cb"] * b["kgPerKwh"] * b["kwh"]) * DT
        soc -= E * I * DT / (b["kwh"] * 3.6e6)
        o[i] = P, r[:, 1].sum(), r[:, 2].sum(), Tj.max(), V, soc
        if soc <= 0.02:
            o = o[:i + 1]
            break
    return o, v, len(g), I


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0 = time.time()
    a, v, n, _ = solve(job)
    print(json.dumps({"p": 0.5}), flush=True)
    f, *_ = solve(job, fixed=True)
    N = min(len(a), len(f))
    laps = N // n
    if laps < 1:
        out = {"ok": False, "fail": "1回走り切る前に電池が空になりました", "lap": None, "offMax": None}
    else:
        km = v[:n].sum() * DT / 1000
        e = lambda o, k, i=0: o[k * n:(k + 1) * n, i].sum() * DT / 3600           # Wh
        A_, F_ = [e(a, k) / km for k in range(laps)], [e(f, k) / km for k in range(laps)]
        L = lambda o: [e(o, laps - 1, i) for i in (1, 2)]
        la, lf = L(a), L(f)
        k = max(1, N // 500)
        x = [round(float(q), 2) for q in np.arange(0, N, k) * DT / 60]
        rep = {"kpis": [["電費（最後の1回）", f"{A_[-1]:.1f} Wh/km"], ["同（80 ℃・公称電圧で固定、ブラウザ版）", f"{F_[-1]:.1f} Wh/km"], ["差", f"{(A_[-1] / F_[-1] - 1) * 100:+.2f} %"], ["インバーターの損失（最後の1回、固定との差）", f"{la[0]:.0f} Wh（{(la[0] / lf[0] - 1) * 100:+.0f} %）"], ["モーターの損失（同）", f"{la[1]:.0f} Wh（{(la[1] / lf[1] - 1) * 100:+.0f} %）"],
                        ["素子の最高温度", f"{a[:, 3].max():.0f} ℃"], ["電池の電圧（最低〜最高）", f"{a[:, 4].min():.0f}〜{a[:, 4].max():.0f} V"], ["終わりの残量", f"{a[N - 1, 5] * 100:.0f} %"]] + ([["電池が空になるまで", f"{laps} 回"]] if laps < job["reps"] else []),
               "charts": ([{"title": "1回ごとの電費", "xl": "回", "yl": "Wh/km", "x": list(range(1, laps + 1)), "ys": [["温度と電圧で変わる", [round(float(q), 2) for q in A_]], ["固定（ブラウザ版）", [round(float(q), 2) for q in F_]]]}] if laps > 1 else []) + [{"title": "素子の温度", "xl": "時間 [分]", "yl": "℃", "x": x, "ys": [["素子", [round(float(a[i:i + k, 3].max()), 1) for i in range(0, N, k)]]]}, {"title": "電池の電圧", "xl": "時間 [分]", "yl": "V", "x": x, "ys": [["端子電圧", [round(float(a[i, 4]), 1) for i in range(0, N, k)]]]}],
               "notes": ["モーターと素子は代表的なものの値で、この車の部品ではありません。「固定」との差の向きと大きさを見るためのものです。", "電圧が下がると、高い速度では弱め界磁が増えてモーターの損失が増え、インバーターのスイッチングの損失は減ります。", "巻線の温度で銅損が増える分と、出力を絞る制御は入っていません。"]}
        out = {"ok": True, "fail": None, "lap": None, "offMax": None, "report": rep}
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
