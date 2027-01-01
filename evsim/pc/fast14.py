"""14自由度の車の計算を、Numba で機械語にして速くする。式は research/vdyn の vehicle.py・tire.py と同じ（テストで、同じ値になることを確かめている）。

タイヤの式は tire.py の本文をそのまま読み、係数を数字に置きかえて機械語にする。なので、tire.py を直せばここも変わる。
車体の式は vehicle.py の derivatives を写したもの。vehicle.py を直したら、ここも直す（テストが落ちて気づける）。
"""
from __future__ import annotations

import inspect
import math
import re
import textwrap

import numpy as np
from numba import njit

from vdyn.tire import EPS, MagicFormula52
from vdyn.params import G


def tyre(T):
    """MagicFormula52.forces を、係数を埋めた機械語の関数にする。"""
    src = textwrap.dedent(inspect.getsource(MagicFormula52.forces))
    src = re.sub(r"c\('([A-Z0-9]+)'\)", lambda m: repr(T.c(m.group(1))), src)
    src = src.replace("def forces(self, Fz, kappa, alpha, gamma, mu_scale=1.0):", "def forces(Fz, kappa, alpha, gamma, mu_scale):").replace("c = self.c\n", "pass\n").replace("self.Fz0", repr(T.Fz0)).replace("self.R0", repr(T.R0))
    src = re.sub(r"np\.asarray\((\w+), float\)", r"\1", src)
    a, b = src.index("zero = Fz <= 0"), src.index("return Fx, Fy, Mz")
    src = src[:a] + src[b:].replace("return Fx, Fy, Mz, Fx0, Fy0", "on = Fz > 0\n    return Fx * on, Fy * on, Mz * on")
    if "self" in src:
        raise RuntimeError("tire.py の形が変わっています")
    ns = {"np": np, "math": math, "EPS": EPS}
    exec(src, ns)
    return njit(ns["forces"])


def compile_step(car):
    """CourseCar → step(x, steer, throttle, brake, gear, sin_grade, mu, dt)：4次のルンゲ・クッタ1回。"""
    P, T, s = car.P, car.tire, car.P.s
    F = tyre(T)
    pt, br, ae, st, raw = P.pt, P.raw["brakes"], P.raw["aero"], P.raw["steering"], P.raw
    if pt["driven"] != "rear":
        raise RuntimeError("後輪駆動だけです")
    f8 = lambda a: np.array(a, dtype=float)
    xw, yw, side, mu_, Fz0s, Fs0 = map(f8, (car.xw, car.yw, car.side, car.mu_, car.Fz_static, car.Fs_static))
    kw, cb, cr, karb, cam0, camg, toe0, bs, hrc, ht = map(f8, (car.kw, car.cb, car.cr, car.karb, car.camber0, car.camber_gain, car.toe0, car.bump_steer, car.hrc, car.half_track))
    Iw, split, gears, tn, tT = map(f8, (car.Iw, car.brake_split, car.gears, pt["torque_curve_rpm"], pt["torque_curve_Nm"]))
    vk, hr, kt, ct, final, eff = map(float, (car.vk, car.hr, car.kt, car.ct, car.final, car.eff))
    gap, brate, reb = float(s["bumpstop_gap"]), float(s["bumpstop_rate"]), float(s["rebound_gap"])
    ratio_s, ack, L, tf, R0, kz, sk0, sa0, Fzn = map(float, (st["ratio"], st["ackermann"], P.L, P.tf, T.R0, T.kz, T.sigma_kappa0, T.sigma_alpha0, T.Fz0))
    idle, red, Ie = float(pt["idle"]), float(pt["redline"]), float(pt["engine_inertia"])
    tors, tbr, lock = pt.get("differential") == "torsen", float(pt["torque_bias_ratio"]), float(pt["diff_lock_gain"])
    absOn, absS, q1 = bool(br.get("abs", False)), float(br["abs_slip"]), T.c("QSY1") or 0.01
    ad, asq, alf, hL = float(s["anti_dive_front"]), float(s["anti_squat_rear"]), float(s["anti_lift_rear"]), P.h / P.L
    rho, CdA, clf, clr, hcp = map(float, (ae["air_density"], ae["CdA"], ae["ClA_front"], ae["ClA_rear"], ae["cp_height"]))
    m, ms, hs, hra, a, b = map(float, (P.m, P.ms, P.hs, P.roll_axis_height_at_cg(), P.a, P.b))
    Izz, Ixx, Iyy = float(raw["Izz"]), float(raw["Ixx_sprung"]), float(raw["Iyy_sprung"])
    TP = 2 * math.pi

    @njit
    def deriv(x, steer, throttle, brake, gear, sing, mu):
        psi, u, v, r, z, w, phi, p, th, q = x[2], x[3], x[4], x[5], x[6], x[7], x[8], x[9], x[10], x[11]
        zu, wu, om, kap, tal = x[12:16], x[16:20], x[20:24], x[24:28], x[28:32]
        cps, sps = math.cos(psi), math.sin(psi)
        D = zu - (z - xw * th + yw * phi)
        Dd = wu - (w - xw * q + yw * p)
        Fs, Fz = np.empty(4), np.empty(4)
        for i in range(4):
            f = kw[i] * D[i]
            o = D[i] - gap
            if o > 0:
                f += brate * o * (1 + 40 * o)
            n = -reb - D[i]
            if n > 0:
                f -= brate * n
            c = cb[i] if Dd[i] >= 0 else cr[i]
            av = abs(Dd[i])
            f += np.sign(Dd[i]) * (c * av if av <= vk else c * vk + c * hr * (av - vk))
            j = i ^ 1
            f += karb[i & 2] * (D[i] - D[j])
            Fs[i] = Fs0[i] + f
            Fz[i] = max(Fz0s[i] - kt * zu[i] - ct * wu[i], 0.0)
        d = steer / ratio_s
        td = math.tan(d)
        dL = dR = d
        if abs(td) > 1e-9:
            dL = math.atan(L * td / (L - tf / 2 * td))
            dR = math.atan(L * td / (L + tf / 2 * td))
        de = np.array([d + ack * (dL - d), d + ack * (dR - d), 0.0, 0.0]) - (toe0 + bs * D) * side
        cd, sd = np.cos(de), np.sin(de)
        gam = (cam0 + camg * D) * side - phi
        vxc, vyc = u - r * yw, v + r * xw
        vxw, vyw = vxc * cd + vyc * sd, -vxc * sd + vyc * cd
        Re = R0 - Fz / kz / 3.0
        rl = np.minimum(np.maximum(Fz / Fzn, 0.2), 2.0)
        avx = np.abs(vxw)
        dkap = (-(vxw - om * Re) - avx * kap) / (sk0 * rl)
        dtal = (-vyw - avx * tal) / (sa0 * rl)
        Fx, Fy, Mz = F(Fz, kap, np.arctan(tal), gam, mu)
        Fxb, Fyb = Fx * cd - Fy * sd, Fx * sd + Fy * cd
        ratio = gears[gear - 1] * final
        rpm = max((om[2] + om[3]) / 2 * ratio * 60 / TP, idle)
        t = min(max(throttle, 0.0), 1.0)
        full = 0.0 if rpm > red + 100 or rpm > tn[-1] else np.interp(rpm, tn, tT)
        Te = t * full - (1 - t) * (15.0 + 0.004 * rpm)
        Tax = Te * ratio * (eff if Te > 0 else 1.0)
        dT = 0.0
        if tors:
            cap = (tbr - 1) / (tbr + 1) * abs(Tax)
            dT = min(max(-lock * (om[2] - om[3]), -cap), cap)
        bk = min(max(brake, 0.0), 1.0)
        dom = np.empty(4)
        for i in range(4):
            Tb = split[i] * bk
            if absOn:
                Tb *= min(max(1 - (-kap[i] - absS) / 0.05, 0.15), 1.0)
            Td, I = 0.0, Iw[i]
            if i >= 2:
                Td = Tax / 2 + (dT / 2 if i == 2 else -dT / 2)
                I += Ie * ratio ** 2 / 2
            dom[i] = (Td - math.tanh(om[i] / 0.3) * Tb - Fx[i] * Re[i] - math.tanh(om[i] / 0.5) * q1 * R0 * Fz[i]) / I
        Fv = Fs - side * Fyb * hrc / ht
        for i in range(2):
            Fv[i] -= Fxb[i] * ad * hL
            k = Fxb[i + 2]
            Fv[i + 2] += k * (asq if k > 0 else alf) * hL
        qd = 0.5 * rho * u * abs(u)
        drag, dff, dfr = CdA * qd, clf * qd, clr * qd
        ax, ay = (Fxb.sum() - drag) / m, Fyb.sum() / m
        dx = np.empty(32)
        dx[0], dx[1], dx[2] = u * cps - v * sps, u * sps + v * cps, r
        dx[3], dx[4] = ax + v * r - G * sing, ay - u * r
        dx[5] = ((xw * Fyb - yw * Fxb).sum() + Mz.sum()) / Izz
        dx[6], dx[8], dx[10] = w, p, q
        dx[7] = ((Fv - Fs0).sum() - dff - dfr) / ms
        dx[9] = ((yw * Fv).sum() + hs * (Fyb - mu_ * ay).sum() + ms * G * (hs - hra) * phi) / Ixx
        dx[11] = (-(xw * Fv).sum() - hs * (Fxb - mu_ * ax).sum() - (hcp - hs) * drag + a * dff - b * dfr + ms * G * hs * th) / Iyy
        dx[12:16], dx[16:20] = wu, ((Fz - Fz0s) - (Fv - Fs0)) / mu_
        dx[20:24], dx[24:28], dx[28:32] = dom, dkap, dtal
        return dx

    @njit
    def step(x, steer, throttle, brake, gear, sing, mu, dt):
        k1 = deriv(x, steer, throttle, brake, gear, sing, mu)
        k2 = deriv(x + dt / 2 * k1, steer, throttle, brake, gear, sing, mu)
        k3 = deriv(x + dt / 2 * k2, steer, throttle, brake, gear, sing, mu)
        k4 = deriv(x + dt * k3, steer, throttle, brake, gear, sing, mu)
        return x + dt / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
    step.deriv = deriv
    return step
