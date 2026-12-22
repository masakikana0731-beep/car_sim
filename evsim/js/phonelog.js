// スマホの走行記録を読み込んでコースに重ねる（提案書 D3、2026-12-10）
// 読めるもの：GPX（<trkpt lat lon><ele><time>）、CSV（見出しの行から列を探す。phyphox・Sensor Logger・GPS Logger などの一般的な列名）
//  CSV の列：時刻（time / timestamp / seconds、秒・ミリ秒・ナノ秒・日時の文字列）、緯度・経度（lat / lon）、速度（speed、m/s。見出しに km/h があれば km/h）、
//  標高（alt / ele / height）、加速度（ax・ay・az、なくてもよい）
// コースの座標：岡山は OSM way 177330893 の最初の点、暗峠は国道308号の始点を原点にした平面（cars の変換に合わせて最小二乗で求めた係数、誤差 1 m 以下）
// 速度がない記録は位置の差から求める。横G は「速度×進行方向の変化率」から求める（加速度センサーは向きが分からないので使わない）
import { getTrack, nearest, extGeo } from './track.js';
const DEG = Math.PI / 180, RE = 6378137;
export const GEO = {
  okayama: { lat0: 34.9199087, lon0: 134.224408, ax: 1.0000709, bx: 262.04, ay: .9932003, by: -506.995 },
  kuragari: { lat0: 34.6731616, lon0: 135.6408231, ax: 1.0000709, bx: 0, ay: .9932003, by: 0 },
};
GEO.kuragari_dn = GEO.kuragari;
// 緯度経度 → コースの座標（x 東・y 北、m）
export function toXY(g, lat, lon) {
  const xe = (lon - g.lon0) * DEG * RE * Math.cos(g.lat0 * DEG), ys = -(lat - g.lat0) * DEG * RE;
  return [g.ax * xe + g.bx, -(g.ay * ys + g.by)];
}
function parseTime(s) {
  if (s == null || s === '') return NaN;
  const n = Number(s);
  if (Number.isFinite(n)) return n > 1e17 ? n / 1e9 : n > 1e11 ? n / 1e3 : n;   // ns・ms・s
  const t = Date.parse(s); return Number.isFinite(t) ? t / 1000 : NaN;
}
function parseGPX(text) {
  const out = [], re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g; let m;
  while ((m = re.exec(text))) {
    const at = k => (m[1].match(new RegExp(k + '\\s*=\\s*"([^"]+)"')) || [])[1], tag = k => (m[2].match(new RegExp('<' + k + '>([^<]+)</' + k + '>')) || [])[1];
    const sp = (m[2].match(/<(?:\w+:)?speed>([^<]+)</) || [])[1];
    out.push({ t: parseTime(tag('time')), lat: +at('lat'), lon: +at('lon'), alt: tag('ele') != null ? +tag('ele') : NaN, v: sp != null ? +sp : NaN });
  }
  return out;
}
function parseCSV(text) {
  // 見出しの行：緯度と経度の列がある最初の行（RaceChrono などは前に説明の行が数行ある。2026-12-11）
  let lines = text.split(/\r?\n/).filter(l => l.trim()); const hk = lines.findIndex(l => /lat/i.test(l) && /lon|lng/i.test(l) || /緯度/.test(l) && /経度/.test(l)); if (hk > 0) lines = lines.slice(hk);
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const split = l => l.split(sep).map(c => c.trim().replace(/^"|"$/g, ''));
  const H = split(lines[0]).map(h => h.toLowerCase()), find = (...re) => H.findIndex(h => re.some(r => r.test(h)));
  const iT = find(/^time|timestamp|seconds|^t\b|日時|時刻/), iLa = find(/^lat|latitude|緯度/), iLo = find(/^lon|^lng|longitude|経度/);
  const iV = find(/gps.*speed|^speed|speed \(|velocity|速度/) >= 0 ? find(/gps.*speed|^speed|speed \(|velocity|速度/) : find(/speed/), iA = find(/^alt|altitude|elev|height|標高|高度/);
  if (iLa < 0 || iLo < 0) throw new Error('緯度・経度の列が見つかりません（見出しに lat・lon が必要）');
  const kmh = iV >= 0 && /km\/?h/.test(H[iV]);
  const out = [];
  for (let k = 1; k < lines.length; k++) {
    const c = split(lines[k]), la = +c[iLa], lo = +c[iLo]; if (!Number.isFinite(la) || !Number.isFinite(lo) || (la === 0 && lo === 0)) continue;
    out.push({ t: iT >= 0 ? parseTime(c[iT]) : k, lat: la, lon: lo, alt: iA >= 0 ? +c[iA] : NaN, v: iV >= 0 && c[iV] !== '' ? +c[iV] / (kmh ? 3.6 : 1) : NaN });
  }
  return out;
}
export function parsePhoneLog(text) {
  const pts = /<gpx[\s>]/i.test(text.slice(0, 2000)) ? parseGPX(text) : parseCSV(text);
  if (pts.length < 5) throw new Error('位置の記録が少なすぎます（' + pts.length + ' 点）');
  pts.sort((a, b) => a.t - b.t); const t0 = pts[0].t; for (const p of pts) p.t -= t0;
  return pts;
}
// 記録をコースに重ねる。返り値：{ L: [{t, s, v(km/h), ay(G), alt, d(中心線からの距離 m)}], onTrack: 割合, ... }
//  閉じたコース（岡山）：コントロールラインを越えるたびに周を数え、いちばん速い1周を使う。開いた道（暗峠）：スタートからゴールまで
export function phoneToCourse(pts, trackId) {
  const g = GEO[trackId] || extGeo(trackId); if (!g) throw new Error('このコースには重ねられません');
  const T = getTrack(trackId), L = T.N * T.ds, raw = [];
  let hint = -1;
  for (const p of pts) {
    const [x, y] = toXY(g, p.lat, p.lon), i = nearest(T, x, y, hint, 60); hint = i;
    const d = Math.hypot(x - T.X[i], y - T.Y[i]), s = T.open ? (i - T.startI) * T.ds : i * T.ds;
    raw.push({ t: p.t, x, y, i, s, d, alt: p.alt, v: p.v });
  }
  // 速度がない点：位置の差（前後1点）から
  for (let k = 0; k < raw.length; k++) if (!Number.isFinite(raw[k].v)) { const a = raw[Math.max(0, k - 1)], b = raw[Math.min(raw.length - 1, k + 1)]; raw[k].v = b.t > a.t ? Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t) : 0; }
  // 横G：進行方向の変化率×速度（前後 ±1 s ほどで差分）
  for (let k = 0; k < raw.length; k++) {
    let a = k, b = k; while (a > 0 && raw[k].t - raw[a].t < 1.5) a--; while (b < raw.length - 1 && raw[b].t - raw[k].t < 1.5) b++;
    const h = (p, q) => Math.atan2(q.y - p.y, q.x - p.x), a1 = a < k ? h(raw[a], raw[k]) : NaN, a2 = b > k ? h(raw[k], raw[b]) : NaN;
    let dh = a2 - a1; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); const dt = (raw[b].t - raw[a].t) / 2;
    raw[k].ay = Number.isFinite(dh) && dt > 0 && Math.hypot(raw[b].x - raw[a].x, raw[b].y - raw[a].y) > 3 ? raw[k].v * dh / dt / 9.81 : 0;
  }
  const near = raw.filter(r => r.d < 15).length / raw.length;
  let seg = raw;
  if (!T.open) {   // 周ごとに切る（s が大きい値から小さい値へ跳んだところ）
    const laps = []; let cur = [];
    for (let k = 0; k < raw.length; k++) { if (cur.length && raw[k].s < cur.at(-1).s - L / 2) { laps.push(cur); cur = []; } if (raw[k].d < 15) cur.push(raw[k]); }
    if (cur.length) laps.push(cur);
    const full = laps.filter(l => l.length > 10 && l[0].s < 100 && l.at(-1).s > L - 100);
    seg = full.length ? full.reduce((b, l) => (l.at(-1).t - l[0].t) < (b.at(-1).t - b[0].t) ? l : b) : laps.reduce((b, l) => l.length > b.length ? l : b, []);
    seg.lap = full.length ? seg.at(-1).t - seg[0].t : NaN; seg.nLaps = full.length;
  } else {
    const len = (T.finishI - T.startI) * T.ds, ok = raw.filter(r => r.d < 15 && r.s >= -5 && r.s <= len + 5);
    seg = ok; const a = ok.find(r => r.s > 2), b = ok.find(r => r.s >= len - 15); seg.lap = a && b && b.t > a.t ? b.t - a.t + Math.max(0, len - b.s) / Math.max(b.v, 1) : NaN;   // ゴールの手前15mまでに来た点から、残りをその速度で補う
  }
  const t0 = seg.length ? seg[0].t : 0;
  const out = seg.map(r => ({ x: r.s, tt: r.t - t0, v: r.v * 3.6, ay: r.ay, alt: r.alt, d: r.d }));
  return { L: out, lap: seg.lap, nLaps: seg.nLaps, onTrack: near, n: raw.length, track: trackId };
}
// シムの記録（ロガーの系列）との比較：同じ距離の速度の差の平均・RMS、標高の差（スマホ − コース）の平均
export function compareWithSim(ph, simL, T) {
  if (!ph?.L?.length || !simL?.length) return null;
  const at = (L, s, k) => { let lo = 0, hi = L.length - 1; if (s < L[0].x || s > L[hi].x) return NaN; while (hi - lo > 1) { const m = (lo + hi) >> 1; L[m].x < s ? lo = m : hi = m; } const a = L[lo], b = L[hi]; return a[k] + (b[k] - a[k]) * (s - a.x) / ((b.x - a.x) || 1); };
  let n = 0, sd = 0, s2 = 0, za = 0, nz = 0;
  for (const r of ph.L) { const v = at(simL, r.x, 'v'); if (Number.isFinite(v)) { sd += r.v - v; s2 += (r.v - v) ** 2; n++; }
    if (T && Number.isFinite(r.alt)) { const i = Math.min(T.N - 1, Math.max(0, Math.round((T.open ? r.x / T.ds + T.startI : r.x / T.ds)))); za += r.alt - T.Z[i]; nz++; } }
  return { n, dv: n ? sd / n : NaN, rms: n ? Math.sqrt(s2 / n) : NaN, dz: nz ? za / nz : NaN };
}
