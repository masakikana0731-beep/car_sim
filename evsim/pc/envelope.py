"""4輪の限界：荷重の移動、舵、4輪の滑り、デフ（LSD）、ブレーキの前後配分を同時に解いて、曲がりながら出せる加速・減速の最大を探す（CasADi＋IPOPT）。

    python envelope.py 入力.json 出力.json

ブラウザ版の限界線図は「軸ごとの摩擦の楕円」で見る。ここでは輪ごとに、つり合い（前後・左右・ヨー）をすべて満たす答えだけを認める。
"""
from __future__ import annotations

import casadi as ca
import numpy as np

from common import chart, run, say
from tyre import G, drag, force, loads


def problem(c, goal, brake="fixed", diff=None):
    """goal：'ay'／'acc'／'brk'。brake：'fixed'（配分は決まった値）、'free'（配分も選ぶ）、'abs'（輪ごとに緩められる）。返り値：解く関数。"""
    o = ca.Opti()
    d, be, k = o.variable(), o.variable(), o.variable(4)
    ax, ay, bF = o.variable(), o.variable(), o.variable()
    u, f, b0, Fm = o.parameter(), o.parameter(), o.parameter(), o.parameter()
    a, b, T, R = c["a"], c["L"] - c["a"], c["T"] / 2, c["R"]
    r = ay * G / u
    Fz = loads(c, u, ax * G, ay * G)
    X, Y, sx, M = [], [], 0, 0
    for i in range(4):
        fr = i < 2
        xw, yw, dl = (a if fr else -b), (T if i % 2 == 0 else -T), (d if fr else 0)
        al = dl - ca.atan((u * ca.tan(be) + xw * r) / (u - yw * r))
        fx, fy = force(c["tF"] if fr else c["tR"], Fz[i], k[i] / 10, al)
        gx, gy = fx * ca.cos(dl) - fy * ca.sin(dl), fx * ca.sin(dl) + fy * ca.cos(dl)
        X.append(fx)
        sx += gx
        Y.append(gy)
        M += xw * gy - yw * gx
    W = c["m"] * G
    o.subject_to((sx - c["m"] * ax * G - drag(c, u)) / W == 0)
    o.subject_to((sum(Y) - c["m"] * ay * G) / W == 0)
    o.subject_to(M / (W * c["L"]) == 0)
    o.subject_to(o.bounded(-c["steer"], d, c["steer"]))
    o.subject_to(o.bounded(-0.35, be, 0.35))
    o.subject_to(o.bounded(-1.3, k, 1.3))
    o.subject_to(o.bounded(0.3, bF, 0.95))
    o.subject_to(ay >= 0)
    if goal == "brk":
        p = o.variable()                                   # ブレーキの強さ（車重に対する割合）
        o.subject_to(o.bounded(0, p, 4))
        for i in range(4):
            t = p * (bF if i < 2 else 1 - bF) / 2
            o.subject_to(-X[i] / W == t) if brake != "abs" else o.subject_to(o.bounded(-t, X[i] / W, 0))
        if brake == "fixed":
            o.subject_to(bF == b0)
        o.set_initial(p, 0.3)
    else:
        sF, sR = X[0] + X[1], X[2] + X[3]
        o.subject_to((sF - c["share"] * (sF + sR)) / W == 0)
        o.subject_to((sF + sR) / W <= Fm / W)
        for q, (i, j), s, on in ((diff[0] if diff else c["lsdF"], (0, 1), sF, c["share"] > 0), (diff[1] if diff else c["lsdR"], (2, 3), sR, c["share"] < 1)):
            lim = q[0] / R + (q[1] - 1) / (q[1] + 1) * ca.sqrt(s * s + 100)
            if on and lim is not None and q[1] < 50:
                o.subject_to((X[i] - X[j] - lim) / W <= 0)
                o.subject_to((X[j] - X[i] - lim) / W <= 0)
            elif not on:
                o.subject_to(X[i] / W == 0)
    if goal == "ay":
        o.subject_to(ax == 0)
        o.minimize(-ay + 1e-4 * ca.sumsqr(k))
    else:
        o.subject_to(ay == f)
        o.minimize((-ax if goal == "acc" else ax) + 1e-4 * ca.sumsqr(k))
    o.solver("ipopt", {"print_time": False, "error_on_fail": True}, {"print_level": 0, "sb": "yes", "max_iter": 200, "tol": 1e-6})
    V = [d, be, k, ax, ay, bF]
    mem = {}

    def go(u_, f_=0.0, bias=None, warm=True):
        o.set_value(u, u_)
        o.set_value(f, f_)
        o.set_value(b0, c["bF"] if bias is None else bias)
        o.set_value(Fm, float(np.interp(u_, c["u"], c["Fmax"])))
        for start in ([mem["x"]] if warm and "x" in mem else []) + [[0.02 + 0.03 * f_, -0.01, 0.2 if goal == "acc" else -0.2 if goal == "brk" else 0.02, 0.1 if goal == "acc" else -0.3 if goal == "brk" else 0, max(f_, 0.3 if goal == "ay" else 0), c["bF"]], [0.06, -0.05, 0.4 if goal == "acc" else -0.4, 0, max(f_, 0.6 if goal == "ay" else 0), c["bF"]], [0.1, -0.03, -0.1 if goal == "brk" else 0.05, -0.1 if goal == "brk" else 0, max(f_, 0.5 if goal == "ay" else 0), c["bF"]], [0.01, 0.01, -0.6 if goal == "brk" else 0.5, -0.8 if goal == "brk" else 0.2, max(f_, 0.9 if goal == "ay" else 0), 0.8]]:
            for v, x in zip(V, start):
                o.set_initial(v, x)
            try:
                s = o.solve()
            except RuntimeError:
                continue
            mem["x"] = [s.value(v) for v in V]
            return dict(ax=float(s.value(ax)), ay=float(s.value(ay)), bF=float(s.value(bF)), d=float(s.value(d)), be=float(s.value(be)))
        return dict(ax=np.nan, ay=np.nan, bF=np.nan, d=np.nan, be=np.nan)
    return go


def build(job):
    c, us, fs = job["ch"], job["us"], np.array(job["fs"])
    n = len(fs)
    AX, BX = np.array(job["ax"]).reshape(len(us), n) / G, np.array(job["bx"]).reshape(len(us), n) / G
    lat, acc = problem(c, "ay"), problem(c, "acc")
    opn, lock = problem(c, "acc", diff=([0, 1], [0, 1])), problem(c, "acc", diff=([0, 99], [0, 99]))
    fix, free, abs4 = (problem(c, "brk", q) for q in ("fixed", "free", "abs"))
    top = np.array([lat(u)["ay"] for u in us])
    if not np.isfinite(top).all():
        raise RuntimeError("横の限界が解けませんでした")
    say(0.1)
    g = np.array([0, 0.2, 0.4, 0.55, 0.7, 0.8, 0.9, 0.96])
    i = min(1, len(us) - 1)
    res = {}
    for j, u in enumerate(us):
        res[j] = {k: [p(u, q * top[j]) for q in g] for k, p in (("acc", acc), ("fix", fix), ("free", free), ("abs", abs4)) + ((("open", opn), ("lock", lock)) if j == 0 else ())}
        say(0.1 + 0.6 * (j + 1) / len(us))
    biases = np.arange(0.5, 0.901, 0.025)
    score = []
    for b in biases:
        score.append(np.nanmean([-fix(us[i], q * top[i], b, warm=False)["ax"] for q in (0, 0.3, 0.6, 0.8)]))
    score = np.array(score)
    best = float(biases[np.nanargmax(score)])
    now = float(np.interp(c["bF"], biases, score))
    say(0.95)
    v = lambda j, k, w="ax": np.array([x[w] for x in res[j][k]])
    kmh = round(us[i] * 3.6)
    a = g * top[i]
    nan = lambda y: np.interp(np.arange(len(y)), np.nonzero(np.isfinite(y))[0], y[np.isfinite(y)]) if np.isfinite(y).any() else np.zeros(len(y))
    miss = sum(not np.isfinite(x["ax"]) for q in res.values() for v_ in q.values() for x in v_)
    diffs = []
    if c["share"] < 1:
        k = 5
        diffs = [[f"立ち上がり（{round(us[0] * 3.6)} km/h、横の限界の8割）：普通のデフ／今のデフ／左右を自由に配分", "／".join(f"{x:.2f}" for x in (v(0, "open")[k], v(0, "acc")[k], v(0, "lock")[k])) + " G"]]
    return {"kpis": [[f"{round(u * 3.6)} km/h の横の限界（ブラウザ版の線図）", f"{t:.2f} G（{y / G:.2f} G）"] for u, t, y in zip(us, top, job["ay"])] + [[f"{kmh} km/h の減速：今の配分／配分を選ぶ／4輪 ABS", f"{-v(i, 'fix')[0]:.2f}／{-v(i, 'free')[0]:.2f}／{-v(i, 'abs')[0]:.2f} G"],
                     ["一番よく止まる前の割合：まっすぐ／曲がりながら（横の限界の7割）", f"{v(i, 'free', 'bF')[0]:.2f}／{v(i, 'free', 'bF')[4]:.2f}（今は {c['bF']:.2f}）"], ["1つに決めるなら（まっすぐ〜横の限界の8割の平均）", f"{best:.2f}、減速 {100 * (score.max() / now - 1):+.1f} %"]] + diffs,
            "charts": [chart(f"限界線図（{kmh} km/h）：減速", "横 [G]", "G", a, ["4輪 ABS", nan(-v(i, "abs"))], ["今の配分・ABSなし", nan(-v(i, "fix"))], ["ブラウザ版", np.interp(g, fs, BX[i])], d=3), chart(f"限界線図（{kmh} km/h）：加速", "横 [G]", "G", a, ["4輪を同時に解く", nan(v(i, "acc"))], ["ブラウザ版", np.interp(g, fs, AX[i])], d=3),
                       chart("一番よく止まる前の割合", "横 [G]", "割合", a, [f"{kmh} km/h", nan(v(i, "free", "bF"))], ["今", np.full(len(a), c["bF"])], d=3), chart("配分と減速（平均）", "前の割合", "G", biases, ["減速", nan(score)], d=3)],
            "notes": ["タイヤの式と荷重移動はブラウザ版と同じです。キャンバー、サスの動き、路面の凹凸は入っていません。ブラウザ版の線図は、物理の試し走りで小さめに直してあるので、その分の差も含みます。", "前の割合を小さくすると、後輪が先にロックして回りやすくなります。「一番よく止まる」は、安定の余裕を見ていない値です。", f"解けなかった点は {miss} 個で、前後の点から線でつないでいます。"]}


if __name__ == "__main__":
    run(build)
