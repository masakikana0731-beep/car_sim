// 「ゲームのログ」の画面：Assetto Corsa で自分が走った記録を選び、モーターのトルクとインバーターの使われ方を見る（2026-12-29）
// 本体（index.html）の車・走りの結果には触らない。計算は inverterEval（今までの解析と同じもの）、記録の読み取りは aclog.js
// 記録の選び方：①ファイルを選ぶ・落とす ②tools/aclog_server.py で開いたときは、保存先の記録が新しい順に一覧に出る
import { inverterEval, damageBySeg, motorEnvelope, INV_COND, INV_DT } from './inverter.js';
import { PRESETS, defaults } from './spec.js';
import { parseAcLog, acToRun, acEvSpec, cutRun } from './aclog.js';

const $ = s => document.querySelector(s), esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fx = (v, d = 0) => Number.isFinite(v) ? v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
const RAMP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#faba39', '#f66b19', '#ca2a04'].map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
const col = f => { f = Math.min(1, Math.max(0, f)) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, Math.floor(f)), t = f - i; return `rgb(${RAMP[i].map((x, j) => Math.round(x + (RAMP[i + 1][j] - x) * t)).join(',')})`; };
const EVS = [['ac', 'GT86 EV（ゲームのEV版と同じ動力）'], ...Object.entries(PRESETS).filter(([, p]) => p.veh.pt === 'ev' && (p.veh.pF > 0 || p.veh.pR > 0)).map(([k, p]) => [k, p.n.replace('（推定値を含む）', '')])];
const st = { raw: null, name: '', R: null, seg: -1, ev: 'ac', dev: 'SiC', met: 'T', Tw0: INV_COND.Tw0, Tamb: INV_COND.Tamb, out: null, hov: null, tok: 0, list: null };

const css = document.createElement('style'); css.textContent = `#acModal{z-index:70}#acModal>div{width:min(1100px,100%);max-height:94vh;overflow:auto;display:block}#acModal h3{margin:14px 0 6px}#acModal .drop{border:1px dashed var(--line);border-radius:8px;padding:12px;display:flex;gap:10px;flex-wrap:wrap;align-items:center}#acModal .drop.over{border-color:var(--mintInk)}#acModal .wide{max-width:100%}`;
document.head.appendChild(css);
const M = document.createElement('div'); M.className = 'modal'; M.id = 'acModal';
M.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="acH"><div class="row" style="margin:0;align-items:center"><b id="acH">ゲームのログを解析</b><button class="btn" id="acClose" style="margin-left:auto">閉じる</button></div>
<div class="drop" id="acDrop"><label class="btn pri">ログを選ぶ<input type="file" id="acFile" accept=".csv" hidden></label><select id="acList" class="inp wide" style="width:auto" hidden aria-label="保存された記録"></select><span class="msg" style="margin:0">Assetto Corsa の「car-sim Logger」が保存した CSV。ここに落としても読めます。ファイルは外に送りません。</span></div>
<p class="msg" id="acMsg" role="status" hidden></p><div id="acBody"></div></div>`;
document.body.appendChild(M);
const btn = document.createElement('button'); btn.className = 'btn'; btn.id = 'acOpen'; btn.textContent = 'ゲームのログ'; btn.title = 'Assetto Corsa で自分が走った記録から、トルクとインバーターの使われ方を見る';
$('#clsBtn')?.after(btn);
const msg = (t, err) => { const e = $('#acMsg'); e.hidden = !t; e.textContent = t || ''; e.style.color = err ? 'var(--err)' : ''; };
const open = on => { M.classList.toggle('on', on); if (on) { loadList(); if (st.out) draw(); } };
btn.onclick = () => open(true); $('#acClose').onclick = () => open(false); M.addEventListener('click', e => { if (e.target === M) open(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && M.classList.contains('on')) open(false); });
$('#acFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) load(await f.text(), f.name); };
const D = $('#acDrop'); for (const t of ['dragenter', 'dragover']) D.addEventListener(t, e => { e.preventDefault(); D.classList.add('over'); });
D.addEventListener('dragleave', () => D.classList.remove('over')); D.addEventListener('drop', async e => { e.preventDefault(); D.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) load(await f.text(), f.name); });

// PC で開いたとき（aclog_server.py）だけ一覧が返る。公開ページでは返らないので、ファイルを選ぶ
async function loadList() {
  let L = null; try { const r = await fetch('aclogs/index.json', { cache: 'no-store' }); if (r.ok) L = await r.json(); } catch (e) { }
  if (!Array.isArray(L)) return; const s = $('#acList'); s.hidden = false; st.list = L;
  s.innerHTML = L.length ? `<option value="">保存された記録（${L.length}本）</option>` + L.map(f => `<option value="${esc(f.name)}"${f.name === st.name ? ' selected' : ''}>${esc(f.name.replace(/\.csv$/, ''))}（${fx(f.size / 1024)} KB）</option>`).join('') : '<option value="">まだ記録がありません</option>';
  s.onchange = () => s.value && pick(s.value); if (L.length && !st.raw) pick(L[0].name);   // 最初はいちばん新しい記録
}
async function pick(n) { try { const r = await fetch('aclogs/' + encodeURIComponent(n), { cache: 'no-store' }); if (!r.ok) throw new Error('読めませんでした（' + r.status + '）'); await load(await r.text(), n); } catch (e) { msg(String(e.message || e), true); } }
async function load(text, name) { try { st.raw = parseAcLog(text); st.name = name; st.seg = -1; if ($('#acList') && !$('#acList').hidden) $('#acList').value = name; await calc(); } catch (e) { msg(`${name}：${e.message || e}`, true); } }

async function calc() {
  if (!st.raw) return; const tok = ++st.tok; msg('計算中…'); await new Promise(r => setTimeout(r, 20));
  try {
    const S = st.ev === 'ac' ? acEvSpec() : defaults(st.ev), R = acToRun(st.raw, S), C = cutRun(R, R.segs[st.seg]);
    const o = await inverterEval(C.log, S, () => new Promise(r => setTimeout(r)), { Tw0: st.Tw0, Tamb: st.Tamb }, { full: true }); if (tok !== st.tok) return;
    if (!o) { st.out = null; $('#acBody').innerHTML = ''; return msg('この範囲は短すぎるか、駆動していないため計算できません。', true); }
    st.R = R; st.C = C; st.out = o; st.hov = null; msg(''); draw();
  } catch (e) { if (tok === st.tok) { console.error(e); msg('計算でエラー：' + (e.message || e), true); } }
}
// 前後の軸をまとめた時系列。T は1台ぶんのトルク（軸の大きいほう）
function series() {
  const A = st.out.dev[st.dev], P = A.per, n = P[0].t.length, z = () => new Float32Array(n), s = { n, t: P[0].t, idx: P[0].idx, tj: z().fill(-99), tw: z().fill(-99), pinv: z(), pmot: z(), T: z(), v: z() };
  for (let i = 0; i < n; i++) { s.v[i] = st.out.L[s.idx[i]]?.v || 0; for (const p of P) { const F = p.full; s.tj[i] = Math.max(s.tj[i], F.Tj[i]); s.tw[i] = Math.max(s.tw[i], F.Tw[i]); s.pinv[i] += F.Pinv[i] * p.k / 1000; s.pmot[i] += F.Pmot[i] * p.k / 1000; if (Math.abs(F.T[i]) > Math.abs(s.T[i])) s.T[i] = F.T[i]; } }
  return s;
}
const METS = { T: ['モーターのトルク', 'N·m', 0], pinv: ['インバーター損失', 'kW', 1], tj: ['Tj（素子の温度）', '°C', 0], v: ['車速', 'km/h', 0] };
function draw() {
  const o = st.out, A = o.dev[st.dev], R = st.R, C = st.C, m = R.meta, q = R.st, drive = k => C.log.reduce((s, r, i, L) => { if (!i) return 0; const F = r.FxF + r.FxR, w = F * r.v / 3.6 * (r.t - L[i - 1].t) / 3600; return s + (k > 0 ? Math.max(w, 0) : Math.max(-w, 0)); }, 0);
  const kpi = (n, v, u, warn) => `<div class="kpi"><span>${n}</span><b class="num${warn ? ' up' : ''}">${v}<small> ${u}</small></b></div>`;
  const opt = (L, v) => L.map(([k, n]) => `<option value="${k}"${String(k) === String(v) ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const time = C.log.at(-1).t - C.log[0].t, note = [];
  if (st.ev === 'ac' && !/_ev$/.test(m.car || '')) note.push(`走った車（${esc(m.carName || m.car)}）は EV 版ではないので、「同じ走りを GT86 EV のモーターでしたら」の計算です。`);
  if (q.clip > .5) note.push(`モーターの力が足りない時間が ${fx(q.clip, 1)} 秒ありました。そこは出せる最大の力で計算しています。`);
  if (!q.table) note.push(Number.isFinite(q.check) ? `ゲームのトルクの表と走りの力が合わない（比 ${fx(q.check, 2)}）ので、走りから逆に求めた力だけを使いました。` : '全開の時間が短いため、走りから逆に求めた力だけを使いました。');
  $('#acBody').innerHTML = `<p style="margin:12px 0 8px"><b>${esc(m.trackName || m.track)}</b>　${esc(m.carName || m.car)}　<span class="msg">${esc(m.date)}</span></p>
  <div class="row ictl"><label>範囲<select id="acSeg" class="inp">${opt([[-1, '全部'], ...R.segs.map((s, i) => [i, s.n])], st.seg)}</select></label><label>動力（モーター）<select id="acEv" class="inp">${opt(EVS, st.ev)}</select></label><label>素子<select id="acDev" class="inp">${opt([['SiC', 'SiC MOSFET'], ['IGBT', 'Si IGBT']], st.dev)}</select></label>
  <label>初期水温<div class="u"><input type="number" id="acTw" value="${st.Tw0}"><i>°C</i></div></label><label>外気温<div class="u"><input type="number" id="acTa" value="${st.Tamb}"><i>°C</i></div></label></div>
  ${note.map(n => `<p class="msg">${n}</p>`).join('')}
  <div class="kpis" style="margin-top:10px">${kpi('走った距離', fx(o.dist, 2), 'km')}${kpi('時間', `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`, '')}${kpi('モーターが出した', fx(drive(1)), 'Wh')}${kpi('回生した', fx(drive(-1)), 'Wh')}${kpi('インバーター損失', fx(A.loss_Wh), 'Wh')}${kpi('モーター損失', fx(A.mot_Wh), 'Wh')}${kpi(`Tj ピーク（上限 ${A.tjmax}）`, fx(A.tjPeak), '°C', A.tjPeak > A.tjmax)}${kpi('冷却水 最高', fx(A.twMax, 1), '°C')}${kpi('寿命消費／回', fx(A.D * 1e6, A.D < 1e-5 ? 2 : 0), 'ppm')}</div>
  <h3>車速</h3><canvas class="ich" id="acV" style="height:120px"></canvas>
  <h3>モーターのトルク（1台ぶん、＋は駆動・−は回生）</h3><canvas class="ich" id="acT"></canvas>
  <h3>インバーターとモーターの損失</h3><div class="leg"><span><i style="background:#f47230"></i>インバーター</span><span><i style="background:#8a72ea"></i>モーター</span></div><canvas class="ich" id="acP"></canvas>
  <h3>温度</h3><div class="leg"><span><i style="background:#338ced"></i>Tj（素子）</span><span><i style="background:#00a888"></i>冷却水</span><span><i class="dash"></i>Tj 上限</span></div><canvas class="ich" id="acJ"></canvas>
  <div class="igrid"><div><h3>モーターの動作点（トルク×回転数、1台ぶん）</h3><div class="leg"><span><i style="background:var(--ink)"></i>モーターの性能の外形</span><span>色：そこにいた時間（青 短い、赤 長い）</span></div><canvas class="ich sq" id="acO"></canvas></div>
  <div><h3>走った道の色分け</h3><div class="leg"><select id="acMet" class="inp" style="width:auto;height:30px" aria-label="色分けの指標">${opt(Object.entries(METS).map(([k, v]) => [k, v[0]]), st.met)}</select><span id="acMr"></span></div><canvas class="ich sq" id="acM"></canvas></div></div>
  <h3>区間ごと</h3><div style="overflow-x:auto"><table><thead><tr><th>区間</th><th class="r">時間</th><th class="r">駆動</th><th class="r">回生</th><th class="r">トルク最大</th><th class="r">Tj 最高</th><th class="r">寿命消費</th></tr></thead><tbody id="acS"></tbody></table></div>
  <p class="msg">力の求め方：${q.table ? 'アクセルを踏んでいる間と離している間は、ゲームの車のトルクの表とアクセル開度から。ブレーキ中と空転を抑える制御が効いている間は、走り（加速・坂・空気抵抗など）から逆に計算。' : '走り（加速・坂・空気抵抗など）から逆に計算。'}ブレーキ中の回生は、ゲームにはない機能なので「駆動輪の受け持ち分だけ回生する」と仮定した値です。モーターの定数・冷却・寿命の式は今までの解析と同じ推定値です。</p>`;
  const on = (id, f) => $(id).onchange = e => f(e.target.value);
  on('#acSeg', v => { st.seg = +v; calc(); }); on('#acEv', v => { st.ev = v; calc(); }); on('#acDev', v => { st.dev = v; draw(); }); on('#acMet', v => { st.met = v; charts(); });
  const tmp = k => v => { if (v !== '' && Number.isFinite(+v)) { st[k] = +v; calc(); } }; on('#acTw', tmp('Tw0')); on('#acTa', tmp('Tamb'));
  // 区間の表（範囲を1つ選んだときはその区間だけ）
  const s = st.s = series(), t0 = o.L[0].t, sg = st.seg < 0 ? R.segs : [R.segs[st.seg]], dm = damageBySeg(A, sg, o.Q);
  $('#acS').innerHTML = sg.map((g, k) => {
    let T = 0, tj = -99; for (let i = 0; i < s.n; i++) { const t = s.t[i] + t0; if (t < g.ta || t > g.tb) continue; T = Math.max(T, s.T[i]); tj = Math.max(tj, s.tj[i]); }
    let a = 0, b = 0; for (let i = 1; i < o.L.length; i++) { const r = o.L[i]; if (r.t < g.ta || r.t > g.tb) continue; const w = (r.FxF + r.FxR) * r.v / 3.6 * (r.t - o.L[i - 1].t) / 3600; w > 0 ? a += w : b -= w; }
    return `<tr><td>${esc(g.n)}</td><td class="r num">${fx(g.tb - g.ta, 1)} s</td><td class="r num">${fx(a)} Wh</td><td class="r num">${fx(b)} Wh</td><td class="r num">${fx(T)} N·m</td><td class="r num">${fx(tj)} °C</td><td class="r num">${fx(dm[k].D * 1e6, dm[k].D < 1e-5 ? 2 : 0)} ppm</td></tr>`; }).join('');
  for (const id of ['acV', 'acT', 'acP', 'acJ']) { const c = $('#' + id); c.onpointermove = e => { const b = c.getBoundingClientRect(); st.hov = Math.max(0, Math.min(s.n - 1, Math.round((e.clientX - b.left - 40) / (b.width - 48) * (s.n - 1)))); charts(); }; c.onpointerleave = () => { st.hov = null; charts(); }; }
  charts();
}
function cv(id) { const c = $('#' + id); if (!c?.clientWidth) return null; const w = c.clientWidth, h = c.clientHeight, d = Math.min(devicePixelRatio, 2); if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); } const x = c.getContext('2d'); x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h); x.font = '10px Inter,sans-serif'; return { x, w, h }; }
const probe = document.createElement('span'); probe.style.display = 'none'; document.body.appendChild(probe);
const css1 = n => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; };
const nice = v => { const p = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9))), f = v / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; };
function charts() {
  const s = st.s, o = st.out, A = o?.dev[st.dev]; if (!s || !A) return; const C = { mute: css1('--mute'), line: css1('--line'), ink: css1('--ink'), bg: css1('--bg') }, te = Math.max(s.t[s.n - 1], 1);
  const mx = a => { let m = -1e9; for (const v of a) if (v > m) m = v; return m; }, mn = a => { let m = 1e9; for (const v of a) if (v < m) m = v; return m; };
  const plot = (id, lo, hi, unit, L, lim) => {
    const g = cv(id); if (!g) return; const { x, w, h } = g, X = t => 40 + t / te * (w - 48), Y = v => 8 + (1 - (v - lo) / (hi - lo)) * (h - 24), sp = nice((hi - lo) / 4), ts = nice(te / 6);
    x.strokeStyle = C.line; x.fillStyle = C.mute; x.lineWidth = 1; for (let v = Math.ceil(lo / sp) * sp; v <= hi; v += sp) { x.beginPath(); x.moveTo(40, Y(v)); x.lineTo(w - 8, Y(v)); x.stroke(); x.fillText(fx(v, sp < 1 ? 1 : 0), 2, Y(v) + 3); } x.fillText(unit, 2, 9); for (let t = 0; t <= te; t += ts) x.fillText(fx(t) + 's', X(t) - 4, h - 2);
    if (lim) { x.setLineDash([4, 3]); x.strokeStyle = C.mute; x.beginPath(); x.moveTo(40, Y(lim)); x.lineTo(w - 8, Y(lim)); x.stroke(); x.setLineDash([]); }
    // 長い記録は、1画素の中の最大と最小を結ぶ（山を落とさない）
    const px = Math.max(1, Math.floor(w - 48)); for (const [a, c] of L) { x.strokeStyle = c; x.lineWidth = 1.6; x.lineJoin = 'round'; x.beginPath(); if (s.n <= px * 2) for (let i = 0; i < s.n; i++) i ? x.lineTo(X(s.t[i]), Y(a[i])) : x.moveTo(X(s.t[i]), Y(a[i])); else for (let k = 0; k < px; k++) { let l = 1e9, u = -1e9; for (let i = Math.floor(k * s.n / px); i < Math.floor((k + 1) * s.n / px); i++) { l = Math.min(l, a[i]); u = Math.max(u, a[i]); } k ? x.lineTo(40 + k, Y(l)) : x.moveTo(40, Y(l)); x.lineTo(40 + k, Y(u)); } x.stroke(); }
    if (st.hov != null) { const i = st.hov, xx = X(s.t[i]), t = `${fx(s.t[i], 1)} s　` + L.map(q => fx(q[0][i], unit === 'kW' ? 2 : 0)).join(' / ') + ' ' + unit; x.strokeStyle = C.ink; x.globalAlpha = .5; x.beginPath(); x.moveTo(xx, 6); x.lineTo(xx, h - 14); x.stroke(); x.globalAlpha = 1; x.font = '11px Inter,sans-serif'; const tw = x.measureText(t).width + 10, bx = Math.min(w - tw - 2, xx + 6); x.fillStyle = C.bg; x.fillRect(bx, 6, tw, 18); x.strokeStyle = C.line; x.strokeRect(bx, 6, tw, 18); x.fillStyle = C.ink; x.fillText(t, bx + 5, 19); }
  };
  const tl = Math.min(-20, mn(s.T) * 1.1); plot('acV', 0, Math.max(20, mx(s.v) * 1.08), 'km/h', [[s.v, C.ink]]); plot('acT', tl, Math.max(20, mx(s.T) * 1.1), 'N·m', [[s.T, '#338ced']]);
  plot('acP', 0, Math.max(.5, mx(s.pinv), mx(s.pmot)) * 1.08, 'kW', [[s.pmot, '#8a72ea'], [s.pinv, '#f47230']]); plot('acJ', Math.min(st.Tamb, st.Tw0) - 5, Math.max(A.tjmax, A.tjPeak) + 12, '°C', [[s.tw, '#00a888'], [s.tj, '#338ced']], A.tjmax);
  // 動作点
  let g = cv('acO'); if (g) {
    const { x, w, h } = g; let rd = 1, td = 1; for (const p of A.per) for (let i = 0; i < p.full.T.length; i++) { rd = Math.max(rd, p.full.rpm[i]); td = Math.max(td, Math.abs(p.full.T[i])); }
    const E = o.axles.map(a => motorEnvelope(a.mc, Math.max(rd * 1.12, 3000))), rm = E[0].rpm.at(-1), tq = Math.max(td, ...E.map(e => Math.max(e.mot[0], -e.gen[0]))) * 1.08, X = r => 40 + r / rm * (w - 48), Y = t => 8 + (1 - (t + tq) / 2 / tq) * (h - 24), NX = Math.max(24, Math.round((w - 48) / 7)), NY = Math.max(20, Math.round((h - 24) / 7)), H = new Float32Array(NX * NY); let hm = 0;
    for (const p of A.per) for (let i = 0; i < p.full.T.length; i++) { if (p.full.rpm[i] < 1) continue; const k = Math.min(NY - 1, Math.max(0, Math.floor((p.full.T[i] + tq) / 2 / tq * NY))) * NX + Math.min(NX - 1, Math.floor(p.full.rpm[i] / rm * NX)); H[k] += INV_DT; hm = Math.max(hm, H[k]); }
    const lg = Math.log(1 + hm / INV_DT); for (let k = 0; k < H.length; k++) if (H[k]) { x.fillStyle = col(.08 + .84 * Math.log(1 + H[k] / INV_DT) / lg); x.fillRect(40 + k % NX * (w - 48) / NX, 8 + (NY - 1 - Math.floor(k / NX)) * (h - 24) / NY, (w - 48) / NX + .5, (h - 24) / NY + .5); }
    x.fillStyle = C.mute; x.strokeStyle = C.line; x.beginPath(); x.moveTo(40, Y(0)); x.lineTo(w - 8, Y(0)); x.stroke(); const ts = nice(tq / 2), rs = nice(rm / 4); for (let t = -Math.floor(tq / ts) * ts; t <= tq; t += ts) x.fillText(fx(t), 2, Y(t) + 3); x.fillText('N·m', 2, 8); for (let r = 0; r <= rm; r += rs) x.fillText(fx(r), Math.min(X(r) - 8, w - 34), h - 2);
    x.strokeStyle = C.ink; x.lineWidth = 2; for (const e of E) for (const a of [e.mot, e.gen]) { x.beginPath(); e.rpm.forEach((r, i) => i ? x.lineTo(X(r), Y(a[i])) : x.moveTo(X(r), Y(a[i]))); x.stroke(); }
    if (st.hov != null) { const p = A.per[0].full, i = st.hov; x.fillStyle = C.ink; x.strokeStyle = C.bg; x.beginPath(); x.arc(X(p.rpm[i]), Y(p.T[i]), 5, 0, 7); x.fill(); x.stroke(); }
  }
  // 走った道
  g = cv('acM'); if (g) {
    const { x, w, h } = g, L = o.L, a = s[st.met], lo = mn(a), hi = Math.max(mx(a), lo + 1e-3), xs = L.map(r => r.x), ys = L.map(r => r.y), x0 = mn(xs), x1 = mx(xs), y0 = mn(ys), y1 = mx(ys), sc = Math.min((w - 16) / Math.max(x1 - x0, 1), (h - 16) / Math.max(y1 - y0, 1)), P = r => [(w - (x1 - x0) * sc) / 2 + (r.x - x0) * sc, h - (h - (y1 - y0) * sc) / 2 - (r.y - y0) * sc];
    x.lineWidth = 4; x.lineCap = 'round'; const sp = Math.max(1, Math.floor(s.n / 3000)); let p0 = null; for (let i = 0; i < s.n; i += sp) { const r = L[s.idx[i]]; if (!r) continue; const p = P(r); if (p0) { x.strokeStyle = col((a[i] - lo) / (hi - lo)); x.beginPath(); x.moveTo(...p0); x.lineTo(...p); x.stroke(); } p0 = p; }
    if (st.hov != null && L[s.idx[st.hov]]) { x.fillStyle = C.ink; x.strokeStyle = C.bg; x.lineWidth = 2; x.beginPath(); x.arc(...P(L[s.idx[st.hov]]), 6, 0, 7); x.fill(); x.stroke(); }
    const [, u, d] = METS[st.met]; $('#acMr').textContent = `青 ${fx(lo, d)} 〜 赤 ${fx(hi, d)} ${u}`;
  }
}
addEventListener('resize', () => { if (M.classList.contains('on') && st.out) charts(); });
if (new URLSearchParams(location.search).has('aclog')) open(true);   // 起動用の .bat から開いたとき
