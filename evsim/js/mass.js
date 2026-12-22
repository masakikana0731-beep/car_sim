// 質量特性と準静的な車両運動の指標（EVレイアウト検討ツールの dyn() を画面から切り離したもの）
// 単位：入力は mm・kg、内部は m。車両座標は X 後方+・Y 右+・Z 上+、原点は前輪軸中心の接地面。
export const G = 9.81, DEG = Math.PI / 180;
// 空気の動圧の係数 ρ/2（2026-12-10、A3）：v.airT 気温 ℃・v.airP 気圧 hPa があれば理想気体で、なければ従来の 0.6（ρ=1.2）
export const qHalf = v => v.airT == null && v.airP == null ? .6 : (v.airP ?? 1013.25) * 100 / (287.05 * ((v.airT ?? 20) + 273.15)) / 2;
// 空力の対気速度：v.wind＝向かい風 m/s（＋向かい風、−追い風。コースの向きによらず一定とみなす簡易版）
export const airU = (v, u) => Math.max(0, u + (v.wind || 0));
// 走行抵抗 N（2026-12-14 案1）：物理（physics.js の Faero＋Froll）と同じ式。速度の計画と運転ロボットの先読みもこれを使う。
//  qh を渡さなければ v の気温・気圧から（天気で変わる値は P.qh を渡す）。空力マップ（aCdCl）は物理側だけ
export const roadLoad = (v, u, m, qh) => { const ua = airU(v, u); return (qh ?? qHalf(v)) * v.CdA * ua * ua + ((v.crr ?? .010) + (v.crrV || 0) * u) * m * G * Math.min(1, u / .5); };
const m2 = v => v / 1000;

export function massProps(S, Vkmh = 60) {
  const v = S.veh, L = m2(v.L), T = m2(v.T);
  let m = v.m0, mx = v.m0 * m2(v.x0), my = 0, mz = v.m0 * m2(v.h0), mc = 0; const byCat = {};
  for (const c of S.comps) { if (!c.vis) continue; m += c.m; mc += c.m; mx += c.m * m2(c.x); my += c.m * m2(c.y); mz += c.m * m2(c.z); byCat[c.cat] = (byCat[c.cat] || 0) + c.m; }
  const a = mx / m, y = my / m, h = mz / m, b = L - a;
  let Iz = v.Iz0 + v.m0 * ((m2(v.x0) - a) ** 2 + y * y), Ix = .4 * v.m0 + v.m0 * ((m2(v.h0) - h) ** 2 + y * y), Iy = .95 * v.Iz0 + v.m0 * ((m2(v.x0) - a) ** 2 + (m2(v.h0) - h) ** 2);
  for (const c of S.comps) {
    if (!c.vis) continue; const lx = m2(c.L), ly = m2(c.W), lz = m2(c.H), dx = m2(c.x) - a, dy = m2(c.y) - y, dz = m2(c.z) - h;
    Iz += c.m * (lx * lx + ly * ly) / 12 + c.m * (dx * dx + dy * dy); Ix += c.m * (ly * ly + lz * lz) / 12 + c.m * (dy * dy + dz * dz); Iy += c.m * (lx * lx + lz * lz) / 12 + c.m * (dx * dx + dz * dz);
  }
  const Wf = m * G * b / L, Wr = m * G * a / L, rs = y / T;
  const cor = { FL: Wf / 2 * (1 - 2 * rs), FR: Wf / 2 * (1 + 2 * rs), RL: Wr / 2 * (1 - 2 * rs), RR: Wr / 2 * (1 + 2 * rs) };
  const mu = v.mu, ms = m - 4 * mu, hs = (m * h - 4 * mu * m2(v.tr)) / ms, arm = hs - m2(v.rch);
  const kf = v.kf * 1000, kr = v.kr * 1000, arbR = v.arb / DEG;
  const Kphi = (kf + kr) * T * T / 2 + arbR, KphiF = kf * T * T / 2 + arbR * v.arbF, rsF = KphiF / Kphi;
  const rollG = ms * G * arm / (Kphi - ms * G * arm);
  const Kth = 2 * (kf * a * a + kr * b * b), pitchG = ms * G * hs / Kth;
  const fF = Math.sqrt(kf / Math.max(Wf / G / 2 - mu, 1)) / (2 * Math.PI), fR = Math.sqrt(kr / Math.max(Wr / G / 2 - mu, 1)) / (2 * Math.PI);
  const Cfa0 = 2 * v.Cf, Cra0 = 2 * v.Cr, KusT = Wf / Cfa0 - Wr / Cra0, RPM = DEG / .1, CG = .12;
  // K&C による等価コンプライアンス（rad/G、正＝その軸の横力が出にくくなる方向）
  const eF = v.bsF * RPM * T / 2, eR = v.bsR * RPM * T / 2, SAT = (v.tp + v.mt) / 1000 * Wf / 2 / (v.Ks / DEG);
  const kRS = (eR - eF) * rollG, kCS = v.csF * DEG / 1000 * Wf / 2 + v.csR * DEG / 1000 * Wr / 2, kCam = CG * T / 2 * (v.cgF - v.cgR) * RPM * rollG;
  const DF = -eF * rollG + v.csF * DEG / 1000 * Wf / 2 + SAT + CG * (1 + v.cgF * RPM * T / 2) * rollG, DR = -eR * rollG - v.csR * DEG / 1000 * Wr / 2 + CG * (1 + v.cgR * RPM * T / 2) * rollG;
  const Cfa = Wf / Math.max(Wf / Cfa0 + DF, 1e-4), Cra = Wr / Math.max(Wr / Cra0 + DR, 1e-4), Kus = Wf / Cfa - Wr / Cra;
  const pitchB = pitchG * (1 - (v.adF + v.adR) / 2);
  const V = Vkmh / 3.6;
  const c1 = (Cfa + Cra) / (m * V) + (a * a * Cfa + b * b * Cra) / (Iz * V), c0 = Cfa * Cra * L * L / (m * Iz * V * V) + (b * Cra - a * Cfa) / Iz;
  const wn = c0 > 0 ? Math.sqrt(c0) : NaN, zeta = c1 / (2 * wn), A = Kus / (G * L), gain = V / (L * (1 + A * V * V));
  const vch = Kus > 0 ? Math.sqrt(G * L / Kus) * 3.6 : NaN, vcr = Kus < 0 ? Math.sqrt(-G * L / Kus) * 3.6 : NaN;
  const lat1 = m * G * h / T, lon1 = m * G * h / L, f = v.fr;
  const axR = f * (a / L) / (1 - f * h / L), axF = f * (b / L) / (1 + f * h / L);
  const innerF08 = Math.min(cor.FL, cor.FR) - lat1 * .8 * rsF, innerR08 = Math.min(cor.RL, cor.RR) - lat1 * .8 * (1 - rsF);
  return { m, mc, byCat, xcg: a * 1000, ycg: y * 1000, zcg: h * 1000, front: b / L * 100, left: (cor.FL + cor.RL) / (m * G) * 100, cor, Iz, Ix, Iy,
    ssf: T / (2 * h), rollG: rollG / DEG, pitchG: pitchG / DEG, fF, fR, Kus: Kus / DEG, KusT: KusT / DEG, kRS: kRS / DEG, kCS: kCS / DEG, kSAT: SAT / DEG, kCam: kCam / DEG, pitchB: pitchB / DEG, vch, vcr, wnHz: wn / (2 * Math.PI), zeta, gain,
    lat1: lat1 / G, lon1: lon1 / G, axR, axF, brakeF: (b + .8 * h) / L * 100, innerF08, innerR08, rsF, rollGrad: rollG, pitchGrad: pitchG, KusRad: Kus, arm, ms, hs, V };
}
