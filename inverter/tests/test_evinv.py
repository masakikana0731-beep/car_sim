"""Sanity and analytic checks for evinv (run: python -m pytest tests -q)."""
import os, sys, copy
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import numpy as np
import pytest
from evinv import Design, run, hill_hold
from evinv.devices import Device
from evinv.thermal import Foster, ripple_peak
from evinv.lifetime import rainflow, cycles_to_failure, damage
from evinv.mission import load_json, smooth

DATA = os.path.join(os.path.dirname(__file__), '..', 'data')


def test_foster_steady_state_and_dc_impedance():
    z = Foster(r=[0.01, 0.03, 0.04], tau=[0.001, 0.05, 2.0])
    for _ in range(5000): T = z.step(100.0, 0.01)
    assert T == pytest.approx(100.0 * 0.08, rel=1e-6)
    assert abs(z.Z(1e-9)) == pytest.approx(0.08, rel=1e-6)
    assert abs(z.Z(1e4)) < 0.01                          # high frequencies are filtered


def test_foster_step_is_exact_for_one_cell():
    z = Foster(r=[0.1], tau=[1.0]); T = z.step(10.0, 0.5)
    assert T == pytest.approx(1.0 * (1 - np.exp(-0.5)), rel=1e-12)


def test_motor_hits_requested_torque_within_limits():
    d = Design()
    m = d.motor; T = np.array([50.0, 200.0, 350.0, -100.0, 120.0]); rpm = np.array([1000, 3000, 4000, 8000, 12000])
    op = m.operating_points(T, rpm * 2 * np.pi / 60, np.full(5, 360.0))
    Tcalc = 1.5 * m.pp * (m.psi * op['iq'] + (m.Ld - m.Lq) * op['id'] * op['iq'])
    assert op['feasible'].all()
    assert np.allclose(Tcalc, T, rtol=1e-9)
    assert (op['V'] <= 0.95 * 360 / np.sqrt(3) + 1e-9).all() and (op['I'] <= m.Imax + 1e-9).all()


def test_mtpa_uses_negative_id_for_reluctance_torque():
    d = Design(); m = d.motor
    op = m.operating_points(np.array([300.0]), np.array([100.0]), np.array([360.0]))
    assert op['id'][0] < -10.0                           # Lq > Ld: MTPA needs negative id


def test_sic_conduction_loss_matches_analytic_average():
    p = load_json(os.path.join(DATA, 'sic_mosfet_representative.json')); p = copy.deepcopy(p); p['t_dead'] = 0.0
    dev = Device(p); Ihat = 500.0
    w = dev.waveforms(np.array([Ihat]), np.array([0.8]), np.array([0.3]), np.array([400.0]), 10000, np.array([25.0]), n=720)
    Rds = p['Rds_on']['val'][0]                          # [ohm] at 25 degC
    # mean of R i^2 d over a period with i = I sin(th), d = (1 + M sin(th+phi))/2  ->  R I^2 / 4
    assert w['cond'].mean() == pytest.approx(Rds * Ihat ** 2 / 4, rel=1e-3)


def test_switching_energy_scales_with_current_and_voltage():
    dev = Device(load_json(os.path.join(DATA, 'igbt_representative.json')))
    e1 = dev.esw('off', 400.0, 400.0, 150.0); e2 = dev.esw('off', 800.0, 400.0, 150.0); e3 = dev.esw('off', 400.0, 800.0, 150.0)
    assert e1 == pytest.approx(0.025); assert e2 / e1 == pytest.approx(2 ** 0.9); assert e3 / e1 == pytest.approx(2 ** 1.3)


def test_ripple_vanishes_at_high_frequency_and_grows_at_low():
    zl = [Foster(r=[0.02, 0.06], tau=[0.005, 0.3])]
    th = np.linspace(0, 2 * np.pi, 72, endpoint=False)
    p = (100 * np.maximum(np.sin(th), 0) ** 2)[None, :]
    lo = ripple_peak(np.repeat(p, 1, 0), np.array([0.5]), zl)[0]; hi = ripple_peak(p, np.array([2000.0]), zl)[0]
    st = ripple_peak(p, np.array([0.0]), zl)[0]
    assert hi < 0.05 * lo and lo < st <= (p.max() - p.mean()) * 0.08 + 1e-9


def test_rainflow_simple_sequences():
    cyc = rainflow([0, 10, 0, 10, 0])
    assert sum(c[2] for c in cyc if abs(c[0] - 10) < 1e-12) == pytest.approx(2.0)
    cyc = rainflow([0, 5, 1, 8, 0])                       # one small closed cycle (5 -> 1) inside a big one
    assert any(abs(c[0] - 4) < 1e-12 and c[2] == 1.0 for c in cyc)


def test_lifetime_monotonic():
    n = cycles_to_failure(np.array([20.0, 40.0, 80.0]), np.array([60.0, 60.0, 60.0]), np.array([2.0, 2.0, 2.0]))
    assert n[0] > n[1] > n[2]
    hot = cycles_to_failure(40.0, 100.0, 2.0); cold = cycles_to_failure(40.0, 40.0, 2.0)
    assert hot < cold


def test_smooth_preserves_constant_and_mean():
    t = np.arange(0, 10, 0.01); x = np.where((t // 0.05) % 2 == 0, 1000.0, -1000.0)
    m = smooth({'t': t, 'wheel_force': x}, 0.2)
    assert np.abs(m['wheel_force'][200:]).max() < 300 and abs(m['wheel_force'].mean() - x.mean()) < 50


def test_hill_hold_steady_state_and_energy_balance():
    d = Design()
    mis = hill_hold(d.vehicle, 0.30, duration=30.0, dt=0.05)
    r = run(d, mis)
    p = d.device.p; Rth = sum(p['zth_jc_switch']['r']) + sum(p['zth_ch']['r'])
    assert r['Tj_s'][-1] == pytest.approx(d.coolant + r['P_inv'][-1] / 6 * Rth, abs=0.5)
    assert np.allclose(r['P_dc'], r['P_ac'] + r['P_inv'])
    assert (r['Tj_s_peak'] >= r['Tj_s'] - 1e-9).all() and r['Tj_s_peak'][-1] > r['Tj_s'][-1] + 5   # 0 rpm: one phase carries the peak


def test_wltc_trace_and_road_load():
    from evinv.cycles import wltc, from_speed
    d = Design(); v = d.vehicle
    m = wltc(v)
    assert m['distance'][-1] / 1000 == pytest.approx(23.27, abs=0.05)          # WLTC class 3b total distance
    assert m['v'].max() * 3.6 == pytest.approx(131.3, abs=0.2)
    # constant speed on the level: wheel force = rolling + aero
    c = from_speed([0, 100], [25.0, 25.0], v, 0.0, dt=0.1, tau=0)
    rl = v['road_load']
    assert c['wheel_force'][50] == pytest.approx(rl['crr'] * v['mass'] * 9.81 + rl['half_rho_CdA'] * 25.0 ** 2, rel=1e-6)
    # hard braking is limited to the regen capability (the rest goes to the friction brakes)
    b = from_speed([0, 5], [30.0, 0.0], v, 0.0, dt=0.05, tau=0)
    assert b['wheel_force'].min() >= -v['regen']['force_max'] - 1e-6


def test_dclink_ripple_matches_kolar_formula():
    from evinv.capacitor import ripple, kolar_rms_ratio
    for M, phi in ((0.3, 0.0), (0.6, 0.0), (0.9, 0.5), (1.0, 0.2), (0.5, 1.2)):
        i2, _ = ripple(100.0 * np.sqrt(2), M, phi)          # 100 A rms phase current
        assert np.sqrt(i2) / 100.0 == pytest.approx(kolar_rms_ratio(M, phi), rel=0.03)
    assert kolar_rms_ratio(0.6, 0.0) == pytest.approx(0.65, abs=0.01)   # commonly quoted maximum at unity power factor


def test_capacitor_thermal_steady_state():
    from evinv.capacitor import evaluate
    cap = load_json(os.path.join(DATA, 'dclink_capacitor_representative.json'))
    t = np.arange(0, 3600, 0.1); i2 = np.full(t.size, 100.0 ** 2)
    r = evaluate(t, i2, np.zeros(t.size), np.full(t.size, 360.0), cap, 10000.0, 60.0)
    esr = cap['R_s'] + cap['tan_delta'] / (2 * np.pi * 1e4 * cap['C'])
    assert r['P_mean'] == pytest.approx(1e4 * esr, rel=1e-3)
    assert r['T_hs_max'] == pytest.approx(60 + cap['dT_ambient'] + r['P_mean'] * cap['Rth'], abs=0.05)
