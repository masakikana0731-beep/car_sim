"""ABS の効かせ方の設計（python-control）と、ハンドルへの車の応答。

    python abs_design.py 入力.json 出力.json

1輪の回転とタイヤの滑りを直線の式に直し、ブレーキの遅れを入れて、安定の余裕が残る一番強い効かせ方を車速ごとに選ぶ。
選んだ値を、直線に直していないタイヤの式にもどして、止まる距離で確かめる。
"""
from __future__ import annotations

import math

import control as ct
import numpy as np

from common import chart, run, say
from tyre import G, drag, force, loads

TAU, DELAY = 0.015, 0.008        # ブレーキの油圧の遅れ、測る・計算する遅れ [秒]（推定）
PM, GM = 45.0, 2.0               # 残す余裕：位相 45°、強さ 2 倍


def plant(c, u, k0, mu=1.0):
    """ブレーキトルク [N·m] → すべり率（踏むほど増える向きが正）。前輪1つ。"""
    Fz = loads(c, u, -0.8 * mu * G, 0.0)[0]
    e = 1e-4
    Ck = (force(c["tF"], Fz, k0 + e, 0.0, mu)[0] - force(c["tF"], Fz, k0 - e, 0.0, mu)[0]) / (2 * e)       # 滑りを増やしたときの力の増え方（頂点を越えると負）
    R, J = c["R"], c["It"]
    num, den = ct.pade(DELAY, 2)
    return ct.tf([R / (J * u)], [1, Ck * R * R / (J * u)]) * ct.tf([1], [TAU, 1]) * ct.tf(num, den)


def peak(c, mu=1.0):
    k = np.linspace(0.01, 0.3, 300)
    Fz = loads(c, 20.0, -0.8 * mu * G, 0.0)[0]
    return float(k[np.argmax(-force(c["tF"], Fz, -k, np.zeros_like(k), mu)[0])])


def gain(P, ti):
    """比例＋積分の効かせ方で、余裕を満たす一番大きい比例の値。"""
    C = ct.tf([ti, 1], [ti, 0])
    lo, hi = 1.0, 1e6
    w = np.logspace(0, 3.2, 1200)
    H = (C * P)(1j * w)
    mag, ph = np.abs(H), np.unwrap(np.angle(H))
    ph = np.degrees(ph - 2 * math.pi * round((ph[0] + math.pi / 2) / (2 * math.pi)))
    for _ in range(40):
        K = math.sqrt(lo * hi)
        x = np.nonzero(mag * K < 1)[0]
        i = x[0] if len(x) else -1
        g = np.nonzero(ph < -180)[0]
        good = ph[i] + 180 > PM and (not len(g) or mag[g[0]] * K * GM < 1)
        lo, hi = (K, hi) if good else (lo, K)
    return lo, w[np.nonzero(mag * lo < 1)[0][0]] / (2 * math.pi)


def stop(c, k0, mode, K=None, ti=0.05, mu=1.0, v0=100 / 3.6):
    """止まる距離 [m] と記録。mode：'lock'（踏みっぱなし）、'abs'。前後それぞれ1輪で代表する。"""
    dt, n = 5e-4, int(DELAY / 5e-4)
    u, x, t = v0, 0.0, 0.0
    w, T, I = [v0 / c["R"]] * 2, [0.0, 0.0], [0.0, 0.0]
    buf = [[0.0] * n, [0.0] * n]
    ax, log = 0.0, []
    full = [2.2 * c["m"] * G * c["R"] * q / 2 for q in (c["bF"], 1 - c["bF"])]
    I = [0.3 * q for q in full] if mode == "abs" else I           # 踏みはじめ：ふつうの強いブレーキくらいから
    sc = [1.0, (1 - c["bF"]) / c["bF"]]
    while u > 0.3 and t < 20:
        Fz = loads(c, u, ax, 0.0)
        F = 0.0
        for j in range(2):
            k = (w[j] * c["R"] - u) / max(u, 0.5)
            fx = float(force(c["tF" if j == 0 else "tR"], Fz[2 * j], max(k, -1.0), 0.0, mu)[0])
            F += 2 * fx
            buf[j].append(-k)
            s = buf[j].pop(0)
            if mode == "lock":
                cmd = full[j]
            else:
                e = k0 - s
                Kp = float(np.interp(u, K[0], K[1])) * sc[j]
                raw = I[j] + Kp * e
                cmd = min(max(raw, 0), full[j])
                if raw == cmd or (raw > cmd) != (e > 0):
                    I[j] = min(max(I[j] + Kp / ti * e * dt, 0), full[j])
            T[j] += (cmd - T[j]) / TAU * dt
            Ck = float(c["tF"]["PKX1"]) * Fz[2 * j]
            w[j] = max(0.0, w[j] + dt * (-T[j] - fx * c["R"]) / (c["It"] + dt * c["R"] ** 2 * Ck / max(u, 0.5)))      # 硬い式なので陰的に
        ax = (F - drag(c, u)) / c["m"]
        u += ax * dt
        x += u * dt
        t += dt
        if len(log) * 0.02 < t:
            log.append((t, u * 3.6, max(0.0, 1 - w[0] * c["R"] / max(u, 0.5)) * 100))
    return x, np.array(log)


def yaw(c, u):
    """ハンドル（前輪の角度）→ ヨーの速さ。2輪モデル（線形）、タイヤの遅れつき。"""
    a, b, m, Iz = c["a"], c["L"] - c["a"], c["m"], c["Iz"]
    Fz = loads(c, u, 0.0, 0.0)
    C = [2 * float(force(c[k], Fz[i], 0.0, 1e-3)[1]) / 1e-3 for k, i in (("tF", 0), ("tR", 2))]
    s = c["sig"] / u
    # 状態：横の速さ、ヨーの速さ、前後の横力
    A = [[0, -u, 1 / m, 1 / m], [0, 0, a / Iz, -b / Iz], [-C[0] / u / s, -C[0] * a / u / s, -1 / s, 0], [-C[1] / u / s, C[1] * b / u / s, 0, -1 / s]]
    return ct.ss(A, [[0], [0], [C[0] / s], [0]], [[0, 1, 0, 0]], [[0]])


def build(job):
    c = job["ch"]
    us = np.array([10, 30, 50, 80, 120, 160, 200]) / 3.6
    us = us[us < c["u"][-1]]
    kp = {m: peak(c, m) for m in (1.0, 0.5)}
    k0 = 0.85 * kp[1.0]                                           # 頂点の少し手前を狙う
    K, B = zip(*[gain(plant(c, u, -k0), 0.05) for u in us])
    say(0.3)
    sched = (us, np.array(K))
    D = {}
    for mu in (1.0, 0.5):
        D[mu] = stop(c, k0, "lock", mu=mu), stop(c, k0, "abs", sched, mu=mu)
        say(0.3 + 0.3 / mu * 0.9)
    one = stop(c, k0, "abs", (us, np.full(len(us), K[-1])))        # 車速で変えない、高速向けの1つの値
    w = np.logspace(-0.5, 1.5, 120)
    Y = {u: yaw(c, u / 3.6) for u in (60, 120, 180) if u / 3.6 < c["u"][-1]}
    H = [[f"{u} km/h", np.abs(s(1j * w * 1)) / abs(s(0).real)] for u, s in Y.items()]
    rows = []
    for u, s in Y.items():
        p = s.poles()
        q = p[np.argmin(np.abs(p))]
        rows.append([f"ハンドルへの応答（{u} km/h）", f"固有 {abs(q) / 2 / math.pi:.1f} Hz、減衰 {-q.real / abs(q):.2f}"])
    (l1, _), (a1, g1) = D[1.0]
    (l2, _), (a2, _) = D[0.5]
    return {"kpis": [["タイヤが一番止まる滑り", f"{kp[1.0] * 100:.0f} %（狙い {k0 * 100:.0f} %。ブラウザ版の狙いは 10 %）"], ["100 km/h から止まる距離（乾いた路面）：ロック／設計した ABS", f"{l1:.1f}／{a1:.1f} m"], ["グリップが半分の路面", f"{l2:.1f}／{a2:.1f} m"], ["効かせ方を車速で変えないと", f"{one[0]:.1f} m"], ["効かせ方の速さ（20〜30 km/h → 高速）", f"{B[1]:.1f} → {B[-1]:.1f} Hz"]] + rows,
            "charts": [chart("止まるまで（設計した ABS）", "時間 [秒]", "km/h・%", g1[:, 0], ["車速", g1[:, 1]], ["前輪の滑り", g1[:, 2]], d=1), chart("車速ごとの、効かせ方の強さ", "km/h", "N·m／滑り1%", us * 3.6, ["比例", np.array(K) / 100], d=1), chart("ハンドルへの応答（ゆっくり切ったとき＝1）", "ハンドルの速さ [Hz]", "倍", w / 2 / math.pi, *H)],
            "notes": [f"ブレーキの遅れ（油圧 {TAU * 1000:.0f} ms、測定と計算 {DELAY * 1000:.0f} ms）は推定値です。余裕は位相 {PM:.0f}°・強さ {GM:.0f} 倍を残しました。", "路面の凹凸、左右で違う路面、ブレーキの温度は入っていません。市販車の ABS の動きを写したものではありません。", "応答の減衰が 1 に近いほど揺れが残らず、小さいほど高速で尻を振りやすい車です。"]}


if __name__ == "__main__":
    run(build)
