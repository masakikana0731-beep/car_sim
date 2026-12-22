"""14-DOF vehicle model (+ 8 tyre transient states).

Degrees of freedom
  sprung mass: X, Y, yaw psi (planar, global); body-frame u, v, r; heave z, roll phi, pitch theta (small angles)
  4 unsprung masses: vertical z_u (relative to static equilibrium)
  4 wheel spins: omega
  tyre transients: kappa', tan(alpha') per wheel (first-order relaxation-length model)

Axes (ISO 8855-like): x forward, y left, z up. Positive roll = right side down, positive pitch = nose down,
positive yaw / steer = to the left. Wheel order: FL, FR, RL, RR.

Main modelling choices (see README for the full list and their limits)
  * Unsprung masses move horizontally with the body and only vertically relative to it.
  * Suspension geometry is represented by roll-centre heights (lateral jacking forces), anti-dive / anti-lift /
    anti-squat fractions (longitudinal jacking), camber gain and bump steer — no full multibody kinematics.
  * Horizontal tyre forces are applied to the body at ground level; with the jacking forces this is the
    usual equivalent of applying them at the roll / pitch centres.
  * Springs: linear wheel rates + progressive bump stops + rebound stops; dampers: bilinear (digressive)
    with separate bump / rebound; anti-roll bars as wheel-rate couplings per axle.
  * Tyres: MF 5.2 combined slip, load sensitivity, camber, relaxation lengths, point-contact vertical spring/damper
    with lift-off.
  * Driveline: engine torque map, gearbox (shifts handled by the simulator), reflected engine inertia on the
    driven wheels, torque-biasing (Torsen-type) or open differential; brakes with bias and a simple ABS.
"""
from __future__ import annotations

import math

import numpy as np

from .params import G, VehicleParams
from .road import FlatRoad

NX = 32
IDX = dict(X=0, Y=1, psi=2, u=3, v=4, r=5, z=6, w=7, phi=8, p=9, theta=10, q=11)
ZU, WU, OM, KAP, TAL = slice(12, 16), slice(16, 20), slice(20, 24), slice(24, 28), slice(28, 32)


class Vehicle:
    def __init__(self, params: VehicleParams, road=None):
        self.P = P = params
        self.road = road or FlatRoad()
        s = P.s
        self.tire = P.tire
        self.xw, self.yw, self.side = P.xw, P.yw, P.side
        self.mu_ = P.mu
        self.Fz_static = P.static_tyre_loads()
        self.Fs_static = self.Fz_static - self.mu_ * G
        self.kw = np.array(s['wheel_rate'], float)
        self.cb = np.array(s['damper_bump_low'], float)
        self.cr = np.array(s['damper_rebound_low'], float)
        self.vk = s['damper_knee_speed']; self.hr = s['damper_high_ratio']
        self.karb = np.array([s['arb_wheel_rate_front']] * 2 + [s['arb_wheel_rate_rear']] * 2, float)
        self.camber0 = np.radians(s['static_camber'])
        self.camber_gain = np.radians(s['camber_gain'])
        self.toe0 = np.array(s['static_toe_in'], float)
        self.bump_steer = np.array(s['bump_steer'], float)
        self.hrc = np.array([s['roll_centre_height_front']] * 2 + [s['roll_centre_height_rear']] * 2)
        self.half_track = np.abs(self.yw)
        self.kt = self.tire.kz; self.ct = self.tire.cz
        pt = P.pt
        self.gears = pt['gears']; self.final = pt['final_drive']; self.eff = pt['efficiency']
        self.driven = np.array([False, False, True, True]) if pt['driven'] == 'rear' else np.array([True, True, False, False])
        self.Iw = np.array(P.raw['wheel_inertia'], float)
        br = P.raw['brakes']
        self.brake_split = np.array([br['front_bias'] / 2] * 2 + [(1 - br['front_bias']) / 2] * 2) * br['max_torque_total']
        self.gear = 1

    # ------------------------------------------------------------------------------------------------
    def initial_state(self, speed=20.0, heading=0.0):
        x = np.zeros(NX)
        x[IDX['u']] = speed; x[IDX['psi']] = heading
        Re = self.tire.effective_radius(self.Fz_static)
        x[OM] = speed / Re
        self.gear = self.select_gear(speed, initial=True)
        return x

    def ratio(self, gear=None):
        return self.gears[(gear or self.gear) - 1] * self.final

    def engine_rpm(self, x, gear=None):
        om = x[OM][self.driven].mean()
        return om * self.ratio(gear) * 60 / (2 * math.pi)

    def select_gear(self, speed, initial=False):
        pt = self.P.pt
        Re = self.tire.R0
        for g in range(1, len(self.gears) + 1):
            rpm = speed / Re * self.gears[g - 1] * self.final * 60 / (2 * math.pi)
            if rpm < (pt['upshift_rpm'] - 1500 if initial else pt['upshift_rpm']):
                return g
        return len(self.gears)

    def shift_logic(self, x, throttle):
        """Automatic gearbox: called by the simulator between integration steps."""
        pt = self.P.pt
        rpm = self.engine_rpm(x)
        if rpm > pt['upshift_rpm'] and self.gear < len(self.gears):
            self.gear += 1
        elif rpm < pt['downshift_rpm'] and self.gear > 1:
            self.gear -= 1

    # ------------------------------------------------------------------------------------------------
    def derivatives(self, t, x, inp, want_outputs=False):
        P, T = self.P, self.tire
        X, Y, psi, u, v, r, z, w, phi, p, theta, q = x[:12]
        zu, wu, om, kap, tal = x[ZU], x[WU], x[OM], x[KAP], x[TAL]
        xw, yw, side = self.xw, self.yw, self.side
        cps, sps = math.cos(psi), math.sin(psi)

        # --- suspension -------------------------------------------------------------------------------
        zb = z - xw * theta + yw * phi
        zb_d = w - xw * q + yw * p
        D = zu - zb                      # compression (+)
        Dd = wu - zb_d
        s = P.s
        Fspring = self.kw * D
        over = D - s['bumpstop_gap']
        Fspring = Fspring + np.where(over > 0, s['bumpstop_rate'] * over * (1 + 40 * over), 0.0)
        under = -s['rebound_gap'] - D
        Fspring = Fspring - np.where(under > 0, s['bumpstop_rate'] * under, 0.0)
        c = np.where(Dd >= 0, self.cb, self.cr)
        av = np.abs(Dd)
        Fdamp = np.sign(Dd) * np.where(av <= self.vk, c * av, c * self.vk + c * self.hr * (av - self.vk))
        arb_f = self.karb[0] * (D[0] - D[1]); arb_r = self.karb[2] * (D[2] - D[3])
        Farb = np.array([arb_f, -arb_f, arb_r, -arb_r])
        Fs = self.Fs_static + Fspring + Fdamp + Farb

        # --- tyre vertical ------------------------------------------------------------------------------
        Xw = X + xw * cps - yw * sps; Yw = Y + xw * sps + yw * cps
        vgx = u * cps - v * sps; vgy = u * sps + v * cps
        zr = self.road.height(Xw, Yw); zr_d = self.road.height_rate(Xw, Yw, vgx, vgy)
        Fz = np.maximum(self.Fz_static + self.kt * (zr - zu) + self.ct * (zr_d - wu), 0.0)

        # --- steering, camber ---------------------------------------------------------------------------
        st = P.raw['steering']
        d = inp.get('steer', 0.0) / st['ratio']
        td = math.tan(d)
        if abs(td) > 1e-9:
            dL = math.atan(P.L * td / (P.L - P.tf / 2 * td)); dR = math.atan(P.L * td / (P.L + P.tf / 2 * td))
        else:
            dL = dR = d
        ack = st['ackermann']
        delta = np.array([d + ack * (dL - d), d + ack * (dR - d), 0.0, 0.0])
        delta = delta - (self.toe0 + self.bump_steer * D) * side
        cd, sd = np.cos(delta), np.sin(delta)
        gamma = (self.camber0 + self.camber_gain * D) * side - phi

        # --- tyre slips (relaxation-length transients) and forces ---------------------------------------
        vxc = u - r * yw; vyc = v + r * xw
        vxw = vxc * cd + vyc * sd; vyw = -vxc * sd + vyc * cd
        Re = T.effective_radius(Fz)
        sk, sa = T.relaxation(Fz)
        avx = np.abs(vxw)
        dkap = (-(vxw - om * Re) - avx * kap) / sk
        dtal = (-vyw - avx * tal) / sa
        alpha = np.arctan(tal)
        mu_road = self.road.friction(Xw, Yw)
        Fxw, Fyw, Mz, _, _ = T.forces(Fz, kap, alpha, gamma, mu_road)
        Fxb = Fxw * cd - Fyw * sd
        Fyb = Fxw * sd + Fyw * cd

        # --- driveline and brakes -----------------------------------------------------------------------
        pt = P.pt
        ratio = self.ratio()
        om_d = om[self.driven]
        rpm = max(om_d.mean() * ratio * 60 / (2 * math.pi), pt['idle'])
        thr = float(np.clip(inp.get('throttle', 0.0), 0, 1))
        Te = P.engine_torque(rpm, thr)
        Tax = Te * ratio * (self.eff if Te > 0 else 1.0)
        dT = 0.0
        if pt.get('differential') == 'torsen':
            cap = (pt['torque_bias_ratio'] - 1) / (pt['torque_bias_ratio'] + 1) * abs(Tax)
            dT = float(np.clip(-pt['diff_lock_gain'] * (om_d[0] - om_d[1]), -cap, cap))
        Tdrive = np.zeros(4)
        Tdrive[self.driven] = [Tax / 2 + dT / 2, Tax / 2 - dT / 2]
        Ieff = self.Iw.copy(); Ieff[self.driven] += pt['engine_inertia'] * ratio ** 2 / 2
        brk = float(np.clip(inp.get('brake', 0.0), 0, 1))
        Tb = self.brake_split * brk
        br = P.raw['brakes']
        if br.get('abs', False):
            Tb = Tb * np.clip(1 - (-kap - br['abs_slip']) / 0.05, 0.15, 1.0)
        Tbrake = -np.tanh(om / 0.3) * Tb
        dom = (Tdrive + Tbrake - Fxw * Re + T.rolling_resistance(Fz, om)) / Ieff

        # --- geometric (jacking) forces from roll centres and anti geometry -------------------------------
        jack = -side * Fyb * self.hrc / self.half_track
        h_L = P.h / P.L
        anti = np.zeros(4)
        anti[:2] = -Fxb[:2] * s['anti_dive_front'] * h_L
        anti[2:] = Fxb[2:] * np.where(Fxb[2:] > 0, s['anti_squat_rear'], s['anti_lift_rear']) * h_L
        Fv = Fs + jack + anti

        # --- aero -------------------------------------------------------------------------------------
        ae = P.raw['aero']; qd = 0.5 * ae['air_density'] * u * abs(u)
        drag = ae['CdA'] * qd
        dff, dfr = ae['ClA_front'] * qd, ae['ClA_rear'] * qd

        # --- rigid-body equations -----------------------------------------------------------------------
        m = P.m
        sFx = Fxb.sum() - drag
        sFy = Fyb.sum()
        ax, ay = sFx / m, sFy / m
        du = ax + v * r
        dv = ay - u * r
        dr = ((xw * Fyb - yw * Fxb).sum() + Mz.sum()) / P.raw['Izz']
        ms, hs = P.ms, P.hs
        dw = ((Fv - self.Fs_static).sum() - dff - dfr) / ms
        Fy_s = Fyb - self.mu_ * ay
        Fx_s = Fxb - self.mu_ * ax
        hra = P.roll_axis_height_at_cg()
        Mx = (yw * Fv).sum() + hs * Fy_s.sum() + ms * G * (hs - hra) * phi
        My = -(xw * Fv).sum() - hs * Fx_s.sum() - (ae['cp_height'] - hs) * drag + P.a * dff - P.b * dfr + ms * G * hs * theta
        dp = Mx / P.raw['Ixx_sprung']
        dq = My / P.raw['Iyy_sprung']
        dwu = ((Fz - self.Fz_static) - (Fv - self.Fs_static)) / self.mu_

        dx = np.empty(NX)
        dx[0] = u * cps - v * sps; dx[1] = u * sps + v * cps; dx[2] = r
        dx[3] = du; dx[4] = dv; dx[5] = dr
        dx[6] = w; dx[7] = dw; dx[8] = p; dx[9] = dp; dx[10] = q; dx[11] = dq
        dx[ZU] = wu; dx[WU] = dwu; dx[OM] = dom; dx[KAP] = dkap; dx[TAL] = dtal
        if not want_outputs:
            return dx
        out = dict(Fz=Fz, Fx=Fxw, Fy=Fyw, Fxb=Fxb, Fyb=Fyb, Mz=Mz, kappa=kap.copy(), alpha=alpha, gamma=gamma,
                   delta=delta, travel=D, travel_rate=Dd, Fspring=Fs, ax=ax, ay=ay, az_body=dw, rpm=rpm, gear=self.gear,
                   Te=Te, Tdrive=Tdrive, Tbrake=Tbrake, drag=drag)
        return dx, out
