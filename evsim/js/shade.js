// 光と影の作り込み（2026-12-28）：物のきわの陰り、木の影、車に映る景色、道ばたの草、路面の傷み。描画だけで、計算には関わらない。
// 「画質」の「光と影の作り込み」を外すと使わない（look.js・scenery.js の opt.fx）。外部の画像は使わず、すべて使う時に描く。
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const tex = (w, h, f, srgb = true) => { const c = document.createElement('canvas'); c.width = w; c.height = h; f(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };

// 1. 影の範囲の端で、影が急に切れないように薄くする
export function softShadowEdge() {
  const C = THREE.ShaderChunk, k = 'shadowmap_pars_fragment', a = 'bool frustumTest = inFrustum && shadowCoord.z <= 1.0;'; if (C[k].includes('evEdge') || !C[k].includes(a)) return;
  const i = C[k].indexOf('return shadow;', C[k].indexOf(a)); C[k] = C[k].slice(0, i) + 'vec2 evEdge = abs( shadowCoord.xy - .5 ) * 2.0; shadow = mix( shadow, 1.0, smoothstep( .8, .98, max( evEdge.x, evEdge.y ) ) );\n\t\t' + C[k].slice(i);
}

// 2. 物のきわの陰り：描いた後の奥行きから、すき間や地面との境目を暗くする（縦横半分の細かさで計算して、ぼかして重ねる）
const VS = 'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}';
export function createAO() {
  const u = { d: { value: null }, p: { value: new THREE.Matrix4() }, q: { value: new THREE.Matrix4() }, px: { value: new THREE.Vector2() } };
  const at = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VS, depthTest: false, depthWrite: false, fragmentShader: `uniform highp sampler2D d;uniform mat4 p,q;uniform vec2 px;varying vec2 v;
vec3 P(vec2 t){vec4 a=q*vec4(vec3(t,textureLod(d,t,0.).r)*2.-1.,1.);return a.xyz/a.w;}
void main(){vec3 c=P(v);float z=-c.z;if(z>90.){gl_FragColor=vec4(1.);return;}
vec3 a=P(v+vec2(px.x,0.))-c,b=c-P(v-vec2(px.x,0.)),e=P(v+vec2(0.,px.y))-c,f=c-P(v-vec2(0.,px.y));vec3 n=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(e.z)<abs(f.z)?e:f));
float R=clamp(z*.07,.35,1.6),s=min(R*p[1][1]*.5/z,.12),g=6.2831*fract(52.9829*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584)))),o=0.;float ar=p[0][0]/p[1][1];
for(int i=0;i<12;i++){float t=(float(i)+.5)/12.,h=g+float(i)*2.39996;vec3 w=P(v+vec2(cos(h)*ar,sin(h))*s*sqrt(t))-c;float l=dot(w,w);o+=max(0.,dot(w,n)-.012-z*.0022)/(l+.02*R)*pow(max(0.,1.-l/(R*R)),2.);}
gl_FragColor=vec4(mix(clamp(1.-o*R*.17,.12,1.),1.,smoothstep(50.,90.,z)));}` });
  // ぼかし（縦横半分の細かさ）と、重ねる処理。どちらも奥行きの近い点だけを使う。明るい所（空・灯火）は暗くしない
  const ZF = 'float Z(vec2 u){float e=textureLod(d,u,0.).r*2.-1.;return 2.*nf.x*nf.y/(nf.y+nf.x-e*(nf.y-nf.x));}';
  const bl = new THREE.ShaderMaterial({ uniforms: { a: { value: null }, d: u.d, px: u.px, nf: { value: new THREE.Vector2() } }, vertexShader: VS, depthTest: false, depthWrite: false, fragmentShader: `uniform sampler2D a;uniform highp sampler2D d;uniform vec2 px,nf;varying vec2 v;${ZF}
void main(){float z=Z(v),o=0.,w=0.;if(z>90.){gl_FragColor=vec4(1.);return;}for(int i=-2;i<2;i++)for(int j=-2;j<2;j++){vec2 u=v+(vec2(float(i),float(j))+.5)*px;float q=max(.001,1.-abs(Z(u)-z)*6./(1.+z*.3));o+=texture2D(a,u).r*q;w+=q;}gl_FragColor=vec4(o/w);}` });
  const mix = new THREE.ShaderMaterial({ uniforms: { t: { value: null }, a: { value: null }, d: u.d, k: { value: 1 }, px: u.px, nf: bl.uniforms.nf }, vertexShader: VS, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    fragmentShader: `uniform sampler2D t,a;uniform highp sampler2D d;uniform float k;uniform vec2 px,nf;varying vec2 v;${ZF}
void main(){vec3 c=min(texture2D(t,v).rgb,vec3(60.));float z=Z(v),o=0.,w=0.;if(z<90.){for(int i=0;i<2;i++)for(int j=0;j<2;j++){vec2 u=v+(vec2(float(i),float(j))-.5)*px;float q=max(.001,1.-abs(Z(u)-z)*6./(1.+z*.3));o+=texture2D(a,u).r*q;w+=q;}o/=w;c*=mix(vec3(o),vec3(1.),smoothstep(1.2,3.,max(c.r,max(c.g,c.b)))*.8);}gl_FragColor=vec4(c*k,k);}` });
  const qa = new FullScreenQuad(at), qb = new FullScreenQuad(bl), qm = new FullScreenQuad(mix); let rt = null, rb = null;
  return {
    /** src（奥行きの絵つき）に陰りをかけ、重み k で dst に足す。dst は呼ぶ側が消しておく */
    draw(renderer, src, dst, cam, k) {
      const w = src.width >> 1, h = src.height >> 1; if (!rt || rt.width !== w || rt.height !== h) { rt?.dispose(); rb?.dispose(); rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false }); rb = rt.clone(); }
      u.d.value = src.depthTexture; u.p.value.copy(cam.projectionMatrix); u.q.value.copy(cam.projectionMatrixInverse); u.px.value.set(1 / w, 1 / h); mix.uniforms.t.value = src.texture; bl.uniforms.a.value = rt.texture; mix.uniforms.a.value = rb.texture; mix.uniforms.k.value = k; mix.uniforms.nf.value.set(cam.near, cam.far);
      const ac = renderer.autoClear; renderer.autoClear = false; renderer.setRenderTarget(rt); qa.render(renderer); renderer.setRenderTarget(rb); qb.render(renderer); renderer.setRenderTarget(dst); qm.render(renderer); renderer.autoClear = ac;
    },
    free() { rt?.dispose(); rb?.dispose(); rt = rb = null; },
  };
}

// 3. 車体に映る景色：並木の輪郭と道を足し、つやの流れが見えるようにする（起動時に1回だけ焼く）
export function envScene(sky) {
  const s = new THREE.Scene(), R = rng(5), g = new THREE.Mesh(new THREE.CircleGeometry(500, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x3f4c30 })), r = new THREE.Mesh(new THREE.CircleGeometry(11, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x4a4b4c })); g.position.y = -1.3; r.position.y = -1.25;
  const t = tex(2048, 256, (x, w, h) => { for (let k = 0; k < 3; k++) for (let i = 0; i < 120; i++) { const a = R() * w, q = (.4 + R() * .5) * h * (1 - k * .16), b = 9 + R() * 16, l = 15 + (2 - k) * 7 + R() * 5; for (const d of [-w, 0, w]) { x.fillStyle = `hsl(${88 + R() * 25} 28% ${l}%)`; x.beginPath(); if (R() < .6) { x.moveTo(a + d - b, h); x.lineTo(a + d, h - q); x.lineTo(a + d + b, h); } else x.ellipse(a + d, h - q * .6, b * 1.2, q * .34, 0, 0, 7); x.fill(); } } x.fillStyle = '#1d2618'; x.fillRect(0, h * .86, w, h * .14); });
  const b = new THREE.Mesh(new THREE.CylinderGeometry(45, 45, 17, 64, 1, true), new THREE.MeshBasicMaterial({ map: t, alphaTest: .5, side: THREE.BackSide })); b.position.y = 7; s.add(sky, g, r, b); return s;
}

// 4. 木の影：板の木は、影を描くときだけ太陽の方を向ける
export function treeDepth(map, sunDir, cells) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: .42, side: THREE.DoubleSide });
  m.onBeforeCompile = s => { s.uniforms.uSun = { value: sunDir }; s.vertexShader = 'attribute float aV;uniform vec3 uSun;\n' + s.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>\nvMapUv=vec2((uv.x+aV)/${cells}.,uv.y);`)
    .replace('#include <project_vertex>', 'vec4 c4=modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.);vec3 rt=normalize(vec3(uSun.z,0.,-uSun.x));vec4 mvPosition=viewMatrix*vec4(c4.xyz+rt*position.x*length(instanceMatrix[0].xyz)+vec3(0.,position.y*length(instanceMatrix[1].xyz),0.),1.);gl_Position=projectionMatrix*mvPosition;'); };
  return m;
}
/** 葉の絵のふちを、切り抜きのギザギザではなく段階的に抜く（4倍の重ね描きの画面だけで効く） */
export const leafEdge = mt => { mt.alphaToCoverage = true; const f = mt.onBeforeCompile; mt.onBeforeCompile = s => { f?.(s); s.fragmentShader = s.fragmentShader.replace('#include <alphatest_fragment>', 'diffuseColor.a=clamp((diffuseColor.a-.42)/max(fwidth(diffuseColor.a),.0001)+.5,0.,1.);if(diffuseColor.a<.02)discard;'); }; mt.customProgramCacheKey = () => 'leaf' + (f ? f.toString().length : 0); return mt; };

// 5. 道ばたの草：株の絵を十字に立てる。近くだけ描き、遠くへ行くほど低くして消す
let GT = null;
export function grassMat() {
  GT ||= tex(512, 128, (x, w, h) => { const R = rng(9); for (let i = 0; i < 300; i++) { const a = R() * w, l = (.35 + R() * .6) * h * (1 - .35 * Math.abs(a / w * 2 - 1)), b = (R() - .5) * 46, q = x.createLinearGradient(0, h, 0, h - l), u = 72 + R() * 26, s = 26 + R() * 16, e = R() < .12 ? 14 : 0; q.addColorStop(0, `hsl(${u} ${s}% 27%)`); q.addColorStop(1, `hsl(${u - e * 1.4} ${s + e}% ${36 + R() * 15 + e}%)`); x.fillStyle = q; for (const d of [-w, 0, w]) { x.beginPath(); x.moveTo(a + d - 2.4, h); x.quadraticCurveTo(a + d + b * .2, h - l * .6, a + d + b, h - l); x.quadraticCurveTo(a + d + b * .2 + 3, h - l * .55, a + d + 2.4, h); x.fill(); } } });
  GT.wrapT = THREE.ClampToEdgeWrapping;
  const m = new THREE.MeshLambertMaterial({ map: GT, alphaTest: .3, side: THREE.DoubleSide, color: 0xd6dcb4 });
  m.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nfloat gd=distance((modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz,cameraPosition);transformed.y=transformed.y*(1.-smoothstep(38.,72.,gd))-.02;');
    // 裏から見ても上向きの光で塗り、株だけ黒く浮かないようにする
    s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance+=diffuseColor.rgb*vec3(.42,.46,.5);'); };
  return m;
}
export function grassGeo() { const p = [], n = [], u = [], ix = []; [[1, 0], [.35, .94], [-.6, .8]].forEach(([a, b], k) => { for (const [s, t] of [[-.5, 0], [.5, 0], [.5, 1], [-.5, 1]]) { p.push(a * s * 1.15, t * .24, b * s * 1.15); n.push(0, 1, 0); u.push(s * .8 + .5 + k * .33, t); } const i = k * 4; ix.push(i, i + 1, i + 2, i, i + 2, i + 3); }); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); g.setIndex(ix); return g; }

// 6. 路面：同じ絵のくり返しを消す大きなむらと、ひび・補修の跡
let CT = null;
const crackTex = () => CT ||= tex(1024, 1024, (x, w, h) => { const R = rng(21); x.fillStyle = '#808080'; x.fillRect(0, 0, w, h);
  const all = f => { for (const a of [-w, 0, w]) for (const b of [-h, 0, h]) { x.save(); x.translate(a, b); f(); x.restore(); } };
  for (let k = 0; k < 9; k++) { const a = R() * w, b = R() * h, q = 60 + R() * 190, r = R() * 6.3, c = R() < .6 ? 88 : 150; const g = x.createRadialGradient(0, 0, 0, 0, 0, q); g.addColorStop(0, `rgba(${c},${c},${c},.5)`); g.addColorStop(1, `rgba(${c},${c},${c},0)`); all(() => { x.translate(a, b); x.rotate(r); x.scale(1, 2.2); x.fillStyle = g; x.fillRect(-q, -q, 2 * q, 2 * q); }); }
  for (let k = 0; k < 13; k++) { let a = R() * w, b = R() * h, d = R() * 6.3; const P = [[a, b]]; for (let i = 0; i < 26; i++) { d += (R() - .5) * 1.1; a += Math.cos(d) * 13; b += Math.sin(d) * 13; P.push([a, b]); } const tar = R() < .3; all(() => { x.strokeStyle = tar ? 'rgba(48,48,50,.75)' : 'rgba(40,40,42,.6)'; x.lineWidth = tar ? 5 : 1.6; x.lineJoin = 'round'; x.beginPath(); P.forEach((p, i) => i ? x.lineTo(...p) : x.moveTo(...p)); x.stroke(); }); } }, false);
/** 路面の材質に足す処理。amt＝傷みの強さ */
export const roadFx = amt => { const c = { value: crackTex() }; return s => { s.uniforms.uCr = c; s.fragmentShader = 'uniform sampler2D uCr;\n' + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
{float a=texture2D(uCr,vMapUv*.31+.13).r,b=texture2D(uCr,vMapUv.yx*.043+.4).r,e=texture2D(map,vMapUv*3.7+.2).g;diffuseColor.rgb*=(1.+(a*2.-1.)*${amt.toFixed(2)})*(1.+(b*2.-1.)*.5)*mix(1.,.45+e*1.35,.55);}`).replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse*=vec3(1.16,1.02,.8);'); }; };   // 日陰の路面が青くなりすぎないようにする
