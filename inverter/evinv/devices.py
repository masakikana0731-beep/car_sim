"""Power-semiconductor loss models for a two-level, three-phase voltage-source inverter with sine-triangle
(carrier) PWM. Losses are computed from the instantaneous phase current over one electrical period (n points),
so the same function gives the period average (for the thermal model) and the loss waveform (for the junction
temperature ripple at low output frequency).

Device types
  'sic_mosfet' : SiC MOSFET with synchronous rectification (channel conducts in both directions; the body diode
                 conducts only during the dead time); one die per switch position.
  'igbt'       : Si IGBT + anti-parallel diode, two dies per switch position.
Temperature dependence: R_ds(on), V_ce0/r_ce, V_f0/r_d by linear interpolation in tables vs T_j; switching energies
scaled with current^k_i, voltage^k_v and a linear temperature coefficient (datasheet-style curve fitting).
"""
from __future__ import annotations

import numpy as np


def _interp(tab, Tj):
    return np.interp(Tj, tab['Tj'], tab['val'])


class Device:
    def __init__(self, p):
        self.p = p; self.kind = p['type']

    def esw(self, key, I, Vdc, Tj):
        """Switching energy [J] for current I [A] (>= 0), voltage Vdc and junction temperature Tj."""
        e = self.p['switching'][key]
        if e['E_ref'] == 0: return np.zeros_like(I)
        return e['E_ref'] * (np.maximum(I, 0) / e['I_ref']) ** e['k_i'] * (Vdc / e['V_ref']) ** e['k_v'] * (1 + e['tc'] * (Tj - e['Tj_ref']))

    def waveforms(self, Ihat, M, phi, Vdc, fsw, Tj_sw, Tj_d=None, n=72):
        """Instantaneous losses of the top switch position over one electrical period.
        Ihat, M, phi, Vdc, Tj_*: arrays (N,); returns dict of arrays (N, n): 'sw' (switch die) and, for IGBTs, 'd'.
        The bottom position has the same waveform shifted by half a period."""
        th = np.linspace(0, 2 * np.pi, n, endpoint=False)[None, :]
        Ihat = np.asarray(Ihat, float)[:, None]; M = np.asarray(M, float)[:, None]; phi = np.asarray(phi, float)[:, None]
        Vdc = np.asarray(Vdc, float)[:, None]; Tj = np.asarray(Tj_sw, float)[:, None]
        i = Ihat * np.sin(th)
        d = np.clip(0.5 * (1 + M * np.sin(th + phi)), 0, 1)          # top-switch duty cycle
        pos = i > 0
        p = self.p
        if self.kind == 'sic_mosfet':
            Rds = _interp(p['Rds_on'], Tj)
            cond = Rds * i ** 2 * d                                  # channel conducts both directions while on
            dt_loss = 2 * p['t_dead'] * fsw * p['V_sd'] * np.abs(i) * ~pos   # body diode in the dead times (i < 0)
            esw = self.esw('on', np.abs(i), Vdc, Tj) + self.esw('off', np.abs(i), Vdc, Tj)
            err = self.esw('rr', np.abs(i), Vdc, Tj)
            sw = fsw * np.where(pos, esw, err)
            return {'sw': cond + dt_loss + sw, 'cond': cond + dt_loss, 'switching': sw}
        Tjd = Tj if Tj_d is None else np.asarray(Tj_d, float)[:, None]
        vce0 = _interp(p['Vce0'], Tj); rce = _interp(p['rce'], Tj)
        vf0 = _interp(p['Vf0'], Tjd); rd = _interp(p['rd'], Tjd)
        ia = np.abs(i)
        cond_t = np.where(pos, (vce0 + rce * ia) * ia * d, 0.0)
        cond_d = np.where(~pos, (vf0 + rd * ia) * ia * d, 0.0)
        sw_t = fsw * np.where(pos, self.esw('on', ia, Vdc, Tj) + self.esw('off', ia, Vdc, Tj), 0.0)
        sw_d = fsw * np.where(~pos, self.esw('rr', ia, Vdc, Tjd), 0.0)
        return {'sw': cond_t + sw_t, 'd': cond_d + sw_d, 'cond': cond_t + cond_d, 'switching': sw_t + sw_d}
