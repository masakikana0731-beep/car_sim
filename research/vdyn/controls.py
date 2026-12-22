"""Driver inputs: open-loop profiles and simple closed-loop speed / path controllers."""
from __future__ import annotations

import math

import numpy as np

from .vehicle import IDX


class SpeedHold:
    """PI speed controller producing throttle / brake (used to keep the speed of open-loop steering tests)."""
    def __init__(self, target, kp=0.6, ki=0.25, brake_gain=0.15):
        self.target = target; self.kp = kp; self.ki = ki; self.bg = brake_gain; self.i = 0.0; self.t = None
    def __call__(self, t, x):
        dt = 0.0 if self.t is None else t - self.t; self.t = t
        tgt = self.target(t) if callable(self.target) else self.target
        e = tgt - x[IDX['u']]
        self.i = float(np.clip(self.i + e * dt, -2.0, 2.0))
        cmd = self.kp * e + self.ki * self.i
        return (float(np.clip(cmd, 0, 1)), float(np.clip(-cmd * self.bg, 0, 1)))


class PathFollower:
    """Pure-pursuit steering along a global polyline (x, y), with a speed-dependent look-ahead."""
    def __init__(self, xs, ys, steer_ratio, wheelbase, la0=4.0, la1=0.6, max_sw=math.radians(540)):
        self.xs = np.asarray(xs, float); self.ys = np.asarray(ys, float)
        self.ratio = steer_ratio; self.L = wheelbase; self.la0 = la0; self.la1 = la1; self.max = max_sw; self.i = 0
    def __call__(self, t, x):
        X, Y, psi, u = x[IDX['X']], x[IDX['Y']], x[IDX['psi']], x[IDX['u']]
        lo = max(0, self.i - 50); hi = min(len(self.xs), self.i + 400)
        d2 = (self.xs[lo:hi] - X) ** 2 + (self.ys[lo:hi] - Y) ** 2
        self.i = lo + int(np.argmin(d2))
        la = self.la0 + self.la1 * u
        s = np.hypot(np.diff(self.xs[self.i:]), np.diff(self.ys[self.i:])).cumsum()
        j = self.i + int(np.searchsorted(s, la)) if len(s) else self.i
        j = min(j, len(self.xs) - 1)
        dx, dy = self.xs[j] - X, self.ys[j] - Y
        alpha = math.atan2(dy, dx) - psi
        alpha = (alpha + math.pi) % (2 * math.pi) - math.pi
        Ld = max(math.hypot(dx, dy), 1.0)
        delta = math.atan(2 * self.L * math.sin(alpha) / Ld)
        return float(np.clip(delta * self.ratio, -self.max, self.max))


def ramp(t, t0, rate, start=0.0):
    return start + rate * max(0.0, t - t0)


def step(t, t0, value, rise=0.15):
    """Steering step with a short linear rise (ISO 7401 asks for a fast ramp)."""
    if t <= t0: return 0.0
    return value * min(1.0, (t - t0) / rise)


def sine_with_dwell(t, t0, amplitude, freq=0.7, dwell=0.5):
    """FMVSS 126 / UN R140 sine-with-dwell steering profile (steering-wheel angle)."""
    tt = t - t0
    if tt <= 0: return 0.0
    T = 1 / freq
    if tt < 0.75 * T: return amplitude * math.sin(2 * math.pi * freq * tt)
    if tt < 0.75 * T + dwell: return -amplitude
    t2 = tt - dwell
    if t2 < T: return amplitude * math.sin(2 * math.pi * freq * t2)
    return 0.0


def iso3888_2_path(length_before=15.0, speed=None):
    """Centre-line of the ISO 3888-2 obstacle-avoidance (double lane change) course, as a smooth polyline.
    Lateral offset 3.5 m approx. (the exact lane widths depend on vehicle width); returns xs, ys."""
    xs = np.arange(-50.0, 160.0, 0.25)
    def sstep(x, x0, x1):
        u = np.clip((x - x0) / (x1 - x0), 0, 1); return u * u * (3 - 2 * u)
    off = 3.5
    ys = off * sstep(xs, 12.0, 25.5) - off * sstep(xs, 38.5, 51.0)
    return xs, ys
