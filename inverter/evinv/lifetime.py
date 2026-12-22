"""Rainflow cycle counting (ASTM E1049-85, 4-point method with half cycles) and a power-cycling lifetime model.

The lifetime model is the IGBT-module (wire-bond / solder) model of Bayerer et al. (CIPS 2008) with its commonly
cited coefficients. It is meant for RELATIVE comparison between missions and designs here; for SiC devices,
sintered die attach or other bonding technologies, replace it with the vendor's power-cycling curves."""
from __future__ import annotations

import numpy as np


def turning_points(x):
    x = np.asarray(x, float)
    if x.size < 3: return x
    d = np.diff(x)
    keep = np.r_[True, (d[1:] * d[:-1]) < 0, True]
    nz = np.r_[True, d != 0]
    return x[keep & nz]


def rainflow(x, t=None):
    """Return list of (range, mean, count, min, period) cycles; count is 1.0 or 0.5."""
    x = np.asarray(x, float)
    t = np.arange(x.size, dtype=float) if t is None else np.asarray(t, float)
    d = np.diff(x); keep = np.r_[True, (d[1:] * d[:-1]) < 0, True]
    xs, ts = x[keep], t[keep]
    stack = []; out = []
    for v, tv in zip(xs, ts):
        stack.append((v, tv))
        while len(stack) >= 3:
            (x1, t1), (x2, t2), (x3, t3) = stack[-3:]
            X = abs(x3 - x2); Y = abs(x2 - x1)
            if X < Y: break
            if len(stack) == 3:
                out.append((Y, (x1 + x2) / 2, 0.5, min(x1, x2), 2 * abs(t2 - t1)))
                stack.pop(0)
            else:
                out.append((Y, (x1 + x2) / 2, 1.0, min(x1, x2), 2 * abs(t2 - t1)))
                del stack[-3:-1]
    for (x1, t1), (x2, t2) in zip(stack[:-1], stack[1:]):
        out.append((abs(x2 - x1), (x1 + x2) / 2, 0.5, min(x1, x2), 2 * abs(t2 - t1)))
    return out


BAYERER = dict(A=9.34e14, b1=-4.416, b2=1285.0, b3=-0.463, b4=-0.716, b5=-0.761, b6=-0.5)


def cycles_to_failure(dTj, Tj_min, t_on, I_bond=10.0, V_class=6.0, D_bond=300.0, c=BAYERER):
    """Bayerer (CIPS 2008): Nf = A dTj^b1 exp(b2/(Tjmin+273)) ton^b3 I^b4 V^b5 D^b6
    (I: current per bond wire [A], V: blocking voltage / 100 V, D: bond-wire diameter [um])."""
    dTj = np.maximum(np.asarray(dTj, float), 1e-3)
    ton = np.clip(np.asarray(t_on, float), 0.1, 60.0)
    return (c['A'] * dTj ** c['b1'] * np.exp(c['b2'] / (np.asarray(Tj_min, float) + 273.15)) * ton ** c['b3']
            * I_bond ** c['b4'] * V_class ** c['b5'] * D_bond ** c['b6'])


def damage(Tj, t, min_range=2.0, **kw):
    """Miner damage of a junction-temperature history (cycles below min_range K are ignored)."""
    cyc = [c for c in rainflow(Tj, t) if c[0] >= min_range]
    if not cyc: return 0.0, []
    r = np.array([c[0] for c in cyc]); n = np.array([c[2] for c in cyc]); tmin = np.array([c[3] for c in cyc]); per = np.array([c[4] for c in cyc])
    Nf = cycles_to_failure(r, tmin, per / 2, **kw)
    return float(np.sum(n / Nf)), cyc
