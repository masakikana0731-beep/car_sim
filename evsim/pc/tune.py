"""セッティングと変速の自動探索（Optuna）。走りの計算は、PC の Node.js でブラウザ版と同じ式を動かす。

    python tune.py 入力.json 出力.json

tune：ばね・スタビ・減衰・ブレーキ配分・（エンジン車は）最終減速比を今の値の近くで変え、ラップが一番短い組み合わせを探す。
shift：燃費寄りの変速の回転（上げる・下げる）を変え、WLTC の燃料が一番少ない組み合わせを探す。
"""
from __future__ import annotations

import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
# 項目、名前、幅（±割合）、単位の書き方
SETUP = [("kf", "前ばね", 0.25, "{:.1f} N/mm"), ("kr", "後ばね", 0.25, "{:.1f} N/mm"), ("arb", "スタビの強さ", 0.4, "{:.0f}"), ("arbF", "スタビの前の割合", 0.25, "{:.2f}"), ("zeta", "減衰比", 0.4, "{:.2f}"), ("bF", "ブレーキの前の割合", 0.12, "{:.3f}"), ("ice.final", "最終減速比", 0.10, "{:.2f}")]
SHIFT = [("ecoUp", "上げる回転（アクセル0）", 1200, 2400, 1800), ("ecoUpK", "上げる回転の増え方（全開で＋）", 1200, 4200, 3000), ("ecoDn", "下げる回転（アクセル0）", 900, 1500, 1100), ("ecoDnK", "下げる回転の増え方（全開で＋）", 500, 2400, 1500)]


def node() -> str | None:
    """Node.js の場所。PC に入っていればそれ、なければ pip で入れた nodejs-wheel-binaries のもの。"""
    try:
        import nodejs_wheel
        d = Path(nodejs_wheel.__file__).parent
        own = next((str(p) for p in (d / "node.exe", d / "bin" / "node") if p.exists()), None)
    except ImportError:
        own = None
    return shutil.which("node") or own


class Pool:
    """Node を必要な数だけ起こしておき、走りを渡す。"""
    def __init__(self, n):
        self.q: queue.Queue = queue.Queue()
        self.ps = [subprocess.Popen([node(), str(HERE / "tune_run.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") for _ in range(n)]
        for p in self.ps:
            threading.Thread(target=self.work, args=(p,), daemon=True).start()

    def work(self, p):
        while True:
            job, box, done = self.q.get()
            p.stdin.write(json.dumps(job) + "\n")
            p.stdin.flush()
            box.update(json.loads(p.stdout.readline() or '{"err":"Node が止まりました"}'))
            done.set()

    def map(self, jobs):
        w = [(j, {}, threading.Event()) for j in jobs]
        for x in w:
            self.q.put(x)
        for x in w:
            x[2].wait()
        return [x[1] for x in w]

    def close(self):
        for p in self.ps:
            p.stdin.close()


def search(space, score, run_many, n, batch):
    """space：{名前: (下, 上, 今)}。今の値から始め、batch 本ずつ並べて n 回試す。"""
    import optuna
    optuna.logging.set_verbosity(optuna.logging.ERROR)
    st = optuna.create_study(sampler=optuna.samplers.TPESampler(seed=1, multivariate=True, constant_liar=True, n_startup_trials=max(10, n // 4)))
    st.enqueue_trial({k: v[2] for k, v in space.items()})
    log, base = [], None
    while len(log) < n:
        T = [st.ask() for _ in range(min(batch, n - len(log)))]
        X = [{k: t.suggest_float(k, v[0], v[1]) for k, v in space.items()} for t in T]
        for t, x, r in zip(T, X, run_many(X)):
            base = base or r
            y = score(r, base)
            st.tell(t, y if y is not None else None, state=None if y is not None else optuna.trial.TrialState.FAIL)
            log.append((x, y, r))
        print(json.dumps({"p": round(len(log) / n * 0.98, 3)}), flush=True)
    try:
        imp = optuna.importance.get_param_importances(st, evaluator=optuna.importance.PedAnovaImportanceEvaluator())
    except Exception:       # 寄与の計算に足りない・ライブラリの都合のときは、出さないだけ
        imp = {}
    return log, imp


def main():
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    t0, S, tune = time.time(), job["S"], job["kind"] == "tune"
    v, W = S["veh"], max(1, min(12, (os.cpu_count() or 2) - 2))
    if tune:
        get = lambda k: (S.get("ice") or {}).get("final") if k == "ice.final" else v.get(k)
        P = [(k, n, f) for k, n, w, f in SETUP if isinstance(get(k), (int, float)) and get(k) > 0]
        wid = {k: w for k, _, w, _ in SETUP}
        sp = {k: (get(k) * (1 - wid[k]), min(get(k) * (1 + wid[k]), 0.95 if k in ("arbF", "bF") else 1e9), get(k)) for k, _, _ in P}
        run, n, tmax = {**job["spec"], "laps": 1}, 72, 900
    else:
        P, sp = [(k, n, "{:.0f} rpm") for k, n, *_ in SHIFT], {k: (a, b, v.get(k) or c) for k, _, a, b, c in SHIFT}
        run, n, tmax = {"cycle": "wltc"}, 48, 2000

    def score(r, base):
        if r.get("err") or r["failed"]:
            return None
        if not tune:
            return r.get("fuel")
        return r["lap"] + 20 * max(0.0, r["off"] - max(base["off"], 0.0) - 0.05)        # 今より道からはみ出す組み合わせは選ばない
    n = int(os.environ.get("EVSIM_TUNE_N") or n)        # 動作確認のときだけ、回数を減らす
    pool, out = Pool(W), {"ok": False, "fail": None, "lap": None, "offMax": None}
    try:
        log, imp = search(sp, score, lambda X: pool.map([{"S": S, "run": run, "set": x, "tmax": tmax} for x in X]), n, W)
        if log[0][1] is None:
            raise RuntimeError("今の設定で走り切れませんでした：" + str(log[0][2].get("err") or ""))
        ok = [q for q in log if q[1] is not None]
        x, y, r = min(ok, key=lambda q: q[1])
        b = log[0]
        if tune:
            k = [["今の設定", f"{b[2]['lap']:.2f} 秒"], ["見つかった一番速い組み合わせ", f"{r['lap']:.2f} 秒（{r['lap'] - b[2]['lap']:+.2f} 秒）"]]
        else:
            k = [["今の変速", f"{b[1]:.3f} L"], ["見つかった一番少ない燃料", f"{y:.3f} L（{(y / b[1] - 1) * 100:+.1f} %）"]]
        k += [[n_, f"{f.format(sp[q][2])} → {f.format(x[q])}"] for q, n_, f in P] + [["試した回数（走り切れず）", f"{len(log)}（{len(log) - len(ok)}）回"]]
        best, run_best = 1e9, []
        for q in log:
            best = min(best, q[1] if q[1] is not None else 1e9)
            run_best.append(round(best, 3))
        nm = {q: n_ for q, n_, _ in P}
        bars = [{"title": "結果への効きやすさ（目安）", "items": [[nm[q], round(float(s), 3), f"{s * 100:.0f}%"] for q, s in imp.items()]}] if imp else []
        notes = ["ブラウザ版と同じ物理・同じ運転で走らせた結果です。運転の仕方や推定値（タイヤなど）が変わると、よい組み合わせも変わります。"]
        notes += ["0.1 秒くらいの差は、運転のばらつきと見分けがつきません。", "変えた範囲は今の値の ±10〜40% です。乗り心地や部品の有無は見ていません。"] if tune else ["冷間始動や変速の回数のわずらわしさは見ていません。", "低い回転ばかりだと、実車ではこもり音や振動で使えないことがあります。"]
        out.update(ok=True, report={"kpis": k, "bars": bars, "charts": [{"title": "それまでの一番よい値", "xl": "試した回数", "yl": "秒" if tune else "L", "x": list(range(1, len(log) + 1)), "ys": [["一番よい値", run_best]]}], "notes": notes})
    except Exception as e:      # 失敗の理由を画面に出す
        out["fail"] = str(e)[:200]
    finally:
        pool.close()
    out["wall_s"] = round(time.time() - t0, 1)
    Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(json.dumps({"p": 1}), flush=True)


if __name__ == "__main__":
    main()
