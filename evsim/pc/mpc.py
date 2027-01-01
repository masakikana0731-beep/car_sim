"""予測制御（do-mpc）：1秒先までの動きを毎回解きながら、タイヤの限界の中で計画のラインと速さを追う。

    python mpc.py 入力.json 出力.json

車は2輪モデル（前後・横・ヨー）。タイヤは MF 5.2、荷重の移動と、左右の荷重差によるグリップの減りも入れる。
「分かっている車」と「実際の車」は別に計算し、実際の車のグリップを変えて、外れたときの強さも見る。
"""
from __future__ import annotations

import json
import math
import sys
import time
import warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import casadi as ca
import numpy as np

from common import chart, say
from minlap import COLS, rows_from
from tyre import G, drag, force, loads

warnings.filterwarnings("ignore")
DT, HOR = 0.05, 20


def line(job):
    """計画のラインを、距離の表（曲率、速さ、勾配、道の端までの余裕）にする。"""
    L = job["line"]
    X, Y = np.array(L["X"], float), np.array(L["Y"], float)
    seg = np.hypot(np.roll(X, -1) - X, np.roll(Y, -1) - Y)
    s0 = np.concatenate([[0], np.cumsum(seg)])
    S = s0[-1]
    N = int(round(S / 4))
    s = np.arange(N) * S / N
    per = lambda a: np.interp(s, s0, np.append(a, a[0]))
    th = np.unwrap(np.arctan2(np.roll(Y, -1) - np.roll(Y, 1), np.roll(X, -1) - np.roll(X, 1)))
    wind = round((th[-1] - th[0]) / 2 / math.pi) * 2 * math.pi
    w = np.interp(s, s0, np.append(th, th[0] + wind))
    k = (np.roll(w, -1) - np.roll(w, 1)) / (2 * S / N)
    k[0], k[-1] = (w[1] - w[-1] + wind) / (2 * S / N), (w[0] + wind - w[-2]) / (2 * S / N)
    h = np.hanning(7)[1:-1]
    k = np.convolve(np.concatenate([k[-2:], k, k[:2]]), h / h.sum(), "valid")
    nx, ny = np.array(L["nx"]), np.array(L["ny"])
    off = (X - np.array(L["cx"])) * nx + (Y - np.array(L["cy"])) * ny
    hw = np.array(L["hw"]) - job["halfWidth"]
    return dict(S=S, s=s, k=k, V=per(np.array(job["V"], float)), sg=per(np.array(L["sinG"], float)), mu=per(np.array(L["mu"], float)), lo=per(-hw - off), hi=per(hw - off), x=per(X), y=per(Y), th=w, wind=wind)


def wrap3(T, f, n=3):
    """同じ周を3つつないだ、なめらかな表（距離 −1周〜＋2周）。"""
    s = np.concatenate([T["s"] + i * T["S"] for i in (-1, 0, 1)])
    return ca.interpolant("f", "bspline" if n == 3 else "linear", [s], np.tile(f, 3))


def dyn(c, x, um, muk, k, sg):
    """状態の変わり方。x：距離 s、横ずれ n、向きのずれ xi、横の速さ v、ヨーの速さ r、車速 u、舵 d、前後の力 q（車重に対する割合）。"""
    s, n, xi, v, r, u, d, q = x
    a, b, m = c["a"], c["L"] - c["a"], c["m"]
    P = ca.fmax(q, 0)
    B = ca.fmin(q, 0)
    fF, fR = m * G * (P * c["share"] + B * c["bF"]) / 2, m * G * (P * (1 - c["share"]) + B * (1 - c["bF"])) / 2
    ax0 = q * G - drag(c, u) / m
    Fz = loads(c, u, ax0, u * r)
    al = [d - ca.atan((v + a * r) / u), -ca.atan((v - b * r) / u)]
    Y, use = [], []
    for j, f in enumerate((fF, fR)):
        y, D, Dy = 0, 0, 0
        for i in (2 * j, 2 * j + 1):
            K = c["tF" if j == 0 else "tR"]
            y += force(K, Fz[i], 0.0, al[j], muk)[1]
            z = (Fz[i] - K["Fz0"]) / K["Fz0"]
            D += (K["PDX1"] + K["PDX2"] * z) * muk * Fz[i]
            Dy += (K["PDY1"] + K["PDY2"] * z) * muk * Fz[i]
        e = 2 * f / D
        rt = ca.sqrt(0.5 * (1 - e * e + ca.sqrt((1 - e * e) ** 2 + 1e-3)))          # 前後の力を使った分、横の力が減る
        Y.append(y * rt)
        use.append((y * rt / Dy) ** 2 + e * e)
    ax = (2 * (fF + fR) - Y[0] * ca.sin(d) - drag(c, u)) / m - G * sg
    sd = (u * ca.cos(xi) - v * ca.sin(xi)) / (1 - n * k)
    f = [sd, u * ca.sin(xi) + v * ca.cos(xi), r - k * sd, (Y[0] * ca.cos(d) + Y[1]) / m - u * r, (a * Y[0] * ca.cos(d) - b * Y[1]) / c["Iz"], ax + v * r, um[0], um[1]]
    return f, use, al, (Y[0] + Y[1]) / m, ax


NAMES = ("s", "n", "xi", "v", "r", "u", "d", "q")


def drive(c, T, grip=1.0, prog=None, keep=1.0, end=None):
    """keep：計画の速さの何倍を目標にするか。grip：実際の車のグリップ ÷ 予測に使うグリップ。"""
    import do_mpc
    tab = {k: wrap3(T, T[k]) for k in ("k", "V")} | {k: wrap3(T, T[k], 1) for k in ("sg", "mu", "lo", "hi")}
    M = do_mpc.model.Model("continuous")
    X = [M.set_variable("_x", n) for n in NAMES]
    U = [M.set_variable("_u", n) for n in ("dd", "dq")]
    f, use, al, _, _ = dyn(c, X, U, tab["mu"](X[0]), tab["k"](X[0]), tab["sg"](X[0]))
    for n, e in zip(NAMES, f):
        M.set_rhs(n, e)
    M.set_expression("uF", use[0])
    M.set_expression("uR", use[1])
    M.set_expression("ev", X[5] - keep * tab["V"](X[0]))
    M.setup()
    C = do_mpc.controller.MPC(M)
    C.settings.n_horizon, C.settings.t_step, C.settings.store_full_solution = HOR, DT, False
    C.settings.collocation_deg, C.settings.nlpsol_opts = 2, {"ipopt.print_level": 0, "ipopt.sb": "yes", "print_time": 0, "ipopt.max_iter": 60, "ipopt.tol": 1e-3, "ipopt.acceptable_tol": 1e-2, "ipopt.acceptable_iter": 3, "ipopt.warm_start_init_point": "yes", "ipopt.mu_init": 1e-3}
    l = 0.5 * M.aux["ev"] ** 2 + 2.0 * X[1] ** 2 + 20 * X[2] ** 2
    C.set_objective(mterm=l, lterm=l)
    C.set_rterm(dd=2.0, dq=0.02)
    C.bounds["lower", "_u", "dd"], C.bounds["upper", "_u", "dd"] = -0.8, 0.8
    C.bounds["lower", "_u", "dq"], C.bounds["upper", "_u", "dq"] = -12, 6
    C.bounds["lower", "_x", "d"], C.bounds["upper", "_x", "d"] = -c["steer"], c["steer"]
    C.bounds["lower", "_x", "u"] = 2.0
    Fm = ca.interpolant("F", "linear", [np.array(c["u"])], np.array(c["Fmax"]) / (c["m"] * G))
    C.set_nl_cons("pw", X[7] - Fm(ca.fmin(X[5], c["u"][-1])), ub=0, soft_constraint=True, penalty_term_cons=500)
    for n in ("uF", "uR"):
        C.set_nl_cons(n, M.aux[n], ub=0.97, soft_constraint=True, penalty_term_cons=300)
    C.set_nl_cons("hi", X[1] - tab["hi"](X[0]), ub=0, soft_constraint=True, penalty_term_cons=500)
    C.set_nl_cons("lo", tab["lo"](X[0]) - X[1], ub=0, soft_constraint=True, penalty_term_cons=500)
    C.setup()
    # 実際の車：同じ式を、グリップを変えて、細かい刻みで
    xs, um = ca.SX.sym("x", 8), ca.SX.sym("u", 2)
    pk, ps, pm = ca.SX.sym("k"), ca.SX.sym("g"), ca.SX.sym("m")
    g = dyn(c, ca.vertsplit(xs), ca.vertsplit(um), pm, pk, ps)
    F = ca.Function("f", [xs, um, pk, ps, pm], [ca.vertcat(*g[0]), ca.vertcat(*g[1]), g[3], g[4], ca.vertcat(*g[2])])
    N, S = len(T["s"]), T["S"]
    at = lambda k, s: float(np.interp(s % S, T["s"], T[k], period=S))
    s0 = -300.0
    x = np.array([s0, 0, 0, 0, at("V", s0) * 0.95 * at("k", s0), at("V", s0) * 0.95, c["L"] * at("k", s0), 0.0])
    C.x0 = x.reshape(-1, 1)
    C.set_initial_guess()
    log, tm, bad, h = [], [], 0, DT / 20
    while x[0] < (end or S + 20) and len(log) < 8000:
        t0 = time.perf_counter()
        u = C.make_step(x.reshape(-1, 1)).ravel()
        tm.append(time.perf_counter() - t0)
        bad += not C.data.success[-1, 0]
        for j in range(20):
            ar = lambda q: F(q, u, at("k", q[0]), at("sg", q[0]), at("mu", q[0]) * grip)
            r = ar(x)
            if j % 10 == 0:
                log.append([len(log) * DT / 2, *x, float(r[2]), float(r[3]), *np.sqrt(np.array(r[1]).ravel())])
            x = x + h * np.array(ar(x + h / 2 * np.array(r[0]).ravel())[0]).ravel()
        Fx = float(np.interp(x[5], c["u"], c["Fmax"])) / (c["m"] * G)
        x[7] = min(x[7], Fx)
        if prog and len(tm) % 40 == 0:
            prog((x[0] + 300) / (S + 320))
        out = max(x[1] - at("hi", x[0]), at("lo", x[0]) - x[1])
        if out > 3 or x[5] < 2 or not np.isfinite(x).all():
            return np.array(log), tm, bad, "コースから大きく外れた"
    return np.array(log), tm, bad, None


def summary(L, T):
    s, n = L[:, 1], L[:, 2]
    lap = lambda q: float(np.interp(q, s, L[:, 0]))
    w = (s >= 0) & (s <= T["S"])
    p = s[w] % T["S"]
    off = np.maximum(n[w] - np.interp(p, T["s"], T["hi"], period=T["S"]), np.interp(p, T["s"], T["lo"], period=T["S"]) - n[w])
    return lap(T["S"]) - lap(0), float(np.abs(n[w]).mean()), float(np.abs(n[w]).max()), float(max(off.max(), 0)), w


def main():
    job, t0 = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")), time.time()
    c, T = job["ch"], line(job)
    with ProcessPoolExecutor(2) as pool:                  # グリップが 5% 低い車は、別に並行して走らせる
        low = [pool.submit(drive, c, T, 0.95, None, k) for k in (1.0, 0.96)]
        L, tm, bad, fail = drive(c, T, 1.0, lambda p: say(0.9 * p))
        low = [q.result() for q in low]
    out = {"ok": fail is None, "fail": fail, "lap": None, "offMax": None}
    if not fail:
        lap, avg, mx, off, w = summary(L, T)
        txt = []
        for q in low:
            r2 = None if q[3] else summary(q[0], T)
            txt.append(f"{r2[0]:.2f} 秒、道から最大 {r2[3]:.2f} m" if r2 else q[3])
        s = L[:, 1]
        p = s % T["S"]
        turn = np.floor(s / T["S"])
        q = lambda k: np.interp(p, T["s"], T[k], period=T["S"])
        th = np.interp(p, np.append(T["s"], T["S"]), np.append(T["th"], T["th"][0] + T["wind"])) + turn * T["wind"]
        x, y = q("x") - np.sin(th) * L[:, 2], q("y") + np.cos(th) * L[:, 2]
        use = np.minimum(L[:, 11:13].max(1), 1)
        g = lambda i: L[:, i]
        out.update(lap=round(lap, 3), offMax=round(off, 2), cols=COLS, rows=rows_from(g(0), x, y, th + g(3), g(6), g(4), g(5), g(10), g(9), use, g(7), job["car"]))
        d = L[w]
        out["report"] = {"kpis": [["ラップ（ブラウザ版の計画）", f"{lap:.2f} 秒（{job['lapPlan']:.2f} 秒）"], ["ラインからのずれ：平均／最大（道からのはみ出し）", f"{avg:.2f}／{mx:.2f} m（{off:.2f} m）"], ["グリップが予測より 5% 低かったとき", txt[0]], ["　そのとき、目標の速さを 4% 下げておくと", txt[1]], ["1回の計算時間：ふつう／遅いとき（使える時間は 50 ms）", f"{np.median(tm) * 1000:.0f}／{np.percentile(tm, 99) * 1000:.0f} ms"], ["解けなかった回数", f"{bad} ／ {len(tm)} 回"]],
                         "charts": [chart("速さ", "距離 [m]", "km/h", d[:, 1], ["予測制御", d[:, 6] * 3.6], ["計画", q("V")[w] * 3.6], d=1), chart("ラインからのずれ（＋＝左）", "距離 [m]", "m", d[:, 1], ["ずれ", d[:, 2]]), chart("タイヤの使い方", "距離 [m]", "限界＝1", d[:, 1], ["前", d[:, 11]], ["後", d[:, 12]])],
                         "notes": ["車は2輪モデルです。サスの揺れ、変速、ABS、タイヤの温度は入っていません。14自由度で走らせた結果より、速めに出ることがあります。", "再生中の4輪荷重とロールは静的なつり合いからの目安です。"]}
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    say(1)


if __name__ == "__main__":
    main()
