"""車のデータの検査：単位と範囲（pydantic）、値どうしのつじつま（pint で単位をつけて計算）。

    python carcheck.py 入力.json 出力.json
"""
from __future__ import annotations

import math

import numpy as np

from common import run, torque

# 項目：説明、単位、ふつうの範囲、出どころ（公表＝メーカーの諸元にある値、推定＝このツールで決めた値）
F = {"L": ("ホイールベース", "mm", 2000, 3600, "公表"), "T": ("トレッド", "mm", 1200, 1800, "公表"), "tr": ("車輪の半径", "mm", 250, 380, "公表（タイヤの寸法から）"), "CdA": ("空気抵抗の面積", "m²", 0.35, 1.6, "推定（Cd が公表の車は半分公表）"), "crr": ("転がり抵抗", "", 0.005, 0.02, "推定"),
     "h": ("重心の高さ", "mm", 200, 800, "推定"), "fr": ("グリップ", "", 0.7, 2.2, "推定"), "Cf": ("前タイヤの硬さ", "N/rad", 3e4, 3e5, "推定"), "Cr": ("後タイヤの硬さ", "N/rad", 3e4, 3.5e5, "推定"), "bF": ("ブレーキの前の割合", "", 0.45, 0.85, "推定"), "kf": ("前ばね", "N/mm", 10, 400, "推定"), "kr": ("後ばね", "N/mm", 10, 400, "推定"),
     "zeta": ("減衰比", "", 0.15, 1.0, "推定"), "vmax": ("最高速", "km/h", 90, 400, "公表"), "etaM": ("モーターの効率（一定値）", "", 0.8, 0.98, "推定"), "m": ("車重", "kg", 500, 2800, "公表＋積んだ部品"), "Iz": ("ヨーの慣性", "kg·m²", 400, 5500, "推定")}


def schema():
    from pydantic import Field, create_model
    return create_model("Car", **{k: (float, Field(ge=a, le=b)) for k, (_, _, a, b, _) in F.items()})


def build(job):
    import pint
    from pydantic import ValidationError
    U = pint.UnitRegistry()
    c = job["car"]
    bad = {}
    try:
        schema()(**{k: c[k] for k in F})
    except ValidationError as e:
        bad = {x["loc"][0]: x for x in e.errors()}
    rows = [[f"{F[k][0]}（{F[k][4]}）", f"{c[k]:g} {F[k][1]}　← ふつうは {F[k][2]:g}〜{F[k][3]:g}"] for k in bad]
    m, L, a = c["m"] * U.kg, c["L"] * U.mm, c["a"] * U.mm
    b = L - a
    g = 9.81 * U.m / U.s ** 2
    R = c["tr"] * U.mm
    v = c["vmax"] * U.km / U.hour
    chk = []

    def add(name, val, lo, hi, unit="", why=""):
        x = val.to(unit).magnitude if unit else float(val.to_base_units().magnitude if hasattr(val, "to_base_units") else val)
        ok = lo <= x <= hi
        chk.append((ok, [("" if ok else "要確認：") + name, f"{x:.2f} {unit.replace('_', ' ')}".strip() + ("" if ok else f"　← ふつうは {lo:g}〜{hi:g}。{why}")]))
    add("ヨーの慣性 ÷（車重×前の距離×後の距離）", c["Iz"] * U.kg * U.m ** 2 / (m * a * b), 0.75, 1.25, why="重さの散らばり方が、車の形と合っていない疑い")
    for n, k, f in (("前", c["kf"], b / L), ("後", c["kr"], a / L)):
        ms = (m * f / 2).to("kg") - c["mu"] * U.kg
        add(f"{n}の上下の固有振動数", ((k * U.N / U.mm / ms) ** 0.5).to("1/s").magnitude / 2 / math.pi * U.Hz, 0.9, 6.0, "Hz", "ばねか車重の単位の間違いの疑い")
    need = (0.6 * U.kg / U.m ** 3 * c["CdA"] * U.m ** 2 * v ** 3 + c["crr"] * m * g * v).to("kW")
    have = c["P"] * U.kW
    if c["P"] > 0:
        add("最高速で走るのに要る出力 ÷ 出力", need / have, 0.1, 1.05, why="出力が足りず、その最高速は出ない")
    ice = job.get("ice")
    if ice:
        n = np.linspace(1000, ice["redline"], 200)
        p = (torque(ice, n) * U.N * U.m * n * U.rpm).to("kW").magnitude.max() * U.kW
        if c["P"] > 0:
            add("トルクの表から出した最大出力 ÷ 公表の出力", p / have, 0.95, 1.06, why="トルクの表と出力が合っていない")
        top = (ice["redline"] * U.rpm / ice["gears"][-1] / ice["final"]).to("rad/s").magnitude / U.s * R
        add("トップギアで回せる最高の速さ ÷ 最高速", top / v, 0.98, 2.2, why="ギアの比か最高速の間違い")
    else:
        for n, P, T in (("前", c["pF"], c["tqF"]), ("後", c["pR"], c["tqR"])):
            if P > 0 and T > 0:
                add(f"{n}モーター：一番大きい出力が出始める速さ", (P * U.kW / (T * U.N * U.m) * R).to("km/hour"), 15, 130, "km/hour", "トルクと出力の組み合わせ")
    fb = float(b / L) + c["fr"] * c["h"] / c["L"]
    add("ブレーキの前の割合 − 限界で止まるときの前の荷重の割合", c["bF"] - fb, -0.06, 0.15, why="マイナスが大きいと、後輪が先にロックする")
    add("後のタイヤの硬さ÷荷重 と 前の比", (c["Cr"] / float(a / L)) / (c["Cf"] / float(b / L)), 0.97, 1.6, why="1 より小さいと、高速で不安定")
    ng = [r for ok, r in chk if not ok]
    est = [k for k in F if F[k][4].startswith("推定")]
    return {"kpis": [["範囲の検査", f"{len(F)} 項目のうち、外れ {len(bad)}"], ["つじつまの検査", f"{len(chk)} 項目のうち、要確認 {len(ng)}"], ["値の出どころ", f"公表 {len(F) - len(est)}、推定 {len(est)}"]] + rows + ng + [r for ok, r in chk if ok], "charts": [],
            "notes": ["「ふつうの範囲」は Claude の見積もりで、外れていても間違いとは限りません（レース車など）。", "推定の項目：" + "、".join(F[k][0] for k in est) + "。"] + ([] if ice else ["モーターの効率は、走りの計算では損失の表（回転とトルクごと）を使っています。一定値は、表を使わない設定のときだけ効きます。"])}


if __name__ == "__main__":
    run(build)
