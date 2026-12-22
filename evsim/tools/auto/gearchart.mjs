#!/usr/bin/env node
// MT のギアチャート（2026-12-14 おまかせ機能 A5）
//  node tools/auto/gearchart.mjs <エンジン車> [--set json] [--mass kg] [--json]
// 計算だけ（走らせない）。各ギアの「レッドラインでの速度」「上げた直後の回転」「いちばん速く加速するシフトアップの回転」
// 「上れる坂の限界（％）」「100 km/h の回転」と、最高速（空気と転がりの抵抗とつり合う所）を出す。
// 駆動力 = エンジンのトルク × ギア比 × 最終減速比 × 伝達効率 ÷ タイヤ半径（physics.js と同じ式）
import { loadSim, r1, arg, flag, pos, table } from './core.mjs'; import { isMain } from './core.mjs';
import { build } from '../evsim_cli.mjs';

export async function gearChart(car, set = {}, massKg) {
  const sim = await loadSim(), { S } = build(sim, { car, set }), v = S.veh, ice = S.ice; if (!ice) throw new Error('エンジン車だけ: ' + car);
  const d = sim.massProps(S), m = massKg || d.m, R = v.tr / 1000, G = 9.81, rho = 1.2, n = ice.gears.length;
  const rpmAt = (kmh, k) => kmh / 3.6 / R * 60 / (2 * Math.PI) * ice.gears[k] * ice.final, kmhAt = (rpm, k) => rpm / (ice.gears[k] * ice.final) * 2 * Math.PI / 60 * R * 3.6;
  const F = (rpm, k) => sim.engineTorque(ice, rpm) * ice.gears[k] * ice.final * ice.eta / R;
  const res = kmh => { const u = kmh / 3.6; return .5 * rho * v.CdA * u * u + ((v.crr ?? .010) + (v.crrV || 0) * u) * m * G; };   // physics.js と同じ（crr なしは 0.010、crrV は速度に比例）
  let pk = ice.TQ.reduce((a, b) => b[1] > a[1] ? b : a); let pw = [0, 0]; for (let r = 1000; r <= ice.redline; r += 50) { const P = sim.engineTorque(ice, r) * r * 2 * Math.PI / 60; if (P > pw[1]) pw = [r, P]; }
  // 駆動輪の荷重とタイヤの限界（発進でタイヤが空転するか）：μ は 1.0×グリップ倍率の目安［推定］
  const front = d.front / 100, Fz = (v.drv === 'R' ? 1 - front : v.drv === 'F' ? front : 1) * m * G, mu = 1.0 * (v.fr || 1), Ftr = mu * Fz;
  const gears = ice.gears.map((g, k) => {
    const vRed = kmhAt(ice.redline, k), rpmDrop = k < n - 1 ? ice.redline * ice.gears[k + 1] / g : null;
    // いちばん速いシフトアップ：このギアの駆動力 ≦ 次のギアの駆動力 になる回転（なければレッドライン）
    let up = ice.redline; if (k < n - 1) for (let r = pk[0]; r <= ice.redline; r += 25) { const r2 = r * ice.gears[k + 1] / g; if (F(r, k) <= F(r2, k + 1)) { up = r; break; } }
    const Fmax = Math.max(...Array.from({ length: 60 }, (_, i) => F(ice.idle + i * (ice.redline - ice.idle) / 59, k)));
    // 上れる坂（最大トルクの回転、空気抵抗は無視できる低速）。タイヤの限界も見る
    const grade = (Fx) => { const s = Math.min(.99, (Fx - (v.crr ?? .010) * m * G) / (m * G)); return Math.tan(Math.asin(Math.max(-1, s))) * 100; };
    const gr = grade(Math.min(Fmax, Ftr));
    return { gear: k + 1, ratio: g, total: r1(g * ice.final, 3), vRed: r1(vRed), rpmAfterUp: rpmDrop ? Math.round(rpmDrop) : null, bestUp: k < n - 1 ? Math.round(up) : null,
      rpm100: rpmAt(100, k) <= ice.redline ? Math.round(rpmAt(100, k)) : null, FmaxN: Math.round(Fmax), accG: r1((Fmax - res(kmhAt(pk[0], k))) / (m * G), 2), gradePct: r1(gr, 0), tyreLimited: Fmax > Ftr };
  });
  // 最高速：どのギアでも 駆動力 ＝ 抵抗 になる速度（レッドラインで頭打ちなら「回転で頭打ち」）
  let vtop = 0, gtop = 0, lim = '';
  for (let k = 0; k < n; k++) { for (let kmh = 20; kmh <= kmhAt(ice.redline, k); kmh += .5) { if (F(rpmAt(kmh, k), k) >= res(kmh) && kmh > vtop) { vtop = kmh; gtop = k + 1; lim = kmh >= kmhAt(ice.redline, k) - .6 ? '回転で頭打ち' : '抵抗とつり合い'; } } }
  return { car, m: Math.round(m), tyreR_mm: v.tr, final: ice.final, redline: ice.redline, peakTq: { rpm: pk[0], Nm: pk[1] }, peakPow: { rpm: pw[0], kW: r1(pw[1] / 1000) }, drive: v.drv, muNote: '発進の空転の判定は μ＝1.0×グリップ倍率の目安［推定］', gears, top: { kmh: r1(vtop), gear: gtop, lim, limiter: v.vmax } };
}
async function main() {
  const [car] = pos(); if (!car) { console.error('使い方: node tools/auto/gearchart.mjs <エンジン車> [--set json] [--mass kg]'); process.exit(2); }
  const o = await gearChart(car, JSON.parse(arg('set', '{}')), arg('mass') ? +arg('mass') : null);
  if (flag('json')) { console.log(JSON.stringify(o, null, 1)); return; }
  console.log(`${car}：${o.m} kg・最大トルク ${o.peakTq.Nm} N·m/${o.peakTq.rpm} rpm・最高出力 ${o.peakPow.kW} kW/${o.peakPow.rpm} rpm・レッドライン ${o.redline}・最終減速比 ${o.final}`);
  console.log(table(['ギア', '比', '総減速比', 'レッドで km/h', '上げた後 rpm', '速い上げ rpm', '100km/h rpm', '加速G', '坂 %', ''],
    o.gears.map(g => [g.gear, g.ratio, g.total, g.vRed, g.rpmAfterUp ?? '—', g.bestUp ?? '—', g.rpm100 ?? '—', g.accG, g.gradePct, g.tyreLimited ? 'タイヤが先に空転' : ''])));
  console.log(`最高速（計算）：${o.top.kmh} km/h（${o.top.gear}速・${o.top.lim}）${o.top.limiter ? `／シムのリミッター ${o.top.limiter} km/h` : ''}`);
}
if (isMain(import.meta.url)) main().catch(e => { console.error(e?.stack || e); process.exit(1); });
