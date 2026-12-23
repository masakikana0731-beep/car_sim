// 走り出すまでの読み込み表示（2026-12-23）：何をしているか・どこまで進んだか・あと何秒くらいかを出す。中止もできる
const css = `
#loadDlg{border:1px solid var(--line);border-radius:14px;padding:20px 22px 18px;width:min(440px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 24px);overflow:auto;background:var(--bg);color:var(--ink);box-shadow:0 18px 48px rgba(0,0,0,.28)}
#loadDlg::backdrop{background:rgba(0,0,0,.45)}
#loadDlg h2{font-size:15px;line-height:1.45;margin:0 0 10px;font-weight:600;overflow-wrap:anywhere}
#loadDlg .ldT{display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}
#loadDlg .ldT b{font-size:28px;line-height:1.2;font-weight:600}#loadDlg .ldT span{font-size:15px;color:var(--mute)}
#loadDlg .ldB{height:10px;border-radius:5px;background:var(--line);overflow:hidden;margin:10px 0 14px}
#loadDlg .ldB i{display:block;height:100%;background:var(--mintInk);transform-origin:0 50%;transform:scaleX(0);transition:transform .3s linear}
#loadDlg ol{list-style:none;margin:0;padding:0}
#loadDlg li{display:grid;grid-template-columns:22px 1fr auto;gap:8px;align-items:center;min-height:32px;font-size:14px;line-height:1.4;color:var(--mute)}
#loadDlg li.on{color:var(--ink);font-weight:600}#loadDlg li.ok{color:var(--ink)}
#loadDlg li em{font-style:normal;font-weight:400;font-size:13px;color:var(--mute);font-variant-numeric:tabular-nums;white-space:nowrap}
#loadDlg li i{width:16px;height:16px;border-radius:50%;border:2px solid var(--line);justify-self:center;box-sizing:border-box}
#loadDlg li.on i{border-color:var(--mintInk);border-right-color:transparent;animation:ldS .9s linear infinite}
#loadDlg li.ok i{border:0;border-radius:0;width:7px;height:12px;border-right:2.5px solid var(--mintInk);border-bottom:2.5px solid var(--mintInk);transform:translateY(-2px) rotate(45deg)}
#loadDlg .ldF{display:flex;align-items:center;gap:12px;margin-top:14px}#loadDlg .ldF p{margin:0;font-size:12.5px;line-height:1.5;color:var(--mute);flex:1}#loadDlg .ldF .btn{min-height:44px;padding:0 18px}
@keyframes ldS{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){#loadDlg li.on i{animation:none;border-right-color:var(--mintInk)}#loadDlg .ldB i{transition:none}}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createLoading(onCancel) {
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
  const d = document.createElement('dialog'); d.id = 'loadDlg'; d.setAttribute('aria-labelledby', 'ldH');
  d.innerHTML = `<h2 id="ldH"></h2><div class="ldT"><b id="ldE"></b><span id="ldP"></span></div><div class="ldB" role="progressbar" aria-labelledby="ldH" aria-valuemin="0" aria-valuemax="100"><i></i></div><ol></ol><div class="ldF"><p id="ldN"></p><button class="btn" id="ldX">中止</button></div>`;
  document.body.append(d);
  const q = s => d.querySelector(s), bar = q('.ldB'), fill = q('.ldB i');
  const stop = () => { q('#ldX').disabled = true; q('#ldE').textContent = '中止しています'; onCancel(); };
  q('#ldX').onclick = stop; d.addEventListener('cancel', e => { e.preventDefault(); if (!q('#ldX').disabled) stop(); });
  let title = '', note = '';
  return {
    text(t, n = '') { title = t; note = n; },
    open(rows) {
      q('#ldH').textContent = title; q('#ldN').textContent = note; q('#ldX').disabled = false; q('ol').innerHTML = rows.map(n => `<li><i></i><span>${esc(n)}</span><em></em></li>`).join('');
      fill.style.transition = 'none'; fill.style.transform = 'scaleX(0)'; fill.offsetWidth; fill.style.transition = ''; if (!d.open) d.showModal();
    },
    row(i, s, t = '') { const li = q('ol').children[i]; if (!li) return; li.className = s; li.querySelector('em').textContent = t; if (s === 'on') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); },
    prog(f, sec, late) {
      const p = Math.round(f * 100); fill.style.transform = `scaleX(${f})`; bar.setAttribute('aria-valuenow', p); q('#ldP').textContent = p + '%';
      if (q('#ldX').disabled) return;
      q('#ldE').textContent = f >= 1 ? 'できました' : late && sec < 2 ? 'もう少しかかります' : sec < 1 ? 'あと 1 秒ほど' : sec < 90 ? `あと 約${Math.ceil(sec)} 秒` : `あと 約${Math.ceil(sec / 60)} 分`;
    },
    lock() { q('#ldX').disabled = true; },   // 最後の仕上げは中止できない
    close() { if (d.open) d.close(); },
  };
}
