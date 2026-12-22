// Magic Formula 5.2（Pacejka 2002）タイヤ：research/vdyn/tire.py の JS 移植（提案書 A1、2026-12-09）
// 符号：正の横すべり角 α で正の横力 Fy（左）、正のスリップ率 κ（車輪が速い）で正の駆動力 Fx、キャンバー γ は車輪の上が +y（左）へ倒れる向きが正。
// 係数の名前は .tir と同じ（PCX1, PDY1 …）。ない係数は 0、倍率（LMUX など）は 1。
// 係数のもとは vdyn の代表値 sport_215_40R18_representative.tir（実測ではない）。車ごとの値は mfForWheel で、
// evsim の車両設定（グリップ fr・1輪のコーナリングスティフネス Cf/Cr・静的荷重）に合わせて倍率を決める。
export const TIR_REP = {
  FNOMIN: 4000, UNLOADED_RADIUS: .318, RELAX_LAT: .45, RELAX_LONG: .15,
  PCX1: 1.65, PDX1: 1.20, PDX2: -.08, PDX3: 0, PEX1: -.60, PKX1: 26, PKX2: 0, PKX3: .20, RBX1: 12, RBX2: 10, RCX1: 1,
  PCY1: 1.45, PDY1: 1.15, PDY2: -.10, PDY3: 1.0, PEY1: -.80, PEY2: .10, PKY1: 21, PKY2: 1.80, PKY3: .20, PVY3: 1.20,
  RBY1: 10, RBY2: 8, RCY1: 1,
};
const SCALES = new Set(['LFZO', 'LCX', 'LMUX', 'LEX', 'LKX', 'LHX', 'LVX', 'LCY', 'LMUY', 'LEY', 'LKY', 'LHY', 'LVY', 'LGAY', 'LXAL', 'LYKA', 'LVYKA']);
const EPS = 1e-6, atan = Math.atan, sin = Math.sin, cos = Math.cos;

// 係数の組（数値の配列で持って、毎ステップの参照を速くする）
export function mfCoef(tir) {
  const c = k => k in tir ? +tir[k] : SCALES.has(k) ? 1 : 0;
  const K = {}; for (const k of ['FNOMIN', 'LFZO', 'LCX', 'LMUX', 'LEX', 'LKX', 'LHX', 'LVX', 'LCY', 'LMUY', 'LEY', 'LKY', 'LHY', 'LVY', 'LGAY', 'LXAL', 'LYKA', 'LVYKA',
    'PCX1', 'PDX1', 'PDX2', 'PDX3', 'PEX1', 'PEX2', 'PEX3', 'PEX4', 'PKX1', 'PKX2', 'PKX3', 'PHX1', 'PHX2', 'PVX1', 'PVX2',
    'PCY1', 'PDY1', 'PDY2', 'PDY3', 'PEY1', 'PEY2', 'PEY3', 'PEY4', 'PKY1', 'PKY2', 'PKY3', 'PHY1', 'PHY2', 'PHY3', 'PVY1', 'PVY2', 'PVY3', 'PVY4',
    'RBX1', 'RBX2', 'RCX1', 'REX1', 'REX2', 'RHX1', 'RBY1', 'RBY2', 'RBY3', 'RCY1', 'REY1', 'REY2', 'RHY1', 'RHY2', 'RVY1', 'RVY2', 'RVY3', 'RVY4', 'RVY5', 'RVY6', 'RELAX_LAT', 'RELAX_LONG']) K[k] = c(k);
  K.Fz0 = (K.FNOMIN || 4000) * K.LFZO; K.RCX1 = K.RCX1 || 1; K.RCY1 = K.RCY1 || 1;
  return K;
}
// evsim の1輪のタイヤ：代表 .tir の形のまま、静的荷重 fn で μ＝fr、コーナリングスティフネス＝Ca になるように合わせる
//  fr：グリップ（横の最大摩擦係数）、Ca：1輪のコーナリングスティフネス [N/rad]（静的荷重で）、fn：静的荷重 [N]
//  lsens：荷重感度（荷重が静的の2倍のとき μ が何割下がるか、2026-12-11）。なければ代表 .tir のまま（PDY2＝−0.10 なので fr＝1 で 10%）
export function mfForWheel(fr, Ca, fn, base = TIR_REP, lsens) {
  const t = { ...base, FNOMIN: Math.max(fn, 200) };
  t.PDX1 = fr * base.PDX1 / base.PDY1; t.PDY1 = fr;
  if (lsens != null) { t.PDY2 = -lsens * t.PDY1; t.PDX2 = -lsens * t.PDX1; }
  t.PKY1 = Ca / (t.FNOMIN * sin(2 * atan(1 / base.PKY2)));
  return mfCoef(t);
}
const wgt = (B, C, E, x, sh) => { const f = s => cos(C * atan(B * s - E * (B * s - atan(B * s)))); return f(x + sh) / Math.max(f(sh), EPS); };
// 複合すべりの Fx, Fy [N]。out に {fx, fy, dx, dy, kx}（dx, dy：その荷重での最大摩擦力、kx：縦のスリップ剛性 N）を入れる
export function mfForces(K, Fz, kappa, alpha, gamma, muScale, out) {
  if (!(Fz > 0)) { out.fx = out.fy = 0; out.dx = out.dy = 1; out.kx = 0; return out; }
  const Fz0 = K.Fz0, dfz = (Fz - Fz0) / Fz0, lmux = K.LMUX * muScale, lmuy = K.LMUY * muScale;
  // 縦（純すべり）
  const SHx = (K.PHX1 + K.PHX2 * dfz) * K.LHX, kx = kappa + SHx, Cx = K.PCX1 * K.LCX;
  const mux = (K.PDX1 + K.PDX2 * dfz) * (1 - K.PDX3 * gamma * gamma) * lmux, Dx = mux * Fz;
  const Ex = Math.min((K.PEX1 + K.PEX2 * dfz + K.PEX3 * dfz * dfz) * (1 - K.PEX4 * Math.sign(kx)) * K.LEX, 1);
  const Kx = Fz * (K.PKX1 + K.PKX2 * dfz) * Math.exp(K.PKX3 * dfz) * K.LKX, Bx = Kx / (Cx * Dx + EPS);
  const SVx = Fz * (K.PVX1 + K.PVX2 * dfz) * K.LVX * lmux;
  const Fx0 = Dx * sin(Cx * atan(Bx * kx - Ex * (Bx * kx - atan(Bx * kx)))) + SVx;
  // 横（純すべり）
  const gy = gamma * K.LGAY, SHy = (K.PHY1 + K.PHY2 * dfz) * K.LHY + K.PHY3 * gy, ay = alpha + SHy, Cy = K.PCY1 * K.LCY;
  const muy = (K.PDY1 + K.PDY2 * dfz) * (1 - K.PDY3 * gy * gy) * lmuy, Dy = muy * Fz;
  const Ey = Math.min((K.PEY1 + K.PEY2 * dfz) * (1 - (K.PEY3 + K.PEY4 * gy) * Math.sign(ay)) * K.LEY, 1);
  const Ky = K.PKY1 * Fz0 * sin(2 * atan(Fz / (K.PKY2 * Fz0 + EPS))) * (1 - K.PKY3 * Math.abs(gy)) * K.LFZO * K.LKY, By = Ky / (Cy * Dy + EPS);
  const SVy = Fz * ((K.PVY1 + K.PVY2 * dfz) * K.LVY + (K.PVY3 + K.PVY4 * dfz) * gy) * lmuy;
  const Fy0 = Dy * sin(Cy * atan(By * ay - Ey * (By * ay - atan(By * ay)))) + SVy;
  // 複合すべり（重み関数）
  const Bxa = K.RBX1 * cos(atan(K.RBX2 * kappa)) * K.LXAL, Gxa = wgt(Bxa, K.RCX1, K.REX1 + K.REX2 * dfz, alpha, K.RHX1);
  const Byk = K.RBY1 * cos(atan(K.RBY2 * (alpha - K.RBY3))) * K.LYKA, Gyk = wgt(Byk, K.RCY1, K.REY1 + K.REY2 * dfz, kappa, K.RHY1 + K.RHY2 * dfz);
  const DVyk = muy * Fz * (K.RVY1 + K.RVY2 * dfz + K.RVY3 * gamma) * cos(atan(K.RVY4 * alpha)), SVyk = DVyk * sin(K.RVY5 * atan(K.RVY6 * kappa)) * K.LVYKA;
  out.fx = Gxa * Fx0; out.fy = Gyk * Fy0 + SVyk; out.dx = Math.max(Dx, 1); out.dy = Math.max(Dy, 1); out.kx = Kx;
  return out;
}

// ニューマチックトレール [m]（2026-12-22）：MF 5.2 のトレールの形（vdyn tire.py と同じ。QBZ1 8・QCZ1 1.2・QEZ1 −2、残りの項は 0）。
//  t0：静的荷重 fn でのすべり角 0 のトレール [m]（車の設定 tp）。荷重に比例し（QDZ2＝0）、すべり角とともに減る（5°で約0.6倍、10°で約0.2倍）。
//  従来の t0×(1−摩擦円の使用率) は、線形域（すべり角1〜2°）でもトレールを3〜4割減らしていた
export function mfTrail(t0, fz, fn, alpha, muScale = 1) {
  const Bt = 8 / Math.max(muScale, .05), Ct = 1.2, Et = -2, a = Math.abs(alpha), x = Bt * a;
  return Math.max(0, t0 * fz / Math.max(fn, 1) * Math.cos(Ct * Math.atan(x - Et * (x - Math.atan(x)))) * Math.cos(alpha));
}
