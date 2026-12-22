"""Missions built from speed traces (standard drive cycles, synthetic everyday situations) rather than from the
browser simulator. The wheel force comes from the road-load equation; braking beyond the regen limit goes to the
friction brakes, as in the browser model."""
from __future__ import annotations

import os

import numpy as np

from .mission import smooth

G = 9.81
DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'data')


def from_speed(t, v, vehicle, grade=0.0, dt=0.1, name='', desc='', tau=0.2):
    """Mission from a speed trace. t [s], v [m/s], grade [-] (scalar or array on t). Returns a mission dict."""
    t = np.asarray(t, float); v = np.asarray(v, float)
    tn = np.arange(t[0], t[-1] + 1e-9, dt)
    vn = np.maximum(np.interp(tn, t, v), 0.0)
    gr = np.interp(tn, t, np.broadcast_to(np.asarray(grade, float), t.shape))
    a = np.gradient(vn, dt)
    m = vehicle['mass']; rl = vehicle['road_load']; th = np.arctan(gr)
    F = (m * (1 + rl['rot_mass_factor']) * a + rl['crr'] * m * G * np.cos(th) * (vn > 0.1)
         + rl['half_rho_CdA'] * vn ** 2 + m * G * np.sin(th))
    rg = vehicle['regen']
    Fr = np.minimum(rg['force_max'], rg['power_max'] / np.maximum(vn, 0.1)) * np.clip((vn - 1.0) / 4.0, 0.0, 1.0)
    wheel = np.where(F < 0, np.maximum(F, -Fr), F)
    dist = np.concatenate([[0.0], np.cumsum(0.5 * (vn[1:] + vn[:-1]) * dt)])
    out = dict(t=tn - tn[0], v=vn, ax=a, grade=gr, wheel_force=wheel, distance=dist, name=name, desc=desc)
    return smooth(out, tau) if tau else out


def wltc(vehicle, phases=('low', 'medium', 'high', 'extra_high'), dt=0.1):
    """WLTC class 3b, any run of consecutive phases."""
    rows = np.loadtxt(os.path.join(DATA, 'wltc_class3b.csv'), delimiter=',', skiprows=3)
    bounds = {'low': (0, 589), 'medium': (590, 1022), 'high': (1023, 1477), 'extra_high': (1478, 1800)}
    a = bounds[phases[0]][0]; b = bounds[phases[-1]][1]
    t = rows[a:b + 1, 0]; v = rows[a:b + 1, 1] / 3.6
    return from_speed(t, v, vehicle, 0.0, dt, name='wltc_' + '_'.join(phases), desc='WLTC class 3b: ' + ', '.join(phases))


def profile_from_targets(s_pts, v_pts, acc=1.2, dec=1.8, ds=1.0):
    """Speed vs distance from target speeds at points (forward/backward pass with acceleration limits).
    Returns s [m], v [m/s]."""
    s = np.arange(0, s_pts[-1] + ds, ds)
    vt = np.interp(s, s_pts, v_pts, left=v_pts[0], right=v_pts[-1])
    v = vt.copy(); v[0] = 0.0
    for i in range(1, s.size): v[i] = min(v[i], np.sqrt(v[i - 1] ** 2 + 2 * acc * ds))
    v[-1] = 0.0
    for i in range(s.size - 2, -1, -1): v[i] = min(v[i], np.sqrt(v[i + 1] ** 2 + 2 * dec * ds))
    return s, v


def distance_to_time(s, v, grade_s=None, dt=0.1):
    vm = np.maximum(v, 0.3)
    t = np.concatenate([[0.0], np.cumsum(2 * np.diff(s) / (vm[1:] + vm[:-1]))])
    tn = np.arange(0, t[-1], dt)
    return tn, np.interp(tn, t, v), (np.interp(tn, t, grade_s) if grade_s is not None else 0.0)


class Lcg:
    """Tiny linear congruential generator (Numerical Recipes constants). Used instead of numpy's generator so that
    the browser version (docs/lt_engine.js) can reproduce the synthetic road exactly."""
    def __init__(self, seed): self.s = seed & 0xFFFFFFFF
    def uniform(self, lo, hi):
        self.s = (1664525 * self.s + 1013904223) & 0xFFFFFFFF
        return lo + (hi - lo) * self.s / 4294967296.0


def mountain_road(vehicle, length=6000.0, grade_mean=0.07, grade_amp=0.025, v_straight=55, v_corner=(30, 40), seed=3, dt=0.1):
    """Synthetic mountain road: climb `length` m at a varying grade with corners, then come back down."""
    rng = Lcg(seed)
    s_c = np.cumsum([rng.uniform(250, 550) for _ in range(40)]); s_c = s_c[s_c < length - 200]
    s_pts = [0.0]; v_pts = [v_straight / 3.6]
    for sc in s_c:
        s_pts += [sc - 60, sc, sc + 60]; v_pts += [v_straight / 3.6, rng.uniform(*v_corner) / 3.6, v_straight / 3.6]
    s_pts += [length]; v_pts += [v_straight / 3.6]
    s, v_up = profile_from_targets(np.array(s_pts), np.array(v_pts), acc=1.2, dec=1.8)
    g_up = grade_mean + grade_amp * np.sin(2 * np.pi * s / 900.0)
    t1, v1, g1 = distance_to_time(s, v_up, g_up, dt)
    s2, v_dn = profile_from_targets(np.array(s_pts), np.array(v_pts) * 0.9, acc=1.0, dec=1.8)
    t2, v2, g2 = distance_to_time(s2, v_dn, -(grade_mean + grade_amp * np.sin(2 * np.pi * (length - s2) / 900.0)), dt)
    t = np.concatenate([t1, [t1[-1] + 20]]); v = np.concatenate([v1, [0.0]]); g = np.concatenate([g1, [g1[-1]]])   # 20 s stop at the top
    t = np.concatenate([t, t[-1] + dt + t2]); v = np.concatenate([v, v2]); g = np.concatenate([g, g2])
    return from_speed(t, v, vehicle, g, dt, name='mountain_road',
                      desc=f'Synthetic mountain road: {length / 1000:.0f} km climb at {grade_mean * 100:.0f} % (+-{grade_amp * 100:.1f} %), corners, then down')


def merge_accel(vehicle, v0=60, v1=110, acc=2.3, pre=10.0, post=30.0, dt=0.05):
    """Merging / overtaking: cruise at v0, accelerate at `acc` to v1, cruise at v1."""
    T = (v1 - v0) / 3.6 / acc
    t = np.array([0, pre, pre + T, pre + T + post]); v = np.array([v0, v0, v1, v1]) / 3.6
    return from_speed(t, v, vehicle, 0.0, dt, name='merge', desc=f'Merge / overtake {v0}->{v1} km/h at {acc} m/s2')


def hill_start(vehicle, grade=0.12, hold=3.0, acc=1.5, v1=30, post=20.0, dt=0.05):
    """Stop on a grade (held by the motor), then pull away and climb at v1."""
    T = v1 / 3.6 / acc
    t = np.array([0, hold, hold + T, hold + T + post]); v = np.array([0, 0, v1, v1]) / 3.6
    return from_speed(t, v, vehicle, grade, dt, name='hill_start', desc=f'Hill start on {grade * 100:.0f} %: hold {hold} s, pull away to {v1} km/h')


def with_tail(m, vehicle, post=30.0, dt=None):
    """Append a level cruise at the final speed so that the thermal cycle of a short event closes."""
    t = m['t']; dt = dt or float(np.median(np.diff(t)))
    tn = np.arange(1, int(post / dt) + 1) * dt + t[-1]
    out = dict(m)
    ve = m['v'][-1]; rl = vehicle['road_load']
    for k in ('t', 'v', 'wheel_force', 'grade'):
        if k not in m: continue
        if k == 't': ext = tn
        elif k == 'v': ext = np.full(tn.size, ve)
        elif k == 'wheel_force':
            th = np.arctan(m['grade'][-1]) if 'grade' in m else 0.0
            ext = np.full(tn.size, rl['half_rho_CdA'] * ve ** 2 + rl['crr'] * vehicle['mass'] * G * np.cos(th) * (ve > 0.1) + vehicle['mass'] * G * np.sin(th))
        else: ext = np.full(tn.size, m[k][-1])
        out[k] = np.concatenate([m[k], ext])
    return out
