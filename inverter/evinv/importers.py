"""Importers: turn data from other (free) tools into evinv missions.

A mission is a dict of equal-length arrays: t [s], v [m/s], wheel_force [N] (+ grade [-] optional).
Logs often carry motor torque / speed instead of wheel force; from_table() converts them with the vehicle's
reduction ratio, wheel radius and gear efficiency (the inverse of mission.motor_demand).

Sources:  CSV (any column names, unit scaling)  |  MATLAB .mat (scipy)  |  ASAM MDF4 / CAN logs (asammdf)
          research/vdyn results (14-DOF vehicle model in this repository)
"""
from __future__ import annotations

import csv
import math
import os

import numpy as np

UNITS = {'m/s': 1.0, 'km/h': 1 / 3.6, 'kph': 1 / 3.6, 'mph': 0.44704, 'N': 1.0, 'kN': 1000.0, 'Nm': 1.0, 'N.m': 1.0,
         'rpm': 1.0, 'rad/s': 30 / math.pi, '%': 0.01, '-': 1.0, 's': 1.0, 'ms': 1e-3, 'deg': None}


def _scale(x, unit):
    if unit in (None, ''): return np.asarray(x, float)
    if unit == 'deg': return np.tan(np.radians(np.asarray(x, float)))          # road angle -> grade
    if unit not in UNITS: raise ValueError(f'unknown unit {unit!r}; known: {sorted(UNITS)}')
    return np.asarray(x, float) * UNITS[unit]


def from_table(t, vehicle, v=None, wheel_force=None, motor_torque=None, motor_rpm=None, grade=None, name='imported', desc='', dt=None):
    """Build a mission from columns. Needs t and either wheel_force or motor_torque; v or motor_rpm.
    All inputs in SI (m/s, N, N m, rpm). dt: resample to a fixed step [s] (None keeps the samples)."""
    t = np.asarray(t, float)
    G, eta, Rw = vehicle['gear_ratio'], vehicle['gear_efficiency'], vehicle['wheel_radius']
    if v is None:
        if motor_rpm is None: raise ValueError('need v or motor_rpm')
        v = np.asarray(motor_rpm, float) * 2 * math.pi / 60 * Rw / G
    v = np.asarray(v, float)
    if wheel_force is None:
        if motor_torque is None: raise ValueError('need wheel_force or motor_torque')
        T = np.asarray(motor_torque, float)
        wheel_force = np.where(T >= 0, T * G * eta / Rw, T * G / (eta * Rw))
    F = np.asarray(wheel_force, float)
    g = np.zeros_like(t) if grade is None else np.asarray(grade, float)
    order = np.argsort(t, kind='stable'); t, v, F, g = t[order], v[order], F[order], g[order]
    keep = np.r_[True, np.diff(t) > 0]; t, v, F, g = t[keep], v[keep], F[keep], g[keep]
    if dt:
        tn = np.arange(t[0], t[-1] + 1e-9, dt)
        v, F, g = (np.interp(tn, t, a) for a in (v, F, g)); t = tn
    return dict(t=t - t[0], v=np.maximum(v, 0.0), wheel_force=F, grade=g, name=name, desc=desc)


def from_csv(path, vehicle, columns, units=None, delimiter=None, dt=None, name=None):
    """columns: {'t': 'Time', 'v': 'Speed', 'motor_torque': 'TqMot', ...}; units: {'v': 'km/h', ...}."""
    units = units or {}
    with open(path, encoding='utf-8-sig') as fh:
        text = fh.read()
    lines = [l for l in text.splitlines() if l.strip() and not l.lstrip().startswith('#')]
    dl = delimiter or (';' if lines[0].count(';') > lines[0].count(',') else ',')
    rows = list(csv.reader(lines, delimiter=dl))
    head = [h.strip() for h in rows[0]]
    def col(key):
        if key not in columns: return None
        if columns[key] not in head: raise KeyError(f'column {columns[key]!r} not in {head}')
        j = head.index(columns[key])
        return _scale([float(r[j]) if r[j].strip() else np.nan for r in rows[1:]], units.get(key))
    data = {k: col(k) for k in ('t', 'v', 'wheel_force', 'motor_torque', 'motor_rpm', 'grade')}
    ok = np.isfinite(data['t'])
    for k, a in data.items():
        if a is not None: ok &= np.isfinite(a)
    data = {k: (a[ok] if a is not None else None) for k, a in data.items()}
    return from_table(data.pop('t'), vehicle, name=name or os.path.splitext(os.path.basename(path))[0], desc=f'imported from {os.path.basename(path)}', dt=dt, **data)


def from_mat(path, vehicle, columns, units=None, dt=None, name=None):
    """MATLAB .mat (v5–v7.2, via scipy). columns map the mission keys to variable names (1-D arrays)."""
    from scipy.io import loadmat
    m = loadmat(path, squeeze_me=True)
    units = units or {}
    data = {k: (_scale(np.ravel(m[columns[k]]), units.get(k)) if k in columns else None) for k in ('t', 'v', 'wheel_force', 'motor_torque', 'motor_rpm', 'grade')}
    return from_table(data.pop('t'), vehicle, name=name or os.path.splitext(os.path.basename(path))[0], desc=f'imported from {os.path.basename(path)}', dt=dt, **data)


def from_mdf(path, vehicle, channels, units=None, dt=0.01, name=None):
    """ASAM MDF (.mf4/.mdf, e.g. CAN logs decoded by a free logger tool) via asammdf.
    channels: {'v': 'VehicleSpeed', 'motor_torque': 'EM_Torque', 'motor_rpm': 'EM_Speed'} — resampled to dt."""
    from asammdf import MDF
    units = units or {}
    sigs = {}
    with MDF(path) as mdf:
        for k, ch in channels.items():
            s = mdf.get(ch)
            sigs[k] = (np.asarray(s.timestamps, float), _scale(s.samples, units.get(k)))
    t0 = max(ts[0] for ts, _ in sigs.values()); t1 = min(ts[-1] for ts, _ in sigs.values())
    t = np.arange(t0, t1, dt)
    data = {k: (np.interp(t, *sigs[k]) if k in sigs else None) for k in ('v', 'wheel_force', 'motor_torque', 'motor_rpm', 'grade')}
    return from_table(t, vehicle, name=name or os.path.splitext(os.path.basename(path))[0], desc=f'imported from {os.path.basename(path)}', **data)


def from_vdyn(results, vehicle, driven=('RL', 'RR'), dt=0.01, name='vdyn'):
    """research/vdyn: a Results object or the CSV it writes (Results.to_csv). The wheel force is the sum of the
    driven wheels' tyre Fx; braking beyond the vehicle's regen limit goes to the friction brakes."""
    if isinstance(results, (str, os.PathLike)):
        with open(results, encoding='utf-8') as fh:
            rows = list(csv.reader(fh))
        head = rows[0]; A = np.array([[float(x) for x in r] for r in rows[1:]])
        c = lambda k: A[:, head.index(k)]
        t, v = c('t'), c('u'); F = sum(c(f'Fx_{w}') for w in driven)
    else:
        t = results.t; v = results.state('u')
        Fx = results.out('Fx'); idx = {'FL': 0, 'FR': 1, 'RL': 2, 'RR': 3}
        F = sum(Fx[:, idx[w]] for w in driven)
    rg = vehicle.get('regen')
    if rg:
        Fr = np.minimum(rg['force_max'], rg['power_max'] / np.maximum(v, 0.1)) * np.clip((v - 1.0) / 4.0, 0.0, 1.0)
        F = np.where(F < 0, np.maximum(F, -Fr), F)
    return from_table(t, vehicle, v=v, wheel_force=F, name=name, desc='research/vdyn (14-DOF vehicle model)', dt=dt)


def write_csv(mission, path):
    """Write a mission in the evinv CSV format (readable by evinv.load_csv and the browser tools)."""
    keys = ['t', 'v', 'grade', 'wheel_force']
    with open(path, 'w', encoding='utf-8', newline='') as fh:
        fh.write(f"# {mission.get('desc') or mission.get('name', '')}\n# columns: t [s], v [m/s], grade [-], wheel_force [N]\n")
        fh.write(','.join(keys) + '\n')
        for row in zip(*(np.asarray(mission.get(k, np.zeros_like(mission['t'])), float) for k in keys)):
            fh.write(','.join(f'{x:.5g}' for x in row) + '\n')
