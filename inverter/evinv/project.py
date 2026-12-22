"""Design projects on disk: a YAML (or JSON) file that names the parameter files, overrides single values,
lists the missions and optional variants to compare. Used by the `evinv` command (cli.py).

    name: SiC_10kHz
    vehicle: vehicle_model3_estimated.json      # file names: next to the YAML first, then inverter/data
    device: sic_mosfet_representative.json
    f_sw: 10000
    coolant_temp: 65
    override: {motor.I_max_peak: 800, device.zth_ch.r: [0.03, 0.045]}
    missions:
      - csv: builtin:okayama_lap_model3.csv     # builtin: = inverter/missions
      - wltc: [low, medium, high, extra_high]
      - hill_hold: {grade: 0.30, duration: 5}
      - import_csv: {file: log.csv, columns: {t: Time, v: Speed, motor_torque: TqMot}, units: {v: km/h}}
      - mdf: {file: log.mf4, channels: {v: VehicleSpeed, motor_torque: EM_Tq}, units: {v: km/h}}
      - vdyn_csv: {file: ramp.csv, driven: [RL, RR]}
    compare:
      - {name: IGBT, device: igbt_representative.json}
      - {name: SiC_20kHz, f_sw: 20000}
"""
from __future__ import annotations

import copy
import json
import os

from .mission import load_csv, load_json, hill_hold, smooth
from .simulate import Design, DATA

ROOT = os.path.dirname(DATA)
MISSIONS = os.path.join(ROOT, 'missions')
PARTS = ('vehicle', 'motor', 'device', 'capacitor')
DEFAULTS = dict(vehicle='vehicle_model3_estimated.json', motor='motor_ipm_estimated.json', device='sic_mosfet_representative.json',
                capacitor='dclink_capacitor_representative.json', f_sw=10000.0, coolant_temp=65.0)


def load_config(path):
    with open(path, encoding='utf-8') as fh:
        text = fh.read()
    if path.lower().endswith('.json'):
        cfg = json.loads(text)
    else:
        import yaml
        cfg = yaml.safe_load(text)
    cfg['_dir'] = os.path.dirname(os.path.abspath(path))
    cfg.setdefault('name', os.path.splitext(os.path.basename(path))[0])
    return cfg


def resolve(p, base):
    if p.startswith('builtin:'): return os.path.join(MISSIONS, p[8:])
    if os.path.isabs(p): return p
    for d in (base, DATA, MISSIONS, ROOT):
        q = os.path.join(d, p)
        if os.path.exists(q): return q
    raise FileNotFoundError(f'{p} (looked next to the project file, in {DATA} and {MISSIONS})')


def _set(d, dotted, value):
    keys = dotted.split('.')
    for k in keys[:-1]:
        d = d[int(k)] if isinstance(d, list) else d[k]
    last = keys[-1]
    if isinstance(d, list): d[int(last)] = value
    else:
        if last not in d: raise KeyError(f'override {dotted!r}: {last!r} is not a parameter here (has: {sorted(k for k in d if not k.startswith("_"))})')
        d[last] = value


def design_from(cfg, variant=None):
    """Design for the base config, or the base config with a variant's entries applied on top."""
    c = dict(DEFAULTS); c.update({k: v for k, v in cfg.items() if k != 'compare'})
    ov = dict(cfg.get('override') or {})
    if variant:
        c.update({k: v for k, v in variant.items() if k not in ('override', 'name')})
        ov.update(variant.get('override') or {})
    parts = {k: copy.deepcopy(load_json(resolve(c[k], cfg['_dir']))) for k in PARTS}
    for key, val in ov.items():
        part, _, rest = key.partition('.')
        if part not in parts: raise KeyError(f'override {key!r} must start with one of {PARTS}')
        _set(parts[part], rest, val)
    name = (variant or {}).get('name') or cfg['name']
    return Design(vehicle=parts['vehicle'], motor=parts['motor'], device=parts['device'], capacitor=parts['capacitor'],
                  f_sw=float(c['f_sw']), coolant_temp=float(c['coolant_temp']), label=name)


KINDS = ('csv', 'wltc', 'hill_hold', 'mountain', 'import_csv', 'mat', 'mdf', 'vdyn_csv')


def missions_from(cfg, vehicle):
    from . import importers, cycles
    out = []
    for m in cfg.get('missions') or [{'csv': 'builtin:okayama_lap_model3.csv'}]:
        kind = next((k for k in m if k in KINDS), None)
        if kind is None: raise ValueError(f'mission {m!r}: use one of {KINDS}')
        spec, tau = m[kind], m.get('smooth', 0.2)
        if kind == 'csv':
            ms = load_csv(resolve(spec, cfg['_dir'])); ms = smooth(ms, tau) if tau else ms
        elif kind == 'wltc':
            ms = cycles.wltc(vehicle, tuple(spec) if spec else ('low', 'medium', 'high', 'extra_high'))
        elif kind == 'hill_hold':
            ms = hill_hold(vehicle, **(spec or {}))
        elif kind == 'mountain':
            ms = cycles.mountain_road(vehicle, **(spec or {}))
        elif kind == 'import_csv':
            s = dict(spec); f = resolve(s.pop('file'), cfg['_dir']); ms = importers.from_csv(f, vehicle, **s)
        elif kind == 'mat':
            s = dict(spec); f = resolve(s.pop('file'), cfg['_dir']); ms = importers.from_mat(f, vehicle, **s)
        elif kind == 'mdf':
            s = dict(spec); f = resolve(s.pop('file'), cfg['_dir']); ms = importers.from_mdf(f, vehicle, **s)
        elif kind == 'vdyn_csv':
            s = dict(spec); f = resolve(s.pop('file'), cfg['_dir']); ms = importers.from_vdyn(f, vehicle, driven=tuple(s.get('driven', ('RL', 'RR'))))
        else:
            raise ValueError(f'unknown mission type {kind!r}')
        out.append(ms)
    return out
