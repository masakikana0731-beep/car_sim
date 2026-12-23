// スマホ用の簡易UI（幅900px以下）。本体のDOMを読み書きするだけで、本体のコードには手を入れない。
// 簡易パネルの操作は、本体の入力欄・ボタンに値を移して change / click を起こす（本体の処理をそのまま使う）。
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const MQ=matchMedia('(max-width:900px)');
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const NAV=[['list','≡','一覧'],['prop','◧','部品'],['parts','⇄','付替'],['iss','⚠','干渉'],['dyn','↻','運動'],['sim','▶','走行'],['veh','⚙','車両']];
const TITLE={list:'部品一覧・追加',prop:'選択中の部品',parts:'部品の付け替え',iss:'干渉チェック',dyn:'車両運動',sim:'走行・コースの詳細',veh:'車両設定'};
const KSEL={course:'#sCourse',cyc:'#sCyc',man:'#sMan'};

function init(){
 // css/mobile.css が読めなかったときでもPC表示を崩さないよう、既定の非表示だけはここで入れる
 if(!document.getElementById('mBaseCss')){const st=document.createElement('style');st.id='mBaseCss';st.textContent='@media(min-width:901px){#mPanel,#mNav,.mSheetHd,#mMore,#mScrim{display:none!important}}';document.head.appendChild(st)}
 const body=document.body,hdr=$('header.top'),right=$('aside.right'),left=$('aside.left'),view=$('section.view');
 // 上部バー：「⋯」
 const more=document.createElement('button');more.id='mMore';more.className='btn';more.textContent='⋯';more.title='その他の操作';more.setAttribute('aria-label','その他の操作');
 hdr.appendChild(more);
 const scrim=document.createElement('div');scrim.id='mScrim';body.appendChild(scrim);
 more.onclick=()=>{body.classList.toggle('mMenu');more.textContent=body.classList.contains('mMenu')?'×':'⋯'};
 // 左の部品一覧：中身を包んでシート化
 const lb=document.createElement('div');lb.className='mBody';while(left.firstChild)lb.appendChild(left.firstChild);left.appendChild(lb);
 const mkHd=(side)=>{const h=document.createElement('div');h.className='mSheetHd';h.innerHTML=`<b></b>${side==='L'?'':'<button class="btn" data-mh="list">一覧</button>'}<button class="btn" data-mh="full">全画面</button><button class="btn" data-mh="close" aria-label="閉じる">×</button>`;return h};
 const hdR=mkHd('R'),hdL=mkHd('L');right.prepend(hdR);left.prepend(hdL);
 // 簡易パネル
 const pn=document.createElement('div');pn.id='mPanel';
 pn.innerHTML=`<div class="mRow"><div class="seg" id="mKind"><button data-k="course">コース</button><button data-k="man">試験</button><button data-k="cyc">台上</button></div><select id="mRun" class="inp" aria-label="コース・走り方"></select></div>
 <div class="mRow"><span class="mLbl">比較</span><select id="mCmp" class="inp" aria-label="比較する車"></select><button class="btn pri mGo" id="mGo">▶ 走らせる</button><button class="btn" id="mMov">動画</button></div>
 <div class="mStat"><span id="mSum"></span><span class="mSel" id="mSel" hidden><span>選択中</span><b id="mSelN"></b><button class="btn" id="mSelD">詳細</button></span></div>
 <div id="mRes"></div>`;
 view.after(pn);
 const nav=document.createElement('nav');nav.id='mNav';nav.innerHTML=NAV.map(([k,i,n])=>`<button data-n="${k}"><span aria-hidden="true">${i}</span>${n}</button>`).join('');body.appendChild(nav);

 let cur=null;
 const updFull=()=>$$('[data-mh=full]').forEach(b=>b.textContent=body.classList.contains('mFull')?'半分':'全画面');
 const close=()=>{cur=null;body.classList.remove('mSheetR','mSheetL','mFull');navOn();updFull()};
 const navOn=()=>$$('#mNav button').forEach(b=>b.classList.toggle('on',b.dataset.n===cur));
 const open=(k,full)=>{body.classList.remove('mMenu');more.textContent='⋯';
  if(k==='list'){body.classList.remove('mSheetR');body.classList.add('mSheetL');hdL.querySelector('b').textContent=TITLE.list}
  else{const t=$(`#tabs button[data-t="${k}"]`);if(t&&!t.classList.contains('on'))t.click();body.classList.remove('mSheetL');body.classList.add('mSheetR');hdR.querySelector('b').textContent=TITLE[k]||''}
  if(full)body.classList.add('mFull');cur=k;navOn();updFull();
  dispatchEvent(new Event('resize'))};
 nav.onclick=e=>{const b=e.target.closest('button');if(!b)return;b.dataset.n===cur?close():open(b.dataset.n)};
 const hdClick=e=>{const b=e.target.closest('[data-mh]');if(!b)return;const a=b.dataset.mh;
  if(a==='close')close();else if(a==='full'){body.classList.toggle('mFull');updFull()}else if(a==='list')open('list',body.classList.contains('mFull'))};
 hdR.onclick=hdClick;hdL.onclick=hdClick;
 scrim.onclick=()=>{if(body.classList.contains('mMenu')){body.classList.remove('mMenu');more.textContent='⋯'}else close()};
 // 一覧で部品を選んだら「選択中の部品」へ（本体が部品タブに切り替える）
 $('#list').addEventListener('click',e=>{if(!MQ.matches)return;if(e.target.closest('[data-eye]'))return;if(e.target.closest('li[data-id]'))setTimeout(()=>open('prop',body.classList.contains('mFull')),0)});
 $('#lib').addEventListener('click',e=>{if(MQ.matches&&e.target.closest('button'))setTimeout(()=>open('prop'),0)});
 // 本体の部品タブ切替に追従（シートが開いているときだけ）
 new MutationObserver(()=>{if(!MQ.matches||!body.classList.contains('mSheetR'))return;const t=$('#tabs button.on')?.dataset.t;if(t&&t!==cur){cur=t;hdR.querySelector('b').textContent=TITLE[t]||'';navOn()}}).observe($('#tabs'),{subtree:true,attributes:true,attributeFilter:['class']});

 // 簡易パネル ⇔ 本体の同期
 const kind=()=>$('#sKind button.on')?.dataset.k||'course';
 const copySel=(dst,src)=>{if(!src)return;const h=src.innerHTML;if(dst._h!==h){dst.innerHTML=h;dst._h=h}if(dst.value!==src.value)dst.value=src.value;dst.disabled=src.disabled};
 const setSel=(src,v)=>{if(!src||src.value===v)return;src.value=v;src.dispatchEvent(new Event('change',{bubbles:true}));src.dispatchEvent(new Event('input',{bubbles:true}))};
 $('#mKind').onclick=e=>{const b=e.target.closest('button');if(b)$(`#sKind button[data-k="${b.dataset.k}"]`)?.click();sync()};
 $('#mRun').onchange=e=>{setSel($(KSEL[kind()]),e.target.value);sync()};
 $('#mCmp').onchange=e=>{setSel($('#sCmp'),e.target.value);sync()};
 $('#mGo').onclick=()=>{$('#sGo').click();sync()};
 $('#mSelD').onclick=()=>open('prop');
 $('#mMov').onclick=()=>$('#sMovie').click();
 function sync(){if(!MQ.matches)return;const k=kind();
  $$('#mKind button').forEach(b=>b.classList.toggle('on',b.dataset.k===k));
  copySel($('#mRun'),$(KSEL[k]));$('#mRun').setAttribute('aria-label',k==='course'?'コース・走り方':k==='cyc'?'試験モード':'走行パターン');
  copySel($('#mCmp'),$('#sCmp'));
  const g=$('#sGo'),m=$('#mGo');if(m.textContent!==g.textContent)m.textContent=g.textContent;m.disabled=g.disabled;
  const sim=body.classList.contains('sim');$('#mKind').style.pointerEvents=sim?'none':'';$('#mKind').style.opacity=sim?.5:'';
  const s=$('#sum').innerHTML;if($('#mSum')._h!==s){$('#mSum').innerHTML=s;$('#mSum')._h=s}
  const li=$('#list li.sel .nm');const ms=$('#mSel');
  if(li&&!sim){ms.hidden=false;const n=li.firstChild?.textContent||'';if($('#mSelN').textContent!==n)$('#mSelN').textContent=n}else ms.hidden=true}
 // 結果の要約（本体の結果表の先頭数行）
 function res(){const r=$('#simRes'),o=$('#mRes');if(!r||!MQ.matches)return;
  const rows=[...r.querySelectorAll('table.rt tbody tr:not(.grp)')].slice(0,3);
  if(!rows.length){const m=r.querySelector('p.msg');if(m&&/計算中/.test(m.textContent)){o.innerHTML=`<div><small>${esc(m.textContent)}</small></div>`;return}
   // 全コース・全モードの一括結果など、要約表(table.rt)がない結果でも入口だけは出す
   const h=r.querySelector('h3'),n=r.querySelectorAll('table tbody tr').length;
   o.innerHTML=h||n?`<div><small>${esc(h?h.textContent.trim():'結果')}</small><b>${n?n+' <small>行</small>':'—'}</b></div><a id="mAll">全結果を見る</a>`:'';
   if(o.innerHTML)$('#mAll').onclick=()=>{open('sim');setTimeout(()=>$('#simRes').scrollIntoView({block:'start'}),60)};return}
  const hasB=!!r.querySelector('table.rt thead th:nth-child(3)');
  o.innerHTML=rows.map(tr=>{const td=tr.children,l=td[0]?.textContent.trim(),v=td[1]?.innerHTML||'',d=hasB?td[3]:null;
   return `<div><small>${esc(l)}</small><b>${v}</b>${d&&d.textContent.trim()?`<em class="${esc(d.className.replace(/\b(d|num)\b/g,''))}">${esc(d.textContent.trim())}</em>`:''}</div>`}).join('')+'<a id="mAll">全結果を見る</a>';
  $('#mAll').onclick=()=>{open('sim');setTimeout(()=>$('#simRes').scrollIntoView({block:'start'}),60)}}
 new MutationObserver(res).observe($('#simRes'),{childList:true,subtree:true,characterData:true});
 setInterval(sync,400);sync();res();
 MQ.addEventListener('change',()=>{if(!MQ.matches){close();body.classList.remove('mMenu')}sync();res();dispatchEvent(new Event('resize'))});
 addEventListener('keydown',e=>{if(e.key==='Escape'&&MQ.matches){if(body.classList.contains('mMenu')){body.classList.remove('mMenu');more.textContent='⋯'}else close()}});
}
// 本体の初期化（コース一覧などの生成）を待ってから組み立てる
// 画面の形（js/modes.js）が「元の画面」以外のときは、このスマホ用UIは使わない
let uiForm=null;try{uiForm=localStorage.getItem('evsim.ui.v1')}catch(e){}
if(uiForm==='classic')(function wait(n){if($('#sCourse')?.options.length&&$('#sGo')&&$('#list'))init();else if(n<200)setTimeout(()=>wait(n+1),50)})(0);
