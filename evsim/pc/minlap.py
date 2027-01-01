"""最短ラップの最適化（CasADi＋IPOPT）：走るラインと速さを同時に決める。

    python minlap.py 入力.json 出力.json

車は質点。出せる前後・左右の力は、ブラウザ版の限界線図（g-g-v、物理の試し走りで合わせたもの）の表をそのまま制約にする。
今の「ラインを先に決め、3段計算で速さを決める」計画との差が、ラインと速さを同時に選ぶ効き目になる。
入れていないもの：荷重移動の遅れ、ヨーの慣性、縦の曲率、タイヤ・ブレーキの温度。なので、出るのは「計画の上限」で、実際に走れるタイムではない。
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import casadi as ca
import numpy as np
from scipy.interpolate import PchipInterpolator

G = 9.81
W = 0.5                # 舵とペダルのギザギザを抑える正則化の重さ


def smooth(a, n):
    k = np.hanning(2 * n + 3)[1:-1]
    k /= k.sum()
    return np.convolve(np.concatenate([a[-n:], a, a[:n]]), k, "valid")


def solve(job: dict, step: float = 6.0, hold: bool = False, mod: dict | None = None):
    """hold=True なら今のラインに固定して、速さだけを最適化する（差の内訳を見るため）。
    mod：推定値を振るときの倍率（spread.py）。mu＝タイヤ、lat＝横の限界だけ、m＝車重、CdA＝空気抵抗、F＝駆動力。"""
    q = {"mu": 1.0, "lat": 1.0, "m": 1.0, "CdA": 1.0, "F": 1.0, **(mod or {})}
    L, g = job["line"], job["ggv"]
    a = lambda k: np.array(L[k], float)
    cx, cy = a("cx"), a("cy")
    N0 = len(cx)
    seg = np.hypot(np.roll(cx, -1) - cx, np.roll(cy, -1) - cy)
    s0 = np.concatenate([[0], np.cumsum(seg)])
    total = s0[-1]
    N = int(round(total / step))
    s = np.arange(N) * total / N
    ds = total / N
    per = lambda v: np.interp(s, s0, np.append(v, v[0]))
    sx, sy = smooth(cx, 4), smooth(cy, 4)
    x, y = per(sx), per(sy)
    dx, dy = np.roll(x, -1) - np.roll(x, 1), np.roll(y, -1) - np.roll(y, 1)
    th = np.unwrap(np.arctan2(dy, dx))
    wind = round((th[-1] - th[0]) / (2 * math.pi)) * 2 * math.pi
    kc = smooth((np.append(th[1:], th[0] + wind) - np.insert(th[:-1], 0, th[-1] - wind)) / (2 * ds), 1)
    nx, ny = -np.sin(th), np.cos(th)
    hw, mu, gr = per(a("hw")), per(a("mu")), per(a("sinG"))
    room = np.maximum(hw - job["halfWidth"] - 0.1, 0.05)
    # 今のライン（初期値と比較用）：中心線からの横ずれ
    px, py = per(a("X")), per(a("Y"))
    n_now = np.clip((px - x) * nx + (py - y) * ny, -room, room)
    v_now = np.maximum(per(np.array(job["V"], float)), 3.0)
    kl = per(np.array(job["K"], float))

    # 限界線図の表を、なめらかな式にする：加速は A ≦ 駆動力の上限(速さ) かつ (A/タイヤの上限)²＋f^pa ≦ 1、ブレーキは (A/上限(速さ))²＋f^pb ≦ 1。
    #  f＝横の限界の何割を使っているか。指数は表に合わせて決める（表のままだと角があり、最適化が収束しない）
    us, fs = np.array(g["u"], float), np.array(g["f"], float)
    AX, BX = (np.array(g[q], float).reshape(len(fs), len(us)) for q in ("ax", "bx"))
    ug = np.linspace(us[0], us[-1], 16)
    spl = lambda k, v: ca.interpolant(k, "bspline", [ug], PchipInterpolator(us, v)(ug))
    ay_t, ax_t, bx_t = spl("ay", np.array(g["ay"], float)), spl("ax", AX[0]), spl("bx", BX[0])
    grip = float(AX[:3, :6].max())
    drag = 0.6 * job["car"]["CdA"] * us ** 2 / job["car"]["m"]                 # 表の加速は空気抵抗を引いたあとの値
    slow = us < 30

    def power(t, top):
        e = []
        for i, fi in enumerate(fs):
            if 0.5 < fi < 0.97:
                r = np.minimum(t[i] / top, 0.99)
                e += list((np.log(1 - r ** 2) / math.log(fi))[slow & (t[i] < 0.97 * AX[0] if t is AX else slow)])
        return float(np.clip(np.median(e), 2, 8)) if e else 2.0
    pa, pb = power(AX, grip), power(BX, BX[0])
    vtop = min(float(g["vtop"]), us[-1])
    if mod:
        ay_t = spl("ay", np.array(g["ay"], float) * q["mu"] * q["lat"])
        ax_t = spl("ax", ((AX[0] + drag) * q["F"] - drag * q["CdA"]) / q["m"])
        bx_t = spl("bx", BX[0] * q["mu"] + drag * (q["CdA"] / q["m"] - q["mu"]))
        grip *= q["mu"]

    o = ca.Opti()
    n, xi, v = o.variable(N), o.variable(N), o.variable(N)     # 横ずれ [m]、ラインの向きのずれ [rad]、速さ [10 m/s]
    k, ax = o.variable(N), o.variable(N)                       # 曲率 [1/10 m]、正味の前後加速度（勾配を除く）[g]
    nxt = ca.vertcat(ca.DM(range(1, N)), 0)
    nx_i = [int(i) for i in np.r_[1:N, 0]]
    V, K, A = v * 10, k / 10, ax * G
    sf = (1 - n * kc) / (V * ca.cos(xi))                        # dt/ds
    fn = V * ca.sin(xi) * sf
    fx = V * K * sf - kc
    fv = (A - G * gr) * sf
    mid = lambda f: (f + f[nx_i]) / 2 * ds
    o.subject_to((n[nx_i] - n - mid(fn)) == 0)
    o.subject_to((xi[nx_i] - xi - mid(fx)) * 10 == 0)
    o.subject_to(V[nx_i] - V - mid(fv) == 0)
    o.subject_to(o.bounded(n_now - 0.15, n, n_now + 0.15) if hold else o.bounded(-room, n, room))
    o.subject_to(o.bounded(-0.6, xi, 0.6))
    o.subject_to(o.bounded(0.3, v, vtop / 10))
    ay = V * V * K
    each = lambda t: t.map(N)(V.T).T
    f2 = (ay / (each(ay_t) * mu)) ** 2 + 1e-6
    f = ca.sqrt(f2)
    o.subject_to(A <= each(ax_t))
    o.subject_to((ca.fmax(A, 0) / (grip * mu)) ** 2 + f2 ** (pa / 2) <= 1)
    o.subject_to((ca.fmin(A, 0) / (each(bx_t) * mu)) ** 2 + f2 ** (pb / 2) <= 1)
    T = ca.sum1(sf) * ds
    dk, da = k[nx_i] - k, ax[nx_i] - ax
    o.minimize(T + W * (2 * ca.sumsqr(dk) + 0.1 * ca.sumsqr(da)))      # 小さな正則化：舵とペダルのギザギザを抑える
    o.set_initial(n, n_now)
    o.set_initial(xi, np.arctan((np.roll(n_now, -1) - np.roll(n_now, 1)) / (2 * ds)))
    v0 = np.minimum(smooth(v_now, 2) * 0.9, vtop * 0.97)
    o.set_initial(v, v0 / 10)
    nn = np.r_[1:N, 0]
    o.set_initial(k, smooth(kl, 1) * 10)
    o.set_initial(ax, ((v0[nn] ** 2 - v0 ** 2) / (2 * ds) + G * gr) / G)
    o.solver("ipopt", {"print_time": False, "expand": False, "error_on_fail": True}, {"print_level": 0, "sb": "yes", "max_iter": 400, "tol": 1e-4, "acceptable_tol": 1e-3, "acceptable_iter": 8, "max_wall_time": 900})
    o.callback(lambda i: i % 5 == 0 and print(json.dumps({"p": round(min(0.95, 1 - math.exp(-i / 45)), 2)}), flush=True))
    ok = True
    try:
        sol = o.solve()
        val = sol.value
    except RuntimeError:
        ok, val = False, o.debug.value
    n, xi, V, K, A, f, sf = (np.array(val(q)).ravel() for q in (n, xi, V, K, A, f, sf))
    stats = o.stats()
    return dict(ok=ok, status=stats["return_status"], iters=stats["iter_count"], lap=float(sf.sum() * ds), s=s, ds=ds, x=x + n * nx, y=y + n * ny, psi=th + xi, n=n, n_now=n_now, V=V, K=K, A=A, f=f, dt=sf * ds, gr=gr, room=room, pa=pa, pb=pb)


COLS = ["t", "x", "y", "psi", "u", "vv", "r", "ax", "ay", "phi", "th", "z", "delta", "thr", "brk", "gear", "rpm", "Tax"] + [f"{k}{i}" for k in ("Fz", "defl", "use", "al", "kap", "w", "gam", "fxw", "fyw", "dl", "zu") for i in range(4)]


def rows_of(r, car, back=300.0):
    """画面で再生できる記録にする。4輪の荷重・ロール・ピッチは静的なつり合いからの目安。"""
    N, ds = len(r["V"]), r["ds"]
    b = int(back / ds)
    idx = np.r_[N - b:N, 0:N, 0:3]
    t = np.concatenate([[0], np.cumsum(r["dt"][idx])[:-1]])
    psi = np.unwrap(r["psi"][idx])
    tt = np.arange(0, t[-1], 0.025)
    at = lambda a: np.interp(tt, t, a)
    u, K, A, f = at(r["V"][idx]), at(r["K"][idx]), at(r["A"][idx]), at(r["f"][idx])
    x, y = at(r["x"][idx]), at(r["y"][idx])
    return rows_from(tt, x, y, at(psi), u, np.zeros_like(tt), u * K, A, u * u * K, f, np.arctan(car["L"] * K), car)


def rows_from(tt, x, y, psi, u, vv, r, A, ay, f, d, car):
    m, L, h, T, R = car["m"], car["L"], car["h"], car["T"], car["R"]
    lat, lon = m * ay * h / T, m * A * h / L
    st = [m * G * car["front"] / 2, m * G * (1 - car["front"]) / 2]
    rs = car["rsF"]
    Fz = np.maximum(np.stack([st[0] - lat * rs - lon / 2, st[0] + lat * rs - lon / 2, st[1] - lat * (1 - rs) + lon / 2, st[1] + lat * (1 - rs) + lon / 2]), 0)
    amax = np.maximum(np.abs(A).max(), 1)
    use = np.clip(np.hypot(f, A / amax * np.sqrt(np.maximum(0, 1 - f ** 2))), 0, 1)
    z = np.zeros_like(tt)
    cols = [tt, x, y, psi, u, vv, r, A, ay, ay / G * car["rollGrad"], -A / G * car["pitchGrad"], z, d, np.clip(A / amax, 0, 1), np.clip(-A / amax, 0, 1), z + 1, z, z]
    for a in (Fz, [z] * 4, [use] * 4, [z] * 4, [z] * 4, [u / R] * 4, [z] * 4, [z] * 4, [z] * 4, [d, d, z, z], [z] * 4):
        cols += list(a)
    return [[float(f"{v:.6g}") for v in q] for q in np.stack(cols, 1)]


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0 = time.time()
    r, h = solve(job), solve(job, hold=True)
    now = float(job["lapPlan"])
    every = lambda a: [round(float(v), 2) for v in np.asarray(a)[::3]]
    rep = {"kpis": [["ラインと速さを最適化（計画の上限）", f"{r['lap']:.2f} 秒"], ["同じ式で、今のラインのまま", f"{h['lap']:.2f} 秒" if h["ok"] else "—"], ["ラインを変えた効き目", f"{r['lap'] - h['lap']:+.2f} 秒" if h["ok"] else "—"], ["ブラウザ版の計画", f"{now:.2f} 秒"]],
           "charts": [{"title": "速さ", "xl": "距離 [m]", "yl": "km/h", "x": every(r["s"]), "ys": [["最適化", every(r["V"] * 3.6)], ["今の計画", every(np.interp(r["s"], np.linspace(0, r["s"][-1] + r["ds"], len(job["V"]), endpoint=False), np.array(job["V"]) * 3.6))]]},
                      {"title": "中心線からの横ずれ（＋＝左）", "xl": "距離 [m]", "yl": "m", "x": every(r["s"]), "ys": [["最適化", every(r["n"])], ["今のライン", every(r["n_now"])]]}],
           "notes": ["「今のラインのまま」と「ブラウザ版の計画」の差は、限界線図をなめらかな式に置きかえたことと、ヨーの慣性などを入れていないことの分です。", "車は質点で、荷重移動の遅れと温度は入っていません。実際に走れるタイムではなく、計画の上限です。", "最適化は道の幅の内側だけを使います（縁石は使いません）。今のラインは縁石を使うコースがあります。", "再生中の4輪荷重とロールは静的なつり合いからの目安です。"]}
    out = {"ok": r["ok"], "fail": None if r["ok"] else f"最適化が収束しませんでした（{r['status']}）", "lap": round(r["lap"], 3) if r["ok"] else None, "offMax": None, "wall_s": round(time.time() - t0, 1), "cols": COLS, "rows": rows_of(r, job["car"]) if r["ok"] else [], "report": rep}
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
