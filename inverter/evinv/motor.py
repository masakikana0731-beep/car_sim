"""Interior permanent-magnet synchronous motor (IPMSM), steady state in the dq frame (amplitude-invariant).

T = 1.5 p (psi iq + (Ld - Lq) id iq);  vd = Rs id - we Lq iq;  vq = Rs iq + we (Ld id + psi)
For each operating point the d-axis current is chosen to minimise |I| (MTPA) while keeping |V| within the
inverter's linear SVPWM limit (field weakening when needed)."""
from __future__ import annotations

import numpy as np


class IPMSM:
    def __init__(self, p):
        self.pp = p['pole_pairs']; self.psi = p['psi_m']; self.Ld = p['Ld']; self.Lq = p['Lq']; self.Rs = p['Rs']
        self.Imax = p['I_max_peak']; self.vmargin = p.get('voltage_margin', 0.95)
        self.kh = p.get('iron_kh', 0.0); self.ke = p.get('iron_ke', 0.0); self.Pmech0 = p.get('mech_loss_W_per_krpm2', 0.0)
        self.p = p

    def operating_points(self, T, wm, Vdc, n_id=500):
        """Vectorised dq solution. T [N m] (motor shaft, + motoring), wm [rad/s], Vdc [V] (arrays of equal length).
        Returns dict: id, iq, I (peak phase current), vd, vq, V (peak phase voltage), M (modulation index V/(Vdc/2)),
        pf (cos of the angle between voltage and current), we, fe, P_ac, P_cu, P_fe, flags."""
        T = np.atleast_1d(np.asarray(T, float)); wm = np.atleast_1d(np.asarray(wm, float)); Vdc = np.broadcast_to(np.asarray(Vdc, float), T.shape)
        we = wm * self.pp
        Vlim = self.vmargin * Vdc / np.sqrt(3.0)
        idg = -np.linspace(0.0, self.Imax, n_id)[None, :]                     # candidate d-axis currents
        k = 1.5 * self.pp * (self.psi + (self.Ld - self.Lq) * idg)            # torque per unit iq
        iq = T[:, None] / k
        vd = self.Rs * idg - we[:, None] * self.Lq * iq
        vq = self.Rs * iq + we[:, None] * (self.Ld * idg + self.psi)
        V = np.hypot(vd, vq); I = np.hypot(idg, iq)
        ok = (V <= Vlim[:, None]) & (I <= self.Imax)
        cost = np.where(ok, I, np.inf)
        j = np.argmin(cost, axis=1)
        feasible = np.isfinite(cost[np.arange(T.size), j])
        jv = np.argmin(V + 1e3 * (I > self.Imax), axis=1)                    # fall-back: lowest voltage
        j = np.where(feasible, j, jv)
        r = np.arange(T.size)
        o = dict(id=idg[0, j], iq=iq[r, j], vd=vd[r, j], vq=vq[r, j])
        o['I'] = np.hypot(o['id'], o['iq']); o['V'] = np.hypot(o['vd'], o['vq'])
        o['M'] = o['V'] / (Vdc / 2)
        ang_v = np.arctan2(o['vq'], o['vd']); ang_i = np.arctan2(o['iq'], o['id'])
        o['phi'] = np.where(o['I'] > 1e-3, ang_v - ang_i, 0.0)
        o['pf'] = np.cos(o['phi'])
        o['we'] = we; o['fe'] = we / (2 * np.pi)
        o['P_cu'] = 1.5 * self.Rs * o['I'] ** 2
        fe = np.abs(o['fe'])
        o['P_fe'] = self.kh * fe + self.ke * fe ** 2
        o['P_ac'] = 1.5 * (o['vd'] * o['id'] + o['vq'] * o['iq']) + o['P_fe']
        o['feasible'] = feasible
        o['current_limited'] = ~feasible & (o['I'] >= self.Imax * 0.999)
        return o

    def envelope(self, Vdc, rpm_max, n=120):
        """Maximum motoring torque vs speed at a given DC voltage (bisection on the torque)."""
        rpm = np.linspace(0, rpm_max, n); wm = rpm * 2 * np.pi / 60
        lo = np.zeros(n); hi = np.full(n, 1.5 * self.pp * self.Imax * (self.psi + (self.Lq - self.Ld) * self.Imax))
        for _ in range(40):
            mid = (lo + hi) / 2
            ok = self.operating_points(mid, wm, np.full(n, Vdc), n_id=300)['feasible']
            lo = np.where(ok, mid, lo); hi = np.where(ok, hi, mid)
        return rpm, lo
