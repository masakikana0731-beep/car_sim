"""コースの形の検査と、標高・左右の傾き（バンク）：国土地理院の標高タイルから、道の左端・真ん中・右端の高さを読む。

    python course.py 入力.json 出力.json

形は shapely で見る（ラインが道の中にあるか、道が自分と重なっていないか）。標高は PC がネットから取り、pc/cache/ に置いて使い回す。
出典：国土地理院 標高タイル（DEM1A・DEM5A・DEM10B）。
"""
from __future__ import annotations

import io
import math
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from scipy.interpolate import make_smoothing_spline

from common import chart, run, say

CACHE = Path(__file__).resolve().parent / "cache"
URL = "https://cyberjapandata.gsi.go.jp/xyz/{k}/{z}/{x}/{y}.png"
LAYERS = (("dem1a_png", 17, "1 m"), ("dem5a_png", 15, "5 m"), ("dem_png", 14, "10 m"))      # 細かい順。ない場所は次を使う
BANK_MAX = 0.15                      # 道の左右の傾きとして認める上限
RE, D = 6378137.0, math.pi / 180


def latlon(g, x, y):
    """コースの座標 [m] → 緯度・経度（phonelog.js の逆）。"""
    xe, ys = (np.asarray(x) - g["bx"]) / g["ax"], (-np.asarray(y) - g["by"]) / g["ay"]
    return g["lat0"] - ys / (D * RE), g["lon0"] + xe / (D * RE * math.cos(g["lat0"] * D))


def tile(k, z, x, y):
    """1枚の標高 [m]（256×256）。ない場所は NaN。"""
    from PIL import Image
    f = CACHE / f"{k}_{z}_{x}_{y}.png"
    if not f.exists():
        CACHE.mkdir(exist_ok=True)
        try:
            with urllib.request.urlopen(urllib.request.Request(URL.format(k=k, z=z, x=x, y=y), headers={"User-Agent": "course-tool/1"}), timeout=20) as r:
                b = r.read()
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            b = b""
        except urllib.error.URLError as e:
            raise RuntimeError("国土地理院のサーバーにつながりませんでした") from e
        f.write_bytes(b)
        time.sleep(0.15)
    b = f.read_bytes()
    if not b:
        return np.full((256, 256), np.nan)
    c = np.asarray(Image.open(io.BytesIO(b)).convert("RGB"), dtype=np.int64)
    v = c[..., 0] * 65536 + c[..., 1] * 256 + c[..., 2]
    return np.where(v == 1 << 23, np.nan, np.where(v < 1 << 23, v, v - (1 << 24)) * 0.01)


def heights(lat, lon, get=tile):
    """標高 [m] と、使った細かさの名前。4つの画素の間をならして読む。"""
    out, src = np.full(len(lat), np.nan), np.array(["なし"] * len(lat), dtype=object)
    for k, z, name in LAYERS:
        todo = np.nonzero(~np.isfinite(out))[0]
        if not len(todo):
            break
        n = 2 ** z * 256
        px = (lon[todo] + 180) / 360 * n - 0.5
        s = np.sin(lat[todo] * D)
        py = (0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * n - 0.5
        ix, iy = np.floor(px).astype(int), np.floor(py).astype(int)
        T = {}

        def at(x, y):
            key = np.stack([x // 256, y // 256], 1)
            r = np.empty(len(x))
            for q in np.unique(key, axis=0):
                q = (int(q[0]), int(q[1]))
                if q not in T:
                    T[q] = get(k, z, *q)
                w = (key[:, 0] == q[0]) & (key[:, 1] == q[1])
                r[w] = T[q][y[w] % 256, x[w] % 256]
            return r
        fx, fy = px - ix, py - iy
        h = (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy
        good = np.isfinite(h)
        out[todo[good]], src[todo[good]] = h[good], name
    return out, src


def shape(job):
    """道の形の検査（shapely）。"""
    from shapely.geometry import LineString, Point, Polygon
    L = job["line"]
    a = {k: np.array(L[k], float) for k in ("cx", "cy", "nx", "ny", "hw", "X", "Y")}
    el, er = (np.stack([a["cx"] + s * a["nx"] * a["hw"], a["cy"] + s * a["ny"] * a["hw"]], 1) for s in (1, -1))
    N = len(el)
    idx = range(N if job["closed"] else N - 1)
    quad = [Polygon([el[i], el[(i + 1) % N], er[(i + 1) % N], er[i]]) for i in idx]
    fold = sum(not q.is_valid or q.area < 1e-6 for q in quad)                # 内側の端が折れ返っている所
    c = np.stack([a["cx"], a["cy"]], 1)
    ring = LineString(np.vstack([c, c[:1]]) if job["closed"] else c)
    off = np.hypot(a["X"] - a["cx"], a["Y"] - a["cy"]) - a["hw"]
    R = a["X"], a["Y"]
    seg = np.hypot(np.diff(R[0]), np.diff(R[1]))
    return dict(len=ring.length, line=float(seg.sum()) + (math.hypot(R[0][0] - R[0][-1], R[1][0] - R[1][-1]) if job["closed"] else 0), simple=ring.is_simple, fold=fold, wmin=2 * a["hw"].min(), wmean=2 * a["hw"].mean(), out=float(off.max()), far=max(Point(x, y).distance(ring) for x, y in zip(R[0][::10], R[1][::10])))


def smooth(s, z, closed, total):
    """標高をなめらかにする（ならし具合はデータから自動で決める）。輪になったコースは、つなぎ目もなめらかに。"""
    w = np.isfinite(z)
    s, z = s[w], z[w]
    if closed:
        m = s > total - 300, s < 300
        s, z = np.concatenate([s[m[0]] - total, s, s[m[1]] + total]), np.concatenate([z[m[0]], z, z[m[1]]])
    k = max(1, len(s) // 1500)
    return make_smoothing_spline(s[::k], z[::k])


def build(job, get=tile):
    S = shape(job)
    say(0.1)
    L = job["line"]
    a = {k: np.array(L[k], float) for k in ("cx", "cy", "nx", "ny", "hw")}
    ds = np.hypot(np.diff(a["cx"]), np.diff(a["cy"]))
    s = np.concatenate([[0], np.cumsum(ds)])
    st = max(1, int(round(4 / max(np.median(ds), 0.1))))
    i = np.arange(0, len(s), st)
    side = {}
    for n, q in enumerate((0.0, 0.8, -0.8)):
        la, lo = latlon(job["geo"], (a["cx"] + q * a["nx"] * a["hw"])[i], (a["cy"] + q * a["ny"] * a["hw"])[i])
        side[q], src = heights(la, lo, get)
        if n == 0:
            used = src
        say(0.1 + 0.25 * (n + 1))
    if np.isfinite(side[0.0]).mean() < 0.9:
        raise RuntimeError("この場所の標高が取れませんでした")
    tot = s[-1] + (math.hypot(a["cx"][0] - a["cx"][-1], a["cy"][0] - a["cy"][-1]) if job["closed"] else 0)
    # 左右の差が道としてありえない所（15% 超）は、道の位置が少しずれて、横の斜面や擁壁を読んでいる。前後ごと外して、つなぐ
    raw = (side[0.8] - side[-0.8]) / (1.6 * a["hw"][i])
    odd = ~(np.abs(raw) < BANK_MAX)
    odd = np.convolve(odd, np.ones(3), "same") > 0.5
    lost = float(odd.mean() * 100)
    if (~odd).sum() < 20:
        raise RuntimeError("道の位置と標高が合わず、ほとんどの場所で読めませんでした")
    for q in side:
        side[q] = np.where(odd, np.nan, side[q])
    gap = np.interp(s, s[i], odd.astype(float)) > 0.01
    f = {q: smooth(s[i], z, job["closed"], tot) for q, z in side.items()}
    z = f[0.0](s)
    grade = f[0.0](s, 1) * 100
    bank = (f[0.8](s) - f[-0.8](s)) / (1.6 * a["hw"]) * 100                   # ＋：左が高い
    now = np.array(job["Z"], float)
    bank = np.where(gap, 0.0, bank)
    d = (z - z.mean()) - (now - now.mean())
    n10 = max(1, int(round(10 / max(np.median(ds), 0.1))))
    gn = np.gradient(np.convolve(np.pad(now, n10 // 2, mode="edge"), np.ones(n10) / n10, "same")[n10 // 2:][:len(now)], s) * 100      # 10 m でならす
    edge = slice(None) if job["closed"] else slice(n10, -n10)
    k = np.array(job["K"], float)
    turn = (np.abs(k) > 1 / 200) & ~gap
    good = -np.sign(k) * bank                                                 # ＋：曲がりの内側が低い（助けになる向き）
    share = {n: float((used == n).mean() * 100) for n in ("1 m", "5 m", "10 m") if (used == n).any()}
    kp = ([["注意", f"道の {lost:.0f}% で、道の位置と標高が合わない（横の斜面を読んでいる）。勾配と左右の傾きは信用できません"]] if lost > 10 else []) + [["道の長さ（中心／ライン）", f"{S['len']:.0f}／{S['line']:.0f} m"], ["道幅：平均／いちばん狭い所", f"{S['wmean']:.1f}／{S['wmin']:.1f} m"], ["形の検査", ("問題なし" if S["simple"] and not S["fold"] else "／".join(([] if S["simple"] else ["中心線が自分と交わる"]) + ([f"内側の端が折れ返る所 {S['fold']} か所"] if S["fold"] else [])))], ["ラインが道の端を越える量（車幅は含まない）", f"{max(S['out'], 0):.2f} m"],
          ["標高の細かさ", "、".join(f"{n} {v:.0f}%" for n, v in share.items())], ["読めなかった割合（左右の差が 15% を超え、外した所）", f"{lost:.0f} %"], ["高低差：標高タイル／今のデータ", f"{np.ptp(z):.1f}／{np.ptp(now):.1f} m"], ["標高の差（平均をそろえて）：ふつう／最大", f"{np.sqrt((d ** 2).mean()):.2f}／{np.abs(d).max():.2f} m"], ["勾配の急な所（上から 0.5%）：標高タイル／今のデータ", f"{np.percentile(np.abs(grade[edge]), 99.5):.1f}／{np.percentile(np.abs(gn[edge]), 99.5):.1f} %"],
          ["曲がりでの左右の傾き：平均／いちばん助けになる所／いちばん逆向きの所", f"{good[turn].mean():+.1f}／{good[turn].max():+.1f}／{good[turn].min():+.1f} %" if turn.any() else "—"]]
    if job.get("ggv"):
        import minlap
        N = len(s)
        m0 = np.array(L["mu"], float)
        ay = float(np.median(job["ggv"]["ay"])) / 9.81
        sg = np.sin(np.arctan(grade / 100))
        help_ = np.clip(good / 100, -0.12, 0.12) * np.clip(np.abs(k) * 200, 0, 1)
        base = minlap.solve(job)
        say(0.9)
        hill = minlap.solve({**job, "line": {**L, "sinG": list(sg)}})
        both = minlap.solve({**job, "line": {**L, "sinG": list(sg), "mu": list(m0 * (1 + help_ * (1 / ay + ay)))}})
        if base["ok"] and hill["ok"] and both["ok"]:
            kp += [["最短ラップの計画：今のデータ → 標高を替える → 傾きも入れる", f"{base['lap']:.2f} → {hill['lap']:.2f} → {both['lap']:.2f} 秒"]]
    return {"kpis": kp, "charts": [chart("標高", "距離 [m]", "m", s, ["標高タイル", z - z.min()], ["今のデータ", now - now.min()]), chart("勾配", "距離 [m]", "%", s, ["標高タイル", grade], ["今のデータ", gn]), chart("左右の傾き（＋＝左が高い）", "距離 [m]", "%", s, ["傾き", bank])],
            "notes": ["出典：国土地理院の標高タイル。地面をレーザーで測ったもので、道の縁石や舗装の細かい段は読み取れません。", "左右の傾きは、道幅の8割の2点の高さの差です。標高の誤差（目安 0.1〜0.3 m）が、幅10 m の道で 1〜3% の傾きに当たるので、値は目安です。木や橋の下では外れます。", "左右の差が大きすぎて外した所は、標高は前後からつなぎ、左右の傾きは 0 で描いています。", "ブラウザ版のコースのデータは変えていません。"]}


if __name__ == "__main__":
    run(build)
