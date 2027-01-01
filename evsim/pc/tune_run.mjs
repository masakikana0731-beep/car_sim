// tune.py が使う：1行1件の JSON {S, run, set, tmax} を読み、ブラウザ版と同じ計算で走らせて、結果を1行で返す（2027-01-01）
import readline from 'readline';
import { runToEnd } from '../js/run.js';
for await (const l of readline.createInterface({ input: process.stdin })) {
  const { S, run, set, tmax } = JSON.parse(l); let o;
  try { for (const [k, v] of Object.entries(set)) { if (k.startsWith('ice.')) S.ice[k.slice(4)] = v; else S.veh[k] = v; } const r = runToEnd(S, run, tmax).res; o = { lap: r.lap, off: r.offMax, failed: !!r.failed, fuel: r.ext?.fuel?.L, t: r.secs?.map(x => x.t) }; } catch (e) { o = { err: String(e.message || e) }; }
  process.stdout.write(JSON.stringify(o) + '\n');
}
