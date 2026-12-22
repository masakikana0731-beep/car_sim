// EV部品の付け替えプリセット
// - 部品ごと（スロット）に、内蔵プリセットと自作プリセット（localStorage）を選んで付け替える
// - 内蔵プリセットの値はすべて「よくある値」の推定で、特定の製品の実測値ではない
// - read(S) はいまの車から値を読み戻す（車両設定タブで直接変えた値とも食い違わない）
import { mk } from './spec.js';
import { massProps } from './mass.js';
import { axleMc } from './motorfit.js';
import { driveAxles } from './spec.js';

export const ETA_GEAR = 0.9;
export const MC_REF = { pp: 3, psi: 72, ld: .11, lq: .30, rs: 6.5, imax: 800, vnom: 360 };   // evinv の代表 IPM（cars/inverter/data/motor_ipm_estimated.json）
export const COOL_STD = { C: 40, UA0: 30, UAv: 2.5, UAmax: 300 };   // 推定   // 駆動輪トルク = モータートルク × 減速比 × 0.9（推定の伝達効率）
const R = x => Math.round(x);
const num = (s, re, d) => { const m = re.exec(s || ''); return m ? +m[1] : d; };
const eduOf = (S, front) => S.comps.find(c => c.cat === 'edu' && (front ? c.x < S.veh.L / 2 : c.x >= S.veh.L / 2));
const batOf = S => S.comps.find(c => c.cat === 'bat');
const obcOf = S => S.comps.find(c => c.cat === 'pe' && /OBC/.test(c.name));
const box = (c, v) => { c.vis = true; c.m = v.m; c.z = R(c.z - c.H / 2 + v.H / 2); c.L = v.L; c.W = v.W; c.H = v.H; };   // 下面の高さは保つ
const BOX = [['m', '質量', 'kg'], ['L', '長さ（前後）', 'mm'], ['W', '幅', 'mm'], ['H', '高さ', 'mm']];

// ---- モーター（前・後で共通の一覧） ----
const MOTOR_F = [['kw', '最高出力', 'kW'], ['tm', '最大トルク（モーター軸）', 'N·m'], ['gr', '減速比', ''], ...BOX];
const MOTORS = [
  ['m47', '軽用 47kW / 195N·m', { kw: 47, tm: 195, gr: 8.15, m: 55, L: 400, W: 600, H: 330 }],
  ['m100', '小型 100kW / 250N·m', { kw: 100, tm: 250, gr: 9, m: 65, L: 420, W: 640, H: 350 }],
  ['m150', '中型 150kW / 310N·m', { kw: 150, tm: 310, gr: 9, m: 75, L: 450, W: 680, H: 370 }],
  ['m200', '高出力 200kW / 400N·m', { kw: 200, tm: 400, gr: 9, m: 90, L: 480, W: 720, H: 380 }],
  ['m280', '高性能 280kW / 450N·m', { kw: 280, tm: 450, gr: 10, m: 110, L: 520, W: 780, H: 420 }]];
function motorSlot(front) {
  const P = front ? 'F' : 'R';
  return {
    k: front ? 'fedu' : 'redu', n: front ? '前モーター（eDU）' : '後モーター（eDU）', none: 'なし（モーターを外す）', f: MOTOR_F, presets: MOTORS,
    read(S) { const c = eduOf(S, front), v = S.veh; if (!c || !c.vis) return null;
      const gr = S.partsGr?.[P] || 9; return { kw: v['p' + P], tm: R(v['tq' + P] / (gr * ETA_GEAR)), gr, m: c.m, L: c.L, W: c.W, H: c.H }; },
    apply(S, x) { const v = S.veh; let c = eduOf(S, front);
      if (!x) { if (c) c.vis = false; v['p' + P] = 0; v['tq' + P] = 0; return; }
      if (!c) { c = mk(front ? 'fedu' : 'redu', front ? 0 : v.L, 0, R(v.tr + 20), S.cls); S.comps.push(c); }
      box(c, x); c.name = `${front ? 'フロント' : 'リア'}eDU ${x.kw}kW`;
      v['p' + P] = x.kw; v['tq' + P] = R(x.tm * x.gr * ETA_GEAR); (S.partsGr ||= {})[P] = x.gr; } };
}

export const SLOTS = [
  { k: 'bat', n: 'バッテリー', f: [['kwh', '容量', 'kWh'], ...BOX],
    presets: [
      ['b20', '軽 20kWh（NMC）', { kwh: 20, m: 190, L: 1650, W: 1150, H: 120 }],
      ['b40', 'コンパクト 40kWh（LFP）', { kwh: 40, m: 300, L: 1750, W: 1250, H: 125 }],
      ['b60n', '標準 60kWh（NMC）', { kwh: 60, m: 380, L: 1900, W: 1350, H: 120 }],
      ['b60l', '標準 60kWh（LFP・重め安価）', { kwh: 60, m: 440, L: 1900, W: 1350, H: 130 }],
      ['b82', 'ロングレンジ 82kWh（NMC）', { kwh: 82, m: 480, L: 1950, W: 1400, H: 135 }],
      ['b100', '大容量 100kWh（NMC）', { kwh: 100, m: 600, L: 2150, W: 1500, H: 130 }]],
    read(S) { const c = batOf(S); if (!c) return null; return { kwh: c.kwh ?? num(c.name, /([\d.]+)\s*kWh/, 60), m: c.m, L: c.L, W: c.W, H: c.H }; },
    apply(S, x) { let c = batOf(S), v = S.veh;
      if (!c) { c = mk('bat', R(v.L / 2), 0, R(Math.max(v.gc, v.gcReq) + 20 + x.H / 2), S.cls); c.H = x.H; S.comps.push(c); }
      box(c, x); c.kwh = x.kwh; c.name = `バッテリーパック ${x.kwh}kWh`; } },
  motorSlot(true), motorSlot(false),
  { k: 'inv', n: 'インバーター・回生', f: [['etaM', '効率（旧モデル用。電費は 2026-12-09 から損失の表で計算）', '-'], ['rgG', 'アクセルオフの回生', 'G'], ['rgP', '回生の最大電力', 'kW']],
    presets: [
      ['iSi', 'Si-IGBT 標準', { etaM: .88, rgG: .12, rgP: 60, dev: 'IGBT' }],
      ['iSiC', 'SiC 高効率', { etaM: .92, rgG: .12, rgP: 100, dev: 'SiC' }],
      ['i1p', 'SiC ワンペダル（強回生）', { etaM: .92, rgG: .2, rgP: 120, dev: 'SiC' }],
      ['iLo', '回生控えめ（エンジン車に近い減速）', { etaM: .89, rgG: .06, rgP: 50, dev: 'IGBT' }],
      ['i800', '800V SiC 高性能', { etaM: .93, rgG: .15, rgP: 250, dev: 'SiC' }]],
    read(S) { const v = S.veh; return { etaM: v.etaM, rgG: v.rgG, rgP: v.rgP, dev: v.dev || ((v.etaM ?? .9) < .9 ? 'IGBT' : 'SiC') }; },   // dev：素子（電費の損失の表に使う）
    apply(S, x) { Object.assign(S.veh, x); } },
  { k: 'obc', n: '車載充電器（OBC）', f: [['kw', '充電出力', 'kW'], ...BOX],
    presets: [
      ['o3', '3kW（軽・普通充電のみ）', { kw: 3, m: 7, L: 300, W: 230, H: 100 }],
      ['o66', '6.6kW', { kw: 6.6, m: 9, L: 330, W: 250, H: 110 }],
      ['o11', '11kW（三相）', { kw: 11, m: 11, L: 360, W: 280, H: 110 }],
      ['o22', '22kW（三相）', { kw: 22, m: 15, L: 400, W: 300, H: 120 }]],
    read(S) { const c = obcOf(S); if (!c) return null; return { kw: num(c.name, /([\d.]+)\s*kW/, 11), m: c.m, L: c.L, W: c.W, H: c.H }; },
    apply(S, x) { let c = obcOf(S), v = S.veh;
      if (!c) { c = mk('obc', R(v.L + 400), 0, 700, S.cls); S.comps.push(c); }
      box(c, x); c.name = `OBC ${x.kw}kW`; } },
  { k: 'tire', n: 'タイヤ', f: [['tw', 'タイヤ幅', 'mm'], ['tr', 'タイヤ半径', 'mm'], ['Cf', 'CP 前（1輪）', 'N/rad'], ['Cr', 'CP 後（1輪）', 'N/rad'], ['fr', 'グリップ（路面摩擦係数 μ）', ''], ['kt', 'タイヤ縦ばね', 'N/mm'], ['mu', 'ばね下質量/輪', 'kg']],
    presets: [
      ['t14', '155/65R14 エコ', { tw: 155, tr: 279, Cf: 45000, Cr: 48000, fr: .95, kt: 180, mu: 30 }],
      ['t15', '195/65R15 標準', { tw: 195, tr: 317, Cf: 60000, Cr: 64000, fr: 1, kt: 210, mu: 36 }],
      ['t17', '215/55R17 標準', { tw: 215, tr: 334, Cf: 70000, Cr: 74000, fr: 1, kt: 230, mu: 40 }],
      ['t18as', '235/50R18 オールシーズン', { tw: 235, tr: 346, Cf: 72000, Cr: 76000, fr: .92, kt: 240, mu: 46 }],
      ['t18', '235/45R18 スポーツ', { tw: 235, tr: 334, Cf: 85000, Cr: 92000, fr: 1.05, kt: 250, mu: 45 }],
      ['t19', '245/40R19 スポーツ', { tw: 245, tr: 339, Cf: 92000, Cr: 98000, fr: 1.08, kt: 260, mu: 48 }],
      ['t21', '275/35R21 ハイグリップ', { tw: 275, tr: 363, Cf: 110000, Cr: 118000, fr: 1.12, kt: 280, mu: 52 }]],
    read(S) { const v = S.veh, o = {}; for (const [k] of this.f) o[k] = v[k]; return o; },
    apply(S, x) { Object.assign(S.veh, x); } },
  // インバーター計算用（evinv）。値は「この形式のモーターを 約360〜470 N·m の大きさで作ったとき」の dq 定数で、
  // 実際の各モーターには、その最大トルク・出力に合わせて電流・素子を拡大縮小して使う（js/inverter.js）。どれも推定の代表値
  { k: 'motc', n: 'モーター定数（インバーター計算用）', ev: true,
    f: [['pp', '極対数', ''], ['psi', '磁石磁束 ψm', 'mWb'], ['ld', 'd軸インダクタンス Ld', 'mH'], ['lq', 'q軸インダクタンス Lq', 'mH'], ['rs', '巻線抵抗 Rs', 'mΩ'], ['imax', '相電流の上限（ピーク）', 'A'], ['vnom', '電池の公称電圧', 'V']],
    presets: [
      ['mcRef', '代表 IPM・400V系（evinv の値）', MC_REF],
      ['mc800', 'IPM・800V系（巻数2倍・電流半分）', { pp: 3, psi: 144, ld: .44, lq: 1.2, rs: 26, imax: 400, vnom: 720 }],
      ['mcSal', 'IPM・リラクタンス重視（磁石少なめ）', { pp: 4, psi: 46, ld: .09, lq: .36, rs: 6.5, imax: 640, vnom: 360 }],
      ['mcSpm', 'SPM寄り（表面磁石・突極性なし）', { pp: 4, psi: 72, ld: .2, lq: .2, rs: 6, imax: 900, vnom: 360 }]],
    // 選んでいないとき（S.veh.mc なし）は、車種の公表値から逆算した値（C2）。前後で違うときは出力の大きい軸を表示し、両方は mcFitted で出す
    read(S) { if (S.veh.mc) return { ...MC_REF, ...S.veh.mc }; const f = mcFitted(S); if (!f.length) return { ...MC_REF }; const m = f.reduce((a, b) => b.p > a.p ? b : a).mc; return Object.fromEntries(Object.keys(MC_REF).map(k => [k, m[k]])); },
    apply(S, x) { S.veh.mc = { ...x }; } },
  { k: 'cool', n: '冷却（モーター・インバーターの水冷）', ev: true,
    f: [['C', '冷却系の熱容量（冷却水＋金属）', 'kJ/K'], ['UA0', '放熱（停車中・ファン）', 'W/K'], ['UAv', '放熱の増え方（車速あたり）', 'W/K/(km/h)'], ['UAmax', '放熱の上限', 'W/K']],
    presets: [
      ['cStd', '標準（冷却水 約7 L）', COOL_STD],
      ['cSmall', '小型（軽・冷却水 約4 L）', { C: 24, UA0: 20, UAv: 1.6, UAmax: 200 }],
      ['cBig', '大型ラジエーター（高性能車）', { C: 55, UA0: 50, UAv: 4, UAmax: 500 }],
      ['cTrack', 'サーキット用（追加クーラー）', { C: 65, UA0: 90, UAv: 6, UAmax: 800 }]],
    read(S) { return { ...COOL_STD, ...(S.veh.cool || {}) }; },
    apply(S, x) { S.veh.cool = { ...x }; } },
  { k: 'susp', n: 'サスペンション', f: [['fF', 'ばね上固有振動数 前', 'Hz'], ['fR', 'ばね上固有振動数 後', 'Hz'], ['arbT', 'スタビ（車重1tあたり）', 'Nm/°/t'], ['arbF', 'スタビ前配分', '0-1'], ['zeta', 'ダンパー減衰比', '-']],
    presets: [
      ['sC', 'コンフォート', { fF: 1.1, fR: 1.2, arbT: 300, arbF: .6, zeta: .25 }],
      ['sN', '標準', { fF: 1.3, fR: 1.45, arbT: 420, arbF: .6, zeta: .3 }],
      ['sS', 'スポーツ', { fF: 1.6, fR: 1.8, arbT: 600, arbF: .6, zeta: .35 }],
      ['sT', 'サーキット', { fF: 2, fR: 2.2, arbT: 850, arbF: .58, zeta: .4 }],
      ['sU', '標準・前スタビ強め（安定志向）', { fF: 1.3, fR: 1.45, arbT: 500, arbF: .7, zeta: .3 }]],
    read(S) { const v = S.veh, d = massProps(S), [mf, mr] = cornerMass(S, d);
      return { fF: +(Math.sqrt(v.kf * 1000 / mf) / (2 * Math.PI)).toFixed(2), fR: +(Math.sqrt(v.kr * 1000 / mr) / (2 * Math.PI)).toFixed(2), arbT: R(v.arb / (d.m / 1000)), arbF: v.arbF, zeta: v.zeta }; },
    apply(S, x) { const v = S.veh, d = massProps(S), [mf, mr] = cornerMass(S, d), w = f => (2 * Math.PI * f) ** 2;
      v.kf = +(w(x.fF) * mf / 1000).toFixed(1); v.kr = +(w(x.fR) * mr / 1000).toFixed(1); v.arb = R(x.arbT * d.m / 1000); v.arbF = x.arbF; v.zeta = x.zeta; } }];
function cornerMass(S, d) { const mu = S.veh.mu; return [Math.max(d.m * d.front / 100 / 2 - mu, 50), Math.max(d.m * (1 - d.front / 100) / 2 - mu, 50)]; }

export const slot = k => SLOTS.find(s => s.k === k);
// 自作プリセットの保管（localStorage を渡す。Node では渡さない）
export const USER_KEY = 'evsim.parts.v1';
export function loadUser(ls) { try { return JSON.parse(ls?.getItem(USER_KEY)) || {}; } catch (e) { return {}; } }
export function saveUser(ls, U) { try { ls?.setItem(USER_KEY, JSON.stringify(U)); } catch (e) { } }
// 選択肢：内蔵（b:）と自作（u:）
export function options(k, U) { const s = slot(k); return [...s.presets.map(([id, n, v]) => ({ id: 'b:' + id, n, v })), ...(U[k] || []).map(p => ({ id: 'u:' + p.id, n: p.n, v: p.v, user: true }))]; }
export function findOpt(k, id, U) { return options(k, U).find(o => o.id === id); }
// 付け替え：id は 'b:…' / 'u:…' / 'none'。vals を渡したときはその値で（詳細の手直し）
export function applyPart(S, k, id, U = {}, vals) {
  const s = slot(k), o = id === 'none' ? null : vals ? { v: vals } : findOpt(k, id, U);
  if (id !== 'none' && !o) return false;
  s.apply(S, o ? { ...o.v } : null);
  (S.parts ||= {})[k] = vals ? 'custom' : id;
  return true;
}

// 車種の公表値から逆算したモーター定数（軸ごと、C2）。S.veh.mc（付け替えで選んだ値）があるときは空
export function mcFitted(S) {
  const v = S.veh; if (v.mc || v.pt === 'ice' || v.mcFit === 'off') return [];
  const d = driveAxles(S); return [0, 1].filter(i => (i ? v.pR : v.pF) > 0 || d[i]).map(i => ({ n: i ? '後' : '前', p: (i ? v.pR : v.pF) || 0, mc: axleMc(v, i, d) }));
}
