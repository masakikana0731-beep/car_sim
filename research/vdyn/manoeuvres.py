"""Standard handling / ride tests built on the simulator. Each returns a Results object (and metadata)."""
from __future__ import annotations

import math

import numpy as np

from . import controls as C
from .road import ProfileRoad, envelope, iso8608_profile
from .sim import simulate
from .vehicle import IDX, Vehicle


def ramp_steer(params, speed_kmh=80.0, rate_deg_s=4.0, t_end=60.0, ay_stop=None, dt=5e-4):
    """Constant speed, slowly increasing steering-wheel angle (ISO 4138, constant-speed method).
    Runs until t_end or until the car can no longer hold the speed / starts to spin."""
    v = speed_kmh / 3.6
    veh = Vehicle(params)
    sh = C.SpeedHold(v)
    def ctrl(t, x, out):
        thr, brk = sh(t, x)
        return dict(steer=math.radians(C.ramp(t, 1.0, rate_deg_s)), throttle=thr, brake=brk)
    def stop(t, x, out):
        beta = math.atan2(x[IDX['v']], x[IDX['u']])
        return abs(beta) > math.radians(12) or x[IDX['u']] < 0.85 * v or (ay_stop and abs(out['ay']) > ay_stop)
    return simulate(veh, ctrl, t_end, speed=v, dt=dt, stop=stop)


def step_steer(params, speed_kmh=80.0, sw_deg=40.0, t_step=1.0, t_end=5.0, dt=5e-4):
    """ISO 7401 step steer: throttle held to keep speed before the step, then fixed throttle."""
    v = speed_kmh / 3.6
    veh = Vehicle(params)
    sh = C.SpeedHold(v)
    held = {}
    def ctrl(t, x, out):
        if t < t_step: held['thr'] = sh(t, x)[0]
        return dict(steer=math.radians(C.step(t, t_step, sw_deg)), throttle=held.get('thr', 0.2), brake=0.0)
    return simulate(veh, ctrl, t_end, speed=v, dt=dt)


def sine_with_dwell(params, speed_kmh=80.0, amp_deg=120.0, t_end=6.0, dt=5e-4):
    v = speed_kmh / 3.6
    veh = Vehicle(params)
    def ctrl(t, x, out):
        return dict(steer=math.radians(C.sine_with_dwell(t, 1.0, amp_deg)), throttle=0.0, brake=0.0)
    return simulate(veh, ctrl, t_end, speed=v, dt=dt)


def straight_braking(params, speed_kmh=100.0, pedal=1.0, dt=5e-4):
    v = speed_kmh / 3.6
    veh = Vehicle(params)
    def ctrl(t, x, out):
        return dict(steer=0.0, throttle=0.0, brake=pedal if t > 0.5 else 0.0)
    return simulate(veh, ctrl, 10.0, speed=v, dt=dt, record_every=5, stop=lambda t, x, o: x[IDX['u']] < 1.0)


def braking_in_turn(params, radius=100.0, ay=5.0, decel_pedal=0.5, dt=5e-4):
    """ISO 7975-like: settle on a circle (closed-loop path) at the speed for the target lateral
    acceleration, then release the throttle and brake with a fixed pedal while keeping the steering fixed."""
    v = math.sqrt(ay * radius)
    th = np.linspace(0, 2 * math.pi, 4000)
    xs, ys = radius * np.sin(th), radius * (1 - np.cos(th))
    veh = Vehicle(params)
    pf = C.PathFollower(xs, ys, params.raw['steering']['ratio'], params.L, la0=6.0, la1=0.4)
    sh = C.SpeedHold(v)
    held = {}
    def ctrl(t, x, out):
        if t < 8.0:
            thr, brk = sh(t, x); held['sw'] = pf(t, x)
            return dict(steer=held['sw'], throttle=thr, brake=brk)
        return dict(steer=held['sw'], throttle=0.0, brake=decel_pedal)
    return simulate(veh, ctrl, 12.0, speed=v, dt=dt, stop=lambda t, x, o: x[IDX['u']] < 3.0)


def double_lane_change(params, speed_kmh=60.0, dt=5e-4):
    v = speed_kmh / 3.6
    xs, ys = C.iso3888_2_path()
    veh = Vehicle(params)
    pf = C.PathFollower(xs - 30.0, ys, params.raw['steering']['ratio'], params.L, la0=5.0, la1=0.45)
    sh = C.SpeedHold(v)
    def ctrl(t, x, out):
        thr, brk = sh(t, x)
        return dict(steer=pf(t, x), throttle=thr, brake=brk)
    return simulate(veh, ctrl, 7.0, speed=v, dt=dt)


def rough_road(params, speed_kmh=80.0, road_class='C', duration=8.0, seed=1, dt=5e-4, contact_length=0.2):
    """Straight run on an ISO 8608 random road (independent left / right tracks), the profile averaged over
    the tyre contact length (see road.envelope)."""
    v = speed_kmh / 3.6
    length = v * duration + 60
    xs, zl = iso8608_profile(length, 0.05, road_class, seed, x0=-10.0)
    _, zr = iso8608_profile(length, 0.05, road_class, seed + 1, x0=-10.0)
    # fade in over the first 10 m so the run starts from equilibrium
    zl, zr = envelope(xs, zl, contact_length), envelope(xs, zr, contact_length)
    fade = np.clip((xs + 5.0) / 10.0, 0, 1)
    veh = Vehicle(params, ProfileRoad(xs, zl * fade, zr * fade))
    sh = C.SpeedHold(v)
    def ctrl(t, x, out):
        thr, brk = sh(t, x)
        return dict(steer=0.0, throttle=thr, brake=brk)
    return simulate(veh, ctrl, duration, speed=v, dt=dt, record_every=2)
