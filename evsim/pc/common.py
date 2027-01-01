"""計算のファイルで共通に使う、入出力と小さな道具。"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np


def say(p):
    print(json.dumps({"p": round(float(p), 3)}), flush=True)


def run(build):
    """build(job) → report。失敗の理由は画面に出す。"""
    job, t0 = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")), time.time()
    out = {"ok": False, "fail": None, "lap": None, "offMax": None}
    try:
        out.update(ok=True, report=build(job))
    except Exception as e:
        out.update(ok=False, fail=(str(e) or type(e).__name__)[:200])
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    say(1)


def r(a, d=2):
    return [round(float(v), d) for v in np.asarray(a)]


def chart(title, xl, yl, x, *ys, n=500, d=2):
    k = max(1, len(x) // n)
    return {"title": title, "xl": xl, "yl": yl, "x": r(np.asarray(x)[::k], 3), "ys": [[a, r(np.asarray(b)[::k], d)] for a, b in ys]}


def torque(ice, rpm):
    q = np.array(ice["TQ"], float)
    return np.interp(rpm, q[:, 0], q[:, 1])


def fmep(ice, rpm):
    """摩擦平均有効圧 [Pa]（Heywood の式。ブラウザ版 ext.js と同じ）。"""
    n = np.asarray(rpm) / 1000
    return (0.97 + 0.15 * n + 0.05 * n * n) * ice["fmepK"] * 1e5
