// 透視ビュー（2026-12-29）：走行の3Dの横（縦長の画面では下）に小窓を出し、透けた車体の中でモーター・タイヤの動きと温度を見せる。
// 描画だけ。計算の値（run.P）を読むだけで、書き換えない。小窓を開くまで何も作らず、閉じている間は描かない。
// 温度：タイヤ・ブレーキ・電池・モーター・インバーター・冷却水・エンジンまわりは走行の計算（ext.js・thermal.js・icetherm.js）の値。どれも推定のモデル。
//  計算していない部品（車載充電器・DC-DC など）は灰色で描く。ブレーキ・モーター・インバーターは前後の軸ごとに1つの値なので、左右は同じ色になる。
// 形と位置：EV は「車をつくる」で置いた部品の寸法と位置。モーターの中身、エンジン・変速機・排気の形と位置は模式図（実車の図面ではない）。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildWheel } from './carbody.js';
import { driveAxles } from './spec.js';
import { TH } from './thermal.js';
import { motorQ } from './inverter.js';
import { axleMc } from './motorfit.js';

const V3 = THREE.Vector3, m = v => v / 1000, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), fx = (v, d = 0) => Number.isFinite(v) ? v.toFixed(d) : '—';
const KEY = 'evsim.xray.v1', SLOW = 1 / 60, WN = ['左前', '右前', '左後', '右後'], AX = ['前', '後'];
// 温度の色：[低い, ふつう, 注意, 限界] ℃ を 0・1/3・2/3・1 に置く
const RAMP = [[0, 0x3f8cff], [1 / 3, 0x2fc98a], [2 / 3, 0xffb52e], [1, 0xff3b30]].map(([t, c]) => [t, new THREE.Color(c)]);
const GREY = new THREE.Color(0x7d8794);
export function heat(T, S, out) {
  if (!Number.isFinite(T)) return out.copy(GREY);
  let i = 0; while (i < 2 && T > S[i + 1]) i++;
  const t = clamp((T - S[i]) / (S[i + 1] - S[i]), 0, 1); return out.copy(RAMP[i][1]).lerp(RAMP[i + 1][1], t);
}
// EV の節点の目盛り：注意・限界は thermal.js の出力を絞る温度。冷却水と、低い・ふつうの側は見やすさのための目安
const SC = { j: [25, 60, ...TH.lim.j], w: [25, 70, ...TH.lim.w], b: [5, 25, ...TH.lim.b], c: [20, 40, 65, 85] };
const ICE = { Tc: [20, 85, 105, 120], To: [20, 95, 130, 155], Ttr: [20, 80, 115, 140], Th: [20, 180, 260, 330], Te: [100, 450, 800, 1000], Tcat: [100, 500, 850, 950] };

const CSS = `
.xr{position:absolute;right:0;bottom:0;z-index:7;background:#0d1319;color:#e8eef2;display:flex;flex-direction:column;overflow:hidden;font-size:12px}
section.view.xrSide .xr{top:0;width:var(--xs)}section.view.xrSide #vp{right:var(--xs)}section.view.xrSide .ovl{max-width:calc(100% - var(--xs) - 16px)!important}section.view.xrSide :is(.hudOv,.hud,.cgbox,#fpsTag){margin-right:var(--xs)}
section.view.xrStack .xr{left:0;height:var(--xt)}section.view.xrStack #vp{bottom:var(--xt)}section.view.xrStack :is(.hudOv,.hudBox,.hudSpd,.hud){margin-bottom:var(--xpx)}
section.view.xrBig .xr{left:0;top:0;width:auto;height:auto}
.xrGrip{touch-action:none;user-select:none;-webkit-user-select:none;background:none}.xrGrip[hidden]{display:none!important}
.xrGrip::before{content:"";position:absolute;background:#5b6874}.xrGrip::after{content:"";position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:6px;background:#dfe6ec;border:1px solid #5b6874;box-shadow:0 1px 4px rgba(0,0,0,.35)}
.xrGrip.v{cursor:col-resize;width:18px;transform:translateX(-50%)}.xrGrip.v::before{left:50%;top:0;bottom:0;width:1px}.xrGrip.v::after{width:7px;height:44px}
.xrGrip.h{cursor:row-resize;height:18px;transform:translateY(-50%)}.xrGrip.h::before{top:50%;left:0;right:0;height:1px}.xrGrip.h::after{width:52px;height:7px}
.xrGrip:is(:hover,:focus-visible,.on)::after{background:#b8f5d0}.xrGrip:focus-visible{outline:none}
@media(pointer:coarse){.xrGrip.v{width:28px}.xrGrip.h{height:26px}}
#xrG1{position:absolute;z-index:8}#xrG1.v{top:0;bottom:0;left:calc(100% - var(--xs))}#xrG1.h{left:0;right:0;top:calc(100% - var(--xt))}#xrG2{position:fixed;z-index:8}
html.xrNoView section.view{display:none!important}
html.xrNoLog #hudDash{display:none!important}
:is(html.xrFill,html.xrNoView) .hdLog{flex:1 0 116px;display:flex;flex-direction:column}:is(html.xrFill,html.xrNoView) .hdLog canvas#clog{flex:1 1 0;min-height:80px;height:0}:is(html.xrFill,html.xrNoView) :is(.hdHead,.hdN){flex:none}
@media(min-width:901px){html.ui:not([data-view=none]) main.app{grid-template-columns:minmax(0,1fr) var(--asW,400px)}
 html.ui.xrNoView:not([data-view=none]) main.app{grid-template-columns:minmax(0,1fr)}html.ui.xrNoLog:not([data-view=none]) main.app{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}}
@media(max-width:900px){html.ui.uiDash.xrFill body.sim aside.right{height:var(--asH);max-height:none}html.ui.uiDash.xrNoView body.sim aside.right{flex:1 1 auto;height:auto;max-height:none}}
#uiFoot{flex-wrap:wrap}#uiFoot .xrSeg{flex:1 0 100%}#uiFoot .xrSeg button{flex:1;min-height:38px}.xrTop .xrSeg{display:flex;gap:4px;border:0;background:none;margin-right:auto}
body:not(.sim) .xrSeg [data-w=m],html:not(.uiDash) .xrSeg [data-w=l]{display:none}
.xr[hidden]{display:none}
.xrTop{display:flex;align-items:center;gap:4px;padding:4px 6px;flex:none}.xrTop b{font-size:13px;margin:0 auto 0 4px;white-space:nowrap}
.xr button{font:inherit;color:inherit;background:#1b242d;border:1px solid #34404c;border-radius:7px;min-height:30px;padding:0 9px;cursor:pointer;white-space:nowrap}
.xr button:hover{background:#25303b}.xr button:focus-visible{outline:2px solid #b8f5d0;outline-offset:1px}.xr button[aria-pressed=true]{background:#b8f5d0;color:#111;border-color:#b8f5d0}
.xrV{flex:1 1 auto;min-height:0;position:relative}.xrV canvas{display:block;position:absolute;inset:0;touch-action:none;outline:none}
.xrT{position:absolute;left:0;top:0;transform:translate(-50%,-50%);pointer-events:none;font:600 12px "Space Grotesk",Inter,sans-serif;font-variant-numeric:tabular-nums;background:rgba(8,12,16,.72);border-radius:5px;padding:0 5px;white-space:nowrap}
.xrL{display:flex;gap:5px;overflow-x:auto;padding:4px 6px;flex:none;scrollbar-width:thin}
.xr .xrL button{flex:none;text-align:left;padding:3px 8px 4px;line-height:1.35;border-left:4px solid var(--c,#7d8794);min-width:86px}
.xrL span{display:block;color:#aab6c0;font-size:11px}.xrL b{font:600 14px "Space Grotesk",Inter,sans-serif;font-variant-numeric:tabular-nums}
.xrN{flex:none;display:flex;gap:8px;align-items:center;padding:0 8px 5px;color:#aab6c0;font-size:11px;line-height:1.35}
.xrN i{flex:none;width:64px;height:7px;border-radius:4px;background:linear-gradient(90deg,#3f8cff,#2fc98a,#ffb52e,#ff3b30)}
section.view.xrStack .xrL{padding:2px 6px}section.view.xrStack .xrL button{min-width:0;padding:1px 8px}section.view.xrStack .xrL span:last-child{display:none}
@media(pointer:coarse){.xr button{min-height:36px}}`;

/** opt: { view, ovl, bodyOf(cls,v)→{group,mats}, bodyKey()→車体の種類が変わったか分かる文字, light()→軽い画質か, onLayout() } */
export function createXray(opt) {
  const { view, ovl } = opt;
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: CSS }));
  // 実車・透視・ログの表示の入り切り。置き場所は、見えている欄に合わせて place が移す
  const seg = document.createElement('div'); seg.className = 'seg xrSeg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', '表示する欄');
  seg.innerHTML = '<button data-w="m" title="走っている車とコースの3D">実車</button><button data-w="x" id="bXray" title="透けた車体の中で、モーター・タイヤの動きと温度を見る">透視</button><button data-w="l" title="計器とロガーの欄">ログ</button>'; ovl.append(seg);
  const box = document.createElement('div'); box.className = 'xr'; box.hidden = true; box.setAttribute('role', 'region'); box.setAttribute('aria-label', '透視ビュー');
  box.innerHTML = `<div class="xrTop"><b>透視</b><button data-a="home">全体</button><button data-a="top">上から</button><button data-a="slow" aria-pressed="true" title="入れると、回転を実際の1/60の速さで描く（モーターと車輪の回転の比はそのまま）">回転1/60</button><button data-a="x" aria-label="透視ビューを閉じる">×</button></div><div class="xrV"></div><div class="xrL"></div><div class="xrN"><i></i><span></span></div>`;
  view.appendChild(box);
  const host = box.querySelector('.xrV'), list = box.querySelector('.xrL'), note = box.querySelector('.xrN span'), q = a => box.querySelector(`[data-a=${a}]`);
  let cfg = { slow: true, xs: .5, xt: .58, asW: 0, asH: 0 };   // 大きさ：xs・xt＝透視の割合（横並び・縦並び）、asW・asH＝右（下）の欄の px。0 は元の大きさ
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY)) }; } catch (e) { }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } };
  let open = false, showM = true, showL = true, vis = { m: true, x: false, l: true }, touched = false, drag = false, R = null, scene, cam, orb, root, body, wheels = [], items = [], spins = [], sig = '', fly = null, home = null;
  let last = 0, lastUi = 0, lastT = null, lastRun = null, lastP = null, sigT = 0, isIce = false;

  function init() {
    R = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' }); host.appendChild(R.domElement);
    scene = new THREE.Scene(); scene.background = new THREE.Color(0x0d1319); cam = new THREE.PerspectiveCamera(34, 1, .05, 60);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x55606c, 2)); const d = new THREE.DirectionalLight(0xffffff, 1.8); d.position.set(-3, 6, 4); scene.add(d);
    const g = new THREE.GridHelper(12, 24, 0x33404c, 0x1d262f); g.position.x = 1.4; scene.add(g);
    orb = new OrbitControls(cam, R.domElement); orb.enableDamping = true; orb.dampingFactor = .15; orb.minDistance = .03; orb.maxDistance = 20; orb.zoomSpeed = 1.5; orb.zoomToCursor = true;   // 指・マウスの位置へ寄る
    orb.addEventListener('start', () => { fly = null; touched = true; });
    root = new THREE.Group(); scene.add(root);
    // 寄る前に、指・マウスの下にある部品の奥行きへ中心を移す（見えている絵は動かない）。これで、どの部品にもすぐ手前まで寄れる
    const ray = new THREE.Raycaster(), pt = new THREE.Vector2(), dir = new V3(), ts = new Map(); let tw = 0;
    const depth = (x, y) => { const b = R.domElement.getBoundingClientRect(); pt.set((x - b.left) / b.width * 2 - 1, 1 - (y - b.top) / b.height * 2); cam.updateMatrixWorld(); ray.setFromCamera(pt, cam);
      const h = ray.intersectObject(root, true).find(h => !h.object.userData.keep); if (!h) return; cam.getWorldDirection(dir); fly = null; const d = h.point.sub(cam.position).dot(dir); orb.target.copy(cam.position).addScaledVector(dir, Math.max(d, orb.minDistance)); };
    R.domElement.addEventListener('wheel', e => { touched = true; const n = performance.now(); if (n - tw > 120) { tw = n; depth(e.clientX, e.clientY); } }, { capture: true, passive: true });
    R.domElement.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; ts.set(e.pointerId, [e.clientX, e.clientY]); if (ts.size === 2) { const [a, b] = [...ts.values()]; depth((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); } }, true);
    for (const k of ['pointerup', 'pointercancel']) addEventListener(k, e => ts.delete(e.pointerId));
    R.domElement.addEventListener('pointermove', e => { if (ts.has(e.pointerId)) ts.set(e.pointerId, [e.clientX, e.clientY]); }, true);
  }
  // 車体：ふちだけ光る透けた面。1つの材質を車体の全部の部分に使う
  const shellMat = () => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { c: { value: new THREE.Color(0x8fc7ff) } },
    vertexShader: 'varying vec3 n,p;void main(){vec4 q=modelViewMatrix*vec4(position,1.);p=q.xyz;n=normalMatrix*normal;gl_Position=projectionMatrix*q;}',
    fragmentShader: 'varying vec3 n,p;uniform vec3 c;void main(){float r=1.-abs(dot(normalize(n),normalize(p)));gl_FragColor=vec4(c,.012+.26*r*r*r);}' });
  const M = (o = {}) => new THREE.MeshStandardMaterial({ color: 0x7d8794, roughness: .5, metalness: .15, ...o });
  const glass = (o = {}) => M({ transparent: true, opacity: .3, depthWrite: false, ...o });
  const mesh = (g, mat, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, mat); o.position.set(x, y, z); return o; };
  const bx = (l, h, w) => new THREE.BoxGeometry(l, h, w);
  const cz = (r, w, n = 32, open = false) => new THREE.CylinderGeometry(r, r, w, n, 1, open).rotateX(Math.PI / 2);   // 軸が左右
  const cx = (r, l, n = 28, open = false) => new THREE.CylinderGeometry(r, r, l, n, 1, open).rotateZ(Math.PI / 2);     // 軸が前後
  const tube = (pts, r) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new V3(...p)), false, 'catmullrom', .15), 60, r, 12);
  // 温度で色が変わる項目。mats の色を毎回変え、at の上に温度の札を出す
  const item = (id, name, sc, at, mats, get, sub, near = 1.6) => { const tag = document.createElement('div'); tag.className = 'xrT'; host.appendChild(tag); const b = document.createElement('button'); b.type = 'button'; b.innerHTML = `<span>${name}</span><b>—</b><span></span>`; b.title = 'ここへ寄る'; list.appendChild(b);
    const it = { id, name, sc, at, mats, get, sub, near, tag, b, T: NaN }; b.onclick = () => goto(it); items.push(it); return it; };
  // 回る物。kind: 'z'（左右の軸）か 'x'（前後の軸）。rate(P)＝角速度 rad/s、車輪の前進回転と同じ向きが正
  const spin = (o, rate, kind = 'z') => { spins.push({ o, rate, kind, a: 0 }); return o; };
  const wA = (P, j) => (P.w[2 * j] + P.w[2 * j + 1]) / 2;

  function clear() {
    if (body) { root.remove(body); body.traverse(o => { if (o.isMesh && !o.userData.keep) { o.geometry.dispose(); [].concat(o.material).forEach(x => x.dispose()); } }); body.userData.shell?.dispose(); }
    for (const w of wheels) { root.remove(w.wg); w.wg.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } }); }
    for (const it of items) it.tag.remove(); list.textContent = ''; items = []; spins = []; wheels = [];
  }

  function build(S) {
    clear(); const v = S.veh, L = m(v.L), Rw = m(v.tr), W = m(v.tw), drv = driveAxles(S); isIce = v.pt === 'ice' && !!S.ice;
    body = new THREE.Group(); root.add(body);
    const sh = opt.bodyOf(S.cls, v), sm = shellMat(); sh.mats.forEach(x => x.dispose()); sh.group.traverse(o => { if (o.isMesh) { o.material = sm; o.userData.keep = true; o.castShadow = o.receiveShadow = false; o.renderOrder = 5; } });
    body.add(sh.group); body.userData.shell = sm;
    // ---- 車輪 ----
    const tyIt = [], disc = [[], []];
    [[0, -1], [0, 1], [L, -1], [L, 1]].forEach(([x, s], i) => {
      const out = -s, KO = i < 2 ? m(v.ko) : 0, wg = new THREE.Group(), st = new THREE.Group(), hb = new THREE.Group(), sp = new THREE.Group();
      wg.position.set(x, Rw, -s * m(v.T) / 2); st.position.z = -out * KO; hb.position.z = out * KO; wg.add(st); st.add(hb); hb.add(sp);
      const wh = buildWheel(S.cls, v, out, false), tm = M({ transparent: true, opacity: .62, roughness: .8, side: THREE.DoubleSide }), rm = glass({ color: 0xc7d2dc, opacity: .3 }), dm = M({ side: THREE.DoubleSide, metalness: .4 });
      const use = (o, mat) => { o.material.dispose(); o.geometry = o.geometry.clone(); o.material = mat; o.castShadow = o.receiveShadow = false; return o; };
      sp.add(use(wh.spin[0], tm), use(wh.spin[1], rm)); wh.spin[2].material.dispose(); hb.add(use(wh.fix[0], dm), use(wh.fix[1], M({ color: 0xd8dde2 })));
      // 回転が分かる白い印（踏面に6本、1本だけ長い）
      for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3, b = mesh(bx(Rw * .03, Rw * .05, W * (k ? .3 : .96)), M({ color: 0xffffff, emissive: 0x777777 }), Math.cos(a) * Rw, Math.sin(a) * Rw, 0); b.rotation.z = a; sp.add(b); }
      spin(sp, P => P.w[i]);
      // 路面を押す力の矢印（向き＝タイヤが車を押す向き、長さ＝力）
      const ar = new THREE.Group(), am = new THREE.MeshBasicMaterial({ color: 0xffffff }), rod = mesh(cx(.02, 1, 10), am, .5), tip = mesh(new THREE.ConeGeometry(.06, .15, 16).rotateZ(-Math.PI / 2), am, 1); ar.add(rod, tip); ar.position.y = -Rw + .02; ar.visible = false; st.add(ar);
      root.add(wg); wheels.push({ wg, st, hb, ar, rod, tip, am }); disc[i >> 1].push(dm);
      tyIt.push(item('ty' + i, 'タイヤ ' + WN[i], null, wg, [tm], P => P.ext?.ty?.T[i], P => `${fx(P.Fz[i] / 9.81)}kg・μ${fx(P.use[i] * 100)}%`, 1.7));
      tyIt[i].up = Rw + .1;
    });
    const at = (x, y, z) => { const o = new THREE.Object3D(); o.position.set(x, y, z); body.add(o); return o; };
    // 駆動軸：車体側の中心から左右の車輪へ。車輪の動きに合わせて毎回向きを直す
    const shaft = (j, y, ds) => { for (const k of [0, 1]) { const i = 2 * j + k, o = new THREE.Group(), c = mesh(new THREE.CylinderGeometry(.02, .02, 1, 12).rotateX(Math.PI / 2), M({ color: 0xc9d1d8 })), mk = mesh(bx(.012, .046, .5), M({ color: 0xffffff, emissive: 0x666666 })); const r = new THREE.Group(); r.add(c, mk); o.add(r); root.add(o);
        spin(r, P => P.w[i]); wheels[i].wg.add(o); wheels[i].ds = { o, x: (j ? L : 0) + ds, y, z: (k ? -1 : 1) * .12 }; } };
    if (isIce) ice(S, v, L, drv, at, shaft); else ev(S, v, L, drv, at, shaft);
    // ブレーキ
    for (const j of [0, 1]) { const o = new THREE.Object3D(); wheels[2 * j].hb.add(o); o.position.y = Rw * .1; item('br' + j, 'ブレーキ ' + AX[j], null, o, disc[j], P => P.ext?.br?.T[j], P => `発熱 ${fx(P.bq[j] / 1000)}kW`, 1.3).up = -Rw * .35; }
    note.textContent = isIce ? '温度は推定値・灰色は計算なし・エンジンまわりは模式図' : '温度は推定値・灰色は計算なし・モーターの中身は模式図';
    const D = Math.max(m(v.OL) * 1.2, 4.5); home = { t: new V3(m(v.OL / 2 - v.fo), m(v.Ht) * .38, 0), d: D };
    if (!orb._set) { orb._set = 1; view0(false, true); }
  }

  // ---- EV：部品の位置と寸法は S.comps ----
  function ev(S, v, L, drv, at, shaft) {
    const all = S.comps.filter(c => c.vis), mot = [[], []], inv = [[], []], batM = [], cool = []; let batAt = null, coolAt = null; const mAt = [], iAt = [];
    for (const c of all) {
      const l = m(c.L), h = m(c.H), w = m(c.W), g = new THREE.Group(); g.position.set(m(c.x), m(c.z), -m(c.y)); g.rotation.set(c.rx * Math.PI / 180, c.rz * Math.PI / 180, -c.ry * Math.PI / 180); body.add(g);
      if (c.cat === 'edu') {
        const j = c.x < v.L / 2 ? 0 : 1, r = Math.min(h * .36, l * .36), wm = w * .56, zc = -w * .16, yc = -h * .1;
        const km = (() => { try { const { Q } = motorQ(axleMc(v, j, drv)); return m(v.tr) / Q.rw * Q.gear * (v.grK ?? 1); } catch (e) { return 9; } })();   // 計算で使っているモーターの減速比
        const cm = M({ side: THREE.DoubleSide, transparent: true, opacity: .55, depthWrite: false }), wi = M({ roughness: .4 }), im = M({ transparent: true, opacity: .85 });
        g.add(mesh(cz(r, wm, 40, true), cm, 0, yc, zc)); for (const e of [-1, 1]) { const t = mesh(new THREE.TorusGeometry(r * .8, r * .13, 10, 36), wi, 0, yc, zc + e * wm * .46); g.add(t); }   // 固定子と巻線の端
        const ro = new THREE.Group(); ro.position.set(0, yc, zc); ro.add(mesh(cz(r * .58, wm * .84, 32), M({ color: 0x515c67, metalness: .5 })), mesh(cz(r * .14, w * .9, 16), M({ color: 0xdfe5ea }), 0, 0, w * .12));
        for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, p = mesh(bx(r * .07, r * .2, wm * .85), M({ color: k ? (k % 2 ? 0xd9534f : 0x4f8fd9) : 0xffffff }), Math.cos(a) * r * .57, Math.sin(a) * r * .57, 0); p.rotation.z = a; ro.add(p); }   // 磁石
        g.add(ro); spin(ro, P => wA(P, j) * km);
        const gz = w * .3, big = new THREE.Group(); big.position.set(l * .2 * (j ? -1 : 1), yc - r * .25, gz); gear(big, r * .85, w * .08); g.add(big); spin(big, P => wA(P, j));   // 最終の歯車（車輪と同じ回転）
        g.add(mesh(bx(l * .8, h * .82, w * .28), glass({ opacity: .1 }), 0, yc, gz));
        g.add(mesh(bx(l * .74, h * .17, w * .62), im, 0, h * .4, 0));   // インバーター（eDU の上に載る想定）
        mot[j].push(cm, wi); inv[j].push(im); mAt[j] ??= [m(c.x), m(c.z) + yc, -m(c.y) + zc]; iAt[j] ??= [m(c.x), m(c.z) + h * .4, -m(c.y)];
        if (mot[j].length === 2) { shaft(j, m(c.z) + yc, 0); mot[j].km = km; }
      } else if (c.cat === 'bat') {
        const mt = M({ roughness: .6 }), nx = Math.max(2, Math.round(l / .26)), nz = Math.max(2, Math.round(w / .5)); batM.push(mt); batAt ??= [m(c.x), m(c.z), -m(c.y)];
        g.add(mesh(bx(l, h, w), glass({ opacity: .12 }))); for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) g.add(mesh(bx(l / nx * .86, h * .7, w / nz * .9), mt, (a + .5) / nx * l - l / 2, 0, (b + .5) / nz * w - w / 2));
      } else { const isR = /ラジエ/.test(c.name), mt = isR ? M({ transparent: true, opacity: .85 }) : glass({ opacity: .35 }); g.add(mesh(bx(l, h, w), mt)); if (isR) { cool.push(mt); coolAt ??= [m(c.x), m(c.z), -m(c.y)]; } }
    }
    for (const j of [0, 1]) if (mot[j].length) {
      const km = mot[j].km;
      item('mo' + j, 'モーター ' + AX[j], SC.w, at(...mAt[j]), mot[j], P => P.therm?.ks[j] ? P.therm.Tw[j] : NaN, P => { const kw = (P.TdAx?.[j] || 0) * wA(P, j) / 1000; return `${fx(Math.abs(wA(P, j)) * km * 30 / Math.PI)}rpm・${kw < -.5 ? '回生' : '駆動'}${fx(Math.abs(kw))}kW`; }, 1.9);
      item('in' + j, 'インバーター ' + AX[j], SC.j, at(...iAt[j]), inv[j], P => P.therm?.ks[j] ? P.therm.Tj[j] : NaN, P => P.therm?.der[j] * P.therm?.derB < .995 ? `出力制限 ${fx(P.therm.der[j] * P.therm.derB * 100)}%` : '制限なし', 1.3).up = .14;
    }
    if (batM.length) item('bat', '電池', SC.b, at(...batAt), batM, P => P.therm?.Tb, P => `${P.bat?.soc != null ? '残量' + fx(P.bat.soc * 100) + '%・' : ''}${P.Pel < 0 ? '充電' : '放電'}${fx(Math.abs(P.Pel || 0) / 1000)}kW`, 3);
    if (cool.length) item('cool', '冷却水', SC.c, at(...coolAt), cool, P => P.therm?.Tc, () => 'モーター系', 1.6);
  }
  function gear(g, r, w, mat = M({ color: 0xaeb8c1, metalness: .5 })) { g.add(mesh(cz(r * .92, w, 36), mat)); const n = 18, t = bx(r * .16, r * .12, w); for (let k = 0; k < n; k++) { const a = k / n * 2 * Math.PI, o = mesh(t, mat, Math.cos(a) * r * .95, Math.sin(a) * r * .95, 0); o.rotation.z = a; g.add(o); } g.add(mesh(bx(r * 1.5, r * .1, w * 1.06), M({ color: 0xffffff }), 0, 0, 0)); }

  // ---- エンジン車：形と位置は模式図（置き方だけ、車の区分に合わせる） ----
  function ice(S, v, L, drv, at, shaft) {
    const cls = S.cls, lay = cls === 'f2004' || cls === 'gt3' ? 'mid' : drv[0] && !drv[1] ? 'fwd' : 'front', nCyl = cls === 'f2004' ? 5 : cls === 'nvan' || cls === 'kei' ? 3 : cls === 'gt3' ? 3 : lay === 'front' ? 2 : 4, flat = cls === 'gr86' || cls === 'gt3', vee = cls === 'f2004';
    const y = m(v.tr) + (lay === 'mid' ? -.02 : .06), E = new THREE.Group(), red = S.ice.redline;
    const hot = glass({ opacity: .42 }), blk = glass({ opacity: .32 }), oil = M({ transparent: true, opacity: .8 }), tr = glass({ opacity: .45 }), exh = M({ metalness: .4, transparent: true, opacity: .9 }), cat = M({ metalness: .4 }), rad = M({ transparent: true, opacity: .85 });
    // エンジンは x 方向にクランクを置いて作り、横置きは90°回す
    const pit = .095, len = nCyl * pit + .06, thr = .038, banks = flat ? [Math.PI / 2, -Math.PI / 2] : vee ? [Math.PI / 4, -Math.PI / 4] : [0], rod = .13, crank = new THREE.Group(), pist = [];
    crank.add(mesh(cx(.022, len + .1, 16), M({ color: 0xdfe5ea }))); const rate = P => (P.rpm || 0) * Math.PI / 30;
    for (let k = 0; k < nCyl; k++) { const ph = nCyl === 4 ? [0, Math.PI, Math.PI, 0][k] : k * 2 * Math.PI / nCyl, X = (k + .5) * pit - nCyl * pit / 2, w = mesh(bx(.022, .1, .04), M({ color: 0xcfd6dc }), X, Math.cos(ph) * thr * .5, Math.sin(ph) * thr * .5); w.rotation.x = ph; crank.add(w);
      for (const b of banks) { const B = new THREE.Group(); B.rotation.x = b; E.add(B); const p = mesh(new THREE.CylinderGeometry(.036, .036, .045, 20), M({ color: 0xe9eef2, metalness: .5 }), X), c = mesh(bx(.012, rod, .016), M({ color: 0xaeb8c1 }), X); B.add(p, c); B.add(mesh(new THREE.CylinderGeometry(.043, .043, .16, 24, 1, true), blk, X, .17)); pist.push({ p, c, ph: ph - b }); } }
    for (const b of banks) { const B = new THREE.Group(); B.rotation.x = b; B.add(mesh(bx(len, .09, .15), hot, 0, .3), mesh(bx(len, .16, .12), blk, 0, .17)); E.add(B); }
    E.add(crank, mesh(bx(len, .13, .2), blk), mesh(bx(len * .9, .05, .2), oil, 0, -.1));
    const crk = spin(crank, rate, 'x'), sp = spins.at(-1); sp.after = a => { for (const { p, c, ph } of pist) { const q = a + ph, yc = Math.cos(q) * thr, zc = Math.sin(q) * thr, yp = yc + Math.sqrt(rod * rod - zc * zc); p.position.y = yp + .012; c.position.y = (yp + yc) / 2; c.position.z = zc / 2; c.rotation.x = -Math.asin(clamp(zc / rod, -1, 1)); } }; sp.after(0);
    const T = new THREE.Group(), gm = M({ color: 0xaeb8c1, metalness: .5 }), gr = kind => { const ng = S.ice.gears.length; for (let k = 0; k < Math.min(ng, 7); k++) for (const [dy, r, f] of [[.05, .035 + k * .006, 0], [-.06, .085 - k * .006, 1]]) { const g = new THREE.Group(); gear(g, r, .022, gm); g.rotation.y = Math.PI / 2; const h = new THREE.Group(); h.add(g); h.position.set((k - ng / 2) * .045, dy, 0); T.add(h); spin(h, f ? P => -(P.rpmW || P.rpm || 0) * Math.PI / 30 / (S.ice.gears[(P.gear || 1) - 1] || 1) : P => (P.rpmW || P.rpm || 0) * Math.PI / 30, 'x'); } T.add(mesh(cx(.125, ng * .045 + .1, 28), tr)); };
    gr();
    let eAt, tAt, pts, ty = y;
    if (lay === 'fwd') { E.rotation.y = Math.PI / 2; E.position.set(-.1, y, -.16); T.rotation.y = Math.PI / 2; T.position.set(-.06, y - .02, .3); eAt = [-.1, y, -.16]; tAt = [-.06, y, .3]; pts = [[-.2, y + .2, -.1], [-.28, y - .05, -.05], [.1, .2, 0], [L * .3, .2, .05], [L * .75, .22, .15], [m(v.OL - v.fo) - .25, .27, .4]]; }
    else if (lay === 'front') { E.position.set(.1, y + .02, 0); T.position.set(.62, y - .02, 0); eAt = [.1, y, 0]; tAt = [.62, y, 0]; pts = [[.05, y - .08, .22], [.35, .18, .2], [L * .5, .2, .16], [L * .8, .22, .2], [L + .1, .3, .35], [m(v.OL - v.fo) - .25, .3, .5]]; }
    else { E.position.set(L - .72, y + .02, 0); T.position.set(L - .12, y, 0); eAt = [L - .72, y, 0]; tAt = [L - .12, y, 0]; pts = [[L - .75, y + .05, .28], [L - .45, y + .12, .3], [L - .1, y + .2, .26], [L + .3, y + .2, .2], [m(v.OL - v.fo) - .3, y + .2, .15]]; }
    body.add(E, T);
    if (lay === 'front') { const p = new THREE.Group(), x0 = .85, x1 = L - .12; p.position.set((x0 + x1) / 2, y - .03, 0); p.add(mesh(cx(.034, x1 - x0, 18), M({ color: 0xc9d1d8 })), mesh(bx((x1 - x0) * .96, .075, .012), M({ color: 0xffffff, emissive: 0x555555 }))); body.add(p); spin(p, P => wA(P, 1) * S.ice.final, 'x'); }   // プロペラシャフト
    for (const j of [0, 1]) if (drv[j]) { const dy = m(v.tr), g = new THREE.Group(); g.position.set(j ? L : 0, dy, 0); gear(g, .11, .035); body.add(g); spin(g, P => wA(P, j)); body.add(mesh(new THREE.SphereGeometry(.15, 24, 16), glass({ opacity: .16 }), j ? L : 0, dy, 0)); shaft(j, dy, 0); }   // 最終減速
    body.add(mesh(tube(pts, .028), exh)); const c0 = new THREE.CatmullRomCurve3(pts.map(p => new V3(...p)), false, 'catmullrom', .15), pc = c0.getPointAt(.3), tn = c0.getTangentAt(.3), cb = mesh(new THREE.CylinderGeometry(.062, .062, .24, 24), cat, pc.x, pc.y, pc.z); cb.quaternion.setFromUnitVectors(new V3(0, 1, 0), tn); if (cls !== 'f2004') body.add(cb);   // 当時の F1 に触媒はない
    const pe = c0.getPointAt(.82); if (cls !== 'f2004') body.add(mesh(cx(.085, .36, 24), glass({ opacity: .5 }), pe.x - .1, pe.y, pe.z));
    const rx = -m(v.fo) + .17; body.add(mesh(bx(.045, m(v.Ht) * .24, m(v.Wd) * .4), rad, rx, m(v.gc) + m(v.Ht) * .2, 0));
    const X = P => P.ext?.it, up = (it, u) => { it.up = u; };
    up(item('eng', 'エンジン（ヘッド）', ICE.Th, at(eAt[0], eAt[1], eAt[2]), [hot], P => X(P)?.Th, P => `${fx(P.rpm)}rpm・${fx((P.Pbrk || 0) / 1000)}kW`, 1.6), .36);
    up(item('oil', 'エンジンオイル', ICE.To, at(...eAt), [oil], P => X(P)?.To, () => '', 1.6), -.16);
    item('cool', '冷却水', ICE.Tc, at(rx, m(v.gc) + m(v.Ht) * .2, 0), [rad, blk], P => X(P)?.Tc, P => X(P)?.fan ? 'ファン作動' : '', 1.6);
    item('tr', '変速機の油', ICE.Ttr, at(...tAt), [tr], P => X(P)?.Ttr, P => `${P.gear}速`, 1.4);
    item('exh', '排気', ICE.Te, at(...pe.toArray()), [exh], P => X(P)?.Te, () => '', 2); if (cls !== 'f2004') item('cat', '触媒', ICE.Tcat, at(...pc.toArray()), [cat], P => X(P)?.Tcat, () => '', 1.4);
  }

  // ---- 視点 ----
  function fit() { return cam.aspect < 1.45 ? 1.45 / Math.max(cam.aspect, .5) : 1; }
  function view0(top, now) { touched = !!top; const h = home, d = h.d * fit() * (top ? 1.1 : 1.05), p = top ? new V3(h.t.x + .01, h.t.y + d, 0) : h.t.clone().add(new V3(-.62, .42, .66).normalize().multiplyScalar(d)); go(h.t.clone(), p, now); }
  function go(t, p, now) { if (now) { orb.target.copy(t); cam.position.copy(p); fly = null; } else fly = { t0: performance.now(), a: orb.target.clone(), b: cam.position.clone(), t, p }; }
  const wp = new V3();
  function goto(it) { touched = true; it.at.getWorldPosition(wp); const dir = cam.position.clone().sub(orb.target).normalize(); if (/^(ty|br)/.test(it.id)) dir.set(-.45, .3, Math.sign(wp.z || 1)).normalize(); go(wp.clone(), wp.clone().addScaledVector(dir, it.near)); }

  // ---- 毎回の更新 ----
  const col = new THREE.Color(), a0 = new V3(), a1 = new V3(), Z = new V3(0, 0, 1);
  function pose(P, src) {
    body.position.copy(src.bodyG.position); body.quaternion.copy(src.bodyG.quaternion); body.updateMatrixWorld(true);
    wheels.forEach((w, i) => { const s = src.wheels[i]; w.wg.position.copy(s.wg.position); w.st.rotation.y = s.st.rotation.y; w.hb.rotation.x = s.hb.rotation.x;
      if (w.ds) { a0.set(w.ds.x, w.ds.y, w.ds.z).applyMatrix4(body.matrixWorld).sub(w.wg.position); a1.set(0, 0, w.ds.z > 0 ? -.05 : .05); w.ds.o.position.copy(a0).add(a1).multiplyScalar(.5); w.ds.o.scale.z = a0.distanceTo(a1); w.ds.o.quaternion.setFromUnitVectors(Z, a1.clone().sub(a0).normalize().multiplyScalar(w.ds.z > 0 ? 1 : -1)); }
      const fxw = P?.fxw[i] || 0, fyw = P?.fyw[i] || 0, F = Math.hypot(fxw, fyw), l = F / (P ? P.m * 9.81 / 4 : 1) * .8; w.ar.visible = l > .03;
      if (w.ar.visible) { w.ar.rotation.y = Math.atan2(-fyw, -fxw); w.rod.scale.x = l; w.rod.position.x = l / 2; w.tip.position.x = l; const u = P.use[i]; w.am.color.set(u > .95 ? 0xff5a4f : u > .8 ? 0xffb52e : 0xffffff); } });
  }
  function scales(P) {   // 車ごとに決まる目盛り（タイヤの温度の窓、ブレーキのフェード）
    const ty = P.ext?.ty?.K, br = P.ext?.br?.B; for (const it of items) { if (ty && it.id.startsWith('ty')) it.sc = [ty.win[0] - 30, (ty.win[0] + ty.win[1]) / 2, ty.win[1] + 5, ty.win[1] + 40]; if (br && it.id.startsWith('br')) it.sc = [30, br.on * .5, br.on, br.full]; }
  }
  function colors(P, ui) {
    for (const it of items) { const T = P ? it.get(P) : NaN; it.T = T; it.sc ? heat(T, it.sc, col) : col.copy(GREY); for (const x of it.mats) { x.color.copy(col); x.emissive.copy(col).multiplyScalar(Number.isFinite(T) ? .28 : 0); }
      if (ui) { const s = it.b.children, t = Number.isFinite(T) ? fx(T) + '℃' : '—', u = P ? it.sub(P) : ''; if (s[1].textContent !== t) s[1].textContent = t; if (s[2].textContent !== u) s[2].textContent = u; it.b.style.setProperty('--c', '#' + col.getHexString()); } }
  }
  function tags(w, h) {
    const put = []; for (const it of items) { const s = it.tag.style; if (!Number.isFinite(it.T)) { s.display = 'none'; continue; }
      it.at.getWorldPosition(wp); wp.y += it.up || 0; wp.project(cam); const x = (wp.x + 1) / 2 * w, y = (1 - wp.y) / 2 * h;
      if (wp.z > 1 || x < 14 || y < 8 || x > w - 14 || y > h - 8 || put.some(p => Math.abs(p[0] - x) < 44 && Math.abs(p[1] - y) < 17)) { s.display = 'none'; continue; }
      put.push([x, y]); s.display = ''; s.left = x + 'px'; s.top = y + 'px'; const t = fx(it.T) + '℃'; if (it.tag.textContent !== t) it.tag.textContent = t; s.color = '#' + heat(it.T, it.sc, col).lerp(WHITE, .35).getHexString(); }
  }
  const WHITE = new THREE.Color(0xffffff);

  function size() { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; const a = cam.aspect; R.setPixelRatio(Math.min(devicePixelRatio || 1, opt.light() ? 1 : 1.5)); R.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); if (home && !touched && Math.abs(a - cam.aspect) > .02) view0(false, true); last = 0; if (drag) R.render(scene, cam); }
  // ---- 欄の出し入れと大きさ ----
  const H = document.documentElement, app = document.querySelector('main.app'), phone = matchMedia('(max-width:900px)');
  const cls = (e, k, v) => { if (e.classList.contains(k) !== !!v) e.classList.toggle(k, !!v); };   // 変わるときだけ書く（下の MutationObserver が回り続けないように）
  const grip = (id, label) => { const g = document.createElement('div'); g.id = id; g.className = 'xrGrip'; g.hidden = true; g.tabIndex = 0; g.setAttribute('role', 'separator'); g.setAttribute('aria-label', label); g.title = 'ドラッグで大きさを変える（ダブルクリックで元の大きさ）'; return g; };
  const g1 = grip('xrG1', '実車と透視の境目'), g2 = grip('xrG2', '3Dと下（右）の欄の境目'); view.appendChild(g1); document.body.appendChild(g2);
  function layout() {
    const sim = document.body.classList.contains('sim'), dash = sim && H.classList.contains('uiDash'), mov = opt.movieBusy();
    vis = { m: showM || !sim || mov, x: open, l: showL || !dash }; if (!vis.m && !vis.x && !vis.l) vis.m = true;
    const noView = !vis.m && !vis.x; cls(H, 'xrNoView', noView); cls(H, 'xrNoLog', !vis.l);
    H.style.setProperty('--asW', cfg.asW ? clamp(cfg.asW, 280, Math.max(280, innerWidth - 320)) + 'px' : '400px');
    const fill = phone.matches && dash && vis.l && !noView && cfg.asH > 0; cls(H, 'xrFill', fill); if (fill) H.style.setProperty('--asH', clamp(cfg.asH, 150, Math.max(150, app.clientHeight - 160)) + 'px');
    const w = view.clientWidth, h = view.clientHeight, side = w > h * 1.15, both = vis.m && vis.x;
    cls(view, 'xrSide', both && side); cls(view, 'xrStack', both && !side); cls(view, 'xrBig', vis.x && !vis.m);
    view.style.setProperty('--xs', cfg.xs * 100 + '%'); view.style.setProperty('--xt', cfg.xt * 100 + '%'); view.style.setProperty('--xpx', cfg.xt * h + 'px');
    box.hidden = !vis.x; g1.hidden = !both; cls(g1, 'v', side); cls(g1, 'h', !side);
    // 3Dと欄の境目：PC はいつでも、スマホは走行中の計器の欄だけ
    const r = view.getBoundingClientRect(); g2.hidden = !H.classList.contains('ui') || noView || !vis.l || !r.width || (phone.matches && !dash) || mov;
    if (!g2.hidden) { const p = phone.matches; cls(g2, 'v', !p); cls(g2, 'h', p); Object.assign(g2.style, p ? { left: r.left + 'px', width: r.width + 'px', top: r.bottom + 'px', height: '' } : { left: r.right + 'px', width: '', top: r.top + 'px', height: r.height + 'px' }); }
    // 入り切りのボタンは、いま見えている欄に置く
    const to = vis.m ? ovl : vis.x ? box.querySelector('.xrTop') : document.querySelector('#uiFoot') || ovl; if (seg.parentNode !== to) { if (to === ovl) to.append(seg); else to.prepend(seg); }
    box.querySelector('.xrTop b').hidden = seg.parentNode === box.querySelector('.xrTop');
    for (const b of seg.children) { const v = vis[b.dataset.w]; cls(b, 'on', v); b.setAttribute('aria-pressed', v); }
    q('slow').setAttribute('aria-pressed', cfg.slow);
  }
  function set(v) {
    if (v && !R) try { init(); } catch (e) { R = null; opt.toast('この端末では、2つ目の3D表示を作れませんでした'); return; }
    open = v; sig = ''; layout();
  }
  seg.onclick = e => {
    const k = e.target.closest('button')?.dataset.w; if (!k) return; e.stopPropagation(); const n = { ...vis, [k]: !vis[k] };
    if (document.body.classList.contains('sim') && !n.m && !n.x && !(n.l && H.classList.contains('uiDash'))) return opt.toast('どれか1つは表示しておきます');
    if (k === 'm') showM = n.m; else if (k === 'l') showL = n.l; else return set(n.x); layout();
  };
  box.querySelector('.xrTop').addEventListener('click', e => { const a = e.target.closest('button')?.dataset.a; if (a === 'x') { showM = true; set(false); } else if (a === 'slow') { cfg.slow = !cfg.slow; save(); layout(); } else if (a === 'home') view0(false); else if (a === 'top') view0(true); });
  // 境目を動かす：ドラッグ、矢印キー、ダブルクリックで元の大きさ
  function move(g, x, y) {
    if (g === g1) { const r = view.getBoundingClientRect(); if (g.classList.contains('v')) cfg.xs = clamp((r.right - x) / r.width, .15, .85); else cfg.xt = clamp((r.bottom - y) / r.height, .2, .85); }
    else { const r = app.getBoundingClientRect(); if (phone.matches) cfg.asH = clamp(r.bottom - y, 150, Math.max(150, r.height - 160)); else cfg.asW = clamp(r.right - x, 280, Math.max(280, r.width - 320)); }
    layout();
  }
  for (const g of [g1, g2]) {
    g.addEventListener('pointerdown', e => { if (e.button > 0) return; e.preventDefault(); e.stopPropagation(); g.setPointerCapture(e.pointerId); g.focus({ preventScroll: true }); drag = true; g.classList.add('on'); });
    g.addEventListener('pointermove', e => { if (drag && g.hasPointerCapture(e.pointerId)) move(g, e.clientX, e.clientY); });
    g.addEventListener('lostpointercapture', () => { drag = false; g.classList.remove('on'); save(); });
    g.addEventListener('dblclick', () => { if (g === g1) { cfg.xs = .5; cfg.xt = .58; } else cfg[phone.matches ? 'asH' : 'asW'] = 0; save(); layout(); });
    g.addEventListener('keydown', e => { const d = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); const r = g.getBoundingClientRect(); move(g, r.left + r.width / 2 + d[0], r.top + r.height / 2 + d[1]); save(); });
  }
  new ResizeObserver(layout).observe(view); new ResizeObserver(() => { if (R && open) size(); }).observe(host);
  new ResizeObserver(() => { if (drag && vis.m) opt.redraw(); }).observe(view.querySelector('#vp'));   // 動かしている間、大きさが変わった直後に描き直して、ちらつきを防ぐ
  const mo = new MutationObserver(layout); mo.observe(H, { attributes: true, attributeFilter: ['class', 'data-view'] }); mo.observe(document.body, { attributes: true, attributeFilter: ['class'] }); addEventListener('resize', layout);
  layout();

  return {
    get open() { return open; }, set,
    /** 実車の3Dを描く必要があるか（表示を消している間は描かない） */
    get main() { return vis.m; },
    /** src: { S, run（走っていないときは null）, bodyG, wheels } */
    frame(now, src) {
      if (!open || !host.clientWidth) return; if (now - last < (opt.light() ? 48 : 31)) return; const el = Math.min((now - last) / 1000, .1); last = now;
      if (now - sigT > 400 || !sig) { sigT = now; const s = src.S.cls + opt.bodyKey() + JSON.stringify([src.S.veh, src.S.comps, src.S.ice]); if (s !== sig) { sig = s; build(src.S); lastRun = lastP = null; } }
      const P = src.run?.P || null; if (P) lastP = P;   // 止めた後は、最後の温度を残す（車や部品を変えたら消す）
      if (P) { if (src.run !== lastRun) { lastRun = src.run; lastT = src.run.t; scales(P); }
        const adv = Math.max(0, src.run.t - lastT), dt = Math.min(adv, el); lastT = src.run.t;   // 再生速度を上げても、回転の見た目は速くしすぎない
        const real = !cfg.slow; for (const s of spins) { s.a = (s.a + s.rate(P) * dt * (real ? 1 : SLOW)) % (Math.PI * 2000); if (s.kind === 'x') s.o.rotation.x = s.a; else s.o.rotation.z = s.a; s.after?.(s.a); } }
      pose(P, src); const ui = now - lastUi > 200; if (ui) lastUi = now; colors(lastP, ui);
      if (fly) { const k = clamp((performance.now() - fly.t0) / 450, 0, 1), e = k * k * (3 - 2 * k); orb.target.lerpVectors(fly.a, fly.t, e); cam.position.lerpVectors(fly.b, fly.p, e); if (k >= 1) fly = null; }
      orb.update(); const nr = clamp(cam.position.distanceTo(orb.target) * .05, .002, .05); if (Math.abs(nr / cam.near - 1) > .1) { cam.near = nr; cam.updateProjectionMatrix(); }   // 寄るほど手前の切れ目も近くする
      R.render(scene, cam); tags(host.clientWidth, host.clientHeight);
    },
  };
}
