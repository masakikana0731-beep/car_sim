// 予見制御の舵（2026-12-10、提案書 B2。同日改良して既定に）：数秒先までのコースを見て舵角を決める。
//  やり方：2輪モデル（横すべり・ヨー、タイヤは簡易 Magic Formula で飽和あり）で先の動きを予測する。候補は「ふだんの追従（ピュアパシュート）の舵角からのずらし量」で、
//  予測の中でも同じ追従を続け（閉ループ予測）、ずらしは tOff 秒で弱める。ライン（path）からのずれ・向きのずれ・ずらしの変化・道からのはみ出しの重み付き和が最小の候補を選ぶ。
//  計算は 20 ms ごと。速度は今の速度から計画の加速度で変わるとして予測する。cl＝0 で改良前（一定舵角の候補＝開ループ）
import { G } from './mass.js';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const MPC_CFG = { ke: 3, kh: 4, kd: 50, h0: .7, h1: .005, muK: 1, tauD: .1, tdD: 1, dist: 1, tOff: 1.5, cl: 1, edge: 'line', eg: 0, accC: 60, h1o: .025 };   // muK・tauD・tdD・dist：下の「予測の補正」
// 2026-12-15：h1 .025→.005（予測の長さ 0.7＋0.025·u 秒 → 0.7＋0.005·u 秒。250 km/h で 2 秒 → 1.05 秒）。予測が長いと、簡易モデルの予測のずれ
//  （とくにコーナーの入口）を「曲がりきれない」と見て、ターンインの 30〜80 m 前から車をコース中央へ寄せていた（F2004 鈴鹿で最大 3 m、GT3 鈴鹿 2.8 m、ふつうの車 0.1〜0.6 m）。
//  edge：道からはみ出しの罰を始める位置。'line'＝道幅＋縁石（T.kerb）−半幅−eg（ライン［track.js の lineFor］と同じ道幅の見方）、'old'＝道幅−半幅−0.2（縁石を見ない。ラインが縁石まで使うので、ラインに乗るだけで罰が出て内へ押していた）。
//  h1o：開いた道（暗峠）の h1。狭い峠道は長く見たほうが速い（.005 にすると全開が全車 0.5〜1.2 秒遅くなった）ので従来の .025 のまま。道からはみ出しの罰の位置も峠道は従来のまま。
//  accC：予測の中の加減速の上限 m/s²（従来 15）。h1＝.025・edge＝'old'・accC＝15（＋run.js の DRV.ppFF＝0）で従来
export function createMPC(P, S, T, path, prof, wrap) {
  const v = S.veh, d = P.d, L = P.L, a = P.a, b = P.b, m = P.m, Iz = P.Iz;
  const Wf = m * G * b / L, Wr = m * G * a / L, Cr2 = 2 * v.Cr, Cf2 = Wf / Math.max(d.KusRad + Wr / Cr2, 1e-4);   // 前の等価コーナリングスティフネスは US勾配（K&C込み）に合わせる
  const C = 0.7, half = (v.Wd || 1800) / 2000;
  const CFG = MPC_CFG;
  const N = path.X.length, ds = T.ds;
  const M = { t: 0, delta: 0, hint: 0, off: 0, Cf2, Cr2, dA: 0, dR: 0, prev: null };
  // 予測の補正（2026-12-10）：簡易モデルは物理（MF5.2・荷重移動・K&C・縦力との複合）とずれる。
  //  ①横の限界の倍率 muK（物理のタイヤは公称μより少し多く横力が出るが、1.1 にしてもライン誤差はほぼ変わらなかったので 1）
  //  ②外乱推定（offset-free MPC）：今の状態でのモデルの横加速度・ヨー角加速度と、物理の実際の値の差を一次遅れ（tauD 秒）で推定し、
  //    予測では時定数 tdD 秒で弱めながら足す。モデルの形のずれ（舵の効き・複合すべりなど）を、その場その場で打ち消す
  function deriv(vy, r, de, u, mu) {
    const Fd = .6 * (v.ClA || 0) * u * u, Df = mu * (Wf + Fd * (v.clF ?? .45)), Dr = mu * (Wr + Fd * (1 - (v.clF ?? .45)));
    const af = Math.atan2(vy + a * r, Math.max(u, 1)) - de, ar = Math.atan2(vy - b * r, Math.max(u, 1));
    const Fyf = -Df * Math.sin(C * Math.atan(Cf2 / (C * Df) * af)), Fyr = -Dr * Math.sin(C * Math.atan(Cr2 / (C * Dr) * ar));
    return [(Fyf * Math.cos(de) + Fyr) / m - u * r, (a * Fyf * Math.cos(de) - b * Fyr) / Iz];
  }
  // 予測（1候補）。dc：狙いの舵角、h：予測の長さ s
  function cost(dc, u0, h, i0, mu, cl) {
    let x = P.x, y = P.y, psi = P.psi, vy = P.vv, r = P.r, de = P.delta, u = u0, J = 0, hi = i0;
    const dt = .04, n = Math.ceil(h / dt), sr = P.srate, dk = CFG.dist ? Math.exp(-dt / CFG.tdD) : 0;
    for (let k = 0; k < n; k++) {
      // 狙いの舵角：閉ループ（予測の中でもピュアパシュートで追う）＋候補のずらし dc（tOff 秒で弱まる）。開ループ（一定舵角）だと 2 秒先で必ず発散し、選び方がゆがむ
      let dt0 = dc;
      if (cl) { const jL = wrap(hi + Math.round(cl.Ld / ds)), ddx = path.X[jL] - x, ddy = path.Y[jL] - y, cc = Math.cos(psi), sn = Math.sin(psi), xv = ddx * cc + ddy * sn, yv = -ddx * sn + ddy * cc;
        const kap = cl.kapF ? cl.kapF(x, y, psi, wrap(hi), jL, u) : 2 * Math.sin(Math.atan2(yv, xv)) / Math.hypot(xv, yv);   // 2026-12-15：運転と同じ追従の式（run.js の ppKap）
        dt0 = Math.atan(L * kap) + cl.kff * u * u * kap - cl.kd * clamp((u - 15) / 15, 0, 1) * (r - u * kap) * L / u + dc * Math.exp(-(k * dt) / CFG.tOff); }
      de += clamp(dt0 - de, -sr * dt, sr * dt);
      const [dvy, dr] = deriv(vy, r, de, u, mu), fk = dk ** k;
      vy += (dvy + M.dA * fk) * dt; r += (dr + M.dR * fk) * dt;
      psi += r * dt; x += (u * Math.cos(psi) - vy * Math.sin(psi)) * dt; y += (u * Math.sin(psi) + vy * Math.cos(psi)) * dt;
      // 速度は計画どおり変わるとみなす
      const ip = wrap(hi); u = Math.max(1, u + clamp(prof.Acc[ip], -CFG.accC, CFG.accC) * dt);   // 2026-12-15：accC 15→60 m/s²。15（1.5G）で切っていたため、F2004（ブレーキ 4G 超）は予測の中でコーナーに速すぎる速さで入って曲がりきれず、それを避けようとターンインの 80 m ほど前から車を 3 m ほど内側へ寄せていた。accC＝15 で従来
      // ライン上の最寄り点（前の点から前向きに探す）
      for (let s = 0; s < 6; s++) { const j = wrap(hi + 1), dj = (path.X[j] - x) ** 2 + (path.Y[j] - y) ** 2, d0 = (path.X[ip] - x) ** 2 + (path.Y[ip] - y) ** 2; if (dj < d0) hi = j; else break; }
      const ip2 = wrap(hi), j2 = wrap(hi + 1), tx = path.X[j2] - path.X[ip2], ty = path.Y[j2] - path.Y[ip2], tl = Math.hypot(tx, ty) || 1;
      const e = ((x - path.X[ip2]) * -ty + (y - path.Y[ip2]) * tx) / tl, eh = Math.atan2(Math.sin(psi - Math.atan2(ty, tx)), Math.cos(psi - Math.atan2(ty, tx)));
      const w = (k + 1) / n;   // 先のほうを少し重く
      J += (CFG.ke * e * e * (.5 + w) + CFG.kh * eh * eh) * dt;
      // 道からのはみ出し（中心線からの距離で判定。T と path の点の数が同じ前提）
      const ti = Math.min(ip2, T.N - 1), off = Math.abs((x - T.X[ti]) * T.NX[ti] + (y - T.Y[ti]) * T.NY[ti]), hw = T.HWa ? T.HWa[ti] : 6;
      const lim = Math.max(path.lock ? Math.abs(path.e[ti]) : 0, CFG.edge === 'old' || T.open ? hw - half - .2 : hw + (T.kerb ?? 0) - half - CFG.eg); if (off > lim) J += 200 * (off - lim) ** 2 * dt;   // 車体の端が道の端の 0.2 m 手前を越えたら大きく罰する。切れ角に合わせて道の外まで使うライン（track.js の lockLine、2026-12-27）では、ラインより外だけを罰する
    }
    M.last = { x, y, psi, vy, r };
    return J + (cl ? 0 : CFG.kd * (dc - M.delta) ** 2);
  }
  // 舵角を決める。dRef：ピュアパシュートの舵角（候補の中心）
  M.cost = cost;
  M.steer = (dt, dRef, i0, opt = {}) => {
    M.t -= dt; if (M.t > 0) return M.delta;
    const el = .02 - M.t; M.t = .02;
    const u0 = Math.max(P.u, 1), h = clamp(CFG.h0 + (T.open ? CFG.h1o : CFG.h1) * u0, .5, 2), mu = (v.fr || 1) * (opt.mu ?? .95) * (P.muRd ?? 1) * CFG.muK;
    // 外乱推定：横は今の状態で、ヨーは前回の状態からの変化で比べる
    if (CFG.dist && P.u > 3) {
      const al = el / (CFG.tauD + el), [dvy] = deriv(P.vv, P.r, P.delta, P.u, mu); M.dA += al * (P.ay - P.u * P.r - dvy - M.dA);
      const q = M.prev; if (q) { const [, dr] = deriv(q.vy, q.r, q.de, q.u, mu); M.dR += al * ((P.r - q.r) / el - dr - M.dR); }
    } else { M.dA = M.dR = 0; }
    M.prev = { vy: P.vv, r: P.r, de: P.delta, u: P.u };
    const span = .035 + .25 * Math.abs(dRef);
    const cl = CFG.cl && opt.Ld ? opt : null, base = cl ? 0 : dRef, J0 = cl ? M.off : 0;   // 閉ループでは候補＝ピュアパシュートからのずらし量
    let best = base, bJ = Infinity;
    for (let k = -6; k <= 6; k++) { const dc = base + span * k / 6, J = cost(dc, u0, h, i0, mu, cl) + (cl ? CFG.kd * (dc - J0) ** 2 : 0); if (J < bJ) { bJ = J; best = dc; } }
    const st = span / 6; for (const dc of [best - st / 2, best + st / 2]) { const J = cost(dc, u0, h, i0, mu, cl) + (cl ? CFG.kd * (dc - J0) ** 2 : 0); if (J < bJ) { bJ = J; best = dc; } }
    if (cl) { M.off = best; M.delta = clamp(dRef + best, -P.dcm, P.dcm); } else M.delta = clamp(best, -P.dcm, P.dcm);
    return M.delta;
  };
  return M;
}
