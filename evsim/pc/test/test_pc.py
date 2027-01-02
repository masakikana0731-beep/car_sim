"""python -m pytest pc/test（evsim/ で）。数十秒。casadi・pybamm がなければ、その分は飛ばす。"""
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import course14  # noqa: E402
import server  # noqa: E402


def ring(r=60.0, n=400, hw=5.0):
    a = np.arange(n) * 2 * math.pi / n
    c, s, z = np.cos(a), np.sin(a), np.zeros(n)
    return {"X": list(r * c), "Y": list(r * s), "sinG": list(z), "mu": list(z + 1), "cx": list(r * c), "cy": list(r * s), "nx": list(-c), "ny": list(-s), "hw": list(z + hw)}


def job(kind="lap14", **k):
    return {"format": "evsim-pc-job/1", "kind": kind, "name": "円", "cls": "gr86", "spec": {}, "S": {}, "halfWidth": 0.89, "car": {"m": 1270, "front": 0.53, "h": 0.46, "Iz": 1950, "CdA": 0.6}, "line": ring(), **k}


def test_circle_lap_matches_plan_and_steady_state():
    r = course14.lap(job(), 0.8, back=60)
    assert r["ok"] and r["offMax"] <= 0
    L, P = course14.Line(ring()), course14.params_from(job()["car"])
    V, _, muy = course14.plan(P, L, 0.8)
    assert r["lap"] == pytest.approx(2 * math.pi * 60 / V.mean(), rel=0.03)
    c = {k: i for i, k in enumerate(r["cols"])}
    q = np.array(r["rows"])[-200:]
    assert q[:, c["ay"]].mean() == pytest.approx((q[:, c["u"]] ** 2).mean() / 60, rel=0.03)          # 横G＝速さ²÷半径
    assert q[:, [c[f"Fz{i}"] for i in range(4)]].sum(1).mean() == pytest.approx(1270 * 9.81, rel=0.03)   # 輪荷重の合計＝車重


def test_grade_slows_the_car():
    car = course14.CourseCar(course14.params_from({}))
    x = car.initial_state(20)
    a = car.derivatives(0, x, {})[course14.U]
    car.sin_grade = 0.1
    assert a - car.derivatives(0, x, {})[course14.U] == pytest.approx(0.981)


def test_check_rejects_bad_jobs():
    assert server.check(job())["kind"] == "lap14"
    for bad in (job(cls="m3"), job("nope"), {**job(), "format": "x"}, job(halfWidth="1"), job(line={**ring(), "hw": [1]}), job(halfWidth=float("nan"))):
        with pytest.raises(ValueError):
            server.check(bad)
    assert "log" not in server.check(job(log="/etc/passwd"))


def test_minlap_circle():
    pytest.importorskip("casadi")
    import minlap
    u, f = np.linspace(3, 50, 12), [0, 0.2, 0.4, 0.55, 0.7, 0.8, 0.88, 0.94, 1]
    circ = [9.0 * math.sqrt(1 - q * q) for q in f for _ in u]
    j = job("minlap", V=[20.0] * 400, K=[1 / 60] * 400, lapPlan=18.8, ggv={"vtop": 49, "u": list(u), "f": f, "ay": [9.0] * 12, "ax": circ, "bx": circ})
    r = minlap.solve(j, step=3.0)
    # 一定の横G で円を回るなら、いちばん内側がいちばん速い：T＝2π√(r/ay)
    inner = 60 - (5 - 0.89 - 0.1)
    assert r["ok"] and r["lap"] == pytest.approx(2 * math.pi * math.sqrt(inner / 9.0), rel=0.02)


def test_sobol_and_fit():
    import spread
    # f = 3a + b² ：分散は a が 9/3、b が 4/45
    f = lambda x: 3 * x[:, 0] + x[:, 1] ** 2
    x = spread.sample(60, 3)
    s, _ = spread.sobol(spread.fit(x, f(x)), 3)
    v = 3 + 4 / 45
    assert s == pytest.approx([3 / v, 4 / 45 / v, 0], abs=0.02)


def test_grip_scales_circle_lap():
    pytest.importorskip("casadi")
    import minlap
    u, f = np.linspace(3, 50, 12), [0, 0.2, 0.4, 0.55, 0.7, 0.8, 0.88, 0.94, 1]
    circ = [9.0 * math.sqrt(1 - q * q) for q in f for _ in u]
    j = job("minlap", V=[20.0] * 400, K=[1 / 60] * 400, lapPlan=18.8, ggv={"vtop": 49, "u": list(u), "f": f, "ay": [9.0] * 12, "ax": circ, "bx": circ})
    a, b = (minlap.solve(j, step=3.0, mod={"mu": k})["lap"] for k in (1.0, 1.1))
    assert b / a == pytest.approx(1 / math.sqrt(1.1), rel=0.003)          # 円なら、時間はグリップの平方根に反比例


def test_heat_is_conserved_without_cooling():
    import heat
    t = list(np.arange(0, 60.01, 0.05))
    w = lambda p: [p * v for v in t]
    j = {"reps": 3, "t": t, "u": [0.0] * len(t), "Es": [w(1000)] * 4, "Eb": [w(20000)] * 2, "Fz": [[3000.0] * len(t)] * 4, "air": {"Ta": 20, "Tr": 20},
         "tyre": {"lo": 45, "hi": 95, "cold": 0.004, "hot": 0.003, "C": 8000, "a": 0, "b": 0, "hr": 0, "kw": 1e-8, "wl": 0.04, "T0": 60, "kPa": 230}, "brake": {"on": 450, "full": 650, "duct": 0, "mF": 7, "mR": 5, "c": 460, "eps": 0, "A": 0.15, "floor": 0.65, "T0": 80}}
    n, o, W = heat.solve(server.check({**job("heat"), **j}))
    sec = n * 3 * heat.DT
    assert o["T1"][-1] == pytest.approx(60 + 500 * sec / 8000, rel=1e-6)
    assert heat.SURF * o["S"][-1] + (1 - heat.SURF) * o["B"][-1] == pytest.approx(o["T1"][-1], abs=1.5)      # 差は中の空気にうつった分
    assert heat.D_SURF * o["D"][-1, 0] + (1 - heat.D_SURF) * o["C"][-1, 0] == pytest.approx(80 + 9000 * sec / (7 * 460), rel=1e-6)
    assert W == pytest.approx(1e-8 * 1000 * sec)


def test_battery_heat_balance():
    pytest.importorskip("CoolProp")
    import battery
    t = np.arange(0, 600, 0.5)
    b = {"kwh": 60, "V": 350, "R": 0.05, "soc0": 0.9, "T0": 25, "cb": 1000, "kgPerKwh": 6.5}
    c = {"UAb": 0.0, "uaK": 1, "UAch": 0, "Tch": 20, "Tbt": 25, "Qb": 80, "lpm": 20, "vol": 8}
    o = battery.loop({"bat": b, "cool": c}, t, lambda i, T: 5000.0)
    assert o[-1, 0] - 25 == pytest.approx(5000 * t[-1] / (1000 * 6.5 * 60), rel=1e-6)                 # 冷却なし：発熱÷熱容量


def test_rainflow_counts_match_astm_example():
    pytest.importorskip("rainflow")
    import life
    # ASTM E1049-85 図6 の例：幅 3・4・6・8・9 が 0.5・1.5・0.5・1.0・0.5 回
    x = [-2, 1, -3, 5, -1, 3, -4, 4, -2]
    C = life.cycles(np.arange(len(x), dtype=float), np.array(x, float))
    got = {}
    for r, c, *_ in C:
        got[r] = got.get(r, 0) + c
    assert got == {3: 0.5, 4: 1.5, 6: 0.5, 8: 1.0, 9: 0.5}


def test_search_finds_the_minimum():
    pytest.importorskip("optuna")
    import tune
    log, _ = tune.search({"a": (0, 10, 8), "b": (-5, 5, 4)}, lambda r, base: r, lambda X: [(x["a"] - 3) ** 2 + x["b"] ** 2 for x in X], 80, 8)
    assert log[0][0] == {"a": 8, "b": 4}                 # 1回目は今の値
    assert min(q[1] for q in log) < 1.0


def test_heat_state_continues():
    import heat
    t = list(np.arange(0, 60.01, 0.05))
    w = lambda p: [p * v for v in t]
    j = {"reps": 2, "t": t, "u": [30.0] * len(t), "Es": [w(4000)] * 4, "Eb": [w(20000)] * 2, "Fz": [[3000.0] * len(t)] * 4, "air": {"Ta": 20, "Tr": 20},
         "tyre": {"lo": 45, "hi": 95, "cold": 0.004, "hot": 0.003, "C": 8000, "a": 4, "b": 1.2, "hr": 15, "kw": 1e-8, "wl": 0.04, "T0": 60, "kPa": 230}, "brake": {"on": 450, "full": 650, "duct": 1, "mF": 7, "mR": 5, "c": 460, "eps": 0.55, "A": 0.15, "floor": 0.65, "T0": 80}}
    _, two, W2 = heat.solve(j)
    heat.solve({**j, "reps": 1})
    _, b, W1 = heat.solve({**j, "reps": 1}, heat.solve.state)               # 1回ずつ2回 ＝ 2回続けて
    assert b["S"][-1] == pytest.approx(two["S"][-1]) and b["D"][-1] == pytest.approx(two["D"][-1]) and W1 == pytest.approx(W2)


def test_loss_table_fixed_matches_hand():
    import loss3d
    Tj, Vk, nv, nf = [20, 180], [0.8, 1.2], 3, 5
    # 損失が温度に比例する作り物の表：P = 20000 + 50×Tj、速度・駆動力によらない
    P = [20000 + 50 * T for T in Tj for _ in range(2 * nv * nf)]
    j = {"reps": 1, "t": list(range(101)), "v": [20] * 101, "F": [[1000] * 101], "P": [24.0] * 101, "Tj": Tj, "Vk": Vk, "nv": nv, "nf": nf, "ax": [{"k": 1, "dV": 20, "Fmax": 5000, "P": P, "Li": [0] * len(P), "Lm": [0] * len(P)}],
         "bat": {"kwh": 60, "V": 350, "R": 0.05, "soc0": 0.9, "T0": 25, "cb": 1000, "kgPerKwh": 6.5}, "cool": {"Tbt": 25, "Qb": 80}, "th": {"Rj": .02, "Cj": 250, "Rw": .012, "Cw": 5000, "Cc": 20000, "UA0": 50, "UAv": 8, "UAb": 300, "Ta": 25}}
    o, *_ = loss3d.solve(j, fixed=True)
    assert o[:, 0] == pytest.approx(24000)                                  # 80 ℃ の値
    assert loss3d.solve(j)[0][-1, 0] < 24000                                # 素子が冷えていれば減る


ICE = {"TQ": [[0, 170], [1000, 190], [3700, 250], [5500, 244], [7000, 236], [7500, 215]], "gears": [3.6, 2.2, 1.5, 1.2], "final": 4.1, "eta": 0.88, "redline": 7400, "idle": 800, "disp": 2.4, "etaI": 0.37, "fmepK": 1, "tCut": 0.25}


def test_intake_follows_density():
    pytest.importorskip("cantera")
    import intake
    assert intake.ratio(ICE, 25, 99e3, 6000) == pytest.approx(1)
    assert 0.94 < intake.ratio(ICE, 35, 99e3, 6000) < 0.99      # 暑いと下がる
    assert intake.ratio(ICE, 25, 90e3, 6000) < 90 / 99          # 摩擦は変わらないので、気圧の比より大きく下がる


def test_clutch_heat_matches_energy():
    """車が重く動かないとみなせるとき、エンジンを落とす滑りの熱は 1/2・J・Δω² に近い（アクセルを戻すまでの分）。"""
    import clutch
    b = {"m": 1e7, "R": 0.32, "CdA": 0, "crr": 0, "It": 1}
    ice = {**ICE, "TQ": [[0, 0.001], [8000, 0.001]], "fmepK": 0}
    c = clutch.CAP
    clutch.CAP = 3e5                                             # 最大トルクが 0 に近いので、300 N·m 相当にする
    try:
        t, v, rpm, a, Q, *_ = clutch.shift(ice, b, 0, 0.1)
    finally:
        clutch.CAP = c
    dw = (7250 - 7250 * 2.2 / 3.6) * np.pi / 30
    assert Q == pytest.approx(0.5 * clutch.inertia(ice) * dw ** 2, rel=0.03)
    assert rpm[-1] == pytest.approx(7250 * 2.2 / 3.6, rel=0.01)


def test_warm_starts_cold_and_burns_more():
    pytest.importorskip("CoolProp")
    import warm
    n = 1200
    j = {"ice": ICE, "t": list(range(n)), "v": [15.0] * n, "rpm": [2000.0] * n, "Tq": [60.0] * n, "thr": [0.3] * n}
    _, c, _ = warm.solve(j, 0, 0)
    _, h, _ = warm.solve(j, 88, 0)
    assert c[0, 0] < 1 and c[-1, 0] > 60 and c[-1, 4] > h[-1, 4]
    assert h[:, 0].max() < 100                                   # サーモスタットで止まる


def test_road_dries_after_rain():
    import weather
    H = [{"T": 20, "rh": 50, "wind": 3, "sun": 0.6, "rain": 5 if i == 1 else 0} for i in range(8)]
    w = weather.road(H)
    assert w[0] == (0.0, 0.0) and w[1][0] > 0.3 and w[1][1] >= 5 and w[-1] == (0.0, 0.0)


TY = dict(PCX1=1.65, PDX1=1.2, PDX2=-.08, PEX1=-.6, PKX1=26, PKX3=.2, RBX1=12, RBX2=10, PCY1=1.45, PDY1=1.15, PDY2=-.1, PEY1=-.8, PEY2=.1, PKY1=21, PKY2=1.8, RBY1=10, RBY2=8, Fz0=3100)
CH = dict(m=1270, L=2.575, a=1.21, h=.46, T=1.535, R=.315, Iz=1950, It=1.1, CdA=.6, ClA=0, clF=.45, crr=.01, bF=.72, steer=.63, ms=1114, arm=.4, rsF=.535, rcF=.075, rcR=.075, FzF=3302, FzR=2927, sig=.45, share=0, lsdF=[0, 1], lsdR=[0, 2], u=[3, 20, 40, 60], Fmax=[7000, 6000, 3500, 2200], tF=TY, tR=TY)


TIRE_JS = [[3100, 0.05, 0.03, 2998.26, 1426.17], [4500, -0.1, 0.02, -5081.72, 893.18], [1500, 0.02, -0.12, 394.22, -1783.71]]


def test_tyre_matches_browser():
    """tire_mf.js の mfForces と同じ値（node で計算した控え）。"""
    import tyre
    for Fz, k, a, X, Y in TIRE_JS:
        fx, fy = tyre.force(TY, Fz, k, a)
        assert fx == pytest.approx(X, abs=0.5) and fy == pytest.approx(Y, abs=0.5)


def test_envelope_balance():
    pytest.importorskip("casadi")
    import envelope
    lat, fix, free, a4 = envelope.problem(CH, "ay"), *(envelope.problem(CH, "brk", q) for q in ("fixed", "free", "abs"))
    assert 0.9 < lat(30)["ay"] < 1.2
    x, y, z = fix(30)["ax"], free(30), a4(30)["ax"]
    assert z <= y["ax"] + 1e-3 <= x + 2e-3 < -0.9
    # まっすぐのとき、一番よく止まる配分は、荷重の割合とほぼ同じ
    g = -y["ax"]
    assert y["bF"] == pytest.approx((2 * CH["FzF"] + CH["m"] * 9.81 * g * CH["h"] / CH["L"]) / (CH["m"] * 9.81), abs=0.03)


def test_abs_beats_locked_wheels():
    pytest.importorskip("control")
    import abs_design as A
    k = 0.85 * A.peak(CH)
    K = A.gain(A.plant(CH, 20, -k), 0.05)[0]
    lock, ab = A.stop(CH, k, "lock", v0=15)[0], A.stop(CH, k, "abs", ([5, 50], [K, K]), v0=15)[0]
    assert ab < 0.8 * lock
    assert all(A.yaw(CH, 30).poles().real < 0)


def test_fast14_is_the_same():
    """機械語にした式が、もとの Python の式と同じ値になる。"""
    pytest.importorskip("numba")
    import course14 as c
    import fast14
    car = c.CourseCar(c.params_from({}), c.FlatRoad())
    f, rng = fast14.compile_step(car).deriv, np.random.default_rng(1)
    for _ in range(50):
        x = car.initial_state(rng.uniform(5, 55))
        x[2:12] += rng.normal(0, 1, 10) * [1, 0, .5, .3, .01, .1, .02, .2, .01, .1]
        x[12:16], x[16:20], x[24:28], x[28:32] = rng.normal(0, .05, 4), rng.normal(0, .3, 4), rng.normal(0, .06, 4), rng.normal(0, .09, 4)
        i = dict(steer=rng.normal(0, 1), throttle=rng.uniform(), brake=rng.uniform())
        car.gear, car.sin_grade, car.road.mu = int(rng.integers(1, 7)), 0.02, 0.9
        a = car.derivatives(0, x, i)
        assert f(x, i["steer"], i["throttle"], i["brake"], car.gear, 0.02, 0.9) == pytest.approx(a, rel=1e-9, abs=1e-9)


def test_suspension_shape_hits_targets():
    pytest.importorskip("sympy")
    import kc
    for kind in ("strut", "dw"):
        g = dict(front=1, R=.315, T=1.535, trail=.02, scrub=.05, rc=.075, cam=-1.4, toe=-.1, lon=.03)
        c, got, _ = kc.fit(kind, g)
        assert got[:4] == pytest.approx([g["rc"], g["cam"], g["toe"], g["lon"]], abs=1e-3)
        assert np.abs(c.forces([0, 0, 3000])).max() < 1                 # 真上からの力は、ばねだけが受ける


def test_motor_follows_torque():
    pytest.importorskip("motulator")
    import motor
    m = dict(pp=3, psi=68.57, ld=.09, lq=.2454, rs=5.3, imax=846, vload=326, lqs=.25, tmag=80, amag=-.0011)
    t, T, _, _ = motor.simulate(m, 3000, 0, 200, 10e3, t2=0.02)
    assert np.abs(T[t < .011].mean()) < 5 and T[t > .017].mean() == pytest.approx(200, rel=.03)


def test_elevation_and_bank():
    for q in ("shapely", "PIL"):
        pytest.importorskip(q)
    import course
    g = dict(lat0=34.9, lon0=134.2, ax=1, bx=0, ay=1, by=0)
    n = 1200
    a = np.arange(n) * 2 * np.pi / n
    R = n / 2 / np.pi
    cx, cy = R * np.cos(a), R * np.sin(a)

    def get(k, z, x, y):                                                     # 内側へ 5% 下がるすり鉢
        px = (np.arange(256) + .5) / 256
        lon, lat = (x + px) / 2 ** z * 360 - 180, np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + px) / 2 ** z))))
        LA, LO = np.meshgrid(lat, lon, indexing="ij")
        X, Y = np.radians(LO - g["lon0"]) * course.RE * np.cos(np.radians(g["lat0"])), np.radians(LA - g["lat0"]) * course.RE
        return 100 + .05 * np.hypot(X, Y)
    L = dict(cx=cx, cy=cy, nx=-np.cos(a), ny=-np.sin(a), hw=np.full(n, 5.), X=cx, Y=cy)
    r = course.build(dict(line=L, geo=g, closed=True, Z=np.zeros(n), K=np.full(n, 1 / R)), get)
    k = dict(map(tuple, r["kpis"]))
    assert k["形の検査"] == "問題なし"
    assert float(k["曲がりでの左右の傾き：平均／いちばん助けになる所／いちばん逆向きの所"].split("／")[0]) == pytest.approx(5, abs=.3)
    # 北半分が急な斜面にかかっている：ありえない傾きは出さず、注意を出す
    def cliff(k_, z, x, y):
        h, lat = get(k_, z, x, y), np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + (np.arange(256) + .5) / 256) / 2 ** z))))
        return h + np.where(lat > g["lat0"], 1., 0.)[:, None] * (h - 100) * 20
    k = dict(map(tuple, course.build(dict(line=L, geo=g, closed=True, Z=np.zeros(n), K=np.full(n, 1 / R)), cliff)["kpis"]))
    assert "注意" in k
    assert all(abs(float(v.strip(" %"))) < 15 for v in k["曲がりでの左右の傾き：平均／いちばん助けになる所／いちばん逆向きの所"].split("／"))


def test_parquet_round_trip(tmp_path):
    pq = pytest.importorskip("pyarrow.parquet")
    import cli
    cli.write({"cols": ["t", "u"], "rows": [[0, 1.5], [1, 2.5]]}, tmp_path / "a.parquet")
    assert pq.read_table(tmp_path / "a.parquet").to_pydict() == {"t": [0, 1], "u": [1.5, 2.5]}


def test_only_owner_skips_the_key():
    import threading
    import urllib.error
    import urllib.request

    class H(server.Handler):
        q, key, hosts, via, owner = None, "k", {"pc.test:8771", "pc.test:8770"}, "pc.test:8771", "me@test"

    srv = server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def code(**h):
        try:
            return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(urllib.request.Request(f"http://127.0.0.1:{srv.server_port}/api/info", headers={k.replace("_", "-"): v for k, v in h.items()})).status
        except urllib.error.HTTPError as e:
            return e.code
    me = dict(Host="pc.test:8771", X_Forwarded_For="100.64.0.2", Tailscale_User_Login="me@test")
    try:
        assert code(**me) == 200
        assert code(**{**me, "Tailscale_User_Login": "other@test"}) == 403
        assert code(Host="pc.test:8771", X_Forwarded_For="100.64.0.2") == 403
        assert code(**{**me, "Host": "pc.test:8770"}) == 403
        assert code(**{**me, "Host": "evil.test"}) == 403
        H.safe, H.hosts = "pc.test:8772", H.hosts | {"pc.test:8772"}
        assert code(**{**me, "Host": "pc.test:8772"}) == 200
        assert code(**{**me, "Host": "pc.test:8772", "Tailscale_User_Login": "other@test"}) == 403
        H.owner = None
        assert code(**me) == 403
        H.owner = "me@test"
        h = object.__new__(H)
        h.client_address, h.headers = ("192.168.0.9", 1), {"Host": "pc.test:8771", "Tailscale-User-Login": "me@test"}
        assert not h.mine()
    finally:
        srv.shutdown()


def test_only_saved_results_stay(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "JOBS", tmp_path)
    monkeypatch.setattr(server, "KEEP_OLD", 2)
    for i in range(6):
        d = tmp_path / f"2027010{i}-000000-aa"
        d.mkdir()
        (d / "meta.json").write_text(server.json.dumps({"id": d.name, "name": "円", "state": "done" if i != 5 else "fail", "best": 0 if i != 5 else None, "tries": [], **({"saved": True} if i == 1 else {})}), encoding="utf-8")
    q = server.Queue(1)
    assert sorted(q.jobs) == ["20270101-000000-aa", "20270104-000000-aa"]           # 保存したものと、一番新しい成功だけ
    assert len(list((tmp_path / "old").iterdir())) == 2
    assert q.keep("20270104-000000-aa", "いい走り") and not q.keep("nai", "")
    q.tidy()
    assert q.jobs["20270104-000000-aa"]["title"] == "いい走り"
    assert server.Queue(1).jobs["20270104-000000-aa"]["saved"]
