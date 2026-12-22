"""Metrics: understeer and roll gradients, step-response characteristics, load transfer, ride RMS."""
from __future__ import annotations

import math

import numpy as np

from .params import G


def gradients(res, params, ay_max=4.0):
    """Understeer gradient K [deg/g] (road-wheel angle, constant-speed method: delta = L*ay/V^2 + K*ay),
    steering-wheel gradient [deg/g], roll gradient [deg/g] and sideslip gradient [deg/g], fitted for |ay| <= ay_max m/s^2."""
    ay = res.out('ay'); u = res.state('u'); sw = res.inp('steer'); phi = res.state('phi')
    beta = np.arctan2(res.state('v'), u)
    m = (np.abs(ay) > 0.3) & (np.abs(ay) <= ay_max)
    if m.sum() < 10:
        return {}
    ratio = params.raw['steering']['ratio']
    ayg = ay[m] / G
    d_road = sw[m] / ratio
    kin = params.L * ay[m] / u[m] ** 2
    K = np.polyfit(ayg, np.degrees(d_road - kin), 1)[0]
    return dict(understeer_deg_per_g=K,
                steering_wheel_deg_per_g=np.polyfit(ayg, np.degrees(sw[m]), 1)[0],
                roll_deg_per_g=np.polyfit(ayg, np.degrees(phi[m]), 1)[0],
                sideslip_deg_per_g=np.polyfit(ayg, np.degrees(beta[m]), 1)[0],
                max_ay_g=float(np.max(np.abs(ay)) / G))


def step_metrics(res, t_step=1.0):
    """ISO 7401 style yaw-rate step-response metrics (times measured from 50 % of the steering input)."""
    t = res.t; r = res.state('r'); sw = res.inp('steer')
    sw_ss = sw[-1]
    t50 = t[np.argmax(np.abs(sw) >= 0.5 * abs(sw_ss))]
    r_ss = np.mean(r[t > t[-1] - 0.5])
    t90 = t[np.argmax(np.abs(r) >= 0.9 * abs(r_ss))]
    ipk = int(np.argmax(np.abs(r))); overshoot = (abs(r[ipk]) - abs(r_ss)) / abs(r_ss)
    return dict(yaw_rate_ss_deg_s=math.degrees(r_ss), response_time_s=t90 - t50,
                peak_response_time_s=t[ipk] - t50, overshoot=overshoot,
                yaw_gain_per_s=r_ss / (sw_ss / 1.0) if sw_ss else float('nan'))


def axle_roll_stiffness(params, tyre_compliance=True):
    """Front / rear roll stiffness [N m/rad]; with tyre_compliance the tyres' vertical stiffness acts in series."""
    kf, kr = params.roll_stiffness()
    if tyre_compliance:
        kt = params.tire.kz
        ktf, ktr = kt * params.tf ** 2 / 2, kt * params.tr ** 2 / 2
        kf, kr = kf * ktf / (kf + ktf), kr * ktr / (kr + ktr)
    return kf, kr


def analytic_roll_gradient(params, tyre_compliance=True):
    """Steady-state body roll gradient relative to the ground [deg/g] from the roll-stiffness model."""
    kf, kr = axle_roll_stiffness(params, tyre_compliance)
    arm = params.hs - params.roll_axis_height_at_cg()
    return math.degrees(params.ms * G * arm / (kf + kr - params.ms * G * arm))


def analytic_lateral_load_transfer(params, ay, tyre_compliance=True):
    """Steady-state lateral load transfer per axle [N]: geometric (roll centres) + elastic (roll moment shared
    by roll stiffness) + unsprung masses."""
    P = params; s = P.s
    kf, kr = axle_roll_stiffness(P, tyre_compliance)
    arm = P.hs - P.roll_axis_height_at_cg()
    phi = P.ms * ay * arm / (kf + kr - P.ms * G * arm)
    msf = P.ms * P.b / P.L; msr = P.ms * P.a / P.L
    muf = P.mu[:2].sum(); mur = P.mu[2:].sum()
    dFf = (msf * ay * s['roll_centre_height_front'] + kf * phi + muf * ay * P.R0) / P.tf
    dFr = (msr * ay * s['roll_centre_height_rear'] + kr * phi + mur * ay * P.R0) / P.tr
    return dFf, dFr


def linear_bicycle_yaw_gain(params, speed):
    """Steady yaw-rate / road-wheel-angle gain [1/s] of the linear single-track model, using the tyres'
    cornering stiffness at the static axle loads (no camber, load transfer or compliance):
    r/delta = V / (L + Kus V^2), Kus = m/L (b/Cf - a/Cr), a/b = CG to front/rear axle."""
    P = params; T = P.tire
    Fz = P.static_tyre_loads()
    Cf = 2 * T.cornering_stiffness(Fz[0]); Cr = 2 * T.cornering_stiffness(Fz[2])
    Kus = P.m / P.L * (P.b / Cf - P.a / Cr)
    return speed / (P.L + Kus * speed ** 2)


def rms(x):
    x = np.asarray(x, float)
    return float(np.sqrt(np.mean((x - x.mean()) ** 2)))
