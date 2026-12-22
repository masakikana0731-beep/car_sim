// 作り物の Tab5 ロガーのログ（tab5log/1）を書く（2026-12-16 追加）。fakelog.mjs --format tab5 と fakecoast.mjs から使う
// 本物の Tab5 の遅れ・周期はまだ測っていないので、ここの値（GPS の受け取りの遅れ 40〜70 ms、OBD の応答 30〜60 ms、OBD 車速の遅れ 0.1 s）は仮置き
import { G, fromXY } from './lib.mjs';

export const TAB5_COLS = ['t', 'gps_tow', 'lat', 'lon', 'alt', 'spd', 'hdg', 'vd', 'hacc', 'sacc', 'fix', 'sats', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'rpm', 'vss', 'tps', 'load', 'ect', 'iat', 'maf', 'map', 'amb', 'baro', 'tair', 'rh', 'mark'];

// rows：{t, x, y, v(m/s), ax(G, 車の前後の比力), ay(G), z(m), gear(0=ニュートラル), thr(0..1), yaw(rad/s, なければ ay から)}
// o：{geo, gpsHz, imuHz, rnd, randn, gears, final, R, idle, gpsNoise, env:{baro,tair,rh}, marks:[{t,m}], car, note}
export function writeTab5(rows, o) {
  const { geo, rnd, randn } = o, gpsHz = o.gpsHz ?? 10, imuHz = o.imuHz ?? 100, D = Math.PI / 180;
  const boot = 12.345, tow0 = 3 * 86400 + 10 * 3600 + 15 * 60;   // 起動からの秒の起点と、GPS の週の中の秒（作り物）
  const out = new Map();   // 時刻（ms の整数）→ 行（同じ時刻の値は 1 行にまとめる）
  const put = (t, kv) => { const key = Math.round((t + boot) * 1000); const r = out.get(key) || {}; Object.assign(r, kv); out.set(key, r); };
  const T = rows.map(r => r.t), tEnd = T.at(-1);
  // 記録の切れ目（行の間が 0.3 s より空いているところ）では何も書かない（作り物のつなぎ目で値がおかしくなるため）
  const gaps = []; for (let k = 1; k < rows.length; k++) if (rows[k].t - rows[k - 1].t > .3) gaps.push([rows[k - 1].t, rows[k].t]);
  const inGap = t => gaps.some(([a, b]) => t > a && t < b);
  const itp = t => { let lo = 0, hi = rows.length - 1; if (t <= T[0]) return rows[0]; if (t >= tEnd) return rows[hi]; while (hi - lo > 1) { const m = (lo + hi) >> 1; T[m] <= t ? lo = m : hi = m; } const a = rows[lo], b = rows[hi], u = (t - a.t) / ((b.t - a.t) || 1); const r = {}; for (const k of ['x', 'y', 'v', 'ax', 'ay', 'z', 'thr']) r[k] = a[k] + (b[k] - a[k]) * u; r.gear = u < .5 ? a.gear : b.gear; r.yaw = a.yaw != null ? a.yaw + (b.yaw - a.yaw) * u : null; return r; };
  // GPS：測った瞬間 te の値を、通信の遅れのあとの時刻 t に書く（gps_tow は測った瞬間の時刻）
  let ex = 0, ey = 0, prev = null; const tau = 4, gn = o.gpsNoise ?? .7;
  for (let te = 0; te <= tEnd; te += 1 / gpsHz) {
    if (inGap(te)) continue;
    const r = itp(te), a = Math.exp(-1 / gpsHz / tau); ex = a * ex + Math.sqrt(1 - a * a) * gn * randn(); ey = a * ey + Math.sqrt(1 - a * a) * gn * randn();
    const [la, lo] = fromXY(geo, r.x + ex + .15 * randn(), r.y + ey + .15 * randn());
    const r2 = itp(te + .05), r0 = itp(te - .05), dz = (r2.z - r0.z) / .1, hd = (90 - Math.atan2(r2.y - r0.y, r2.x - r0.x) / D + 360) % 360;
    const lat = .04 + .03 * rnd();
    put(te + lat, { gps_tow: (tow0 + te).toFixed(3), lat: la.toFixed(8), lon: lo.toFixed(8), alt: (r.z + 1.5 * randn()).toFixed(2), spd: Math.max(0, r.v + .05 * randn()).toFixed(3), hdg: r.v > 1 ? hd.toFixed(1) : '', vd: (-dz + .04 * randn()).toFixed(3), hacc: '1.2', sacc: '0.10', fix: 3, sats: 18 });
    prev = r;
  }
  // 加速度・角速度：端末をホルダーに立てた向き（ヨー 80°、ピッチ 65°、ロール 5°）、ロール 4°/G・ピッチ 1.5°/G で重力が混ざる
  const rz = a => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]], ry = a => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]], rx = a => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const mm = (A, B) => A.map((r, i) => B[0].map((_, j) => r.reduce((s, _, k) => s + A[i][k] * B[k][j], 0)));
  const Rp = mm(mm(rz(80 * D), ry(65 * D)), rx(5 * D)), RpT = Rp[0].map((_, j) => Rp.map(r => r[j])), rot = v => RpT.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  const bias = [.2, -.15, .1], gb = [.3, -.2, .1];
  if (imuHz > 0) for (let t = 0; t <= tEnd; t += 1 / imuHz) {
    if (inGap(t)) continue;
    const r = itp(t), ph = 4 * r.ay * D, th = 1.5 * r.ax * D;
    const fb = [r.ax * G - G * Math.sin(-th), r.ay * G + G * Math.sin(ph), G * Math.cos(ph) * Math.cos(th)];
    const a = rot(fb).map((v, j) => (v + bias[j] + .35 * randn()).toFixed(4));
    const yaw = r.yaw ?? (r.v > 1 ? r.ay * G / r.v : 0), w = rot([0, 0, yaw / D]).map((v, j) => (v + gb[j] + .15 * randn()).toFixed(3));
    put(t, { ax: a[0], ay: a[1], az: a[2], gx: w[0], gy: w[1], gz: w[2] });
  }
  // OBD（ELM327 系を想定）：車速・回転数・アクセル・負荷を順番に聞く（全部で毎秒 25 項目ほど）。水温・吸気温は 2 秒ごと
  const pids = ['vss', 'rpm', 'tps', 'load'], idle = o.idle ?? 800;
  if (o.obd !== false) {
    let k = 0, tLow = 0;
    for (let t = .2; t <= tEnd; k++) {
      if (inGap(t)) { t += .1; continue; }
      const rtt = .03 + .03 * rnd(), lowNow = t >= tLow, pid = lowNow ? (k % 2 ? 'ect' : 'iat') : pids[k % pids.length]; if (lowNow && k % 2) tLow = t + 2;
      const r = itp(t + rtt / 2), rl = itp(t + rtt / 2 - .1);   // ECU の車速は 0.1 s 遅れる（仮置き）
      let v;
      switch (pid) {
        case 'vss': v = Math.round(Math.max(0, rl.v) * 3.6); break;
        case 'rpm': { const g = r.gear > 0 && o.gears ? o.gears[r.gear - 1] * o.final : 0, n = g ? r.v / o.R * g * 60 / (2 * Math.PI) : 0; v = Math.round(Math.max(idle, n) / .25) * .25; if (r.gear > 0 && n < idle * .9 && r.thr < .05) v = idle; break; }
        case 'tps': v = +(Math.max(0, r.thr) * 100 * .85 + 14).toFixed(1); break;   // スロットル開度（全閉で 14% ほど出る車が多い：私の知識）
        case 'load': v = +(r.gear > 0 ? Math.max(15, r.thr * 95) : 18).toFixed(1); break;
        case 'ect': v = 86 + Math.round(randn()); break;
        case 'iat': v = Math.round((o.env?.tair ?? 15) + 8 + randn()); break;
      }
      put(t + rtt, { [pid]: v });
      t += rtt + .005;
    }
  }
  if (o.env) for (let t = .5; t <= tEnd; t += 1) put(t, { baro: (o.env.baro + .1 * randn()).toFixed(1), tair: (o.env.tair + .1 * randn()).toFixed(1), rh: (o.env.rh + .5 * randn()).toFixed(0) });
  for (const m of o.marks || []) put(m.t, { mark: m.m });
  const keys = [...out.keys()].sort((a, b) => a - b);
  const lines = [`# tab5log/1 car=${o.car || ''} gnss=fake imu=bmi270 note=${o.note || 'fake'}`, '# start_utc=2026-12-16T10:15:00Z clock=esp_timer', TAB5_COLS.join(',')];
  for (const key of keys) { const r = out.get(key); lines.push([(key / 1000).toFixed(3), ...TAB5_COLS.slice(1).map(c => r[c] ?? '')].join(',')); }
  return lines.join('\n') + '\n';
}
