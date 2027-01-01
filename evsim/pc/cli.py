"""PC の計算結果を、コマンドで扱う（画面を開かなくてよい）。

    python pc/cli.py list                       結果の一覧
    python pc/cli.py show ID                    数値と注意書き
    python pc/cli.py compare ID ID ...          同じ種類の結果を並べる
    python pc/cli.py export ID 走行.parquet     走行の記録を保存（.parquet／.csv。列の名前つき）
    python pc/cli.py run 仕事.json 結果.json    仕事のファイルを、サーバーなしで計算する
"""
from __future__ import annotations

import argparse
import csv
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402


def metas():
    out = []
    for f in sorted(server.JOBS.glob("*/meta.json"), reverse=True):
        try:
            out.append({"kind": "lap14", **json.loads(f.read_text(encoding="utf-8"))})
        except (OSError, ValueError):
            pass
    return out


def result(jid):
    m = next((m for m in metas() if m["id"] == jid), None)
    if not m or m.get("best") is None:
        sys.exit("結果がありません（list で番号を確かめてください）")
    return m, json.loads((server.JOBS / m["id"] / f"out{m['best']}.json").read_text(encoding="utf-8"))


def write(r, path):
    rows, cols = r.get("rows"), r.get("cols")
    if not rows:
        ch = (r.get("report") or {}).get("charts") or []
        if not ch:
            sys.exit("この結果には、走行の記録もグラフもありません")
        rows, cols = [[c["title"], n, x, y] for c in ch for n, ys in c["ys"] for x, y in zip(c["x"], ys)], ["グラフ", "線", "横", "縦"]
    path = Path(path)
    if path.suffix == ".parquet":
        import pyarrow as pa
        import pyarrow.parquet as pq
        pq.write_table(pa.table({c: list(v) for c, v in zip(cols, zip(*rows))}), path, compression="zstd")
    elif path.suffix == ".csv":
        with path.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(cols)
            w.writerows(rows)
    else:
        sys.exit("ファイル名の終わりは .parquet か .csv にしてください")
    print(f"{path}（{len(rows)} 行、{path.stat().st_size / 1e6:.2f} MB）")


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8") if hasattr(sys.stdout, "reconfigure") else None
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="cmd", required=True)
    s.add_parser("list")
    s.add_parser("show").add_argument("id")
    s.add_parser("compare").add_argument("id", nargs="+")
    q = s.add_parser("export")
    q.add_argument("id")
    q.add_argument("file")
    q = s.add_parser("run")
    q.add_argument("job")
    q.add_argument("out")
    a = p.parse_args(argv)
    if a.cmd == "list":
        for m in metas():
            lap = m["tries"][m["best"]].get("lap") if m.get("best") is not None else None
            print(m["id"], m["state"].ljust(4), server.KINDS.get(m["kind"], ("", "", m["kind"]))[2], m["name"], f"{lap} 秒" if lap else "", sep="  ")
    elif a.cmd == "show":
        m, r = result(a.id)
        print(m["name"], server.KINDS[m["kind"]][2], f"{r['lap']} 秒" if r.get("lap") else "", sep="  ")
        rep = r.get("report") or {}
        for k, v in rep.get("kpis", []):
            print(f"  {k}：{v}")
        for n in rep.get("notes", []):
            print("  ※", n)
    elif a.cmd == "compare":
        R = [result(i) for i in a.id]
        print("項目", *[m["name"] for m, _ in R], sep=" | ")
        T = [dict(map(tuple, (r.get("report") or {}).get("kpis", []))) | ({"ラップ": f"{r['lap']} 秒"} if r.get("lap") else {}) for _, r in R]
        for k in dict.fromkeys(k for t in T for k in t):
            print(k, *[t.get(k, "—") for t in T], sep=" | ")
    elif a.cmd == "export":
        write(result(a.id)[1], a.file)
    else:
        job = server.check(json.loads(Path(a.job).read_text(encoding="utf-8")))
        f = Path(a.out).with_suffix(".in.json")
        f.write_text(json.dumps({**job, "use": 0.84 if job["kind"] == "lap14" else 1.0}, ensure_ascii=False), encoding="utf-8")
        c = subprocess.run([sys.executable, str(HERE / server.KINDS[job["kind"]][0]), str(f), a.out])
        f.unlink()
        sys.exit(c.returncode)


if __name__ == "__main__":
    main()
