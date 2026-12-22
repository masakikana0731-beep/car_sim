"""vdyn と evsim の照合結果（validation/out/vdyn.json・evsim.json）から、指標の表（Markdown・JSON）とグラフ（PNG）を作る。
使い方: python validation/report.py   （numpy・matplotlib が必要）"""
import json, math, os
import numpy as np
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt

D = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
V = json.load(open(os.path.join(D, 'vdyn.json'))); E = json.load(open(os.path.join(D, 'evsim.json')))
G = 9.81; L = 2.575; RATIO = V['steer_ratio']
A = lambda d, k: np.asarray(d[k], float)

def sign_of(d):   # 左旋回でロールが正になるように符号をそろえる
    ay, phi = A(d, 'ay'), A(d, 'phi'); m = np.abs(ay) > 1
    return 1.0 if np.sum(phi[m] * ay[m]) >= 0 else -1.0

def ramp_metrics(d, sgn):
    ay, u, sw, phi = A(d, 'ay'), A(d, 'u'), A(d, 'sw'), A(d, 'phi') * sgn
    beta = np.arctan2(A(d, 'v'), u); m = (np.abs(ay) > .3) & (np.abs(ay) <= 4.0); ayg = ay[m] / G
    K = np.polyfit(ayg, np.degrees(sw[m] / RATIO - L * ay[m] / u[m] ** 2), 1)[0]
    return dict(US勾配_deg_per_g=K, ハンドル角勾配_deg_per_g=np.polyfit(ayg, np.degrees(sw[m]), 1)[0],
                ロール勾配_deg_per_g=np.polyfit(ayg, np.degrees(phi[m]), 1)[0], 横すべり勾配_deg_per_g=np.polyfit(ayg, np.degrees(beta[m]), 1)[0],
                最大横G_g=float(np.max(np.abs(ay)) / G))

def step_metrics(d, sgn):
    t, r, sw, ay, phi = A(d, 't'), A(d, 'r'), A(d, 'sw'), A(d, 'ay'), A(d, 'phi') * sgn
    t50 = t[np.argmax(np.abs(sw) >= .5 * abs(sw[-1]))]; last = t > t[-1] - .5
    rss = np.mean(r[last]); t90 = t[np.argmax(np.abs(r) >= .9 * abs(rss))]; ipk = int(np.argmax(np.abs(r)))
    return dict(定常ヨーレート_deg_s=math.degrees(rss), 応答時間_s=t90 - t50, ピーク応答時間_s=t[ipk] - t50,
                オーバーシュート_pct=(abs(r[ipk]) - abs(rss)) / abs(rss) * 100, 定常横G_g=float(np.mean(ay[last]) / G), 定常ロール_deg=math.degrees(np.mean(phi[last])))

def dlc_metrics(d, sgn):
    return dict(最大横G_g=float(np.max(np.abs(A(d, 'ay'))) / G), 最大ヨーレート_deg_s=math.degrees(np.max(np.abs(A(d, 'r')))),
                最大ロール_deg=math.degrees(np.max(np.abs(A(d, 'phi')))), 最大横変位_m=float(np.max(np.abs(A(d, 'Y')))))

def brake_metrics(d, sgn):
    t, u, X, th = A(d, 't'), A(d, 'u'), A(d, 'X'), A(d, 'theta'); i0 = np.argmax(t >= .5); i1 = int(np.argmax(u < 1.0)) or len(u) - 1
    dist = X[i1] - X[i0] + u[i1] ** 2 / (2 * 1.1 * G)    # 1 m/s から停止までは 1.1G で外挿
    return dict(停止距離_m=float(dist), 平均減速度_g=float((u[i0] ** 2) / (2 * dist) / G), 最大ピッチ_deg=math.degrees(np.max(np.abs(th))))

tests = [('ramp', '定常円旋回（ISO 4138 定速法、80 km/h、ハンドル 4°/s）', ramp_metrics), ('step', 'ステップ操舵（ISO 7401、80 km/h、ハンドル 40°）', step_metrics),
         ('dlc', 'ダブルレーンチェンジ（ISO 3888-2 風、60 km/h、vdyn のハンドル角を再生）', dlc_metrics), ('brake', '直進制動（100 km/h、ペダル 1.0）', brake_metrics)]
res = {}
for key, name, f in tests:
    dv, de = V['tests'][key]['data'], E['tests'][key]['data']
    sv = sign_of(dv) if key != 'brake' else 1.0; se = sign_of(de) if key != 'brake' else 1.0
    mv, me = f(dv, sv), f(de, se); res[key] = dict(name=name, vdyn=mv, evsim=me, roll_sign_evsim=se)

# 時系列の差（同じ時刻に補間）：ステップ・レーンチェンジのヨーレートと横G
def rms_diff(key, k):
    dv, de = V['tests'][key]['data'], E['tests'][key]['data']; t = A(dv, 't'); y = np.interp(t, A(de, 't'), A(de, k)); x = A(dv, k)
    return float(np.sqrt(np.mean((y - x) ** 2))), float(np.max(np.abs(x)))
for key in ('step', 'dlc'):
    for k, unit, sc in (('r', 'deg/s', 180 / math.pi), ('ay', 'g', 1 / G)):
        e, pk = rms_diff(key, k); res[key][f'時系列RMS差_{k}'] = dict(value=e * sc, unit=unit, ratio_to_peak_pct=e / pk * 100)

json.dump(res, open(os.path.join(D, 'compare.json'), 'w'), ensure_ascii=False, indent=1, default=float)
lines = ['| 試験 | 指標 | vdyn | evsim | 差（evsim−vdyn） | 差 % |', '|---|---|---:|---:|---:|---:|']
for key, name, _ in tests:
    r = res[key]
    for k in r['vdyn']:
        a, b = r['vdyn'][k], r['evsim'][k]; pct = (b - a) / abs(a) * 100 if abs(a) > 1e-9 else float('nan')
        lines.append(f'| {name.split("（")[0]} | {k} | {a:.3f} | {b:.3f} | {b - a:+.3f} | {pct:+.0f}% |')
    for k in [k for k in r if k.startswith('時系列')]:
        lines.append(f'| {name.split("（")[0]} | {k}（{r[k]["unit"]}） | — | — | {r[k]["value"]:.3f} | ピークの {r[k]["ratio_to_peak_pct"]:.0f}% |')
open(os.path.join(D, 'compare_table.md'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
print('\n'.join(lines))

# グラフ
def fig(key, rows, fname, xkey='t'):
    dv, de = V['tests'][key]['data'], E['tests'][key]['data']; sv, se = sign_of(dv), sign_of(de)
    f, ax = plt.subplots(len(rows), 1, figsize=(8, 2.2 * len(rows)), sharex=True)
    for a, (k, lab, sc) in zip(ax, rows):
        for d, s, c, n in ((dv, sv, 'C0', 'vdyn (14DOF+MF5.2)'), (de, se, 'C3', 'evsim (15DOF)')):
            y = A(d, k) * sc * (s if k == 'phi' else 1); a.plot(A(d, xkey) if xkey != 'ayg' else A(d, 'ay') / G, y, c, lw=1.4, label=n)
        a.set_ylabel(lab); a.grid(alpha=.3)
    ax[0].legend(fontsize=8); ax[-1].set_xlabel('time [s]'); f.suptitle(key); f.tight_layout(); f.savefig(os.path.join(D, fname), dpi=110); plt.close(f)
d2r = 180 / math.pi
fig('step', [('r', 'yaw rate [deg/s]', d2r), ('ay', 'ay [m/s2]', 1), ('phi', 'roll [deg]', d2r), ('u', 'speed [m/s]', 1)], 'step.png')
fig('dlc', [('sw', 'steering wheel [deg]', d2r), ('r', 'yaw rate [deg/s]', d2r), ('ay', 'ay [m/s2]', 1), ('phi', 'roll [deg]', d2r), ('Y', 'lateral position [m]', 1)], 'dlc.png')
fig('brake', [('u', 'speed [m/s]', 1), ('ax', 'ax [m/s2]', 1), ('theta', 'pitch [deg]', d2r)], 'brake.png')
# 定常円旋回：横G に対する舵角（運動学ぶんを引いた値）・ロール・横すべり角
f, ax = plt.subplots(1, 3, figsize=(12, 3.6))
for d, c, n in ((V['tests']['ramp']['data'], 'C0', 'vdyn'), (E['tests']['ramp']['data'], 'C3', 'evsim')):
    ay, u, sw = A(d, 'ay'), A(d, 'u'), A(d, 'sw'); s = sign_of(d)
    ax[0].plot(ay / G, np.degrees(sw / RATIO - L * ay / u ** 2), c, label=n); ax[1].plot(ay / G, np.degrees(A(d, 'phi') * s), c); ax[2].plot(ay / G, np.degrees(np.arctan2(A(d, 'v'), u)), c)
for a, t in zip(ax, ('road-wheel angle - L/R [deg]', 'roll [deg]', 'sideslip beta [deg]')): a.set_xlabel('ay [g]'); a.set_title(t, fontsize=10); a.grid(alpha=.3)
ax[0].legend(); f.tight_layout(); f.savefig(os.path.join(D, 'ramp.png'), dpi=110); plt.close(f)
print('saved to', D)
