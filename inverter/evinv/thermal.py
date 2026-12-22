"""Thermal networks (Foster form, as given in datasheets) and the junction-temperature ripple inside an
electrical period.

Path per switch position:  junction --Zth_jc(die)--> case/baseplate --Zth_ch(shared by the dies of that position)-->
coolant (fixed inlet temperature). The Foster elements are updated exactly for a loss held constant over a step,
so the step size does not affect stability. Thermal coupling between phases / positions is not modelled."""
from __future__ import annotations

import numpy as np


class Foster:
    def __init__(self, r, tau):
        self.r = np.asarray(r, float); self.tau = np.asarray(tau, float)
        self.T = np.zeros_like(self.r)
    def reset(self): self.T[:] = 0.0
    def step(self, P, dt):
        a = np.exp(-dt / self.tau)
        self.T = self.T * a + P * self.r * (1 - a)
        return self.T.sum()
    @property
    def Rth(self): return float(self.r.sum())
    def Z(self, w):
        """Complex thermal impedance at angular frequency w [rad/s]."""
        return (self.r / (1 + 1j * np.multiply.outer(w, self.tau))).sum(axis=-1)


def ripple_peak(p_wave, fe, zth_list, n_harm=12):
    """Peak junction-temperature rise above the period average, from the AC part of the loss waveform.
    p_wave: (N, n) loss over one electrical period; fe: (N,) electrical frequency [Hz]; zth_list: Foster
    networks in series from the junction (their impedances add). Uses the first n_harm harmonics."""
    N, n = p_wave.shape
    F = np.fft.rfft(p_wave, axis=1) / n
    k = np.arange(1, min(n_harm, n // 2) + 1)
    w = 2 * np.pi * np.abs(fe)[:, None] * k[None, :]
    Z = sum(z.Z(w) for z in zth_list)
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    ac = np.zeros((N, n))
    for jj, kk in enumerate(k):
        ac += 2 * np.real((F[:, kk] * Z[:, jj])[:, None] * np.exp(1j * kk * th)[None, :])
    # at (nearly) zero frequency the AC part becomes a quasi-static offset: use the full instantaneous loss
    dc_like = np.abs(fe) < 0.05
    if np.any(dc_like):
        Rsum = sum(z.Rth for z in zth_list)
        ac[dc_like] = (p_wave[dc_like] - p_wave[dc_like].mean(axis=1, keepdims=True)) * Rsum
    return ac.max(axis=1)
