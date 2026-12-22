"""PC tool: importers, design files and the `evinv` command (python -m pytest tests -q)."""
import csv, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import numpy as np
import pytest
from evinv import importers
from evinv.mission import load_json, motor_demand
from evinv.project import DATA
from evinv import cli

VEH = load_json(os.path.join(DATA, 'vehicle_model3_estimated.json'))


def test_csv_motor_torque_roundtrip(tmp_path):
    t = np.arange(0, 10, 0.1); kmh = 3.6 * 2 * t; T = 150 * np.sin(t)
    f = tmp_path / 'log.csv'
    with open(f, 'w', newline='') as fh:
        w = csv.writer(fh, delimiter=';'); w.writerow(['Time', 'Speed', 'TqMot'])
        for row in zip(t, kmh, T): w.writerow(row)
    m = importers.from_csv(str(f), VEH, {'t': 'Time', 'v': 'Speed', 'motor_torque': 'TqMot'}, {'v': 'km/h'})
    Tb, wm = motor_demand(m, VEH)
    assert np.allclose(Tb, T, atol=1e-9) and np.allclose(m['v'], 2 * t)


def test_mdf_import(tmp_path):
    asammdf = pytest.importorskip('asammdf')
    from asammdf import MDF, Signal
    t = np.arange(0, 5, 0.02)
    mdf = MDF(version='4.10')
    mdf.append([Signal(np.full(t.size, 72.0), t, name='VehicleSpeed', unit='km/h'), Signal(100 + 0 * t, t, name='EM_Tq', unit='Nm')])
    f = str(tmp_path / 'log.mf4'); mdf.save(f, overwrite=True); mdf.close()
    m = importers.from_mdf(f, VEH, {'v': 'VehicleSpeed', 'motor_torque': 'EM_Tq'}, {'v': 'km/h'}, dt=0.05)
    assert m['v'][5] == pytest.approx(20.0) and m['wheel_force'][5] == pytest.approx(100 * VEH['gear_ratio'] * VEH['gear_efficiency'] / VEH['wheel_radius'])


def test_vdyn_bridge_caps_braking_at_regen_limit(tmp_path):
    f = tmp_path / 'vd.csv'
    with open(f, 'w', newline='') as fh:
        w = csv.writer(fh); w.writerow(['t', 'u', 'Fx_FL', 'Fx_FR', 'Fx_RL', 'Fx_RR'])
        for k in range(200): w.writerow([k * 0.01, 25.0, -3000, -3000, 1500 if k < 100 else -5000, 1500 if k < 100 else -5000])
    m = importers.from_vdyn(str(f), VEH, dt=0.01)
    assert m['wheel_force'][10] == pytest.approx(3000)
    assert m['wheel_force'][-1] == pytest.approx(-min(VEH['regen']['force_max'], VEH['regen']['power_max'] / 25.0))


def _project(tmp_path, extra=''):
    p = tmp_path / 'design.yaml'
    p.write_text("name: test\nf_sw: 10000\ncoolant_temp: 65\noverride: {motor.I_max_peak: 780}\n"
                 "missions:\n  - hill_hold: {grade: 0.2, duration: 3}\ncompare:\n  - {name: IGBT, device: igbt_representative.json}\n" + extra, encoding='utf-8')
    return str(p)


def test_cli_run_writes_report(tmp_path):
    p = _project(tmp_path); out = str(tmp_path / 'out')
    assert cli.main(['run', p, '-o', out]) == 0
    rows = json.load(open(os.path.join(out, 'summary.json'), encoding='utf-8'))['rows']
    assert [r['design'] for r in rows] == ['test', 'IGBT'] and rows[1]['Tj_hottest_peak'] > rows[0]['Tj_hottest_peak']
    assert os.path.exists(os.path.join(out, 'report.html')) and len(os.listdir(os.path.join(out, 'timeseries'))) == 2


def test_override_rejects_unknown_key(tmp_path):
    from evinv.project import load_config, design_from
    p = tmp_path / 'bad.yaml'; p.write_text("override: {motor.I_max: 800}\n", encoding='utf-8')
    with pytest.raises(KeyError):
        design_from(load_config(str(p)))


def test_cli_sweep_and_init(tmp_path):
    p = _project(tmp_path); out = str(tmp_path / 'sw')
    assert cli.main(['sweep', p, '--set', 'f_sw=5000,20000', '--set', 'device.Tj_max=150', '-o', out]) == 0
    rows = list(csv.DictReader(open(os.path.join(out, 'sweep.csv'), encoding='utf-8-sig')))
    assert len(rows) == 2 and float(rows[1]['inverter_loss_Wh']) > float(rows[0]['inverter_loss_Wh'])
    assert cli.main(['init', str(tmp_path / 'proj')]) == 0 and os.path.exists(tmp_path / 'proj' / 'design.yaml')
