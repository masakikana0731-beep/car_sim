// 画面の形を選んで切り替える（2026-12-12）。
//   案A かんたん3ステップ：① 車をえらぶ → ② 走らせる → ③ けっか（細かい機能は「くわしく」から）
//   案B 3モード：車をつくる／走らせる／解析する
//   案C かんたん＋3モード：かんたん／車をつくる／走らせる／詳細解析（3Dを消して全面）
//   元の画面：今までどおり（js/mobile.js・css/mobile.css もそのまま動く）
// 本体（index.html）の計算・描画のコードには手を入れない。本体の部品（DOM）を、モードごとに1つの枠へ並べ替えて出し分けるだけ。
// 本体の入力欄・ボタンは本物をそのまま使う（かんたん画面の選択肢は本物の値を写し、変えたら本物に change を送る）。
// 選んだ形とモードはこのブラウザに保存（evsim.ui.v1 / evsim.ui.mode.v1）。
import { carIcon } from './icons.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const KEY = 'evsim.ui.v1', MKEY = 'evsim.ui.mode.v1';
const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { } } };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  build: svg('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
  drive: svg('<path d="M4 21V4"/><path d="M4 4h11l-2 4 2 4H4"/>'),
  an: svg('<path d="M3 20h18"/><path d="M6 16l4-6 4 3 5-8"/>'),
  easy: svg('<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/>'),
  deep: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>'),
  n1: svg('<path d="M3 15l2-5h14l2 5v3H3z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>'),
  n2: svg('<path d="M7 4v16l13-8z"/>'),
  n3: svg('<path d="M12 7v5l3 2"/><circle cx="12" cy="12" r="9"/>'),
};
const BUILD = [['部品', ['place', 'prop']], ['追加', ['lib']], ['付け替え', ['parts']], ['車両設定', ['veh']], ['干渉', ['iss']], ['重さ', ['dyn']]];
// 走らせる：1枚目はコース選びとライブのグラフと結果、2枚目は細かい条件（もとの「走行・コース」）。走らせるボタンと再生速度は下の帯（#uiFoot）
const DRIVE = [['走らせる', ['eRun', 'eRes', 'live']], ['細かい条件', ['drive']]];
const AN = [['結果', ['res']], ['グラフ', ['graph']], ['インバーター', ['inv']], ['エンジン', ['eng']]];
const L = {
  A: { n: '3ステップ', drive: 's2', an: 's3', modes: [
    { k: 's1', n: '① 車をえらぶ', ic: 'n1', view: 'lite', subs: [['', ['eCar', 'eTune', 'm1']]] },
    { k: 's2', n: '② 走らせる', ic: 'n2', view: 'drive', subs: [['', ['eRun', 'live', 'm2']]] },
    { k: 's3', n: '③ けっか', ic: 'n3', view: 'drive', subs: [['', ['eRes', 'm3']]] }] },
  B: { n: '3モード', drive: 'drive', an: 'an', modes: [
    { k: 'build', n: '車をつくる', ic: 'build', view: 'edit', subs: BUILD },
    { k: 'drive', n: '走らせる', ic: 'drive', view: 'drive', subs: DRIVE },
    { k: 'an', n: '解析する', ic: 'an', view: 'drive', subs: AN }] },
  C: { n: 'かんたん＋3モード', drive: 'drive', an: 'deep', modes: [
    { k: 'easy', n: 'かんたん', ic: 'easy', view: 'drive', subs: [['', ['eCar', 'eRun', 'eRes', 'eTune']]] },
    { k: 'build', n: '車をつくる', ic: 'build', view: 'edit', subs: BUILD },
    { k: 'drive', n: '走らせる', ic: 'drive', view: 'drive', subs: DRIVE },
    { k: 'deep', n: '詳細解析', ic: 'deep', view: 'none', subs: AN }] },
};
// 案A の「くわしく」：開くと、その枠だけを出して「← もどる」で戻る
const MORE = {
  m1: ['くわしく（車をつくる）', [['部品を置く・動かす', '置いた部品・選んだ部品の寸法と位置・ライブラリ', ['place', 'prop', 'lib'], 'edit'], ['付け替え', 'モーター・電池・タイヤなどのプリセットと詳細パラメーター', ['parts'], 'edit'], ['車両設定', '寸法・EV／エンジン・3Dモデルの取り込み', ['veh'], 'edit'], ['干渉チェック', '部品同士・タイヤ・室内・衝突ゾーンとのすき間', ['iss'], 'edit'], ['重さ・重心', '前後の配分・重心の高さ・慣性・比較基準の保存', ['dyn'], 'edit']]],
  m2: ['くわしく（走らせる）', [['走り方の細かい設定', '凹凸・周回・気温・風・ESC・動画・まとめて測る', ['drive'], 'drive']]],
  m3: ['くわしく（けっか）', [['結果の表・区間タイム', '比較車との差、エネルギー、物理モデルの説明', ['res'], 'drive'], ['グラフ・ロガー', '距離ごとの速度・アクセル・ブレーキ、スマホの記録を重ねる', ['graph'], 'drive'], ['インバーター解析', '損失・温度・寿命・モーターの動作点', ['inv'], 'drive'], ['エンジン解析', 'エンジン・駆動系の負担（回転・熱・変速・ギア・オイル）', ['eng'], 'drive']]],
};
const TAB = { place: 'prop', prop: 'prop', parts: 'parts', veh: 'veh', iss: 'iss', dyn: 'dyn', drive: 'sim', res: 'sim', graph: 'sim', inv: 'sim', eng: 'sim' };
const PICK = [
  ['A', '3ステップ', '① 車をえらぶ → ② 走らせる → ③ けっか の順に押すだけ。細かい機能は「くわしく」の中。'],
  ['B', '3モード', '車をつくる・走らせる・解析する の3つ。モードの中は小さなタブで1枚ずつ。'],
  ['C', 'かんたん＋3モード', 'かんたん（1枚で走れる）と、車をつくる・走らせる・詳細解析（3Dを消して全面）。', 'rec'],
  ['classic', '元の画面', '今までどおり。部品一覧・3D・解析タブが一度に出る。'],
];

let ui = ls.get(KEY);
const html = document.documentElement;
if (ui === 'classic') classicOnly();
else { (function wait(n) { if ($('#sCourse')?.options.length && $('#sGo') && $('#list') && $('#p-veh')) init(); else if (n < 300) setTimeout(() => wait(n + 1), 50); })(0); }

// 元の画面：上のバーに「画面の形」ボタンだけ足す
function classicOnly() {
  html.classList.add('uiC');
  const go = () => {
    const h = $('header.top'); if (!h) return setTimeout(go, 50);
    const b = document.createElement('button'); b.className = 'btn'; b.id = 'uiClassicBtn'; b.textContent = '画面の形'; b.title = 'かんたん・3モードなどの画面に切り替える';
    const sum = $('#sum'); h.insertBefore(b, sum || null);
    const pk = buildPicker(); b.onclick = () => pk.open();
  };
  go();
}

function buildPicker() {
  const d = document.createElement('div'); d.id = 'uiPick'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'uiPickH');
  const cur = ls.get(KEY) || 'C';
  d.innerHTML = `<div><h2 id="uiPickH">画面の形をえらぶ</h2><p>計算はどの画面でも同じです。あとから右上の「⋯」→「画面の形を変える」でいつでも変えられます。</p>
  <div class="opts">${PICK.map(([k, n, t, c]) => `<button data-ui="${k}" class="${c || ''} ${k === cur ? 'on' : ''}"><b>${esc(n)}${c ? '（おすすめ）' : ''}</b><span>${esc(t)}</span></button>`).join('')}</div>
  <p class="msg" style="margin:10px 0 0">「元の画面」との行き来はページを読み直します（車の設定は残り、表示中の結果は消えます）。</p>
  <div class="row"><button class="btn" data-close>閉じる</button></div></div>`;
  document.body.appendChild(d);
  const close = () => d.classList.remove('on');
  d.onclick = e => {
    if (e.target === d) return close();
    if (e.target.closest('[data-close]')) return close();
    const b = e.target.closest('[data-ui]'); if (!b) return;
    const k = b.dataset.ui, was = ls.get(KEY) || 'C';
    ls.set(KEY, k); close();
    if ((k === 'classic') !== (was === 'classic')) location.reload();
    else if (window.__uiSet) window.__uiSet(k);
  };
  addEventListener('keydown', e => { if (e.key === 'Escape' && d.classList.contains('on')) close(); });
  return { open: () => { d.querySelectorAll('[data-ui]').forEach(b => b.classList.toggle('on', b.dataset.ui === (ls.get(KEY) || 'C'))); d.classList.add('on'); d.querySelector('.on,[data-ui]')?.focus(); } };
}

function init() {
  if (!L[ui]) ui = 'C';
  html.classList.add('ui'); html.dataset.ui = ui;
  const mcss = $('link[href$="css/mobile.css"]'); if (mcss) mcss.disabled = true;   // スマホ用の旧UIは元の画面だけで使う
  let modeOf = {}; try { modeOf = JSON.parse(ls.get(MKEY)) || {}; } catch (e) { }
  const subOf = modeOf._sub || {};
  const right = $('aside.right'), left = $('aside.left'), view = $('section.view'), hdr = $('header.top'), body = document.body;

  // ---- 枠（ペイン）を用意 ----
  const pane = (id, cls = '') => { const p = document.createElement('div'); p.className = 'pane uiPane ' + cls; p.id = id; right.appendChild(p); return p; };
  const P = {};
  P.place = pane('p-place'); while (left.firstChild) P.place.appendChild(left.firstChild);
  P.lib = pane('p-lib'); { const lb = $('#lib'); if (lb) { const h = lb.previousElementSibling; if (h && h.tagName === 'H3') P.lib.appendChild(h); P.lib.appendChild(lb); } }
  ['prop', 'parts', 'veh', 'iss', 'dyn'].forEach(k => P[k] = $('#p-' + k));
  P.drive = $('#p-sim');
  P.live = pane('p-live'); { const ch = $('#chart'), lg = ch?.nextElementSibling; const sl = $('#simLive'); if (sl) P.live.appendChild(sl); if (ch) P.live.appendChild(ch); if (lg && lg.classList.contains('lg')) P.live.appendChild(lg); }
  P.graph = pane('p-graph');
  { let n = $('#logH'); const stop = $('#simRes'); while (n && n !== stop) { const nx = n.nextElementSibling; P.graph.appendChild(n); n = nx; } }
  P.res = pane('p-res'); P.res.appendChild($('#simRes')); { const dt = P.drive.querySelector(':scope>details'); if (dt) P.res.appendChild(dt); }
  const noRes = t => `<div class="uiEmpty uiNoResMsg">${t}<div class="uiRow"><button class="btn" data-godrive>走らせる画面へ</button></div></div>`;
  P.res.insertAdjacentHTML('afterbegin', noRes('まだ結果がありません。1回走らせると、タイム・区間・エネルギー・温度の表がここに出ます。'));
  P.graph.insertAdjacentHTML('afterbegin', noRes('まだ記録がありません。1回走らせると、速度・アクセル・ブレーキのグラフがここに出ます。'));
  P.drive.insertAdjacentHTML('afterbegin', '<p class="uiNote" id="uiCond"></p>');
  P.inv = pane('p-inv'); P.inv.appendChild($('#invModal'));
  // 枠の中に置いたので、余白のクリックで閉じないようにする（閉じるのは別の画面へ移ったときだけ）
  $('#invModal').addEventListener('click', e => { if (e.target.id === 'invModal') e.stopImmediatePropagation(); }, true);
  P.inv.insertAdjacentHTML('beforeend', `<div class="uiEmpty">EV を走らせると、インバーターの損失・温度・寿命がここに出ます。<div class="uiRow"><button class="btn" id="uiInvGo" data-godrive>走らせる画面へ</button></div></div>`);
  P.eng = pane('p-engSlot'); P.eng.innerHTML = `<p class="uiEmpty" id="uiEngEmpty">エンジン車（GR86・GT3級・ヴィッツなど）を走らせると、エンジン・駆動系の負担（回転・熱・変速・ギア・オイルなど）がここに出ます。EV では出ません。</p>`;
  P.eCar = pane('p-eCar'); P.eTune = pane('p-eTune'); P.eRun = pane('p-eRun'); P.eRes = pane('p-eRes');
  for (const k in MORE) { P[k] = pane('p-' + k); const [h, it] = MORE[k]; P[k].innerHTML = `<div class="uiMore"><b>${esc(h)}</b>${it.map(([n, s], i) => `<button data-more="${k}:${i}"><span>${esc(n)}<small>${esc(s)}</small></span></button>`).join('')}</div>`; }

  // ---- 上のバー・モードボタン・3Dの道具 ----
  const bar = document.createElement('nav'); bar.id = 'uiBar'; bar.setAttribute('aria-label', 'モード'); hdr.after(bar);
  const tools = document.createElement('div'); tools.id = 'uiTools'; view.appendChild(tools);
  [$('#views'), $('#modes'), $('#bUndo'), $('#bRedo'), $('#snap')?.closest('label'), $('#tZone')?.closest('label'), $('#tClip')?.closest('label'), $('#clipX'), $('#clipV')].forEach(e => e && tools.appendChild(e));
  const mb = document.createElement('button'); mb.className = 'btn'; mb.id = 'uiMenuBtn'; mb.textContent = '⋯'; mb.title = 'その他（保存・レポート・画面の形）'; mb.setAttribute('aria-haspopup', 'true'); mb.setAttribute('aria-expanded', 'false'); hdr.appendChild(mb);
  const menu = document.createElement('div'); menu.id = 'uiMenu'; menu.setAttribute('role', 'menu'); body.appendChild(menu);
  [$('#bJson'), $('#bReport')].forEach(e => e && menu.appendChild(e));
  menu.insertAdjacentHTML('beforeend', `<button class="btn" id="uiPickBtn">画面の形を変える</button><small id="uiNow"></small>`);
  const picker = buildPicker();
  const menuOn = on => { menu.classList.toggle('on', on); mb.setAttribute('aria-expanded', on); };
  mb.onclick = e => { e.stopPropagation(); menuOn(!menu.classList.contains('on')); };
  menu.addEventListener('click', e => { if (e.target.closest('button')) menuOn(false); });
  document.addEventListener('click', e => { if (!e.target.closest('#uiMenu,#uiMenuBtn')) menuOn(false); });
  $('#uiPickBtn').onclick = () => picker.open();
  const sub = document.createElement('nav'); sub.id = 'uiSub'; sub.setAttribute('aria-label', 'モードの中の画面'); right.prepend(sub);
  const pk = document.createElement('div'); pk.id = 'uiPeek'; pk.hidden = true; pk.innerHTML = `<button class="btn" id="uiBack">← もどる</button><b id="uiPeekT"></b>`; right.prepend(pk);

  // 下の帯：再生速度と「走らせる／停止」。どこまでスクロールしても押せる
  const foot = document.createElement('div'); foot.id = 'uiFoot'; foot.hidden = true;
  foot.innerHTML = `<label>再生速度<select class="inp" id="uiMul"></select></label><button class="btn" id="uiDashBtn" hidden></button><button class="btn pri uiGo" id="uiGo">▶ 走らせる</button>`; right.appendChild(foot);
  // 車体の見せ方：つくる画面は透過、ほかは塗装から始める。自分で変えたら、その画面では選んだものを保つ
  const bodyPref = {};
  const bodyBtn = b => $(`#bodyM [data-b="${b}"]`);
  const setBody = vw => { if (body.classList.contains('sim')) return; const g = vw === 'edit' ? 'edit' : 'show', b = bodyBtn(bodyPref[g] || (g === 'edit' ? 'ghost' : 'solid')); if (b) b.click();   /* 同じ表示でも押し直す（部品を隠すかは画面で変わる） */ };
  $('#bodyM').addEventListener('click', e => { const b = e.target.closest('button'); if (b && e.isTrusted && !body.classList.contains('sim')) bodyPref[html.dataset.view === 'edit' ? 'edit' : 'show'] = b.dataset.b; });

  // 走行中の計器欄（中身は js/hud.js の #hudDash）。走っている間はどのモードでもこれを出し、「設定を見る」で元の中身に替える
  const dash = $('#hudDash'); if (dash) right.appendChild(dash);
  let dashOff = false;
  function dashSync() {
    const sim = body.classList.contains('sim'), can = sim && dash?.dataset.dock === 'panel', v = can && !dashOff, was = html.classList.contains('uiDash');
    html.classList.toggle('uiDash', v);
    const b = $('#uiDashBtn'); b.hidden = !can; b.textContent = v ? '設定を見る' : '計器に戻す';
    if (v !== was) dispatchEvent(new CustomEvent('hud:dock', { detail: v }));
    return v !== was;
  }
  const dashSet = off => { dashOff = off; if (dashSync()) show(); };
  $('#uiDashBtn').onclick = () => dashSet(!dashOff);
  addEventListener('hud:pref', () => dashSet(false));

  // ---- 表示の切り替え ----
  let peek = null, lastKeys = '';
  const lay = () => L[ui], modeObj = () => lay().modes.find(m => m.k === modeOf[ui]) || lay().modes[0];
  const store = () => { modeOf._sub = subOf; ls.set(MKEY, JSON.stringify(modeOf)); };
  const clickTab = t => { const b = $(`#tabs button[data-t="${t}"]`); if (b && !b.classList.contains('on')) b.click(); };
  function show() {
    const L0 = lay(), m = modeObj(); let keys, vw = m.view;
    if (peek) { keys = peek.keys; vw = peek.view || vw; }
    else { const i = Math.min(subOf[ui + m.k] || 0, m.subs.length - 1); keys = m.subs[i][1]; }
    bar.innerHTML = L0.modes.map(x => `<button data-mode="${x.k}" class="${x === m ? 'on' : ''}" aria-pressed="${x === m}">${IC[x.ic] || ''}<span>${esc(x.n)}</span></button>`).join('');
    bar.style.setProperty('--n', L0.modes.length);
    sub.hidden = !!peek || m.subs.length < 2;
    const si = Math.min(subOf[ui + m.k] || 0, m.subs.length - 1);
    sub.innerHTML = m.subs.length > 1 ? m.subs.map((s, i) => `<button data-sub="${i}" class="${i === si ? 'on' : ''}" aria-pressed="${i === si}">${esc(s[0])}</button>`).join('') : '';
    pk.hidden = !peek; if (peek) $('#uiPeekT').textContent = peek.title;
    $$('.uiShow').forEach(e => e.classList.remove('uiShow'));
    const useDeck = !peek && m.subs.length > 1;
    deck.hidden = !useDeck; html.classList.toggle('uiDeckOn', useDeck);
    if (useDeck) {
      // モードの中の大きな区分を、横に並べたカードにする（スワイプ・上の区分名・‹ › で移る）
      const sig = ui + m.k;
      if (deck._sig !== sig) {
        deck.querySelectorAll('.uiCard > .pane').forEach(e => right.insertBefore(e, deck)); // 部品の画面はDOMに残す
        deck.innerHTML = m.subs.map((s, i) => `<section class="uiCard" data-i="${i}" aria-label="${esc(s[0])}"></section>`).join('');
        deck._sig = sig;
      }
      m.subs.forEach((s, i) => { const c = deck.children[i]; s[1].forEach(k => { const e = P[k]; if (!e) return; if (e.parentNode !== c) c.appendChild(e); e.classList.add('uiShow'); }); });
      right.appendChild(deck);
      // 本体は開いたタブの中身しか描かないので、まだ空の画面を先に描いておく（スワイプ中に白紙を見せない）
      m.subs.forEach(s => s[1].forEach(k => { if (P[k] && TAB[k] === k && !P[k].childElementCount) clickTab(k); }));
      const t = keys.map(k => TAB[k]).find(Boolean); if (t) clickTab(t);
      html.dataset.view = vw;
      deckTo(si);
    } else {
      keys.forEach(k => { const e = P[k]; if (!e) return; right.appendChild(e); e.classList.add('uiShow'); });
      const t = keys.map(k => TAB[k]).find(Boolean); if (t) clickTab(t);
      html.dataset.view = vw;
      const kk = ui + m.k + keys.join(); if (kk !== lastKeys) { right.scrollTop = 0; lastKeys = kk; }
    }
    const footOn = keys.includes('eRun') || keys.includes('drive') || m.k === 'drive' || body.classList.contains('sim');   // 走行中はどのモードでも停止を押せる
    foot.hidden = !footOn; html.classList.toggle('uiFootOn', footOn); right.appendChild(foot);
    setBody(vw);
    $('#uiNow').textContent = '今の画面：' + L0.n;
    openInv(keys);
    sync(); dispatchEvent(new Event('resize'));
  }
  const openInv = keys => { if (keys.includes('inv') && !$('#invModal').classList.contains('on') && $('#invOpen')) { autoInv = true; $('#invOpen').click(); autoInv = false; } };
  // ---- カードの横スワイプ ----
  const deck = document.createElement('div'); deck.id = 'uiDeck'; deck.hidden = true; right.appendChild(deck);
  function deckTo(i) {
    const c = deck.children[i]; if (!c || deck.hidden) return;
    const x = c.offsetLeft - (deck.clientWidth - c.offsetWidth) / 2;
    // タブを押したときは一気に移る（なめらかに動かすと、描画が重い端末では途中のカードで止まって中身とタブがずれる）
    if (Math.abs(deck.scrollLeft - x) > 2) deck.scrollTo({ left: x, behavior: 'instant' });
    deckSettle();
  }
  const deckIdx = () => { const mid = deck.scrollLeft + deck.clientWidth / 2; let b = 0, bd = 1e9; [...deck.children].forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bd) { bd = d; b = i; } }); return b; };
  function deckSettle() {
    if (deck.hidden || peek) return; const m = modeObj(); if (deck._sig !== ui + m.k) return;
    const i = deckIdx(), s = m.subs[i]; if (!s) return;
    if ((subOf[ui + m.k] || 0) !== i) { subOf[ui + m.k] = i; store(); }
    sub.querySelectorAll('[data-sub]').forEach(b => { const on = +b.dataset.sub === i; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); if (on) sub.scrollTo({ left: b.offsetLeft - (sub.clientWidth - b.offsetWidth) / 2 }); });
    const t = s[1].map(k => TAB[k]).find(Boolean); if (t) clickTab(t);
    openInv(s[1]); dispatchEvent(new Event('resize'));
  }
  let deckT = 0; deck.addEventListener('scroll', () => { clearTimeout(deckT); deckT = setTimeout(deckSettle, 110); }, { passive: true });
  addEventListener('resize', e => { if (!e.isTrusted || deck.hidden) return; clearTimeout(deck._r); deck._r = setTimeout(() => deckTo(Math.min(subOf[ui + modeObj().k] || 0, deck.children.length - 1)), 120); });
  const setMode = k => { modeOf[ui] = k; peek = null; store(); show(); };
  window.__uiSet = k => { if (!L[k]) return; ui = k; html.dataset.ui = k; peek = null; show(); };
  bar.onclick = e => { const b = e.target.closest('[data-mode]'); if (!b) return; dashOff = true; dashSync(); setMode(b.dataset.mode); };
  sub.onclick = e => { const b = e.target.closest('[data-sub]'); if (!b) return; const i = +b.dataset.sub; if (!deck.hidden) { deckTo(i); return; } subOf[ui + modeObj().k] = i; store(); show(); };
  right.addEventListener('click', e => {
    const b = e.target.closest('[data-more]'); if (!b) return; const [k, i] = b.dataset.more.split(':'); const it = MORE[k][1][+i];
    peek = { title: it[0], keys: it[2], view: it[3] }; show();
  });
  $('#uiBack').onclick = () => { peek = null; show(); };
  addEventListener('keydown', e => { if (e.key === 'Escape' && peek && !$('#uiPick.on')) { peek = null; show(); } });

  // 本体がタブを切り替えたとき（部品を3Dでクリックした等）：今のモードの中で、そのタブを持つ画面へ移る
  new MutationObserver(() => {
    const t = $('#tabs button.on')?.dataset.t; if (!t || peek) return;
    const m = modeObj(), i = Math.min(subOf[ui + m.k] || 0, m.subs.length - 1);
    if (m.subs[i][1].some(k => TAB[k] === t)) return;
    const j = m.subs.findIndex(s => s[1].some(k => TAB[k] === t)); if (j >= 0 && m.subs.length > 1) { if (!deck.hidden) { deckTo(j); return; } subOf[ui + m.k] = j; store(); show(); }
  }).observe($('#tabs'), { subtree: true, attributes: true, attributeFilter: ['class'] });

  // インバーター：結果の中の「解析モードを開く」は、別ウィンドウでなく解析の枠に出す
  let autoInv = false;
  document.addEventListener('click', e => {
    if (!e.target.closest('#invOpen') || autoInv) return;
    setTimeout(() => { const m = lay().modes.find(x => x.subs.some(s => s[1].includes('inv'))); if (!m) { peek = { title: 'インバーター解析', keys: ['inv'], view: 'drive' }; show(); return; }
      modeOf[ui] = m.k; subOf[ui + m.k] = m.subs.findIndex(s => s[1].includes('inv')); peek = null; store(); show(); }, 0);
  });
  right.addEventListener('click', e => { if (e.target.closest('[data-godrive]')) { subOf[ui + lay().drive] = 0; setMode(lay().drive); } });

  // 走り出したら走る画面へ、走り終えたら（案A）けっかへ
  let wasSim = false, hadRes = false;
  new MutationObserver(() => {
    const s = body.classList.contains('sim'); if (s === wasSim) return; wasSim = s; dashOff = false; if (dashSync() || !s) show();
    if (!s) setTimeout(() => setBody(html.dataset.view), 0);
    if (s && !deck.hidden && html.dataset.view === 'drive') deckTo(0);   // 走っている間は1枚目（ライブのグラフ）を出す
    if (s) { const m = modeObj(); const vw = peek ? peek.view || m.view : m.view; if (vw === 'edit' || vw === 'lite' || vw === 'none') { if (peek && peek.keys.includes('drive')) return; subOf[ui + lay().drive] = 0; setMode(lay().drive); } }
  }).observe(body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(() => {
    const has = !!$('#simRes h3'); if (has && !hadRes && ui === 'A' && !body.classList.contains('sim') && (modeOf.A || 's1') !== 's3') setTimeout(() => setMode('s3'), 0);
    else if (has && !hadRes && !body.classList.contains('sim')) setTimeout(toRes, 0);
    hadRes = has;
  }).observe($('#simRes'), { childList: true });

  // 結果が出たら、要約の見える位置まで送る
  function toRes() {
    if (P.eRes.closest('[hidden]') || !P.eRes.classList.contains('uiShow')) return;
    if (!deck.hidden) deckTo(0);
    const box = P.eRes.closest('.uiCard') || right;
    box.scrollTop += P.eRes.getBoundingClientRect().top - box.getBoundingClientRect().top - 4;
  }

  // ---- かんたん画面（本物の入力欄を写す） ----
  P.eCar.innerHTML = `<div class="uiH">車をえらぶ</div><div class="uiCars" id="uiCars"></div>
   <div class="uiRow"><button class="btn" id="uiGarage">自作の車・くわしい車名</button></div>
   <p class="uiNote" id="uiCarMsg" hidden></p>`;
  P.eTune.innerHTML = `<details class="uiTune"><summary>重さと電池の位置</summary><div class="uiPills" id="uiSum"></div><div class="uiBox" id="uiCg"></div>
   <div id="uiBat"><div class="uiH">いちばん大きい電池の位置（前後）</div><div class="uiRow"><button class="btn" data-bat="-100">← 前へ 100 mm</button><b class="num" id="uiBatX">—</b><button class="btn" data-bat="100">後ろへ 100 mm →</button></div><p class="uiNote">寸法や位置を細かく変えるときや、元に戻すときは「車をつくる」の画面で。</p></div></details>`;
  P.eRun.innerHTML = `<div class="uiH">どこを走る？</div><div class="seg" id="uiKind"><button data-k="course">実コース</button><button data-k="man">試験（平坦路）</button><button data-k="cyc">台上（燃費・電費）</button></div>
   <div class="uiRow"><select class="inp" id="uiRun" aria-label="コース・走り方"></select></div>
   <div class="uiRow" id="uiRoadR"><label>路面<select class="inp" id="uiRoad"></select></label><label>比較する車<select class="inp" id="uiCmp"></select></label></div>`;
  P.eRes.innerHTML = `<div class="uiH" id="uiResH">けっか</div><div id="uiRes"><p class="uiEmpty">まだ走っていません。走らせると、ここにタイムが大きく出ます。</p></div><div class="uiRow uiResGo"><button class="btn" id="uiResMore">結果をくわしく見る</button><button class="btn" id="uiResMov">動画にする</button></div>`;
  const KSEL = { course: '#sCourse', cyc: '#sCyc', man: '#sMan' };
  const kind = () => $('#sKind button.on')?.dataset.k || 'course';
  const copySel = (dst, src) => { if (!src || !dst) return; const h = src.innerHTML; if (dst._h !== h) { dst.innerHTML = h; dst._h = h; } if (dst.value !== src.value) dst.value = src.value; dst.disabled = src.disabled; };
  const setSel = (src, v) => { if (!src || src.value === v) return; src.value = v; src.dispatchEvent(new Event('change', { bubbles: true })); src.dispatchEvent(new Event('input', { bubbles: true })); };
  $('#uiKind').onclick = e => { const b = e.target.closest('button'); if (b) $(`#sKind button[data-k="${b.dataset.k}"]`)?.click(); sync(); };
  $('#uiRun').onchange = e => { setSel($(KSEL[kind()]), e.target.value); sync(); };
  $('#uiRoad').onchange = e => { setSel($('#sRoad'), e.target.value); sync(); };
  $('#uiCmp').onchange = e => { setSel($('#sCmp'), e.target.value); sync(); };
  $('#uiMul').onchange = e => { setSel($('#sMul'), e.target.value); sync(); };
  $('#uiResMov').onclick = () => $('#sMovie').click();
  $('#uiGo').onclick = () => { $('#sGo').click(); sync(); };
  $('#uiGarage').onclick = e => { e.stopPropagation(); $('#clsBtn').click(); };
  $('#uiCars').onclick = e => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    if (body.classList.contains('sim')) { const m = $('#uiCarMsg'); m.textContent = '走っている間は車を変えられません。先に止めてください。'; m.hidden = false; clearTimeout(m._t); m._t = setTimeout(() => m.hidden = true, 3000); return; }
    const c = $('#cls'); if (c.value === b.dataset.c) return; c.value = b.dataset.c; c.dispatchEvent(new Event('change', { bubbles: true })); sync();
  };
  const batLi = () => [...$$('#list li[data-id]')].filter(li => /バッテリー/.test(li.querySelector('small')?.textContent || '')).sort((a, b) => (parseFloat(b.querySelector('small').textContent) || 0) - (parseFloat(a.querySelector('small').textContent) || 0))[0];
  P.eTune.addEventListener('click', e => {
    const b = e.target.closest('[data-bat]'); if (!b) return; if (body.classList.contains('sim')) return;
    if (bodyBtn('solid').classList.contains('on')) { bodyPref.show = 'ghost'; bodyBtn('ghost').click(); }   // 電池が見えるように透過へ
    const li = batLi(); if (!li) return;
    if (!li.classList.contains('sel')) li.click();   // 本体で選ぶ（部品タブが描かれる）
    const x = $('#f_x'); if (!x) return; const n = (parseFloat(x.value) || 0) + (+b.dataset.bat); x.value = n; x.dispatchEvent(new Event('change', { bubbles: true })); sync();
  });
  $('#uiResMore').onclick = () => { const a = lay().an; setMode(a); if (ui === 'A') { peek = { title: '結果の表・区間タイム', keys: ['res'], view: 'drive' }; show(); } };

  function sync() {
    // 車
    const cls = $('#cls'), cur = cls?.value, ok = [...(cls?.options || [])].map(o => o.value + o.text).join('|');
    const cars = $('#uiCars'); if (cars._k !== ok + cur) { cars._k = ok + cur; cars.innerHTML = [...cls.options].map(o => `<button data-c="${esc(o.value)}" class="${o.value === cur ? 'on' : ''}" aria-pressed="${o.value === cur}"><span class="cico">${carIcon(o.value)}</span>${esc(o.text)}</button>`).join('');
      const on = cars.querySelector('.on'); if (on && cars.scrollWidth > cars.clientWidth) cars.scrollLeft = on.offsetLeft - (cars.clientWidth - on.offsetWidth) / 2; }
    const s = $('#sum')?.innerHTML || ''; if ($('#uiSum')._h !== s) { $('#uiSum').innerHTML = s; $('#uiSum')._h = s; }
    const cg = $('#cgbox')?.innerHTML || ''; if ($('#uiCg')._h !== cg) { $('#uiCg').innerHTML = cg; $('#uiCg')._h = cg; }
    const bl = batLi(); $('#uiBat').hidden = !bl; if (bl) { const nm = bl.querySelector('.nm')?.firstChild?.textContent || '電池'; const x = bl.classList.contains('sel') ? $('#f_x')?.value : null; $('#uiBatX').textContent = nm + (x != null ? `　X ${x} mm` : ''); }
    // 走る
    const k = kind(); $$('#uiKind button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
    copySel($('#uiRun'), $(KSEL[k])); copySel($('#uiRoad'), $('#sRoad')); copySel($('#uiCmp'), $('#sCmp')); copySel($('#uiMul'), $('#sMul'));
    const rs = $(KSEL[k]), cond = `「${rs?.selectedOptions[0]?.text || ''}」を走るときの設定です。`; if ($('#uiCond').textContent !== cond) $('#uiCond').textContent = cond;
    html.classList.toggle('uiNoRes', !$('#simRes').childElementCount);
    $('#uiRoad').closest('label').hidden = k !== 'course';
    const g = $('#sGo'), m = $('#uiGo'); if (m.textContent !== g.textContent) m.textContent = g.textContent; m.disabled = g.disabled;
    const sim = body.classList.contains('sim'); $('#uiKind').style.pointerEvents = sim ? 'none' : ''; $('#uiKind').style.opacity = sim ? .5 : '';
    // エンジン解析の枠（別の作業が #p-eng を作ったら、ここへ移す）
    const pe = $('#p-eng'); if (pe && pe.parentNode !== P.eng) { P.eng.appendChild(pe); }
    $('#uiEngEmpty').hidden = !!pe;
  }
  // 結果の要約（1行目を大きく、続けて KEYS に合う行。なければ先頭から）
  const KEYS = /^(最高速|最大横加速度|駆動エネルギー|回生で戻した量|最大減速度|航続距離|参考燃費)/;
  function res() {
    const r = $('#simRes'), o = $('#uiRes'); if (!r) return;
    const h = r.querySelector('h3'); $('#uiResH').textContent = h ? h.textContent.replace(/^結果:\s*/, 'けっか：') : 'けっか';
    const rows = [...r.querySelectorAll('table.rt tbody tr')].filter(tr => tr.children.length > 1 && !tr.closest('.sec')).filter((tr, i, all) => i === 0 || KEYS.test(tr.children[0].textContent.trim()) || !all.slice(1).some(x => KEYS.test(x.children[0].textContent.trim()))).slice(0, 5);
    if (!rows.length) {
      const msg = r.querySelector('p.msg');
      if (msg && /計算中/.test(msg.textContent)) { o.innerHTML = `<p class="uiEmpty">${esc(msg.textContent)}</p>`; return; }
      const n = r.querySelectorAll('table tbody tr').length;
      o.innerHTML = h || n ? `<p class="uiEmpty">${n ? n + ' 行の結果があります。' : ''}「くわしく見る」で全部の表が見られます。</p>` : `<p class="uiEmpty">${body.classList.contains('sim') ? '走っています…' : 'まだ走っていません。走らせると、ここにタイムが大きく出ます。'}</p>`;
      o.querySelector('p').insertAdjacentHTML('afterend', h || n ? '<div class="uiRes" hidden></div>' : '');
      return;
    }
    const hasB = !!r.querySelector('table.rt thead th:nth-child(3)');
    o.innerHTML = `<div class="uiRes">${rows.map(tr => {
      const td = tr.children, l = td[0]?.textContent.trim(), v = td[1]?.textContent.trim() || '', d = hasB ? td[3] : null;
      return `<div><small>${esc(l)}</small><b>${esc(v)}</b>${d && d.textContent.trim() ? `<em class="${esc((d.className || '').replace(/\b(d|num|r)\b/g, ''))}">比較車と ${esc(d.textContent.trim())}</em>` : ''}</div>`;
    }).join('')}</div>`;
  }
  new MutationObserver(res).observe($('#simRes'), { childList: true, subtree: true, characterData: true });
  new MutationObserver(() => { if (!body.classList.contains('sim')) res(); }).observe(body, { attributes: true, attributeFilter: ['class'] });
  setInterval(sync, 400);

  show(); res();
}
