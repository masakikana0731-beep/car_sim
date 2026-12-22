"""`evinv` command line tool (installed by `pip install -e inverter`).

    evinv check                         what is installed (Python packages and free external tools)
    evinv init  myproject               create a project folder with an example design file
    evinv run   design.yaml [-o out]    run the design (and its variants) over its missions -> CSV / JSON / HTML report
    evinv sweep design.yaml --set f_sw=5e3,1e4,2e4 --set coolant_temp=55,65,75
    evinv import mdf log.mf4 --map v=VehicleSpeed:km/h --map motor_torque=EM_Tq -o mission.csv
    evinv web                           open the browser tools (lifetime simulator, design guide) on this PC
"""
from __future__ import annotations

import argparse
import base64
import csv
import importlib
import io
import itertools
import json
import os
import shutil
import sys
import time

import numpy as np

from .project import load_config, design_from, missions_from, resolve, ROOT, DATA, MISSIONS
from .simulate import run as _run, summarise

DOCS = os.path.join(ROOT, 'docs')
KEYS = ['inverter_loss_Wh', 'inverter_eff_motoring', 'inverter_eff_regen', 'peak_phase_current_A', 'Tj_hottest_peak', 'Tj_margin_to_max',
        'damage_per_run_switch', 'cap_I_rms', 'cap_T_hs_max', 'cap_dV_pp', 'cap_life_fraction', 'infeasible_fraction']


# ------------------------------------------------------------------------------------------------ check
def cmd_check(a):
    print(f'Python {sys.version.split()[0]}  ({sys.executable})')
    pk = [('numpy', '計算（必須）'), ('matplotlib', '図（必須）'), ('yaml', '設計ファイル YAML（必須）'), ('scipy', 'MATLAB .mat の読み込み'),
          ('asammdf', 'CAN ログ（MDF4）の読み込み'), ('fmpy', 'FMU（OpenModelica など）の実行'), ('playwright', 'PDF レポート')]
    for m, role in pk:
        try:
            mod = importlib.import_module(m); print(f'  [OK] {m:<11} {getattr(mod, "__version__", ""):<10} {role}')
        except Exception:
            print(f'  [--] {m:<11} {"":<10} {role}（pip install {"pyyaml" if m == "yaml" else m}）')
    tools = [('omc', 'OpenModelica：車両・冷却系のモデル、FMU の書き出し'), ('ngspice', 'ngspice：ダブルパルス試験などの回路シミュレーション'),
             ('octave', 'GNU Octave：MATLAB 互換の解析'), ('git', 'Git：このリポジトリの更新')]
    print('外部ツール（無料、任意）:')
    for exe, role in tools:
        p = shutil.which(exe); print(f'  [{"OK" if p else "--"}] {exe:<8} {role}{"  → " + p if p else ""}')
    lt = [p for p in (r'C:\Program Files\ADI\LTspice\LTspice.exe', r'C:\Program Files\LTC\LTspiceXVII\XVIIx64.exe', '/Applications/LTspice.app') if os.path.exists(p)]
    print(f'  [{"OK" if lt else "--"}] LTspice  LTspice：回路シミュレーション（GUI）' + (f'  → {lt[0]}' if lt else ''))
    print(f'データ: {DATA}\n走行データ: {MISSIONS}\nブラウザツール: {DOCS}')


# ------------------------------------------------------------------------------------------------ init
EXAMPLE = """# evinv 設計ファイル（YAML）。ファイル名はこのファイルの隣 → inverter/data の順に探します。
name: SiC_10kHz
vehicle: vehicle_model3_estimated.json
motor: motor_ipm_estimated.json
device: sic_mosfet_representative.json
capacitor: dclink_capacitor_representative.json
f_sw: 10000          # Hz
coolant_temp: 65     # °C

# JSON の値を 1 つだけ変えるとき（部品.キー.キー）
override:
  motor.I_max_peak: 800
  # device.zth_ch.r: [0.03, 0.045]

missions:            # 評価する走行
  - csv: builtin:okayama_lap_model3.csv        # ブラウザ版の走行（inverter/missions）
  - wltc: [low, medium, high, extra_high]       # WLTC クラス 3b
  - hill_hold: {grade: 0.30, duration: 5}       # 30% 勾配で停止保持
  # - import_csv: {file: mylog.csv, columns: {t: Time, v: Speed, motor_torque: TqMot}, units: {v: km/h}}
  # - mdf: {file: mylog.mf4, channels: {v: VehicleSpeed, motor_torque: EM_Tq}, units: {v: km/h}}
  # - vdyn_csv: {file: ramp.csv, driven: [RL, RR]}

compare:             # 一緒に比べる案（基準からの差分だけ書く）
  - {name: IGBT_10kHz, device: igbt_representative.json}
  - {name: SiC_20kHz, f_sw: 20000}
"""


def cmd_init(a):
    os.makedirs(a.dir, exist_ok=True)
    f = os.path.join(a.dir, 'design.yaml')
    if os.path.exists(f) and not a.force:
        print(f'{f} はすでにあります（--force で上書き）'); return 1
    with open(f, 'w', encoding='utf-8') as fh: fh.write(EXAMPLE)
    for name in ('vehicle_model3_estimated.json', 'sic_mosfet_representative.json', 'dclink_capacitor_representative.json'):
        dst = os.path.join(a.dir, name.replace('_representative', '_mine').replace('_estimated', '_mine'))
        if not os.path.exists(dst): shutil.copy(os.path.join(DATA, name), dst)
    print(f'作成しました: {f}\n  *_mine.json は自分のデータに書き換えるためのコピーです（design.yaml で指定すると使われます）。\n  次は: evinv run {f}')


# ------------------------------------------------------------------------------------------------ run
def _fig_png(fig):
    buf = io.BytesIO(); fig.savefig(buf, format='png', dpi=110, bbox_inches='tight'); return base64.b64encode(buf.getvalue()).decode()


def run_project(cfg, out, timeseries=True, quiet=False):
    import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
    from matplotlib import font_manager
    have = {f.name for f in font_manager.fontManager.ttflist}
    jp = [f for f in ('Yu Gothic', 'Meiryo', 'MS Gothic', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans CJK JP', 'Noto Sans JP', 'IPAGothic', 'IPAexGothic', 'TakaoGothic') if f in have]
    plt.rcParams['font.family'] = jp[:1] + ['DejaVu Sans']
    if not jp and not quiet: print('  （日本語フォントが見つからないので、図の日本語が表示されないことがあります）')
    os.makedirs(out, exist_ok=True)
    variants = [None] + list(cfg.get('compare') or [])
    designs = [design_from(cfg, v) for v in variants]
    missions = missions_from(cfg, designs[0].vehicle)
    rows, res_all = [], {}
    for d in designs:
        for m in missions:
            t0 = time.time(); r = run(d, m); s = summarise(r, d)
            rows.append(dict(design=d.label, mission=m['name'], duration_s=s['duration_s'], **{k: s.get(k) for k in KEYS}))
            res_all[(d.label, m['name'])] = r
            if not quiet: print(f'  {d.label:<14} {m["name"]:<34} 損失 {s["inverter_loss_Wh"]:7.1f} Wh  Tj ピーク {s["Tj_hottest_peak"]:6.1f} °C  コンデンサ {s["cap_T_hs_max"]:5.1f} °C  ({time.time() - t0:.1f} s)')
            if timeseries:
                os.makedirs(os.path.join(out, 'timeseries'), exist_ok=True)
                cols = ['t', 'v', 'T', 'wm', 'Vdc', 'I', 'M', 'pf', 'P_ac', 'P_inv', 'P_cond', 'P_sw', 'Tj_s', 'Tj_s_peak', 'Tj_d', 'Tj_d_peak', 'T_case', 'cap_i2']
                with open(os.path.join(out, 'timeseries', f'{d.label}__{m["name"]}.csv'), 'w', newline='', encoding='utf-8') as fh:
                    w = csv.writer(fh); w.writerow(cols)
                    for row in zip(*(np.asarray(r[c]) for c in cols)): w.writerow([f'{x:.6g}' for x in row])
    with open(os.path.join(out, 'summary.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    with open(os.path.join(out, 'summary.json'), 'w', encoding='utf-8') as fh:
        json.dump({'project': cfg['name'], 'rows': rows}, fh, indent=1, ensure_ascii=False, default=float)
    # report: one figure per mission comparing the designs
    figs = []
    for m in missions:
        fig, ax = plt.subplots(3, 1, figsize=(10, 6.4), sharex=True)
        for d in designs:
            r = res_all[(d.label, m['name'])]
            ax[1].plot(r['t'], r['P_inv'] / 1000, lw=0.9, label=d.label); ax[2].plot(r['t'], r['Tj_s'], lw=1.0, label=d.label)
        r0 = res_all[(designs[0].label, m['name'])]
        ax[0].plot(r0['t'], r0['v'] * 3.6, color='k', lw=0.9); ax[0].set_ylabel('車速 [km/h]')
        ax[1].set_ylabel('インバーター損失 [kW]'); ax[1].legend(fontsize=8)
        ax[2].axhline(designs[0].device.p.get('Tj_max', 175), color='k', ls='--', lw=0.8); ax[2].set_ylabel('Tj（周期平均）[°C]'); ax[2].set_xlabel('時間 [s]')
        for a_ in ax: a_.grid(alpha=0.3)
        ax[0].set_title(m.get('desc') or m['name'], fontsize=10)
        figs.append((m['name'], _fig_png(fig))); plt.close(fig)
    th = ''.join(f'<th>{h}</th>' for h in ['案', '走行', '損失 [Wh]', '力行効率', 'Tj ピーク [°C]', 'Tj 余裕 [K]', '寿命消費（相対）', 'コンデンサ I [A]', 'コンデンサ T [°C]', 'ΔVpp [V]'])
    tr = ''.join(f"<tr><td>{r['design']}</td><td>{r['mission']}</td><td>{r['inverter_loss_Wh']:.1f}</td><td>{r['inverter_eff_motoring'] * 100:.2f}%</td>"
                 f"<td{' class=ng' if r['Tj_margin_to_max'] < 0 else ''}>{r['Tj_hottest_peak']:.1f}</td><td>{r['Tj_margin_to_max']:.1f}</td><td>{r['damage_per_run_switch']:.2e}</td>"
                 f"<td>{r['cap_I_rms']:.1f}</td><td>{r['cap_T_hs_max']:.1f}</td><td>{r['cap_dV_pp']:.1f}</td></tr>" for r in rows)
    html = f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>{cfg['name']}</title><style>
body{{font-family:'Yu Gothic','Meiryo','Hiragino Sans','Noto Sans JP',sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1d2330}}
table{{border-collapse:collapse;width:100%;font-size:13px}}th,td{{border:1px solid #d9dee8;padding:4px 7px;text-align:right}}th{{background:#eef3f2}}
td:nth-child(-n+2){{text-align:left}}td.ng{{background:#fde7e7;color:#a40000}}img{{max-width:100%}}.note{{color:#5b6475;font-size:12px}}</style></head><body>
<h1>{cfg['name']}：evinv の計算結果</h1><p class="note">{time.strftime('%Y-%m-%d %H:%M')} ／ 案 {len(designs)} × 走行 {len(missions)}。パラメータが代表値のままなら、数値は目安です。寿命消費は相対値です。</p>
<table><thead><tr>{th}</tr></thead><tbody>{tr}</tbody></table>
{''.join(f'<h2>{n}</h2><img src="data:image/png;base64,{b}">' for n, b in figs)}
<p class="note">時系列は timeseries/ フォルダ、表は summary.csv（Excel で開けます）と summary.json にあります。</p></body></html>"""
    with open(os.path.join(out, 'report.html'), 'w', encoding='utf-8') as fh: fh.write(html)
    return rows


def run(d, m):
    return _run(d, m)


def cmd_run(a):
    cfg = load_config(a.project); out = a.out or os.path.join(cfg['_dir'], 'out_' + cfg['name'])
    print(f'{cfg["name"]}: 計算中…')
    run_project(cfg, out, timeseries=not a.no_timeseries)
    print(f'結果: {os.path.join(out, "report.html")}')
    if a.pdf: _pdf(os.path.join(out, 'report.html'), os.path.join(out, 'report.pdf'))
    if a.open: import webbrowser; webbrowser.open('file://' + os.path.abspath(os.path.join(out, 'report.html')))


def _pdf(src, dst):
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print('PDF には playwright が必要です: pip install playwright && playwright install chromium'); return
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(); pg.goto('file://' + os.path.abspath(src)); pg.pdf(path=dst, format='A4', print_background=True); b.close()
    print(f'PDF: {dst}')


# ------------------------------------------------------------------------------------------------ sweep
def cmd_sweep(a):
    cfg = load_config(a.project); out = a.out or os.path.join(cfg['_dir'], 'sweep_' + cfg['name']); os.makedirs(out, exist_ok=True)
    axes = []
    for s in a.set:
        k, _, vals = s.partition('='); axes.append((k, [_num(x) for x in vals.split(',')]))
    base = {k: v for k, v in cfg.items() if k != 'compare'}
    rows = []
    for combo in itertools.product(*[v for _, v in axes]):
        var = {'name': ' '.join(f'{k}={v}' for (k, _), v in zip(axes, combo)), 'override': {}}
        for (k, _), v in zip(axes, combo):
            if '.' in k: var['override'][k] = v
            else: var[k] = v
        d = design_from(base, var)
        for m in missions_from(cfg, d.vehicle):
            s = summarise(_run(d, m), d)
            row = {k: v for (k, _), v in zip(axes, combo)}; row.update(mission=m['name'], **{k: s.get(k) for k in KEYS}); rows.append(row)
            print(f'  {var["name"]:<36} {m["name"]:<30} Tj {s["Tj_hottest_peak"]:6.1f} °C  損失 {s["inverter_loss_Wh"]:7.1f} Wh')
    with open(os.path.join(out, 'sweep.csv'), 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    print(f'結果: {os.path.join(out, "sweep.csv")}')


def _num(x):
    try: return int(x)
    except ValueError: return float(x)


# ------------------------------------------------------------------------------------------------ import
def cmd_import(a):
    from . import importers
    from .mission import load_json
    veh = load_json(resolve(a.vehicle, os.getcwd()))
    mp, un = {}, {}
    for s in a.map or []:
        k, _, rest = s.partition('='); col, _, unit = rest.partition(':'); mp[k] = col
        if unit: un[k] = unit
    if a.kind == 'csv': m = importers.from_csv(a.file, veh, mp, un, dt=a.dt)
    elif a.kind == 'mat': m = importers.from_mat(a.file, veh, mp, un, dt=a.dt)
    elif a.kind == 'mdf': m = importers.from_mdf(a.file, veh, mp, un, dt=a.dt or 0.01)
    elif a.kind == 'vdyn': m = importers.from_vdyn(a.file, veh, driven=tuple(a.driven.split(',')), dt=a.dt or 0.01)
    out = a.out or os.path.splitext(os.path.basename(a.file))[0] + '_mission.csv'
    importers.write_csv(m, out)
    print(f'書き出しました: {out}（{len(m["t"])} 点、{m["t"][-1]:.1f} s）。設計ファイルの missions に「- csv: {out}」で使えます。')


# ------------------------------------------------------------------------------------------------ web
def cmd_web(a):
    import http.server, socketserver, webbrowser, functools
    WRAP = ('<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<style>:root{color-scheme:light dark}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style></head><body>')
    INDEX = ('<!doctype html><meta charset="utf-8"><title>evinv</title><body style="font-family:sans-serif;max-width:640px;margin:40px auto">'
             '<h1>evinv（この PC 上）</h1><ul><li><a href="lifetime_explorer.html">インバーター寿命シミュレータ</a></li>'
             '<li><a href="design_guide.html">インバーター設計 入力情報ガイド</a></li><li><a href="overview.html">全体整理</a></li></ul></body>')

    class H(http.server.SimpleHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split('?')[0].split('#')[0]
            if path in ('/', '/index.html'): return self._send(INDEX.encode())
            f = os.path.join(DOCS, path.lstrip('/'))
            if f.endswith('.html') and os.path.isfile(f):
                txt = open(f, encoding='utf-8').read()
                if '<html' not in txt[:2000].lower(): txt = WRAP + txt + '</body></html>'
                return self._send(txt.encode())
            return super().do_GET()
        def _send(self, body):
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
        def log_message(self, *args): pass
    handler = functools.partial(H, directory=DOCS)
    with socketserver.ThreadingTCPServer(('127.0.0.1', a.port), handler) as srv:
        url = f'http://127.0.0.1:{a.port}/'
        print(f'ブラウザツール: {url}（終了は Ctrl+C）')
        if not a.no_browser: webbrowser.open(url)
        try: srv.serve_forever()
        except KeyboardInterrupt: pass


# ------------------------------------------------------------------------------------------------ main
def main(argv=None):
    ap = argparse.ArgumentParser(prog='evinv', description='EV インバーターの損失・熱・寿命の計算ツール')
    sp = ap.add_subparsers(dest='cmd', required=True)
    p = sp.add_parser('check', help='環境の確認'); p.set_defaults(f=cmd_check)
    p = sp.add_parser('init', help='設計ファイルのひな形を作る'); p.add_argument('dir'); p.add_argument('--force', action='store_true'); p.set_defaults(f=cmd_init)
    p = sp.add_parser('run', help='設計ファイルを計算してレポートを作る'); p.add_argument('project'); p.add_argument('-o', '--out')
    p.add_argument('--no-timeseries', action='store_true'); p.add_argument('--pdf', action='store_true'); p.add_argument('--open', action='store_true'); p.set_defaults(f=cmd_run)
    p = sp.add_parser('sweep', help='パラメータを振って一括計算'); p.add_argument('project'); p.add_argument('--set', action='append', required=True, help='f_sw=5000,10000 / device.Tj_max=150,175')
    p.add_argument('-o', '--out'); p.set_defaults(f=cmd_sweep)
    p = sp.add_parser('import', help='他ツールのデータを走行データ CSV に変換'); p.add_argument('kind', choices=['csv', 'mat', 'mdf', 'vdyn']); p.add_argument('file')
    p.add_argument('--map', action='append', help='t=Time / v=Speed:km/h / motor_torque=TqMot / motor_rpm=nMot / wheel_force=Fx / grade=Slope:%%')
    p.add_argument('--vehicle', default='vehicle_model3_estimated.json'); p.add_argument('--dt', type=float); p.add_argument('--driven', default='RL,RR'); p.add_argument('-o', '--out'); p.set_defaults(f=cmd_import)
    p = sp.add_parser('web', help='ブラウザツールをこの PC で開く'); p.add_argument('--port', type=int, default=8765); p.add_argument('--no-browser', action='store_true'); p.set_defaults(f=cmd_web)
    a = ap.parse_args(argv)
    return a.f(a) or 0


if __name__ == '__main__':
    sys.exit(main())
