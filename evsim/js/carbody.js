// 描画専用の車体（2026-12-22）。計算（CdA・ClA・質量・干渉）はこの形を使わない。CdA などは車種ごとの設定値のまま。
// 単位は mm（x 後方+、y 右+、z 上+、原点＝前輪軸の接地面）。three への変換は (x, z, -y)/1000。
// 車種ごとの線は特定の車の図面ではなく、公表寸法に合わせて描いた近似形。ロゴは入れない。
// 車体の表面は、前後に並べた断面（屋根→肩→側面→裾）をつないだ1枚の面。窓・ライト・合わせ目は
// 横・上・前・後ろから見た絵（canvas）を貼る。前端・後端は横に渡した面で閉じる。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const m = x => x / 1000, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), lerp = (a, b, t) => a + (b - a) * t;
const smo = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// 単調3次補間（行き過ぎの出ない滑らかな曲線）
function curve(P) {
  const n = P.length, X = P.map(p => p[0]), Y = P.map(p => p[1]), D = [], M = [];
  for (let i = 0; i < n - 1; i++) D.push((Y[i + 1] - Y[i]) / (X[i + 1] - X[i]));
  M[0] = D[0]; M[n - 1] = D[n - 2];
  for (let i = 1; i < n - 1; i++) M[i] = D[i - 1] * D[i] <= 0 ? 0 : 2 * D[i - 1] * D[i] / (D[i - 1] + D[i]);
  return s => {
    if (s <= X[0]) return Y[0]; if (s >= X[n - 1]) return Y[n - 1];
    let i = 0; while (s > X[i + 1]) i++;
    const h = X[i + 1] - X[i], t = (s - X[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * Y[i] + (t3 - 2 * t2 + t) * h * M[i] + (3 * t2 - 2 * t3) * Y[i + 1] + (t3 - t2) * h * M[i + 1];
  };
}

// ---------- 車種ごとの線 ----------
// top 中心線の高さ, belt 肩の高さ, wid 上から見た幅, cab [前窓の下, 前窓の上, 後窓の上, 後窓の下], dlo 横窓の前後端, gh 屋根の幅
const WID = [[0, .80], [.012, .87], [.04, .935], [.09, .975], [.17, 1], [.84, 1], [.93, .97], [.975, .92], [1, .84]];
const SH = {
  kei: { H: 1780, gh: .86, cab: [.15, .29, 2, 2], dlo: [.2, .955], doors: [.225, .53, .8], slide: 1, wheel: 'disc', clad: 0, rl: 'tall', fl: 'round', sw: 90, hatch: 1,
    top: [[0, 800], [.015, 890], [.06, 985], [.15, 1065], [.29, 1685], [.36, 1765], [.5, 1780], [.88, 1765], [.965, 1715], [1, 1610]], belt: [[0, 790], [.06, 925], [.15, 985], [.5, 1010], [1, 1020]] },
  sakura: { H: 1655, gh: .86, cab: [.15, .3, 2, 2], dlo: [.21, .955], doors: [.235, .54, .81], wheel: 'aero', two: 0x2b2c30, clad: 0, rl: 'bar', fl: 'slim', sw: 95, hatch: 1,
    top: [[0, 780], [.015, 865], [.06, 950], [.15, 1025], [.3, 1560], [.37, 1638], [.5, 1655], [.86, 1640], [.965, 1585], [1, 1480]], belt: [[0, 770], [.06, 895], [.15, 955], [.5, 985], [1, 1005]] },
  std: { H: 1550, gh: .75, cab: [.255, .41, .86, .955], dlo: [.3, .885], doors: [.3, .545, .765], wheel: 'five', clad: 1, rl: 'bar', fl: 'slim', sw: 150,
    top: [[0, 640], [.015, 735], [.06, 845], [.16, 935], [.255, 1000], [.41, 1462], [.48, 1533], [.58, 1550], [.76, 1512], [.86, 1450], [.955, 1120], [.985, 1075], [1, 1000]],
    belt: [[0, 630], [.05, 795], [.15, 905], [.28, 965], [.6, 1005], [.88, 1050], [.97, 1050], [1, 990]] },
  atto3: { H: 1615, gh: .75, cab: [.25, .4, .865, .96], dlo: [.295, .87], doors: [.3, .545, .765], wheel: 'five', clad: 1, rl: 'bar', fl: 'slim', sw: 150,
    top: [[0, 700], [.015, 795], [.06, 900], [.16, 990], [.25, 1050], [.4, 1520], [.47, 1595], [.57, 1615], [.76, 1580], [.865, 1515], [.96, 1165], [.985, 1125], [1, 1050]],
    belt: [[0, 690], [.05, 850], [.15, 955], [.28, 1015], [.6, 1050], [.88, 1095], [.97, 1095], [1, 1040]] },
  i5n: { H: 1585, gh: .77, cab: [.215, .385, .87, .965], dlo: [.265, .885], doors: [.275, .535, .775], wheel: 'mesh', clad: 2, cladc: 0x17181a, rl: 'pixel', fl: 'pixel', sw: 120, crisp: 1, lip: 0xc8401c, spoil: 1, cal: 0xd8431f,
    top: [[0, 720], [.015, 800], [.06, 885], [.14, 950], [.215, 1000], [.385, 1505], [.45, 1570], [.55, 1585], [.76, 1555], [.87, 1490], [.965, 1130], [.985, 1100], [1, 1020]],
    belt: [[0, 710], [.05, 845], [.14, 925], [.28, 985], [.6, 1010], [.88, 1040], [.97, 1050], [1, 1000]] },
  pre: { H: 1460, gh: .72, cab: [.3, .44, .665, .83], dlo: [.335, .8], doors: [.335, .55, .74], wheel: 'multi', clad: 0, rl: 'bar', fl: 'sedan', sw: 165, chrome: 1, grille: 1,
    top: [[0, 610], [.012, 700], [.06, 800], [.18, 890], [.3, 960], [.44, 1385], [.5, 1445], [.57, 1460], [.665, 1405], [.83, 1105], [.88, 1070], [.975, 1065], [1, 960]],
    belt: [[0, 600], [.05, 745], [.18, 860], [.32, 930], [.6, 965], [.85, 1010], [.97, 1015], [1, 945]] },
  m3: { H: 1441, gh: .72, cab: [.25, .415, .59, .865], dlo: [.295, .81], doors: [.305, .53, .73], wheel: 'aero', clad: 0, rl: 'c', fl: 'tear', sw: 175, smooth: 1,
    top: [[0, 590], [.012, 660], [.06, 750], [.16, 845], [.25, 925], [.415, 1375], [.48, 1432], [.53, 1441], [.6, 1418], [.72, 1310], [.865, 1105], [.92, 1080], [.98, 1070], [1, 985]],
    belt: [[0, 580], [.05, 705], [.15, 815], [.28, 895], [.55, 935], [.8, 990], [.93, 1015], [.98, 1015], [1, 965]] },
  gr86: { H: 1310, gh: .71, cab: [.3, .445, .62, .84], dlo: [.35, .765], doors: [.345, .625], wheel: 'ten', clad: 0, rl: 'c', fl: 'sport', sw: 175, duck: 1, exh: 1, mouth: 1,
    top: [[0, 520], [.012, 600], [.06, 690], [.18, 790], [.3, 850], [.445, 1240], [.5, 1300], [.545, 1310], [.62, 1278], [.72, 1165], [.84, 1000], [.9, 985], [.965, 1005], [.985, 1000], [1, 900]],
    belt: [[0, 510], [.05, 665], [.17, 785], [.3, 825], [.55, 865], [.78, 930], [.93, 945], [.98, 950], [1, 880]] },
  gt3: { H: 1200, gh: .6, cab: [.29, .425, .6, .8], dlo: [.335, .66], doors: [.33, .6], wheel: 'race', clad: 0, rl: 'bar', fl: 'sport', sw: 190, race: 1, exh: 1, mouth: 1, cal: 0xd01818,
    top: [[0, 400], [.012, 470], [.06, 580], [.16, 690], [.29, 775], [.425, 1125], [.49, 1192], [.54, 1200], [.62, 1160], [.8, 960], [.9, 905], [.97, 890], [1, 800]],
    belt: [[0, 395], [.05, 590], [.12, 760], [.21, 815], [.32, 775], [.5, 790], [.68, 860], [.78, 895], [.9, 880], [1, 790]] },
};
SH.m3awd = { ...SH.m3, wheel: 'multi' };
// 2026-12-23：代用だった車の専用の形
const BOXW = [[0, .83], [.012, .9], [.04, .95], [.09, .98], [.16, 1], [.9, 1], [.965, .985], [.988, .965], [1, .93]];
SH.nvan = { H: 1945, gh: .9, wid: BOXW, cab: [.135, .272, 2, 2], dlo: [.185, .955], doors: [.205, .5, .8], slide: 1, wheel: 'disc', clad: 0, rl: 'tall', fl: 'round', sw: 80, hatch: 1, band: 1, beads: [470, 560, 650],
  top: [[0, 790], [.012, 900], [.05, 1000], [.135, 1085], [.272, 1795], [.33, 1900], [.45, 1940], [.6, 1945], [.9, 1938], [.975, 1905], [1, 1820]], belt: [[0, 780], [.05, 945], [.14, 1035], [.5, 1065], [1, 1070]] };
SH.nvane = { ...SH.nvan, H: 1950, band: 2, beads: [] };
SH.vitz = { H: 1485, gh: .77, cab: [.2, .385, .865, .962], dlo: [.255, .885], doors: [.265, .535, .765], wheel: 'five', clad: 0, rl: 'tall', fl: 'drop', sw: 165, mouth: 0, smile: 1, spoil: 2, kick: .5,
  wid: [[0, .74], [.012, .82], [.04, .905], [.09, .965], [.17, 1], [.84, 1], [.93, .965], [.975, .915], [1, .83]],
  top: [[0, 640], [.015, 735], [.06, 840], [.13, 920], [.2, 985], [.385, 1412], [.45, 1468], [.55, 1485], [.77, 1450], [.865, 1385], [.962, 1040], [.985, 985], [1, 890]],
  belt: [[0, 630], [.05, 790], [.14, 890], [.28, 935], [.6, 965], [.88, 1005], [.965, 990], [1, 880]] };
const shapeOf = cls => SH[cls] || SH.std;

// ---------- 断面 ----------
function makeShape(v, sh, q) {
  const kz = v.Ht / sh.H, top = curve(sh.top), belt = curve(sh.belt), wid = curve(sh.wid || WID), x0 = -v.fo, ra = v.tr + (sh.race ? 26 : 34), gc = v.gc;
  const bot = curve(sh.race ? [[0, 20], [.05, 15], [.94, 40], [1, 150]] : [[0, 95], [.05, 45], [.12, 40], [.9, 55], [1, 150]]);
  const W = v.Wd / 2, X = s => x0 + s * v.OL;
  const arches = [0, v.L];
  const at = s => {
    const x = X(s), zt = top(s) * kz, zb = Math.min(belt(s) * kz, zt - 8), w = W * wid(s), g = smo(60, 260, zt - zb), sill = gc + bot(s);
    let zl = sill, da = 1e9; for (const a of arches) { const dx = Math.abs(x - a); if (dx <= ra) zl = Math.max(zl, v.tr + Math.sqrt(Math.max(0, ra * ra - dx * dx))); da = Math.min(da, dx); }
    zl = Math.min(zl, zb - 45);
    const yr = lerp(w * .74, W * sh.gh * lerp(.985, 1, smo(.2, .6, s)), g), zr = zt - lerp(Math.min(18, (zt - zb) * .4), 62 * kz, g), ys = w * lerp(.945, .955, g);
    return { s, x, zt, zb, w, g, sill, zl, yr, zr, ys };
  };
  // 側面の張り出し（高さ z だけで決める。ホイールアーチで裾が上がっても面は変わらない）
  const side = (r, z) => {
    const h = clamp((z - r.sill) / (r.zb - r.sill), 0, 1), cr = sh.crisp ? 1.5 : 1;
    let y = r.w * (h < .56 ? 1 - .055 * ((.56 - h) / .56) ** 2.2 : 1 - .05 * ((h - .56) / .44) ** 2.4);
    const mid = smo(.2, .3, r.s) * (1 - smo(.7, .8, r.s));
    y -= mid * cr * 13 * Math.exp(-(((h - .33) / .15) ** 2));             // ドア下のくぼみ
    y += cr * 5 * Math.exp(-(((h - .72) / .05) ** 2)) * smo(.1, .2, r.s);  // 肩の折れ線
    for (const a of arches) { const d = Math.hypot(r.x - a, z - v.tr); if (d < ra + 160) y += (sh.race ? 22 : 11) * Math.exp(-(((d - ra) / 62) ** 2)); }  // フェンダーの張り
    return Math.min(y, W + 4);
  };
  return { v, sh, kz, at, side, X, W, ra, x0, arches, q };
}
// 角を丸めた折れ線（角ごとに決まった点数）
function fillet(a, p, b, r, n, out) {
  const d1 = Math.hypot(a[0] - p[0], a[1] - p[1]), d2 = Math.hypot(b[0] - p[0], b[1] - p[1]), r1 = Math.min(r, d1 * .45), r2 = Math.min(r, d2 * .45);
  const s = [p[0] + (a[0] - p[0]) * r1 / d1, p[1] + (a[1] - p[1]) * r1 / d1], e = [p[0] + (b[0] - p[0]) * r2 / d2, p[1] + (b[1] - p[1]) * r2 / d2];
  for (let i = 0; i <= n; i++) { const t = i / n, u = 1 - t; out.push([u * u * s[0] + 2 * u * t * p[0] + t * t * e[0], u * u * s[1] + 2 * u * t * p[1] + t * t * e[1]]); }
}
// 右半分の断面：屋根の中心 → 屋根の角 → 肩 → 裾。どの断面も同じ点数。iC, iD は上面／窓／側面の境目
const NA = 9, NF = 6, NW = 6, NB = 18;
function section(S, r) {
  const o = [], A = [0, r.zt], C = [r.yr, r.zr], D = [r.ys, r.zb], roof = t => [r.yr * t, r.zt - (r.zt - r.zr) * t ** 2.3];
  const f = lerp(50, 95, r.g), pre = roof(1 - Math.min(.3, f / Math.max(r.yr, 1)));
  const c = []; fillet(pre, C, D, f, NF, c);
  const t1 = c[0][0] / r.yr; for (let i = 0; i < NA; i++) o.push(roof(t1 * i / NA));
  const iC = o.length + (NF >> 1); o.push(...c);
  const E = [S.side(r, r.zb - 60), r.zb - 60], dd = []; fillet(C, D, E, lerp(34, 26, r.g), NF, dd);
  const a = c.at(-1), b = dd[0]; for (let i = 1; i < NW; i++) { const t = i / NW; o.push([lerp(a[0], b[0], t) + 9 * r.g * Math.sin(Math.PI * t), lerp(a[1], b[1], t)]); }
  const iD = o.length + (NF >> 1); o.push(...dd);
  const z0 = dd.at(-1)[1], y0 = dd.at(-1)[0], s0 = S.side(r, z0);
  for (let i = 1; i <= NB; i++) { const z = lerp(z0, r.zl, i / NB); o.push([S.side(r, z) + (y0 - s0) * (1 - smo(0, 70, z0 - z)), z]); }
  return { P: o, iC, iD };
}
// 前後の端の丸み：端に近い点を、横にいくほど・上下に離れるほど内側へずらす
function warp(S) {
  const { v, sh, ra, x0 } = S, x1 = x0 + v.OL, Lf = Math.max(150, v.fo - ra - 15), Lr = Math.max(60, v.OL - v.fo - v.L - ra - 15);
  const sf = Math.min(sh.sw, Lf * .4), sr = Math.min(sh.sw * .7, Lr * .4), f0 = S.at(0), r0 = S.at(1), wf = f0.w, wr = r0.w;
  const bow = (r, z, k, kt) => { const zn = lerp(r.sill, r.zt, .42), up = Math.max(0, (z - zn) / (r.zt - zn)), dn = Math.max(0, (zn - z) / (zn - r.sill)); return kt * up ** 2 + k * dn ** 2; };
  const tk = sh.hatch ? 95 : 45;
  return (x, y, z) => {
    if (x < x0 + Lf) { const d = (1 - (x - x0) / Lf) ** 2; return x + d * (sf * Math.min(1.25, Math.abs(y) / wf) ** 2.6 + Math.min(Lf * .12, bow(f0, z, 22, 40))); }
    if (x > x1 - Lr) { const d = (1 - (x1 - x) / Lr) ** 2; return x - d * (sr * Math.min(1.25, Math.abs(y) / wr) ** 2.8 + Math.min(Lr * (sh.hatch ? .4 : .2), bow(r0, z, 55, tk))); }
    return x;
  };
}
function stations(S, n) {
  const { v, ra, x0 } = S, L = v.OL, xs = new Set();
  for (let i = 0; i <= n; i++) xs.add(x0 + L * i / n);
  for (const e of [3, 8, 16, 28, 44, 66, 95]) { xs.add(x0 + e); xs.add(x0 + L - e); }
  const k = Math.round(n / 5); for (const a of S.arches) { for (let i = 0; i <= k; i++) xs.add(a - ra * Math.cos(Math.PI * i / k)); xs.add(a - ra - .6); xs.add(a + ra + .6); }
  for (const c of S.sh.cab) if (c < 1) xs.add(x0 + c * L);
  const a = [...xs].filter(x => x >= x0 && x <= x0 + L).sort((p, q) => p - q), o = [a[0]];
  for (const x of a) if (x - o.at(-1) > .4) o.push(x); o[o.length - 1] = x0 + L; return o;
}

// ---------- 絵（色・粗さ・発光） ----------
const css = c => '#' + new THREE.Color(c).getHexString();
function pad(w, h, base, rough, metal, glow) {
  const mk = f => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = f; x.fillRect(0, 0, w, h); return x; };
  const orm = (r, k) => `rgb(255,${Math.round(r * 255)},${Math.round(k * 255)})`;
  const L = { c: mk(base), o: mk(orm(rough, metal)), e: glow ? mk('#000') : null, w, h };
  // 同じ形を色・粗さ・発光に描く。path(ctx) は px 座標
  L.fill = (path, col, r, k, em) => { for (const [x, f] of [[L.c, col], [L.o, orm(r, k)], [L.e, em || '#000']]) if (x) { x.beginPath(); path(x); x.fillStyle = f; x.fill(); } };
  L.line = (path, col, lw, a = 1) => { const x = L.c; x.save(); x.globalAlpha = a; x.beginPath(); path(x); x.strokeStyle = col; x.lineWidth = lw; x.lineCap = x.lineJoin = 'round'; x.stroke(); x.restore(); };
  L.tex = () => { const T = (x, srgb) => { const t = new THREE.CanvasTexture(x.canvas); t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
    return { map: T(L.c, 1), roughnessMap: T(L.o), metalnessMap: null, emissiveMap: L.e ? T(L.e, 1) : null }; };
  return L;
}
const poly = P => x => { P.forEach((p, i) => i ? x.lineTo(...p) : x.moveTo(...p)); x.closePath(); };
const open = P => x => P.forEach((p, i) => i ? x.lineTo(...p) : x.moveTo(...p));
const GL = '#07090c', TRIM = '#0c0d0f', LAMP = '#dfe6ea';

function paintAll(S, paint, hi) {
  const { v, sh, kz, at, X, W, ra, x0 } = S, base = css(paint), K = hi ? 1 : .5, OL = v.OL, Z = v.Ht * 1.03, R = .42, MT = sh.race ? 0 : .3;
  const seam = 'rgba(0,0,0,.9)', soft = 'rgba(0,0,0,.35)';
  const sx = 2048 * K, sz = 768 * K, side = pad(sx, sz, base, R, MT, 1), PX = (x, z) => [(x - x0) / OL * sx, (1 - z / Z) * sz], mm = sx / OL;
  const S1 = s => at(s), N = 60, seq = (a, b, f) => Array.from({ length: N + 1 }, (_, i) => f(lerp(a, b, i / N)));
  const lampF = LAMPF(S), lampR = LAMPR(S);
  // 裾の黒（樹脂）とアーチの縁
  if (sh.clad) { const c = css(sh.cladc || 0x1a1b1d), hgt = sh.clad === 2 ? 60 : 95;
    side.fill(poly([...seq(0, 1, s => PX(X(s), at(s).sill + hgt)), PX(X(1), 0), PX(X(0), 0)]), c, .7, 0);
    for (const a of S.arches) side.fill(x => { const [cx, cy] = PX(a, v.tr); x.ellipse(cx, cy, (ra + 48) * mm, (ra + 48) / Z * sz, 0, 0, 7); }, c, .7, 0);
    if (sh.lip) side.fill(poly([...seq(0, 1, s => PX(X(s), at(s).sill + 34)), ...seq(1, 0, s => PX(X(s), at(s).sill + 16))]), css(sh.lip), .45, 0);
  } else side.fill(poly([...seq(0, 1, s => PX(X(s), at(s).sill + (sh.race ? 30 : 42))), PX(X(1), 0), PX(X(0), 0)]), TRIM, .65, 0);
  // 横窓
  const [d0, d1] = sh.dlo, kick = sh.hatch ? 0 : (sh.kick ?? .62), lo = s => { const r = at(s), t = smo(d1 - .085, d1 + .004, s); return r.zb + 14 + kick * t * t * Math.max(0, r.zr - r.zb); }, up = s => { const r = at(s); return r.zr - 30 * kz; };
  const win = (a, b, i, col, rr) => { const P = []; for (let k = 0; k <= N; k++) { const s = lerp(a, b, k / N); if (up(s) - i > lo(s) + i) P.push(s); } if (P.length < 2) return; side.fill(poly([...P.map(s => PX(X(s), up(s) - i)), ...P.reverse().map(s => PX(X(s), lo(s) + i))]), col, rr, 0); };
  if (sh.two) side.fill(poly([...seq(sh.cab[0], 1, s => PX(X(s), at(s).zb + 10)), PX(X(1), Z), PX(X(sh.cab[0]), Z)]), css(sh.two), .4, .3);
  win(d0 - .03, d1, sh.chrome ? -10 : -4, sh.chrome ? '#b9bdc0' : TRIM, sh.chrome ? .2 : .5); win(d0 - .03, d1, sh.chrome ? 2 : 8, TRIM, .45);
  const ds = sh.doors, cuts = [d0 - .03, ...ds.slice(1).filter(s => s < d1 - .03), d1];
  for (let i = 0; i < cuts.length - 1; i++) win(cuts[i] + (i ? .0085 : 0), cuts[i + 1] - (i < cuts.length - 2 ? .0085 : .006), 18, GL, .05);
  // ドアの合わせ目・取っ手・裾の影
  const sh2 = side.c.createLinearGradient(0, PX(0, v.gc + 330)[1], 0, PX(0, v.gc + 40)[1]); sh2.addColorStop(0, 'rgba(0,0,0,0)'); sh2.addColorStop(1, 'rgba(0,0,0,.28)'); side.c.fillStyle = sh2; side.c.fillRect(0, PX(0, v.gc + 330)[1], sx, sz);
  const cut = P => { side.line(open(P), soft, 9 * mm); side.line(open(P), seam, 4.2 * mm); };
  ds.forEach((s, i) => { const last = i === ds.length - 1, r = at(s), xa = X(s), near = S.arches.find(a => Math.abs(xa - a) < ra + 60 && xa < a), zs = r.sill + 62;
    const P = [PX(xa + (i ? 0 : 6), r.zb + (i && s < d1 ? 10 : -8))];
    if (last && near !== undefined || last && v.L - ra - 30 < xa) { const xb = v.L - ra - 58; P.push(PX(xa, v.tr + ra * .98)); for (let k = 1; k <= 8; k++) { const t = k / 8; P.push(PX(lerp(xa, xb, Math.sin(t * 1.57)), lerp(v.tr + ra * .98, v.tr + 60, t))); } P.push(PX(xb, zs)); }
    else P.push(PX(xa - (i ? 0 : 8), (r.zb + zs) / 2), PX(xa, zs));
    cut(P); });
  cut([PX(X(ds[0]), at(ds[0]).sill + 62), PX(Math.min(X(ds.at(-1)), v.L - ra - 58), at(.6).sill + 62)]);
  for (let i = 1; i < ds.length; i++) { const xh = X(ds[i]) - 235, zh = at(ds[i]).zb - (sh.race ? 60 : 92), [px, py] = PX(xh, zh), rr = x => x.roundRect(px, py, 175 * mm, 24 / Z * sz, 6 * K);
    side.line(rr, soft, 5 * mm); side.c.fillStyle = 'rgba(0,0,0,.16)'; side.c.beginPath(); rr(side.c); side.c.fill(); }
  for (const z of sh.beads || []) { const P = [PX(ra + 90, z), PX(X(sh.doors.at(-1)) - 20, z)]; side.line(open(P), 'rgba(0,0,0,.3)', 7 * mm); side.line(open(P.map(([a, b]) => [a, b + 6 * mm])), 'rgba(255,255,255,.5)', 5 * mm); }
  if (sh.slide) cut([PX(X(ds[1]), 720 * kz), PX(X(.955), 720 * kz)]);
  // 前フェンダーとバンパーの境目
  { const s = Math.max(.02, (v.fo - ra) / OL * .55); cut([PX(X(s), lampF ? lampF.z2[0] - 8 : at(s).zb - 120), PX(v.L * 0 - ra - 4, v.tr + 80)]); cut([PX(v.L + ra + 6, v.tr + 90), PX(X(.985), at(.97).zb - 210)]); }
  // 充電口・側方の開口
  if (v.pt !== 'ice' && !sh.race && sh.band !== 2) { const [px, py] = PX(v.L + ra * .25, at(.9).zb - 115); side.line(x => x.roundRect(px, py, 150 * mm, 120 / Z * sz, 14 * K), seam, 3 * mm, .8); }
  if (sh.race || cls86(sh)) side.fill(poly([PX(ra + 45, v.tr + 170), PX(ra + 185, v.tr + 190), PX(ra + 120, v.tr + 40), PX(ra + 45, v.tr + 20)]), TRIM, .6, 0);
  if (sh.race) { side.fill(poly([PX(X(.33), 610), PX(X(.8), 760), PX(X(.8), 700), PX(X(.33), 480)]), '#15171a', .4, 0); side.fill(x => { const [cx, cy] = PX(X(.47), 560); x.ellipse(cx, cy, 170 * mm, 170 / Z * sz, 0, 0, 7); }, '#f4f4f2', .45, 0);
    side.c.fillStyle = '#111'; side.c.font = `700 ${230 * mm}px "Space Grotesk",Arial,sans-serif`; side.c.textAlign = 'center'; side.c.textBaseline = 'middle'; }

  // 灯火（横に回り込む部分）
  const lampSide = (L, x) => { const P = [PX(X(L.back ? 1 : 0), L.z1[0]), PX(x, L.z2[0]), PX(x, L.z2[1]), PX(X(L.back ? 1 : 0), L.z1[1])]; side.fill(poly(P), L.back ? '#5a0a10' : '#23272b', .08, .1, L.back ? '#7a0a10' : '#30363a'); if (!L.back) side.line(open([P[0], P[1]].map(([a, b]) => [a, b - 6 * K])), LAMP, 7 * K); };
  if (lampF) lampSide(lampF, X(0) + lampF.xl); if (lampR) lampSide(lampR, X(1) - lampR.xl);

  // 上面：u＝前後、v＝中心からの距離（左右共通）
  const tx = 2048 * K, ty = 512 * K, topL = pad(tx, ty, base, R, MT, 0), PT = (x, y) => [(x - x0) / OL * tx, y / (W * 1.04) * ty], mt = tx / OL, [c0, c1, c2, c3] = sh.cab;
  if (sh.two) topL.fill(poly([PT(X(c0), 0), PT(X(1), 0), PT(X(1), W * 1.1), PT(X(c0), W * 1.1)]), css(sh.two), .4, .3);
  const glassT = (a, b, ins, col, rr) => topL.fill(poly([PT(X(a), 0), ...seq(a, b, s => PT(X(s), Math.max(0, at(s).yr + (at(s).g < .9 ? 30 : 0) - ins))), PT(X(b), 0)]), col, rr, 0);
  glassT(c0 - .012, c1, 34, TRIM, .5); glassT(c0 + .006, c1 - .004, 62, GL, .04);
  if (c2 < 1) { glassT(c2, c3 + .004, 40, TRIM, .5); glassT(c2 + .006, c3 - .004, 74, GL, .04); }
  if (sh.smooth || /** ガラス屋根 */ sh.fl === 'pixel') glassT(c1 + .012, Math.min(c2, .9) - .012, 70, '#0b0d10', .05);
  const cutT = P => { topL.line(open(P), soft, 9 * mt); topL.line(open(P), seam, 4.2 * mt); };
  { const a = sh.race ? .05 : .035; cutT(seq(a, c0 - .02, s => PT(X(s), Math.min(at(s).yr, at(s).w * .74) + 6))); cutT([PT(X(a), 0), PT(X(a), at(a).w * .74)]); }
  if (c3 < .93) { cutT([PT(X(c3 + .012), 0), PT(X(c3 + .012), at(c3).yr * .98), ...seq(c3 + .02, .985, s => PT(X(s), at(s).w * .8))]); }
  if (sh.race) { for (const a of [.1, .125, .15]) topL.fill(poly([PT(X(a), 120), PT(X(a + .015), 120), PT(X(a + .015), W * .5), PT(X(a), W * .5)]), TRIM, .7, 0);
    topL.fill(poly([PT(X(.02), 0), PT(X(c0 - .02), 0), PT(X(c0 - .02), 150), PT(X(.02), 150)]), '#15171a', .4, 0); topL.fill(poly([PT(X(c1 + .01), 0), PT(X(c2 - .01), 0), PT(X(c2 - .01), 150), PT(X(c1 + .01), 150)]), '#15171a', .4, 0); }

  // 前と後ろ：横 y、縦 z
  const fz = 1024 * K, F = pad(fz, fz / 2, base, R, MT, 1), B = pad(fz, fz / 2, base, R, MT, 1), f0 = at(0), b0 = at(1);
  const PF = r => (y, z) => [(y / (r.w * 1.12) * .5 + .5) * fz, (1 - (z - r.sill + 20) / (r.zt - r.sill + 60)) * fz / 2], pf = PF(f0), pb = PF(b0), both = f => { f(1); f(-1); };
  { const H = f0.zt - f0.sill, zq = t => f0.sill + H * t, w = f0.w; const quad = (L, p, a, col, r, k, e) => L.fill(poly(a.map(q => p(...q))), col, r, k, e);
    if (sh.mouth) { quad(F, pf, [[-w * .62, zq(.12)], [w * .62, zq(.12)], [w * .5, zq(.52)], [-w * .5, zq(.52)]], '#090a0b', .75, 0); both(g => quad(F, pf, [[g * w * .72, zq(.14)], [g * w * .97, zq(.16)], [g * w * .97, zq(.42)], [g * w * .8, zq(.42)]], '#090a0b', .75, 0)); for (let i = 1; i < 6; i++) F.line(open([pf(-w * .56, zq(.12 + i * .065)), pf(w * .56, zq(.12 + i * .065))]), '#26292c', 3 * K); }
    else if (sh.grille) { quad(F, pf, [[-w * .4, zq(.42)], [w * .4, zq(.42)], [w * .47, zq(.86)], [-w * .47, zq(.86)]], '#b9bdc0', .2, .9); quad(F, pf, [[-w * .38, zq(.44)], [w * .38, zq(.44)], [w * .45, zq(.84)], [-w * .45, zq(.84)]], '#0a0b0c', .5, 0); for (let i = 1; i < 14; i++) F.line(open([pf(w * (-.4 + i * .058), zq(.45)), pf(w * (-.45 + i * .065), zq(.83))]), '#5c6165', 2.5 * K); quad(F, pf, [[-w * .85, zq(.08)], [w * .85, zq(.08)], [w * .7, zq(.28)], [-w * .7, zq(.28)]], '#0a0b0c', .7, 0); }
    else { quad(F, pf, [[-w * .66, zq(.07)], [w * .66, zq(.07)], [w * .56, zq(.3)], [-w * .56, zq(.3)]], '#0b0c0d', .75, 0); if (sh.clad) quad(F, pf, [[-w * 1.2, zq(-.1)], [w * 1.2, zq(-.1)], [w * 1.2, zq(.07)], [-w * 1.2, zq(.07)]], css(sh.cladc || 0x1a1b1d), .7, 0); if (sh.fl === 'pixel') quad(F, pf, [[-w * .97, zq(.62)], [w * .97, zq(.62)], [w * .95, zq(.86)], [-w * .95, zq(.86)]], '#0b0c0e', .25, 0); }
    if (sh.band && lampF) { const a = lampF.z0[0] - 6, b = lampF.z0[1] + 6; quad(F, pf, [[-lampF.y0 - 20, a], [lampF.y0 + 20, a], [lampF.y0 + 20, b], [-lampF.y0 - 20, b]], '#17191b', .5, 0); if (sh.band === 1) for (let i = 1; i < 5; i++) F.line(open([pf(-lampF.y0, lerp(a, b, i / 5)), pf(lampF.y0, lerp(a, b, i / 5))]), '#3a3e42', 3 * K);
      else for (const g of [-1, 1]) F.line(x => { const [px, py] = pf(g * 130 - 95, b - 14), [qx, qy] = pf(g * 130 + 95, a + 14); x.roundRect(px, py, qx - px, qy - py, 8 * K); }, '#4a4f53', 3 * K); }   // 2＝正面に充電口のふた
    if (sh.smile) { quad(F, pf, [[-w * .36, zq(.6)], [w * .36, zq(.6)], [w * .3, zq(.72)], [-w * .3, zq(.72)]], '#0a0b0c', .6, 0); F.line(open([pf(-w * .36, zq(.6)), pf(w * .36, zq(.6))]), '#9ba0a4', 4 * K); }
    if (sh.lip) quad(F, pf, [[-w * 1.1, zq(.0)], [w * 1.1, zq(.0)], [w * 1.1, zq(.035)], [-w * 1.1, zq(.035)]], css(sh.lip), .45, 0);
    if (lampF) both(g => { const L = lampF, P = [[L.y0, L.z0[0]], [w * 1.13, L.z1[0]], [w * 1.13, L.z1[1]], [L.y0, L.z0[1]]].map(([y, z]) => [g * y, z]); quad(F, pf, P, '#23272b', .08, .1, '#30363a');
      if (sh.fl === 'pixel') for (const i of [0, 1]) quad(F, pf, [[g * (L.y0 + 60 + i * 120), L.z0[0] + 14], [g * (L.y0 + 150 + i * 120), L.z0[0] + 14], [g * (L.y0 + 150 + i * 120), L.z0[1] - 14], [g * (L.y0 + 60 + i * 120), L.z0[1] - 14]], LAMP, .1, 0, '#fff');
      else if (sh.fl === 'round') F.fill(x => { const [cx, cy] = pf(g * (L.y0 + w) / 2, (L.z0[0] + L.z1[1]) / 2); x.arc(cx, cy, 30 * K, 0, 7); }, LAMP, .1, 0, '#fff');
      else { F.line(open([pf(g * L.y0, L.z0[1] - 8), pf(g * w * 1.13, L.z1[1] - 8)]), LAMP, 6 * K); F.e.strokeStyle = '#fff'; F.e.lineWidth = 6 * K; F.e.beginPath(); open([pf(g * L.y0, L.z0[1] - 8), pf(g * w * 1.13, L.z1[1] - 8)])(F.e); F.e.stroke();
        for (const t of [.35, .62]) F.fill(x => { const [cx, cy] = pf(g * lerp(L.y0, w, t), lerp((L.z0[0] + L.z0[1]) / 2, (L.z1[0] + L.z1[1]) / 2, t) - 4); x.arc(cx, cy, 13 * K, 0, 7); }, '#c9d3d8', .05, 0, '#cfd8dc'); } });
    if (!sh.race) quad(F, pf, [[-165, zq(.24)], [165, zq(.24)], [165, zq(.24) + 100], [-165, zq(.24) + 100]], '#e9e9e4', .5, 0); }
  { const H = b0.zt - b0.sill, zq = t => b0.sill + H * t, w = b0.w, quad = (a, col, r, k, e) => B.fill(poly(a.map(q => pb(...q))), col, r, k, e);
    quad([[-w * 1.2, zq(-.1)], [w * 1.2, zq(-.1)], [w * (sh.clad ? 1.2 : .8), zq(sh.hatch ? .1 : .2)], [-w * (sh.clad ? 1.2 : .8), zq(sh.hatch ? .1 : .2)]], css(sh.cladc || 0x141517), .7, 0);
    if (sh.lip) quad([[-w * 1.1, zq(.1)], [w * 1.1, zq(.1)], [w * 1.1, zq(.13)], [-w * 1.1, zq(.13)]], css(sh.lip), .45, 0);
    if (sh.hatch) { const yb = b0.zb + 30; if (sh.two) quad([[-w * 1.2, yb - 20], [w * 1.2, yb - 20], [w * 1.2, zq(1.2)], [-w * 1.2, zq(1.2)]], css(sh.two), .4, .3); quad([[-w * .84, yb], [w * .84, yb], [b0.yr * .93, b0.zt - 95], [-b0.yr * .93, b0.zt - 95]], TRIM, .5, 0); quad([[-w * .8, yb + 16], [w * .8, yb + 16], [b0.yr * .88, b0.zt - 112], [-b0.yr * .88, b0.zt - 112]], GL, .05, 0); }
    if (lampR) both(g => { const L = lampR, P = [[L.y0, L.z0[0]], [w * 1.13, L.z1[0]], [w * 1.13, L.z1[1]], [L.y0, L.z0[1]]].map(([y, z]) => [g * y, z]); quad(P, '#4a080d', .08, .1, '#5a060b');
      if (sh.rl === 'pixel') for (let i = 0; i < 8; i++) for (const j of [0, 1]) { const y = L.y0 + 20 + i * (w - L.y0) / 8, zz = L.z0[0] + 12 + j * 34; quad([[g * y, zz], [g * (y + 42), zz], [g * (y + 42), zz + 22], [g * y, zz + 22]], '#ff3038', .1, 0, '#ff2028'); }
      else { const P2 = [pb(g * (L.y0 + 10), (L.z0[0] + L.z0[1]) / 2), pb(g * w * 1.13, (L.z1[0] + L.z1[1]) / 2)]; for (const [x, c] of [[B.c, '#ff3038'], [B.e, '#ff1820']]) { x.strokeStyle = c; x.lineWidth = (sh.rl === 'tall' ? 22 : 9) * K; x.beginPath(); open(P2)(x); x.stroke(); } } });
    const zp = sh.hatch ? .22 : .34; if (!sh.race) { quad([[-215, zq(zp) - 12], [215, zq(zp) - 12], [215, zq(zp) + 125], [-215, zq(zp) + 125]], 'rgba(0,0,0,.3)', .5, 0); quad([[-165, zq(zp)], [165, zq(zp)], [165, zq(zp) + 100], [-165, zq(zp) + 100]], '#e9e9e4', .5, 0); }
    const c = open([pb(-w * .96, zq(sh.hatch ? .17 : .3)), pb(w * .96, zq(sh.hatch ? .17 : .3))]); B.line(c, soft, 6 * K); B.line(c, seam, 2.6 * K); }
  return { side: side.tex(), top: topL.tex(), front: F.tex(), rear: B.tex(), Z, uvF: pf, uvB: pb, fz };
}
const cls86 = sh => sh.mouth && !sh.race;
// ライトの位置は肩の線から下げて決める（z1＝角、z2＝横に回り込んだ先、いずれも [下, 上]）
function LAMPF(S) {
  const k = S.sh.fl, f = S.at(0), w = f.w, [y0, h0, h1, h2, xl, dn, d0] = { slim: [.5, 46, 62, 26, 230, 34, 12], pixel: [.42, 74, 74, 60, 110, 40, 0], round: [.54, 118, 124, 60, 160, 36, 8], sedan: [.55, 70, 92, 34, 250, 34, 14], tear: [.55, 50, 84, 22, 250, 32, 22], sport: [.55, 52, 92, 22, 270, 32, 24], drop: [.5, 92, 128, 40, 330, 26, 22] }[k];
  const b1 = f.zb - dn, b2 = S.at(xl / S.v.OL).zb - dn - 12; return { y0: w * y0, z0: [b1 - d0 - h0, b1 - d0], z1: [b1 - h1, b1], z2: [b2 - h2, b2], xl };
}
function LAMPR(S) {
  const f = S.at(1), w = f.w, b = f.zb; if (S.sh.rl === 'tall') return { back: 1, y0: w * .84, z0: [b - 230, b - 40], z1: [b - 230, b - 40], z2: [b - 210, b - 50], xl: 60 };
  const [y0, h0, h1, h2, xl, dn] = { bar: [.02, 46, 72, 40, 170, 36], pixel: [.2, 92, 92, 80, 90, 40], c: [.48, 78, 104, 40, 200, 34] }[S.sh.rl];
  const b1 = b - dn, b2 = S.at(1 - xl / S.v.OL).zb - dn - 14; return { back: 1, y0: w * y0, z0: [b1 - h0 - 6, b1 - 6], z1: [b1 - h1, b1], z2: [b2 - h2, b2], xl };
}

// ---------- 組み立て ----------
function geo(pos, uv, idx) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g; }
function buildSkin(S, T, n) {
  const { v, x0, W } = S, wp = warp(S), xs = stations(S, n), secs = xs.map(x => { const r = S.at((x - x0) / v.OL); return { r, ...section(S, r) }; }), M = secs[0].P.length, iD = secs[0].iD, iC = secs[0].iC;
  // まず1枚の面として法線を求め、絵の向きごとに分ける
  const pos = [], rx = [], grid = [-1, 1].map(sg => secs.map((q, i) => q.P.map(([y, z]) => { pos.push(m(wp(xs[i], y, z)), m(z), -m(sg * y)); rx.push(xs[i]); return pos.length / 3 - 1; })));
  for (let i = 0; i < xs.length; i++) grid[1][i][0] = grid[0][i][0];
  const quads = { side: [], top: [], front: [], rear: [] };
  grid.forEach((G, k) => { for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < M - 1; j++) { const a = G[i][j], b = G[i][j + 1], c = G[i + 1][j], d = G[i + 1][j + 1];
    const top = j < iC || (j < iD && Math.min(secs[i].r.g, secs[i + 1].r.g) < .25); quads[top ? 'top' : 'side'].push(...(k ? [a, c, b, b, c, d] : [a, b, c, b, d, c])); } });
  // 前後の面：左右の同じ高さの点を横に結ぶ
  const NL = 28; for (const [e, key] of [[0, 'front'], [xs.length - 1, 'rear']]) {
    const rows = []; for (let j = 0; j < M; j++) { const [y, z] = secs[e].P[j]; if (!j) { rows.push(Array(NL + 1).fill(grid[0][e][0])); continue; } const row = [grid[0][e][j]]; for (let k = 1; k < NL; k++) { const yy = -y + 2 * y * k / NL; pos.push(m(wp(xs[e], yy, z)), m(z), -m(yy)); rx.push(xs[e]); row.push(pos.length / 3 - 1); } row.push(grid[1][e][j]); rows.push(row); }
    for (let j = 0; j < M - 1; j++) for (let k = 0; k < NL; k++) { const a = rows[j][k], b = rows[j][k + 1], c = rows[j + 1][k], d = rows[j + 1][k + 1]; quads[key].push(...(e ? [a, c, b, b, c, d] : [a, b, c, b, d, c])); } }
  const all = geo(pos, new Array(pos.length / 3 * 2).fill(0), Object.values(quads).flat()); all.computeVertexNormals(); const nor = all.attributes.normal.array, out = {};
  const uvOf = { side: (x, y, z) => [(x - x0) / v.OL, z / T.Z], top: (x, y) => [(x - x0) / v.OL, 1 - Math.abs(y) / (W * 1.04)], front: (x, y, z) => { const p = T.uvF(y, z); return [p[0] / T.fz, 1 - p[1] / (T.fz / 2)]; }, rear: (x, y, z) => { const p = T.uvB(y, z); return [p[0] / T.fz, 1 - p[1] / (T.fz / 2)]; } };
  for (const key in quads) { const map = new Map(), P = [], U = [], Nn = [], I = []; for (const q of quads[key]) { let k = map.get(q); if (k === undefined) { k = map.size; map.set(q, k); const x = rx[q], z = pos[q * 3 + 1] * 1000, y = -pos[q * 3 + 2] * 1000; P.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); Nn.push(nor[q * 3], nor[q * 3 + 1], nor[q * 3 + 2]);
      // 横と上の絵は、端を丸める前の x で貼る（丸めたあとの x だと、ライトの回り込みや合わせ目が最大 20 cm ずれて切れる。2026-12-23）
      U.push(...uvOf[key](x, y, z)); } I.push(k); } const g = geo(P, U, I); g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3)); out[key] = g; }
  return { g: out, wp };
}
const box = (x, y, z, l, w, h, rz = 0) => { const g = new THREE.BoxGeometry(m(l), m(h), m(w)); if (rz) g.rotateZ(rz); g.translate(m(x), m(z), -m(y)); return g; };
// 翼：断面を横に伸ばす
function wing(x, z, chord, span, th, ang) { const s = new THREE.Shape(), n = 14, P = []; for (let i = 0; i <= n; i++) { const t = i / n; P.push([t * chord, th * 1.8 * Math.sqrt(t) * (1 - t) - chord * .06 * Math.sin(Math.PI * t)]); } for (let i = n; i >= 0; i--) { const t = i / n; P.push([t * chord, -th * .9 * Math.sqrt(t) * (1 - t) - chord * .06 * Math.sin(Math.PI * t)]); }
  P.forEach(([a, b], i) => i ? s.lineTo(m(a), m(b)) : s.moveTo(m(a), m(b))); const g = new THREE.ExtrudeGeometry(s, { depth: m(span), bevelEnabled: false }); g.translate(0, 0, -m(span) / 2); g.rotateZ(ang); g.translate(m(x), m(z), 0); return g; }
const ell = (x, y, z, l, w, h, seg = 20) => { const g = new THREE.SphereGeometry(.5, seg, seg * .7 | 0); g.scale(m(l), m(h), m(w)); g.translate(m(x), m(z), -m(y)); return g; };
const tube = (P, r, seg = 40) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(P.map(([x, y, z]) => new THREE.Vector3(m(x), m(z), -m(y)))), seg, m(r), 10);

const cache = new Map();
/** 車体を作る。戻り値 { group, mats:[透ける材質], solidOnly:[ソリッド表示のときだけ出す物] } */
export function buildBody(cls, v, paint, hi = true) {
  const key = [cls, paint, hi, v.L, v.fo, v.OL, v.Wd, v.Ht, v.gc, v.tr, v.tw, v.T, v.pt].join();
  let C = cache.get(key);
  if (!C) { C = (cls === 'fe3' || cls === 'f2004') ? formula(v, paint, hi, cls === 'f2004') : road(cls, v, paint, hi); cache.set(key, C); if (cache.size > 4) { const k = cache.keys().next().value, o = cache.get(k); cache.delete(k); for (const p of o.parts) { p.g.dispose(); for (const t of Object.values(p.t || {})) t?.dispose?.(); } } }
  const group = new THREE.Group(), mats = [], solidOnly = [];
  for (const p of C.parts) {
    const o = { side: THREE.DoubleSide, transparent: true, ...p.m }, mat = hi && p.coat ? new THREE.MeshPhysicalMaterial({ ...o, clearcoat: 1, clearcoatRoughness: .04 }) : new THREE.MeshStandardMaterial(o);
    if (p.t) { mat.map = p.t.map; mat.roughnessMap = mat.metalnessMap = p.t.roughnessMap; mat.roughness = mat.metalness = 1; if (p.t.emissiveMap) { mat.emissiveMap = p.t.emissiveMap; mat.emissive.set(0xffffff); mat.emissiveIntensity = .8; } }
    mats.push(mat); const ms = new THREE.Mesh(p.g, mat); ms.userData.keep = true; ms.castShadow = true; ms.receiveShadow = true; if (p.solid) solidOnly.push(ms); group.add(ms);
  }
  return { group, mats, solidOnly };
}
const DARK = { color: 0x111214, roughness: .8, metalness: 0 };
function road(cls, v, paint, hi) {
  const sh = shapeOf(cls), S = makeShape(v, sh), T = paintAll(S, paint, hi), sk = buildSkin(S, T, hi ? 150 : 90), parts = [], { X, at, W, ra } = S, pm = { color: paint, roughness: .42, metalness: sh.race ? 0 : .3 };
  for (const k of ['side', 'top', 'front', 'rear']) parts.push({ g: sk.g[k], t: T[k], coat: 1, m: {} });
  const P = [], D = [];   // P 塗装色、D 黒
  // タイヤハウスの内側・床
  const inner = v.T / 2 - v.tw / 2 - 45, D2 = [];
  for (const a of S.arches) for (const g of [1, -1]) { const c = new THREE.CylinderGeometry(m(ra + 2), m(ra + 2), m(W - 28 - inner), 40, 1, true, 0, Math.PI); c.rotateX(Math.PI / 2); c.rotateZ(Math.PI / 2); c.translate(m(a), m(v.tr), -g * m((W - 28 + inner) / 2)); D2.push(c);
    const p = new THREE.CircleGeometry(m(ra + 2), 40, 0, Math.PI); p.translate(m(a), m(v.tr), -g * m(inner)); D2.push(p); }
  const zf = v.gc + 62, seg = [[-v.fo + 300, -ra, .7], [-ra, ra, inner / W], [ra, v.L - ra, .93], [v.L - ra, v.L + ra, inner / W], [v.L + ra, v.OL - v.fo - 260, .7]];
  for (const [a, b, w] of seg) D2.push(box((a + b) / 2, 0, zf, b - a, 2 * W * w, 40));
  parts.push({ g: mergeGeometries(D2.map(g => g.index ? g.toNonIndexed() : g)), m: DARK, solid: 1 });
  // ミラー
  const rm = at(sh.dlo[0] + .012); for (const g of [1, -1]) { const y = rm.ys + (sh.race ? 95 : 105), z = rm.zb + 62; P.push(ell(rm.x + 15, g * y, z, 130, 205, 125)); D.push(box(rm.x + 20, g * (rm.ys + 15), rm.zb + 22, 70, 100, 22)); D.push(ell(rm.x + 42, g * y, z, 92, 185, 106)); }
  // 屋根のアンテナ（ひれ）
  if (!sh.race && !sh.hatch) { const s = Math.min(sh.cab[2], .84) - .02, r = at(s); P.push(ell(r.x, 0, r.zt + 2, 150, 36, 74, 14)); }
  if (sh.hatch) { const r = at(.985); P.push(wing(r.x - 60, r.zt - 34, 130, r.yr * 1.55, 14, -.1)); }
  if (sh.spoil || cls === 'std' || cls === 'atto3') { const r = at(sh.cab[2] - .012); P.push(wing(r.x - 20, r.zt - 24, sh.spoil === 1 ? 230 : 170, r.yr * 1.42, 13, -.2)); if (sh.spoil === 1) D.push(wing(r.x + 150, r.zt - 92, 90, r.yr * 1.36, 9, -.1)); }
  if (sh.duck) { const r = at(.955); P.push(wing(r.x - 40, r.zt - 10, 135, r.yr * 1.9, 16, .13)); }
  if (sh.exh) for (const g of [1, -1]) { const r = at(1), c = new THREE.CylinderGeometry(m(48), m(48), m(150), 24, 1, true); c.rotateZ(Math.PI / 2); c.translate(m(r.x - 70), m(r.sill + 25), -g * m(W * (sh.race ? .2 : .6))); D.push(c); }
  if (sh.race) {
    const r = at(.95), wz = Math.min(v.Ht - 25, r.zt + 270); D.push(wing(r.x - 70, wz, 330, v.Wd * .9, 24, .13)); for (const g of [1, -1]) { D.push(box(r.x + 85, g * v.Wd * .45, wz - 20, 390, 10, 190)); D.push(tube([[r.x - 70, g * 330, r.zt - 40], [r.x - 60, g * 330, wz + 30], [r.x + 20, g * 330, wz + 45], [r.x + 60, g * 330, wz + 10]], 11)); }
    const wp = sk.wp, zs = v.gc + 12, f0 = at(0), rim = []; for (let k = -12; k <= 12; k++) { const y = f0.w * k / 12; rim.push([wp(-v.fo, y, f0.sill + 40) - 58, y * 1.05]); }
    { const xe = -ra - 20, we = at(.1).w * 1.0, sh3 = new THREE.Shape(); [[xe, -we], ...rim, [xe, we]].forEach(([x, y], i) => i ? sh3.lineTo(m(x), m(y)) : sh3.moveTo(m(x), m(y))); const g = new THREE.ExtrudeGeometry(sh3, { depth: .014, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, m(zs), 0); D.push(g); } for (const g of [1, -1]) { D.push(box((ra + v.L - ra) / 2, g * (W * .97), v.gc + 25, v.L - 2 * ra - 30, 90, 26)); for (const dz of [0, 95]) { const q = at(.055), z = 330 + dz, y = S.side(q, z); D.push(box(wp(q.x, y, z) + 40, g * (y + 12), z, 190, 95, 8, .22)); } for (const y of [.18, .4, .6]) D.push(box(r.x + 60, g * W * y, v.gc + 105, 420, 8, 130, .12)); }
    D.push(box(r.x + 60, 0, v.gc + 150, 420, W * 1.35, 10, .2));
  }
  parts.push({ g: mergeGeometries(P.map(g => g.index ? g.toNonIndexed() : g)), m: pm, coat: 1 }); parts.push({ g: mergeGeometries(D.map(g => g.index ? g.toNonIndexed() : g)), m: { ...DARK, roughness: .45 } });
  return { parts };
}
// フォーミュラ（車輪がむき出しの一人乗り）
function formula(v, paint, hi, f1 = false) {   // f1＝2004年ごろの F1（ハロなし・高い吸気口・細く絞った後ろ・3段の後ろ翼）
  const kz = v.Ht / (f1 ? 959 : 1023), Wh = [], x0 = -v.fo, OL = v.OL, X = s => x0 + s * OL, pm = { color: paint, roughness: .38, metalness: .15 }, CB = { color: 0x15171a, roughness: .4, metalness: .1 }, P = [], D = [], A = [], n = hi ? 120 : 70;
  // 筒の形：[s, 上, 下, 半幅]。角の丸い四角（スーパー楕円）
  const loft = (K, yo = 0, e = 2.8, seg = 40) => { const t = curve(K.map(k => [k[0], k[1]])), b = curve(K.map(k => [k[0], k[2]])), w = curve(K.map(k => [k[0], k[3]])), pos = [], uv = [], idx = [], s0 = K[0][0], s1 = K.at(-1)[0];
    for (let i = 0; i <= n; i++) { const s = lerp(s0, s1, i / n), zt = t(s) * kz, zb = b(s) * kz; for (let j = 0; j <= seg; j++) { const a = j / seg * 2 * Math.PI, c = Math.cos(a), d = Math.sin(a); pos.push(m(X(s)), m((zt + zb) / 2 + (zt - zb) / 2 * Math.sign(d) * Math.abs(d) ** (2 / e)), -m(yo + w(s) * Math.sign(c) * Math.abs(c) ** (2 / e))); uv.push(s, j / seg); } }
    for (let i = 0; i < n; i++) for (let j = 0; j < seg; j++) { const a = i * (seg + 1) + j, c = a + seg + 1; idx.push(a, a + 1, c, a + 1, c + 1, c); }
    for (const [i, f] of [[0, 1], [n, 0]]) { const q = pos.length / 3, s = i ? s1 : s0; pos.push(m(X(s)), m((t(s) + b(s)) / 2 * kz), -m(yo)); uv.push(0, 0); for (let j = 0; j < seg; j++) { const a = i * (seg + 1) + j; idx.push(...(f ? [q, a + 1, a] : [q, a, a + 1])); } }
    const g = geo(pos, uv, idx); g.computeVertexNormals(); return g; };
  if (!f1) {
  P.push(loft([[.012, 215, 130, 60], [.05, 285, 135, 105], [.16, 440, 130, 165], [.26, 560, 110, 235], [.33, 610, 100, 300], [.385, 590, 95, 340]], 0));      // 鼻〜前隔壁
  P.push(loft([[.375, 600, 95, 338], [.42, 585, 90, 360], [.5, 590, 90, 360], [.56, 640, 90, 330], [.66, 600, 95, 260], [.8, 470, 105, 185], [.9, 390, 130, 130]], 0));   // 座席〜後ろ
  P.push(loft([[.525, 860, 560, 90], [.545, 985, 560, 125], [.6, 930, 540, 125], [.7, 760, 470, 85], [.84, 520, 380, 40]], 0, 2.4));   // 頭の後ろの吸気口〜背
  for (const g of [1, -1]) P.push(loft([[.4, 420, 110, 60], [.43, 470, 85, 165], [.52, 480, 80, 185], [.64, 420, 80, 170], [.74, 300, 85, 90], [.79, 210, 90, 30]], g * 480, 3.4));   // 横の張り出し
  { const f = new THREE.Shape(); [[.6, 900], [.7, 830], [.86, 700], [.87, 430], [.7, 560], [.6, 700]].forEach(([s, z], i) => i ? f.lineTo(m(X(s)), m(z * kz)) : f.moveTo(m(X(s)), m(z * kz))); const g = new THREE.ExtrudeGeometry(f, { depth: .012, bevelEnabled: false }); g.translate(0, 0, -.006); P.push(g); }
  } else {
    P.push(loft([[.005, 250, 165, 55], [.04, 300, 160, 95], [.14, 430, 175, 150], [.25, 545, 165, 205], [.33, 610, 130, 265], [.4, 610, 90, 320]], 0, 2.6));   // 低く長い鼻〜前隔壁
    P.push(loft([[.39, 612, 80, 318], [.44, 600, 75, 335], [.52, 605, 75, 330], [.58, 640, 75, 300], [.68, 560, 85, 215], [.8, 430, 95, 135], [.93, 340, 120, 85]], 0));   // 座席〜細い後ろ
    P.push(loft([[.525, 850, 600, 95], [.54, 955, 590, 118], [.575, 950, 560, 122], [.64, 860, 520, 105], [.74, 690, 440, 72], [.86, 470, 360, 38]], 0, 2.3));   // 高い吸気口〜背
    D.push(ell(X(.527), 0, 865 * kz, 60, 165, 120));
    for (const g of [1, -1]) {
      P.push(loft([[.41, 470, 130, 90], [.435, 520, 95, 195], [.52, 510, 75, 215], [.62, 440, 75, 185], [.72, 320, 80, 105], [.8, 220, 90, 40]], g * 455, 3.6));   // 横の張り出し（後ろで強く絞る）
      D.push(box(X(.408), g * 455, 320 * kz, 24, 330, 250));   // 冷却の入口
      P.push(loft([[.575, 610, 440, 38], [.6, 625, 430, 55], [.635, 600, 400, 40]], g * 520, 2.2));   // 排熱の煙突
      P.push(wing(X(.69), 430 * kz, 330, 270, 12, .32).translate(0, 0, -g * m(560)));   // 後輪の前の跳ね上げ
      { const f = new THREE.Shape(); [[.285, 90], [.29, 330], [.33, 390], [.4, 300], [.41, 80]].forEach(([s, z], i) => i ? f.lineTo(m(X(s)), m(z)) : f.moveTo(m(X(s)), m(z))); const q = new THREE.ExtrudeGeometry(f, { depth: .01, bevelEnabled: false }); q.translate(0, 0, -g * m(430)); D.push(q); }   // 前輪の後ろの整流板
    }
  }
  // 座席の穴・ヘルメット・ハロ
  D.push(ell(X(.452), 0, 588 * kz, 720, 520, 44)); const hel = ell(X(.482), 0, 700 * kz, 285, 245, 265, 28), vis = ell(X(.482) - 14, 0, 712 * kz, 270, 236, 100, 24);
  if (!f1) D.push(tube([[X(.388), 0, 600 * kz], [X(.396), 0, 720 * kz], [X(.408), 0, 815 * kz]], 24)); const hz = 830 * kz; if (!f1) D.push(tube([[X(.545), 235, 760 * kz], [X(.5), 262, hz - 8], [X(.45), 225, hz], [X(.415), 110, hz], [X(.406), 0, hz], [X(.415), -110, hz], [X(.45), -225, hz], [X(.5), -262, hz - 8], [X(.545), -235, 760 * kz]], 25, 70));
  // 前の翼・後ろの翼・床
  const W = v.Wd; D.push(wing(X(.0), 118, 330, W * .97, 20, .06)); P.push(wing(X(.045), 190, 190, W * .9, 14, .3)); for (const g of [1, -1]) { P.push(box(X(.045), g * W * .485, 165, 430, 12, 150)); D.push(box(X(.05), g * 95, 175, 180, 14, 90)); D.push(box(X(.948), g * W * (f1 ? .275 : .29), (f1 ? 640 : 650) * kz, f1 ? 520 : 400, 13, (f1 ? 600 : 420) * kz)); }
  if (f1) { Wh.push(wing(X(.905), 800 * kz, 270, W * .55, 22, .16), wing(X(.955), 868 * kz, 170, W * .55, 14, .5)); D.push(wing(X(.93), 420 * kz, 200, W * .55, 14, .2)); }
  else { P.push(wing(X(.925), 790 * kz, 260, W * .58, 20, .2)); D.push(wing(X(.93), 500 * kz, 170, W * .58, 12, .18)); }
  { const f = new THREE.Shape(); [[.3, 120], [.36, 420], [.42, 700], [.72, 700], [.78, 480], [.97, 430], [.97, -430], [.78, -480], [.72, -700], [.42, -700], [.36, -420], [.3, -120]].forEach(([s, y], i) => i ? f.lineTo(m(X(s)), m(y)) : f.moveTo(m(X(s)), m(y))); const g = new THREE.ExtrudeGeometry(f, { depth: .022, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, m(v.gc + 5), 0); D.push(g); }
  // 腕（サスペンション）とミラー
  for (const [a, yi, zi] of [[0, 205, 400], [v.L, 170, 360]]) for (const g of [1, -1]) { const yo = v.T / 2 - v.tw / 2 + 25; for (const [dx, dz] of [[-190, 0], [190, 0], [-170, -210], [170, -210]]) A.push(tube([[a + dx, g * yi, zi * kz + dz], [a, g * yo, v.tr + (dz ? -110 : 105)]], 11, 2)); A.push(tube([[a + 60, g * yi, zi * kz + 70], [a, g * yo, v.tr - 90]], 9, 2)); }
  for (const g of [1, -1]) { D.push(ell(X(.395), g * 470, 655 * kz, 90, 190, 75)); A.push(tube([[X(.395), g * 300, 560 * kz], [X(.395), g * 440, 640 * kz]], 7, 2)); }
  const M = a => mergeGeometries(a.map(g => g.index ? g.toNonIndexed() : g).map(g => { for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); return g; }));
  return { parts: [{ g: M(P), m: pm, coat: 1 }, ...(Wh.length ? [{ g: M(Wh), m: { color: 0xeeeeea, roughness: .4 }, coat: 1 }] : []), { g: M(D), m: CB, coat: 1 }, { g: M(A), m: { color: 0x1b1d20, roughness: .5 } }, { g: hel, m: { color: 0xf2f2ee, roughness: .25 }, coat: 1 }, { g: vis, m: { color: 0x0a0c10, roughness: .06 }, coat: 1 }, { g: box(X(.905), 0, 300 * kz, 24, 90, 60), m: { color: 0xff2020, emissive: 0xff1010, emissiveIntensity: .7 } }] };
}

// ---------- 車輪 ----------
const WS = { disc: [8, .16, .12], five: [5, .17, .2], ten: [10, .085, .11], multi: [9, .09, .14], mesh: [5, .1, .12, 1], aero: [7, .27, .3], race: [5, .13, .15, 1] };
const wc = new Map();
/** 1輪分。spin＝回る部分、fix＝回らない部分（ブレーキ）。out＝+1/-1（three の z で外側の向き） */
export function buildWheel(cls, v, out, hi = true) {
  const f1 = cls === 'f2004', st = (cls === 'fe3' || f1) ? 'race' : shapeOf(cls).wheel, R = m(v.tr), W = m(v.tw), key = [st, f1, R, W, hi].join(); let C = wc.get(key);
  if (!C) {
    const rr = f1 ? .54 : st === 'race' ? .66 : clamp(.6 + (v.tr - 279) / 84 * .09, .58, .7), sg = hi ? 72 : 44, L = (P, s = sg) => { const g = new THREE.LatheGeometry(P.map(([r, y]) => new THREE.Vector2(r * R, y * W)), s); g.rotateX(Math.PI / 2); return g; }, sh = Math.min(.05, .16 * W / R);
    // タイヤ：側面のふくらみと肩の丸み、溝（黒い帯をわずかに低く）
    const tp = [[rr, -.44], [rr + .02, -.485], [lerp(rr, 1, .45), -.515], [1 - sh * 1.6, -.485], [1 - sh * .5, -.45], [1 - sh * .08, -.395], [1, -.34]]; if (st !== 'race' || f1) for (const y of f1 ? [-.21, -.07, .07, .21] : [-.2, 0, .2]) tp.push([1, y - .03], [.982, y - .024], [.982, y + .024], [1, y + .03]);
    tp.push(...tp.slice(0, 7).reverse().map(([r, y]) => [r, -y]));
    const N = WS[st][0], sw = WS[st][1], hw = WS[st][2], Y = WS[st][3], ri = rr * R * .985, zf = .36 * W, sp = [];
    const spoke = (a0, a1) => { const s = new THREE.Shape(), r0 = R * .1, h = hw * R * .5, w = sw * R * .5, c = (r, y, a) => [r * Math.cos(a) - y * Math.sin(a), r * Math.sin(a) + y * Math.cos(a)]; const Pp = [c(r0, -h * .6, a0), c(ri * .55, -w * .8, lerp(a0, a1, .5)), c(ri, -w, a1), c(ri, w, a1), c(ri * .55, w * .8, lerp(a0, a1, .5)), c(r0, h * .6, a0)]; Pp.forEach((p, i) => i ? s.lineTo(...p) : s.moveTo(...p));
      const g = new THREE.ExtrudeGeometry(s, { depth: W * .07, bevelEnabled: hi, bevelThickness: W * .025, bevelSize: R * .009, bevelSegments: 2 }); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getX(i), p.getY(i)) / ri; p.setZ(i, p.getZ(i) + zf - W * .1 - W * .09 * (1 - r) ** 2); } g.computeVertexNormals(); return g; };
    for (let k = 0; k < N; k++) { const a = k * 2 * Math.PI / N; if (Y) { sp.push(spoke(a, a + .16), spoke(a, a - .16)); } else sp.push(spoke(a, a)); }
    const nut = []; for (let k = 0; k < 5; k++) { const g = new THREE.CylinderGeometry(R * .018, R * .018, W * .06, 6), a = k * 1.2566; g.rotateX(Math.PI / 2); g.translate(Math.cos(a) * R * .085, Math.sin(a) * R * .085, zf - W * .08); nut.push(g); }
    const rim = L([[rr * 1.005, .47], [rr * 1.035, .5], [rr * 1.03, .47], [rr * .985, .43], [rr * .955, .3], [rr * .9, -.05], [rr * .93, -.44], [rr * 1.02, -.48]]), hub = L([[0, zf / W - .02], [.05, zf / W - .02], [.075, zf / W - .05], [.13, zf / W - .1], [.14, zf / W - .3]], 32);
    const ni = a => mergeGeometries(a.map(g => (g.index ? g.toNonIndexed() : g)).map(g => { if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); return g; }));
    const db = Math.min(.8 * rr, .5), disc = L([[.16, -.02], [db, -.02], [db, .04], [.16, .04], [.15, .1], [0, .1]], 48), cal = new THREE.Shape(); cal.absarc(0, 0, R * (db + .03), -.42, .42); cal.absarc(0, 0, R * (db - .14), .42, -.42, true); const cg = new THREE.ExtrudeGeometry(cal, { depth: W * .26, bevelEnabled: false, curveSegments: 14 }); cg.translate(0, 0, -W * .12);
    C = { tire: L(tp), rim: ni([rim, hub, ...sp]), nut: ni(nut), disc, cg }; wc.set(key, C); if (wc.size > 6) wc.delete(wc.keys().next().value);
  }
  const M = (g, o) => { const x = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...o })); if (out < 0) x.rotation.y = Math.PI; x.castShadow = x.receiveShadow = true; return x; }, dk = ['race', 'mesh', 'ten'].includes(st);
  return { spin: [M(C.tire, { color: 0x17181a, roughness: .88 }), M(C.rim, { color: dk ? 0x3a3d41 : 0xb4b8bc, metalness: .85, roughness: dk ? .36 : .27 }), M(C.nut, { color: 0x2a2c2f, metalness: .6, roughness: .4 })],
    fix: [M(C.disc, { color: 0x74777a, metalness: .8, roughness: .38 }), M(C.cg, { color: shapeOf(cls).cal || 0x54585c, metalness: .3, roughness: .45 })] };
}
