import math
import numpy as np


def test_pure_slip_basic(params):
    T = params.tire
    Fz = np.full(3, T.Fz0)
    fx, fy, mz, _, _ = T.forces(Fz, np.array([0.0, 0.05, -0.05]), np.zeros(3), np.zeros(3))
    assert abs(fx[0]) < 1e-6 and fx[1] > 0 and fx[2] < 0 and abs(fx[1] + fx[2]) < 1e-6
    a = np.radians(np.linspace(-20, 20, 801))
    fy = T.forces(np.full(a.size, T.Fz0), np.zeros(a.size), a, np.zeros(a.size))[1]
    assert np.allclose(fy, -fy[::-1], atol=1e-6)                       # symmetric coefficients -> odd function
    assert abs(fy.max() / T.Fz0 - T.c('PDY1')) < 1e-3                  # peak friction = PDY1 at nominal load
    slope = (fy[401] - fy[399]) / (a[401] - a[399])
    assert abs(slope / T.cornering_stiffness(T.Fz0) - 1) < 0.01        # small-slip slope = cornering stiffness


def test_load_sensitivity(params):
    T = params.tire
    a = np.radians(np.linspace(0, 20, 400))
    mus = []
    for Fz in (2000.0, 4000.0, 6000.0):
        fy = T.forces(np.full(a.size, Fz), np.zeros(a.size), a, np.zeros(a.size))[1]
        mus.append(fy.max() / Fz)
    assert mus[0] > mus[1] > mus[2]


def test_combined_slip_reduces_forces(params):
    T = params.tire
    Fz = np.full(2, T.Fz0)
    fy = T.forces(Fz, np.array([0.0, 0.08]), np.radians([5.0, 5.0]), np.zeros(2))[1]
    fx = T.forces(Fz, np.array([0.08, 0.08]), np.radians([0.0, 5.0]), np.zeros(2))[0]
    assert fy[1] < fy[0] and fx[1] < fx[0]
    # stays inside a friction circle of radius ~ peak force
    k = np.linspace(-0.3, 0.3, 61); al = np.radians(np.linspace(-15, 15, 61))
    K, A = np.meshgrid(k, al)
    fx, fy = T.forces(np.full(K.size, T.Fz0), K.ravel(), A.ravel(), np.zeros(K.size))[:2]
    assert np.max(np.hypot(fx, fy)) < 1.25 * T.c('PDX1') * T.Fz0


def test_unloaded_tyre_has_no_force(params):
    fx, fy, mz, _, _ = params.tire.forces(np.zeros(1), np.array([0.1]), np.array([0.1]), np.zeros(1))
    assert fx[0] == 0 and fy[0] == 0 and mz[0] == 0


def test_camber_thrust_direction(params):
    fy = params.tire.forces(np.full(1, 4000.0), np.zeros(1), np.zeros(1), np.radians([2.0]))[1]
    assert fy[0] > 0          # lean towards +y -> thrust towards +y (package convention)
