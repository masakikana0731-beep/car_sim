// 見た目（光・空・影・画質）と、1コマを細かい時刻に分けて重ねる描き方（2026-12-22）。計算には関わらない。
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { grade, backdrop } from './nature.js';
import { softShadowEdge, createAO, envScene } from './shade.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

// 画質：px 画素の細かさの上限、sh 影の解像度、area 影の範囲[m]、trees 木の本数、body 車体の細かさ、bloom 光のにじみ
const DIR = new THREE.Vector3(-.46, .5, .62).normalize();   // 太陽の向き
export const LEVELS = {
  light: { n: '軽い', px: 1.25, sh: 1024, area: 9, trees: 700, tufts: 0, body: false, bloom: false },
  std: { n: '標準', px: 1.75, sh: 2048, area: 16, trees: 2200, tufts: 0, body: true, bloom: false },
  high: { n: '高', px: 2, sh: 4096, area: 30, trees: 5000, tufts: 26000, body: true, bloom: true },
};
const KEY = 'evsim.look.v1', ORDER = ['light', 'std', 'high'];
const phone = () => matchMedia('(pointer:coarse)').matches || matchMedia('(max-width:900px)').matches;

// 新しい景色（js/nature.js）のときの差し替え。木は板なので本数を増やしても軽い
const NATURE = { light: { trees: 4200, tufts: 0 }, std: { trees: 6500, tufts: 0 }, high: { trees: 9000, tufts: 0 } };
// 光と影の作り込み（js/shade.js）：影の範囲を木まで広げる。陰り（ao）は「高」だけ
const FX = { light: {}, std: { area: 32, sh: 2048, grass: .5 }, high: { area: 48, sh: 3072, grass: 1, ao: true } };
grade(); softShadowEdge();

export function createLook({ renderer, scene, sun, fills, view, ovl, onLevel, isSim }) {
  let cfg = { q: 'auto', fps: true, car: 'new', scn: 'new', fx: 'new' }; try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY)) }; } catch (e) { }
  if (cfg.q !== 'auto' && !LEVELS[cfg.q]) cfg.q = 'auto';
  let auto = phone() ? 'light' : 'high', forced = null;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } };
  const level = () => forced || (cfg.q === 'auto' ? auto : cfg.q), nat = () => cfg.scn !== 'off', fx = () => nat() && cfg.fx !== 'off', L = () => { const k = level(); return nat() ? { ...LEVELS[k], ...NATURE[k], nature: true, sunDir: DIR, ...(fx() ? { ...FX[k], fx: k !== 'light' } : {}) } : LEVELS[k]; };

  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .9;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  sun.color.set(0xfff3e2); sun.intensity = 2.7; sun.castShadow = true; sun.shadow.normalBias = .03; sun.shadow.bias = -.0003; scene.add(sun.target);
  for (const [l, i] of fills) l.intensity = i;
  // 空：環境の映り込みにも同じ空を使う（下半分は路面の色）
  const mkSky = r => { const s = new Sky(), u = s.material.uniforms; s.scale.setScalar(1000); u.turbidity.value = 3.2; u.rayleigh.value = r; u.mieCoefficient.value = .004; u.mieDirectionalG.value = .8; u.sunPosition.value.copy(DIR); return s; };
  const envs = {}, env = n => envs[n] ??= (() => { if (n === 2) { const pg = new THREE.PMREMGenerator(renderer), t = pg.fromScene(envScene(mkSky(.8)), 0, .1, 3000).texture; pg.dispose(); return t; } const es = new THREE.Scene(), g = new THREE.Mesh(new THREE.CircleGeometry(800, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x565a55 })); g.position.y = -4; if (n) { const belt = new THREE.Mesh(new THREE.CylinderGeometry(700, 700, 90, 48, 1, true), new THREE.MeshBasicMaterial({ color: 0x3d4a38, side: THREE.BackSide })); belt.position.y = 38; es.add(belt); }   // 車体に映る林の帯
    es.add(mkSky(.4), g); const pg = new THREE.PMREMGenerator(renderer), t = pg.fromScene(es, 0, .1, 3000).texture; pg.dispose(); return t; })();
  const sky = mkSky(1.25); sky.visible = false; sky.frustumCulled = false; sky.material.depthTest = false; sky.renderOrder = -100; scene.add(sky);
  const fog = new THREE.Fog(0xbccbd6, 160, 900); let bd = null;
  const setScn = () => { const n = nat(); renderer.toneMapping = n ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping; scene.environment = env(fx() ? 2 : +n); sun.intensity = fx() ? 3.7 : 2.7; sun.color.set(fx() ? 0xffe6c8 : 0xfff3e2); fog.color.set(n ? 0xb4c3cc : 0xbccbd6); if (n && !bd) { bd = backdrop(DIR, renderer, mkSky(1.25)); bd.visible = false; scene.add(bd); } if (!n) { if (bd) bd.visible = false; } };
  setScn();

  // ---- 光のにじみ（高画質）と、時刻を分けて重ねる描き方 ----
  let rtS = null, rtA = null, bloom = null; const out = new OutputPass(), osh = out.material, size = new THREE.Vector2();
  const add = new THREE.ShaderMaterial({ uniforms: { t: { value: null }, k: { value: 1 } }, vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'uniform sampler2D t;uniform float k;varying vec2 v;void main(){gl_FragColor=vec4(min(texture2D(t,v).rgb,vec3(60.))*k,k);}', blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false, depthWrite: false, transparent: true });
  osh.fragmentShader = osh.fragmentShader.replace(/(#elif defined\( AGX_TONE_MAPPING \)[\s\S]*?)#endif/, '$1#else\n gl_FragColor.rgb = CustomToneMapping( gl_FragColor.rgb );\n#endif');
  const quad = new FullScreenQuad(add), ao = createAO();
  const targets = () => { renderer.getDrawingBufferSize(size); if (!rtS || rtS.width !== size.x || rtS.height !== size.y) { rtS?.dispose(); rtA?.dispose(); bloom?.dispose(); rtS = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 }); rtS.depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType); rtA = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false }); bloom = new UnrealBloomPass(size.clone(), .16, .45, 1.6); } };
  const finish = (rt, glow) => { if (glow) { const a = renderer.autoClear; renderer.autoClear = false; bloom.render(renderer, null, rt, 0, false); renderer.autoClear = a; } out.renderToScreen = true; out.render(renderer, null, rt); };
  /** draw(k) で k 番目の時刻の絵に進めてからカメラを返す。n 枚を平均して画面に出す */
  function blend(n, draw, glow = L().bloom) {
    targets(); const ac = renderer.autoClear; renderer.autoClear = true;
    for (let k = 0; k < n; k++) { const cam = draw(k); renderer.setRenderTarget(rtS); renderer.render(scene, cam); add.uniforms.t.value = rtS.texture; add.uniforms.k.value = 1 / n; renderer.setRenderTarget(rtA); if (!k) { const c = renderer.getClearColor(new THREE.Color()), al = renderer.getClearAlpha(); renderer.setClearColor(0, 0); renderer.clear(); renderer.setClearColor(c, al); } renderer.autoClear = false; if (L().ao && cam.isPerspectiveCamera) ao.draw(renderer, rtS, rtA, cam, 1 / n); else quad.render(renderer); renderer.autoClear = true; }
    renderer.setRenderTarget(null); finish(rtA, glow); renderer.autoClear = ac;
  }
  function render(cam) { if (!(L().bloom && isSim())) { renderer.setRenderTarget(null); renderer.render(scene, cam); return; } if (L().ao && cam.isPerspectiveCamera) { blend(1, () => cam); return; } targets(); renderer.setRenderTarget(rtS); renderer.render(scene, cam); renderer.setRenderTarget(null); finish(rtS, true); }
  /** 描くための部品（シェーダー）を、画面を止めずに先に用意する */
  async function compile(cam) { if (!renderer.compileAsync) return; const rt = renderer.getRenderTarget(); let p; if (L().bloom && isSim()) { targets(); renderer.setRenderTarget(rtS); } else renderer.setRenderTarget(null); try { p = renderer.compileAsync(scene, cam); } finally { renderer.setRenderTarget(rt); } await Promise.race([p, new Promise(r => setTimeout(r, 20000))]).catch(() => { }); }
  function freeTargets() { ao.free(); rtS?.depthTexture?.dispose(); rtS?.dispose(); rtA?.dispose(); bloom?.dispose(); rtS = rtA = bloom = null; }

  function apply(first) {
    const l = L(); renderer.setPixelRatio(Math.min(devicePixelRatio, l.px)); const c = sun.shadow.camera, a = l.area; Object.assign(c, { left: -a, right: a, top: a, bottom: -a, near: 1, far: l.fx ? 260 : 160 }); c.updateProjectionMatrix();
    if (sun.shadow.mapSize.x !== l.sh) { sun.shadow.mapSize.set(l.sh, l.sh); sun.shadow.map?.dispose(); sun.shadow.map = null; } if (!first) onLevel(l);
  }
  /** 描く直前：空と太陽を車に合わせて動かす（影の範囲は画素の刻みにそろえて、ちらつきを抑える） */
  const f = new THREE.Vector3(), fw = new THREE.Vector3(); function frame(cam, focus, outdoor) {
    const n = nat(); if (bd) { bd.visible = outdoor && n; bd.position.copy(cam.position); bd.scale.setScalar(cam.isPerspectiveCamera ? cam.far * .5 : 400); } sky.visible = outdoor && !n; sky.position.copy(cam.position); sky.scale.setScalar(cam.isPerspectiveCamera ? cam.far * .55 : 500); scene.fog = outdoor ? fog : null; fog.near = (n ? 60 : 160) + cam.far * .1; fog.far = Math.max(n ? 1100 : 900, cam.far * 1.6);
    const st = L().area * 2 / L().sh * 8; const ah = L().fx ? L().area * .6 : 0; if (ah) { cam.getWorldDirection(fw); fw.y = 0; fw.normalize(); }   // 影の範囲は、見ている先へ寄せる
    f.set(Math.round((focus.x + fw.x * ah) / st) * st, focus.y, Math.round((focus.z + fw.z * ah) / st) * st); sun.target.position.copy(f); sun.position.copy(f).addScaledVector(DIR, ah ? 130 : 80); sun.target.updateMatrixWorld();
  }

  // ---- 画質の選択と fps ----
  const css = document.createElement('style'); css.textContent = `#lookPop{position:fixed;z-index:50;background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.22);padding:12px 14px;width:min(300px,calc(100vw - 16px));font-size:13px}#lookPop .seg{display:flex;margin:8px 0}#lookPop .seg button{flex:1;min-height:36px}#lookPop label{display:flex;gap:8px;align-items:center;min-height:36px}
#fpsTag{position:absolute;right:8px;top:50%;z-index:4;background:color-mix(in srgb,var(--bg) 85%,transparent);border-radius:6px;padding:2px 7px;font:500 12px "Space Grotesk",Inter,sans-serif;font-variant-numeric:tabular-nums;pointer-events:none;display:none}body.sim #fpsTag.on{display:block}`; document.head.append(css);
  const btn = document.createElement('button'); btn.className = 'btn'; btn.id = 'bLook'; btn.textContent = '画質'; btn.title = '描画の細かさと fps の表示'; btn.setAttribute('aria-haspopup', 'true'); ovl.append(btn);
  const tag = document.createElement('div'); tag.id = 'fpsTag'; view.append(tag);
  const pop = document.createElement('div'); pop.id = 'lookPop'; pop.hidden = true; document.body.append(pop);
  const draw = () => { pop.innerHTML = `<b>画質</b><div class="seg">${[['auto', '自動'], ...ORDER.map(k => [k, LEVELS[k].n])].map(([k, n]) => `<button data-q="${k}" class="${cfg.q === k ? 'on' : ''}">${n}</button>`).join('')}</div><label><input type="checkbox" ${cfg.fps ? 'checked' : ''}>走行中に fps を表示</label><label><input type="checkbox" data-o="car" ${cfg.car !== 'off' ? 'checked' : ''}>作り込んだ車体（外すと従来の車体）</label><label><input type="checkbox" data-o="scn" ${cfg.scn !== 'off' ? 'checked' : ''}>新しい景色（外すと従来の景色）</label><label><input type="checkbox" data-o="fx" ${cfg.fx !== 'off' ? 'checked' : ''} ${cfg.scn === 'off' ? 'disabled' : ''}>光と影の作り込み（新しい景色のときだけ）</label><p class="msg" style="margin:4px 0 0">いま：${L().n}。自動は、スマホなら「軽い」、PCなら「高」から始め、遅いときは1段下げます。</p>`; tag.classList.toggle('on', !!cfg.fps); };
  pop.onclick = e => { const b = e.target.closest('[data-q]'); if (b) { cfg.q = b.dataset.q; if (cfg.q === 'auto') auto = phone() ? 'light' : 'high'; save(); apply(); draw(); } }; pop.onchange = e => { const o = e.target.dataset.o; if (o) { cfg[o] = e.target.checked ? 'new' : 'off'; save(); if (o !== 'car') { setScn(); apply(true); } onLevel(L()); draw(); } else if (e.target.type === 'checkbox') { cfg.fps = e.target.checked; save(); draw(); } };
  btn.onclick = e => { e.stopPropagation(); if (!pop.hidden) { pop.hidden = true; return; } draw(); pop.hidden = false; const r = btn.getBoundingClientRect(); pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px'; };
  addEventListener('pointerdown', e => { if (!e.target.closest('#lookPop,#bLook')) pop.hidden = true; }); draw();
  let n = 0, t0 = 0, slow = 0;
  function tick(now) { if (!isSim() || document.hidden) { n = 0; t0 = now; slow = 0; return; } n++; if (now - t0 < 1000) return; if (now - t0 > 3000) { n = 0; t0 = now; return; } const fps = n * 1000 / (now - t0); tag.textContent = `${fps.toFixed(0)} fps・${L().n}`; n = 0; t0 = now;
    slow = fps < (auto === 'high' && L().ao ? 40 : 26) ? slow + 1 : 0; if (cfg.q === 'auto' && !forced && slow >= 4 && auto !== 'light') { auto = ORDER[ORDER.indexOf(auto) - 1]; slow = 0; apply(); } }
  apply(true);
  return { level, opt: cfg, get L() { return L(); }, frame, render, compile, blend, tick, freeTargets, force: q => { forced = q; apply(); } };
}
