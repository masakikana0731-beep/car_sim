// 実走ログ → タイヤμ（veh.fr の倍率）と運転の余裕（opt.planMul）を合わせるための共通処理（2026-12-11 追加）
// car_sim 本体（js/）は読むだけで書きかえない。
//
// 考え方（くわしくは README.md）
//  - μ：まっすぐのブレーキの最大減速度（と、いちばん攻めたコーナーの横G）を、シムの「限界の走り」の同じ場所と比べる
//  - 運転の余裕：コーナーごとの横Gの山（とコーナーの最低速度）を、合わせた μ のシムの限界の走りと比べる
//  - シムの記録もログと同じ「測り方」（同じサンプリング・同じ微分・同じならし）を通してから比べるので、
//    1 Hz の GPS で山がつぶれる分は両方に同じだけかかって打ち消し合う
import { GEO, toXY } from '../../js/phonelog.js';
import { getTrack, nearest, extGeo } from '../../js/track.js';

export const G = 9.80665;
const DEG = Math.PI / 180, RE = 6378137;

// ───────── 読み込み ─────────
// CSV（, ; タブ）または GPX。GPS の行と加速度の行が混ざっていてもよい（空欄の列は無視）。
// 返り値：{ gps:[{t,lat,lon,v,alt}], imu:[{t,a:[x,y,z]}](端末の向きのまま), car:[{t,ax,ay}](車の向きの G。RaceChrono などが出す場合) , cols }
export function parseLog(text, colMap = {}) {
  if (/<gpx[\s>]/i.test(text.slice(0, 3000))) return parseGPX(text);
  let lines = text.split(/\r?\n/).filter(l => l.trim());
  // 見出しの行：時刻か緯度か加速度らしい語を2つ以上含む最初の行（RaceChrono は前に説明の行がある）
  const score = l => [/time|timestamp|seconds|時刻/i, /lat|緯度/i, /lon|lng|経度/i, /acc|accel|加速度/i, /speed|速度/i].filter(r => r.test(l)).length;
  const hk = lines.findIndex(l => score(l) >= 2); if (hk > 0) lines = lines.slice(hk);
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const split = l => l.split(sep).map(c => c.trim().replace(/^"|"$/g, ''));
  const H = split(lines[0]).map(h => h.toLowerCase());
  const find = (...re) => H.findIndex(h => re.some(r => r.test(h)));
  const byName = k => colMap[k] != null ? H.indexOf(String(colMap[k]).toLowerCase()) : -1;
  const pick = (k, ...re) => { const i = byName(k); return i >= 0 ? i : find(...re); };
  const isLatitude = h => /^lat|latitude|緯度/.test(h) && !/acc|accel|lateral/.test(h);
  const iT = pick('t', /^time|timestamp|seconds_elapsed|seconds|^t$|^t \(|日時|時刻/);
  const iLa = byName('lat') >= 0 ? byName('lat') : H.findIndex(isLatitude);
  const iLo = pick('lon', /^lon|^lng|longitude|経度/);
  let iV = pick('v', /gps.*speed|^speed|speed \(|velocity|速度/); if (iV < 0) iV = find(/speed/);
  const iA = pick('alt', /^alt|altitude|elev|height|標高|高度/);
  // 車の向きの加速度（RaceChrono・Dragy・RaceBox などの「lateral / longitudinal」）
  const iCy = pick('ay', /lateral.*acc|acc.*lat(?!itude)|lat.*g\b|横g|横加速度/), iCx = pick('ax', /longitudinal.*acc|acc.*lon(?!gitude)|lon.*g\b|縦g|前後加速度/);
  // 端末の向きのままの加速度（x y z）
  let iX = pick('accx', /acc.*\bx\b|acc.*_x|accx|^ax$|^x$|x \(m\/s/), iY = pick('accy', /acc.*\by\b|acc.*_y|accy|^ay$|^y$|y \(m\/s/), iZ = pick('accz', /acc.*\bz\b|acc.*_z|accz|^az$|^z$|z \(m\/s/);
  if (iCy >= 0 && iY === iCy) iY = -1;
  const kmh = iV >= 0 && /km\/?h/.test(H[iV]), unitG = k => k >= 0 && /\(g\)|\bg\b|\[g\]|_g$/.test(H[k]) && !/m\/s/.test(H[k]);
  const sc = k => unitG(k) ? 1 : 1 / G;   // 車の向きの加速度は G に、端末の加速度は m/s² のまま（G 単位なら G を掛ける）
  const gps = [], imu = [], car = [];
  for (let k = 1; k < lines.length; k++) {
    const c = split(lines[k]), t = iT >= 0 ? parseTime(c[iT]) : k; if (!Number.isFinite(t)) continue;
    const la = iLa >= 0 ? num(c[iLa]) : NaN, lo = iLo >= 0 ? num(c[iLo]) : NaN;
    if (Number.isFinite(la) && Number.isFinite(lo) && !(la === 0 && lo === 0)) gps.push({ t, lat: la, lon: lo, v: iV >= 0 ? num(c[iV]) / (kmh ? 3.6 : 1) : NaN, alt: iA >= 0 ? num(c[iA]) : NaN });
    if (iX >= 0 && iY >= 0 && iZ >= 0) { const a = [num(c[iX]), num(c[iY]), num(c[iZ])]; if (a.every(Number.isFinite)) imu.push({ t, a: unitG(iX) ? a.map(x => x * G) : a }); }
    if (iCx >= 0 && iCy >= 0) { const ax = num(c[iCx]) * sc(iCx), ay = num(c[iCy]) * sc(iCy); if (Number.isFinite(ax) && Number.isFinite(ay)) car.push({ t, ax, ay }); }
  }
  return { gps, imu, car, cols: { t: H[iT], lat: H[iLa], lon: H[iLo], v: H[iV], alt: H[iA], carAx: H[iCx], carAy: H[iCy], accX: H[iX], accY: H[iY], accZ: H[iZ] } };
}
function num(s) { if (s == null || s === '') return NaN; return +s; }
function parseTime(s) {
  if (s == null || s === '') return NaN;
  const n = Number(s);
  if (Number.isFinite(n)) return n > 1e17 ? n / 1e9 : n > 1e11 ? n / 1e3 : n;
  const t = Date.parse(s); return Number.isFinite(t) ? t / 1000 : NaN;
}
function parseGPX(text) {
  const gps = [], re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g; let m;
  while ((m = re.exec(text))) {
    const at = k => (m[1].match(new RegExp(k + '\\s*=\\s*"([^"]+)"')) || [])[1], tag = k => (m[2].match(new RegExp('<' + k + '>([^<]+)</' + k + '>')) || [])[1];
    const sp = (m[2].match(/<(?:\w+:)?speed>([^<]+)</) || [])[1];
    gps.push({ t: parseTime(tag('time')), lat: +at('lat'), lon: +at('lon'), alt: tag('ele') != null ? +tag('ele') : NaN, v: sp != null ? +sp : NaN });
  }
  return { gps, imu: [], car: [], cols: { gpx: true } };
}
// 複数のファイル（Sensor Logger の Location.csv と Accelerometer.csv など）をまとめる
export function mergeLogs(list) {
  const o = { gps: [], imu: [], car: [], cols: [], marks: [] };
  for (const L of list) { o.gps.push(...L.gps); o.imu.push(...L.imu); o.car.push(...L.car); o.cols.push(L.cols); o.marks.push(...(L.marks || [])); }
  for (const k of ['gps', 'imu', 'car']) o[k].sort((a, b) => a.t - b.t);
  const t0 = Math.min(...['gps', 'imu', 'car'].filter(k => o[k].length).map(k => o[k][0].t));
  for (const k of ['gps', 'imu', 'car', 'marks']) for (const p of o[k]) p.t -= t0;
  return o;
}
// 緯度経度 ⇔ コースの平面（phonelog.js の toXY の逆）
export function fromXY(g, x, y) {
  const xe = (x - g.bx) / g.ax, ys = (-y - g.by) / g.ay;
  return [g.lat0 - ys / (DEG * RE), g.lon0 + xe / (DEG * RE * Math.cos(g.lat0 * DEG))];
}
export function geoOf(trackId) { const g = GEO[trackId] || extGeo(trackId); if (!g) throw new Error('このコースには緯度経度の原点がありません：' + trackId); return g; }

// ───────── 小道具 ─────────
export const median = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); if (!b.length) return NaN; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
export const quant = (a, q) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); if (!b.length) return NaN; const p = (b.length - 1) * q, i = Math.floor(p); return b[i] + (b[Math.min(i + 1, b.length - 1)] - b[i]) * (p - i); };
// 時刻 t の並び（等間隔でなくてよい）に対する、幅 w 秒の移動平均
export function smoothT(t, y, w) {
  const n = y.length, out = new Float64Array(n); let a = 0, b = 0, s = 0, c = 0;
  for (let k = 0; k < n; k++) {
    while (b < n && t[b] <= t[k] + w / 2) { if (Number.isFinite(y[b])) { s += y[b]; c++; } b++; }
    while (t[a] < t[k] - w / 2) { if (Number.isFinite(y[a])) { s -= y[a]; c--; } a++; }
    out[k] = c ? s / c : NaN;
  }
  return out;
}
function interp(t, y, tq) { // t は昇順
  let lo = 0, hi = t.length - 1; if (tq <= t[0]) return y[0]; if (tq >= t[hi]) return y[hi];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; t[m] < tq ? lo = m : hi = m; }
  return y[lo] + (y[hi] - y[lo]) * (tq - t[lo]) / ((t[hi] - t[lo]) || 1);
}

// ───────── 測り方（ログにもシムにも同じものを使う） ─────────
// GPS の点（x,y,v,t）から、進行方向の変化×速度で横G、速度の変化で前後G を出す。
// 窓 hw 秒（前後）で差分をとる。1 Hz なら 1 s、10 Hz 以上なら 0.3 s。
//  位置のゆれ（白いノイズ）が横G を大きく乱すので、4 Hz 以上なら位置を 1 秒でならしてから差分をとる（シムにも同じことをする）
export function gpsAccel(P0, hw) {
  const n = P0.length, ax = new Float64Array(n), ay = new Float64Array(n), ts = P0.map(p => p.t), rate = rateOf(ts);
  const P = rate >= 4 ? (() => { const xs = smoothT(ts, P0.map(p => p.x), 1.0), ys = smoothT(ts, P0.map(p => p.y), 1.0); return P0.map((p, k) => ({ t: p.t, v: p.v, x: xs[k], y: ys[k] })); })() : P0;
  for (let k = 0; k < n; k++) {
    let a = k, b = k; while (a > 0 && P[k].t - P[a].t < hw - 1e-6) a--; while (b < n - 1 && P[b].t - P[k].t < hw - 1e-6) b++;
    const h = (p, q) => Math.atan2(q.y - p.y, q.x - p.x), dt = P[b].t - P[a].t;
    if (dt <= 0 || a === k || b === k) { ax[k] = ay[k] = NaN; continue; }
    let dh = h(P[k], P[b]) - h(P[a], P[k]); dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    const moved = Math.hypot(P[b].x - P[a].x, P[b].y - P[a].y);
    ay[k] = moved > 2 ? P[k].v * dh / (dt / 2) / G : 0;    // 左が正
    ax[k] = (P[b].v - P[a].v) / dt / G;
  }
  return { ax, ay };
}
// 速度の変化（GPS）＝ 加速度センサーの前後G − 坂の分。比べる前に坂の分を足しておく（コースの標高から。中心線から 20 m 以内の点だけ）
export function gradeFix(T, P, ax) {
  for (let k = 0; k < P.length; k++) { if (P[k].d != null && P[k].d > 20) continue; const i = ((Math.round((T.open ? P[k].s / T.ds + T.startI : P[k].s / T.ds)) % T.N) + T.N) % T.N; const g = T.GR?.[i]; if (Number.isFinite(g) && Number.isFinite(ax[k])) ax[k] += g / Math.sqrt(1 + g * g); }
}
export function rateOf(ts) { const d = []; for (let k = 1; k < ts.length; k++) d.push(ts[k] - ts[k - 1]); const m = median(d); return m > 0 ? 1 / m : NaN; }
export function gpsWindow(rate) { return rate >= 8 ? .5 : rate >= 4 ? .6 : 1.0; }

// ───────── 加速度センサーの向き合わせ ─────────
// 端末のままの加速度 a(3軸) を、GPS から出した前後G・横G（＋重力）に最小二乗で回す（Kabsch 法）。
// その後、前後・横それぞれの倍率を、GPS 側と比べて合わせる（車体のロールで横G が数%大きく出る分などを取る）。
// GPS の横G は 1 Hz だとつぶれるので、両方を 1 s でならしてから比べる。
//  hw：gpsAccel の窓。GPS の G は差分の分だけならされているので、端末側にも同じならしをかけてから比べる
//  （かけないと倍率が数%小さく出る。速度の差分 ±hw ＝ 加速度の幅 2hw の平均、向きの差分 ≒ 幅 hw の平均）
//  fitScale=false（GPS が 4 Hz 未満）：GPS の G がつぶれていて倍率の基準にならないので、回転とずれだけ合わせて倍率は 1 のまま
export function alignImu(imu, gpsT, gAx, gAy, hw = .3, fitScale = true) {
  const it = imu.map(p => p.t), S0 = [0, 1, 2].map(j => smoothT(it, imu.map(p => p.a[j]), 1.0));
  const S = [0, 1, 2].map(j => smoothT(it, Array.from(smoothT(it, imu.map(p => p.a[j]), 2 * hw)), 1.0)), Sy = [0, 1, 2].map(j => smoothT(it, Array.from(smoothT(it, imu.map(p => p.a[j]), hw)), 1.0));
  const mag = median(imu.map(p => Math.hypot(...p.a))), hasG = mag > 6;   // 重力を含むか（約 9.8）
  const gx = smoothT(gpsT, Array.from(gAx), 1.0), gy = smoothT(gpsT, Array.from(gAy), 1.0);
  // 組を作る：GPS の時刻ごとに、ならした端末の加速度
  const src = [], dst = [], tk = [];
  for (let k = 0; k < gpsT.length; k++) {
    if (!Number.isFinite(gx[k]) || !Number.isFinite(gy[k])) continue;
    const a = [0, 1, 2].map(j => interp(it, S0[j], gpsT[k])); src.push(a); tk.push(k); dst.push([gx[k] * G, gy[k] * G, hasG ? G : 0]);
  }
  if (src.length < 30) return null;
  const R = kabsch(src, dst);
  const rot = a => [0, 1, 2].map(i => R[i][0] * a[0] + R[i][1] * a[1] + R[i][2] * a[2]);
  // 倍率：同じならしをかけた値どうしの傾き（原点を通る）。前後は幅 2hw、横は幅 hw
  // 切片つきの直線（切片＝センサーのずれ・取り付けの傾きで混ざった重力の一定分）
  const rs = tk.map(k => { const ax = rot([0, 1, 2].map(j => interp(it, S[j], gpsT[k]))), ay = rot([0, 1, 2].map(j => interp(it, Sy[j], gpsT[k]))); return [ax[0], ay[1]]; });
  const fitLine = (xs, ys) => { const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n; let sxx = 0, sxy = 0; for (let k = 0; k < n; k++) { sxx += (xs[k] - mx) ** 2; sxy += (xs[k] - mx) * (ys[k] - my); } const b = sxy / sxx; return [b, my - b * mx]; };
  // 外れ値（記録の飛び・GPS の乱れ）を除いてもう一度：残差が 3σ を超える点を外す
  const robust = (xs, ys) => { let [b, c] = fitLine(xs, ys); for (let it = 0; it < 2; it++) { const r = xs.map((x, k) => ys[k] - b * x - c), sd = Math.sqrt(r.reduce((a, v) => a + v * v, 0) / r.length), keep = r.map(v => Math.abs(v) < 3 * sd); [b, c] = fitLine(xs.filter((_, k) => keep[k]), ys.filter((_, k) => keep[k])); } return [b, c]; };
  const one = (xs, ys) => [1, ys.reduce((a, y, k) => a + y - xs[k], 0) / xs.length];
  const fit = fitScale ? robust : one;
  const [kx, cx] = fit(rs.map(r => r[0]), dst.map(d => d[0])), [ky, cy] = fit(rs.map(r => r[1]), dst.map(d => d[1]));
  let res = 0; for (let k = 0; k < rs.length; k++) res += (rs[k][0] * kx + cx - dst[k][0]) ** 2 + (rs[k][1] * ky + cy - dst[k][1]) ** 2;
  const rmsG = Math.sqrt(res / rs.length / 2) / G;
  const out = imu.map(p => { const r = rot(p.a); return { t: p.t, ax: (r[0] * kx + cx) / G, ay: (r[1] * ky + cy) / G }; });
  return { out, R, kx, ky, cx: cx / G, cy: cy / G, rmsG, hasG, n: src.length };
}
// 3×3 の回転 R（R·src ≈ dst）。SVD は使わず、四元数の固有ベクトル（Horn 法）で求める
function kabsch(src, dst) {
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < src.length; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += src[k][i] * dst[k][j];
  const [[Sxx, Sxy, Sxz], [Syx, Syy, Syz], [Szx, Szy, Szz]] = M;
  const N = [[Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx], [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz], [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy], [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz]];
  // べき乗法（いちばん大きい固有値。負の固有値を避けるため対角をずらす）
  const sh = Math.abs(Sxx) + Math.abs(Syy) + Math.abs(Szz) + Math.abs(Sxy) + Math.abs(Sxz) + Math.abs(Syx) + Math.abs(Syz) + Math.abs(Szx) + Math.abs(Szy);
  for (let i = 0; i < 4; i++) N[i][i] += sh;
  let q = [1, .1, .1, .1];
  for (let it = 0; it < 500; it++) { const r = [0, 1, 2, 3].map(i => N[i][0] * q[0] + N[i][1] * q[1] + N[i][2] * q[2] + N[i][3] * q[3]), n = Math.hypot(...r); q = r.map(x => x / n); }
  const [w, x, y, z] = q;
  return [[w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)], [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)], [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z]];
}

// ───────── コースに重ねる ─────────
// 全部の点を中心線の距離 s に直し、周ごとに分ける。返り値 { laps:[{i0,i1,t0,t1,lap}], P:[{t,x,y,v,s,d,lap}] }
export function mapToCourse(gps, trackId) {
  const g = geoOf(trackId), T = getTrack(trackId), L = T.N * T.ds; let hint = -1;
  const P = gps.map(p => { const [x, y] = toXY(g, p.lat, p.lon), i = nearest(T, x, y, hint, 60); hint = i; return { t: p.t, x, y, v: p.v, s: T.open ? (i - T.startI) * T.ds : i * T.ds, d: Math.hypot(x - T.X[i], y - T.Y[i]) }; });
  // 速度がない点は位置の差から
  for (let k = 0; k < P.length; k++) if (!Number.isFinite(P[k].v)) { const a = P[Math.max(0, k - 1)], b = P[Math.min(P.length - 1, k + 1)]; P[k].v = b.t > a.t ? Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t) : 0; }
  const laps = []; let lap = 0, start = -1;
  for (let k = 1; k < P.length; k++) {
    if (!T.open && P[k].s < P[k - 1].s - L / 2 && P[k].d < 20) {  // コントロールラインを越えた
      const tc = P[k - 1].t + (P[k].t - P[k - 1].t) * ((L - P[k - 1].s) / ((L - P[k - 1].s) + P[k].s || 1));
      if (start >= 0) { const seg = P.slice(start, k); const on = seg.filter(q => q.d < 15).length / seg.length; laps.push({ i0: start, i1: k - 1, t0: laps.tc ?? P[start].t, t1: tc, lap: tc - (laps.tc ?? P[start].t), on }); }
      start = k; laps.tc = tc;
    }
  }
  // ログの最初・最後がちょうど周の切れ目のとき（作り物のログや、ラインで記録を切るロガー）も1周に数える
  if (!T.open && P.length) {
    const fst = laps.length ? laps[0].i0 : start;
    if (fst > 0 && P[0].s < 40 && P[0].v > 8) { const seg = P.slice(0, fst); laps.unshift({ i0: 0, i1: fst - 1, t0: P[0].t - P[0].s / Math.max(P[0].v, 1), t1: laps.length ? laps[0].t0 : laps.tc, lap: NaN, on: seg.filter(q => q.d < 15).length / seg.length }); laps[0].lap = laps[0].t1 - laps[0].t0; }
    const last = P.at(-1); if (start >= 0 && last.s > L - 40 && last.v > 8) { const seg = P.slice(start); laps.push({ i0: start, i1: P.length - 1, t0: laps.tc, t1: last.t + (L - last.s) / last.v, lap: NaN, on: seg.filter(q => q.d < 15).length / seg.length }); laps.at(-1).lap = laps.at(-1).t1 - laps.at(-1).t0; }
  }
  const good = laps.filter(l => l.on > .9 && l.lap > 20);
  good.forEach((l, j) => { l.no = j + 1; for (let k = l.i0; k <= l.i1; k++) P[k].lap = j + 1; });
  return { P, laps: good, T, L, allLaps: laps.length };
}

// ───────── 場所（コーナー・ブレーキ）をシムの限界の走りから決める ─────────
// trace：シムの {s, ax, ay}（計測中の1周）。返り値 [{type:'corner'|'brake', s0, s1, name}]
export function findZones(simRows, T) {
  const s = simRows.map(r => r.s), ay = simRows.map(r => Math.abs(r.ay)), ax = simRows.map(r => r.ax), t = simRows.map(r => r.t);
  const ays = smoothT(t, ay, .5), axs = smoothT(t, ax, .5), mAy = Math.max(...ays), mBx = -Math.min(...axs);
  const runs = (flag, minLen) => { const z = []; let a = -1; for (let k = 0; k <= s.length; k++) { const f = k < s.length && flag(k); if (f && a < 0) a = k; if (!f && a >= 0) { if (s[k - 1] - s[a] >= minLen) z.push([s[a], s[k - 1], a, k - 1]); a = -1; } } return z; };
  const merge = z => z.reduce((o, q) => { if (o.length && q[0] - o.at(-1)[1] < 20) o.at(-1)[1] = q[1], o.at(-1)[3] = q[3]; else o.push(q); return o; }, []);
  const corners = merge(runs(k => ays[k] > .5 * mAy, 15)).map(q => ({ type: 'corner', s0: q[0], s1: q[1] }));
  const brakes = merge(runs(k => axs[k] < -.55 * mBx && ays[k] < .5 * mAy, 10)).map(q => ({ type: 'brake', s0: q[0], s1: q[1] }));
  const nm = z => { if (!T.names) return ''; const sc = (z.s0 + z.s1) / 2; let best = '', bd = 1e9; for (const c of T.names) { const a = c.a * T.ds, b = c.b * T.ds, m = (a + b) / 2; const d = Math.abs(sc - m); if (d < bd) { bd = d; best = c.name; } } return best; };
  return [...corners, ...brakes].sort((a, b) => a.s0 - b.s0).map((z, k) => ({ ...z, id: k, name: nm(z) }));
}

// ───────── 1周ぶんの「山」を測る ─────────
// rows：{t,s,v,ax,ay}（測り方を通したあと）。zone ごとに、コーナーは |横G| の山と最低速度、ブレーキは減速度の山
export function zonePeaks(rows, zones, L, smoothW) {
  const t = rows.map(r => r.t), ays = smoothT(t, rows.map(r => Math.abs(r.ay)), smoothW), axs = smoothT(t, rows.map(r => r.ax), smoothW);
  return zones.map(z => {
    const pad = z.type === 'brake' ? 30 : 15; let pk = NaN, vmin = Infinity, n = 0;
    for (let k = 0; k < rows.length; k++) {
      let s = rows[k].s; if (L && z.s1 + pad > L && s < z.s0 - pad - L / 2) s += L;   // 終わりがラインをまたぐ場所
      if (s < z.s0 - pad || s > z.s1 + pad) continue; n++;
      if (z.type === 'corner') { if (!(ays[k] <= pk)) pk = ays[k]; if (s >= z.s0 && s <= z.s1) vmin = Math.min(vmin, rows[k].v); }
      else { const d = -axs[k]; if (!(d <= pk)) pk = d; }
    }
    return { id: z.id, type: z.type, peak: n ? pk : NaN, vmin: Number.isFinite(vmin) ? vmin : NaN };
  });
}

// シムの記録を、ログと同じ測り方に通す
//  src='gps'：ログの GPS と同じ間隔で点を拾い、gpsAccel で G を出す
//  src='imu' / 'car'：シムの ax, ay をそのまま使う（ならしは zonePeaks の smoothW で同じだけかける）
//  T を渡すと、GPS の前後G に坂の分を足して「加速度センサーが感じる値」にそろえる（gradeFix）
export function simThroughChain(simRows, src, rate, T) {
  if (src !== 'gps') return simRows.map(r => ({ t: r.t, s: r.s, v: r.v / 3.6, ax: r.ax, ay: r.ay }));
  const dt = 1 / rate, P = []; let next = simRows[0].t;
  for (const r of simRows) if (r.t >= next - 1e-9) { P.push({ t: r.t, x: r.x, y: r.y, v: r.v / 3.6, s: r.s }); next += dt; }
  const { ax, ay } = gpsAccel(P, gpsWindow(rate)); if (T) gradeFix(T, P, ax);
  return P.map((p, k) => ({ t: p.t, s: p.s, v: p.v, ax: ax[k], ay: ay[k] }));
}

// ───────── まっすぐの強いブレーキを探す ─────────
// rows：{t, v(m/s), ax, ay}（車の向きの G）。減速 0.35 G 以上が 0.8 s 以上、その間の横G が小さい（0.2 G 未満）ところ
// plateau：その中で「山の 85% 以上」の部分の平均の減速度（ABS が効いている間の平均に近い）
export function brakeEvents(rows, W = .5) {
  const t = rows.map(r => r.t), ax = smoothT(t, rows.map(r => r.ax), W), ay = smoothT(t, rows.map(r => Math.abs(r.ay)), W), ev = [];
  let a = -1;
  for (let k = 0; k <= rows.length; k++) {
    const on = k < rows.length && -ax[k] > .35 && ay[k] < .2;
    if (on && a < 0) a = k;
    if (!on && a >= 0) {
      if (t[k - 1] - t[a] >= .8) {
        let pk = 0; for (let j = a; j < k; j++) pk = Math.max(pk, -ax[j]);
        let s = 0, n = 0, ta = Infinity, tb = -Infinity; for (let j = a; j < k; j++) if (-ax[j] >= .85 * pk) { s += -ax[j]; n++; ta = Math.min(ta, t[j]); tb = Math.max(tb, t[j]); }
        ev.push({ t0: t[a], t1: t[k - 1], v0: rows[a].v * 3.6, v1: rows[k - 1].v * 3.6, peak: pk, plateau: s / n, ta, tb });
      }
      a = -1;
    }
  }
  return ev;
}

// GPS の速度の傾き（最小二乗）で減速度を測る。ドップラー速度はセンサーの傾きや倍率の影響を受けないので、
// 「まっすぐの急ブレーキ」の μ はこれで測るのがいちばん確か。点が 3 つ未満なら窓を 0.5 s ずつ広げる（1 Hz 用）
export function speedSlope(ts, vs, ta, tb, minN = 3) {
  for (let ex = 0; ex <= 1.5; ex += .5) {
    const k = []; for (let i = 0; i < ts.length; i++) if (ts[i] >= ta - ex && ts[i] <= tb + ex && Number.isFinite(vs[i]) && vs[i] > 1.5) k.push(i);
    if (k.length < minN) continue;
    const mt = k.reduce((a, i) => a + ts[i], 0) / k.length, mv = k.reduce((a, i) => a + vs[i], 0) / k.length; let sxx = 0, sxy = 0;
    for (const i of k) { sxx += (ts[i] - mt) ** 2; sxy += (ts[i] - mt) * (vs[i] - mv); }
    return { dec: -(sxy / sxx) / G, n: k.length, ex };
  }
  return null;
}
