// 軽くてよく見える景色の部品（2026-12-24）：色の仕上げ、木、遠くの山と雲、草地。描画だけで、計算には関わらない。外部の画像は使わず、すべて使う時に描く。
// 「画質」の「新しい景色」を外すと使わない（look.js・scenery.js の opt.nature）。
import * as THREE from 'three';
const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
// 1. 色の仕上げ：明るさの変換（ACES）の最後に数行足したものを、three の CustomToneMapping として用意する。描く回数は増えない
export function grade() {
  const k = 'tonemapping_pars_fragment', C = THREE.ShaderChunk; if (C[k].includes('evGrade')) return;
  C[k] = C[k].replace('vec3 CustomToneMapping( vec3 color ) { return color; }', `vec3 evGrade(vec3 c){float l=dot(c,vec3(.2126,.7152,.0722));c=mix(vec3(l),c,.94);c=mix(c,c*c*(3.-2.*c),.22);return clamp(mix(c*vec3(.97,1.,1.05),c*vec3(1.05,1.01,.94),smoothstep(.1,.7,l)),0.,1.);}
vec3 CustomToneMapping( vec3 color ) { return evGrade( ACESFilmicToneMapping( color ) ); }`);
}
// 2. 木：1本を板2枚三角形にし、描いた木の絵を貼る。板はいつもカメラを向く
let TT = null;
export function treeTex() {
  if (TT) return TT; const R = rng(11), cw = 256, H = 512, cv = document.createElement('canvas'); cv.width = cw * 6; cv.height = H; const x = cv.getContext('2d');
  const dab = (a, b, r, h, s, l) => { x.fillStyle = `hsl(${h} ${s}% ${l}%)`; x.beginPath(); x.ellipse(a, b, r, r * .55, R() * 3.1, 0, 7); x.fill(); };
  const trunk = (cx, w, top) => { const g = x.createLinearGradient(cx - w, 0, cx + w, 0); g.addColorStop(0, '#2b231b'); g.addColorStop(.6, '#5a4a39'); g.addColorStop(1, '#3a3026'); x.fillStyle = g; x.beginPath(); x.moveTo(cx - w, H); x.lineTo(cx - w * .4, top); x.lineTo(cx + w * .4, top); x.lineTo(cx + w, H); x.fill(); };
  for (let v = 0; v < 2; v++) {   // 針葉樹
    const cx = cw * (v + .5); trunk(cx, 9, 60); for (let i = 0; i < 46; i++) { const t = i / 45, y = H - 62 - t * (H - 80), w = (1 - t) ** .85 * (92 + v * 14) * (.78 + R() * .34) + 5;
      for (let j = 0; j < 150 * (1 - t) + 26; j++) { const u = R() * 2 - 1, e = Math.abs(u), d = R(); dab(cx + u * w, y + e * 17 + d * 17, 3 + R() * 4, 100 + R() * 28, 26 + R() * 14, 9 + (1 - d) * 15 + e * 5 + R() * 5); } } }
  for (let v = 2; v < 4; v++) {   // 広葉樹：葉のかたまりを奥から手前へ。上ほど明るく、すき間は暗く
    const cx = cw * (v + .5); trunk(cx, 11, 230); x.strokeStyle = '#3b3026'; x.lineWidth = 7; for (const q of [-55, 48]) { x.beginPath(); x.moveTo(cx, 370); x.quadraticCurveTo(cx + q * .4, 300, cx + q, 230); x.stroke(); }
    const B = []; for (let i = 0; i < 34; i++) { const a = R() * 6.3, r = Math.sqrt(R()); B.push([cx + Math.cos(a) * r * 80, 190 + Math.sin(a) * r * (v === 2 ? 125 : 100), 26 + R() * 22]); } B.sort((p, q) => p[2] - q[2] + (p[1] - q[1]) * -.05);
    for (const [bx, by, br] of B) for (let j = 0; j < 210; j++) { const a = R() * 6.3, r = Math.sqrt(R()) * br, dx = Math.cos(a) * r, dy = Math.sin(a) * r * .8, up = -dy / br, hi = (330 - by) / 330; const X = Math.max(cw * v + 5, Math.min(cw * (v + 1) - 5, bx + dx)); dab(X, by + dy, 2.4 + R() * 3.4, 74 + R() * 26, 30 + R() * 16, 11 + 9 * hi + 11 * Math.max(0, up) + R() * 8); } }
  // 近くの木に使う、枝先の葉のかたまり（4 針葉樹、5 広葉樹）
  for (let j = 0; j < 5200; j++) { const t = R(), u = (R() * 2 - 1) * (1 - t * .75); dab(cw * 4.5 + u * 112, 60 + t * 400, 2.2 + R() * 3.4, 98 + R() * 30, 24 + R() * 14, 10 + R() * 17 + t * 5); }
  for (let j = 0; j < 6000; j++) { const a = R() * 6.3, r = Math.sqrt(R()) * (.78 + .22 * Math.sin(a * 5 + 1)); dab(cw * 5.5 + Math.cos(a) * r * 112, 256 + Math.sin(a) * r * 225, 2.6 + R() * 3.8, 74 + R() * 26, 30 + R() * 16, 12 + R() * 16); }
  // 透明な所にも葉の色を入れて、縮小したときの黒い縁を防ぐ
  const im = x.getImageData(0, 0, cv.width, H), D = im.data, o = new Uint8Array(D.length); for (let j = 0; j < H; j++) for (let i = 0; i < cv.width; i++) { const a = (j * cv.width + i) * 4, b = ((H - 1 - j) * cv.width + i) * 4, z = D[a + 3] > 90; o[b] = z ? D[a] : 44; o[b + 1] = z ? D[a + 1] : 56; o[b + 2] = z ? D[a + 2] : 26; o[b + 3] = D[a + 3]; }
  const t = new THREE.DataTexture(o, cv.width, H, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 2; t.needsUpdate = true; return TT = t;
}
export function treeMat(sunDir) {
  const mt = new THREE.MeshBasicMaterial({ map: treeTex(), alphaTest: .42, side: THREE.DoubleSide, color: 0xffffff });
  mt.onBeforeCompile = s => { s.uniforms.uSun = { value: sunDir };
    s.vertexShader = 'attribute float aV;uniform vec3 uSun;varying vec3 vL;\n' + s.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv=vec2((uv.x+aV)/6.,uv.y);')
      .replace('#include <project_vertex>', `vec4 c4=modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.);vec3 dv=cameraPosition-c4.xyz;float sx=length(instanceMatrix[0].xyz),sy=length(instanceMatrix[1].xyz);vec3 rt=normalize(vec3(dv.z,0.,-dv.x));vec3 n=normalize(dv);float st=smoothstep(.45,.9,n.y);vec3 up=normalize(mix(vec3(0.,1.,0.),cross(n,rt),st));
vec3 wp=c4.xyz+rt*position.x*sx+up*position.y*sy;vec4 mvPosition=viewMatrix*vec4(wp,1.);gl_Position=projectionMatrix*mvPosition;vL=vec3(uv.x*2.-1.,dot(rt,uSun),dot(normalize(vec3(dv.x,0.,dv.z)),uSun));`);
    s.fragmentShader = 'varying vec3 vL;\n' + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
float lit=clamp(.5+.55*vL.x*vL.y+.38*vL.z,0.,1.);diffuseColor.rgb*=mix(vec3(.95,.98,1.25),vec3(3.3,2.65,2.1),lit);diffuseColor.rgb=mix(vec3(dot(diffuseColor.rgb,vec3(.3,.59,.11))),diffuseColor.rgb,.78);`); };
  return mt;
}
export function treeGeo(L) { const g = new THREE.PlaneGeometry(1, 1).translate(0, .5, 0); g.setAttribute('aV', new THREE.InstancedBufferAttribute(new Float32Array(L.map(p => p[6])), 1)); return g; }
// 道のすぐ脇の木：葉のかたまりの板を立体に並べる（1本 70〜130 三角形）。向きが固定なので、横を通っても絵が回って見えない
export function nearTree(kind) {
  const R = rng(31 + kind), p = [], n = [], uv = [], ix = [], cell = 4 + kind, H = kind ? 8 : 10.5, v = new THREE.Vector3();
  const card = (o, a, b, w, h) => { const i = p.length / 3; for (const [s, t] of [[-.5, 0], [.5, 0], [.5, 1], [-.5, 1]]) { v.copy(o).addScaledVector(a, s * w).addScaledVector(b, t * h); p.push(v.x, v.y, v.z); v.y -= H * (kind ? .5 : .3); v.y *= .6; v.normalize(); n.push(v.x, v.y, v.z); uv.push((cell + s + .5) / 6, kind ? t : 1 - t); } ix.push(i, i + 1, i + 2, i, i + 2, i + 3); };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  if (!kind) for (let k = 0; k < 10; k++) { const t = k / 9, m = k < 7 ? 6 : 4; for (let j = 0; j < m; j++) { const a = (j + k * .5 + R() * .3) / m * 6.283, L = (2 * (1 - t) ** .85 + .75) * (.8 + R() * .4); card(V(0, 1.9 + t * (H - 3), 0), V(-Math.sin(a), 0, Math.cos(a)), V(Math.cos(a), -.62 + t * .35 + R() * .25, Math.sin(a)).normalize(), L * 1.05, L); } }
  if (!kind) for (const a of [0, 1.57]) card(V(0, H - 2.2, 0), V(Math.cos(a), 0, Math.sin(a)), V(0, 1, 0), 1.1, 2.3);
  else for (let k = 0; k < 26; k++) { const y = 1 - 2 * (k + .5) / 26, a = k * 2.4, r = Math.sqrt(1 - y * y), d = V(Math.cos(a) * r, y, Math.sin(a) * r), t = V(-Math.sin(a), R() - .5, Math.cos(a)).normalize(), b = V().crossVectors(d, t).normalize().addScaledVector(d, R() * .7 - .35).normalize(), w = 1.9 + R() * .7; card(V(0, 4.9, 0).add(d.clone().multiply(V(1.55, 2.1, 1.55))).addScaledVector(b, -w / 2), t, b, w, w); }
  for (let j = 0; j < 6; j++) { const i = p.length / 3; for (const [q, y, r] of [[j, 0, .2], [j + 1, 0, .2], [j + 1, H * .75, .07], [j, H * .75, .07]]) { const a = q / 6 * 6.283; p.push(Math.cos(a) * r, y, Math.sin(a) * r); n.push(Math.cos(a), 0, Math.sin(a)); uv.push(.5 / 6 + (q - j - .5) * .004, .01 + y / H * .05); } ix.push(i, i + 1, i + 2, i, i + 2, i + 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix); return g;
}
export function nearMat(sunDir) {
  const mt = new THREE.MeshBasicMaterial({ map: treeTex(), alphaTest: .42, side: THREE.DoubleSide });
  mt.onBeforeCompile = s => { s.uniforms.uSun = { value: sunDir };
    s.vertexShader = 'uniform vec3 uSun;varying float vN;varying float vD;varying float vH;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvN=dot(normalize(mat3(instanceMatrix)*normal),uSun);vD=length(position.xz);vH=position.y;');
    s.fragmentShader = 'varying float vN;varying float vD;varying float vH;\n' + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
float lit=clamp(.45+.55*vN,0.,1.);diffuseColor.rgb*=mix(vec3(.95,.98,1.25),vec3(3.3,2.65,2.1),lit)*mix(.55,1.05,smoothstep(.2,2.,vD))*mix(.58,1.12,smoothstep(.5,8.,vH));diffuseColor.rgb=mix(vec3(dot(diffuseColor.rgb,vec3(.3,.59,.11))),diffuseColor.rgb,.78);`); };
  return mt;
}
// 3. 遠景：山と森の帯、薄い雲。空と同じくカメラについて動く（三角形は合計で約2300）
const fbm = (w, h, s, oct = 5) => { const o = new Float32Array(w * h), R = rng(s); let amp = 1, sum = 0; for (let k = 0, c = 4; k < oct; k++, c *= 2, amp *= .55) { const g = Float32Array.from({ length: c * c }, R); sum += amp; for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const x = i / w * c, y = j / h * c, a = x | 0, b = y | 0, f = x - a, q = y - b, u = f * f * (3 - 2 * f), v = q * q * (3 - 2 * q), G = (m, n) => g[(n % c) * c + m % c]; o[j * w + i] += amp * ((G(a, b) * (1 - u) + G(a + 1, b) * u) * (1 - v) + (G(a, b + 1) * (1 - u) + G(a + 1, b + 1) * u) * v); } } return o.map(v => v / sum); };
export function backdrop(sunDir, renderer, sky) {
  const g = new THREE.Group(), n = 256, d = new Uint8Array(n * n), F = fbm(n, n, 5); F.forEach((v, i) => d[i] = v * 255); const t = new THREE.DataTexture(d, n, n, THREE.RedFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  const mk = (geo, fs, o, tr) => { const q = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { t: { value: t }, s: { value: sunDir } }, vertexShader: 'varying vec3 d;varying vec3 vc;attribute vec3 color;void main(){d=position;vc=color;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: `uniform sampler2D t;uniform vec3 s;varying vec3 d;varying vec3 vc;void main(){${fs}\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}`, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: !!tr })); q.frustumCulled = false; q.renderOrder = o; g.add(q); return q; };
  const cloud = mk(new THREE.SphereGeometry(1, 32, 12, 0, 7, 0, 1.56), 'vec3 q=normalize(d);vec2 u=q.xz/(q.y+.16)*.23;float a=texture2D(t,u).r*.62+texture2D(t,u*2.7+.3).r*.38;float c=smoothstep(.47,.68,a);float g=pow(max(dot(q,s),0.),6.);gl_FragColor=vec4(mix(vec3(1.7,1.6,1.5),vec3(4.2,3.4,2.6),clamp(.35+c*.4+g,0.,1.)),c*.85*smoothstep(.05,.3,q.y));', -99, 1);
  // 空と雲は最初に1回だけ6面の絵に焼く（地平線より下は、山すそと同じかすみの色）。毎回の空の計算が、絵を1回読むだけになる
  { const es = new THREE.Scene(), rt = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType, generateMipmaps: false }), cc = new THREE.CubeCamera(.1, 3000, rt); g.remove(cloud); cloud.scale.setScalar(400); sky.visible = true; sky.position.set(0, 0, 0); es.add(sky, cloud); cc.update(renderer, es); es.remove(sky, cloud);
    const b = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({ uniforms: { c: { value: rt.texture } }, vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'uniform samplerCube c;varying vec3 d;void main(){gl_FragColor=vec4(textureCube(c,d).rgb*mix(vec3(.62,.68,.74),vec3(.2,.33,.56),smoothstep(0.,.5,normalize(d).y)),1.);\nif(normalize(d).y<-.03)gl_FragColor.rgb=vec3(.26,.33,.31);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}', side: THREE.BackSide, depthTest: false, depthWrite: false })); b.frustumCulled = false; b.renderOrder = -100; g.add(b); }
  const ring = (e0, e1, sd, f, c0, c1) => { const R = rng(sd), ph = Array.from({ length: 7 }, () => R() * 6.3), N = 360, p = [], c = [], ix = []; for (let i = 0; i <= N; i++) { const a = i / N * 2 * Math.PI; let h = 0; for (let k = 0; k < 7; k++) h += Math.sin(a * f[k] + ph[k]) / (1 + k * .8); const e = e0 + (e1 - e0) * (.5 + h * .2); p.push(Math.cos(a), -.05, Math.sin(a), Math.cos(a), Math.max(.003, e), Math.sin(a)); c.push(...c0, ...c1); if (i < N) ix.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3); } const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); q.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); q.setIndex(ix); return q; };
  const fs = 'float h=texture2D(t,vec2(atan(d.z,d.x)*9.,d.y*14.)).r;gl_FragColor=vec4(vc*(.8+.4*h),1.);';
  mk(ring(.03, .14, 3, [2, 3, 5, 9, 14, 22, 37], [.5, .6, .68], [.2, .29, .38]), fs, -98); mk(ring(.012, .07, 8, [3, 5, 8, 13, 24, 61, 97], [.26, .33, .31], [.055, .09, .06]), fs, -97);
  return g;
}
// 4. 草地：同じ絵を大きな目でもう一度重ね、くり返しの模様とのっぺり感を消す。遠くは明るく乾いた色へ
export function field(m0) { const mt = new THREE.MeshLambertMaterial({ map: m0.map, color: m0.color, side: m0.side }); m0.dispose(); mt.name = 'field'; mt.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
{vec3 a=textureLod(map,mat2(.5,-.866,.866,.5)*vMapUv*.071,2.).rgb,b=textureLod(map,mat2(.8,.6,-.6,.8)*vMapUv*.0123+.37,3.).rgb;float k=a.g*2.2+b.g*2.6;
#ifdef USE_FOG
k=mix(k,.95,smoothstep(250.,900.,vFogDepth));   // 上空からは、くり返しの縞が見えるので均す
#endif
diffuseColor.rgb*=mix(vec3(.95,1.,.85),vec3(2.,1.8,1.45),clamp(k-.55,0.,1.));}`).replace('#include <emissivemap_fragment>', 'diffuseColor.rgb=mix(vec3(dot(diffuseColor.rgb,vec3(.3,.59,.11))),diffuseColor.rgb,.8);totalEmissiveRadiance+=diffuseColor.rgb*vec3(.42,.46,.5);'); }; return mt; }
