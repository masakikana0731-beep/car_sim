"""vdyn（research/vdyn、14自由度＋MF5.2）で照合用の4試験を走らせ、時系列を JSON に保存する。
使い方: python validation/run_vdyn.py <research フォルダ> [出力 JSON]
  例: python validation/run_vdyn.py ../cars_ccr-2f401f9d-dtbkqn/cars/research validation/out/vdyn.json
試験は vdyn の標準手順（manoeuvres.py）そのまま：定常円旋回（ISO 4138 定速法 80km/h、ハンドル 4°/s）、
ステップ操舵（80km/h・ハンドル40°）、ダブルレーンチェンジ（ISO 3888-2 風、60km/h）、直進制動（100km/h・ペダル1.0）。"""
import json, math, os, sys, time
import numpy as np

root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else '.')
out_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), 'out', 'vdyn.json')
sys.path.insert(0, root)
from vdyn import VehicleParams, manoeuvres as M, analysis as A  # noqa: E402
from vdyn.vehicle import IDX  # noqa: E402

P = VehicleParams.load(os.path.join(root, 'data', 'gr86_estimated.json'))

def pack(res, every=1):
    g = lambda a: [round(float(x), 6) for x in np.asarray(a)[::every]]
    Fz = res.out('Fz')[::every]
    return dict(t=g(res.t), sw=g(res.inp('steer')), thr=g(res.inp('throttle')), brk=g(res.inp('brake')),
                u=g(res.state('u')), v=g(res.state('v')), r=g(res.state('r')), ay=g(res.out('ay')), ax=g(res.out('ax')),
                phi=g(res.state('phi')), theta=g(res.state('theta')), X=g(res.state('X')), Y=g(res.state('Y')),
                Fz=[[round(float(f), 1) for f in row] for row in Fz])

out = dict(vehicle=P.raw.get('name'), steer_ratio=P.raw['steering']['ratio'], brake_torque=P.raw['brakes']['max_torque_total'],
           tyre_radius=0.318, tests={})
t0 = time.time()
r = M.ramp_steer(P, speed_kmh=80, rate_deg_s=4.0, t_end=40.0, ay_stop=0.95 * 9.81, dt=1e-3)
out['tests']['ramp'] = dict(speed_kmh=80, rate_deg_s=4.0, data=pack(r, 5), metrics=A.gradients(r, P)); print('ramp', time.time() - t0)
r = M.step_steer(P, speed_kmh=80, sw_deg=40); out['tests']['step'] = dict(speed_kmh=80, sw_deg=40, data=pack(r, 1), metrics=A.step_metrics(r)); print('step', time.time() - t0)
r = M.double_lane_change(P, speed_kmh=60); out['tests']['dlc'] = dict(speed_kmh=60, data=pack(r, 1)); print('dlc', time.time() - t0)
r = M.straight_braking(P, speed_kmh=100); out['tests']['brake'] = dict(speed_kmh=100, data=pack(r, 1)); print('brake', time.time() - t0)
os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
json.dump(out, open(out_path, 'w'))
print('saved', out_path)
