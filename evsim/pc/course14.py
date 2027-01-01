"""14自由度の車両モデル（research/vdyn、Python）で、閉じたコースを1周する。

    python course14.py 入力.json 出力.json

server.py が候補（グリップをどこまで使うか use）ごとに1プロセスずつ起動する。進み具合は標準出力に1行ずつ JSON で出す。

入力（evsim-pc-job/1）：ブラウザが作ったコースとラインをそのまま受け取る。車は GR86（data/gr86_estimated.json、推定値を含む）に、
画面の車の質量・前後配分・重心高・ヨー慣性・CdA を重ねる。タイヤは vdyn の代表値のまま（画面の「グリップ」は使わない）。

vdyn に足したもの：道の勾配（前後方向の重力だけ）、路面のμの倍率、変速の判断、ライン追従の運転。
入れていないもの：縦の曲率による荷重の増減、路面の凹凸、タイヤの温度、変速のトルク切れ。
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
RESEARCH = HERE.parents[1] / "research"
sys.path.insert(0, str(RESEARCH))
from vdyn import VehicleParams, Vehicle  # noqa: E402
from vdyn.road import FlatRoad  # noqa: E402
from vdyn.vehicle import IDX, KAP, OM, WU, ZU  # noqa: E402

G = 9.81
DT = 1e-3
REC = 25            # 記録の間隔（25 ステップ＝0.025 秒）
U, V_, R_ = IDX["u"], IDX["v"], IDX["r"]
WHEEL = ["Fz", "defl", "use", "al", "kap", "w", "gam", "fxw", "fyw", "dl", "zu"]
COLS = ["t", "x", "y", "psi", "u", "vv", "r", "ax", "ay", "phi", "th", "z", "delta", "thr", "brk", "gear", "rpm", "Tax"] + [f"{k}{i}" for k in WHEEL for i in range(4)]


class CourseCar(Vehicle):
    """勾配と、全開・ブレーキに合わせた変速を足した Vehicle。"""
    sin_grade = 0.0

    def derivatives(self, t, x, inp, want_outputs=False):
        res = super().derivatives(t, x, inp, want_outputs)
        dx = res[0] if want_outputs else res
        dx[U] -= G * self.sin_grade
        return res

    def shift_logic(self, x, throttle):
        pt = self.P.pt
        rpm = self.engine_rpm(x)
        if rpm > pt["upshift_rpm"] and self.gear < len(self.gears):
            self.gear += 1
        elif self.gear > 1 and self.engine_rpm(x, self.gear - 1) < pt["redline"] - 1000:
            self.gear -= 1


def params_from(car: dict) -> VehicleParams:
    P = VehicleParams.load(str(RESEARCH / "data" / "gr86_estimated.json"))
    ch = {}
    for src, dst in (("m", "mass"), ("front", "front_weight_fraction"), ("h", "cg_height"), ("Iz", "Izz"), ("CdA", "aero.CdA")):
        if car.get(src) is not None:
            ch[dst] = float(car[src])
    return P.with_changes(**ch) if ch else P


class Line:
    """走るライン（閉じた折れ線）。"""
    def __init__(self, d: dict):
        a = lambda k: np.array(d[k], float)
        self.X, self.Y, self.sin, self.mu = a("X"), a("Y"), a("sinG"), a("mu")
        self.cx, self.cy, self.nx, self.ny, self.hw = a("cx"), a("cy"), a("nx"), a("ny"), a("hw")
        self.N = len(self.X)
        dx, dy = np.roll(self.X, -1) - self.X, np.roll(self.Y, -1) - self.Y
        self.ds = np.hypot(dx, dy)
        px, py = self.X - np.roll(self.X, 1), self.Y - np.roll(self.Y, 1)
        turn = np.arctan2(px * dy - py * dx, px * dx + py * dy)
        k = turn / np.maximum((self.ds + np.roll(self.ds, 1)) / 2, 0.1)
        for _ in range(3):
            k = (np.roll(k, 1) + 2 * k + np.roll(k, -1)) / 4
        self.K = k
        self.step = float(self.ds.mean())

    def near(self, x, y, i, win=12):
        j = np.arange(i - win, i + win + 1) % self.N
        return int(j[np.argmin((self.X[j] - x) ** 2 + (self.Y[j] - y) ** 2)])


LAT_EFF = 0.94      # 車全体で出せる横の力は、荷重移動のぶんタイヤ単体の最大より小さい（試走で見た目安）


def peak_mu(P: VehicleParams):
    """静止の輪荷重での、タイヤの最大の摩擦係数（前後, 左右）の平均。"""
    fz = P.static_tyre_loads()
    c = P.tire.c
    dfz = (fz - P.tire.Fz0) / P.tire.Fz0
    return float(((c("PDX1") + c("PDX2") * dfz) * c("LMUX")).mean()), LAT_EFF * float(((c("PDY1") + c("PDY2") * dfz) * c("LMUY")).mean())


def drive_force(P: VehicleParams, v):
    """全開で出せる最大の駆動力 [N]（速度ごとに最良のギア）。"""
    pt, best = P.pt, 0.0
    for g in pt["gears"]:
        q = g * pt["final_drive"]
        rpm = v / P.R0 * q * 60 / (2 * math.pi)
        if rpm <= pt["redline"]:
            best = max(best, P.engine_torque(max(rpm, 2000), 1.0) * q * pt["efficiency"] / P.R0)
    return best


def plan(P: VehicleParams, L: Line, use: float):
    """速度の計画：曲がる速さの上限 → 後ろ向き（ブレーキ）→ 前向き（加速）。"""
    mux, muy = peak_mu(P)
    lat = use * muy * G * L.mu
    brk = use * 0.92 * mux * G * L.mu
    V = np.minimum(np.sqrt(lat / np.maximum(np.abs(L.K), 1e-5)), 80.0)
    ae = P.raw["aero"]
    vs = np.linspace(1, 80, 160)
    acc_tab = np.array([drive_force(P, v) for v in vs]) / (P.m * 1.06)
    drag = 0.5 * ae["air_density"] * ae["CdA"] / P.m
    room = lambda i: 0.9 * math.sqrt(max(0.0, 1 - min(1.0, V[i] ** 2 * abs(L.K[i]) / lat[i]) ** 2))
    for _ in range(2):
        for i in range(L.N - 1, -1, -1):
            j = (i + 1) % L.N
            V[i] = min(V[i], math.sqrt(V[j] ** 2 + 2 * L.ds[i] * max(0.5, brk[j] * room(j) + drag * V[j] ** 2 + G * L.sin[j])))
    for _ in range(2):
        for i in range(L.N):
            j = (i + 1) % L.N
            a = min(float(np.interp(V[i], vs, acc_tab)), 0.55 * mux * G * use * room(i) + 0.3) - drag * V[i] ** 2 - 0.12 - G * L.sin[i]
            V[j] = min(V[j], math.sqrt(max(4.0, V[i] ** 2 + 2 * L.ds[i] * a)))
    A = (np.roll(V, -1) ** 2 - V ** 2) / (2 * L.ds)
    return V, A, muy


class Driver:
    def __init__(self, P, car, L, V, A, muy, use):
        self.P, self.car, self.L, self.V, self.A, self.use = P, car, L, V, A, use
        self.muy = muy
        self.i = 0
        self.cut = 1.0
        self.thr = self.brk = self.d = 0.0
        self.us = 0.0                                                   # 限界近くで増えるアンダーステアの学習値（外へずれ続けたら舵を足す）
        self.br_max = P.raw["brakes"]["max_torque_total"] / P.R0      # ペダル 1.0 の制動力 [N]
        ca = P.tire.cornering_stiffness(P.static_tyre_loads())
        self.kus = P.m * (P.b / P.L / (ca[0] * 2) - P.a / P.L / (ca[2] * 2))   # 舵の補正 [rad/(m/s²)]

    def __call__(self, t, x, out):
        L, P, dt = self.L, self.P, DT
        X, Y, psi, u, v, r = x[0], x[1], x[2], max(x[U], 0.5), x[V_], x[R_]
        i = self.i = L.near(X, Y, self.i)
        self.car.sin_grade = L.sin[i]
        self.car.road.mu = L.mu[i]
        N, h = L.N, L.step
        # 舵：少し先までのラインの曲がり＋ずれの戻し（evsim の run.js と同じ考え方）
        Ld = min(26.0, max(6.0, 4 + 0.5 * u))
        n = max(1, int(round(u * 0.12 / h)))
        kf = float(L.K[np.arange(i, i + n + 1) % N].mean())
        j = (i + int(round(Ld / h))) % N
        c, s = math.cos(psi), math.sin(psi)
        dx, dy = L.X[j] - X, L.Y[j] - Y
        xv, yv = dx * c + dy * s, -dx * s + dy * c
        a, b = (i - 1) % N, (i + 1) % N
        tx, ty = L.X[b] - L.X[a], L.Y[b] - L.Y[a]
        tl = math.hypot(tx, ty) or 1.0
        y0 = ((L.X[j] - L.X[i]) * -ty + (L.Y[j] - L.Y[i]) * tx) / tl
        kap = kf + 2 * (yv - y0) / (xv * xv + yv * yv)
        el = ((L.X[i] - X) * -ty + (L.Y[i] - Y) * tx) / tl              # ラインが左にあれば＋
        g = min(1.0, abs(out["ay"]) / (self.muy * L.mu[i] * G)) ** 2
        self.us = min(0.8, max(0.0, self.us + 0.6 * el * math.copysign(g, kf) * dt))
        kap += kf * self.us * g
        d = math.atan(P.L * kap) + self.kus * u * u * kap - 0.35 * min(1.0, max(0.0, (u - 15) / 15)) * (r - u * kap) * P.L / u
        b0 = (v + P.a * r) / u
        d = min(max(d, b0 - 0.14), b0 + 0.14)                          # 前輪の横すべり角を約8°まで
        self.d += min(max(d - self.d, -1.6 * dt), 1.6 * dt)
        # 速さ：計画の加速度＋少し先の計画との差
        q = (i + max(1, int(round(u * 0.12 / h)))) % N
        ae = P.raw["aero"]
        res = 0.5 * ae["air_density"] * ae["CdA"] * u * u + 0.012 * P.m * G + P.m * G * L.sin[i]
        F = P.m * (self.A[i] + 3.0 * (self.V[q] * self.cut - u)) + res
        ay = abs(out["ay"]) / (self.muy * L.mu[i] * G)
        room = math.sqrt(max(0.03, 1 - min(1.0, ay) ** 2))
        beta = math.atan2(v, u) - math.atan(P.b * r / u)
        if F >= 0:
            thr, brk = min(1.0, F / max(drive_cache(P, u), 1.0)), 0.0
            slip = max(0.0, float(x[KAP][2:].max()) - 0.05)
            thr *= max(0.0, 1 - slip / 0.06) * min(1.0, 0.25 + 1.1 * room)
            thr *= max(0.0, 1 - max(0.0, abs(beta) - 0.07) / 0.07)
        else:
            thr, brk = 0.0, min(-F, 0.9 * P.m * G * L.mu[i] * room) / self.br_max
            ar = float(np.abs(x[28:32][2:]).mean())                    # 後輪が流れ始めたらブレーキを緩める
            brk *= min(1.0, max(0.05, 1 - (ar - 0.085) / 0.05))
        self.thr += min(max(thr - self.thr, -12 * dt), 6 * dt)
        self.brk += min(max(brk - self.brk, -12 * dt), 10 * dt)
        return dict(steer=self.d * P.raw["steering"]["ratio"], throttle=self.thr, brake=self.brk)


_dc: dict = {}


def drive_cache(P, u):
    k = int(u * 4)
    if k not in _dc:
        _dc[k] = drive_force(P, k / 4)
    return _dc[k]


def row(t, x, out, inp, P, car):
    c = P.tire.c
    fz = np.maximum(out["Fz"], 1.0)
    dfz = (fz - P.tire.Fz0) / P.tire.Fz0
    mu = car.road.mu
    use = np.hypot(out["Fx"] / ((c("PDX1") + c("PDX2") * dfz) * c("LMUX") * mu * fz), out["Fy"] / ((c("PDY1") + c("PDY2") * dfz) * c("LMUY") * mu * fz))
    use = np.where(out["Fz"] > 1.0, use, 0.0)
    base = [t, x[0], x[1], x[2], x[U], x[V_], x[R_], out["ax"], out["ay"], x[IDX["phi"]], x[IDX["theta"]], x[IDX["z"]],
            inp["steer"] / P.raw["steering"]["ratio"], inp["throttle"], inp["brake"], out["gear"], out["rpm"], float(out["Tdrive"].sum())]
    for a in (out["Fz"], out["travel"], use, out["alpha"], out["kappa"], x[OM], out["gamma"], out["Fx"], out["Fy"], out["delta"], x[ZU]):
        base += list(a)
    return [float(f"{float(v):.6g}") for v in base]


def lap(job: dict, use: float, say=lambda d: None, back: int = 150):
    P = params_from(job.get("car", {}))
    L = Line(job["line"])
    car = CourseCar(P, FlatRoad())
    V, A, muy = plan(P, L, use)
    i0 = (L.N - back) % L.N
    x = car.initial_state(float(V[i0]), math.atan2(L.Y[i0 + 1 - L.N] - L.Y[i0 - 1], L.X[i0 + 1 - L.N] - L.X[i0 - 1]))
    x[0], x[1] = L.X[i0], L.Y[i0]
    drv = Driver(P, car, L, V, A, muy, use)
    drv.i = i0
    f, rows, t, n, last, t0 = car.derivatives, [], 0.0, 0, i0, None
    _, out = f(0.0, x, {}, want_outputs=True)
    try:
        from fast14 import compile_step
        quick = compile_step(car)                                     # Numba があれば機械語で（同じ式、約10倍速い）
    except ImportError:
        quick = None
    wall, done, off_max = time.time(), 0, 0.0
    tmax = 2.5 * float((L.ds / V).sum())
    fail = None
    while True:
        inp = drv(t, x, out)
        if quick:
            x = quick(x, inp["steer"], inp["throttle"], inp["brake"], car.gear, float(car.sin_grade), float(car.road.mu), DT)
        else:
            k1 = f(t, x, inp); k2 = f(t, x + DT / 2 * k1, inp); k3 = f(t, x + DT / 2 * k2, inp); k4 = f(t, x + DT * k3, inp)
            x = x + DT / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
        t += DT; n += 1
        car.shift_logic(x, inp["throttle"])
        if n % 5 == 0:
            _, out = f(t, x, inp, want_outputs=True)
        if n % REC == 0:
            rows.append(row(t, x, out, inp, P, car))
            i = drv.i
            off = abs((x[0] - L.cx[i]) * L.nx[i] + (x[1] - L.cy[i]) * L.ny[i]) - L.hw[i] + job.get("halfWidth", 0.89)
            if t0 is not None:
                off_max = max(off_max, off)
            if not np.all(np.isfinite(x)):
                fail = "計算が発散した"
            elif off > 6 or abs(math.atan2(x[V_], max(x[U], 1))) > math.radians(35):
                fail = "コースから外れた、またはスピンした"
            elif t > tmax:
                fail = "時間切れ"
            if last > L.N * 0.8 and i < L.N * 0.2:
                done += 1
                if done == 1:
                    t0 = t
                else:
                    end = t
            last = i
            if fail or (done >= 2 and t > end + 0.3):
                break
            if n % (REC * 40) == 0:
                say({"p": round(min(0.99, ((i if t0 is not None else 0) + back) / (L.N + back)), 3), "t": round(t, 1)})
    return {"use": use, "ok": fail is None, "fail": fail, "lap": None if fail else round(end - t0, 3), "offMax": round(off_max, 2), "wall_s": round(time.time() - wall, 1), "cols": COLS, "rows": rows}


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    r = lap(job, float(job["use"]), lambda d: print(json.dumps(d), flush=True))
    Path(sys.argv[2]).write_text(json.dumps(r, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1, "ok": r["ok"], "lap": r["lap"]}), flush=True)


if __name__ == "__main__":
    main()
