import math
import numpy as np
import pytest

from vdyn import Vehicle, simulate, G, manoeuvres as M, analysis as A


def test_static_equilibrium(params):
    veh = Vehicle(params)
    res = simulate(veh, lambda t, x, o: dict(throttle=0.12), 2.0, speed=15.0, dt=1e-3)
    Fz = res.out('Fz')[-1]
    assert abs(Fz.sum() / (params.m * G) - 1) < 0.01
    static = params.static_tyre_loads()
    assert np.allclose(Fz, static, rtol=0.03)
    assert abs(res.state('phi')[-1]) < 1e-4


@pytest.fixture(scope='module')
def ramp(params):
    return M.ramp_steer(params, speed_kmh=80, rate_deg_s=6.0, t_end=14.0, dt=1e-3)


def test_roll_gradient_matches_analytic(params, ramp):
    g = A.gradients(ramp, params, ay_max=4.0)
    ref = A.analytic_roll_gradient(params)
    assert g['roll_deg_per_g'] == pytest.approx(ref, rel=0.15)
    assert g['understeer_deg_per_g'] > 0          # this set-up understeers


def test_lateral_load_transfer_matches_analytic(params, ramp):
    ay = ramp.out('ay'); Fz = ramp.out('Fz')
    i = int(np.argmin(np.abs(ay - 4.0)))
    dFf_ref, dFr_ref = A.analytic_lateral_load_transfer(params, ay[i])
    # left turn: right wheels (FR, RR) are the outer ones
    dFf = (Fz[i, 1] - Fz[i, 0]) / 2; dFr = (Fz[i, 3] - Fz[i, 2]) / 2
    assert dFf == pytest.approx(dFf_ref, rel=0.15)
    assert dFr == pytest.approx(dFr_ref, rel=0.15)


def test_linear_range_close_to_single_track(params):
    v = 60 / 3.6
    res = M.step_steer(params, speed_kmh=60, sw_deg=10.0, t_end=4.0, dt=1e-3)
    r_ss = np.mean(res.state('r')[-50:])
    delta = math.radians(10.0) / params.raw['steering']['ratio']
    ref = A.linear_bicycle_yaw_gain(params, v) * delta
    # the full model adds load transfer, camber thrust, compliance and toe: expect agreement within ~20 %
    assert r_ss == pytest.approx(ref, rel=0.20)


def test_left_right_symmetry(params):
    a = M.step_steer(params, speed_kmh=80, sw_deg=30.0, t_end=3.0, dt=1e-3)
    b = M.step_steer(params, speed_kmh=80, sw_deg=-30.0, t_end=3.0, dt=1e-3)
    assert np.allclose(a.state('r'), -b.state('r'), atol=2e-3 * np.max(np.abs(a.state('r'))) + 1e-6)


def test_time_step_convergence(params):
    a = M.step_steer(params, speed_kmh=80, sw_deg=40.0, t_end=2.5, dt=1e-3)
    b = M.step_steer(params, speed_kmh=80, sw_deg=40.0, t_end=2.5, dt=5e-4)
    ta, tb = a.t, b.t
    rb = np.interp(ta, tb, b.state('r'))
    assert np.max(np.abs(a.state('r') - rb)) < 0.01 * np.max(np.abs(rb))


def test_straight_braking(params):
    res = M.straight_braking(params, speed_kmh=100, dt=1e-3)
    u = res.state('u'); t = res.t
    assert u[-1] < 2.0                                 # stopped
    ax = res.out('ax')
    mean_decel = -np.mean(ax[(t > 1.0) & (u > 5)]) / G
    assert 0.9 < mean_decel < 1.3                      # tyre-limited, ABS working
    assert np.min(res.out('kappa')) > -0.35            # no locked wheels
