# PC で car-sim を開き、ゲームのログの保存先を画面の一覧に出す小さなサーバー（2026-12-29）。このPCの中からだけ開ける。
#   python tools/aclog_server.py 保存先のフォルダ [--port 8768] [--no-open]
# 保存先は読むだけ。/aclogs/index.json＝CSV の一覧（新しい順）、/aclogs/名前＝中身。ほかは evsim のファイル。
import argparse, http.server, json, os, urllib.parse, webbrowser
ap = argparse.ArgumentParser(); ap.add_argument('logs'); ap.add_argument('--port', type=int, default=8768); ap.add_argument('--no-open', action='store_true'); a = ap.parse_args()
ROOT, LOGS = os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.path.abspath(a.logs)

class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json'}
    def __init__(self, *x, **k): super().__init__(*x, directory=ROOT, **k)
    def log_message(self, *x): pass
    def send(self, body, kind):
        self.send_response(200); self.send_header('Content-Type', kind + '; charset=utf-8'); self.send_header('Content-Length', str(len(body))); self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.headers.get('Host', '').split(':')[0] not in ('localhost', '127.0.0.1'): return self.send_error(403)   # ほかのサイトから読ませない
        p = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if not p.startswith('/aclogs/'): return super().do_GET()
        L = {e.name: e.stat() for e in os.scandir(LOGS) if e.is_file() and e.name.lower().endswith('.csv')} if os.path.isdir(LOGS) else {}
        n = p[len('/aclogs/'):]
        if n == 'index.json': return self.send(json.dumps([{'name': k, 'size': s.st_size, 'time': s.st_mtime} for k, s in sorted(L.items(), key=lambda x: -x[1].st_mtime)]).encode(), 'application/json')
        if n not in L: return self.send_error(404)
        with open(os.path.join(LOGS, n), 'rb') as f: self.send(f.read(), 'text/csv')

s = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), H); url = f'http://localhost:{a.port}/?aclog=1'
print('car-sim:', url, '\nログの場所:', LOGS, '\nこの窓を閉じると終わります。')
if not a.no_open: webbrowser.open(url)
s.serve_forever()
