"""Mission profiles: CSV files exported from the vehicle simulators, synthetic test conditions, and the
conversion to motor torque / speed."""
from __future__ import annotations

import io
import json
import os

import numpy as np


def load_csv(path):
    """Read a mission CSV (lines starting with '#' are comments; first other line = column names)."""
    with open(path, encoding='utf-8') as fh:
        lines = [l for l in fh if not l.startswith('#')]
    names = lines[0].strip().split(',')
    data = np.loadtxt(io.StringIO(''.join(lines[1:])), delimiter=',', ndmin=2)
    desc = ''
    with open(path, encoding='utf-8') as fh:
        first = fh.readline()
        if first.startswith('#'): desc = first[1:].strip()
    d = {n: data[:, k] for k, n in enumerate(names)}
    d['name'] = os.path.splitext(os.path.basename(path))[0]; d['desc'] = desc
    return d


def hill_hold(vehicle, grade=0.30, duration=5.0, dt=0.01):
    """Holding the car still on a grade with the motor (worst case for one phase: zero output frequency)."""
    t = np.arange(0, duration, dt)
    F = vehicle['mass'] * 9.81 * np.sin(np.arctan(grade))
    ramp = np.clip(t / 0.3, 0, 1)
    return dict(t=t, v=np.zeros_like(t), grade=np.full_like(t, grade), wheel_force=F * ramp,
                name=f'hill_hold_{int(grade * 100)}pct', desc=f'Holding the car on a {grade * 100:.0f} % grade with motor torque (0 rpm)')


def smooth(m, tau=0.2, keys=('wheel_force',)):
    """First-order low-pass (time constant tau [s]) on the given columns. The browser simulator's speed-hold
    controller can flip between drive and regen every few 10 ms on part-throttle sections; a real driver /
    traction controller does not, so missions are smoothed before the inverter analysis. Returns a copy."""
    out = dict(m); t = np.asarray(m['t'])
    for k in keys:
        x = np.asarray(m[k], dtype=float); y = np.empty_like(x); y[0] = x[0]
        for i in range(1, x.size):
            a = 1.0 - np.exp(-(t[i] - t[i - 1]) / tau)
            y[i] = y[i - 1] + a * (x[i] - y[i - 1])
        out[k] = y
    return out


def motor_demand(m, vehicle):
    """Motor shaft torque [N m] and speed [rad/s] from the wheel force and road speed."""
    G, eta, Rw = vehicle['gear_ratio'], vehicle['gear_efficiency'], vehicle['wheel_radius']
    F = m['wheel_force']
    T = np.where(F >= 0, F * Rw / (G * eta), F * Rw * eta / G)
    wm = m['v'] / Rw * G
    return T, wm


def load_json(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)
