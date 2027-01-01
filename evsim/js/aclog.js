// Assetto Corsa で自分が走った記録（アプリ carsim_log の CSV）を読み、inverterEval に渡せる記録の形にする（2026-12-29）
// 画面なしでも動く。走りの計算（physics.js・run.js）は使わない・変えない。
//
// 考え方：ゲームの車が実際に出した前後の力を、走りから逆に求める（動力の種類によらないので、エンジン車の記録も「EV だったら」で見られる）
// ゲームのエンジン（モーター）のトルクの表・ギア比・アクセルからも同じ力を出し、2つがだいたい合えば、アクセルオフまでは誤差の小さい表のほうを使う
//   （ブレーキ中、空転を抑える制御が効いている間、変速中は、いつも走りから逆に求めたほう）
//   F ＝ 質量×加速 ＋ 回転部分の加速 ＋ 坂 ＋ 空気抵抗 ＋ 転がり抵抗 ＋ 曲がるときの抵抗
//   F＞0：モーターが出した力。モーターの性能の外形を超えたぶんは切り、割合を返す
//   F＜0：ブレーキを踏んでいなければ全部を回生（アクセルオフの回生）。踏んでいれば、駆動輪の軸の受け持ち（bF）だけを回生し、残りは摩擦ブレーキ
//         （physics.js と同じ分け方。ゲームのブレーキは摩擦だけなので、ここは「協調回生が付いていたら」の計算になる）
// 推定：転がり抵抗の係数、回転部分の質量、曲がるときの抵抗（平均の横すべり角×横の力）。タイヤの空転で失う分は入らない
import { defaults, driveAxles } from './spec.js';
import { axleTqMax } from './motorfit.js';

const G = 9.80665;
export const AC_ROLL = .012, AC_ROT = 80;   // 転がり抵抗の係数、回転部分（車輪4本＋モーター）の質量への換算 kg［どちらも推定］

// ゲーム用に作った GT86 の EV 版と同じ動力の車：Model 3 RWD の後ろのモーター（spec.js の m3）を GR86 の車体に載せた形
export const AC_EV_CARS = ['ks_toyota_gt86_ev'];
export function acEvSpec() {
  const S = defaults('gr86'), m = defaults('m3').veh; delete S.ice;
  Object.assign(S.veh, { pt: 'ev', drv: 'R', pF: 0, tqF: 0, pR: m.pR, tqR: m.tqR, vmax: m.vmax, vnom: m.vnom, rgG: .1, rgP: m.rgP, bF: m.bF, etaM: m.etaM, trans: undefined });
  S.name = 'GT86 EV（Model 3 RWD のモーター）'; return S;
}

export function parseAcLog(text) {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/), meta = {}; let i = 0;
  for (; i < lines.length && lines[i].startsWith('#'); i++) { const m = lines[i].match(/^#\s*([^=]+)=(.*)$/); if (m) meta[m[1].trim()] = m[2].trim(); }
  if (!/^carsim-ac-log\//.test(meta.format || '')) throw new Error('car-sim Logger の記録ではありません');
  const cols = (lines[i++] || '').split(','), rows = [];
  for (const c of ['t', 'v', 'x', 'y', 'z', 'mass']) if (!cols.includes(c)) throw new Error('列がありません：' + c);
  for (; i < lines.length; i++) {
    const p = lines[i].split(','); if (p.length !== cols.length) continue;   // 書きかけの最後の行は捨てる
    const r = {}; cols.forEach((c, k) => r[c] = p[k] === '' ? NaN : +p[k]);
    if (Number.isFinite(r.t) && Number.isFinite(r.v) && !(rows.length && r.t <= rows.at(-1).t)) rows.push(r);
  }
  if (rows.length < 40) throw new Error('記録が短すぎます（2秒以上必要です）');
  return { meta, rows };
}
const lut = s => (s || '').split(' ').filter(Boolean).map(p => p.split(':').map(Number));
const look = (L, x) => { if (!L.length) return NaN; if (x <= L[0][0]) return L[0][1]; for (let i = 1; i < L.length; i++) if (x <= L[i][0]) return L[i - 1][1] + (L[i][1] - L[i - 1][1]) * (x - L[i - 1][0]) / (L[i][0] - L[i - 1][0]); return L.at(-1)[1]; };
// 前後 w 秒の直線の傾き（最小二乗）
function slope(R, f, w) {
  const n = R.length, out = new Float64Array(n); let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (R[i].t - R[a].t > w) a++; while (b < n - 1 && R[b + 1].t - R[i].t <= w) b++;
    let st = 0, sy = 0, stt = 0, sty = 0; const m = b - a + 1; for (let k = a; k <= b; k++) { const t = R[k].t - R[i].t, y = f(R[k]); st += t; sy += y; stt += t * t; sty += t * y; }
    const d = m * stt - st * st; out[i] = d > 1e-9 ? (m * sty - st * sy) / d : 0;
  }
  return out;
}

// S：動力を借りる EV の設定。opt.roll・opt.rot で推定値を替えられる
export function acToRun({ meta, rows }, S = acEvSpec(), opt = {}) {
  if (S.ice || S.veh.pt === 'ice') throw new Error('解析に使う車は EV を選んでください');
  const v = S.veh, drv = driveAxles(S), Rw = v.tr / 1000, bF = v.bF ?? .65, roll = opt.roll ?? AC_ROLL, rot = opt.rot ?? AC_ROT;
  const share = (drv[0] ? bF : 0) + (drv[1] ? 1 - bF : 0), dv = slope(rows, r => r.v / 3.6, .15), dz = slope(rows, r => r.y, .25);
  const pw = lut(meta.power), thr = lut(meta.throttle), co = (meta.coast || '').split(' ').map(Number), tyreR = +(meta.tyreR || '').split(' ')[1] || Rw, min = +meta.minimum || 0;
  const log = [], st = { drive: 0, regen: 0, fric: 0, clip: 0, tDrive: 0, vmax: 0, jump: 0 }, chk = []; let s = 0;
  // 1回目：走りから逆に求めた力 F と、ゲームのエンジン（モーター）の表から出した力 Fe
  const Q = rows.map((r, i) => {
    const u = Math.max(r.v, 0) / 3.6, m = Number.isFinite(r.mass) && r.mass > 300 ? r.mass : 1400, a = dv[i], sin = u > 2 ? Math.max(-.4, Math.min(.4, dz[i] / u)) : 0;
    const rcda = r.rcda > .1 && r.rcda < 12 ? r.rcda : 1.2 * v.CdA;
    const sa = ['saFL', 'saFR', 'saRL', 'saRR'].reduce((q, k) => q + (Math.abs(r[k]) < 45 ? Math.abs(r[k]) : 0), 0) / 4 * Math.PI / 180;
    const F = u > .5 || r.gas > .02 ? (m + rot) * a + m * G * sin + .5 * rcda * u * u + (u > .5 ? roll * m * G : 0) + m * G * Math.abs(r.ay || 0) * Math.sin(sa) : 0;
    let Fe = NaN, Fc = NaN;   // 表が使えるのは、ギアが入っていてクラッチが滑らず、トラクションコントロールが効いていないとき
    if (pw.length && r.ratio > 0 && !(r.tc > 0) && u > 3 && Math.abs(r.rpm * Math.PI / 30 / r.ratio * tyreR / u - 1) < .08) {
      const g = thr.length ? look(thr, r.gas * 100) / 100 : r.gas, C = co[0] > min && r.rpm > min ? -co[1] * (r.rpm - min) / (co[0] - min) : 0;
      Fe = ((look(pw, r.rpm) - C) * g + C) * r.ratio / tyreR; Fc = -C * r.ratio / tyreR;
      if (r.gas > .7 && F > 0 && Fe > 500 && Math.abs(a) < 25) chk.push(F / Fe);
    }
    return { u, m, a, sin, F, Fe, Fc };
  });
  chk.sort((a, b) => a - b); st.check = chk.length > 20 ? chk[chk.length >> 1] : NaN;
  const table = opt.table ?? (st.check > .8 && st.check < 1.15); st.table = table;   // 2つがだいたい合うときだけ、正確な表のほうを使う
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], { u, m, a, sin, Fe, Fc } = Q[i], dt = i ? r.t - rows[i - 1].t : 0, brk = r.brake > .02; let F = Q[i].F;
    s += (Math.abs(r.v) + (i ? Math.abs(rows[i - 1].v) : 0)) / 7.2 * dt;
    if (table && !brk && Number.isFinite(Fe)) F = Fe;
    if (Math.abs(a) > 25 || r.v < -1) { F = 0; st.jump++; }   // 衝突・後退は数えない
    if (F < 0 && r.gas > .05 && !brk) F = 0;   // アクセルを踏んでいる間の細かいマイナスは誤差とみなす
    let f = [0, 0];
    if (F > 0) {
      const mx = [0, 1].map(k => drv[k] ? axleTqMax(v, k, drv, u / Rw, Rw) / Rw : 0), sum = mx[0] + mx[1], cap = sum * .985, q = Math.min(F, cap);
      if (sum > 0) f = mx.map(x => x / sum * q); st.tDrive += dt; if (F > cap * 1.07) st.clip += dt; st.drive += q * u * dt;
    } else if (F < 0 && share > 0 && u > 1) {
      const D = -F, lift = brk ? Math.min(D, table && Number.isFinite(Fc) ? Fc : (v.rgG || 0) * m * G) : D, q = Math.min(lift + (D - lift) * share, (v.rgP || 0) * 1000 / Math.max(u, 1));
      f = [drv[0] ? -q * bF / share : 0, drv[1] ? -q * (1 - bF) / share : 0]; st.regen += q * u * dt; st.fric += (D - q) * u * dt;
    }
    st.vmax = Math.max(st.vmax, r.v);
    log.push({ t: r.t, s, v: Math.max(r.v, 0), thr: r.gas, brk: r.brake, ay: r.ay, ax: r.ax, x: r.x, y: -r.z, z: r.y, gear: r.gear, FxF: f[0], FxR: f[1], F, sinG: sin, lap: r.lap || 0, tc: r.tc > 0, meas: true });
  }
  st.time = rows.at(-1).t - rows[0].t; st.dist = s / 1000; st.mass = rows[0].mass;
  return { kind: 'aclog', S, meta, log, st, segs: segments(log) };
}
// 区切り：周回していれば周ごと、していなければ同じ長さ（1 km くらい）ごと
export function segments(log) {
  const laps = []; for (const r of log) { const p = laps.at(-1); if (!p || p.lap !== r.lap) laps.push({ lap: r.lap, ta: r.t, tb: r.t, s0: r.s, s1: r.s }); else { p.tb = r.t; p.s1 = r.s; } }
  if (laps.length > 1) return laps.filter(q => q.s1 - q.s0 > 100).map((q, i, A) => ({ ...q, n: i === 0 ? '走り出し〜' : i === A.length - 1 ? '最後（途中まで）' : `${i}周目` }));
  const L = log.at(-1).s, n = Math.max(1, Math.min(12, Math.round(L / 1000))), out = []; let k = 0, a = log[0];
  for (const r of log) if (r.s >= L * (k + 1) / n - 1e-6) { out.push({ n: `${(a.s / 1000).toFixed(1)}〜${(r.s / 1000).toFixed(1)} km`, ta: a.t, tb: r.t, s0: a.s, s1: r.s }); a = r; k++; }
  return out;
}
export const cutRun = (R, sg) => sg ? { ...R, log: R.log.filter(r => r.t >= sg.ta && r.t <= sg.tb) } : R;
