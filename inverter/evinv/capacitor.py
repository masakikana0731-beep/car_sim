"""DC-link capacitor: ripple current from the inverter's switching, losses, hot-spot temperature and lifetime.

Ripple current: centre-aligned sine-triangle PWM of the three legs is evaluated exactly inside one switching period at
72 points of the electrical period (sorted duties d1 >= d2 >= d3: 'one leg on' for d1-d2 carries i1, 'two legs on' for
d2-d3 carries -i3). The battery supplies the period-average current; the capacitor carries everything else
(current_share < 1 lets part of the ripple flow to the battery). This reproduces the closed-form result of Kolar & Round
(IEE Proc. EPA, 2006) for the same modulation (see tests).

Thermal: one RC (Foster) cell from the hot spot to a reference temperature = coolant + dT_ambient, evaluated on 1 s
bins of the run and started from the steady state of the run's mean loss ('this situation driven continuously').
Life: L = L0 * 2^((T0 - T_hs)/dT_half) * (V_rated/V)^n_v hours, consumed fraction = sum(dt / L)."""
from __future__ import annotations

import numpy as np

_TH = np.linspace(0, 2 * np.pi, 72, endpoint=False)
_PH = np.array([0.0, -2 * np.pi / 3, 2 * np.pi / 3])


def ripple(Ihat, M, phi):
    """Capacitor ripple for one operating point. Returns (I_rms^2 [A^2], q_pp [A x switching period])."""
    ang = _TH[:, None] + _PH[None, :]
    i = Ihat * np.sin(ang)
    d = np.clip(0.5 * (1 + M * np.sin(ang + phi)), 0.0, 1.0)
    o = np.argsort(-d, axis=1, kind='stable')
    ds = np.take_along_axis(d, o, 1); iz = np.take_along_axis(i, o, 1)
    d1, d2, d3 = ds.T; i1, i3 = iz[:, 0], iz[:, 2]
    msq = (d1 - d2) * i1 ** 2 + (d2 - d3) * i3 ** 2
    Iavg = float(np.mean((d * i).sum(axis=1)))
    i2 = max(float(np.mean(msq)) - Iavg ** 2, 0.0)
    seg_t = [(1 - d1) / 2, (d1 - d2) / 2, (d2 - d3) / 2, d3, (d2 - d3) / 2, (d1 - d2) / 2, (1 - d1) / 2]
    seg_i = [0 * i1, i1, -i3, 0 * i1, -i3, i1, 0 * i1]
    q = np.zeros_like(i1); qmin = q.copy(); qmax = q.copy()
    for tt, ii in zip(seg_t, seg_i):
        q = q + (ii - Iavg) * tt; qmin = np.minimum(qmin, q); qmax = np.maximum(qmax, q)
    return i2, float(np.max(qmax - qmin))


def kolar_rms_ratio(M, phi):
    """I_C,rms / I_N,rms for sine-triangle PWM (Kolar & Round 2006), M = V_peak / (Vdc/2)."""
    return np.sqrt(2 * M * (np.sqrt(3) / (4 * np.pi) + np.cos(phi) ** 2 * (np.sqrt(3) / np.pi - 9 * M / 16)))


def evaluate(t, i2, qpp, vdc, cap, f_sw, coolant):
    """Post-process one run. t, i2, qpp, vdc: per-step arrays. Returns a dict of capacitor results."""
    t = np.asarray(t, float); dts = np.diff(t, prepend=t[0])
    k = cap['current_share']; esr = cap['R_s'] + cap['tan_delta'] / (2 * np.pi * f_sw * cap['C'])
    b = np.floor((t - t[0]) / 1.0).astype(int); nb = int(b.max()) + 1
    W = np.bincount(b, dts, nb); I2 = np.bincount(b, dts * i2, nb); V = np.bincount(b, dts * vdc, nb)
    ok = W > 0
    i2b = np.where(ok, I2 / np.where(ok, W, 1), 0.0); vb = np.where(ok, V / np.where(ok, W, 1), float(np.mean(vdc)))
    P = k * k * i2b * esr; Wt = W.sum()
    Pm = float((W * P).sum() / Wt) if Wt > 0 else 0.0
    Tref = coolant + cap['dT_ambient']; dT = Pm * cap['Rth']; Tmax = Tref + dT; life = 0.0
    for j in range(nb):
        if W[j] <= 0: continue
        a = np.exp(-W[j] / cap['tau']); dT = dT * a + P[j] * cap['Rth'] * (1 - a); Th = Tref + dT
        Tmax = max(Tmax, Th)
        L = cap['L0_h'] * 2.0 ** ((cap['T0'] - Th) / cap['dT_half']) * (cap['V_rated'] / max(vb[j], 1.0)) ** cap['n_v']
        life += W[j] / 3600.0 / L
    Irms = k * np.sqrt(float(np.sum(dts * i2)) / max(Wt, 1e-12))
    return dict(I_rms=float(Irms), I_peak=float(k * np.sqrt(np.max(i2))), P_mean=Pm, T_hs_max=float(Tmax), T_hs_ss=Tref + Pm * cap['Rth'],
                life_fraction=float(life), dV_pp=float(k * np.max(qpp) / (f_sw * cap['C'])))
