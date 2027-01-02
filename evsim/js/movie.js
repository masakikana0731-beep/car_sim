// 走行を動画にする（2026-12-22）。画面の表示を止め、時計を1コマずつ進めて時間をかけて描き、WebCodecs で動画ファイルにする。
// すべて端末の中で終わる（送信なし）。1コマは「シャッターが開いている間」を細かく分けて重ねるので、動きのぼかしと輪郭のなめらかさが同時に出る。
const MB = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/bundles/mediabunny.min.mjs';
const KEY = 'evsim.movie.v1', FPS = 30, G = 9.81, FONT = '"Space Grotesk","Noto Sans JP",sans-serif';
const RES = [[640, 360, '360p'], [854, 480, '480p'], [1280, 720, '720p'], [1920, 1080, '1080p']];
const QS = { fast: ['はやい', 4, 'std'], std: ['標準', 8, 'std'], best: ['きれい', 16, 'high'] }, BL = { 0: 'なし', .25: '弱', .5: '標準', 1: '強' };
const fx = (v, d = 0) => Number.isFinite(v) ? v.toFixed(d) : '—', clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const dur = s => s < 90 ? `約${Math.max(1, Math.round(s))}秒` : s < 5400 ? `約${Math.round(s / 60)}分` : `約${(s / 3600).toFixed(1)}時間`;
const mmss = t => { t = Math.max(0, t); const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };

// ---- 画面に重ねるデータ。w,h は高さ480のときの大きさ。draw(x,c) は左上が原点 ----
const plate = (x, w, h) => { x.fillStyle = 'rgba(10,13,16,.52)'; x.beginPath(); x.roundRect(0, 0, w, h, 7); x.fill(); };
const txt = (x, s, a, b, size, col = '#fff', al = 'left', wt = 600) => { x.font = `${wt} ${size}px ${FONT}`; x.textAlign = al; x.textBaseline = 'alphabetic'; x.fillStyle = col; x.fillText(s, a, b); };
const ITEMS = {
  spd: { n: '速度', w: 104, h: 52, p: [.5, .97], draw(x, c) { plate(x, 104, 52); txt(x, fx(c.P.u * 3.6), 66, 38, 34, '#fff', 'right', 700); txt(x, 'km/h', 70, 38, 11, '#cfd6da'); } },
  time: { n: 'タイム・区間', w: 168, h: 46, p: [.02, .04], draw(x, c) { plate(x, 168, 46); const X = c.run.X, t = X.timing ? c.run.t - X.lapStart : X.done ? X.lapEnd - X.lapStart : null; txt(x, c.run.T ? (t == null ? '計測前' : mmss(t)) : `${fx(c.run.t, 1)} s`, 10, 23, 19, '#fff', 'left', 700); txt(x, c.sec || '', 10, 38, 11, '#cfd6da'); } },
  car: { n: '車名・コース', w: 210, h: 40, p: [.98, .04], draw(x, c) { plate(x, 210, 40); txt(x, c.car, 200, 18, 13, '#fff', 'right'); txt(x, c.course, 200, 33, 10, '#cfd6da', 'right'); } },
  ped: { n: 'ペダル', w: 58, h: 84, p: [.98, .97], draw(x, c) { plate(x, 58, 84); [[10, c.P.o?.brk || 0, '#e5484d', 'B'], [33, c.P.o?.thr || 0, '#43c27a', 'A']].forEach(([a, v, col, l]) => { x.fillStyle = 'rgba(255,255,255,.18)'; x.fillRect(a, 8, 15, 56); x.fillStyle = col; const h = 56 * clamp(v, 0, 1); x.fillRect(a, 64 - h, 15, h); txt(x, l, a + 7.5, 78, 11, '#fff', 'center'); }); } },
  str: { n: 'ハンドル', w: 76, h: 84, p: [.865, .97], draw(x, c) { plate(x, 76, 84); const a = (c.P.delta || 0) * c.ratio; x.save(); x.translate(38, 36); x.rotate(-a); x.strokeStyle = '#fff'; x.lineWidth = 4.5; x.beginPath(); x.arc(0, 0, 25, 0, 7); x.stroke(); x.lineWidth = 4; x.beginPath(); x.moveTo(-25, 0); x.lineTo(25, 0); x.moveTo(0, 0); x.lineTo(0, 25); x.stroke(); x.restore(); txt(x, fx(Math.abs(a * 57.3)) + '°', 38, 79, 11, '#fff', 'center'); } },
  gg: { n: 'G（摩擦円）', w: 90, h: 96, p: [.02, .97], draw(x, c) { plate(x, 90, 96); const mx = c.gmax, a = c.P.ay / G, b = c.P.ax / G, k = 34 / mx; x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1; for (const q of [17, 34]) { x.beginPath(); x.arc(45, 41, q, 0, 7); x.stroke(); } x.beginPath(); x.moveTo(11, 41); x.lineTo(79, 41); x.moveTo(45, 7); x.lineTo(45, 75); x.stroke(); x.fillStyle = '#ffd21f'; x.beginPath(); x.arc(45 + clamp(a * k, -36, 36), 41 - clamp(b * k, -36, 36), 5, 0, 7); x.fill(); txt(x, fx(Math.hypot(a, b), 2) + ' G', 45, 90, 12, '#fff', 'center'); } },
  tire: { n: '4輪の限界', w: 70, h: 96, p: [.155, .97], draw(x, c) { plate(x, 70, 96); c.P.use.forEach((u, i) => { const a = i % 2 ? 42 : 12, b = i < 2 ? 10 : 48; x.fillStyle = 'rgba(255,255,255,.18)'; x.fillRect(a, b, 16, 30); const v = clamp(u, 0, 1); x.fillStyle = u > .95 ? '#e5484d' : u > .8 ? '#e9951c' : '#43c27a'; x.fillRect(a, b + 30 * (1 - v), 16, 30 * v); }); txt(x, 'タイヤ', 35, 91, 10, '#cfd6da', 'center'); } },
  pw: { n: '電力・ギア', w: 104, h: 34, p: [.5, .85], draw(x, c) { plate(x, 104, 34); const P = c.P; txt(x, P.ice ? `${P.gear}速 ${fx(P.rpm)} rpm` : `${fx(P.Pel / 1000)} kW`, 52, 23, 14, !P.ice && P.Pel < 0 ? '#7fe0a8' : '#fff', 'center'); } },
  map: { n: 'コース図', w: 120, h: 120, p: [.98, .32], need: c => !!c.run.T, draw(x, c) { plate(x, 120, 120); const T = c.run.T, m = c.map || (c.map = (() => { let a = 1e9, b = -1e9, d = 1e9, e = -1e9; for (let i = 0; i < T.N; i += 3) { a = Math.min(a, T.X[i]); b = Math.max(b, T.X[i]); d = Math.min(d, T.Y[i]); e = Math.max(e, T.Y[i]); } const k = 100 / Math.max(b - a, e - d); return q => [60 + (q[0] - (a + b) / 2) * k, 60 - (q[1] - (d + e) / 2) * k]; })()); x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 2.4; x.lineJoin = 'round'; x.beginPath(); for (let i = 0; i < T.N; i += 4) x.lineTo(...m([T.X[i], T.Y[i]])); if (!T.open) x.closePath(); x.stroke(); for (const [r, col] of [[c.ghost, '#fff'], [c.run, '#ffd21f']]) if (r) { x.fillStyle = col; x.beginPath(); x.arc(...m([r.P.x, r.P.y]), 4.5, 0, 7); x.fill(); } } },
  gap: { n: '比較車との差', w: 128, h: 34, p: [.5, .04], need: c => !!c.ghost, draw(x, c) { plate(x, 128, 34); const d = c.run.sAlong && c.ghost?.sAlong ? c.run.sAlong() - c.ghost.sAlong() : NaN; txt(x, `比較車より ${d >= 0 ? '前' : '後'} ${fx(Math.abs(d))} m`, 64, 22, 12, '#fff', 'center'); } },
  roll: { n: 'ロール・ピッチ', w: 118, h: 40, p: [.02, .72], draw(x, c) { plate(x, 118, 40); txt(x, 'ロール', 9, 17, 11, '#cfd6da'); txt(x, fx(c.P.phi * 57.3, 1) + '°', 109, 17, 12, '#fff', 'right'); txt(x, 'ピッチ', 9, 33, 11, '#cfd6da'); txt(x, fx(c.P.th * 57.3, 1) + '°', 109, 33, 12, '#fff', 'right'); } },
};
const PRE = [['すっきり', ['spd', 'time']], ['走りの分析', ['spd', 'time', 'ped', 'str', 'gg', 'tire', 'map']], ['全部', Object.keys(ITEMS)], ['なし', []]];

export function createMovie(A) {
  let cfg = { res: '480p', q: 'std', blur: .5, snd: true, on: ['spd', 'time', 'ped', 'str'], pos: {} }; try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(KEY)) }; } catch (e) { }
  cfg.on = cfg.on.filter(k => ITEMS[k]); if (!RES.some(r => r[2] === cfg.res)) cfg.res = '480p'; if (!QS[cfg.q]) cfg.q = 'std'; if (!(cfg.blur in BL)) cfg.blur = .5;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } };
  const st = document.createElement('style'); st.textContent = `
#mov{position:fixed;inset:0;z-index:200;background:var(--bg);color:var(--ink);overflow:auto;overscroll-behavior:contain;font-size:14px}#mov[hidden]{display:none}
#mov .in{max-width:1180px;margin:0 auto;padding:12px 16px 32px;display:grid;grid-template-columns:minmax(0,1.6fr) minmax(280px,1fr);gap:16px 24px}#mov header{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between}#mov h2{font-size:20px;margin:0}
#mov .st{position:sticky;top:0;align-self:start;background:var(--bg);padding:4px 0 8px;z-index:1}#mov canvas,#mov video{width:100%;display:block;border-radius:8px;background:#15181a;aspect-ratio:16/9}#mov canvas{touch-action:pan-y;cursor:grab}
#mov fieldset{border:0;margin:0 0 14px;padding:0}#mov legend{font-weight:600;padding:0 0 6px}#mov .c{display:flex;gap:6px;flex-wrap:wrap}#mov .c button{border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:8px;min-height:40px;padding:4px 12px;cursor:pointer;font:inherit}
#mov .c button[aria-pressed=true]{background:var(--mint);color:#0d2a1b;border-color:#1f8a55;font-weight:600}#mov select{width:100%;min-height:40px;font-size:16px}#mov .est{border-top:1px solid var(--line);padding-top:12px}#mov .est b{font-size:22px;font-family:"Space Grotesk","Noto Sans JP",sans-serif}
#mov .btn{min-height:44px;padding:0 16px;height:auto}#mov progress{width:100%;height:10px}#mov p{margin:6px 0}#mov .m{color:var(--mute);font-size:12px;line-height:1.55}#mov [hidden]{display:none!important}
@media(max-width:900px){#mov .in{grid-template-columns:minmax(0,1fr);gap:8px}}`; document.head.append(st);
  const el = document.createElement('div'); el.id = 'mov'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '走行を動画にする');
  el.innerHTML = `<div class="in"><header><h2>走行を動画にする</h2><button class="btn" id="mvX">閉じる</button></header>
<div class="st"><canvas id="mvC"></canvas><video id="mvV" controls playsinline loop hidden></video><progress id="mvP" max="1" value="0" hidden></progress><p id="mvS" role="status" class="m"></p></div>
<div><fieldset data-set><legend>1. 範囲</legend><select id="mvR" class="inp" aria-label="動画にする範囲"></select><p class="m" id="mvW"></p></fieldset>
<fieldset data-set><legend>2. 画質</legend><div class="c" data-g="res"></div><p class="m">描き方（1コマに重ねる枚数。多いほどなめらか）</p><div class="c" data-g="q"></div><p class="m">動きのぼかし</p><div class="c" data-g="blur"></div></fieldset>
<fieldset data-set><legend>3. 音</legend><div class="c" data-g="snd"></div><p class="m">走行中と同じ音（音量バランスの設定も同じ）。書き出し中は鳴りません。</p></fieldset>
<fieldset data-set><legend>4. 画面に出すデータ</legend><div class="c" data-g="pre" style="margin-bottom:8px"></div><div class="c" data-g="on"></div><p class="m">上の画面でドラッグすると場所を動かせます。<button class="btn" id="mvD" style="min-height:32px;padding:0 10px">場所を元に戻す</button></p></fieldset>
<div class="est"><p>書き出しにかかる時間（推定）<br><b id="mvE">—</b></p><p class="m" id="mvN"></p><button class="btn pri" id="mvGo" disabled>書き出しを始める</button> <button class="btn" id="mvStop" hidden>中止</button> <button class="btn pri" id="mvSave" hidden>動画を保存</button> <button class="btn" id="mvBack" hidden>設定に戻る</button>
<p class="m">端末の中だけで作ります。書き出し中は、この画面を開いたままにしてください。</p></div></div></div>`; document.body.append(el);
  const $ = s => el.querySelector(s), cv = $('#mvC'), c2 = cv.getContext('2d', { alpha: false }), shot = document.createElement('canvas'), s2 = shot.getContext('2d', { alpha: false });
  let busy = false, mb = null, codec = null, job = 0, ready = null, out = null, stop = false, ctx = null, phys = .03, writing = false, placed = false;   // placed：範囲の始めまで走らせ終わったか
  const say = t => { $('#mvS').textContent = t; }, wait = () => new Promise(r => setTimeout(r, 0)), size = () => { const [w, h] = RES.find(r => r[2] === cfg.res); return [w, h]; };
  const chip = (g, L, cur) => { $(`[data-g=${g}]`).innerHTML = L.map(([k, n]) => `<button data-k="${k}" aria-pressed="${cur(k)}">${n}</button>`).join(''); };
  const draw = () => { chip('res', RES.map(r => [r[2], r[2]]), k => k === cfg.res); chip('q', Object.entries(QS).map(([k, v]) => [k, `${v[0]}（${v[1]}枚）`]), k => k === cfg.q); chip('blur', Object.entries(BL).sort((a, b) => a[0] - b[0]), k => +k === cfg.blur);
    chip('snd', [[1, '入れる'], [0, '入れない']], k => !!k === !!cfg.snd);
    chip('pre', PRE.map((p, i) => [i, p[0]]), k => PRE[k][1].length === cfg.on.length && PRE[k][1].every(q => cfg.on.includes(q))); chip('on', Object.entries(ITEMS).map(([k, v]) => [k, v.n]), k => cfg.on.includes(k)); };

  // 重ね表示：位置は「画面の余白を除いた割合」（0＝左・上、1＝右・下）で持ち、解像度が変わっても同じ見え方にする
  const boxOf = (k, W, H) => { const I = ITEMS[k], f = H / 480, w = I.w * f, h = I.h * f, [a, b] = cfg.pos[k] || I.p; return [(W - w) * a, (H - h) * b, w, h, f]; };
  const shown = () => cfg.on.filter(k => !ITEMS[k].need || (ctx && ITEMS[k].need(ctx)));
  const overlay = (x, W, H) => { for (const k of shown()) { const [a, b, , , f] = boxOf(k, W, H); x.save(); x.translate(a, b); x.scale(f, f); ITEMS[k].draw(x, ctx); x.restore(); } };
  const context = () => { const R = A.run, T = R.T, s = R.sAlong?.(); if (!ctx || ctx.run !== R) ctx = { run: R, P: R.P, ghost: A.ghost, ratio: A.wheelRatio(), gmax: Math.max(1, Math.min(4, (A.S.veh.fr || 1) * 1.2)), car: document.querySelector('#cls')?.selectedOptions?.[0]?.textContent.replace(/（.*/, '') || '', course: T ? R.C.name : (document.querySelector('#sMan')?.selectedOptions[0]?.textContent || '') }; ctx.sec = T?.secs ? (T.secs.find(q => s >= q.s0 && s < q.s1)?.n || '') : ''; return ctx; };

  // 範囲
  const range = () => { const v = $('#mvR').value; if (v === 'all') return null; const q = A.run?.T?.secs?.[+v]; return q; };
  const inRange = q => { const R = A.run, X = R.X; if (!R.T) return true; if (!X.timing) return false; return !q || R.sAlong() >= q.s0; }, over = q => { const R = A.run; return R.finished || (!!R.T && !!q && R.sAlong() >= q.s1 - 1) || (!R.T && R.t >= 40); };
  // 走行時間の見積もり：計画の車速から
  const planned = q => { const R = A.run, T = R.T, V = R.prof?.V || R.plan?.prof?.V; if (!T) return Math.min(40, R.tmax ?? 40); if (!V?.length) return 120; let t = 0; const a = q ? q.s0 : 0, b = q ? q.s1 : (T.open ? (T.finishI - T.startI) * T.ds : T.N * T.ds), i0 = T.open ? T.startI : 0; for (let s = a; s < b; s += T.ds) t += T.ds / Math.max(2, V[(i0 + Math.round(s / T.ds)) % T.N]); return t * 1.02; };
  let clock = 0; const adv = ms => { while (ms > 1e-6) { const d = Math.min(50, ms); clock += d; A.simFrame(clock); ms -= d; if (!A.simOn) return; } };

  const shut = () => { const [w, h] = size(), R = A.renderer; R.setPixelRatio(1); R.setSize(w, h, false); A.pcam.aspect = w / h; A.pcam.updateProjectionMatrix(); return [w, h]; };
  // 1コマ：move(k) で時刻を進めながら n 枚を重ねる。輪郭のため、1枚ごとに画素の中で少しずらす
  const frame = (w, h, move) => { const n = QS[cfg.q][1]; A.look.blend(n, k => { move(k, n); A.preDraw(); A.pcam.setViewOffset(w, h, ((k + .5) / n - .5), ((k * 0.61803 + .5) % 1 - .5), w, h); return A.pcam; }); A.pcam.clearViewOffset(); s2.drawImage(A.renderer.domElement, 0, 0, w, h); };
  const paint = () => { c2.drawImage(shot, 0, 0, cv.width, cv.height); if (A.run) { context(); overlay(c2, cv.width, cv.height); } };

  async function codecs() { if (mb) return; if (!window.isSecureContext) throw new Error('動画の書き出しは、安全な接続（https）で開いた画面でだけ使えます。PC の pc フォルダの説明（README）の https の中継を足すか、公開ページで開いてください'); if (!('VideoEncoder' in window)) throw new Error('このブラウザは動画の書き出しに対応していません。Chrome の新しい版で開いてください'); mb = await import(MB); }
  /** 選んだ範囲の始めまで（描かずに）走らせ、1枚描いて時間を測る */
  let line = Promise.resolve();   // 準備中に画質などを変えたら、前の準備が止まるのを待ってから始める
  const prepare = rewind => { const id = ++job; return line = line.then(() => id === job ? prepare1(rewind, id) : 0); };
  async function prepare1(rewind, id) {
    ready = null; $('#mvGo').disabled = true; $('#mvE').textContent = '計算中…'; $('#mvN').textContent = '';
    try {
      await codecs(); A.look.force(QS[cfg.q][2]);
      if (rewind) placed = false; if (!placed || !A.simOn) { placed = false; say('範囲の始めまで走らせています…'); if (A.simOn) A.stopSim(); const ok = await A.startSim(); if (id !== job) { if (A.simOn) A.stopSim(); return; } if (!ok) throw new Error('準備を中止しました。範囲を選び直すと、もう一度始めます'); clock = A.simLast; const q = range(), t0 = performance.now(), T0 = A.run.t; let k = 0;
        while (!inRange(q) && !A.run.finished) { for (let j = 0; j < 20 && !inRange(q) && !A.run.finished; j++) { A.tick(A.run, .05); if (A.ghost) A.tick(A.ghost, .05); } if (++k % 3 === 0) { say(`範囲の始めまで走らせています…（${fx(A.run.t)}秒ぶん）`); await wait(); if (id !== job) return; } }
        if (A.run.finished) throw new Error('この範囲まで走り切れませんでした'); const ds = A.run.t - T0; if (ds > 2) phys = (performance.now() - t0) / 1000 / ds;
        A.poseMain(); A.poseGhost(); A.setCam(A.camMode); placed = true; }
      if (id !== job) return; const [w, h] = shut(); cv.width = shot.width = w; cv.height = shot.height = h; say('描く速さを測っています…'); await wait(); if (id !== job) return;
      frame(w, h, () => { }); paint(); await wait(); if (id !== job) return;
      const t1 = performance.now(); let n = 0; while (n < 6 && (n < 2 || performance.now() - t1 < 1200)) { frame(w, h, () => adv(.01)); n++; c2.getImageData(0, 0, 1, 1); paint(); s2.getImageData(0, 0, 1, 1); } const per = (performance.now() - t1) / 1000 / n;
      codec = await mb.getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: w, height: h }); if (id !== job) return; if (!codec) throw new Error('この解像度で書き出せる動画の形式がありません');
      const sec = planned(range()), tot = sec * FPS * per * 1.1 + sec * phys * 1.6, mbs = sec * rate(w, h) / 8e6; ready = { w, h, sec, tot };
      $('#mvE').textContent = dur(tot); $('#mvN').textContent = `動画の長さ 約${fx(sec)}秒・${w}×${h}・大きさ 約${fx(mbs, mbs < 10 ? 1 : 0)} MB`; $('#mvGo').disabled = false; say('');
    } catch (e) { if (id === job) { say(e.message); $('#mvE').textContent = '—'; } }
  }
  const rate = (w, h) => Math.round(w * h * FPS * .14 + 6e5);

  async function write() {
    const { w, h, sec } = ready, q = range(), n0 = ++job; stop = false; writing = true; el.querySelectorAll('[data-set]').forEach(f => f.disabled = true); $('#mvGo').hidden = $('#mvX').hidden = true; $('#mvStop').hidden = $('#mvP').hidden = false; $('#mvP').value = 0;
    let lock = null; try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { }
    const target = new mb.BufferTarget(), mp4 = codec === 'avc', o = new mb.Output({ format: mp4 ? new mb.Mp4OutputFormat() : new mb.WebMOutputFormat(), target }), src = new mb.CanvasSource(cv, { codec, bitrate: rate(w, h), keyFrameInterval: 2 });
    let f = 0, tick = 0, as = null, note = ''; try {
      o.addVideoTrack(src, { frameRate: FPS });
      if (cfg.snd) { const ac = await mb.getFirstEncodableAudioCodec(mp4 ? ['aac', 'opus'] : ['opus'], { numberOfChannels: 1, sampleRate: 48000 }).catch(() => null); if (ac) { as = new mb.AudioBufferSource({ codec: ac, bitrate: 128000 }); o.addAudioTrack(as); A.snd.movie.start(); el.lastAudio = ac; } else note = '。この端末では音の形式に対応していないため、音なしです'; }
      await o.start(); const N = Math.max(1, Math.round(sec * FPS)), dt = 1000 / FPS, t0 = performance.now(), sh = cfg.blur;
      while (!stop && A.simOn && !over(q)) {
        if (sh < 1) adv(dt * (1 - sh)); if (!A.simOn) break;
        frame(w, h, (k, n) => { if (sh && A.simOn) adv(dt * sh / n); }); if (!A.run) break; paint(); await src.add(f / FPS, 1 / FPS); f++; if (as) A.snd.movie.frame(f / FPS);
        if (performance.now() - tick > 150) { tick = performance.now(); const e = (tick - t0) / 1000; $('#mvP').value = Math.min(1, f / N); say(`${f} / 約${N} コマ　残り ${dur(Math.max(0, e / f * (N - f)))}`); await wait(); }
      }
      if (!f) throw new Error('1コマも描けませんでした'); say('まとめています…'); if (as) await as.add(await A.snd.movie.render(f / FPS)); await o.finalize(); out = new Blob([target.buffer], { type: mp4 ? 'video/mp4' : 'video/webm' }); out.ext = mp4 ? 'mp4' : 'webm';
      const v = $('#mvV'); if (v.src) URL.revokeObjectURL(v.src); v.src = URL.createObjectURL(out); v.hidden = false; cv.hidden = true; $('#mvSave').hidden = false; const t = (performance.now() - t0) / 1000;
      say(`${stop ? '途中まで' : '完成'}：${fx(f / FPS, 1)}秒の動画を ${dur(t).slice(1)}で作りました（動画1秒あたり ${fx(t / (f / FPS), 1)}秒、${fx(out.size / 1e6, 1)} MB）${note}`); el.last = { f, t, size: out.size, buf: target.buffer };
    } catch (e) { say('失敗しました：' + e.message); try { await o.cancel?.(); } catch (_) { } }
    finally { A.snd.movie.end(); writing = false; lock?.release?.().catch?.(() => { }); $('#mvStop').hidden = $('#mvP').hidden = true; $('#mvX').hidden = $('#mvBack').hidden = false; }
  }
  const back = () => { $('#mvV').pause(); $('#mvV').hidden = $('#mvSave').hidden = $('#mvBack').hidden = true; cv.hidden = $('#mvGo').hidden = false; el.querySelectorAll('[data-set]').forEach(f => f.disabled = false); prepare(true); };

  let sndOn = true;
  let opening = false;
  async function open() {
    if (opening || A.preparing) return;
    if (A.kind === 'cyc') { A.toast('台上試験は動画にできません。実コースか試験を選んでください'); return; }
    if (A.simOn) A.stopSim(); busy = true; sndOn = A.snd.on; A.snd.on = false; A.mul(1); ctx = null; opening = true; let ok = false; try { ok = await A.startSim(); } finally { opening = false; if (!ok) { busy = false; A.snd.on = sndOn; A.mul(+document.querySelector('#sMul').value); } } if (!ok) return; clock = A.simLast; const T = A.run.T;
    $('#mvR').innerHTML = T ? `<option value="all">${T.open ? 'はじめから終わりまで' : '1周まるごと'}</option>` + T.secs.map((q, i) => `<option value="${i}">区間：${A.esc(q.n)}（${fx(q.s1 - q.s0)} m）</option>`).join('') : '<option value="all">はじめから（最長40秒）</option>'; if (T) $('#mvR').value = String(Math.max(0, T.secs.reduce((b, q, i) => q.s1 - q.s0 > 60 && q.s1 - q.s0 < (T.secs[b].s1 - T.secs[b].s0) ? i : b, 0)));
    $('#mvW').textContent = `車・走り方・視点は、いまの設定を使います（視点：${A.CAMS.find(c => c.k === A.camMode)?.n || ''}）。`;
    el.hidden = false; document.body.style.overflow = 'hidden'; draw(); cv.hidden = $('#mvGo').hidden = false; $('#mvV').hidden = $('#mvSave').hidden = $('#mvBack').hidden = true; el.querySelectorAll('[data-set]').forEach(f => f.disabled = false); $('#mvX').focus(); prepare(true);
  }
  function close() { if (writing) return; job++; $('#mvV').pause(); if (A.simOn) A.stopSim(); el.hidden = true; document.body.style.overflow = ''; busy = false; ctx = null; A.snd.on = sndOn; A.mul(+document.querySelector('#sMul').value); A.look.freeTargets(); A.look.force(null); A.resize(); document.querySelector('#sMovie')?.focus(); }
  el.addEventListener('click', e => { const b = e.target.closest('[data-g] button'); if (!b || writing) return; const g = b.parentNode.dataset.g, k = b.dataset.k; if (g === 'pre') cfg.on = [...PRE[k][1]]; else if (g === 'on') cfg.on = cfg.on.includes(k) ? cfg.on.filter(x => x !== k) : [...cfg.on, k]; else cfg[g] = g === 'blur' ? +k : g === 'snd' ? k === '1' : k; save(); draw(); if (g === 'res' || g === 'q') prepare(false); else if (A.run && shot.width > 300) paint(); });
  $('#mvR').onchange = () => prepare(true); $('#mvX').onclick = close; $('#mvGo').onclick = () => { if (ready) write(); }; $('#mvStop').onclick = () => { stop = true; }; $('#mvBack').onclick = back; $('#mvD').onclick = () => { cfg.pos = {}; save(); paint(); };
  $('#mvSave').onclick = async () => { const name = `evsim_${new Date().toISOString().slice(0, 10)}.${out.ext}`; try { if (window.claude?.use) { const d = await window.claude.use('downloads'); if (!d) throw { code: '保存に対応していない画面です' }; await d.save({ filename: name, data: out }); } else { const a = document.createElement('a'); a.href = URL.createObjectURL(out); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); } say('保存しました'); } catch (e) { say(e?.code === 'declined' ? '保存を取りやめました' : `保存できませんでした（${e?.code || e?.message || '不明'}）`); } };
  addEventListener('keydown', e => { if (e.key === 'Escape' && busy) close(); });
  // ドラッグで配置
  let drag = null; const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * cv.width, (e.clientY - r.top) / r.height * cv.height]; };
  const hit = e => { const [a, b] = at(e); return shown().reverse().find(k => { const [x, y, w, h] = boxOf(k, cv.width, cv.height); return a >= x - 6 && a <= x + w + 6 && b >= y - 6 && b <= y + h + 6; }); };
  cv.addEventListener('touchstart', e => { if (!writing && hit(e.touches[0])) e.preventDefault(); }, { passive: false });
  cv.onpointerdown = e => { if (writing) return; const k = hit(e); if (!k) return; const [a, b] = at(e), [x, y] = boxOf(k, cv.width, cv.height); drag = { k, dx: a - x, dy: b - y }; cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = e => { if (!drag) return; const [a, b] = at(e), [, , w, h] = boxOf(drag.k, cv.width, cv.height); cfg.pos[drag.k] = [clamp((a - drag.dx) / (cv.width - w), 0, 1), clamp((b - drag.dy) / (cv.height - h), 0, 1)]; paint(); };
  cv.onpointerup = cv.onpointercancel = () => { if (drag) { drag = null; save(); } };
  document.querySelector('#sMovie').onclick = open;
  return { get busy() { return busy; }, open, el };
}
