"""Vehicle parameters: loaded from JSON, with derived quantities (static loads, CG positions, heights)."""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass

import numpy as np

from .tire import MagicFormula52, read_tir

G = 9.81


@dataclass
class VehicleParams:
    raw: dict
    tire: MagicFormula52

    @classmethod
    def load(cls, path: str) -> 'VehicleParams':
        with open(path, encoding='utf-8') as fh:
            raw = json.load(fh)
        tire_path = os.path.join(os.path.dirname(path), raw['tire_file'])
        return cls(raw, read_tir(tire_path))

    def with_changes(self, **changes) -> 'VehicleParams':
        """Copy with top-level or dotted keys replaced, e.g. with_changes(**{'suspension.arb_wheel_rate_front': 20000})."""
        raw = json.loads(json.dumps(self.raw))
        for k, v in changes.items():
            d = raw; parts = k.split('.')
            for p in parts[:-1]: d = d[p]
            d[parts[-1]] = v
        return VehicleParams(raw, self.tire)

    # ---- geometry and masses -------------------------------------------------------------------------
    @property
    def m(self): return self.raw['mass']
    @property
    def L(self): return self.raw['wheelbase']
    @property
    def a(self): return self.L * (1 - self.raw['front_weight_fraction'])    # CG to front axle
    @property
    def b(self): return self.L * self.raw['front_weight_fraction']          # CG to rear axle
    @property
    def tf(self): return self.raw['track_front']
    @property
    def tr(self): return self.raw['track_rear']
    @property
    def h(self): return self.raw['cg_height']
    @property
    def mu(self): return np.array(self.raw['unsprung_mass'], float)
    @property
    def ms(self): return self.m - self.mu.sum()
    @property
    def R0(self): return self.tire.R0
    @property
    def hs(self):
        """Sprung-mass CG height (the unsprung masses sit at wheel-centre height)."""
        return (self.m * self.h - self.mu.sum() * self.R0) / self.ms
    @property
    def xw(self): return np.array([self.a, self.a, -self.b, -self.b])
    @property
    def yw(self): return np.array([self.tf / 2, -self.tf / 2, self.tr / 2, -self.tr / 2])
    @property
    def side(self): return np.array([1.0, -1.0, 1.0, -1.0])   # +1 left, -1 right
    @property
    def front(self): return np.array([True, True, False, False])

    def static_tyre_loads(self):
        """Static vertical tyre loads FL, FR, RL, RR [N] (no aero, symmetric left/right)."""
        Ff = self.m * G * self.b / self.L / 2
        Fr = self.m * G * self.a / self.L / 2
        return np.array([Ff, Ff, Fr, Fr])

    # ---- suspension derived ----------------------------------------------------------------------------
    @property
    def s(self): return self.raw['suspension']
    def roll_stiffness(self):
        """Front and rear roll stiffness from wheel rates and anti-roll bars [N m/rad], tyres rigid."""
        s = self.s; kw = np.array(s['wheel_rate'], float)
        kf = kw[0] * self.tf ** 2 / 2 + s['arb_wheel_rate_front'] * self.tf ** 2
        kr = kw[2] * self.tr ** 2 / 2 + s['arb_wheel_rate_rear'] * self.tr ** 2
        return kf, kr

    def roll_axis_height_at_cg(self):
        s = self.s
        return s['roll_centre_height_front'] + (s['roll_centre_height_rear'] - s['roll_centre_height_front']) * self.a / self.L

    # ---- powertrain ----------------------------------------------------------------------------------
    @property
    def pt(self): return self.raw['powertrain']
    def engine_torque(self, rpm, throttle):
        """Full-load torque scaled by throttle, plus engine friction / pumping when the throttle is closed [N m]."""
        p = self.pt
        full = np.interp(rpm, p['torque_curve_rpm'], p['torque_curve_Nm'], left=p['torque_curve_Nm'][0], right=0.0)
        if rpm > p['redline'] + 100: full = 0.0
        drag = -(15.0 + 0.004 * rpm)
        return throttle * full + (1 - throttle) * drag
