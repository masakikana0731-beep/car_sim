"""Lifetime study: what an EV inverter sees over 15 years of everyday use, instead of limit laps.

Everyday situations (WLTC phases, a synthetic mountain road) are counted by distance; short events (merging,
hill starts, full-throttle launches, track laps) are counted per year. Each situation is simulated for SiC and IGBT at
three coolant temperatures (seasons); losses, junction temperatures and power-cycling damage are then scaled to the
lifetime of three user types. Writes figures, lifetime_summary.json and lifetime_report.html to inverter/out/
(PDF: node tools/html_to_pdf.js out/lifetime_report.html out/lifetime_report.pdf)."""
import json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from evinv import Design, run, summarise, load_csv, smooth
from evinv.cycles import wltc, mountain_road, merge_accel, hill_start, with_tail

ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'out'); os.makedirs(OUT, exist_ok=True)
plt.rcParams.update({'font.family': 'IPAGothic', 'figure.dpi': 120, 'axes.grid': True, 'grid.alpha': 0.3, 'axes.titlesize': 11})
DEV = {'SiC': 'sic_mosfet_representative.json', 'IGBT': 'igbt_representative.json'}
COL = {'SiC': '#1f77b4', 'IGBT': '#d62728'}
t_start = time.time()

# ---------------------------------------------------------------- assumptions
COOL = [(30.0, 0.25, '冬'), (45.0, 0.50, '春・秋'), (60.0, 0.25, '夏')]          # coolant inlet [°C], share of use, season
YEN_PER_KWH = 30.0
veh = Design().vehicle
SITS = [
    dict(key='city', label='市街地', spec='WLTC Low＋Medium（最高 77 km/h）', kind='km', make=lambda: wltc(veh, ('low', 'medium'))),
    dict(key='suburban', label='郊外・一般道', spec='WLTC High（最高 97 km/h）', kind='km', make=lambda: wltc(veh, ('high',))),
    dict(key='highway', label='高速道路', spec='WLTC Extra High（最高 131 km/h）', kind='km', make=lambda: wltc(veh, ('extra_high',))),
    dict(key='mountain', label='山道', spec='平均 7%（4.5–9.5%）の登り 6 km → 下り 6 km、カーブ 30–40 km/h', kind='km', make=lambda: mountain_road(veh)),
    dict(key='merge', label='合流・追い越し', spec='60→110 km/h を 2.3 m/s² で加速', kind='event', make=lambda: merge_accel(veh)),
    dict(key='hillstart', label='坂道発進', spec='12% で 3 s 停止保持 → 30 km/h まで発進', kind='event', make=lambda: hill_start(veh)),
    dict(key='launch', label='全開加速', spec='停止から 10 s 全開（5.9 s で 100 km/h、10 s で約 140 km/h。ブラウザ版の走行データ）', kind='event',
         make=lambda: with_tail(smooth(load_csv(os.path.join(ROOT, 'missions', 'launch_0_100_model3.csv')), 0.2), veh)),
    dict(key='track', label='サーキット', spec='岡山 摩擦円ギリギリの 1 周（ブラウザ版）', kind='event',
         make=lambda: smooth(load_csv(os.path.join(ROOT, 'missions', 'okayama_lap_limit_model3.csv')), 0.2)),
]
USERS = [
    dict(key='avg', label='平均的なユーザー', years=15, km_year=10000, mix=dict(city=.40, suburban=.30, highway=.25, mountain=.05),
         ev=dict(merge=200, hillstart=150, launch=20, track=0), trips=600),
    dict(key='long', label='多走行ユーザー（通勤・長距離）', years=15, km_year=25000, mix=dict(city=.20, suburban=.30, highway=.45, mountain=.05),
         ev=dict(merge=600, hillstart=200, launch=20, track=0), trips=600),
    dict(key='sport', label='走り好きユーザー（サーキット年 2 回）', years=15, km_year=10000, mix=dict(city=.30, suburban=.30, highway=.25, mountain=.15),
         ev=dict(merge=400, hillstart=150, launch=300, track=20), trips=600),
]
EDGES = np.arange(20, 200, 5.0)

# ---------------------------------------------------------------- simulate every situation x device x coolant
missions = {s['key']: s['make']() for s in SITS}
R = {}          # (sit, dev) -> weighted per-run results
series = {}     # (sit, dev) -> result at 45 °C for plots
for s in SITS:
    m = missions[s['key']]
    dist_km = (m['distance'][-1] / 1000) if 'distance' in m else float(np.sum(np.diff(m['t']) * m['v'][1:]) / 1000)
    for dn, df in DEV.items():
        acc = dict(D=0.0, loss_Wh=0.0, batt_Wh=0.0, hist=np.zeros(EDGES.size - 1), Tj_max_hot=0.0, Tj_peak_hot=0.0, eff_num=0.0, eff_den=0.0, cap_life=0.0)
        for Tc, w, _ in COOL:
            d = Design(device=df, coolant_temp=Tc); r = run(d, m); sm = summarise(r, d)
            dt = np.diff(r['t'], prepend=r['t'][0])
            acc['D'] += w * sm['damage_per_run_switch']; acc['cap_life'] += w * sm['cap_life_fraction']
            acc['loss_Wh'] += w * sm['inverter_loss_Wh']; acc['batt_Wh'] += w * sm['energy_battery_Wh']
            acc['hist'] += w * np.histogram(np.clip(r['Tj_s'], EDGES[0], EDGES[-1] - 1e-6), EDGES, weights=dt)[0] / 3600.0
            mot = r['P_ac'] > 0
            acc['eff_num'] += w * float(np.sum(r['P_ac'][mot] * dt[mot])); acc['eff_den'] += w * float(np.sum((r['P_ac'] + r['P_inv'])[mot] * dt[mot]))
            if Tc == max(c[0] for c in COOL):
                acc['Tj_max_hot'] = sm['Tj_switch_max_avg']; acc['Tj_peak_hot'] = sm['Tj_hottest_peak']
                acc.update(cap_Ths_hot=sm['cap_T_hs_max'], cap_Irms=sm['cap_I_rms'], cap_P=sm['cap_P_mean'], cap_dV=sm['cap_dV_pp'], cap_Ipk=sm['cap_I_peak'])
            if Tc == 45.0: series[(s['key'], dn)] = r
        acc.update(dur_s=float(m['t'][-1] - m['t'][0]), dist_km=dist_km, eff=acc['eff_num'] / max(acc['eff_den'], 1e-9))
        R[(s['key'], dn)] = acc
    print(s['key'], {dn: (round(R[(s['key'], dn)]['loss_Wh'], 2), f"{R[(s['key'], dn)]['D']:.2e}", R[(s['key'], dn)]['Tj_peak_hot']) for dn in DEV}, round(time.time() - t_start))

# ---------------------------------------------------------------- lifetime totals per user
def counts(u):
    km = u['years'] * u['km_year']; n = {}
    for s in SITS:
        if s['kind'] == 'km': n[s['key']] = km * u['mix'].get(s['key'], 0) / R[(s['key'], 'SiC')]['dist_km']
        else: n[s['key']] = u['years'] * u['ev'].get(s['key'], 0)
    return km, n
L = {}
for u in USERS:
    km, n = counts(u)
    for dn in DEV:
        tot = dict(km=km, hours=0.0, loss_kWh=0.0, batt_kWh=0.0, D=0.0, hist=np.zeros(EDGES.size - 1), share={}, Tj_peak=0.0, en=0.0, ed=0.0)
        for s in SITS:
            k = s['key']; r = R[(k, dn)]; c = n[k]
            if c <= 0: continue
            tot['hours'] += c * r['dur_s'] / 3600; tot['loss_kWh'] += c * r['loss_Wh'] / 1000; tot['batt_kWh'] += c * r['batt_Wh'] / 1000
            tot['D'] += c * r['D']; tot['share'][k] = c * r['D']; tot['hist'] += c * r['hist']
            tot['Tj_peak'] = max(tot['Tj_peak'], r['Tj_peak_hot']); tot['en'] += c * r['eff_num']; tot['ed'] += c * r['eff_den']
        tot['share'] = {k: v / max(tot['D'], 1e-30) for k, v in tot['share'].items()}
        tot['eff'] = tot['en'] / max(tot['ed'], 1e-9)
        L[(u['key'], dn)] = tot
    L[(u['key'], 'n')] = n

# ---------------------------------------------------------------- figures
def save(fig, name):
    fig.tight_layout(); fig.savefig(os.path.join(OUT, name)); plt.close(fig)

# F1: the situations (speed and grade)
fig, axs = plt.subplots(2, 4, figsize=(13, 5.2))
for ax, s in zip(axs.ravel(), SITS):
    m = missions[s['key']]
    ax.plot(m['t'], m['v'] * 3.6, color='k', lw=0.9)
    ax.set_title(f"{s['label']}", fontsize=10); ax.set_xlabel('時間 [s]', fontsize=8); ax.tick_params(labelsize=7)
    if np.any(np.abs(m.get('grade', 0)) > 0.005):
        a2 = ax.twinx(); a2.plot(m['t'], np.asarray(m['grade']) * 100, color='#8c6d31', lw=0.8); a2.set_ylabel('勾配 [%]', color='#8c6d31', fontsize=8); a2.tick_params(labelsize=7); a2.grid(False)
axs[0, 0].set_ylabel('車速 [km/h]'); axs[1, 0].set_ylabel('車速 [km/h]')
save(fig, 'l1_situations.png')

# F2: Tj range per situation (45 °C coolant; min-avg-max of the period-average Tj, marker = in-period peak)
fig, ax = plt.subplots(figsize=(11, 4.0))
y = np.arange(len(SITS))
for j, dn in enumerate(DEV):
    for i, s in enumerate(SITS):
        r = series[(s['key'], dn)]; yy = i + (j - 0.5) * 0.32
        ax.plot([r['Tj_s'].min(), r['Tj_s'].max()], [yy, yy], color=COL[dn], lw=5, solid_capstyle='butt', alpha=0.85, label=dn if i == 0 else None)
        ax.plot(r['Tj_s_peak'].max(), yy, '|', color='k', ms=10, mew=1.5)
ax.axvline(175, color='k', ls='--', lw=0.8); ax.text(176, -0.6, '175°C', fontsize=8)
ax.set_yticks(y); ax.set_yticklabels([s['label'] for s in SITS]); ax.invert_yaxis()
ax.set_xlabel('接合温度 Tj [°C]（冷却水 45°C）'); ax.set_title('状況ごとの Tj の範囲（太線＝周期平均の最小〜最大、縦線＝周期内ピーク）'); ax.legend(loc='lower right')
save(fig, 'l2_tj_range.png')

# F3: where the lifetime damage comes from (100 % stacked) per user x device
pal = {'city': '#9ecae1', 'suburban': '#6baed6', 'highway': '#2171b5', 'mountain': '#74c476', 'merge': '#fdae6b', 'hillstart': '#e6550d', 'launch': '#a63603', 'track': '#54278f'}
fig, ax = plt.subplots(figsize=(11, 3.6))
rows = [(u, dn) for u in USERS for dn in DEV]
for i, (u, dn) in enumerate(rows):
    left = 0.0
    for s in SITS:
        f = L[(u['key'], dn)]['share'].get(s['key'], 0.0)
        if f <= 0: continue
        ax.barh(i, f * 100, left=left, color=pal[s['key']], edgecolor='white', lw=0.5, label=s['label'] if i == 0 or (s['key'] == 'track' and u['key'] == 'sport' and dn == 'SiC') else None)
        if f > 0.07: ax.text(left + f * 50, i, f'{f * 100:.0f}%', ha='center', va='center', fontsize=7.5, color='white' if s['key'] in ('highway', 'launch', 'track', 'hillstart') else 'k')
        left += f * 100
ax.set_yticks(range(len(rows))); ax.set_yticklabels([f"{u['label'].split('（')[0]}／{dn}" for u, dn in rows], fontsize=9); ax.invert_yaxis()
ax.set_xlim(0, 100); ax.set_xlabel('生涯の寿命消費に占める割合 [%]'); ax.set_title('寿命（パワーサイクル）をどの状況が削っているか')
h, lb = ax.get_legend_handles_labels(); seen = {}
for hh, ll in zip(h, lb): seen.setdefault(ll, hh)
ax.legend(seen.values(), seen.keys(), ncol=8, fontsize=7.5, loc='upper center', bbox_to_anchor=(0.5, -0.22))
save(fig, 'l3_damage_share.png')

# F4: time at temperature over the lifetime (average user)
fig, ax = plt.subplots(1, 2, figsize=(11, 3.6))
ctr = 0.5 * (EDGES[1:] + EDGES[:-1])
for dn in DEV:
    ax[0].bar(ctr + (-1.2 if dn == 'SiC' else 1.2), L[('avg', dn)]['hist'], width=2.4, color=COL[dn], label=dn)
    ax[1].bar(ctr + (-1.2 if dn == 'SiC' else 1.2), L[('sport', dn)]['hist'], width=2.4, color=COL[dn], label=dn)
for a, t in zip(ax, ('平均的なユーザー（15 年・15 万 km）', '走り好きユーザー（サーキット年 2 回）')):
    a.set_yscale('log'); a.set_xlabel('Tj（周期平均）[°C]'); a.set_ylabel('生涯の滞在時間 [h]'); a.set_title(t); a.legend(); a.axvline(175, color='k', ls='--', lw=0.8)
save(fig, 'l4_time_at_temp.png')

# ---------------------------------------------------------------- summary json
summ = {'note': 'Representative / estimated parameters. Damage uses the Bayerer IGBT-module model and is for relative comparison only.',
        'assumptions': {'coolant': COOL, 'yen_per_kWh': YEN_PER_KWH, 'users': USERS},
        'situations': {f'{k}|{dn}': {kk: (float(vv) if not isinstance(vv, np.ndarray) else None) for kk, vv in v.items() if kk != 'hist'} for (k, dn), v in R.items()},
        'lifetime': {f'{u}|{dn}': {kk: vv for kk, vv in v.items() if kk not in ('hist', 'en', 'ed')} for (u, dn), v in L.items() if dn != 'n'},
        'runtime_s': round(time.time() - t_start, 1)}
with open(os.path.join(OUT, 'lifetime_summary.json'), 'w', encoding='utf-8') as fh:
    json.dump(summ, fh, indent=2, ensure_ascii=False, default=float)

# ---------------------------------------------------------------- report
f = lambda x, n=1: f'{x:,.{n}f}'
def sci(x):
    if x <= 0: return '0'
    e = int(np.floor(np.log10(x))); return f'{x / 10 ** e:.1f}×10<sup>{e}</sup>'
sit = {s['key']: s for s in SITS}
avgS, avgI = L[('avg', 'SiC')], L[('avg', 'IGBT')]
drive_keys = [s['key'] for s in SITS if s['kind'] == 'km']
avg_drive_D = sum(L[('avg', 'n')][k] * R[(k, 'SiC')]['D'] for k in drive_keys); avg_km = avgS['km']
track_equiv_km = R[('track', 'SiC')]['D'] / (avg_drive_D / avg_km)
launch_equiv_km = R[('launch', 'SiC')]['D'] / (avg_drive_D / avg_km)
laps_equal_avg_life = avgS['D'] / R[('track', 'SiC')]['D']
top = lambda tot: sorted(tot['share'].items(), key=lambda kv: -kv[1])[:2]
wh_km = lambda k, dn: R[(k, dn)]['loss_Wh'] / R[(k, dn)]['dist_km']
batt_km_wltc = sum(R[(k, 'SiC')]['batt_Wh'] for k in ('city', 'suburban', 'highway')) / sum(R[(k, 'SiC')]['dist_km'] for k in ('city', 'suburban', 'highway'))

sit_rows = ''
for s in SITS:
    k = s['key']; a, b = R[(k, 'SiC')], R[(k, 'IGBT')]
    if s['kind'] == 'km':
        unit = '/km'; la, lb = wh_km(k, 'SiC'), wh_km(k, 'IGBT'); da, db = a['D'] / a['dist_km'], b['D'] / b['dist_km']
    else:
        unit = '/回'; la, lb = a['loss_Wh'], b['loss_Wh']; da, db = a['D'], b['D']
    ng = lambda v: ' class="ng"' if v > 175 else ''
    sit_rows += (f"<tr><th>{s['label']}<div class='small'>{s['spec']}</div></th><td>{f(a['dur_s'], 0)} s<br>{f(a['dist_km'], 2)} km</td><td>{unit}</td>"
                 f"<td>{f(la, 2)}</td><td>{f(lb, 2)}</td><td>{f(a['eff'] * 100, 2)}</td><td>{f(b['eff'] * 100, 2)}</td>"
                 f"<td{ng(a['Tj_peak_hot'])}>{f(a['Tj_peak_hot'], 0)}</td><td{ng(b['Tj_peak_hot'])}>{f(b['Tj_peak_hot'], 0)}</td><td>{sci(da)}</td><td>{sci(db)}</td></tr>")
user_rows = ''
for u in USERS:
    n = L[(u['key'], 'n')]
    for dn in DEV:
        t = L[(u['key'], dn)]
        tops = '、'.join(f"{sit[k]['label']} {v * 100:.0f}%" for k, v in top(t))
        user_rows += (f"<tr><th>{u['label'] if dn == 'SiC' else ''}</th><td class='{dn.lower()}'>{dn}</td><td>{f(t['km'] / 1e4, 1)} 万 km<br>{f(t['hours'], 0)} h</td>"
                      f"<td>{f(t['loss_kWh'], 0)}</td><td>{f(t['loss_kWh'] * YEN_PER_KWH / 1e4, 1)} 万円</td><td>{f(t['eff'] * 100, 2)}</td>"
                      f"<td{' class=ng' if t['Tj_peak'] > 175 else ''}>{f(t['Tj_peak'], 0)}</td><td>{sci(t['D'])}</td><td class='l'>{tops}</td></tr>")
mix_rows = ''.join(f"<tr><th>{u['label']}</th><td>{u['years']} 年・{f(u['km_year'], 0)} km/年<br>（計 {f(u['years'] * u['km_year'] / 1e4, 0)} 万 km）</td>"
                   f"<td>{' / '.join(f'{int(u['mix'][k] * 100)}' for k in drive_keys)}</td>"
                   f"<td>{u['ev']['merge']} / {u['ev']['hillstart']} / {u['ev']['launch']} / {u['ev']['track']}</td></tr>" for u in USERS)
loss_diff_kWh = avgI['loss_kWh'] - avgS['loss_kWh']

html = f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>生涯の使われ方レポート</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">
<style>
@page {{ size: A4; margin: 13mm 13mm 14mm; }}
:root {{ --ink:#1d2330; --mute:#5b6475; --line:#d9dee8; --acc:#1f5fbf; --sic:#1f77b4; --igbt:#d62728; --warn:#fff4e5; --warnline:#e8a33d; --ng:#fde7e7; }}
* {{ box-sizing: border-box; }}
body {{ font-family:'Noto Sans JP',sans-serif; color:var(--ink); background:#fff; font-size:10pt; line-height:1.6; margin:0; }}
h1 {{ font-size:15pt; margin:0 0 2mm; }} h2 {{ font-size:12.5pt; margin:5mm 0 2mm; padding-bottom:1mm; border-bottom:2px solid var(--acc); }}
p {{ margin:1.4mm 0; }} .sub {{ color:var(--mute); font-size:9.5pt; margin-bottom:3mm; }}
.warn {{ background:var(--warn); border-left:4px solid var(--warnline); padding:2.2mm 4mm; margin:3mm 0; font-size:9.1pt; }}
.key {{ border:1px solid var(--line); border-radius:2mm; padding:2mm 3.5mm; background:#fafbfd; }} .key li {{ margin:1mm 0; }}
ul {{ margin:1mm 0 1mm 5mm; padding-left:3mm; }}
table {{ border-collapse:collapse; width:100%; font-size:8.5pt; margin:2mm 0; }}
th,td {{ border:1px solid var(--line); padding:1mm 1.6mm; text-align:right; vertical-align:top; }}
th {{ background:#f3f5f9; font-weight:500; }} tbody th {{ text-align:left; }} td.l {{ text-align:left; }}
td.ng {{ background:var(--ng); color:#a40000; }} .sic {{ color:var(--sic); font-weight:700; }} .igbt {{ color:var(--igbt); font-weight:700; }}
.small {{ font-size:7.8pt; color:var(--mute); font-weight:400; }}
img {{ width:100%; display:block; margin:2mm 0 1mm; }} .cap {{ font-size:8.4pt; color:var(--mute); margin-bottom:2mm; }}
.pb {{ page-break-before:always; }}
</style></head><body>
<h1>EV インバーター　生涯の使われ方での損失・温度・寿命（簡易レポート）</h1>
<div class="sub">限界走行ではなく、ふつうの使われ方を 15 年分積み上げた場合の試算です（Model 3 RWD 相当、fsw 10 kHz）。<br>
<span class="small">{time.strftime('%Y-%m-%d')} ／ evinv（inverter/examples/lifetime_report.py）／ 計算時間 約{time.time() - t_start:.0f}秒</span></div>
<div class="warn"><b>前提の扱い：</b>車両・モーター・素子・冷却は、前回と同じ代表値・推定値です。使われ方（走行距離・状況の割合・イベントの回数・季節）は私が置いた<b>仮定</b>で、統計データに基づくものではありません。寿命消費は Si IGBT モジュール向けの文献式（Bayerer）による<b>相対値</b>です。絶対寿命としては読まないでください。</div>

<h2>結論</h2>
<div class="key"><ul>
<li><b>ふつうの走行では温度に余裕があります：</b>市街地・郊外・高速（WLTC）の Tj 最高は、夏（冷却水 60°C）でも SiC で {f(max(R[(k, 'SiC')]['Tj_peak_hot'] for k in ('city', 'suburban', 'highway')), 0)}°C、IGBT で {f(max(R[(k, 'IGBT')]['Tj_peak_hot'] for k in ('city', 'suburban', 'highway')), 0)}°C です。限界走行（岡山の摩擦円ギリギリ）で IGBT が 175°C を超えたのとは、まったく違う世界です。</li>
<li><b>寿命を削るのは「短く強いイベント」：</b>平均的なユーザーの SiC では、寿命消費の大半を{'、'.join(f"{sit[k]['label']}（{v * 100:.0f}%）" for k, v in top(avgS))}が占めます。距離の大半を占める市街地・郊外・高速の寄与は、SiC で {sum(avgS['share'].get(k, 0) for k in ('city', 'suburban', 'highway')) * 100:.0f}%、IGBT で {sum(avgI['share'].get(k, 0) for k in ('city', 'suburban', 'highway')) * 100:.0f}% です。IGBT は軽負荷でも損失が大きいので、市街地の細かい温度変化も効いてきます。</li>
<li><b>サーキット 1 周の重さ：</b>摩擦円ギリギリの 1 周で消費する寿命は、平均的なユーザーのふつうの走行（イベントを除く）の約 {f(track_equiv_km / 1e4, 1)} 万 km 分に相当します（SiC）。全開加速 1 回は約 {f(launch_equiv_km, 0)} km 分です。</li>
<li><b>損失のエネルギー：</b>平均的なユーザーの 15 年間のインバーター損失は SiC {f(avgS['loss_kWh'], 0)} kWh、IGBT {f(avgI['loss_kWh'], 0)} kWh です。差は {f(loss_diff_kWh, 0)} kWh（約 {f(loss_diff_kWh * YEN_PER_KWH / 1e4, 1)} 万円、{YEN_PER_KWH:.0f} 円/kWh と仮定）で、電費では約 {f((avgI['loss_kWh'] - avgS['loss_kWh']) / avgS['batt_kWh'] * 100, 1)}% の差です。</li>
<li><b>設計への示唆：</b>熱設計（Tj 上限）は限界走行・停止保持などの<b>極端な条件</b>で決まります。一方、寿命は合流・発進・全開などの<b>頻度 × 強さ</b>で決まります。評価条件は、この 2 つに分けて持つのが妥当です。</li>
</ul></div>

<h2>1. 想定した使われ方</h2>
<table><thead><tr><th class="l">ユーザー</th><th>期間・距離</th><th>距離の割合 [%]<br>市街地 / 郊外 / 高速 / 山道</th><th>イベント [回/年]<br>合流 / 坂道発進 / 全開 / サーキット周回</th></tr></thead><tbody>{mix_rows}</tbody></table>
<p class="small">季節：冷却水入口温度 {' / '.join(f'{c[2]} {c[0]:.0f}°C（{int(c[1] * 100)}%）' for c in COOL)} の重み付け平均です。トリップ（冷えた状態からの走り出し）は年 600 回と仮定し、寿命計算とは別に扱います（注意を参照）。</p>
<img src="l1_situations.png"><div class="cap">図1　計算に使った状況。市街地・郊外・高速は WLTC クラス 3b の各フェーズ（法規の速度パターン）。山道・合流・坂道発進は合成した速度パターン、全開加速とサーキットはブラウザ版の走行データです。</div>

<h2>2. 状況ごとの結果（SiC と IGBT）</h2>
<table><thead><tr><th class="l" rowspan="2">状況</th><th rowspan="2">長さ</th><th rowspan="2">単位</th><th colspan="2">インバーター損失 [Wh]</th><th colspan="2">力行効率 [%]</th><th colspan="2">Tj ピーク（夏）[°C]</th><th colspan="2">寿命消費（相対）</th></tr>
<tr><th class="sic">SiC</th><th class="igbt">IGBT</th><th class="sic">SiC</th><th class="igbt">IGBT</th><th class="sic">SiC</th><th class="igbt">IGBT</th><th class="sic">SiC</th><th class="igbt">IGBT</th></tr></thead><tbody>{sit_rows}</tbody></table>
<p class="small">損失と寿命消費は 3 つの季節の重み付け平均です。距離で数える状況は 1 km あたり、イベントは 1 回あたりの値です。Tj ピークは冷却水 60°C での周期内ピークで、赤は 175°C 超です。WLTC 全体の電池端の消費は {f(batt_km_wltc, 0)} Wh/km（SiC）でした。補機の電力を入れていないことと、モーター損失を簡易化していることから、実車より低めに出ていると考えられます（推定）。</p>
<img src="l2_tj_range.png"><div class="cap">図2　状況ごとの Tj の範囲（冷却水 45°C）。ふつうの走行は 50–70°C 台に収まり、強いイベントと限界走行だけが高温域に入ります。</div>

<h2 class="pb">3. 15 年間の合計</h2>
<table><thead><tr><th class="l">ユーザー</th><th>素子</th><th>距離・走行時間</th><th>損失 [kWh]</th><th>損失の電気代</th><th>力行効率 [%]</th><th>Tj ピーク [°C]</th><th>寿命消費（相対）</th><th class="l">寿命消費の主な原因</th></tr></thead><tbody>{user_rows}</tbody></table>
<p class="small">電気代は {YEN_PER_KWH:.0f} 円/kWh と仮定しました（充電ロスは含めていません）。寿命消費は Miner 則の合計値です。係数が Si IGBT の文献値なので、1 との比較で寿命の可否を判断することはできません。ユーザー間・素子間の比較に使ってください。</p>
<img src="l3_damage_share.png"><div class="cap">図3　生涯の寿命消費の内訳。距離の大半はふつうの走行ですが、寿命消費は合流・坂道発進・全開加速・サーキットといった短いイベントに偏ります。</div>
<img src="l4_time_at_temp.png"><div class="cap">図4　生涯の Tj 滞在時間（周期平均、5 K 刻み、縦軸は対数）。信頼性試験の温度条件を決めるときの「Tj ドメインのミッションプロファイル」として使えます。冷却水温度を 3 つの値（30・45・60°C）で代表させているので、その付近に山が分かれています。</div>

<h2 class="pb">4. 限界走行との比較</h2>
<ul>
<li><b>サーキット 1 周 ＝ ふつうの走行 約 {f(track_equiv_km / 1e4, 1)} 万 km：</b>平均的なユーザーの生涯の寿命消費（イベント込み）は、摩擦円ギリギリの周回 約 {f(laps_equal_avg_life, 0)} 周分に相当します（SiC）。</li>
<li><b>温度上限は別の条件で決まる：</b>Tj 上限の判定は、ふつうの走行ではなく、限界走行（前回のレポート）、30% 勾配の停止保持、夏の高い冷却水温度の組合せで行う必要があります。</li>
<li><b>SiC と IGBT：</b>ふつうの走行では、IGBT でも温度に余裕があります。差が出るのは損失のエネルギー（電費）と、強いイベントでの温度・寿命消費です。</li>
</ul>

<h2>5. 注意（この試算の限界）</h2>
<ul>
<li><b>使われ方：</b>走行距離・状況の割合・イベントの回数・季節の重みは、私が置いた仮定です。実際には、市場データ（コネクテッドデータ、フリートのログ）の頻度分布で置き換える必要があります。</li>
<li><b>寿命式：</b>Bayerer 式（Si IGBT モジュール、t<sub>on</sub> 1–15 s 程度で導出）を、SiC にも数十秒の周期にも外挿しています。<b>相対比較専用</b>です。</li>
<li><b>状況の切り方：</b>状況ごとに別々に計算して足し合わせているので、状況をまたぐ大きな温度サイクル（例：高速で温まってから市街地へ）は数えていません。</li>
<li><b>トリップの温度サイクル：</b>冷えた状態からの走り出し（年 600 回 × 15 年 ＝ 9,000 回、ΔT は数十 K）は、冷却水温度一定のモデルでは表せません。主にはんだ・基板の熱サイクル寿命（ケース側）の問題なので、モジュールメーカーの熱サイクル寿命曲線で別途評価してください。</li>
<li><b>車両：</b>補機・空調は入っていません。電池の電流制限、トラクション制御、ディレーティングも入れていません。</li>
</ul>
</body></html>"""
with open(os.path.join(OUT, 'lifetime_report.html'), 'w', encoding='utf-8') as fh:
    fh.write(html)
print('lifetime', {f'{u}|{dn}': (round(v['loss_kWh']), f"{v['D']:.2e}", round(v['Tj_peak'])) for (u, dn), v in L.items() if dn != 'n'})
print('track_equiv_km', round(track_equiv_km), 'launch_equiv_km', round(launch_equiv_km), 'laps', round(laps_equal_avg_life, 1), 'batt Wh/km', round(batt_km_wltc, 1))
print('runtime', round(time.time() - t_start, 1))
