"""Fixed-step RK4 integration with a controller called once per step, and a results container."""
from __future__ import annotations

import csv

import numpy as np

from .vehicle import IDX, NX, Vehicle


class Results:
    def __init__(self):
        self.rows = []
    def add(self, t, x, out, inp):
        self.rows.append((t, x.copy(), out, dict(inp)))
    def __len__(self): return len(self.rows)

    @property
    def t(self): return np.array([r[0] for r in self.rows])
    def state(self, name): return np.array([r[1][IDX[name]] for r in self.rows])
    def states(self): return np.array([r[1] for r in self.rows])
    def out(self, key): return np.array([r[2][key] for r in self.rows])
    def inp(self, key): return np.array([r[3].get(key, 0.0) for r in self.rows])

    def to_csv(self, path):
        names = ['t', 'X', 'Y', 'psi', 'u', 'v', 'r', 'z', 'phi', 'theta', 'ax', 'ay', 'rpm', 'gear', 'steer', 'throttle', 'brake']
        wheels = ['FL', 'FR', 'RL', 'RR']
        per = ['Fz', 'Fx', 'Fy', 'Mz', 'kappa', 'alpha', 'gamma', 'travel']
        with open(path, 'w', newline='') as fh:
            wr = csv.writer(fh)
            wr.writerow(names + [f'{k}_{w}' for k in per for w in wheels])
            for t, x, o, i in self.rows:
                row = [t, x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[8], x[10], o['ax'], o['ay'], o['rpm'], o['gear'],
                       i.get('steer', 0), i.get('throttle', 0), i.get('brake', 0)]
                for k in per: row += list(o[k])
                wr.writerow(row)


def simulate(vehicle: Vehicle, controller, t_end, x0=None, dt=5e-4, record_every=10, speed=20.0, stop=None):
    """Integrate with RK4 (inputs held constant within a step). controller(t, x, out) -> dict of inputs
    (steer [rad at the steering wheel], throttle 0-1, brake 0-1). stop(t, x, out) -> True ends the run."""
    x = vehicle.initial_state(speed) if x0 is None else x0.copy()
    res = Results()
    t = 0.0; n = 0
    _, out = vehicle.derivatives(t, x, {}, want_outputs=True)
    f = vehicle.derivatives
    while t < t_end - 1e-12:
        inp = controller(t, x, out)
        k1 = f(t, x, inp)
        k2 = f(t + dt / 2, x + dt / 2 * k1, inp)
        k3 = f(t + dt / 2, x + dt / 2 * k2, inp)
        k4 = f(t + dt, x + dt * k3, inp)
        x = x + dt / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
        t += dt; n += 1
        if not np.all(np.isfinite(x)):
            raise FloatingPointError(f'state became non-finite at t={t:.4f} s')
        vehicle.shift_logic(x, inp.get('throttle', 0.0))
        if n % record_every == 0:
            _, out = vehicle.derivatives(t, x, inp, want_outputs=True)
            res.add(t, x, out, inp)
            if stop and stop(t, x, out):
                break
    return res
