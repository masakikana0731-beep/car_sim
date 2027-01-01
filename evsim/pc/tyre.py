"""タイヤの力（Magic Formula 5.2）と4輪の荷重。ブラウザ版 tire_mf.js・ggv.js と同じ式。numpy でも CasADi でも使える形にしてある。"""
from __future__ import annotations

import casadi as ca
import numpy as np

G, QH = 9.81, 0.6          # QH：空気の密度の半分


def lib(x):
    return ca if isinstance(x, (ca.MX, ca.SX, ca.DM)) else np


def _ratio(m, B, x):
    return m.cos(m.arctan(B * x)) if m is np else ca.cos(ca.atan(B * x))


def force(k, Fz, kap, al, mu=1.0):
    """k：係数、Fz：荷重、kap：すべり率、al：すべり角 → (Fx, Fy)。符号はブラウザ版と同じ（正のすべりで正の力）。"""
    m = lib(Fz + kap + al)
    atan, sin, cos, exp = (np.arctan, np.sin, np.cos, np.exp) if m is np else (ca.atan, ca.sin, ca.cos, ca.exp)
    d = (Fz - k["Fz0"]) / k["Fz0"]
    Dx = (k["PDX1"] + k["PDX2"] * d) * mu * Fz
    Bx = Fz * k["PKX1"] * exp(k["PKX3"] * d) / (k["PCX1"] * Dx + 1e-6)
    x = Bx * kap
    Fx = Dx * sin(k["PCX1"] * atan(x - k["PEX1"] * (x - atan(x))))
    Dy = (k["PDY1"] + k["PDY2"] * d) * mu * Fz
    Ky = k["PKY1"] * k["Fz0"] * sin(2 * atan(Fz / (k["PKY2"] * k["Fz0"])))
    y = Ky / (k["PCY1"] * Dy + 1e-6) * al
    Ey = k["PEY1"] + k["PEY2"] * d
    Fy = Dy * sin(k["PCY1"] * atan(y - Ey * (y - atan(y))))
    gx = cos(atan(k["RBX1"] * cos(atan(k["RBX2"] * kap)) * al))
    gy = cos(atan(k["RBY1"] * cos(atan(k["RBY2"] * al)) * kap))
    return Fx * gx, Fy * gy


def loads(c, u, ax, ay):
    """4輪の荷重 [N]（左前・右前・左後・右後。ay＞0 は左旋回）。"""
    m = lib(u + ax + ay)
    b = c["L"] - c["a"]
    Fd = QH * c["ClA"] * u * u
    lon = c["m"] * ax * c["h"] / c["L"] / 2
    lF = (c["ms"] * ay * c["arm"] * c["rsF"] + c["m"] * ay * b / c["L"] * c["rcF"]) / c["T"]
    lR = (c["ms"] * ay * c["arm"] * (1 - c["rsF"]) + c["m"] * ay * c["a"] / c["L"] * c["rcR"]) / c["T"]
    f, r = c["FzF"] + Fd * c["clF"] / 2 - lon, c["FzR"] + Fd * (1 - c["clF"]) / 2 + lon
    pos = lambda q: 30 + 0.5 * (q - 30 + m.sqrt((q - 30) ** 2 + 400))       # 浮いた輪は 30 N で止める
    return [pos(f - lF), pos(f + lF), pos(r - lR), pos(r + lR)]


def drag(c, u):
    return QH * c["CdA"] * u * u + c["crr"] * c["m"] * G
