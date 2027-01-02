"""モーターの電流制御（motulator）：インバーターのスイッチングまで入れて、トルクの立ち上がり・脈動・電流の波を出す。

    python motor.py 入力.json 出力.json

モーターの定数は、ブラウザ版が公表値（トルク・出力・最高速・電圧）から逆算したもの。磁場の計算（FEM）は、断面の寸法が公開されていないので入れていない。
"""
from __future__ import annotations

import math

import numpy as np

from common import chart, run, say

DEAD = 1e-6                       # 上下の素子が同時に入らないように空ける時間 [秒]（推定）


def machine(m):
    """逆算した定数 → motulator の形。磁石は 80 ℃、q 軸は半分くらい飽和した値。"""
    from motulator.drive import model
    psi = m["psi"] * 1e-3 * (1 + m["amag"] * (m["tmag"] - 20))
    return model.SynchronousMachinePars(n_p=int(m["pp"]), R_s=m["rs"] * 1e-3, L_d=m["ld"] * 1e-3, L_q=m["lq"] * 1e-3 * (1 - m["lqs"] / 2), psi_f=psi)


def simulate(m, rpm, T0, T1, fsw, band=None, t1=0.012, t2=0.03):
    """一定の回転で、t1 にトルクの指示を T0 → T1 にする。返り値：時刻、トルク、dq 電流、電流（1相）。"""
    from motulator.drive import model
    import motulator.drive.control.sm as sm
    par = machine(m)
    Ts = 1 / (2 * fsw)
    w = rpm * math.pi / 30
    sens = model.DriveSensors(w_M=model.Sensor(), theta_M=model.Sensor())
    drv = model.Drive(model.SynchronousMachine(par), model.ExternalRotorSpeed(w), model.VoltageSourceConverter(u_dc=m["vload"], modulator=model.CarrierComparison(t_d=DEAD)), sensors=sens)
    al = band or 2 * math.pi * fsw / 20                    # 電流制御の速さ：スイッチングの 1/20（ふつうの目安）
    c = sm.CurrentVectorController(par, sm.ReferenceGenerator(par, i_s_max=m["imax"], k_u=0.95, alpha_ref=al / 2), current_ctrl=sm.CurrentController(par, alpha_c=al), observer=sm.SpeedFluxObserver(par, T_s=Ts, sensorless=False), T_s=Ts)
    ctl = sm.VectorControlSystem(c)
    ctl.set_torque_ref(lambda t: T0 if t < t1 else T1)
    s = model.Simulation(drv, ctl, show_progress=False).simulate(t_stop=t2)
    d = s.mdl
    return d.t, np.real(d.machine.tau_M), np.asarray(d.machine.i_s_dq), np.real(d.machine.i_s_ab)


def spectrum(t, x, w0, t0):
    """整数周期ぶんを等間隔に取り直して、基本波と、それ以外の割合（ひずみ率）を返す。"""
    T = 2 * math.pi / w0
    n = max(1, int((t[-1] - t0) / T))
    g = np.linspace(t[-1] - n * T, t[-1], 8192, endpoint=False)
    f = np.abs(np.fft.rfft(np.interp(g, t, x))) / 4096
    return f[n], math.sqrt(max((f[1:] ** 2).sum() - f[n] ** 2, 0)) / f[n]


def rise(t, y, t1, a, b):
    """指示の変化の 1割 → 9割 にかかる時間 [秒]。"""
    w = t >= t1
    z = (y[w] - a) / (b - a)
    g = np.linspace(t1, t1 + 0.015, 3000)
    z = np.interp(g, t[w], z)
    i, j = np.argmax(z > 0.1), np.argmax(z > 0.9)
    return float(g[j] - g[i]) if z.max() > 0.9 else float("nan")


def build(job):
    m = job["mc"]
    lo, hi = min(3000.0, 0.3 * job["rpmMax"]), 0.8 * job["rpmMax"]
    Tl, Th = 0.5 * job["Tmax"], 0.6 * min(job["Tmax"], job["Pmax"] * 1000 / (hi * math.pi / 30))
    fs = [5e3, 8e3, 10e3, 15e3, 20e3]
    R = []
    for i, f in enumerate(fs):
        t2 = 0.012 + max(0.018, 2.2 / (m["pp"] * lo / 60))
        a = simulate(m, lo, 0.0, Tl, f, t2=t2)
        t, T, idq, ia = a
        st = t > 0.024
        I1, thd = spectrum(t, ia, m["pp"] * lo * math.pi / 30, 0.02)
        b = simulate(m, hi, 0.0, Th, f) if m["pp"] * hi / 60 * 12 < f * 2 else None
        if b:
            s2 = b[0] > 0.024
            J1, thd2 = spectrum(b[0], b[3], m["pp"] * hi * math.pi / 30, 0.024)
        R.append(dict(f=f / 1e3, rise=rise(t, T, 0.012, 0, Tl) * 1e3, rip=float(np.percentile(T[st], 99) - np.percentile(T[st], 1)) / Tl * 100, thd=thd * 100, mean=float(np.trapezoid(T[st], t[st]) / np.ptp(t[st])), I=I1,
                      rip2=float(np.percentile(b[1][s2], 99) - np.percentile(b[1][s2], 1)) / Th * 100 if b else None, thd2=thd2 * 100 if b else None, mean2=float(np.trapezoid(b[1][s2], b[0][s2]) / np.ptp(b[0][s2])) if b else None, log=a))
        say(0.95 * (i + 1) / len(fs))
    q = next(r for r in R if r["f"] == 10)
    x = lambda k: np.array([r[k] if r[k] is not None else np.nan for r in R])
    fk = np.array(fs) / 1e3
    ok = np.isfinite(x("rip2"))
    t, T, idq, ia = q["log"]
    g = np.linspace(0.010, min(t[-1], 0.026), 700)
    at = lambda y: np.interp(g, t, y)
    k = [[f"トルクの立ち上がり（{lo:.0f} rpm、0 → {Tl:.0f} N·m、10 kHz）", f"{q['rise']:.1f} ms"], ["トルクの脈動（10 kHz）", f"{q['rip']:.1f} %（幅）"], ["電流のひずみ：5／10／20 kHz", "／".join(f"{R[i]['thd']:.1f}" for i in (0, 2, 4)) + " %"],
         ["ひずみで増える巻線の熱（直流の抵抗で見て）：5／10／20 kHz", "／".join(f"{(R[i]['thd'] / 100) ** 2 * 100:.2f}" for i in (0, 2, 4)) + " %"]]
    k.append([f"高い回転（{hi:.0f} rpm、{Th:.0f} N·m、10 kHz）", f"脈動 {q['rip2']:.1f} %、ひずみ {q['thd2']:.1f} %、平均 {q['mean2']:.0f} N·m" if q["rip2"] is not None else "10 kHz では、1周期を刻むには遅すぎる"])
    return {"kpis": k, "charts": [chart(f"トルク（{lo:.0f} rpm、10 kHz）", "時間 [ms]", "N·m", (g - 0.012) * 1e3, ["トルク", at(T)], ["指示", np.where(g < 0.012, 0, Tl)], d=1), chart("電流（1相）", "時間 [ms]", "A", (g - 0.012) * 1e3, ["電流", at(ia)], d=1),
                                  chart("スイッチングの速さと脈動・ひずみ", "kHz", "%", fk, [f"トルクの脈動（{lo:.0f} rpm）", x("rip")], ["電流のひずみ", x("thd")])] + ([chart(f"高い回転（{hi:.0f} rpm）", "kHz", "%", fk[ok], ["トルクの脈動", x("rip2")[ok]], ["電流のひずみ", x("thd2")[ok]])] if ok.sum() > 1 else []),
            "notes": ["モーターの定数は、公表のトルク・出力・電圧に合うように逆算した値です（極の数と、d軸・q軸の比は代表的なモーターのまま）。", "磁石と溝の形で出るトルクの脈動（コギングなど）と、高い周波数での鉄と巻線の損失は入っていません。断面の寸法が公開されていないためです。", "電流制御の速さは、スイッチングの 1/20 に合わせました。実車の制御ではありません。"]}


if __name__ == "__main__":
    run(build)
