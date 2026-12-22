"""Magic Formula tyre model (MF-Tyre 5.2 / Pacejka 2002 equations), vectorised over wheels.

Sign convention of this package (not ISO-W): a positive slip angle alpha (= -atan(Vy/|Vx|), i.e. the contact
patch moving to the right of the wheel heading) gives a positive lateral force Fy (to the left); positive slip
ratio kappa (wheel faster than the road) gives a positive (driving) Fx. Camber `gamma` is the lean of the wheel
top towards +y (left); a positive lean gives camber thrust towards +y.

Coefficient names follow the .tir convention (PCX1, PDY1, ...). Missing coefficients default to 0 and the
scaling factors (LMUX, LFZO, ...) to 1. See `read_tir` for loading a property file. Shift terms (PHY*, PVY*,
RHY*, QHZ*, camber terms) are used as they are in this sign convention: when importing a supplier file written
in another convention, check the asymmetric terms against the file's own reference plots
(`check_symmetry` helps).
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

import numpy as np

EPS = 1e-6

SCALES = ['LFZO', 'LCX', 'LMUX', 'LEX', 'LKX', 'LHX', 'LVX', 'LCY', 'LMUY', 'LEY', 'LKY', 'LHY', 'LVY', 'LGAY',
          'LTR', 'LRES', 'LGAZ', 'LXAL', 'LYKA', 'LVYKA', 'LS', 'LMX', 'LMY']


@dataclass
class MagicFormula52:
    """MF 5.2 coefficient set plus the tyre's basic dimensions and transient/vertical properties."""
    coef: dict = field(default_factory=dict)
    name: str = 'unnamed'

    def c(self, k: str) -> float:
        if k in self.coef:
            return float(self.coef[k])
        return 1.0 if k in SCALES else 0.0

    # --- basic properties -------------------------------------------------------------------------------
    @property
    def R0(self) -> float: return self.c('UNLOADED_RADIUS') or 0.318
    @property
    def Fz0(self) -> float: return (self.c('FNOMIN') or 4000.0) * self.c('LFZO')
    @property
    def kz(self) -> float: return self.c('VERTICAL_STIFFNESS') or 2.6e5
    @property
    def cz(self) -> float: return self.c('VERTICAL_DAMPING') or 200.0
    @property
    def sigma_alpha0(self) -> float: return self.c('RELAX_LAT') or 0.45      # lateral relaxation length at Fz0 [m]
    @property
    def sigma_kappa0(self) -> float: return self.c('RELAX_LONG') or 0.15     # longitudinal relaxation length [m]

    def relaxation(self, Fz):
        """Relaxation lengths, growing with load (a common first approximation: proportional to Fz/Fz0, floored)."""
        r = np.clip(Fz / self.Fz0, 0.2, 2.0)
        return self.sigma_kappa0 * r, self.sigma_alpha0 * r

    def effective_radius(self, Fz):
        """Effective rolling radius: unloaded radius minus about a third of the vertical deflection."""
        return self.R0 - (np.maximum(Fz, 0.0) / self.kz) / 3.0

    # --- forces ------------------------------------------------------------------------------------------
    def forces(self, Fz, kappa, alpha, gamma, mu_scale=1.0):
        """Combined-slip Fx, Fy [N], aligning moment Mz [N m] and the pure-slip Fx0, Fy0, for arrays of wheels.

        Fz [N] (>=0), kappa [-], alpha [rad], gamma [rad] (lean towards +y), mu_scale: road friction relative
        to the tyre test surface (multiplies LMUX/LMUY)."""
        c = self.c
        Fz = np.maximum(np.asarray(Fz, float), 0.0)
        kappa = np.asarray(kappa, float); alpha = np.asarray(alpha, float); gamma = np.asarray(gamma, float)
        Fz0 = self.Fz0
        dfz = (Fz - Fz0) / Fz0
        lmux = c('LMUX') * mu_scale; lmuy = c('LMUY') * mu_scale

        # longitudinal, pure slip
        SHx = (c('PHX1') + c('PHX2') * dfz) * c('LHX')
        kx = kappa + SHx
        Cx = c('PCX1') * c('LCX')
        mux = (c('PDX1') + c('PDX2') * dfz) * (1 - c('PDX3') * gamma ** 2) * lmux
        Dx = mux * Fz
        Ex = np.minimum((c('PEX1') + c('PEX2') * dfz + c('PEX3') * dfz ** 2) * (1 - c('PEX4') * np.sign(kx)) * c('LEX'), 1.0)
        Kx = Fz * (c('PKX1') + c('PKX2') * dfz) * np.exp(c('PKX3') * dfz) * c('LKX')
        Bx = Kx / (Cx * Dx + EPS)
        SVx = Fz * (c('PVX1') + c('PVX2') * dfz) * c('LVX') * lmux
        Fx0 = Dx * np.sin(Cx * np.arctan(Bx * kx - Ex * (Bx * kx - np.arctan(Bx * kx)))) + SVx

        # lateral, pure slip
        gy = gamma * c('LGAY')
        SHy = (c('PHY1') + c('PHY2') * dfz) * c('LHY') + c('PHY3') * gy
        ay = alpha + SHy
        Cy = c('PCY1') * c('LCY')
        muy = (c('PDY1') + c('PDY2') * dfz) * (1 - c('PDY3') * gy ** 2) * lmuy
        Dy = muy * Fz
        Ey = np.minimum((c('PEY1') + c('PEY2') * dfz) * (1 - (c('PEY3') + c('PEY4') * gy) * np.sign(ay)) * c('LEY'), 1.0)
        Ky = c('PKY1') * Fz0 * np.sin(2 * np.arctan(Fz / (c('PKY2') * Fz0 + EPS))) * (1 - c('PKY3') * np.abs(gy)) * c('LFZO') * c('LKY')
        By = Ky / (Cy * Dy + EPS)
        SVy = Fz * ((c('PVY1') + c('PVY2') * dfz) * c('LVY') + (c('PVY3') + c('PVY4') * dfz) * gy) * lmuy
        Fy0 = Dy * np.sin(Cy * np.arctan(By * ay - Ey * (By * ay - np.arctan(By * ay)))) + SVy

        # combined slip: weighting functions
        def weight(B, C, E, x, shift):
            f = lambda s: np.cos(C * np.arctan(B * s - E * (B * s - np.arctan(B * s))))
            return f(x + shift) / np.maximum(f(shift), EPS)
        Bxa = c('RBX1') * np.cos(np.arctan(c('RBX2') * kappa)) * c('LXAL')
        Gxa = weight(Bxa, c('RCX1') or 1.0, c('REX1') + c('REX2') * dfz, alpha, c('RHX1'))
        Fx = Gxa * Fx0
        Byk = c('RBY1') * np.cos(np.arctan(c('RBY2') * (alpha - c('RBY3')))) * c('LYKA')
        Gyk = weight(Byk, c('RCY1') or 1.0, c('REY1') + c('REY2') * dfz, kappa, c('RHY1') + c('RHY2') * dfz)
        DVyk = muy * Fz * (c('RVY1') + c('RVY2') * dfz + c('RVY3') * gamma) * np.cos(np.arctan(c('RVY4') * alpha))
        SVyk = DVyk * np.sin(c('RVY5') * np.arctan(c('RVY6') * kappa)) * c('LVYKA')
        Fy = Gyk * Fy0 + SVyk

        # aligning moment: pneumatic trail x combined lateral force (residual moment omitted)
        SHt = c('QHZ1') + c('QHZ2') * dfz + (c('QHZ3') + c('QHZ4') * dfz) * gamma
        at = alpha + SHt
        Bt = (c('QBZ1') + c('QBZ2') * dfz + c('QBZ3') * dfz ** 2) * (1 + c('QBZ4') * gamma + c('QBZ5') * np.abs(gamma)) * c('LKY') / np.maximum(lmuy, EPS)
        Ct = c('QCZ1') or 1.2
        Dt = Fz * (self.R0 / Fz0) * (c('QDZ1') + c('QDZ2') * dfz) * (1 + c('QDZ3') * gamma + c('QDZ4') * gamma ** 2) * c('LTR')
        Et = np.minimum((c('QEZ1') + c('QEZ2') * dfz + c('QEZ3') * dfz ** 2) * (1 + (c('QEZ4') + c('QEZ5') * gamma) * (2 / math.pi) * np.arctan(Bt * Ct * at)), 1.0)
        trail = Dt * np.cos(Ct * np.arctan(Bt * at - Et * (Bt * at - np.arctan(Bt * at)))) * np.cos(alpha)
        Mz = -trail * Fy
        zero = Fz <= 0
        if np.any(zero):
            Fx = np.where(zero, 0.0, Fx); Fy = np.where(zero, 0.0, Fy); Mz = np.where(zero, 0.0, Mz)
            Fx0 = np.where(zero, 0.0, Fx0); Fy0 = np.where(zero, 0.0, Fy0)
        return Fx, Fy, Mz, Fx0, Fy0

    def rolling_resistance(self, Fz, omega):
        """Rolling-resistance torque on the wheel [N m] (opposes rotation)."""
        q = self.c('QSY1') or 0.01
        return -np.tanh(omega / 0.5) * q * self.R0 * np.maximum(Fz, 0.0)

    def cornering_stiffness(self, Fz):
        """Linear cornering stiffness dFy/dalpha at zero slip [N/rad] (pure slip, zero camber)."""
        c = self.c; Fz0 = self.Fz0
        return c('PKY1') * Fz0 * np.sin(2 * np.arctan(np.asarray(Fz, float) / (c('PKY2') * Fz0))) * c('LFZO') * c('LKY')

    def check_symmetry(self, Fz=None):
        """Fy at +-2 deg and the camber thrust at 1 deg — quick look at the signs of the asymmetric terms."""
        Fz = Fz or self.Fz0
        a = math.radians(2.0)
        fy = self.forces(np.array([Fz, Fz, Fz]), np.zeros(3), np.array([a, -a, 0.0]), np.array([0.0, 0.0, math.radians(1.0)]))[1]
        return {'Fy(+2deg)': float(fy[0]), 'Fy(-2deg)': float(fy[1]), 'Fy(camber +1deg)': float(fy[2])}


def read_tir(path: str) -> MagicFormula52:
    """Read a .tir property file (key = value lines; sections, comments and strings are skipped)."""
    coef = {}
    with open(path, encoding='utf-8', errors='replace') as fh:
        for line in fh:
            line = line.split('$')[0].split('!')[0].strip()
            m = re.match(r'^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([-+0-9.eE]+)\s*$', line)
            if m:
                coef[m.group(1).upper()] = float(m.group(2))
    return MagicFormula52(coef=coef, name=path)
