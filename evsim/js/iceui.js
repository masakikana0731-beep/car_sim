// エンジン車の解析パネルと変速機の選択（2026-12-12）
//  EV のインバーターの「寿命の消費」の代わりに、エンジン・駆動系の負担を icetherm.js（走りながら数える）と icewear.js（まとめ）から出す。
//  index.html からは3か所だけ呼ぶ：ptHtml に transSelHtml(S)、bindPt に bindTrans(...)、invStart のエンジン車の分岐で iceRender(el, Ra, Rb)
import { TRANS, setTrans, transKind } from './trans.js';
import { iceRaw, iceEval, iceRef, LIFE } from './icewear.js';
import { summarize } from './run.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fx = (n, d = 0) => Number.isFinite(n) ? n.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
const sig = n => !Number.isFinite(n) ? (n === Infinity ? '∞' : '—') : n === 0 ? '0' : Math.abs(n) >= 1000 ? fx(n, 0) : Math.abs(n) >= 10 ? fx(n, 1) : n.toPrecision(2);
const OK = { a: ['◎', '式も考え方も出典あり'], b: ['○', '形は文献・数は推定'], c: ['△', '形も推定'] };

// ---------- 変速機の選択（車の作成） ----------
export function transSelHtml(S) {
  if (S?.veh?.pt !== 'ice' || !S.ice) return '';
  const k = transKind(S), alt = S.ice.alt || {}, base = S.ice.base?.kind || (S.veh.trans && !S.ice.base ? S.veh.trans : null) || 'mt';
  const note = kk => kk === base ? '' : alt[kk] ? (alt[kk].est ? '（ギア比は推定）' : '（公表値）') : '（この車のデータなし：ギア比はそのまま）';
  const src = S.veh.transSrc ? '出典：' + esc(S.veh.transSrc) : S.veh.transEst && k !== base ? 'ギア比・ストール回転は推定' : '';
  return `<label class="full">変速機<select id="vTrans">${Object.entries(TRANS).map(([kk, t]) => `<option value="${kk}" ${kk === k ? 'selected' : ''}>${esc(t.n)}${note(kk)}</option>`).join('')}</select></label>
 <p class="msg" style="grid-column:1/-1;margin:0">MT とシーケンシャルは足と手で変える（ペダルあり／なし）。DCT・AT・CVT は自動。${k === 'at' || k === 'cvt' ? 'トルコンはストール回転 ' + fx(S.ice.stall || 0) + ' rpm（推定のことが多い）。' : ''}${src}</p>`;
}
export function bindTrans(S, before, after) {
  const el = document.getElementById('vTrans'); if (!el) return;
  el.onchange = e => { const k = e.target.value; if (!TRANS[k]) return; before && before(); setTrans(S, k); after && after(); };
}

// ---------- 解析パネル ----------
function rawOf(R) {
  if (!R?.S?.ice) return null;
  const res = summarize(R).res, km = R.kind === 'cyc' ? (res.dist || 0) : (res.dist || 0) / 1000;
  const raw = iceRaw(res, R.log, km); if (!raw) return null;
  const kind = R.S.veh?.trans || 'mt';
  return { raw, kind, m: iceEval(raw, R.S.uCar ? null : iceRef(R.S.cls, kind)) || [], km, S: R.S };
}
const lifeOf = k => ({ oil: LIFE.oil, clutch: LIFE.clutch, trOil: LIFE.trOil, pad: LIFE.pad }[k]);
function bars(arr, name, unit) {
  if (!Array.isArray(arr) || !arr.some(x => x > 0)) return '';
  const mx = Math.max(...arr);
  return `<div style="margin:6px 0"><div class="msg" style="margin:0">${esc(name)}</div>${arr.map((x, i) => `<div style="display:flex;align-items:center;gap:6px;font-size:12px"><span style="width:3em">${i + 1}速</span><span style="flex:1;background:rgba(127,127,127,.15);height:10px;border-radius:3px;overflow:hidden"><span style="display:block;height:100%;width:${(100 * x / mx).toFixed(1)}%;background:var(--mint,#4a90d9)"></span></span><span class="num" style="width:6em;text-align:right">${sig(x)}${unit}</span></div>`).join('')}</div>`;
}
function heat(h, redline) {
  if (!h?.t?.some(x => x > 0)) return '';
  const tot = h.t.reduce((a, b) => a + b, 0), mx = Math.max(...h.t), cell = (ib, lb) => { const t = h.t[ib * h.lb + lb], a = t / mx; return `<td title="${fx(ib / h.nb * redline)}〜${fx((ib + 1) / h.nb * redline)} rpm・トルク${lb * 10}〜${lb * 10 + 10}%：${fx(t, 1)} s" style="width:${100 / h.nb}%;height:12px;background:${t > 0 ? `rgba(220,80,40,${(.12 + .88 * Math.sqrt(a)).toFixed(2)})` : 'transparent'}"></td>`; };
  let rows = ''; for (let lb = h.lb - 1; lb >= 0; lb--) { rows += '<tr>'; for (let ib = 0; ib < h.nb; ib++) rows += cell(ib, lb); rows += '</tr>'; }
  return `<div style="margin:8px 0"><div class="msg" style="margin:0">どの回転・どのトルクで何秒いたか（横＝回転 0〜${fx(redline)} rpm、縦＝トルク 0〜100%、濃いほど長い。合計 ${fx(tot, 0)} s）</div><table style="width:100%;border-collapse:collapse;table-layout:fixed">${rows}</table></div>`;
}
export function iceRender(el, Ra, Rb) {
  const A = rawOf(Ra), B = rawOf(Rb);
  if (!A) { el.innerHTML = '<p class="msg">この走りにはエンジンの負担の記録がありません（veh.iceTh＝off か、エンジン車ではありません）。</p>'; return; }
  const ref = !!iceRef(A.S.cls, A.kind) && !A.S.uCar, r = A.raw, tn = TRANS[A.kind]?.n || A.kind;
  const bm = B ? Object.fromEntries(B.m.map(m => [m.k, m])) : {};
  const groups = [...new Set(A.m.map(m => m.g))];
  // いちばん速く減る3つ（1 km あたり、ふだん走りの何倍か）
  const top = A.m.filter(m => Number.isFinite(m.perKm) && m.perKm > 0).sort((a, b) => b.perKm - a.perKm).slice(0, 3);
  const warn = [];
  if (r.peakTc > 105) warn.push(`冷却水が ${fx(r.peakTc)}℃ まで上がりました`);
  if (r.peakTo > 140) warn.push(`エンジンオイルが ${fx(r.peakTo)}℃（140℃ を超えると劣化が速い）`);
  if (r.peakTtr > 120) warn.push(`変速機の油が ${fx(r.peakTtr)}℃`);
  if (r.peakTcl > 250) warn.push(`クラッチの表面が ${fx(r.peakTcl)}℃（ふつうのクラッチが傷み始める目安 250℃）`);
  if (r.sump > 0) warn.push(`オイルの片寄りが ${r.sump} 回（強い G が 1.5 秒以上続いた）`);
  if (r.cat > 0) warn.push(`触媒が 900℃ を超えた時間 ${fx(r.cat, 1)} s`);
  const row = m => { const b = bm[m.k], o = OK[m.ok] || ['', ''], lf = lifeOf(m.k);
    return `<tr><td>${esc(m.n)} <span title="${esc(o[1])}">${o[0]}</span></td><td class="r num">${sig(m.x)}${m.u ? ' ' + esc(m.u) : ''}</td><td class="r num">${m.wltcKm != null ? sig(m.wltcKm) + ' km' : '—'}</td><td class="r num">${Number.isFinite(m.lifePct) ? sig(m.lifePct) + '%' : lf ? '—' : ''}</td>${B ? `<td class="r num">${b ? (b.wltcKm != null ? sig(b.wltcKm) + ' km' : sig(b.x)) : '—'}</td>` : ''}</tr>`; };
  const html = `<h3 style="margin-top:12px">エンジン・駆動系の負担（${esc(A.S.uCar || A.S.cls)}・${esc(tn)}${A.S.veh.transEst && A.kind !== (A.S.ice.base?.kind || 'mt') ? '・ギア比は推定' : ''}）</h3>
 ${top.length ? `<div class="kpis">${top.map(m => `<div class="kpi"><span>${esc(m.n)}</span><b class="num">${sig(m.perKm)}<small>倍</small></b><i>ふだん走り（WLTC）1 km の何倍の速さで減るか</i></div>`).join('')}</div>` : ''}
 ${warn.length ? `<p class="msg" style="color:var(--err,#c33)">${warn.map(esc).join('。')}。</p>` : ''}
 <p class="msg">「WLTC 換算」は、同じ車・同じ変速機で WLTC を走ったときの何 km 分の負担か、です（疲れの絶対値は分からないので、ふだん走りとの比べで見ます）。「交換目安」はオイル ${fx(LIFE.oil)} km・クラッチ ${fx(LIFE.clutch)} km・変速機の油 ${fx(LIFE.trOil)} km・パッド ${fx(LIFE.pad)} km（推定の目安）に対して何 % 使うかです。${ref ? '' : '<b>この車は WLTC の基準がない（自作・未登録）ので、換算は出していません。</b>'}疲れ（回転・歯・熱の繰り返し）は大きな力ほど何乗も効くので、サーキットでは「何千倍」になるのがふつうです。確かさ：◎ 式も考え方も出典あり、○ 形は文献・数は推定、△ 形も推定。</p>
 <div style="overflow-x:auto"><table><thead><tr><th>物差し</th><th class="r">この走り</th><th class="r">WLTC 換算</th><th class="r">交換目安</th>${B ? '<th class="r">比較車</th>' : ''}</tr></thead><tbody>
 ${groups.map(g => `<tr><td colspan="${B ? 5 : 4}" style="font-weight:600;padding-top:8px">${esc(g)}</td></tr>` + A.m.filter(m => m.g === g).map(row).join('')).join('')}
 </tbody></table></div>
 ${r.clutchParts && r.clutch > 0 ? `<p class="msg">クラッチの滑りの仕事の内訳：発進 ${sig(r.clutchParts.launch)} kJ・シフトアップ ${sig(r.clutchParts.up)} kJ・シフトダウン ${sig(r.clutchParts.dn)} kJ（1回の最大 ${sig(r.clutchParts.max)} kJ）。シフトアップ ${r.ups ?? '—'} 回・ダウン ${r.dns ?? '—'} 回。</p>` : `<p class="msg">シフトアップ ${r.ups ?? '—'} 回・ダウン ${r.dns ?? '—'} 回。</p>`}
 ${A.kind === 'mt' && r.wrong ? `<p class="msg">H パターンで同じ列の2つ下に入れ間違えたら（例：3→4 のつもりで 2）、最大 ${fx(r.wrong)} rpm まで回ります（この走りの変速で一番悪い場合、${r.wrongOver ? 'レブを ' + r.wrongOver + ' 回超える' : 'レブは超えない'}）。仮の計算です。</p>` : ''}
 ${bars(r.synG, A.kind === 'seq' ? 'ドグの当たり（ギアごと）' : 'シンクロの仕事（ギアごと）', ' J') || bars(r.dogG, 'ドグの当たり（ギアごと）', ' J')}
 ${bars(r.rootG, 'ギアの歯の根元の疲れ（ギアごと）', '')}
 ${heat(r.hist, A.S.ice.redline)}
 <p class="msg">熱（冷却水・オイル・ヘッド・ピストン・変速機の油・クラッチ）は走りながら計算した値です。ラジエーターの大きさなど多くは推定で、「最高出力を出し続けて外気 40℃ で冷却水 112℃」になるように決めています。オイルの片寄り・ノック・触媒は目安です。</p>`;
  // 画面の形（js/modes.js）の「解析 › エンジン」の枠があれば、全部はそこへ（#p-eng）、結果の欄には要点だけ
  const slot = typeof document !== 'undefined' && document.getElementById('p-engSlot');
  let pe = typeof document !== 'undefined' && document.getElementById('p-eng');
  if (!pe && slot) { pe = document.createElement('div'); pe.id = 'p-eng'; pe.style.padding = '4px 12px 12px'; slot.appendChild(pe); }
  if (pe) { pe.innerHTML = html; const em = document.getElementById('uiEngEmpty'); if (em) em.style.display = 'none';
    el.innerHTML = `<h3 style="margin-top:12px">エンジン・駆動系の負担（${esc(tn)}）</h3>${top.length ? `<div class="kpis">${top.map(m => `<div class="kpi"><span>${esc(m.n)}</span><b class="num">${sig(m.perKm)}<small>倍</small></b><i>ふだん走り 1 km の何倍の速さで減るか</i></div>`).join('')}</div>` : ''}${warn.length ? `<p class="msg" style="color:var(--err,#c33)">${warn.map(esc).join('。')}。</p>` : ''}<p class="msg">物差し27個の表・ギアごとの負担・回転とトルクの分布は「解析 › エンジン」にあります。</p>`; }
  else el.innerHTML = html;
}
