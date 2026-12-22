"""Mission simulation: vehicle demand -> battery voltage -> motor dq operating point -> device losses at the
current junction temperature -> thermal networks -> junction temperature (average and peak within the electrical
period) -> energy, efficiency and lifetime consumption."""
from __future__ import annotations

import os

import numpy as np

from .devices import Device
from .lifetime import damage
from . import capacitor as capmod
from .mission import load_json, motor_demand
from .motor import IPMSM
from .thermal import Foster, ripple_peak

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(HERE, 'data')


class Design:
    """Everything that describes one inverter/motor/vehicle design point."""
    def __init__(self, vehicle='vehicle_model3_estimated.json', motor='motor_ipm_estimated.json',
                 device='sic_mosfet_representative.json', f_sw=10000.0, coolant_temp=65.0, label=None,
                 capacitor='dclink_capacitor_representative.json'):
        self.vehicle = load_json(os.path.join(DATA, vehicle)) if isinstance(vehicle, str) else vehicle
        self.motor = IPMSM(load_json(os.path.join(DATA, motor)) if isinstance(motor, str) else motor)
        dp = load_json(os.path.join(DATA, device)) if isinstance(device, str) else device
        self.device = Device(dp)
        self.f_sw = f_sw; self.coolant = coolant_temp
        self.capacitor = load_json(os.path.join(DATA, capacitor)) if isinstance(capacitor, str) else capacitor
        self.label = label or f"{dp['name']}, {f_sw / 1000:.0f} kHz, coolant {coolant_temp:.0f} °C"

    def battery_ocv(self, soc):
        b = self.vehicle['battery']; tab = np.array(b['ocv_soc'])
        return b['ocv_nominal'] * np.interp(soc, tab[:, 0], tab[:, 1])


def run(design: Design, mission, record_ripple=True):
    d = design; dev = d.device; p = dev.p
    t = mission['t']; dt = np.diff(t, prepend=t[0] - (t[1] - t[0]))
    T, wm = motor_demand(mission, d.vehicle)
    n = t.size
    igbt = dev.kind == 'igbt'
    # thermal networks of one switch position (top); the bottom position is the mirror image (same average)
    zjc_s = Foster(**p['zth_jc_switch']); zch = Foster(**p['zth_ch'])
    zjc_d = Foster(**p['zth_jc_diode']) if igbt else None
    bat = d.vehicle['battery']; soc = bat['soc_start']; cap_J = bat['capacity_kWh'] * 3.6e6
    Tj_s = d.coolant; Tj_d = d.coolant; Pdc_prev = 0.0
    keys = ['Vdc', 'I', 'M', 'pf', 'fe', 'P_mech', 'P_ac', 'P_dc', 'P_inv', 'P_cond', 'P_sw', 'P_motor', 'Tj_s', 'Tj_s_peak', 'Tj_d', 'Tj_d_peak', 'T_case', 'feasible', 'soc', 'cap_i2', 'cap_qpp']
    out = {k: np.zeros(n) for k in keys}
    for k in range(n):
        ocv = d.battery_ocv(soc); R = bat['R_internal']
        disc = max(ocv ** 2 - 4 * R * Pdc_prev, 0.25 * ocv ** 2)
        Ib = (ocv - np.sqrt(disc)) / (2 * R)
        Vdc = ocv - R * Ib
        op = d.motor.operating_points(np.array([T[k]]), np.array([wm[k]]), np.array([Vdc]), n_id=300)
        I, M, phi, fe = op['I'][0], min(op['M'][0], 1.15), op['phi'][0], op['fe'][0]
        w = dev.waveforms(np.array([I]), np.array([M]), np.array([phi]), np.array([Vdc]), d.f_sw, np.array([Tj_s]), np.array([Tj_d]) if igbt else None)
        ps = w['sw'].mean(); pdd = w['d'].mean() if igbt else 0.0
        P_inv = 6 * (ps + pdd)           # 3 legs x 2 positions; each position sees the same average
        # thermal step (average losses)
        Tc = d.coolant + zch.step(ps + pdd, dt[k])
        Tj_s = Tc + zjc_s.step(ps, dt[k])
        if igbt: Tj_d = Tc + zjc_d.step(pdd, dt[k])
        pk_s = Tj_s; pk_d = Tj_d
        if record_ripple:
            pk_s = Tj_s + ripple_peak(w['sw'], np.array([fe]), [zjc_s, zch])[0]
            if igbt: pk_d = Tj_d + ripple_peak(w['d'], np.array([fe]), [zjc_d, zch])[0]
        ci2, cq = capmod.ripple(I, M, phi)
        P_mech = T[k] * wm[k]
        P_ac = op['P_ac'][0]
        P_dc = P_ac + P_inv
        Pdc_prev = P_dc
        soc -= P_dc * dt[k] / cap_J
        for key, val in (('Vdc', Vdc), ('I', I), ('M', M), ('pf', np.cos(phi)), ('fe', fe), ('P_mech', P_mech), ('P_ac', P_ac),
                         ('P_dc', P_dc), ('P_inv', P_inv), ('P_cond', 6 * w['cond'].mean()), ('P_sw', 6 * w['switching'].mean()),
                         ('P_motor', P_ac - P_mech), ('Tj_s', Tj_s), ('Tj_s_peak', pk_s), ('Tj_d', Tj_d), ('Tj_d_peak', pk_d),
                         ('T_case', Tc), ('feasible', float(op['feasible'][0])), ('soc', soc), ('cap_i2', ci2), ('cap_qpp', cq)):
            out[key][k] = val
    out['t'] = t; out['T'] = T; out['wm'] = wm; out['v'] = mission['v']
    return out


def summarise(res, design, I_bond=10.0):
    t = res['t']; dt = np.diff(t, prepend=t[0])
    E = lambda P: float(np.sum(P * dt)) / 3.6e6 * 1000      # Wh
    motoring = res['P_ac'] > 0
    E_ac_m = E(np.where(motoring, res['P_ac'], 0)); E_inv_m = E(np.where(motoring, res['P_inv'], 0))
    E_ac_r = -E(np.where(~motoring, res['P_ac'], 0)); E_inv_r = E(np.where(~motoring, res['P_inv'], 0))
    hot = 'Tj_d_peak' if design.device.kind == 'igbt' and res['Tj_d_peak'].max() > res['Tj_s_peak'].max() else 'Tj_s_peak'
    dmg_s, cyc_s = damage(res['Tj_s'], t, I_bond=I_bond)
    out = dict(
        duration_s=round(float(t[-1] - t[0]), 1),
        energy_battery_Wh=round(E(res['P_dc']), 1),
        inverter_loss_Wh=round(E(res['P_inv']), 1),
        inverter_eff_motoring=round(E_ac_m / max(E_ac_m + E_inv_m, 1e-9), 4),
        inverter_eff_regen=round((E_ac_r - E_inv_r) / max(E_ac_r, 1e-9), 4) if E_ac_r > 0.1 else None,
        share_conduction=round(E(res['P_cond']) / max(E(res['P_inv']), 1e-9), 3),
        peak_phase_current_A=round(float(res['I'].max()), 1),
        peak_inverter_loss_kW=round(float(res['P_inv'].max()) / 1000, 2),
        Tj_switch_max_avg=round(float(res['Tj_s'].max()), 1),
        Tj_switch_max_peak=round(float(res['Tj_s_peak'].max()), 1),
        Tj_hottest_die=hot.replace('_peak', ''),
        Tj_hottest_peak=round(float(res[hot].max()), 1),
        Tj_margin_to_max=round(design.device.p['Tj_max'] - float(res[hot].max()), 1),
        thermal_cycles_over_2K=len([c for c in cyc_s if c[0] >= 2]),
        damage_per_run_switch=dmg_s,
        infeasible_fraction=round(1 - float(res['feasible'].mean()), 4))
    cap = capmod.evaluate(t, res['cap_i2'], res['cap_qpp'], res['Vdc'], design.capacitor, design.f_sw, design.coolant)
    out.update({'cap_' + k: v for k, v in cap.items()})
    if design.device.kind == 'igbt':
        out['Tj_diode_max_peak'] = round(float(res['Tj_d_peak'].max()), 1)
        out['damage_per_run_diode'] = damage(res['Tj_d'], t, I_bond=I_bond)[0]
    return out
