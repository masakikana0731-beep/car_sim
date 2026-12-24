// 走行中の表示（2026-12-10）：数値は折りたたみ式の「計器」ウィンドウに、項目ごとにON/OFF。
// ステアリング・摩擦円・ペダル・大きな速度は3Dの上に重ねる表示として選べる。おすすめのプリセット3つ。設定はこのブラウザに保存（evsim.hud.v1）。
// 置き場所（cfg.dock、2026-12-24）：panel＝下（PCは右）の計器欄 #hudDash にロガーと一緒にまとめる（js/modes.js の画面だけ）、over＝前と同じく3Dの上に重ねる。
// 本体（index.html）からは hud.start() / hud.stop() / hud.frame(ctx) を呼ぶだけ。
const G = 9.81, DEG = Math.PI / 180;
const fx = (v, d = 0) => Number.isFinite(v) ? v.toFixed(d) : '—';
const WN = ['FL', 'FR', 'RL', 'RR'];

// 数値の項目：k, ラベル, 値（null＝この走りでは出さない）
const NUM = [
  ['t', '時間', c => fx(c.simT, 1) + ' s'],
  ['v', '速度', c => fx(c.P.u * 3.6) + ' km/h'],
  ['lap', '計測', c => { const X = c.run.X; if (!c.run.T) return null; return X.timing ? fx(c.run.t - X.lapStart, 1) + ' s' : X.done ? '確定' : '計測前'; }],
  ['cmp', '比較車', c => { const g = c.ghost; if (!g) return null; let s = fx(g.P.u * 3.6) + ' km/h'; if (c.run.sAlong && g.sAlong) { const d = c.run.sAlong() - g.sAlong(); s += `（${d >= 0 ? '前' : '後'} ${fx(Math.abs(d))} m）`; } return s; }],
  ['ay', '横G', c => fx(c.P.ay / G, 2) + ' G'],
  ['ax', '前後G', c => fx(c.P.ax / G, 2) + ' G'],
  ['st', '舵角', c => { const d = c.P.delta / DEG; return `${Math.abs(d) < .05 ? '' : d > 0 ? '左 ' : '右 '}${fx(Math.abs(d), 1)}°（ハンドル ${fx(Math.abs(c.wheelDeg(c.P)))}°）`; }],
  ['pd', 'ペダル', c => `アクセル ${fx((c.P.o?.thr || 0) * 100)}%・ブレーキ ${fx((c.P.o?.brk || 0) * 100)}%`],
  ['pw', '電力・回転', c => c.P.ice ? `${c.P.gear}速 ${fx(c.P.rpm)} rpm` : fx(c.P.Pel / 1000) + ' kW'],
  ['en', '電費', c => { const P = c.P, km = P.dist / 1000, E = (P.Ebat + (c.run.X?.Eaux || 0)) / 3.6e6; if (P.ice) return null; return `${fx(E, 2)} kWh${km > .2 ? '・' + fx(E * 1000 / km) + ' Wh/km' : ''}`; }],
  ['ctl', '制御の介入', c => [c.P.absNow && 'ABS', c.P.tcsNow && 'TCS', c.P.escNow && 'ESC'].filter(Boolean).join('・') || 'なし'],
  ['yaw', 'ヨー・β', c => { const P = c.P, b = P.u > 1 ? Math.atan2(P.vv, P.u) / DEG : 0; return `${fx(P.r / DEG, 1)} °/s・β ${fx(b, 1)}°`; }],
  ['roll', 'ロール・ピッチ', c => `${fx(c.P.phi / DEG, 1)}°・${fx(c.P.th / DEG, 1)}°`],
  ['mu', 'μ使用率', c => ({ q: c.P.use.map(u => fx(u * 100) + '%'), hot: c.P.use.map(u => u > .95) })],
  ['fz', '輪荷重', c => ({ q: c.P.Fz.map(f => fx(f / G) + ' kg'), hot: c.P.Fz.map(f => f < 1) })],
  ['pos', '距離', c => c.run.T ? fx(c.run.sAlong?.() ?? 0) + ' m' : fx(c.P.dist) + ' m'],
  ['gr', '勾配・道幅', c => { const T = c.run.T, i = c.run.X?.ti; if (!T) return null; return `${fx(T.GR[i] * 100, 1)}%・${fx(T.HWa[i] * 2, 1)} m`; }],
  ['cyc', '目標速度', c => { if (c.run.kind !== 'cyc') return null; const X = c.run.X, k = Math.min(Math.floor(c.run.t), X.tEnd); return `${fx(X.C.v[k])} km/h（${fx(c.run.t)}/${X.tEnd} s）`; }],
  ['gap', 'すき間・地上高', c => c.minT ? `${fx(c.minT.s)} mm・${fx(c.gmin)} mm` : null],
];
// 画面に重ねる表示
const OVL = [['ov_steer', 'ステアリング'], ['ov_gg', '摩擦円（車全体）'], ['ov_tire', '摩擦円（4輪）'], ['ov_pedal', 'ペダル'], ['ov_spd', '大きな速度']];
export const PRESETS = [
  { k: 'simple', n: 'すっきり', d: '速度・タイム・ハンドル・ペダル・G', on: ['v', 'lap', 'cmp', 'ov_steer', 'ov_gg', 'ov_pedal'] },
  { k: 'drive', n: '走りの分析', d: 'G・舵・タイヤの限界の使い方を見る', on: ['v', 'lap', 'cmp', 'ay', 'ax', 'st', 'ctl', 'yaw', 'mu', 'ov_steer', 'ov_gg', 'ov_tire', 'ov_pedal'] },
  { k: 'energy', n: '電費・エネルギー', d: '電力・電費・勾配と進み具合', on: ['v', 'lap', 'pw', 'en', 'pos', 'gr', 'cyc', 'ov_pedal'] },
];
const KEY = 'evsim.hud.v1';

export function createHud({ view, ovl, ratio }) {
  const wheelDeg = P => (P.delta || 0) * ratio() / DEG;
  let cfg = { on: Object.fromEntries(PRESETS[0].on.map(k => [k, 1])), fold: false };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.on) cfg = { ...cfg, ...s }; if (s && s.on && !s.dock && Object.keys(s.on).filter(k => s.on[k]).sort().join() === 'cmp,lap,ov_pedal,ov_steer,v') cfg.on.ov_gg = 1; } catch (e) { }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { } };
  if (cfg.dock !== 'over') cfg.dock = 'panel';
  const on = k => !!cfg.on[k];

  const css = document.createElement('style'); css.textContent = `
#simbar{display:none!important}body.sim .hud{display:none}
body:not(.sim) .hudOv,body:not(.sim) .hudFl,body:not(.sim) .hudSpd{display:none!important}   /* 走っていないときは出さない（透明なキャンバスが3Dのタッチを奪っていた） */
.hudBox{position:absolute;left:12px;top:48px;z-index:4;background:color-mix(in srgb,var(--bg) 94%,transparent);border:1px solid var(--line);border-radius:10px;font-size:12px;min-width:150px;max-width:min(300px,calc(100% - 24px));max-height:calc(100% - 140px);overflow:auto;display:none}
body.sim .hudBox{display:block}
.hudBox>button{all:unset;cursor:pointer;display:flex;gap:6px;align-items:center;width:100%;box-sizing:border-box;padding:5px 10px;font-weight:600;font-size:12px;position:sticky;top:0;background:var(--bg)}
.hudBox>button i{font-style:normal;color:var(--mute);margin-left:auto}
.hudBox dl{margin:0;padding:0 10px 7px;display:grid;grid-template-columns:auto 1fr;gap:1px 10px}
.hudBox dt{color:var(--mute);white-space:nowrap}.hudBox dd{margin:0;text-align:right;font-family:"Space Grotesk",Inter,sans-serif;font-variant-numeric:tabular-nums;white-space:nowrap}
.hudBox dd.q{display:grid;grid-template-columns:1fr 1fr;gap:0 8px}.hudBox dd .hot{color:var(--err);font-weight:700}.hudBox dd.empty{color:var(--mute)}
.hudBox.fold dl{display:none}
.hudOv{position:absolute;right:12px;bottom:12px;z-index:3;display:flex;gap:6px;align-items:flex-end;pointer-events:none}
.hudOv canvas{display:block;border-radius:10px}
.hudOv canvas,.hudSpd,.hudFl{pointer-events:auto;cursor:grab;touch-action:none;user-select:none}.hudBox>button{touch-action:none;cursor:grab}
.hudFl{position:absolute!important;z-index:5;margin:0!important}.hudDrag{cursor:grabbing!important;opacity:.85;outline:2px solid var(--mint);outline-offset:1px;border-radius:10px}
.hudSpd{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);z-index:3;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,.7);font:700 44px/1 "Space Grotesk",sans-serif;font-variant-numeric:tabular-nums;display:none}
.hudSpd small{font:500 14px Inter,sans-serif;margin-left:4px;opacity:.85}
body.sim .hudSpd.on{display:block}
.hudPop{position:fixed;z-index:50;background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.22);padding:12px 14px;width:min(380px,calc(100vw - 16px));max-height:min(78vh,600px);overflow:auto;font-size:13px}
.hudPop h4{margin:10px 0 6px;font-size:12px;color:var(--mute);font-weight:600}.hudPop h4:first-of-type{margin-top:4px}
.hudPre{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.hudPre button{border:1px solid var(--line);background:var(--panel);border-radius:9px;padding:7px 8px;text-align:left;cursor:pointer;line-height:1.3}
.hudPre button b{display:block;font-size:13px}.hudPre button small{color:var(--mute);font-size:11px}
.hudPre button.on{border-color:var(--ink);background:var(--mint);color:#111}.hudPre button.on small{color:#333}
.hudChips{display:flex;flex-wrap:wrap;gap:5px}
.hudChips button{border:1px solid var(--line);background:var(--bg);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;min-height:30px}
.hudChips button[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.hudPop .row{display:flex;gap:6px;margin-top:10px;justify-content:space-between;align-items:center}
.hudPop .row button{border:1px solid var(--line);background:var(--bg);border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;min-height:30px}
#hudDash{display:none}
html.uiDash :is(.hudBox,.hudOv,.hudSpd){display:none!important}
html.uiDash #hudDash{display:flex;flex-direction:column;gap:8px;padding:10px 12px;flex:1 1 auto;min-height:0;overflow:auto}
.hdTop{display:flex;align-items:flex-end;gap:16px;font-family:"Space Grotesk",Inter,"Noto Sans JP",sans-serif;font-variant-numeric:tabular-nums}
.hdTop div{white-space:nowrap}.hdTop small{display:block;font:500 12px/1.3 Inter,"Noto Sans JP",sans-serif;color:var(--mute)}.hdTop b{font-size:20px;line-height:1.2}
.hdTop .hdV{min-width:112px}.hdTop .hdV b{font-size:44px;line-height:1}.hdTop .hdV small{display:inline;margin-left:4px}.hdTop .hdL{min-width:72px}.hdTop:empty,.hdG:empty,.hdN:empty{display:none}
.hdHead{display:flex;flex-direction:column;gap:8px}.hdG{display:flex;gap:6px;justify-content:center}.hdG canvas{display:block;flex:none}
.hdN{margin:0;display:grid;grid-template-columns:auto 1fr;gap:2px 12px;font-size:13px}.hdN dt{color:var(--mute)}.hdN dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.hdN dd.q{display:grid;grid-template-columns:repeat(4,auto);justify-content:end;gap:0 10px}.hdN .hot{color:var(--err);font-weight:700}
.hdLog canvas#clog{margin:0;height:220px}.hdLog .lg{font-size:12px}
@media(max-width:900px){html.uiDash #hudDash{gap:6px;padding:8px 10px}
 .hdHead:not(.wide){flex-direction:row;align-items:center;justify-content:space-between}.hdHead:not(.wide) .hdTop{display:grid;gap:3px}.hdHead:not(.wide) .hdTop>div:not(.hdV){display:flex;gap:8px;align-items:baseline}.hdHead:not(.wide) .hdTop b{font-size:17px}.hdHead:not(.wide) .hdV b{font-size:44px}.hdHead:not(.wide) .hdC small{order:1}
 .hdLog canvas#clog{height:clamp(96px,16dvh,124px)}.hdLog .lg{margin-top:2px;gap:0 12px}.hdN dd.q{grid-template-columns:repeat(2,auto)}}
@media(max-width:900px){.hudBox{top:auto;bottom:8px;left:8px;max-height:42%;max-width:62%}.hudBox dd{white-space:normal}.hudOv{right:8px;bottom:8px;gap:4px}.hudSpd{bottom:auto;top:46px;font-size:34px}
 .hudPop{left:8px!important;right:8px;width:auto;top:auto!important;bottom:8px}.hudPre{grid-template-columns:1fr}}
@media(pointer:coarse){.hudChips button,.hudPop .row button{min-height:38px;padding:4px 12px}}`;
  document.head.appendChild(css);

  const btn = document.createElement('button'); btn.className = 'btn'; btn.id = 'bHud'; btn.textContent = '表示 ▾'; btn.title = '走行中に出す数値・ステアリング・摩擦円を選ぶ'; btn.setAttribute('aria-haspopup', 'true');
  ovl.insertBefore(btn, ovl.children[2] || null);
  const box = document.createElement('div'); box.className = 'hudBox'; box.id = 'hudBox';
  box.innerHTML = '<button type="button" aria-expanded="true" title="押すと折りたたみ、ドラッグで移動"><span>⠿ 計器</span><i>▾</i></button><dl></dl>'; view.appendChild(box);
  const dl = box.querySelector('dl'), fb = box.querySelector('button');
  const ov = document.createElement('div'); ov.className = 'hudOv'; view.appendChild(ov);
  const spd = document.createElement('div'); spd.className = 'hudSpd'; view.appendChild(spd);
  const pop = document.createElement('div'); pop.className = 'hudPop'; pop.id = 'hudPop'; pop.hidden = true; document.body.appendChild(pop);
  const cvs = {}; for (const [k] of OVL) if (k !== 'ov_spd') { const c = document.createElement('canvas'); c.dataset.k = k; ov.appendChild(c); cvs[k] = c; }

  // 計器欄：js/modes.js が走行中だけ枠へ入れて html.uiDash を付ける。ロガー（#clog）は走行中だけ借りて、終わったら元の場所へ返す
  const dash = document.createElement('div'); dash.id = 'hudDash'; dash.dataset.dock = cfg.dock;
  dash.innerHTML = '<div class="hdHead"><div class="hdTop"></div><div class="hdG"></div></div><div class="hdLog"><div class="lg"><span><i style="background:var(--mintInk)"></i>速度</span><span><i style="background:#999"></i>比較車</span><span><i style="background:#2f9e66"></i>アクセル</span><span><i style="background:#e5484d"></i>ブレーキ</span></div></div><dl class="hdN"></dl>'; view.appendChild(dash);
  const head = dash.querySelector('.hdHead');   // スマホで図が3つまでなら、速度の横に図を並べて欄を低くする
  const dTop = dash.querySelector('.hdTop'), dG = dash.querySelector('.hdG'), dN = dash.querySelector('.hdN'), dLog = dash.querySelector('.hdLog');
  let docked = false; const home = document.createComment('clog');
  function dock(v) {
    if (v === docked) return; docked = v; last = null;
    const log = document.getElementById('clog');
    if (v) {
      for (const [k] of OVL) if (cvs[k]) { cvs[k].classList.remove('hudFl'); for (const q of ['left', 'top', 'right', 'bottom', 'transform']) cvs[k].style[q] = ''; dG.appendChild(cvs[k]); }
      if (log) { log.before(home); dLog.prepend(log); }
    } else {
      for (const [k] of OVL) if (cvs[k]) ov.appendChild(cvs[k]);
      if (log && home.parentNode) home.replaceWith(log);
      place(); pin();
    }
  }
  addEventListener('hud:dock', e => dock(!!e.detail));
  // 図の大きさ：欄の幅に収まる範囲で、スマホは96、PCは118まで
  const dashSize = () => { const r = OVL.reduce((a, [k]) => a + (cvs[k] && on(k) ? (k === 'ov_pedal' ? .42 : 1) : 0), 0), n = OVL.filter(([k]) => cvs[k] && on(k)).length; const wide = r > 2.5; head.classList.toggle('wide', wide); return Math.max(56, Math.min(small() ? 96 : 118, Math.floor((dash.clientWidth - 24 - (small() && !wide ? 170 : 0) - 6 * (n - 1) - 2) / (r || 1)))); };

  const small = () => matchMedia('(max-width:900px)').matches;
  const place = () => { if (cfg.pos?.box) return; if (small()) { box.style.top = ''; return; } const r = ovl.getBoundingClientRect(), p = view.getBoundingClientRect(); box.style.top = Math.max(44, r.bottom - p.top + 6) + 'px'; };
  addEventListener('resize', place);
  const fold = () => { box.classList.toggle('fold', !!cfg.fold); fb.setAttribute('aria-expanded', String(!cfg.fold)); fb.querySelector('i').textContent = cfg.fold ? '▸ 開く' : '▾'; };
  fb.onclick = () => { if (dragged) { dragged = false; return; } cfg.fold = !cfg.fold; save(); fold(); pin(); };
  fold();

  const preNow = () => PRESETS.find(p => { const a = new Set(p.on); return [...NUM.map(x => x[0]), ...OVL.map(x => x[0])].every(k => a.has(k) === on(k)); })?.k;
  const render = () => {
    const cur = preNow();
    pop.innerHTML = `<b>走行中の表示</b><h4>おすすめ</h4><div class="hudPre">${PRESETS.map(p => `<button data-pre="${p.k}" class="${p.k === cur ? 'on' : ''}"><b>${p.n}</b><small>${p.d}</small></button>`).join('')}</div>
${document.documentElement.classList.contains('ui') ? `<h4>置き場所</h4><div class="hudChips"><button data-dock="panel" aria-pressed="${cfg.dock === 'panel'}">計器の欄（ロガーつき）</button><button data-dock="over" aria-pressed="${cfg.dock === 'over'}">3Dの上に重ねる</button></div>` : ''}
<h4>数値</h4><div class="hudChips">${NUM.map(([k, n]) => `<button data-k="${k}" aria-pressed="${on(k)}">${n}</button>`).join('')}</div>
<h4>図</h4><div class="hudChips">${OVL.filter(([k]) => !docked || cvs[k]).map(([k, n]) => `<button data-k="${k}" aria-pressed="${on(k)}">${n}</button>`).join('')}</div>
<div class="row"><button data-all="0">すべて消す</button>${docked ? '' : '<button data-unpin>位置を元に戻す</button>'}<button data-close>閉じる</button></div>${docked ? '' : '<p style="margin:8px 0 0;font-size:11px;color:var(--mute)">計器ウィンドウ（見出し）と重ねた表示は、ドラッグで好きな場所へ動かせます。</p>'}`;
  };
  pop.onclick = e => {
    const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
    if (b.dataset.pre) { const p = PRESETS.find(x => x.k === b.dataset.pre); cfg.on = Object.fromEntries(p.on.map(k => [k, 1])); cfg.fold = false; fold(); }
    else if (b.dataset.dock) { cfg.dock = dash.dataset.dock = b.dataset.dock; dispatchEvent(new Event('hud:pref')); }
    else if (b.dataset.k) cfg.on[b.dataset.k] = on(b.dataset.k) ? 0 : 1;
    else if (b.dataset.all) cfg.on = {};
    else if (b.hasAttribute('data-close')) { pop.hidden = true; return; }
    else if (b.hasAttribute('data-unpin')) unpinAll();
    save(); render(); apply(); last = null;
  };
  btn.onclick = e => {
    e.stopPropagation(); if (!pop.hidden) { pop.hidden = true; return; }
    document.getElementById('volPop')?.setAttribute('hidden', ''); render(); pop.hidden = false;
    if (!small()) { const r = btn.getBoundingClientRect(); pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px'; pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px'; }
  };
  addEventListener('pointerdown', e => { if (!e.target.closest('#hudPop,#bHud')) pop.hidden = true; });
  addEventListener('keydown', e => { if (e.key === 'Escape') pop.hidden = true; });

  const apply = () => { for (const k in cvs) cvs[k].style.display = on(k) ? '' : 'none'; spd.classList.toggle('on', on('ov_spd')); };
  const lift = () => { if (cfg.pos?.box) return; box.style.bottom = small() && ov.offsetHeight ? (ov.offsetHeight + 14) + 'px' : ''; };
  // ---- フロート：ドラッグで動かす（マウス・タッチ共通）。位置は画面に対する割合で保存し、画面の大きさが変わっても中に収める ----
  cfg.pos = cfg.pos || {};
  const els = () => ({ box, ov_spd: spd, ...cvs });
  let dragged = false;
  const float = el => { if (el.parentNode !== view) view.appendChild(el); el.classList.add('hudFl'); el.style.transform = 'none'; el.style.right = 'auto'; el.style.bottom = 'auto'; };
  const putAt = (el, X, Y) => { const W = view.clientWidth, H = view.clientHeight; el.style.left = Math.max(0, Math.min(X, W - el.offsetWidth)) + 'px'; el.style.top = Math.max(0, Math.min(Y, H - Math.min(el.offsetHeight, 40))) + 'px'; };
  function pin() { if (docked) return; const W = view.clientWidth, H = view.clientHeight; if (!W) return; for (const [k, el] of Object.entries(els())) { const p = cfg.pos[k]; if (!p) continue; float(el); putAt(el, p.x * W, p.y * H); } }
  function unpinAll() { cfg.pos = {}; for (const el of Object.values(els())) { el.classList.remove('hudFl'); for (const q of ['left', 'top', 'right', 'bottom', 'transform']) el.style[q] = ''; } if (!docked) for (const [k] of OVL) if (cvs[k]) ov.appendChild(cvs[k]); place(); lift(); }
  for (const [k, el] of Object.entries(els())) {
    const handle = k === 'box' ? fb : el;
    handle.addEventListener('pointerdown', e => {
      if (e.button > 0 || docked) return; e.stopPropagation(); const r = el.getBoundingClientRect(), v = view.getBoundingClientRect(), sx = e.clientX, sy = e.clientY, ox = r.left - v.left, oy = r.top - v.top; let mv = false;
      dragged = false;   // 要素を付け替えるとポインターの捕捉が外れるので、動きは window で受ける
      const move = ev => { const dx = ev.clientX - sx, dy = ev.clientY - sy; if (!mv && Math.hypot(dx, dy) < 5) return; if (!mv) { mv = true; float(el); el.classList.add('hudDrag'); } putAt(el, ox + dx, oy + dy); ev.preventDefault(); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); el.classList.remove('hudDrag');
        if (mv) { dragged = true; cfg.pos[k] = { x: parseFloat(el.style.left) / view.clientWidth, y: parseFloat(el.style.top) / view.clientHeight }; save(); } };
      addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
  }
  addEventListener('resize', () => setTimeout(pin, 30));
  apply();

  // ---- 重ねる表示の描画 ----
  const trail = [];
  const prep = (c, w, h) => { const dpr = Math.min(devicePixelRatio || 1, 2); if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; c.style.width = w + 'px'; c.style.height = h + 'px'; } const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h); x.fillStyle = 'rgba(14,15,14,.58)'; x.beginPath(); x.roundRect(0, 0, w, h, 10); x.fill(); return x; };
  const label = (x, t, X, Y, al = 'left', col = 'rgba(255,255,255,.75)') => { x.fillStyle = col; x.font = '500 10px Inter,"Noto Sans JP",sans-serif'; x.textAlign = al; x.fillText(t, X, Y); };
  function drawSteer(P, S) {
    const s = S, c = cvs.ov_steer, x = prep(c, s, s), cx = s / 2, cy = s / 2 - 4, R = s * .34, a = (P.delta || 0) * ratio();
    x.save(); x.translate(cx, cy); x.rotate(-a);
    x.strokeStyle = '#ececea'; x.lineWidth = s * .07; x.beginPath(); x.arc(0, 0, R, 0, Math.PI * 2); x.stroke();
    x.lineWidth = s * .055; x.strokeStyle = '#9b9c9a'; x.beginPath(); x.moveTo(-R, 0); x.lineTo(R, 0); x.moveTo(0, 0); x.lineTo(0, R); x.stroke();
    x.fillStyle = '#ececea'; x.beginPath(); x.arc(0, 0, R * .28, 0, Math.PI * 2); x.fill();
    x.strokeStyle = '#b8f5d0'; x.lineWidth = s * .08; x.beginPath(); x.arc(0, 0, R, -Math.PI / 2 - .2, -Math.PI / 2 + .2); x.stroke();
    x.restore();
    const d = a / DEG; label(x, `${Math.abs(d) < .5 ? '' : d > 0 ? '左 ' : '右 '}${fx(Math.abs(d))}°`, cx, s - 6, 'center', '#fff');
  }
  function drawGG(P, S, c0) {
    const s = S, c = cvs.ov_gg, x = prep(c, s, s), cx = s / 2, cy = s / 2 + 2, R = s * .4;
    const v = c0.S.veh, m = c0.run.d?.m || 1500, lim = (v.fr || 1) * (P.muRd ?? 1) * (1 + Math.max(0, P.Fdown || 0) / (m * G));
    const sc = Math.max(1.2, Math.ceil(lim * 1.15 * 2) / 2);
    x.strokeStyle = 'rgba(255,255,255,.22)'; x.lineWidth = 1;
    for (let gq = .5; gq <= sc + 1e-6; gq += .5) { x.beginPath(); x.arc(cx, cy, R * gq / sc, 0, Math.PI * 2); x.stroke(); }
    x.beginPath(); x.moveTo(cx - R, cy); x.lineTo(cx + R, cy); x.moveTo(cx, cy - R); x.lineTo(cx, cy + R); x.stroke();
    x.setLineDash([4, 3]); x.strokeStyle = '#e9951c'; x.lineWidth = 1.5; x.beginPath(); x.arc(cx, cy, R * lim / sc, 0, Math.PI * 2); x.stroke(); x.setLineDash([]);
    const px = (ay, ax) => [cx - ay / G / sc * R, cy - ax / G / sc * R];
    for (let i = 0; i < trail.length; i++) { const [X, Y] = px(trail[i][0], trail[i][1]); x.fillStyle = `rgba(184,245,208,${.15 + .5 * i / trail.length})`; x.fillRect(X - 1, Y - 1, 2, 2); }
    const [X, Y] = px(P.ay, P.ax), g = Math.hypot(P.ay, P.ax) / G;
    x.fillStyle = g > lim * .95 ? '#e5484d' : '#b8f5d0'; x.beginPath(); x.arc(X, Y, 4.5, 0, Math.PI * 2); x.fill();
    label(x, '加速', cx, 11, 'center'); label(x, `${fx(g, 2)}G`, 4, s - 4, 'left', '#fff'); if (s >= 70) label(x, `目安${fx(lim, 1)}`, s - 4, s - 4, 'right', '#e9951c');
  }
  function drawTire(P, S) {
    const s = S, c = cvs.ov_tire, x = prep(c, s, s), r = s * .17;
    const pos = [[.29, .3], [.71, .3], [.29, .67], [.71, .67]];
    for (let i = 0; i < 4; i++) {
      const cx = pos[i][0] * s, cy = pos[i][1] * s, fxw = P.fxw?.[i] || 0, fyw = P.fyw?.[i] || 0, h = Math.hypot(fxw, fyw), u = Math.min(P.use?.[i] || 0, 1.15);
      x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.stroke();
      const X = h > 1 ? cx - fyw / h * u * r : cx, Y = h > 1 ? cy - fxw / h * u * r : cy;
      x.strokeStyle = 'rgba(255,255,255,.5)'; x.beginPath(); x.moveTo(cx, cy); x.lineTo(X, Y); x.stroke();
      x.fillStyle = u > .95 ? '#e5484d' : u > .8 ? '#e9951c' : '#b8f5d0'; x.beginPath(); x.arc(X, Y, 3.5, 0, Math.PI * 2); x.fill();
      label(x, WN[i], cx, cy + r + 9, 'center');
    }
    if (s > 90) label(x, '4輪 μ使用', 5, 11);
  }
  function drawPedal(P, S) {
    const w = Math.round(S * .42), h = S, c = cvs.ov_pedal, x = prep(c, w, h), bw = w * .28, H = h - 30;
    const bar = (X, v, col, t) => { x.fillStyle = 'rgba(255,255,255,.14)'; x.fillRect(X, 14, bw, H); x.fillStyle = col; const hh = H * Math.min(Math.max(v, 0), 1); x.fillRect(X, 14 + H - hh, bw, hh); label(x, t, X + bw / 2, h - 5, 'center'); };
    bar(w * .14, P.o?.thr || 0, '#6fd8a0', 'A'); bar(w * .58, P.o?.brk || 0, '#e5484d', 'B');
  }
  // ---- 数値ウィンドウ ----
  let last = null, lastT = 0;
  // 計器欄の1段目：速度を大きく、計測中のタイム（なければ経過時間）、比較車との差
  const TOP = ['v', 'lap', 'cmp'], N = Object.fromEntries(NUM.map(x => [x[0], x[2]]));
  function top(c) {
    const g = c.ghost, a = [];
    if (on('v')) a.push(`<div class="hdV"><b>${fx(c.P.u * 3.6)}</b><small>km/h</small></div>`);
    if (on('lap')) { const l = N.lap(c); a.push(`<div class="hdL"><small>${l == null ? '時間' : '計測'}</small><b>${l ?? N.t(c)}</b></div>`); }
    if (on('cmp') && g) { const d = c.run.sAlong && g.sAlong ? c.run.sAlong() - g.sAlong() : null; a.push(`<div class="hdC"><small>比較車 ${fx(g.P.u * 3.6)} km/h</small><b>${d == null ? '—' : `${d >= 0 ? '前' : '後'} ${fx(Math.abs(d))} m`}</b></div>`); }
    const h = a.join(''); if (h !== dTop._h) { dTop.innerHTML = h; dTop._h = h; }
  }
  function nums(c) {
    const rows = [];
    for (const [k, n, f] of NUM) {
      if (!on(k) || (docked && TOP.includes(k))) continue; let v; try { v = f(c); } catch (e) { v = null; } if (v == null) continue;
      if (typeof v === 'object') rows.push(`<dt>${n}</dt><dd class="q">${v.q.map((q, i) => `<span class="${v.hot[i] ? 'hot' : ''}"><small>${WN[i]}</small> ${q}</span>`).join('')}</dd>`);
      else rows.push(`<dt>${n}</dt><dd>${v}</dd>`);
    }
    if (docked) { const h = rows.join(''); if (h !== last) { dN.innerHTML = h; last = h; } top(c); return; }
    const h = rows.join('') || '<dt></dt><dd class="empty">「表示 ▾」で項目を選べます</dd>';
    if (h !== last) { dl.innerHTML = h; last = h; }
  }
  return {
    start() { trail.length = 0; last = null; place(); apply(); setTimeout(() => { place(); pin(); }, 50); },
    stop() { pop.hidden = true; },
    // ctx: { run, ghost, simT, minT, gmin, S }
    frame(ctx) {
      const P = ctx.run.P;
      trail.push([P.ay, P.ax]); if (trail.length > 90) trail.shift();
      const S = docked ? dashSize() : small() ? 76 : 118;
      if (on('ov_steer')) drawSteer(P, S); if (on('ov_gg')) drawGG(P, S, ctx); if (on('ov_tire')) drawTire(P, S); if (on('ov_pedal')) drawPedal(P, S);
      if (!docked && on('ov_spd')) { const t = `${fx(P.u * 3.6)}<small>km/h</small>`; if (spd._t !== t) { spd.innerHTML = t; spd._t = t; } }
      const now = performance.now(); if (now - lastT > 120) { lastT = now; nums({ ...ctx, P, wheelDeg }); if (!docked) lift(); }
    },
  };
}
