"""Sample study: Model 3 class EV missions from the browser simulator -> SiC / IGBT inverter losses, junction
temperatures, low-frequency ripple, design sweeps and lifetime consumption. Writes figures, summary.json and
report.html to inverter/out/ (render to PDF with tools/html_to_pdf.js)."""
import glob, json, math, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from evinv import Design, run, summarise, load_csv, hill_hold, smooth
from evinv.lifetime import rainflow
from evinv.thermal import Foster, ripple_peak

ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'out'); os.makedirs(OUT, exist_ok=True)
plt.rcParams.update({'font.family': 'IPAGothic', 'figure.dpi': 120, 'axes.grid': True, 'grid.alpha': 0.3, 'axes.titlesize': 11})
SIC, IGBT = 'sic_mosfet_representative.json', 'igbt_representative.json'
C_SIC, C_IGBT = '#1f77b4', '#d62728'
t_start = time.time()

def save(fig, name):
    fig.tight_layout(); fig.savefig(os.path.join(OUT, name)); plt.close(fig)

dS, dI = Design(device=SIC), Design(device=IGBT)
missions = {os.path.splitext(os.path.basename(f))[0]: smooth(load_csv(f), 0.2) for f in sorted(glob.glob(os.path.join(ROOT, 'missions', '*.csv')))}
missions['hill_hold_30pct'] = hill_hold(dS.vehicle, 0.30)
order = ['okayama_lap_model3', 'okayama_lap_limit_model3', 'kuragari_attack_model3', 'kuragari_normal_model3', 'launch_0_100_model3', 'hill_hold_30pct']
label = {'okayama_lap_model3': '岡山1周（お手本）', 'okayama_lap_limit_model3': '岡山1周（摩擦円ギリギリ）', 'kuragari_attack_model3': '暗峠 本気',
         'kuragari_normal_model3': '暗峠 ふつう（30km/h）', 'launch_0_100_model3': '0→100km/h 全開', 'hill_hold_30pct': '30%勾配で停止保持'}
res, summ = {}, {}
for key in order:
    for nm, d in (('SiC', dS), ('IGBT', dI)):
        r = run(d, missions[key]); res[(key, nm)] = r; summ[(key, nm)] = summarise(r, d)

# ---- 1 torque-speed: envelope, operating points, inverter efficiency maps -----------------------------------
def eff_map(d, Vdc=360.0, Tj=100.0):
    rpm = np.linspace(200, 15000, 60); T = np.linspace(-480, 480, 81)
    R, TT = np.meshgrid(rpm, T); wm = R.ravel() * 2 * np.pi / 60
    op = d.motor.operating_points(TT.ravel(), wm, np.full(wm.size, Vdc), n_id=300)
    w = d.device.waveforms(op['I'], np.minimum(op['M'], 1.15), op['phi'], np.full(wm.size, Vdc), d.f_sw, np.full(wm.size, Tj), np.full(wm.size, Tj) if d.device.kind == 'igbt' else None)
    Pinv = 6 * (w['sw'].mean(axis=1) + (w['d'].mean(axis=1) if 'd' in w else 0))
    Pac = op['P_ac']
    eff = np.where(Pac > 0, Pac / (Pac + Pinv), (np.abs(Pac) - Pinv) / np.maximum(np.abs(Pac), 1e-9))
    eff = np.where(op['feasible'] & (np.abs(Pac) > 2000), eff, np.nan)
    return R, TT, eff.reshape(R.shape) * 100
fig, axs = plt.subplots(1, 2, figsize=(11, 4.2), sharey=True)
rpmE, Tenv = dS.motor.envelope(360.0, 15500, 80); _, Tenv2 = dS.motor.envelope(320.0, 15500, 80)
for ax, d, nm in ((axs[0], dS, 'SiC MOSFET（代表値）'), (axs[1], dI, 'Si IGBT（代表値）')):
    R, TT, E = eff_map(d)
    cs = ax.contourf(R, TT, E, levels=[90, 94, 96, 97, 98, 98.5, 99, 99.3, 99.6], cmap='viridis', extend='both')
    ax.contour(R, TT, E, levels=[97, 98, 99], colors='w', linewidths=0.6)
    for sgn in (1, -1):
        ax.plot(rpmE, sgn * Tenv, 'k-', lw=1.4); ax.plot(rpmE, sgn * Tenv2, 'k--', lw=0.9)
    for key, c in (('okayama_lap_model3', '#ffb21e'), ('kuragari_attack_model3', '#ff4fa3')):
        r = res[(key, 'SiC')]; ax.plot(r['wm'][::10] * 60 / 2 / np.pi, r['T'][::10], '.', ms=2, color=c, label=label[key])
    ax.set(title=f'{nm}\nインバーター効率 [%]（10kHz、Tj 100°C、360V）', xlabel='モーター回転数 [rpm]')
    ax.legend(loc='lower left', fontsize=8, markerscale=4)
axs[0].set_ylabel('モーター・トルク [N·m]（負＝回生）')
fig.colorbar(cs, ax=axs, shrink=0.9)
fig.savefig(os.path.join(OUT, 'f1_maps.png'), bbox_inches='tight'); plt.close(fig)

# ---- 2 Okayama lap time series --------------------------------------------------------------------------------
def series(key, fname, title):
    rS, rI = res[(key, 'SiC')], res[(key, 'IGBT')]; t = rS['t']
    fig, ax = plt.subplots(4, 1, figsize=(11, 8.5), sharex=True)
    ax[0].plot(t, rS['v'] * 3.6, color='k'); ax[0].set(ylabel='車速 [km/h]', title=title)
    if 'elevation' in missions[key]:
        a2 = ax[0].twinx(); a2.plot(t, missions[key]['elevation'], color='#8c6d31', lw=0.8); a2.set_ylabel('標高 [m]', color='#8c6d31'); a2.grid(False)
    ax[1].plot(t, rS['T'], color='#444', lw=0.9, label='トルク [N·m]'); ax[1].set_ylabel('トルク [N·m]')
    a3 = ax[1].twinx(); a3.plot(t, rS['I'], color='#2ca02c', lw=0.8, label='相電流ピーク [A]'); a3.set_ylabel('相電流ピーク [A]', color='#2ca02c'); a3.grid(False)
    ax[2].plot(t, rS['P_inv'] / 1000, color=C_SIC, lw=0.9, label='SiC 合計'); ax[2].plot(t, rS['P_sw'] / 1000, color=C_SIC, lw=0.7, ls=':', label='SiC うちスイッチング')
    ax[2].plot(t, rI['P_inv'] / 1000, color=C_IGBT, lw=0.9, label='IGBT 合計'); ax[2].set_ylabel('インバーター損失 [kW]'); ax[2].legend(fontsize=8, ncol=3)
    ax[3].plot(t, rS['Tj_s'], color=C_SIC, lw=1.0, label='SiC Tj（周期平均）'); ax[3].plot(t, rS['Tj_s_peak'], color=C_SIC, lw=0.5, alpha=0.6, label='SiC Tj（周期内ピーク）')
    ax[3].plot(t, rI['Tj_s'], color=C_IGBT, lw=1.0, label='IGBT Tj（周期平均）'); ax[3].plot(t, rI['Tj_s_peak'], color=C_IGBT, lw=0.5, alpha=0.6, label='IGBT Tj（ピーク）')
    ax[3].axhline(175, color='k', lw=0.8, ls='--'); ax[3].set(ylabel='Tj [°C]', xlabel='時間 [s]')
    ax[3].set_ylim(top=max(rI['Tj_s_peak'].max(), 175) + 35); ax[3].legend(fontsize=8, ncol=4, loc='upper center')
    save(fig, fname)
series('okayama_lap_model3', 'f2_okayama.png', '岡山国際サーキット1周（Model 3 相当、お手本の走り）')
series('kuragari_attack_model3', 'f3_kuragari.png', '暗峠 本気（停止から峠まで、勾配最大30%前後）')

# ---- 3 low output frequency: hill hold and ripple vs frequency ---------------------------------------------------
fig, ax = plt.subplots(1, 2, figsize=(11, 3.8))
for nm, c in (('SiC', C_SIC), ('IGBT', C_IGBT)):
    r = res[('hill_hold_30pct', nm)]
    ax[0].plot(r['t'], r['Tj_s'], color=c, label=f'{nm} 周期平均'); ax[0].plot(r['t'], r['Tj_s_peak'], color=c, ls='--', label=f'{nm} 最悪位相のピーク')
ax[0].axhline(175, color='k', lw=0.8, ls=':'); ax[0].set(title='30%勾配で停止保持（モーター0rpm、相電流ピーク約430A）', xlabel='時間 [s]', ylabel='Tj [°C]'); ax[0].legend(fontsize=8)
fe = np.logspace(-1, 2.5, 60)
for d, nm, c in ((dS, 'SiC', C_SIC), (dI, 'IGBT', C_IGBT)):
    w = d.device.waveforms(np.full(fe.size, 600.0), np.full(fe.size, 0.3), np.full(fe.size, 0.5), np.full(fe.size, 360.0), d.f_sw, np.full(fe.size, 120.0), np.full(fe.size, 120.0) if d.device.kind == 'igbt' else None)
    p = d.device.p
    rp = ripple_peak(w['sw'], fe, [Foster(**p['zth_jc_switch']), Foster(**p['zth_ch'])])
    ax[1].semilogx(fe, rp, color=c, label=f'{nm} スイッチ')
ax[1].set(title='出力周波数と Tj リップル（周期平均からの上振れ、600A ピーク）', xlabel='電気周波数 [Hz]（3極対：1Hz＝20rpm）', ylabel='Tj の上振れ [K]'); ax[1].legend(fontsize=8)
save(fig, 'f4_low_freq.png')

# ---- 4 design sweeps: switching frequency and coolant temperature on the Okayama lap ----------------------------
fsw_list = [5000, 10000, 20000, 30000]; sweep = []
for dev, nm in ((SIC, 'SiC'), (IGBT, 'IGBT')):
    for f in fsw_list:
        d = Design(device=dev, f_sw=f); s = summarise(run(d, missions['okayama_lap_model3'], record_ripple=False), d)
        sweep.append(dict(device=nm, f_sw_kHz=f / 1000, loss_Wh=s['inverter_loss_Wh'], eff=s['inverter_eff_motoring'], Tj_max=s['Tj_switch_max_avg'], damage=s['damage_per_run_switch']))
cool = []
for Tc in (55.0, 65.0, 75.0, 85.0):
    d = Design(device=SIC, coolant_temp=Tc); s = summarise(run(d, missions['kuragari_attack_model3'], record_ripple=False), d)
    cool.append(dict(coolant=Tc, Tj_max=s['Tj_switch_max_avg'], damage=s['damage_per_run_switch'], loss_Wh=s['inverter_loss_Wh']))
fig, ax = plt.subplots(1, 3, figsize=(12, 3.6))
for nm, c in (('SiC', C_SIC), ('IGBT', C_IGBT)):
    sw = [x for x in sweep if x['device'] == nm]
    ax[0].plot([x['f_sw_kHz'] for x in sw], [x['loss_Wh'] for x in sw], 'o-', color=c, label=nm)
    ax[1].plot([x['f_sw_kHz'] for x in sw], [x['Tj_max'] for x in sw], 'o-', color=c, label=nm)
    bad = [x for x in sw if x['Tj_max'] > 175]
    if bad: ax[1].plot([x['f_sw_kHz'] for x in bad], [x['Tj_max'] for x in bad], 'o', ms=11, mfc='none', mec='k')
ax[0].set(title='スイッチング周波数と1周の損失エネルギー', xlabel='fsw [kHz]', ylabel='損失 [Wh/周]'); ax[0].legend()
ax[1].axhline(175, color='k', lw=0.8, ls=':'); ax[1].text(5, 180, '○＝175°C超（不成立、外挿値）', fontsize=8); ax[1].set(title='スイッチング周波数と最高Tj（岡山1周）', xlabel='fsw [kHz]', ylabel='Tj 最高（周期平均）[°C]'); ax[1].legend()
ax[2].plot([x['coolant'] for x in cool], [x['Tj_max'] for x in cool], 'o-', color=C_SIC, label='最高Tj')
ref = [x for x in cool if x['coolant'] == 65.0][0]['damage']
for x in cool:
    ax[2].annotate(f"寿命消費 ×{x['damage'] / ref:.2f}", (x['coolant'], x['Tj_max']), textcoords='offset points', xytext=(8, -12), fontsize=8, ha='left')
ax[2].set_xlim(50, 100)
ax[2].set(title='冷却水温度の影響（SiC、暗峠 本気、65°C基準）', xlabel='冷却水温度 [°C]', ylabel='Tj 最高 [°C]')
save(fig, 'f5_sweeps.png')

# ---- 5 lifetime: rainflow of the Okayama lap and life comparison ----------------------------------------------
fig, ax = plt.subplots(1, 2, figsize=(11, 3.6))
bins = np.arange(0, 80, 4)
for nm, c in (('SiC', C_SIC), ('IGBT', C_IGBT)):
    r = res[('okayama_lap_model3', nm)]
    cyc = rainflow(r['Tj_s'], r['t']); rng = np.array([x[0] for x in cyc]); cnt = np.array([x[2] for x in cyc])
    ax[0].hist(rng, bins=bins, weights=cnt, histtype='step', lw=1.8, color=c, label=nm)
ax[0].set(title='Tj サイクルの振幅分布（岡山1周、レインフロー法）', xlabel='ΔTj [K]', ylabel='サイクル数'); ax[0].set_yscale('log'); ax[0].legend()
keys = [k for k in order if k != 'hill_hold_30pct']
x = np.arange(len(keys))
for j, (nm, c) in enumerate((('SiC', C_SIC), ('IGBT', C_IGBT))):
    ax[1].bar(x + (j - 0.5) * 0.38, [max(summ[(k, nm)]['damage_per_run_switch'], 1e-12) for k in keys], 0.38, color=c, label=nm)
ax[1].set_yscale('log'); ax[1].set_xticks(x); ax[1].set_xticklabels([label[k] for k in keys], rotation=20, fontsize=8)
ax[1].set(title='1回あたりの寿命消費（Bayerer モデル、相対比較用）', ylabel='寿命消費 / 回'); ax[1].legend()
save(fig, 'f6_lifetime.png')

# ---- summary ------------------------------------------------------------------------------------------------
summary = {'note': 'Representative / estimated parameters (vehicle, motor, devices, cooling). For method demonstration, not design sign-off.',
           'design_SiC': dS.label, 'design_IGBT': dI.label,
           'missions': {k: {nm: summ[(k, nm)] for nm in ('SiC', 'IGBT')} for k in order},
           'fsw_sweep_okayama': sweep, 'coolant_sweep_kuragari_SiC': cool, 'runtime_s': round(time.time() - t_start, 1)}
with open(os.path.join(OUT, 'summary.json'), 'w', encoding='utf-8') as fh:
    json.dump(summary, fh, indent=2, ensure_ascii=False)

# ---- HTML report ----------------------------------------------------------------------------------------------
def row(k):
    a, b = summ[(k, 'SiC')], summ[(k, 'IGBT')]
    eff = lambda s: '—' if k == 'hill_hold_30pct' else f"{s['inverter_eff_motoring'] * 100:.2f}"
    reg = lambda s: '—' if not s['inverter_eff_regen'] else f"{s['inverter_eff_regen'] * 100:.2f}"
    tj = lambda s: f"{s['Tj_switch_max_avg']:.0f} / <b>{s['Tj_hottest_peak']:.0f}</b>"
    warn = lambda s: ' class="ng"' if s['Tj_hottest_peak'] > 175 else ''
    return (f"<tr><th>{label[k]}</th><td>{a['duration_s']:.0f}</td><td>{a['peak_phase_current_A']:.0f}</td>"
            f"<td>{eff(a)}</td><td>{eff(b)}</td><td>{reg(a)}</td><td>{reg(b)}</td><td>{a['inverter_loss_Wh']:.0f}</td><td>{b['inverter_loss_Wh']:.0f}</td>"
            f"<td{warn(a)}>{tj(a)}</td><td{warn(b)}>{tj(b)}</td></tr>")
html = open(os.path.join(os.path.dirname(__file__), 'report_template.html'), encoding='utf-8').read()
html = html.replace('{{ROWS}}', '\n'.join(row(k) for k in order))
s_ok = summ[('okayama_lap_model3', 'SiC')]; i_ok = summ[('okayama_lap_model3', 'IGBT')]
life = lambda s: 1 / max(s['damage_per_run_switch'], 1e-15)
html = html.replace('{{LIFE_RATIO}}', f"{life(s_ok) / life(i_ok):.0f}")
def _sw_cells(x):
    ng = ' class="ng"' if x['Tj_max'] > 175 else ''
    return f"<td>{x['loss_Wh']:.1f}</td><td>{x['eff'] * 100:.2f}</td><td{ng}>{x['Tj_max']:.0f}</td>"
_swd = {(x['device'], x['f_sw_kHz']): x for x in sweep}
html = html.replace('{{SWEEP}}', ''.join(f"<tr><td>{f / 1000:.0f}</td>{_sw_cells(_swd[('SiC', f / 1000)])}{_sw_cells(_swd[('IGBT', f / 1000)])}</tr>" for f in fsw_list))
S = lambda k, nm='SiC': summ[(k, nm)]
sw = {(x['device'], x['f_sw_kHz']): x for x in sweep}; cl = {x['coolant']: x for x in cool}
V = {'ok_loss_S': f"{S('okayama_lap_model3')['inverter_loss_Wh']:.0f}", 'ok_loss_I': f"{S('okayama_lap_model3', 'IGBT')['inverter_loss_Wh']:.0f}",
     'ok_eff_S': f"{S('okayama_lap_model3')['inverter_eff_motoring'] * 100:.1f}", 'ok_eff_I': f"{S('okayama_lap_model3', 'IGBT')['inverter_eff_motoring'] * 100:.1f}",
     'ok_tj_S': f"{S('okayama_lap_model3')['Tj_hottest_peak']:.0f}", 'ok_tj_I': f"{S('okayama_lap_model3', 'IGBT')['Tj_hottest_peak']:.0f}",
     'ok_ipk': f"{S('okayama_lap_model3')['peak_phase_current_A']:.0f}", 'ok_cyc': f"{S('okayama_lap_model3')['thermal_cycles_over_2K']}",
     'ku_tj_S': f"{S('kuragari_attack_model3')['Tj_hottest_peak']:.0f}", 'ku_tj_I': f"{S('kuragari_attack_model3', 'IGBT')['Tj_hottest_peak']:.0f}",
     'ku_loss_S': f"{S('kuragari_attack_model3')['inverter_loss_Wh']:.0f}", 'ku_loss_I': f"{S('kuragari_attack_model3', 'IGBT')['inverter_loss_Wh']:.0f}",
     'kn_reg_I': f"{S('kuragari_normal_model3', 'IGBT')['inverter_eff_regen'] * 100:.1f}", 'kn_reg_S': f"{S('kuragari_normal_model3')['inverter_eff_regen'] * 100:.1f}",
     'cond_S': f"{S('okayama_lap_model3')['share_conduction'] * 100:.0f}", 'cond_I': f"{S('okayama_lap_model3', 'IGBT')['share_conduction'] * 100:.0f}",
     'hh_avg_S': f"{S('hill_hold_30pct')['Tj_switch_max_avg']:.0f}", 'hh_pk_S': f"{S('hill_hold_30pct')['Tj_hottest_peak']:.0f}",
     'hh_avg_I': f"{S('hill_hold_30pct', 'IGBT')['Tj_switch_max_avg']:.0f}", 'hh_pk_I': f"{S('hill_hold_30pct', 'IGBT')['Tj_hottest_peak']:.0f}",
     'hh_ipk': f"{S('hill_hold_30pct')['peak_phase_current_A']:.0f}",
     'sw_S_loss': f"{(sw[('SiC', 30.0)]['loss_Wh'] / sw[('SiC', 10.0)]['loss_Wh'] - 1) * 100:.0f}", 'sw_S_dT': f"{sw[('SiC', 30.0)]['Tj_max'] - sw[('SiC', 10.0)]['Tj_max']:.0f}",
     'sw_I5_tj': f"{sw[('IGBT', 5.0)]['Tj_max']:.0f}",
     'cool_dT': f"{cl[75.0]['Tj_max'] - cl[65.0]['Tj_max']:.1f}", 'cool_dmg': f"{cl[75.0]['damage'] / cl[65.0]['damage']:.2f}",
     'cool_85_tj': f"{cl[85.0]['Tj_max']:.0f}", 'cool_85_dmg': f"{cl[85.0]['damage'] / cl[65.0]['damage']:.2f}"}
for k_, v_ in V.items():
    html = html.replace('{{' + k_ + '}}', v_)
html = html.replace('{{DATE}}', time.strftime('%Y-%m-%d'))
html = html.replace('{{RUNTIME}}', f"{time.time() - t_start:.0f}")
with open(os.path.join(OUT, 'report.html'), 'w', encoding='utf-8') as fh:
    fh.write(html)
print(json.dumps({k: {nm: (summ[(k, nm)]['inverter_loss_Wh'], summ[(k, nm)]['Tj_hottest_peak']) for nm in ('SiC', 'IGBT')} for k in order}, ensure_ascii=False, indent=1))
print('runtime', round(time.time() - t_start, 1))
