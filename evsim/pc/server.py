"""PC で Python の計算を並行して回し、結果をいつもの画面で見るためのサーバー。

    python pc/server.py            この PC のブラウザだけ（http://localhost:8770）
    python pc/server.py --lan      同じ Wi-Fi のスマホからも見る（合言葉つきのアドレスが表示される）

Python 3.10 以上と numpy だけで動く。画面（evsim/）をそのまま配り、/api/ で仕事の受付と結果の受け渡しをする。
計算は course14.py を別プロセスで動かすので、画面の操作やブラウザ版の計算とは並行に進む。結果は pc/jobs/ に残る。
"""
from __future__ import annotations

import argparse
import functools
import importlib.util
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import tune

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
JOBS = HERE / "jobs"
PICKED = ROOT / "results"            # 公開版に載せると決めた結果だけを置く（git には入れない）
KEEP_OLD = 50                       # 保存しなかった結果を、しまっておく数（これより古いものは消す）
USES = [0.76, 0.80, 0.84, 0.87]      # グリップをどこまで使うか。並行して走らせ、道から OFF_MAX 以内で走り切った中でいちばん速いものを結果にする
OFF_MAX = 0.5
KINDS = {                            # 計算の種類：動かすファイル、要るライブラリ、画面の名前
    "lap14": ("course14.py", ("numpy",), "14自由度で走らせる"),
    "minlap": ("minlap.py", ("numpy", "scipy", "casadi"), "最短ラップの最適化"),
    "battery": ("battery.py", ("numpy", "scipy", "pybamm", "CoolProp"), "電池の温度（連続走行）"),
    "heat": ("heat.py", ("numpy",), "タイヤとブレーキの温度"),
    "stint": ("stint.py", ("numpy", "scipy", "casadi"), "周回を重ねたときのタイム"),
    "loss3d": ("loss3d.py", ("numpy", "scipy"), "温度と電圧で変わる電費"),
    "envelope": ("envelope.py", ("numpy", "casadi"), "4輪の限界とブレーキ配分"),
    "abs": ("abs_design.py", ("numpy", "scipy", "control"), "ABS の設計と曲がり方の応答"),
    "mpc": ("mpc.py", ("numpy", "scipy", "casadi", "do_mpc"), "予測制御で走らせる"),
    "kc": ("kc.py", ("numpy", "scipy", "sympy"), "サスの形"),
    "motor": ("motor.py", ("numpy", "motulator"), "モーターの電流制御"),
    "course": ("course.py", ("numpy", "scipy", "casadi", "shapely", "PIL"), "コースの標高と傾き"),
    "carcheck": ("carcheck.py", ("numpy", "pydantic", "pint"), "車のデータの検査"),
    "intake": ("intake.py", ("numpy", "scipy", "casadi", "cantera"), "気温と気圧の影響"),
    "clutch": ("clutch.py", ("numpy", "scipy"), "変速中の動き"),
    "warm": ("warm.py", ("numpy", "scipy", "CoolProp"), "エンジンの暖まり方"),
    "weather": ("weather.py", ("numpy", "meteostat", "node"), "実際の日の天気"),
    "life": ("life.py", ("numpy", "rainflow", "fatpack"), "インバーターの寿命"),
    "tune": ("tune.py", ("optuna", "node"), "セッティングの自動探索"),
    "shift": ("tune.py", ("optuna", "node"), "変速の自動探索"),
    "lapspread": ("spread.py", ("numpy", "scipy", "casadi"), "ラップのぶれ幅"),
    "batspread": ("spread.py", ("numpy", "scipy", "pybamm", "CoolProp"), "電池の温度のぶれ幅"),
}
MAX_BODY = 4_000_000
LINE_KEYS = ("X", "Y", "sinG", "mu", "cx", "cy", "nx", "ny", "hw")


def num(v) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not abs(v) < 1e7:
        raise ValueError("数でない値があります")
    return float(v)


def nums(d, keys) -> dict:
    return {k: num((d or {}).get(k)) for k in keys}


def arr(v, lo, hi) -> list:
    if not isinstance(v, list) or not lo <= len(v) <= hi:
        raise ValueError("データの長さが合いません")
    return [num(x) for x in v]


def engine(d) -> dict:
    d = d or {}
    TQ = d.get("TQ") or []
    return {**nums(d, ("final", "eta", "redline", "idle", "disp", "etaI", "fmepK", "tCut")), "gears": arr(d.get("gears"), 2, 12), "TQ": [arr(q, 2, 2) for q in TQ[:60]]}


TYRE = ("PCX1", "PDX1", "PDX2", "PEX1", "PKX1", "PKX3", "RBX1", "RBX2", "PCY1", "PDY1", "PDY2", "PEY1", "PEY2", "PKY1", "PKY2", "RBY1", "RBY2", "Fz0")


def chassis(d) -> dict:
    d = d or {}
    u = arr(d.get("u"), 5, 100)
    return {**nums(d, ("m", "L", "a", "h", "T", "R", "Iz", "It", "CdA", "ClA", "clF", "crr", "bF", "steer", "ms", "arm", "rsF", "rcF", "rcR", "FzF", "FzR", "sig", "share")), "lsdF": arr(d.get("lsdF"), 2, 2), "lsdR": arr(d.get("lsdR"), 2, 2), "u": u, "Fmax": arr(d.get("Fmax"), len(u), len(u)), "tF": nums(d.get("tF"), TYRE), "tR": nums(d.get("tR"), TYRE)}


def check(job) -> dict:
    """受け取った仕事から、決まった項目だけを取り出す（数でないもの、大きすぎるものは断る）。"""
    if not isinstance(job, dict) or job.get("format") != "evsim-pc-job/1":
        raise ValueError("format は evsim-pc-job/1")
    kind, spec = job.get("kind", "lap14"), job.get("spec") or {}
    if kind not in KINDS:
        raise ValueError("知らない計算です")
    miss = missing(kind)
    if miss:
        raise ValueError("PC に " + "、".join(miss) + " がありません。pip install -r pc/requirements.txt を実行してください")
    out = {"format": "evsim-pc-job/1", "kind": kind, "name": str(job.get("name", ""))[:80], "cls": str(job.get("cls", ""))[:20], "spec": spec if len(json.dumps(spec)) < 4000 else {}, "S": job.get("S")}
    if kind in ("battery", "batspread", "loss3d"):
        t = arr(job.get("t"), 20, 60000)
        reps = int(num(job.get("reps")))
        if not 1 <= reps <= 50 or t[-1] - t[0] < 10 or (t[-1] - t[0]) * reps > 6 * 3600:
            raise ValueError("くり返しの回数か時間が範囲の外です")
        if kind == "loss3d":
            Tj, Vk, nv, nf, n = arr(job.get("Tj"), 2, 8), arr(job.get("Vk"), 2, 8), int(num(job.get("nv"))), int(num(job.get("nf"))), 0
            n = len(Tj) * len(Vk) * nv * nf
            if not 0 < n <= 40000 or not 1 <= len(job.get("ax") or []) <= 2:
                raise ValueError("表の大きさが合いません")
            A = [{**nums(a, ("k", "dV", "Fmax")), **{k: arr(a.get(k), n, n) for k in ("P", "Li", "Lm")}} for a in job["ax"]]
            out.update(Tj=Tj, Vk=Vk, nv=nv, nf=nf, ax=A, v=arr(job.get("v"), len(t), len(t)), F=[arr(f, len(t), len(t)) for f in (job.get("F") or [])[:2]], th=nums(job.get("th"), ("Rj", "Cj", "Rw", "Cw", "Cc", "UA0", "UAv", "UAb", "Ta")))
            if len(out["F"]) != len(A):
                raise ValueError("データの数が合いません")
        return {**out, "reps": reps, "t": t, "P": arr(job.get("P"), len(t), len(t)), "bat": nums(job.get("bat"), ("kwh", "V", "R", "soc0", "T0", "cb", "kgPerKwh")),
                "cool": nums(job.get("cool"), ("UAb", "uaK", "UAch", "Tch", "Tbt", "Qb", "lpm", "vol"))}
    if kind in ("envelope", "abs", "mpc"):
        out["ch"] = chassis(job.get("ch"))
        if kind == "abs":
            return out
        if kind == "envelope":
            u, f = arr(job.get("us"), 1, 6), arr(job.get("fs"), 5, 30)
            return {**out, "us": u, "fs": f, "ay": arr(job.get("ay"), len(u), len(u)), **{k: arr(job.get(k), len(u) * len(f), len(u) * len(f)) for k in ("ax", "bx")}}
    if kind == "carcheck":
        return {**out, "ice": engine(job["ice"]) if job.get("ice") else None, "car": nums(job.get("car"), ("L", "T", "tr", "CdA", "crr", "h", "fr", "Cf", "Cr", "bF", "kf", "kr", "zeta", "vmax", "etaM", "m", "Iz", "a", "mu", "P", "pF", "pR", "tqF", "tqR"))}
    if kind == "kc":
        for k in ("F", "R"):
            g = job.get(k) or {}
            if g.get("kind") not in ("strut", "dw", "beam"):
                raise ValueError("サスの種類が分かりません")
            out[k] = {"kind": g["kind"], **nums(g, ("front", "R", "T", "trail", "scrub", "rc", "cam", "toe", "lon", "Fz"))}
        return out
    if kind == "motor":
        return {**out, **nums(job, ("rpmMax", "Tmax", "Pmax")), "mc": nums(job.get("mc"), ("pp", "psi", "ld", "lq", "rs", "imax", "vload", "lqs", "tmag", "amag"))}
    if kind == "clutch":
        return {**out, "ice": engine(job.get("ice")), "body": nums(job.get("body"), ("m", "R", "CdA", "crr", "It"))}
    if kind == "warm":
        t = arr(job.get("t"), 20, 60000)
        return {**out, "ice": engine(job.get("ice")), "vmax": num(job.get("vmax")), "t": t, **{k: arr(job.get(k), len(t), len(t)) for k in ("v", "rpm", "Tq", "thr")}}
    if kind == "intake":
        out["ice"] = engine(job.get("ice"))
    if kind == "weather":
        if not re.fullmatch(r"(19|20)\d\d-\d\d-\d\d", str(job.get("day"))):
            raise ValueError("日付を選んでください")
        out.update(day=job["day"], **nums(job, ("lat", "lon")))
    if kind in ("tune", "shift", "weather"):
        if not isinstance(out["S"], dict) or not isinstance(out["S"].get("veh"), dict):
            raise ValueError("車のデータがありません")
        if kind != "shift" and not isinstance(spec.get("course"), str):
            raise ValueError("コースの走りを選んでください")
        return out
    if kind == "life":
        D = []
        for d in (job.get("dev") or [])[:2]:
            t = arr(d.get("t"), 50, 200000)
            D.append({"n": str(d.get("n"))[:10], "axle": str(d.get("axle"))[:4], "epe20": d.get("epe20") is True, "D": num(d.get("D")), "t": t, "Tj": arr(d.get("Tj"), len(t), len(t)),
                      "q": nums(d.get("q"), ("ibond", "vclass", "dbond", "tonmax", "la", "minrange", "b1", "b2", "b3", "b4", "b5", "b6"))})
        if not D:
            raise ValueError("素子の温度がありません")
        return {**out, "dist": num(job.get("dist")), "dev": D}
    if kind == "heat":
        t, reps = arr(job.get("t"), 20, 60000), int(num(job.get("reps")))
        if not 1 <= reps <= 50 or t[-1] * reps > 40000:
            raise ValueError("くり返しは1〜50回、合計11時間までです")
        many = lambda k, n: [arr(a, len(t), len(t)) for a in (job.get(k) or [])[:n]]
        o = {**out, "reps": reps, "t": t, "u": arr(job.get("u"), len(t), len(t)), "Es": many("Es", 4), "Eb": many("Eb", 2), "Fz": many("Fz", 4),
             "tyre": nums(job.get("tyre"), ("lo", "hi", "cold", "hot", "C", "a", "b", "hr", "kw", "wl", "T0", "kPa")), "brake": nums(job.get("brake"), ("on", "full", "duct", "mF", "mR", "c", "eps", "A", "floor", "T0")), "air": nums(job.get("air"), ("Ta", "Tr"))}
        if [len(o[k]) for k in ("Es", "Eb", "Fz")] != [4, 2, 4]:
            raise ValueError("データの数が合いません")
        return o
    if kind == "lap14" and out["cls"] != "gr86":
        raise ValueError("14自由度の車両モデルがあるのは、今は GR86 だけです")
    line = job.get("line") or {}
    n = len(line.get("X") or [])
    if kind == "course":
        out.update(closed=bool(job.get("closed")), Z=arr(job.get("Z"), n, n), K=arr(job.get("K"), n, n), geo=nums(job.get("geo"), ("lat0", "lon0", "ax", "bx", "ay", "by")))
        if not out["closed"]:
            return {**out, "line": {"X": arr(line.get("X"), 200, 20000), **{k: arr(line.get(k), n, n) for k in LINE_KEYS[1:]}}}
    out.update(car=nums(job.get("car"), ("m", "front", "h", "Iz", "CdA")), halfWidth=num(job.get("halfWidth")), line={"X": arr(line.get("X"), 200, 20000), **{k: arr(line.get(k), n, n) for k in LINE_KEYS[1:]}})
    if kind == "stint":
        out.update(reps=int(num(job.get("reps"))), heat=check({**(job.get("heat") or {}), "kind": "heat"}), ev=check({**job["ev"], "kind": "battery"}) if job.get("ev") else None, **nums(job, ("lap0", "mass", "fuel")))
        if out["reps"] != out["heat"]["reps"]:
            raise ValueError("回数が合いません")
    if kind in ("minlap", "lapspread", "stint", "intake", "mpc", "course"):
        g = job.get("ggv") or {}
        u, f = arr(g.get("u"), 8, 60), arr(g.get("f"), 5, 30)
        out["car"].update(nums(job.get("car"), ("L", "T", "R", "rsF", "rollGrad", "pitchGrad")))
        out.update(V=arr(job.get("V"), n, n), K=arr(job.get("K"), n, n), lapPlan=num(job.get("lapPlan")),
                   ggv={"vtop": num(g.get("vtop")), "u": u, "f": f, "ay": arr(g.get("ay"), len(u), len(u)), "ax": arr(g.get("ax"), len(u) * len(f), len(u) * len(f)), "bx": arr(g.get("bx"), len(u) * len(f), len(u) * len(f))})
    return out


def missing(kind) -> list[str]:
    return [m for m in KINDS[kind][1] if (tune.node() is None if m == "node" else importlib.util.find_spec(m) is None)]


class Queue:
    """仕事の列。候補を1つずつ別プロセスに渡し、同時に workers 本まで動かす。"""
    def __init__(self, workers: int):
        self.lock, self.jobs, self.procs = threading.RLock(), {}, {}
        self.todo: list[tuple[str, int]] = []
        self.wake = threading.Condition(self.lock)
        JOBS.mkdir(exist_ok=True)
        for d in sorted(JOBS.iterdir()):
            try:
                m = json.loads((d / "meta.json").read_text(encoding="utf-8"))
                if m["state"] == "run":
                    m["state"] = "stop"
                    self.settle(m)                  # 途中で止めても、終わった分は使う
                self.jobs[m["id"]] = m
            except (OSError, ValueError, KeyError):
                pass
        self.tidy()
        for k in range(workers + 1):            # 最後の1本は、すぐ終わる計算だけを受け持つ（長い走行の後ろで待たせない）
            threading.Thread(target=self.work, args=(k == workers,), daemon=True).start()

    def save(self, m):
        (JOBS / m["id"] / "meta.json").write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")

    def tidy(self):
        """保存していない結果は、一番新しい1つだけ残して一覧から外す（jobs/old へ移し、新しい方から KEEP_OLD 件まで置く）。"""
        with self.lock:
            L = [m for m in sorted(self.jobs.values(), key=lambda m: m["id"], reverse=True) if m["state"] != "run" and not m.get("saved") and not m.get("picked")]
            last = next((m for m in L if m.get("best") is not None), None)
            old = JOBS / "old"
            for m in L:
                if m is not last:
                    try:
                        old.mkdir(exist_ok=True)
                        (JOBS / m["id"]).replace(old / m["id"])
                    except OSError:
                        continue                    # 読んでいる途中など。次のときに片づける
                    self.jobs.pop(m["id"], None)
            for d in sorted(old.iterdir(), reverse=True)[KEEP_OLD:] if old.exists() else []:
                shutil.rmtree(d, ignore_errors=True)

    def keep(self, jid, title) -> bool:
        """結果を保存する（名前を付け直すときも同じ）。"""
        with self.lock:
            m = self.jobs.get(jid)
            if not m or m.get("best") is None:
                return False
            m["saved"] = True
            if title:
                m["title"] = title
            self.save(m)
        return True

    def add(self, job) -> dict:
        self.tidy()
        jid = time.strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(2)
        (JOBS / jid).mkdir()
        uses = USES if job["kind"] == "lap14" else [1.0]
        for k, u in enumerate(uses):
            (JOBS / jid / f"in{k}.json").write_text(json.dumps({**job, "use": u}, ensure_ascii=False), encoding="utf-8")
        m = {"id": jid, "name": job["name"], "created": time.strftime("%Y-%m-%d %H:%M"), "state": "run", "best": None,
             "kind": job["kind"], "tries": [{"use": u, "p": 0, "state": "wait"} for u in uses]}
        with self.lock:
            self.jobs[jid] = m
            self.save(m)
            self.todo += [(jid, k) for k in range(len(uses))]
            self.wake.notify_all()
        return m

    def work(self, quick: bool):
        while True:
            with self.lock:
                mine = lambda: next((i for i, (j, _) in enumerate(self.todo) if (self.jobs.get(j, {}).get("kind") not in ("lap14", "tune", "shift", "weather")) == quick), None)
                while mine() is None:
                    self.wake.wait()
                jid, k = self.todo.pop(mine())
                m = self.jobs.get(jid)
                if not m or m["state"] != "run":
                    continue
                q = m["tries"][k]
                q["state"], q["t0"] = "run", time.time()
                env = {**os.environ, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "PYTHONIOENCODING": "utf-8"}
                d = JOBS / jid
                p = self.procs[(jid, k)] = subprocess.Popen([sys.executable, str(HERE / KINDS[m.get("kind", "lap14")][0]), str(d / f"in{k}.json"), str(d / f"out{k}.json")],
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=env)
            for ln in p.stdout:
                try:
                    q["p"] = json.loads(ln)["p"]
                except (ValueError, KeyError):
                    pass
            err = p.stderr.read()
            p.wait()
            with self.lock:
                self.procs.pop((jid, k), None)
                if m["state"] != "run":
                    continue
                q["sec"] = round(time.time() - q.pop("t0"), 1)
                try:
                    r = json.loads((d / f"out{k}.json").read_text(encoding="utf-8"))
                    off = r["offMax"] is not None and r["offMax"] > OFF_MAX
                    q.update(state="ok" if r["ok"] and not off else "ng", lap=r["lap"], offMax=r["offMax"], why=r["fail"] or (f"道から {r['offMax']} m はみ出した" if off else None))
                except (OSError, ValueError):
                    q.update(state="ng", why=(err.strip().splitlines() or ["計算が止まりました"])[-1][:200])
                if all(t["state"] in ("ok", "ng") for t in m["tries"]):
                    m["state"] = "done" if self.settle(m) else "fail"
                self.save(m)

    def drop(self, jid) -> bool:
        if self.jobs.get(jid, {}).get("picked"):
            self.pick(jid, False)
        with self.lock:
            m = self.jobs.pop(jid, None)
            if not m:
                return False
            m["state"] = "stop"
            self.todo = [t for t in self.todo if t[0] != jid]
            ps = [p for (j, _), p in self.procs.items() if j == jid]
        for p in ps:
            p.kill()
        for p in ps:
            p.wait()
        shutil.rmtree(JOBS / jid, ignore_errors=True)
        return True

    @staticmethod
    def settle(m) -> bool:
        good = [i for i, t in enumerate(m["tries"]) if t["state"] == "ok"]
        m["best"] = min(good, key=lambda i: m["tries"][i]["lap"] or 0) if good else None
        return bool(good)

    def load(self, jid) -> dict | None:
        m = self.jobs.get(jid)
        if not m or m.get("best") is None:
            return None
        d, k = JOBS / m["id"], m["best"]
        job = json.loads((d / f"in{k}.json").read_text(encoding="utf-8"))
        return {"format": "evsim-pc-result/1", "meta": m, "job": {x: job[x] for x in ("name", "cls", "spec", "S")}, "result": json.loads((d / f"out{k}.json").read_text(encoding="utf-8"))}

    def pick(self, jid, on: bool) -> bool:
        """公開版に載せる結果を選ぶ・外す。evsim/results/ に、画面がそのまま読める形で置く。"""
        r = self.load(jid)
        if not r:
            return False
        with self.lock:
            PICKED.mkdir(exist_ok=True)
            r["meta"]["picked"] = on
            f = PICKED / f"{jid}.js"
            if on:
                f.write_text("export default " + json.dumps(r, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
            else:
                f.unlink(missing_ok=True)
            self.save(r["meta"])
            L = [m for m in sorted(self.jobs.values(), key=lambda m: m["id"], reverse=True) if m.get("picked")]
            (PICKED / "index.js").write_text("export default " + json.dumps(L, ensure_ascii=False) + ";\n", encoding="utf-8")
        return True

    def stop_all(self):
        for p in list(self.procs.values()):
            p.kill()


class Server(ThreadingHTTPServer):
    request_queue_size = 256         # https の画面は、60個ほどのファイルを一斉に取りに来る。既定の5では、あふれた分が中継で 502 になる


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json"}
    q: Queue
    key: str | None
    hosts: set[str]
    via: str | None = None           # Tailscale の中継のアドレスと、この PC の持ち主のアカウント
    owner: str | None = None
    safe: str | None = None          # https の中継。動画の書き出しは、ブラウザが https でしか許さない
    phone: list[dict] = []           # スマホで開くアドレス（この PC の画面にだけ渡す）

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def reply(self, code, obj=None, raw: bytes | None = None, head: dict | None = None):
        b = raw if raw is not None else json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        for k, v in (head or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(b)

    def local(self) -> bool:
        """この PC のブラウザか。Tailscale の中継（tailscale serve）を通ったものは 127.0.0.1 から来るが、スマホとして扱う。"""
        return self.client_address[0] in ("127.0.0.1", "::1") and not any(self.headers.get(h) for h in ("X-Forwarded-For", "X-Forwarded-Host", "Forwarded", "Tailscale-User-Login"))

    def mine(self) -> bool:
        """Tailscale の中継を通ってきた、持ち主と同じアカウントの端末か。合言葉は要らない。
        名前は中継が付ける（外から付けた同じ見出しは中継が消す）。中継はこの PC の中から来るので、Wi-Fi から直接来たものは信じない。"""
        return bool((self.via or self.safe) and self.owner and self.client_address[0] in ("127.0.0.1", "::1") and (self.headers.get("Host") or "").lower() in (self.via, self.safe)
                    and (self.headers.get("Tailscale-User-Login") or "").lower() == self.owner)

    def gate(self) -> bool:
        """よそのページからの操作と、合言葉のない端末を断る。"""
        if (self.headers.get("Host") or "").lower() not in self.hosts:
            self.reply(403, {"err": "このアドレスでは開けません"})
            return False
        if not self.local() and not self.mine():
            if not self.key:
                self.reply(403, {"err": "start_phone.bat で起動してください"})
                return False
            u = urlsplit(self.path)
            if secrets.compare_digest((parse_qs(u.query).get("key") or [""])[0].encode(), self.key.encode()):
                self.send_response(302)
                self.send_header("Set-Cookie", f"evsim_pc={self.key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000")
                self.send_header("Location", "/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return False
            c = re.search(r"(?:^|;\s*)evsim_pc=([\w-]+)", self.headers.get("Cookie") or "")
            if not c or not secrets.compare_digest(c[1].encode(), self.key.encode()):
                self.reply(403, {"err": "PC に表示された合言葉つきのアドレスで開いてください"})
                return False
        return True

    def do_GET(self):
        if not self.gate():
            return
        p = urlsplit(self.path).path
        if p == "/" and self.safe and (self.headers.get("Host") or "").lower() == self.via:      # http で開いたら、https の同じ画面へ
            self.send_response(302)
            self.send_header("Location", f"https://{self.safe}/")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        if p == "/api/info":
            own = self.local()
            return self.reply(200, {"app": "evsim-pc/1", "own": own, "phone": self.phone if own else [], "kinds": {k: {"name": v[2], "missing": missing(k)} for k, v in KINDS.items()}})
        if p == "/api/jobs":
            with self.q.lock:
                return self.reply(200, sorted(self.q.jobs.values(), key=lambda m: m["id"], reverse=True))
        g = re.fullmatch(r"/api/jobs/([\w-]+)", p)
        if g:
            r = self.q.load(g[1])
            return self.reply(200, r) if r else self.reply(404, {"err": "結果がありません"})
        if p.startswith("/api/") or p.startswith("/pc/"):
            return self.reply(404, {"err": "ありません"})
        super().do_GET()

    def do_HEAD(self):
        if self.gate():
            super().do_HEAD()

    def do_POST(self):
        if not self.gate():
            return
        n = int(self.headers.get("Content-Length") or 0)
        if self.headers.get("X-Evsim") != "1" or not 0 <= n <= MAX_BODY:
            return self.reply(400, {"err": "受け取れない形です"})
        body, p = self.rfile.read(n), urlsplit(self.path).path
        if p == "/api/jobs":
            try:
                return self.reply(200, self.q.add(check(json.loads(body))))
            except (ValueError, TypeError) as e:
                return self.reply(400, {"err": str(e)})
        g = re.fullmatch(r"/api/jobs/([\w-]+)/delete", p)
        if g:
            return self.reply(200 if self.q.drop(g[1]) else 404, {})
        g = re.fullmatch(r"/api/jobs/([\w-]+)/keep", p)
        if g:
            return self.reply(200 if self.q.keep(g[1], body.decode("utf-8", "replace").strip()[:60]) else 404, {})
        g = re.fullmatch(r"/api/jobs/([\w-]+)/(pick|unpick)", p)
        if g:
            return self.reply(200 if self.q.pick(g[1], g[2] == "pick") else 404, {})
        self.reply(404, {"err": "ありません"})


def lan_ip() -> str | None:
    """この PC の Wi-Fi 側のアドレス（通信はしない。経路を調べるだけ）。"""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            return s.getsockname()[0]
    except OSError:
        return None


def far_ip() -> str | None:
    """Tailscale（自分の端末だけの通信路）が入っていれば、そのアドレス。外出先のスマホから使える。"""
    try:
        ips = {a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    except OSError:
        return None
    return next((i for i in sorted(ips) if i.startswith("100.") and 64 <= int(i.split(".")[1]) < 128), None)


TS_PORT, TS_SAFE = 8771, 8772        # http と https の中継


def relay(port) -> tuple[str | None, str | None, str | None]:
    """Tailscale の中継（tailscale serve）。設定してあれば、自分の端末だけが通れるアドレス（http、https）と、この PC の持ち主のアカウントを返す。受信の許可（ファイアウォール）が要らない。
    設定は本人が1回だけ行う：tailscale serve --bg --http=8771 http://127.0.0.1:8770
    と tailscale serve --bg --https=8772 http://127.0.0.1:8770（動画の書き出しに要る）"""
    exe = shutil.which("tailscale") or next((p for p in (r"C:\Program Files\Tailscale\tailscale.exe",) if os.path.exists(p)), None)
    if not exe:
        return None, None, None
    try:
        get = lambda *a: json.loads(subprocess.run([exe, *a, "--json"], capture_output=True, text=True, encoding="utf-8", timeout=8).stdout or "{}")
        sv = get("serve", "status")
        mine = {int(h.rsplit(":", 1)[1]): h.lower() for h, w in (sv.get("Web") or {}).items() if any(str(q.get("Proxy", "")).endswith(f":{port}") for q in (w.get("Handlers") or {}).values())}
        via, safe = mine.get(TS_PORT), mine.get(TS_SAFE)
        if safe and not ((sv.get("TCP") or {}).get(str(TS_SAFE)) or {}).get("HTTPS"):
            safe = None
        if via or safe:
            st = get("status")
            own = (st.get("User") or {}).get(str((st.get("Self") or {}).get("UserID"))) or {}
            return via, safe, (own.get("LoginName") or "").lower() or None
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None, None, None


def qr(url) -> str:
    try:
        import io
        import segno
        b = io.BytesIO()
        segno.make(url, error="m").save(b, kind="svg", scale=5, border=3, dark="#000", light="#fff", xmldecl=False, svgns=True)
        return b.getvalue().decode()
    except ImportError:
        return ""


def main():
    ap = argparse.ArgumentParser(description="evsim を PC で計算して、いつもの画面で見る")
    ap.add_argument("--lan", action="store_true", help="同じ Wi-Fi の端末からも開けるようにする")
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--workers", type=int, default=max(1, min(4, (os.cpu_count() or 2) - 1)), help="同時に計算する本数")
    a = ap.parse_args()
    ip, far = (lan_ip(), far_ip()) if a.lan else (None, None)
    Handler.q = Queue(a.workers)
    Handler.key = None
    Handler.hosts = {f"{h}:{a.port}" for h in ("localhost", "127.0.0.1", *filter(None, (ip, far)))}
    if a.lan:
        kf = JOBS / "key.txt"
        if not kf.exists():
            kf.write_text(secrets.token_urlsafe(9), encoding="utf-8")
        Handler.key = kf.read_text(encoding="utf-8").strip()
    srv = Server(("0.0.0.0" if a.lan else "127.0.0.1", a.port), functools.partial(Handler, directory=str(ROOT)))
    print(f"この PC で開く    http://localhost:{a.port}/")
    if a.lan:
        via, safe, Handler.owner = relay(a.port)
        Handler.via, Handler.safe = via, safe
        Handler.hosts.update(filter(None, (via, safe)))
        for name, i in (("スマホ（家でも外でも、Tailscale）", safe or via), ("同じ Wi-Fi のスマホ", ip and f"{ip}:{a.port}"), ("外出先のスマホ（Tailscale、受信の許可が要る）", far and not (via or safe) and f"{far}:{a.port}")):
            if i:
                url = f"http{"s" if i == safe else ""}://{i}/" + ("" if i in (via, safe) and Handler.owner else f"?key={Handler.key}")
                Handler.phone.append({"name": name, "url": url, "qr": qr(url)})
                print(f"{name}で開く  {url}")
        if not ip:
            print("Wi-Fi のアドレスが分かりませんでした")
    print(f"同時に {a.workers} 本まで計算します。終わるときは Ctrl+C", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        Handler.q.stop_all()


if __name__ == "__main__":
    main()
