// M5Stack Tab5 ロガーのログ（tab5log/1）を読む（2026-12-16 追加）。形式は TAB5_LOG.md
// 1 行に 1 つの測定（GPS・加速度・OBD・環境のどれか）。空欄はその行に無い値。時刻 t は Tab5 の起動からの秒（1 つの時計）
import { G, median, quant } from './lib.mjs';

export const isTab5 = text => /^\s*#\s*tab5log\//i.test(text.slice(0, 200));

const OBD_KEYS = ['rpm', 'vss', 'tps', 'load', 'ect', 'iat', 'maf', 'map', 'amb'];
const ENV_KEYS = ['baro', 'tair', 'rh'];

export function parseTab5(text) {
  const lines = text.split(/\r?\n/), meta = {};
  let k = 0;
  for (; k < lines.length; k++) {
    const l = lines[k].trim(); if (!l) continue;
    if (!l.startsWith('#')) break;
    const m = l.slice(1).trim(); if (/^tab5log\//i.test(m)) { meta.version = m.split(/\s+/)[0]; for (const kv of m.split(/\s+/).slice(1)) { const [a, b] = kv.split('='); if (b != null) meta[a] = b; } continue; }
    for (const kv of m.split(/\s+/)) { const [a, b] = kv.split('='); if (b != null) meta[a] = b; }
  }
  const H = lines[k].split(',').map(s => s.trim().toLowerCase()), I = n => H.indexOf(n);
  if (I('t') < 0) throw new Error('tab5log：t の列がありません');
  const col = {}; for (const n of H) col[n] = I(n);
  const num = s => s == null || s === '' ? NaN : +s;
  const gps = [], imu = [], gyro = [], marks = [], obd = {}, env = {};
  for (const n of OBD_KEYS) obd[n] = []; for (const n of ENV_KEYS) env[n] = [];
  const has = n => col[n] != null && col[n] >= 0;
  for (k++; k < lines.length; k++) {
    const l = lines[k]; if (!l || l[0] === '#') continue;
    const c = l.split(','), t = num(c[col.t]); if (!Number.isFinite(t)) continue;
    const g = n => has(n) ? num(c[col[n]]) : NaN;
    const la = g('lat'), lo = g('lon');
    if (Number.isFinite(la) && Number.isFinite(lo) && !(la === 0 && lo === 0) && !(g('fix') < 2)) {
      gps.push({ t, tow: g('gps_tow'), lat: la, lon: lo, v: g('spd'), alt: g('alt'), vd: g('vd'), hdg: g('hdg'), sacc: g('sacc'), hacc: g('hacc') });
    }
    const a = [g('ax'), g('ay'), g('az')]; if (a.every(Number.isFinite)) imu.push({ t, a });
    const w = [g('gx'), g('gy'), g('gz')]; if (w.every(Number.isFinite)) gyro.push({ t, w });
    for (const n of OBD_KEYS) { const v = g(n); if (Number.isFinite(v)) obd[n].push({ t, v }); }
    for (const n of ENV_KEYS) { const v = g(n); if (Number.isFinite(v)) env[n].push({ t, v }); }
    if (has('mark') && c[col.mark] && c[col.mark].trim()) marks.push({ t, m: c[col.mark].trim() });
  }
  // GPS の時刻合わせ：受け取った時刻 t には通信の遅れが乗る。測った瞬間の時刻（gps_tow）があれば、
  // 「t − gps_tow」のいちばん小さい側（下から 2%）を遅れゼロとみなして、測った瞬間の時刻に直す
  const timing = { gpsLatency: null, gpsTimeFixed: false };
  const tw = gps.filter(p => Number.isFinite(p.tow));
  if (tw.length > 20) {
    let d = tw.map(p => p.t - p.tow);
    const wk = 604800; d = d.map(x => x - Math.round((x - d[0]) / wk) * wk);   // 週の切り替わり
    const off = quant(d, .02); timing.gpsLatency = median(d) - off; timing.gpsTimeFixed = true;
    for (const p of gps) if (Number.isFinite(p.tow)) { let tc = p.tow + off; tc += Math.round((p.t - tc) / wk) * wk; p.t = tc; }
    gps.sort((x, y) => x.t - y.t);
  }
  return { gps, imu, car: [], gyro, obd, env, marks, meta, timing, cols: { t: 't', lat: 'lat', lon: 'lon', v: 'spd', alt: 'alt', accX: has('ax') ? 'ax' : undefined, accY: has('ay') ? 'ay' : undefined, accZ: has('az') ? 'az' : undefined } };
}

// 2 つの量のずれ（秒）を相互相関で見る。b が a より lag 秒遅れているとき正
export function estLag(ta, ya, tb, yb, maxLag = 1, dt = .02) {
  if (ta.length < 20 || tb.length < 20) return null;
  const t0 = Math.max(ta[0], tb[0]) + maxLag, t1 = Math.min(ta.at(-1), tb.at(-1)) - maxLag; if (t1 - t0 < 10) return null;
  const itp = (T, Y) => { let j = 0; return t => { while (j < T.length - 2 && T[j + 1] < t) j++; while (j > 0 && T[j] > t) j--; const u = (t - T[j]) / ((T[j + 1] - T[j]) || 1); return Y[j] + (Y[j + 1] - Y[j]) * Math.max(0, Math.min(1, u)); }; };
  const n = Math.floor((t1 - t0) / dt), A = new Float64Array(n);
  { const f = itp(ta, ya); for (let i = 0; i < n; i++) A[i] = f(t0 + i * dt); }
  const ma = A.reduce((s, x) => s + x, 0) / n;
  let best = -2, bl = 0; const res = [];
  for (let L = -maxLag; L <= maxLag + 1e-9; L += dt) {
    const f = itp(tb, yb); let sab = 0, saa = 0, sbb = 0, mb = 0; const B = new Float64Array(n);
    for (let i = 0; i < n; i++) { B[i] = f(t0 + i * dt + L); mb += B[i]; } mb /= n;
    for (let i = 0; i < n; i++) { const x = A[i] - ma, y = B[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    const r = sab / Math.sqrt(saa * sbb || 1); res.push([L, r]); if (r > best) { best = r; bl = L; }
  }
  // 山の頂点を放物線でなめらかに
  const i = res.findIndex(x => x[0] === bl);
  if (i > 0 && i < res.length - 1) { const [a, b, c] = [res[i - 1][1], res[i][1], res[i + 1][1]], den = a - 2 * b + c; if (den < 0) bl += .5 * (a - c) / den * dt; }
  return { lag: bl, r: best };
}

// OBD の値を時刻で引けるように（線形補間、範囲外は NaN）
export function series(arr) {
  const T = arr.map(p => p.t), Y = arr.map(p => p.v);
  return t => { if (!T.length || t < T[0] || t > T.at(-1)) return NaN; let lo = 0, hi = T.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; } const u = (t - T[lo]) / ((T[hi] - T[lo]) || 1); return Y[lo] + (Y[hi] - Y[lo]) * u; };
}

// 空気の密度の半分（ρ/2）。気圧 hPa・気温 ℃・湿度 %（湿った空気は少し軽い）
export function qHalfOf(baro, tair, rh) {
  if (!Number.isFinite(baro) || !Number.isFinite(tair)) return null;
  const T = tair + 273.15, es = 6.1078 * Math.pow(10, 7.5 * tair / (tair + 237.3)), pv = Number.isFinite(rh) ? rh / 100 * es : 0;
  return ((baro - pv) * 100 / (287.05 * T) + pv * 100 / (461.5 * T)) / 2;
}

export { G };
