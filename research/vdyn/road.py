"""Road surfaces: flat, single bumps, and ISO 8608 random profiles; a friction scale per wheel."""
from __future__ import annotations

import numpy as np


class FlatRoad:
    def __init__(self, mu=1.0):
        self.mu = mu
    def height(self, x, y):
        return np.zeros_like(np.asarray(x, float))
    def height_rate(self, x, y, vx, vy):
        return np.zeros_like(np.asarray(x, float))
    def friction(self, x, y):
        return np.full_like(np.asarray(x, float), self.mu)


class ProfileRoad(FlatRoad):
    """Height given along the global x direction as a sampled profile, separate for left (y>0) and right tracks."""
    def __init__(self, xs, z_left, z_right=None, mu=1.0):
        super().__init__(mu)
        self.xs = np.asarray(xs, float); self.zl = np.asarray(z_left, float)
        self.zr = self.zl if z_right is None else np.asarray(z_right, float)
        self.dl = np.gradient(self.zl, self.xs); self.dr = np.gradient(self.zr, self.xs)
    def height(self, x, y):
        x = np.asarray(x, float); y = np.asarray(y, float)
        return np.where(y >= 0, np.interp(x, self.xs, self.zl), np.interp(x, self.xs, self.zr))
    def height_rate(self, x, y, vx, vy):
        x = np.asarray(x, float); y = np.asarray(y, float)
        slope = np.where(y >= 0, np.interp(x, self.xs, self.dl), np.interp(x, self.xs, self.dr))
        return slope * np.asarray(vx, float)


def iso8608_profile(length=500.0, dx=0.05, road_class='C', seed=0, x0=0.0):
    """Random road profile with the ISO 8608 displacement PSD Gd(n) = Gd(n0) (n/n0)^-2, n0 = 0.1 cycle/m.

    Class A..H: Gd(n0) = 16e-6 * 4^(k-1) m^3 (geometric mean of each class). Returns xs, z."""
    k = 'ABCDEFGH'.index(road_class.upper()) + 1
    Gd0 = 16e-6 * 4 ** (k - 1)
    n0 = 0.1
    rng = np.random.default_rng(seed)
    N = int(length / dx)
    n = np.fft.rfftfreq(N, dx)[1:]
    dn = n[1] - n[0]
    amp = np.sqrt(2 * Gd0 * (n / n0) ** -2 * dn)
    phase = rng.uniform(0, 2 * np.pi, n.size)
    xs = x0 + np.arange(N) * dx
    z = np.zeros(N)
    for A, f, ph in zip(amp, n, phase):
        z += A * np.cos(2 * np.pi * f * (xs - x0) + ph)
    return xs, z


def envelope(xs, z, length=0.2):
    """Moving average over about the tyre contact length: a simple stand-in for the tyre's enveloping of short
    obstacles (the vertical model is a point contact, which would otherwise feel wavelengths a real tyre bridges)."""
    dx = xs[1] - xs[0]; n = max(1, int(round(length / dx)))
    return np.convolve(z, np.ones(n) / n, mode='same')


def bump_profile(x_start=20.0, height=0.03, length=0.5, total=200.0, dx=0.01):
    """A single cosine bump, both tracks."""
    xs = np.arange(0, total, dx)
    z = np.where((xs >= x_start) & (xs <= x_start + length), height * 0.5 * (1 - np.cos(2 * np.pi * (xs - x_start) / length)), 0.0)
    return xs, z
