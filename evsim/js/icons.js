// 車種と部品の小さなイメージ図（SVG）。実車の写真やロゴは使わず、横から見た形を三角面で簡略化したオリジナルの図。
// 車は右向き（右が前）。viewBox 0 0 64 30、地面 y=27。

// 車の形：b=車体の外形、w=窓、wh=[後輪x,前輪x,半径]、c=車体色、belt=ベルトライン高さ、x=追加図形
const CARS = {
  kei:   { b: [5,24, 5,7, 8,4.5, 40,4.2, 46,6, 55,12.5, 59,15, 59,24], w: [8.5,7, 39,6.4, 44,8, 51.5,13, 8.5,13], wh: [14,49.5,4.6], c: '#7fb7d9', belt: 13.5 },
  sakura:{ b: [5,24, 5,9.5, 8,6.5, 37,6, 44.5,8, 54.5,13.5, 59,16, 59,24], w: [8.5,9.2, 36,8.2, 42.5,9.6, 50.5,13.8, 8.5,13.8], wh: [14,49.5,4.6], c: '#c9b38a', belt: 14.3 },
  std:   { b: [4,23, 4,12.5, 7,10, 18,6.8, 36,6.4, 44,10.2, 56,13, 60,16, 60,23], w: [8,12, 18.5,8.6, 35,8.3, 41.5,12, 8,12], wh: [14,50.5,5], c: '#8a96a8', belt: 13.2 },
  atto3: { b: [4,23, 4,12, 7,9.4, 19,6.6, 35,6.4, 44.5,10.4, 56,13.2, 60,16.4, 60,23], w: [8,11.6, 19.5,8.4, 34,8.2, 41.5,11.8, 8,11.8], wh: [14,50.5,5], c: '#5fa79a', belt: 13 },
  i5n:   { b: [4,23, 4,9.6, 5.5,7.6, 40,7.2, 47,11.2, 57.5,13.6, 60,16.5, 60,23], w: [7,9.6, 39,9, 44.5,12, 7,12], wh: [14,50.5,5.2], c: '#7d8288', belt: 13, x: 'spoilerBox' },
  pre:   { b: [3,22, 3,15.6, 8,14, 20,9, 36,8.6, 44,13, 58,15, 61,18, 61,22], w: [12,14.4, 21,10.4, 35,10.1, 41,14.2], wh: [13,51,5], c: '#4b5563', belt: 15 },
  m3:    { b: [3,22, 3,16.6, 10,14.8, 22,9.4, 33,9, 44,14, 57,16, 61,19, 61,22], w: [13.5,15, 22.5,10.8, 32.5,10.5, 40.5,14.6], wh: [13,51,5], c: '#d9dde2', belt: 15.6 },
  m3awd: { b: [3,22, 3,16.6, 10,14.8, 22,9.4, 33,9, 44,14, 57,16, 61,19, 61,22], w: [13.5,15, 22.5,10.8, 32.5,10.5, 40.5,14.6], wh: [13,51,5], c: '#3a3f47', belt: 15.6 },
  gr86:  { b: [3,22, 3,17.2, 10,15.6, 22,10.6, 34,10, 42,14.6, 57,16.2, 61,19.2, 61,22], w: [14,15.6, 23,11.8, 33,11.4, 39,15.2], wh: [13,51,5], c: '#c8463d', belt: 16, x: 'ducktail' },
  vitz:  { b: [5,23.5, 5,10.5, 7,8.2, 33,7.4, 41,10.6, 54,13.2, 58.5,15.6, 58.5,23.5], w: [8.4,10.6, 32.5,8.9, 38.5,11.6, 8.4,11.6], wh: [14,49.5,4.8], c: '#d8d2c0', belt: 13.4 },   // ヴィッツ NCP13：小さなハッチバック（2026-12-11）
  nvan:  { b: [5,24, 5,4.6, 7,3.4, 44,3.2, 48,4.4, 56,12.4, 59,15, 59,24], w: [8.5,5.4, 43.5,5, 46.5,6.2, 52,12.4, 8.5,12.4], wh: [14,50,4.6], c: '#e9e6dd', belt: 13.4 },   // N-VAN：箱型の軽バン
  nvane: { b: [5,24, 5,4.6, 7,3.4, 44,3.2, 48,4.4, 56,12.4, 59,15, 59,24], w: [8.5,5.4, 43.5,5, 46.5,6.2, 52,12.4, 8.5,12.4], wh: [14,50,4.6], c: '#9fc6b0', belt: 13.4 },   // N-VAN e:
  gt3:   { b: [3,22.5, 3,17, 12,15.4, 24,10.4, 34,10, 42,14.6, 58,16.6, 62,20.4, 62,22.5], w: [15,15.6, 25,11.6, 33,11.3, 39,15], wh: [13,51.5,5.2], c: '#e7a33c', belt: 16.4, x: 'wing' },
};

const pt = a => a.reduce((s, v, i) => s + (i % 2 ? ',' : (i ? ' ' : '')) + (+v).toFixed(1), '');
const wheel = (x, y, r, fill = '#1d1f22') => { // 八角形のタイヤ＋ホイール
  const o = [], h = [];
  for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; o.push(x + r * Math.cos(a), y + r * Math.sin(a)); h.push(x + r * .52 * Math.cos(a), y + r * .52 * Math.sin(a)); }
  return `<polygon points="${pt(o)}" fill="${fill}"/><polygon points="${pt(h)}" fill="#b8bec6"/><polygon points="${pt([x, y - r * .52, x + r * .45, y + r * .26, x - r * .45, y + r * .26])}" fill="#8d949c"/>`;
};
const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16), f = c => Math.max(0, Math.min(255, Math.round(c * k))); return `rgb(${f(n >> 16)},${f(n >> 8 & 255)},${f(n & 255)})`; };

function carSvg(key) {
  if (key === 'fe3' || key === 'f2004') return feSvg(); // F2004（2026-12-12）も車輪むき出しの絵
  const C = CARS[key] || CARS.std, b = C.b, id = 'ci_' + key;
  const ys = b.filter((_, i) => i % 2), yb = Math.max(...ys), yt = Math.min(...ys), x0 = Math.min(...b.filter((_, i) => !(i % 2))), x1 = Math.max(...b.filter((_, i) => !(i % 2)));
  const belt = C.belt, [wr, wf, r] = C.wh, gy = 27 - r;
  // 三角面：屋根の面（明るい）、肩（中間）、下まわり（暗い）、前後の斜め面
  const faces = [
    `<rect x="${x0}" y="${yt}" width="${x1 - x0}" height="${belt - yt}" fill="${shade(C.c, 1.12)}"/>`,
    `<polygon points="${pt([x0, belt, x1, belt, x1, belt + 2.6, x0, belt + 3.4])}" fill="${shade(C.c, 1.0)}"/>`,
    `<polygon points="${pt([x0, belt + 3.4, x1, belt + 2.6, x1, yb, x0, yb])}" fill="${shade(C.c, .78)}"/>`,
    `<polygon points="${pt([x1 - 9, belt, x1, belt + 1, x1, yb, x1 - 5, yb])}" fill="${shade(C.c, .9)}" opacity=".7"/>`,
    `<polygon points="${pt([x0, belt, x0 + 6, belt + 1, x0 + 4, yb, x0, yb])}" fill="${shade(C.c, .66)}" opacity=".7"/>`,
  ].join('');
  const arch = (x) => `<polygon points="${pt([x - r - 1.2, gy + r * .6, x - r - .8, gy - 1, x - r * .5, gy - r - .9, x + r * .5, gy - r - .9, x + r + .8, gy - 1, x + r + 1.2, gy + r * .6])}" fill="${shade(C.c, .42)}"/>`;
  let extra = '';
  if (C.x === 'wing') extra = `<polygon points="${pt([1.5, 9.2, 13, 9.2, 13, 10.8, 2.5, 11.2])}" fill="#2a2d31"/><rect x="6" y="10.8" width="1.2" height="5" fill="#2a2d31"/><rect x="10" y="10.8" width="1.2" height="4.6" fill="#2a2d31"/><polygon points="${pt([55, 21, 62.5, 21, 62.5, 22.6, 54, 22.6])}" fill="#2a2d31"/>`;
  if (C.x === 'ducktail') extra = `<polygon points="${pt([3, 15.2, 7.5, 15.4, 3, 17.2])}" fill="${shade(C.c, .7)}"/>`;
  if (C.x === 'spoilerBox') extra = `<polygon points="${pt([4, 7.6, 9, 7.2, 9, 8.2, 4, 8.8])}" fill="#2a2d31"/><polygon points="${pt([56, 20.5, 60.6, 20.5, 60.6, 22.4, 55, 22.4])}" fill="#2a2d31"/>`;
  return `<svg class="cico" viewBox="0 0 64 30" aria-hidden="true"><defs><clipPath id="${id}"><polygon points="${pt(b)}"/></clipPath></defs>
<ellipse cx="32" cy="27.6" rx="29" ry="1.6" fill="#000" opacity=".12"/>
<g clip-path="url(#${id})">${faces}</g>
<polygon points="${pt(C.w)}" fill="#26323d"/><polygon points="${pt(C.w.slice(0, 6))}" fill="#4d6275" opacity=".8"/>
${arch(wr)}${arch(wf)}${extra}${wheel(wr, gy, r)}${wheel(wf, gy, r)}
<polygon points="${pt([x1 - 2.4, belt + 1.2, x1 - .2, belt + 1.8, x1 - .4, belt + 3, x1 - 3, belt + 2.6])}" fill="#f4f1e6"/>
<polygon points="${pt([x0 + .2, belt + 1.4, x0 + 2.6, belt + 1.6, x0 + 2.4, belt + 3, x0 + .2, belt + 3])}" fill="#d0393a"/></svg>`;
}
function feSvg() { // フォーミュラ（車輪がむき出し）
  const r = 5.6, gy = 27 - r;
  return `<svg class="cico" viewBox="0 0 64 30" aria-hidden="true"><ellipse cx="32" cy="27.6" rx="29" ry="1.6" fill="#000" opacity=".12"/>
<polygon points="${pt([4, 7.5, 13, 7.5, 13, 10, 5, 10.5])}" fill="#1f2a44"/><rect x="8" y="10" width="1.4" height="9" fill="#1f2a44"/>
<polygon points="${pt([8, 19, 20, 14, 30, 12.5, 34, 9.8, 38, 9.8, 41, 13.5, 58, 17.2, 62, 20.4, 62, 22, 8, 22])}" fill="#3d6fd6"/>
<polygon points="${pt([20, 14, 30, 12.5, 41, 13.5, 58, 17.2, 58, 18.4, 8, 19])}" fill="#5c8af0"/>
<polygon points="${pt([8, 22, 62, 22, 62, 23, 9, 23.4])}" fill="#22305a"/>
<polygon points="${pt([31, 12.6, 33.5, 8.8, 40, 9.6, 40.5, 11, 34, 10.6, 32.6, 12.8])}" fill="#151a24"/>
<polygon points="${pt([55, 22, 63, 22, 63, 24, 54, 24])}" fill="#1f2a44"/>
${wheel(14, gy, r)}${wheel(50, gy, r)}</svg>`;
}
export const carIcon = key => carSvg(key);

// 部品の図（24×24、線画。色は currentColor）
const S = (d) => `<svg class="pico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const P = {
  bat: S('<path d="M3 8l9-4 9 4-9 4z" fill="currentColor" fill-opacity=".15"/><path d="M3 8v8l9 4 9-4V8M12 12v8"/><path d="M7.5 10v8M16.5 10v8" stroke-width="1"/>'),
  edu: S('<rect x="3" y="7" width="11" height="10" rx="2"/><path d="M5.5 7v10M8.5 7v10M11.5 7v10" stroke-width="1"/><circle cx="18" cy="12" r="3.2"/><path d="M18 7.6v1.2M18 15.2v1.2M22.4 12h-1.2M14.8 12h-1M21.1 8.9l-.8.8M15.7 14.3l-.8.8M21.1 15.1l-.8-.8M15.7 9.7l-.8-.8" stroke-width="1.2"/>'),
  inv: S('<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M2.5 9h2.5M2.5 15h2.5M19 9h2.5M19 15h2.5"/><path d="M8 12c1-2.5 2-2.5 3 0s2 2.5 3 0 1.4-1.6 2-1" />'),
  obc: S('<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0z" fill="currentColor" fill-opacity=".15"/><path d="M12 17v4"/><path d="M12.6 10.2l-1.8 2.6h2.4l-1.8 2.6" stroke-width="1.2"/>'),
  tire: S('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.2" fill="currentColor" fill-opacity=".15"/><path d="M12 3v2.6M12 18.4V21M3 12h2.6M18.4 12H21M5.6 5.6l1.9 1.9M16.5 16.5l1.9 1.9M18.4 5.6l-1.9 1.9M7.5 16.5l-1.9 1.9" stroke-width="1.3"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>'),
  motc: S('<path d="M3 20h18M3 20V4"/><path d="M4 17c3 0 4-9 7-9s3 5 5 5 3-3 4-4" /><path d="M14 4h6M17 4v4" stroke-width="1.2"/>'),
  cool: S('<path d="M12 3s-5 6-5 10a5 5 0 0 0 10 0c0-4-5-10-5-10z" fill="currentColor" fill-opacity=".15"/><path d="M9.5 14a2.5 2.5 0 0 0 2.5 2.5"/><path d="M19 6v12M21.5 6v12" stroke-width="1.2"/>'),
  susp: S('<path d="M12 2v3M12 19v3"/><path d="M7 5h10M7 19h10"/><path d="M8 7l8 2-8 2 8 2-8 2 8 2" /><rect x="10.6" y="8" width="2.8" height="8" rx="1" fill="currentColor" fill-opacity=".25" stroke-width="1"/>'),
  pe: S('<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M13 7.5l-3.5 5h4l-3.5 5" /><path d="M2 9h2M2 15h2M20 9h2M20 15h2" stroke-width="1.2"/>'),
  comp: S('<circle cx="12" cy="12" r="8"/><path d="M12 12c0-3 1-5 3-5M12 12c2.6 1.5 3.8 3.4 2.8 5.2M12 12c-2.6 1.5-4.8 1.5-5.8-.3" /><circle cx="12" cy="12" r="1.3" fill="currentColor"/>'),
  ptc: S('<rect x="4" y="14" width="16" height="6" rx="1.5"/><path d="M7 14v6M11 14v6M15 14v6" stroke-width="1"/><path d="M8 11c-1-1.5 1-2.5 0-4M12 11c-1-1.5 1-2.5 0-4M16 11c-1-1.5 1-2.5 0-4"/>'),
  chil: S('<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M10 4.5l2 1.5 2-1.5M10 19.5l2-1.5 2 1.5" stroke-width="1.2"/>'),
  rad: S('<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M6 5v14M9 5v14M12 5v14M15 5v14M18 5v14" stroke-width="1"/><path d="M3 9h18M3 15h18" stroke-width=".8"/>'),
  lv: S('<rect x="3" y="7" width="18" height="12" rx="1.5" fill="currentColor" fill-opacity=".12"/><path d="M6 7V5h3v2M15 7V5h3v2"/><path d="M6.5 12h3M8 10.5v3M14.5 12h3" stroke-width="1.4"/>'),
  inlet: S('<circle cx="12" cy="12" r="8"/><circle cx="9" cy="10" r="1.4"/><circle cx="15" cy="10" r="1.4"/><circle cx="12" cy="15" r="1.4"/><path d="M12 2v2" />'),
  cable: S('<path d="M3 17c4 0 4-10 9-10s5 10 9 10"/><rect x="1.5" y="15" width="3" height="4" rx=".8" fill="currentColor" fill-opacity=".3"/><rect x="19.5" y="15" width="3" height="4" rx=".8" fill="currentColor" fill-opacity=".3"/>'),
  box: S('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
};
const ALIAS = { fedu: 'edu', redu: 'edu', obc: 'obc', dcdc: 'pe', pdu: 'pe' };
// 部品の図：付け替えの枠（bat, fedu, inv…）と部品ライブラリの種類（bat, comp, rad…）、どちらのキーでも引ける
export function partIcon(key, cat) { return P[key] || P[ALIAS[key]] || P[cat] || (cat === 'th' ? P.rad : cat === 'lv' ? P.lv : P.box); }
