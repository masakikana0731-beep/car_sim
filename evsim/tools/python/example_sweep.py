"""例：Model 3 の岡山限界で、タイヤのグリップと車重を振ってラップと電費を見る。
    python tools/python/example_sweep.py
"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from evsim import run, sweep, trace_table

if __name__ == "__main__":
    t = sweep({"car": "m3", "course": "oka_lim"}, {"veh.fr*": [0.95, 1.0, 1.05], "tgt.m": [1700, 1800, 1900]})
    print(t if not isinstance(t, list) else "\n".join(str(r) for r in t))
    # 走りの記録（0.5 秒おき）と、インバーターの寿命の消費
    r = run([{"car": "m3", "course": "oka_lim", "trace": 0.5, "life": True}])[0]
    print("SiC の 1周あたり寿命消費 D =", r["life"]["SiC"]["D"])
    tr = trace_table(r)
    print(tr[:5] if isinstance(tr, list) else tr.head())
