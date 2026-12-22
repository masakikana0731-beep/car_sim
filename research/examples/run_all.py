"""Run the standard tests on the GR86 (estimated) set-up and write plots + a summary to research/out/.

    python examples/run_all.py            # all tests (a few minutes)
    python examples/run_all.py --quick    # shorter runs
"""
import json, math, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from vdyn import VehicleParams, G, manoeuvres as M, analysis as A

HERE = os.path.dirname(__file__)
OUT = os.path.join(HERE, '..', 'out'); os.makedirs(OUT, exist_ok=True)
P = VehicleParams.load(os.path.join(HERE, '..', 'data', 'gr86_estimated.json'))
quick = '--quick' in sys.argv
dt = 1e-3
summary = {'vehicle': P.raw['name'], 'tyre': os.path.basename(P.tire.name), 'note': 'Estimated parameters and a representative (not measured) tyre: results show model behaviour, not the real car.'}
plt.rcParams.update({'figure.dpi': 110, 'axes.grid': True, 'grid.alpha': 0.3})
W = ['FL', 'FR', 'RL', 'RR']

def save(fig, name):
    fig.tight_layout(); fig.savefig(os.path.join(OUT, name)); plt.close(fig)

t0 = time.time()
# 1 ramp steer: understeer / roll / sideslip gradients and the limit
r = M.ramp_steer(P, speed_kmh=80, rate_deg_s=4.0 if not quick else 8.0, t_end=60 if not quick else 25, dt=dt)
g = A.gradients(r, P); summary['ramp_steer_80kmh'] = {**{k: round(v, 3) for k, v in g.items()},
    'roll_gradient_analytic_deg_per_g': round(A.analytic_roll_gradient(P), 3)}
ay = r.out('ay') / G
fig, ax = plt.subplots(2, 2, figsize=(10, 7))
ax[0, 0].plot(ay, np.degrees(r.inp('steer'))); ax[0, 0].set(xlabel='ay [g]', ylabel='steering wheel [deg]', title='Ramp steer 80 km/h')
ax[0, 1].plot(ay, np.degrees(r.state('phi'))); ax[0, 1].set(xlabel='ay [g]', ylabel='roll [deg]', title='Roll')
ax[1, 0].plot(ay, np.degrees(np.arctan2(r.state('v'), r.state('u')))); ax[1, 0].set(xlabel='ay [g]', ylabel='sideslip [deg]', title='Body sideslip')
Fz = r.out('Fz')
for k in range(4): ax[1, 1].plot(ay, Fz[:, k], label=W[k])
ax[1, 1].set(xlabel='ay [g]', ylabel='Fz [N]', title='Tyre loads'); ax[1, 1].legend()
save(fig, '01_ramp_steer.png')

# 2 step steer
s = M.step_steer(P, speed_kmh=80, sw_deg=40.0, t_end=5.0, dt=dt)
summary['step_steer_80kmh_40deg'] = {k: round(v, 4) for k, v in A.step_metrics(s).items()}
fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
ax[0].plot(s.t, np.degrees(s.state('r'))); ax[0].set(xlabel='t [s]', ylabel='yaw rate [deg/s]', title='Step steer 80 km/h, 40 deg')
ax[1].plot(s.t, s.out('ay') / G); ax[1].set(xlabel='t [s]', ylabel='ay [g]')
save(fig, '02_step_steer.png')

# 3 sine with dwell (no stability control in this model)
sw = M.sine_with_dwell(P, speed_kmh=80, amp_deg=180.0, t_end=6.0, dt=dt)
t = sw.t; rr = sw.state('r'); tend = 1.0 + 1 / 0.7 + 0.5
peak = np.max(np.abs(rr[(t > 1.0) & (t < tend)]))
def at(tt): return abs(np.interp(tt, t, rr))
summary['sine_with_dwell_80kmh_180deg'] = {'yaw_ratio_1.0s': round(at(tend + 1.0) / peak, 3), 'yaw_ratio_1.75s': round(at(tend + 1.75) / peak, 3),
    'criteria_note': 'FMVSS 126 / UN R140 require <=0.35 and <=0.20 (with ESC; this model has none)'}
fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
ax[0].plot(t, np.degrees(sw.inp('steer'))); ax[0].set(xlabel='t [s]', ylabel='steering wheel [deg]', title='Sine with dwell 80 km/h')
ax[1].plot(t, np.degrees(rr)); ax[1].set(xlabel='t [s]', ylabel='yaw rate [deg/s]')
save(fig, '03_sine_with_dwell.png')

# 4 straight braking
b = M.straight_braking(P, speed_kmh=100, dt=dt)
X = b.state('X'); u = b.state('u'); i0 = int(np.argmax(b.inp('brake') > 0))
summary['straight_braking_100kmh'] = {'stopping_distance_m': round(X[-1] - X[i0], 2), 'mean_decel_g': round(-np.mean(b.out('ax')[i0:][u[i0:] > 5]) / G, 3),
    'max_pitch_deg': round(math.degrees(b.state('theta').max()), 2)}
fig, ax = plt.subplots(1, 3, figsize=(12, 3.6))
ax[0].plot(b.t, u * 3.6); ax[0].set(xlabel='t [s]', ylabel='speed [km/h]', title='Straight braking (ABS)')
for k in range(4): ax[1].plot(b.t, b.out('kappa')[:, k], label=W[k])
ax[1].set(xlabel='t [s]', ylabel='slip ratio'); ax[1].legend()
for k in range(4): ax[2].plot(b.t, b.out('Fz')[:, k], label=W[k])
ax[2].set(xlabel='t [s]', ylabel='Fz [N]'); ax[2].legend()
save(fig, '04_braking.png')

# 5 braking in a turn
bt = M.braking_in_turn(P, radius=100, ay=5.0, decel_pedal=0.45, dt=dt)
tb = bt.t; rr = bt.state('r'); i8 = int(np.argmax(tb >= 8.0))
summary['braking_in_turn_R100_5ms2'] = {'yaw_rate_before_deg_s': round(math.degrees(rr[i8 - 1]), 2), 'yaw_rate_1s_after_deg_s': round(math.degrees(np.interp(9.0, tb, rr)), 2)}
fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
ax[0].plot(bt.state('X'), bt.state('Y')); ax[0].set(xlabel='X [m]', ylabel='Y [m]', title='Braking in a turn: path'); ax[0].axis('equal')
ax[1].plot(tb, np.degrees(rr)); ax[1].axvline(8.0, color='k', lw=0.8); ax[1].set(xlabel='t [s]', ylabel='yaw rate [deg/s]')
save(fig, '05_braking_in_turn.png')

# 6 double lane change
dl = M.double_lane_change(P, speed_kmh=70, dt=dt)
fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
ax[0].plot(dl.state('X'), dl.state('Y')); ax[0].set(xlabel='X [m]', ylabel='Y [m]', title='Double lane change 70 km/h')
ax[1].plot(dl.t, np.degrees(dl.state('phi')), label='roll'); ax[1].plot(dl.t, np.degrees(np.arctan2(dl.state('v'), dl.state('u'))), label='sideslip'); ax[1].legend(); ax[1].set(xlabel='t [s]', ylabel='[deg]')
save(fig, '06_double_lane_change.png')
summary['double_lane_change_70kmh'] = {'max_ay_g': round(np.max(np.abs(dl.out('ay'))) / G, 3), 'max_roll_deg': round(np.max(np.abs(np.degrees(dl.state('phi')))), 2)}

# 7 ride on an ISO 8608 class C road
rd = M.rough_road(P, speed_kmh=80, road_class='C', duration=6.0 if not quick else 3.0, dt=dt)
m = rd.t > 1.0
az = rd.out('az_body')[m]
Fzr = rd.out('Fz')[m]
summary['rough_road_classC_80kmh'] = {'body_vertical_accel_rms_ms2': round(A.rms(az), 3),
    'dynamic_load_coefficient': [round(A.rms(Fzr[:, k]) / np.mean(Fzr[:, k]), 3) for k in range(4)]}
fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
ax[0].plot(rd.t[m], az); ax[0].set(xlabel='t [s]', ylabel='body vertical accel [m/s2]', title='ISO 8608 class C, 80 km/h')
for k in range(4): ax[1].plot(rd.t[m], Fzr[:, k], label=W[k], lw=0.8)
ax[1].set(xlabel='t [s]', ylabel='Fz [N]'); ax[1].legend()
save(fig, '07_rough_road.png')

# 8 parameter study: front anti-roll bar vs understeer and roll gradient
study = []
for karb in ([0, 12000, 24000] if not quick else [0, 24000]):
    Pk = P.with_changes(**{'suspension.arb_wheel_rate_front': karb})
    rk = M.ramp_steer(Pk, speed_kmh=80, rate_deg_s=8.0, t_end=14.0, ay_stop=5.0, dt=dt)
    gk = A.gradients(rk, Pk)
    study.append({'arb_front_wheel_rate_N_per_m': karb, 'understeer_deg_per_g': round(gk['understeer_deg_per_g'], 3), 'roll_deg_per_g': round(gk['roll_deg_per_g'], 3)})
summary['study_front_arb'] = study
fig, ax = plt.subplots(figsize=(5, 3.6))
ax.plot([s_['arb_front_wheel_rate_N_per_m'] / 1000 for s_ in study], [s_['understeer_deg_per_g'] for s_ in study], 'o-')
ax.set(xlabel='front ARB wheel rate [kN/m]', ylabel='understeer gradient [deg/g]', title='Front anti-roll bar study')
save(fig, '08_study_front_arb.png')

summary['runtime_s'] = round(time.time() - t0, 1)
with open(os.path.join(OUT, 'summary.json'), 'w', encoding='utf-8') as fh:
    json.dump(summary, fh, indent=2, ensure_ascii=False)
r.to_csv(os.path.join(OUT, 'ramp_steer.csv'))
print(json.dumps(summary, indent=2, ensure_ascii=False))
