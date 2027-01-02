"""サスの形：アームとタイロッドの位置から、上下に動いたときのキャンバー・トー・ロールセンターを出す（SymPy で式を立て、SciPy で解く）。

    python kc.py 入力.json 出力.json

実車のアームの位置は公開されていないので、逆に「ブラウザ版の値（ロールセンターの高さ、キャンバーとトーの変わり方、アンチダイブ）になる形」を探す。
その形で大きく動かしたとき、ブラウザ版の「まっすぐな比例」からどれだけ外れるかを見る。アームにかかる力も、つり合いから出す。
"""
from __future__ import annotations

import functools
import math

import numpy as np
import sympy as sp
from scipy.optimize import least_squares

from common import chart, run, say

D = math.pi / 180
LINKS = {"dw": ["下アーム前", "下アーム後", "上アーム前", "上アーム後", "タイロッド"], "strut": ["下アーム前", "下アーム後", "タイロッド"]}


@functools.lru_cache
def equations(kind):
    """ハブの位置 p と向き（3つの角度）についての、つながりの式とその傾き。点はすべて記号のまま。
    座標：x 前、y 外側、z 上（地面から）。ハブ側の点は、車輪の中心からの位置で書く。"""
    q = sp.symbols("px py pz a b c")
    R = sp.rot_axis1(-q[3]) * sp.rot_axis2(-q[4]) * sp.rot_axis3(-q[5])
    P = sp.Matrix(q[:3])
    v3 = lambda n: sp.Matrix(sp.symbols(f"{n}x {n}y {n}z"))
    nL = len(LINKS[kind])
    I, O, L = [v3(f"i{k}") for k in range(nL)], [v3(f"o{k}") for k in range(nL)], sp.symbols(f"L0:{nL}")
    f = [sp.sqrt(((P + R * o - i).T * (P + R * o - i))[0]) - l for i, o, l in zip(I, O, L)]
    args = [*q, *[x for m in I for x in m], *[x for m in O for x in m], *L]
    if kind == "strut":                                        # ストラット：上の取り付け点が、いつもハブ側の軸の上にある
        T, B, e1, e2 = v3("t"), v3("s"), v3("e"), v3("g")
        for e in (e1, e2):
            f.append(((R * e).T * (T - P - R * B))[0])
        args += [*T, *B, *e1, *e2]
    f = sp.Matrix(f)
    c, a = v3("k"), v3("w")                                    # 接地点（ハブから見た位置）と、車輪の軸
    con, ax = P + R * c, R * a
    args2 = [*q, *c, *a]
    return sp.lambdify(args, [f, f.jacobian(q)], cse=True), sp.lambdify(args2, [con, con.jacobian(q), ax], cse=True)


class Corner:
    """片側のサス。shape：形を決める5つの数（下アームの内側の高さ、上アームの内側の高さ／ストラットの傾き、前後の傾き、タイロッドの内側の高さと長さ）。"""

    def __init__(self, kind, g, shape):
        self.kind, self.g = kind, g
        R, hw = g["R"], g["T"] / 2
        self.c0 = np.array([0, hw, R])
        kpi, cas = (13 if kind == "strut" else 9) * D, 5 * D       # キングピンの傾き（推定）
        foot = np.array([g["trail"], hw - g["scrub"], 0.0])        # キングピンの軸が地面と交わる点
        up = lambda z: foot + z * np.array([-math.tan(cas), -math.tan(kpi), 1])
        lb = up(0.55 * R)
        z1, s2, s3, z4, l4 = shape
        front = g["front"]
        xT = -0.13 if front else 0.13
        if kind == "dw":
            ub = up(R + 0.16)
            arm = 0.36
            I = [lb + [0.16, -arm, 0], lb + [-0.16, -arm, 0], ub + [0.12, -0.24, 0], ub + [-0.12, -0.24, 0]]
            I[0][2], I[1][2] = z1, z1
            I[2][2], I[3][2] = s2 + 0.12 * s3, s2 - 0.12 * s3
            O = [lb, lb, ub, ub]
        else:
            top = up(R + 0.55)
            I = [lb + [0.16, -0.34, 0], lb + [-0.16, -0.34, 0]]
            I[0][2], I[1][2] = z1 + 0.16 * s3, z1 - 0.16 * s3
            O = [lb, lb]
        to = np.array([xT, lb[1] + 0.01, 0.8 * R])
        I.append(np.array([xT, to[1] - l4, z4]))
        O.append(to)
        self.I, self.O = np.array(I), np.array(O)
        par = [*self.I.ravel(), *(self.O - self.c0).ravel(), *np.linalg.norm(self.O - self.I, axis=1)]
        if kind == "strut":
            d = np.array([-math.tan(cas), -math.tan(s2), 1])         # 筒の向き（上の取り付け点を通る。キングピンの軸とは少し違う）
            d /= np.linalg.norm(d)
            base = top - 0.35 * d
            e1 = np.cross(d, [1, 0, 0])
            e1 /= np.linalg.norm(e1)
            par += [*top, *(base - self.c0), *e1, *np.cross(d, e1)]
        self.par = par
        self.F, self.C = equations(kind)
        self.con = [0, 0, -R, 0, 1, 0]
        self.q0 = np.array([*self.c0, 0, 0, 0])

    def solve(self, z, q=None):
        """車輪の中心を z [m] 持ち上げたときの姿勢。"""
        q = self.q0.copy() if q is None else q.copy()
        for _ in range(30):
            f, J = self.F(*q, *self.par)
            r = np.append(np.ravel(f), q[2] - self.c0[2] - z)
            A = np.vstack([J, [0, 0, 1, 0, 0, 0]])
            dq = np.linalg.solve(A, -r)
            q += np.clip(dq, -0.2, 0.2)
            if np.abs(dq).max() < 1e-11:
                return q, A
        raise RuntimeError("アームが届かない形です")

    def state(self, z, q=None):
        """キャンバー [度]（マイナス＝上が内側）、トー [度]（プラス＝内向き）、ロールセンターの高さ [m]、接地点の前後の動きやすさ。"""
        q, A = self.solve(z, q)
        t = np.linalg.solve(A, [0, 0, 0, 0, 0, 1.0])              # 1 m 上がるときの姿勢の変わり方
        c, Jc, ax = self.C(*q, *self.con)
        ax = np.ravel(ax)
        v = Jc @ t
        return q, dict(cam=-math.degrees(math.asin(ax[2])), toe=math.degrees(math.atan2(ax[0], ax[1])), rc=self.g["T"] / 2 * v[1] / v[2], lon=v[0] / v[2], y=float(np.ravel(c)[1]))

    def forces(self, F):
        """接地点の力 F [N]（前、外、上）を受けたときの、各アームの力 [N]（＋：引っぱり）。"""
        q, A = self.solve(0.0)
        _, Jc, _ = self.C(*q, *self.con)
        lam = np.linalg.solve(A.T, Jc.T @ np.array(F, float))
        return lam[: len(self.I)]


def fit(kind, g):
    """狙いの値になる形を探す。"""
    want = np.array([g["rc"], g["cam"], g["toe"], g["lon"], 0.0])

    def slopes(c):
        h = 0.005
        _, a = c.state(h)
        _, b = c.state(-h)
        _, m = c.state(0)
        bend = c.state(0.05)[1]["toe"] + c.state(-0.05)[1]["toe"]      # トーの曲がり具合：まっすぐに近い形を良い形とする
        return np.array([m["rc"], (a["cam"] - b["cam"]) / (20 * h), (a["toe"] - b["toe"]) / (20 * h), m["lon"], bend])

    def err(x):
        try:
            return (slopes(Corner(kind, g, x)) - want) * [20, 2, 2, 20, 2]
        except (RuntimeError, np.linalg.LinAlgError, ValueError):
            return np.full(5, 50.0)
    R = g["R"]
    best = None
    for z in (0.5, 0.6):
        x0 = [z * R, R + 0.12, 0.0, 0.75 * R, 0.36] if kind == "dw" else [z * R, 0.15, 0.0, 0.7 * R, 0.36]
        lim = ([0.2 * R, R - 0.05, -1, 0.3 * R, 0.15], [1.2 * R, R + 0.3, 1, 1.3 * R, 0.7]) if kind == "dw" else ([0.1 * R, 0.0, -1, 0.3 * R, 0.15], [1.3 * R, 0.35, 1, 1.5 * R, 0.7])
        r = least_squares(err, x0, bounds=lim, x_scale=[0.05, 0.05, 0.1, 0.05, 0.1])
        if best is None or r.cost < best.cost:
            best = r
    c = Corner(kind, g, best.x)
    return c, slopes(c), best.cost


def build(job):
    Z = np.linspace(-0.08, 0.08, 33)
    k, ch, notes = [], [], []
    for name, g in (("前", job["F"]), ("後", job["R"])):
        if g["kind"] == "beam":
            notes.append(f"{name}：左右がつながった形（トーションビームなど）なので、アーム式の計算はしていません。")
            continue
        c, got, cost = fit(g["kind"], g)
        say(0.45 if name == "前" else 0.95)
        half = len(Z) // 2
        S = [None] * len(Z)
        for rng in (range(half, len(Z)), range(half, -1, -1)):
            q = None
            for i in rng:
                try:
                    q, S[i] = c.state(Z[i], q)
                except (RuntimeError, np.linalg.LinAlgError, ValueError):
                    break
        ok = [i for i in range(len(Z)) if S[i]]
        z = Z[ok] * 1000
        a = lambda key: np.array([S[i][key] for i in ok])
        lin = lambda v: v * z / 100
        t = "ストラット" if g["kind"] == "strut" else "ダブルウィッシュボーン"
        if cost > 0.02:
            notes.append(f"{name}：この形では、ブラウザ版の値をぴったりとは作れませんでした（ロールセンター {got[0] * 1000:.0f} mm〔狙い {g['rc'] * 1000:.0f}〕、キャンバー {got[1]:.2f}〔{g['cam']:.2f}〕度/100mm）。")
        i6 = int(np.argmin(np.abs(z - 60)))
        # 3°ロールしたときの外側の輪
        s = g["T"] / 2 * math.sin(3 * D) * 1000
        real, flat = np.interp(s, z, a("cam")) + 3, g["cam"] * s / 100 + 3
        W = g["Fz"]
        fc, fb = c.forces([0, -1.0 * 1.6 * W, 1.6 * W]), c.forces([-1.0 * 1.3 * W, 0, 1.3 * W])
        nm = LINKS[g["kind"]]
        big = lambda f: "、".join(f"{nm[i]} {f[i] / 1000:+.1f}" for i in np.argsort(-np.abs(f))[:3])
        k += [[f"{name}（{t}）：60 mm 縮んだときのキャンバーの変化（比例で見ると）", f"{a('cam')[i6]:.2f}°（{g['cam'] * 0.6:.2f}°）"], [f"{name}：60 mm 縮んだときのトーの変化（比例で見ると）", f"{a('toe')[i6]:+.2f}°（{g['toe'] * 0.6:+.2f}°）"],
              [f"{name}：ロールセンターの高さ（−60／0／+60 mm）", "／".join(f"{np.interp(x, z, a('rc')) * 1000:.0f}" for x in (-60, 0, 60)) + " mm"], [f"{name}：3° ロールしたとき、外の輪の地面に対する傾きの増え", f"{real:.2f}°（比例なら {flat:.2f}°）"],
              [f"{name}：1G で曲がるときのアームの力", big(fc) + " kN"], [f"{name}：1G で止まるときのアームの力", big(fb) + " kN"]]
        ch += [chart(f"{name}：キャンバーとトーの変化", "縮み（＋）[mm]", "度", z, ["キャンバー", a("cam")], ["キャンバー（ブラウザ版）", lin(g["cam"])], ["トー", a("toe")], ["トー（ブラウザ版）", lin(g["toe"])], d=3), chart(f"{name}：ロールセンターの高さ", "縮み（＋）[mm]", "mm", z, ["高さ", a("rc") * 1000], d=1)]
    if not ch:
        raise RuntimeError("この車のサスは、アーム式の計算の対象外です")
    return {"kpis": k, "charts": ch[:4], "notes": notes + ["実車のアームの位置ではありません。ブラウザ版の値になるように、一般的な寸法から探した1つの例です（形の種類は一般に知られている分類、キングピンの傾きは推定）。", "アームの力の＋は引っぱり、−は押しです。1G のとき外側（前側）の輪に荷重が寄る分を、1.6 倍（1.3 倍）と置いています。ゴムのたわみは入っていません。"]}


if __name__ == "__main__":
    run(build)
