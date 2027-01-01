"""推定値のぶれで、結果がどれだけ動くか（感度のSobol指数）。

    python spread.py 入力.json 出力.json

入力は minlap.py（ラップ）か battery.py（電池の温度）と同じ。推定値を幅の中で同時に振って何十回か解き、2次式で近似して、
  ・結果の 5〜95% の幅
  ・どの推定値がぶれの何割を作っているか（全効果の Sobol 指数。組み合わせの効き目も含む）
を出す。近似に使わなかった回で、近似の誤差も確かめる。幅は tools/uncert.mjs と同じ見立て（推定）で、ないものは下に書いた。
"""
from __future__ import annotations

import json
import multiprocessing as mp
import os
import sys
import threading
import time
from pathlib import Path

import numpy as np

# 名前、項目、幅（±割合）
LAP = [("タイヤのグリップ μ", "mu", 0.10), ("横Gの余裕（運転）", "lat", 0.05), ("車重", "m", 0.03), ("空気抵抗 CdA", "CdA", 0.10), ("駆動力", "F", 0.03)]
BAT = [("電池の発熱", "q", 0.30), ("電池の熱容量", "cb", 0.20), ("冷却の強さ UA", "UAb", 0.30), ("チラーの上限", "Qb", 0.30), ("走り出しの電池温度", "T0", 5.0)]   # T0 だけ ±℃


def sample(n, d, seed=1):
    """ラテン超方格：どの推定値も、幅の中をまんべんなく使う。-1〜+1。"""
    g = np.random.default_rng(seed)
    return 2 * (np.stack([g.permutation(n) for _ in range(d)], 1) + g.random((n, d))) / n - 1


def basis(x):
    d = x.shape[1]
    return np.column_stack([np.ones(len(x)), x] + [x[:, i] * x[:, j] for i in range(d) for j in range(i, d)])


def fit(x, y):
    c, *_ = np.linalg.lstsq(basis(x), y, rcond=None)
    return lambda z: basis(z) @ c


def sobol(f, d, n=20000, seed=2):
    """全効果の Sobol 指数（Jansen の式）。"""
    g = np.random.default_rng(seed)
    A, B = g.uniform(-1, 1, (n, d)), g.uniform(-1, 1, (n, d))
    fa = f(A)
    out = []
    for i in range(d):
        C = A.copy()
        C[:, i] = B[:, i]
        out.append(((fa - f(C)) ** 2).mean() / 2)
    return np.array(out) / max(fa.var(), 1e-12), fa


def _init(job):
    global JOB
    JOB = job
    me = os.getppid()

    def watch():                    # 途中で「中止」されて親が消えたら、自分も終わる
        while os.getppid() == me:
            time.sleep(2)
        os._exit(1)
    threading.Thread(target=watch, daemon=True).start()


def _lap(x):
    import minlap
    r = minlap.solve(JOB, mod={k: 1 + w * v for (_, k, w), v in zip(LAP, x)})
    return r["lap"] if r["ok"] else float("nan")


def laps(job, x):
    w = max(1, min(8, (os.cpu_count() or 2) - 1))
    y = np.zeros(len(x))
    with mp.get_context("spawn").Pool(w, _init, (job,)) as pool:
        for i, v in enumerate(pool.imap(_lap, [list(map(float, q)) for q in x])):
            y[i] = v
            print(json.dumps({"p": round((i + 1) / len(x) * 0.98, 3)}), flush=True)
    return y


def temps(job, x):
    import battery
    t, P, _ = battery.series(job)
    heat = battery.electro(job, t, P)[4]
    y = np.zeros(len(x))
    for i, q in enumerate(x):
        m = {k: v * w for (_, k, w), v in zip(BAT, q)}
        b, c = job["bat"], job["cool"]
        j = {"bat": {**b, "cb": b["cb"] * (1 + m["cb"]), "T0": b["T0"] + m["T0"]}, "cool": {**c, "UAb": c["UAb"] * (1 + m["UAb"]), "Qb": c["Qb"] * (1 + m["Qb"])}}
        y[i] = battery.loop(j, t, lambda a, T: heat(a, T) * (1 + m["q"]))[:, 0].max()
    return y


def analyse(x, y, P, unit):
    """x[0] は全部そのままの値。最後の1/6は近似に使わず、誤差を見るのに使う。"""
    ok = np.isfinite(y)
    if not ok[0] or ok.mean() < 0.8:
        raise RuntimeError(f"{len(y)} 回のうち {int((~ok).sum())} 回が解けませんでした")
    base, x, y = y[0], x[ok], y[ok]
    k = len(y) // 6
    f = fit(x[:-k], y[:-k])
    err = float(np.sqrt(((f(x[-k:]) - y[-k:]) ** 2).mean()))
    s, ys = sobol(fit(x, y), x.shape[1])
    lo, hi = np.percentile(ys, [5, 95])
    e = np.eye(len(P))
    f = fit(x, y)
    one = [abs(float((f(e[[i]]) - f(-e[[i]]))[0])) / 2 for i in range(len(P))]
    w = lambda p: f"±{p[2]:.0f} ℃" if p[1] == "T0" else f"±{p[2] * 100:.0f}%"
    bars = sorted(([f"{p[0]}（{w(p)}）", round(float(v), 3), f"{v * 100:.0f}%（±{o:.2f} {unit}）" if v >= 0.01 else f"1%未満（±{o:.2f} {unit}）"] for p, v, o in zip(P, s, one)), key=lambda b: -b[1])
    return base, lo, hi, err, bars, ys


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0, lap = time.time(), job["kind"] == "lapspread"
    P, unit, n = (LAP, "秒", 72) if lap else (BAT, "℃", 120)
    x = np.vstack([np.zeros(len(P)), sample(n, len(P))])
    out = {"ok": False, "fail": None, "lap": None, "offMax": None}
    try:
        base, lo, hi, err, bars, ys = analyse(x, (laps if lap else temps)(job, x), P, unit)
        k = [["今の値での計算", f"{base:.2f} {unit}"], ["ぶれの幅（5〜95%）", f"{lo:.2f}〜{hi:.2f} {unit}"], ["一番効いている推定値", bars[0][0]], ["近似の誤差（確かめ用の回）", f"±{err:.2f} {unit}"]]
        if not lap:
            k.insert(2, ["50 ℃（絞り始め）を超える割合", f"{(ys > 50).mean() * 100:.0f} %"])
        notes = ["ぶれの割合は、組み合わせの効き目も含むので、足しても100%になりません。", "幅（±）は「このくらい不確か」という見立てで、測ったものではありません。幅を変えると順位も変わります。"]
        notes += ["最短ラップの最適化（質点の理想値）での動き方です。タイヤの荷重の変化、ダウンフォース、温度の影響は入っていません。"] if lap else ["電池のセルは公開データの代用品です。出力を絞らない走行をくり返したものです。"]
        out.update(ok=True, report={"kpis": k, "charts": [], "bars": [{"title": "ぶれを作っている割合（かっこ内は、その値だけを幅いっぱい動かしたとき）", "items": bars}], "notes": notes})
    except Exception as e:      # 失敗の理由を画面に出す
        out["fail"] = str(e)[:200]
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
