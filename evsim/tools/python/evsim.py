"""evsim を Python から回す（2026-12-11）。

Node.js（18 以上）が入っていれば、追加のパッケージは要らない（pandas があれば表にもできる）。

    from evsim import run, sweep
    out = run([{"car": "m3", "course": "oka_lim"},
               {"car": "m3", "course": "oka_lim", "set": {"veh.fr*": 1.05}}])
    print(out[0]["res"]["lap"], out[1]["res"]["lap"])

入出力の形は tools/SCHEMA.md。

2026-12-12 追加：
  - params（evsim-params/1）：Python で合わせた係数を JSON に保存して、シムに戻す（save_params / load_params、run の "params"）
  - export_preset：設定を当てた車を、ブラウザの「自作の車」に読み込めるファイル（evsim-presets）にする
  - 実走の記録："log": "記録.csv" で、シムとの速度の差（RMS）と、距離にそろえた記録が返る
  - fit：いくつかの係数を、まとめて並列に回しながら絞り込んで合わせる（scipy 不要）
  - resample / to_modelica_table：距離か時間にそろえる、OpenModelica の CombiTimeTable 用の表に書く
"""
from __future__ import annotations
import json
import os
import shutil
import subprocess
from itertools import product
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]          # evsim フォルダ
CLI = ROOT / "tools" / "evsim_cli.mjs"


def _node() -> str:
    n = os.environ.get("EVSIM_NODE") or shutil.which("node")
    if not n:
        raise RuntimeError("node が見つかりません。Node.js を入れるか、環境変数 EVSIM_NODE に node の場所を書いてください")
    return n


def run(runs: list[dict], base: dict | None = None, course_files: list[str] | None = None,
        workers: int | None = None, timeout: float | None = None, full: bool = False):
    """走りを並べて回し、結果のリスト（runs と同じ順）を返す。full=True なら出力の JSON 全体を返す。"""
    runs = [_abs_paths(r) for r in runs]
    inp = {"format": "evsim-run/1", "runs": runs}
    if base:
        inp["base"] = _abs_paths(base)
    if course_files:
        inp["courseFiles"] = [str(Path(f).resolve()) for f in course_files]
    args = [_node(), str(CLI), "-"]
    if workers:
        args += ["--workers", str(workers)]
    p = subprocess.run(args, input=json.dumps(inp, ensure_ascii=False), capture_output=True,
                       text=True, encoding="utf-8", cwd=ROOT, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError("evsim_cli が止まりました:\n" + p.stderr[-3000:])
    out = json.loads(p.stdout)
    return out if full else out["runs"]


def sweep(base: dict, grid: dict[str, list], **kw):
    """grid の全組み合わせを回す。例: sweep({"car":"m3","course":"oka_lim"}, {"veh.fr*":[.95,1,1.05], "tgt.m":[1700,1800]})"""
    keys = list(grid)
    runs = []
    for vals in product(*(grid[k] for k in keys)):
        s = dict(zip(keys, vals))
        runs.append({"id": json.dumps(s, ensure_ascii=False), "set": s})
    res = run(runs, base=base, **kw)
    rows = []
    for r in res:
        row = dict(json.loads(r["id"]))
        row.update({k: v for k, v in (r.get("res") or {}).items() if not isinstance(v, (list, dict))})
        row["ok"] = r["ok"]
        row["err"] = r.get("err")
        for dev, d in (r.get("life") or {}).items():
            if isinstance(d, dict):
                row[f"life_{dev}_D"] = d.get("D")
        rows.append(row)
    try:
        import pandas as pd  # あれば表で返す
        return pd.DataFrame(rows)
    except ImportError:
        return rows


def trace_table(r: dict):
    """trace（走りの記録）を列名つきの行のリストに（pandas があれば DataFrame）。"""
    tr = r["trace"]
    rows = [dict(zip(tr["cols"], row)) for row in tr["rows"]]
    try:
        import pandas as pd
        return pd.DataFrame(rows)
    except ImportError:
        return rows


# ---------------------------------------------------------------- 2026-12-12 追加
def _abs_paths(r: dict) -> dict:
    """params と log のファイルの場所を、Python から見た絶対パスにする（CLI は evsim フォルダで動くため）。"""
    r = dict(r)
    if isinstance(r.get("log"), (str, os.PathLike)):
        r["log"] = str(Path(r["log"]).resolve())
    p = r.get("params")
    if p is not None:
        ps = p if isinstance(p, list) else [p]
        ps = [str(Path(q).resolve()) if isinstance(q, (str, os.PathLike)) else q for q in ps]
        r["params"] = ps if isinstance(p, list) else ps[0]
    return r


def save_params(path, set: dict | None = None, opt: dict | None = None, car: str | None = None,
                meta: dict | None = None) -> dict:
    """合わせた係数を evsim-params/1 の JSON に保存する。run の "params" にそのまま渡せる。
    例: save_params("fit_m3.json", {"veh.fr*": 1.04}, {"planMul": 0.92}, car="m3", meta={"name": "岡山 12/14"})"""
    import datetime
    o = {"format": "evsim-params/1"}
    if car:
        o["car"] = car
    o["set"] = dict(set or {})
    if opt:
        o["opt"] = dict(opt)
    m = {"created": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "by": "python"}
    m.update(meta or {})
    o["meta"] = m
    Path(path).write_text(json.dumps(o, ensure_ascii=False, indent=1), encoding="utf-8")
    return o


def load_params(path) -> dict:
    o = json.loads(Path(path).read_text(encoding="utf-8"))
    if o.get("format", "evsim-params/1") != "evsim-params/1":
        raise ValueError("evsim-params/1 のファイルではありません: " + str(path))
    return o


def export_preset(path, cars: list[tuple[str, dict]]) -> dict:
    """設定を当てた車を、ブラウザの「自作の車」に読み込めるファイル（evsim-presets）に書く。
    cars = [("名前", {"car": "m3", "params": "fit_m3.json"}), ...]
    ※ 運転の余裕（planMul）などの走らせ方（opt）は車のデータに入らないので、ブラウザでは別に設定する。"""
    import datetime
    res = run([{**r, "id": n, "norun": True} for n, r in cars])
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    out = {"kind": "evsim-presets", "ver": 1, "t": now, "cars": [], "parts": {}, "meta": {"by": "python evsim.export_preset", "opt_not_included": {}}}
    for r in res:
        if not r.get("ok"):
            raise RuntimeError(f"{r.get('id')}: {r.get('err')}")
        out["cars"].append({"n": r["id"], "cls": r["S"].get("cls"), "t": now, "S": r["S"]})
        if r.get("opt"):
            out["meta"]["opt_not_included"][r["id"]] = r["opt"]
    Path(path).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def _table(rows):
    try:
        import pandas as pd
        return pd.DataFrame(rows)
    except ImportError:
        return rows


def log_table(r: dict):
    """"log" を付けた走りの結果から、距離にそろえた実走の記録（s m・v km/h・alt m）を表にする。"""
    lg = r["log"]
    return _table([dict(zip(lg["cols"], row)) for row in lg["sv"]])


def resample(rows, on: str = "s", step: float = 5.0, cols: list[str] | None = None, only_meas: bool = True):
    """記録（trace_table の行、または dict のリスト）を、距離 s か時刻 t の等間隔にそろえる（線形補間）。
    シムと実走を同じ距離で比べるとき、Modelica に渡す前などに使う。"""
    if hasattr(rows, "to_dict"):
        rows = rows.to_dict("records")
    if only_meas and rows and "meas" in rows[0]:
        rows = [r for r in rows if r.get("meas")]
    rows = [r for r in rows if r.get(on) is not None]
    rows.sort(key=lambda r: r[on])
    # 同じ値が続く点を除く（止まっている間など）
    u = []
    for r in rows:
        if not u or r[on] > u[-1][on]:
            u.append(r)
    if len(u) < 2:
        return _table([])
    cols = cols or [k for k, v in u[0].items() if k != on and isinstance(v, (int, float))]
    out, j, x = [], 0, u[0][on]
    while x <= u[-1][on] + 1e-9:
        while j < len(u) - 2 and u[j + 1][on] < x:
            j += 1
        a, b = u[j], u[j + 1]
        w = (x - a[on]) / ((b[on] - a[on]) or 1)
        row = {on: round(x, 6)}
        for c in cols:
            va, vb = a.get(c), b.get(c)
            row[c] = None if va is None or vb is None else va + (vb - va) * w
        out.append(row)
        x += step
    return _table(out)


def to_modelica_table(rows, path, cols: list[str], name: str = "tab1", time_col: str = "t"):
    """OpenModelica（Modelica.Blocks.Sources.CombiTimeTable）が読める文字の表（#1 形式）に書く。
    1列目は time_col（既定 t、秒）。CombiTimeTable では tableOnFile=true, tableName=name, fileName=path。
    ※ この形式は Modelica 標準ライブラリの説明どおりに書いているが、OpenModelica で読めるかはまだ確かめていない。"""
    if hasattr(rows, "to_dict"):
        rows = rows.to_dict("records")
    data, last = [], None
    for r in rows:
        t = r.get(time_col)
        if t is None or (last is not None and t <= last):
            continue  # 時刻は増える向きだけ
        vals = [r.get(c) for c in cols]
        if any(v is None for v in vals):
            continue
        data.append([t] + vals)
        last = t
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("#1\n")
        f.write(f"# evsim: columns = {time_col}, " + ", ".join(cols) + "\n")
        f.write(f"double {name}({len(data)},{len(cols) + 1})\n")
        for row in data:
            f.write(" ".join(f"{v:.6g}" for v in row) + "\n")
    return len(data)


def fit(make_run, cost, bounds: dict[str, tuple[float, float]], n: int = 5, rounds: int = 3,
        shrink: float = 0.4, workers: int | None = None, verbose: bool = True):
    """係数を合わせる（まとめて並列に回す格子探索を、良いところへ狭めながら rounds 回）。scipy は要らない。
      make_run(x: dict) -> 走り（dict）     x は {"veh.fr*": 1.02, "opt.planMul": 0.9} のような値
      cost(r: dict) -> 数値（小さいほど良い。走れなかったら float("inf") など）
      bounds = {"veh.fr*": (0.85, 1.15), "opt.planMul": (0.8, 1.0)}
    戻り値: {"x": いちばん良い値, "cost": その値, "history": [(x, cost), ...]}
    1回の計算に数秒かかるので、n=5・2個の係数・3回で 75 本ほど（4コアで数分）。"""
    keys = list(bounds)
    lo = {k: float(bounds[k][0]) for k in keys}
    hi = {k: float(bounds[k][1]) for k in keys}
    hist, best = [], (None, float("inf"))
    seen = {}
    for rd in range(rounds):
        axes = [[lo[k] + (hi[k] - lo[k]) * i / (n - 1) for i in range(n)] for k in keys]
        pts = [dict(zip(keys, (round(q, 6) for q in v))) for v in product(*axes)]
        todo = [p for p in pts if tuple(round(p[k], 9) for k in keys) not in seen]
        if todo:
            res = run([{**make_run(p), "id": str(i)} for i, p in enumerate(todo)], workers=workers)
            for p, r in zip(todo, res):
                try:
                    c = float(cost(r)) if r.get("ok") else float("inf")
                except Exception:
                    c = float("inf")
                seen[tuple(round(p[k], 9) for k in keys)] = c
                hist.append((p, c))
                if c < best[1]:
                    best = (p, c)
        if verbose:
            print(f"  {rd + 1}回目: {len(todo)} 本、いちばん良い {best[0]} → {best[1]:.4g}")
        if best[0] is None:
            break
        for k in keys:  # いちばん良い点のまわりに狭める（元の範囲からははみ出さない）
            w = (hi[k] - lo[k]) * shrink / 2
            c = min(max(best[0][k], float(bounds[k][0]) + w), float(bounds[k][1]) - w)
            lo[k], hi[k] = c - w, c + w
    return {"x": best[0], "cost": best[1], "history": hist}


def split_x(x: dict) -> tuple[dict, dict]:
    """fit の結果 {"veh.fr*":…, "opt.planMul":…} を、save_params に渡す set と opt に分ける。"""
    st = {k: v for k, v in x.items() if not k.startswith("opt.")}
    op = {k[4:]: v for k, v in x.items() if k.startswith("opt.")}
    return st, op
