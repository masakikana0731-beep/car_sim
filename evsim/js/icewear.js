// エンジン車の負担のまとめ（2026-12-12）：icetherm.js が走りながら数えた値と記録（R.log）から、物差しごとの値と「WLTC の何 km 分か」を出す
//  WLTC 換算 km＝この走りの値 ÷（同じ車・同じ変速機で WLTC を1回走ったときの 1 km あたりの値）。
//   疲れ（回転・歯・熱の繰り返し）は「どのくらい傷むか」の絶対値が分からないので、この換算と基準=100（影響度マップ）だけで見る。
//   減るもの（オイル・クラッチ・パッド・タイヤ）は、ふつうの交換の目安（下の LIFE、推定）に対して何 % 使うかも出す。
//  WLTC の基準値は icerefdata.js（tools/ice_ref.mjs で作る。車と変速機ごと、暖まった状態で走り出し）
import { REF } from './icerefdata.js';
import { TRANS } from './trans.js';
// ふつうの交換・寿命の目安 km［推定：オイルはトヨタの「ふつうの使い方 15,000 km」、クラッチ・ATF・パッドは一般的な目安］
export const LIFE = { oil: 15000, clutch: 150000, trOil: 100000, pad: 40000 };
// 物差しの一覧：k キー、n 名前、g 群、ok 確からしさ（a：式と元の考えに出典がある、b：形は文献、数は推定、c：形も推定）、u 単位、d 説明
export const METRICS = [
  { k: 'rev', g: 'エンジン', n: '回転の疲れ', u: '', ok: 'b', d: 'コンロッド・ピストンにかかる慣性の力は回転の2乗。1回転ごとに（回転÷レッドライン）の10乗を足す。高回転を使うほど急に増える' },
  { k: 'wrong', g: 'エンジン', n: '入れ間違えたときの回転', u: 'rpm', ok: 'b', d: 'MT で同じ列の2つ下のギア（3→4 のつもりで 2 など）に入れたときの回転の最大。レッドラインの 1.1 倍を超える回数も数える' },
  { k: 'lug', g: 'エンジン', n: '低回転で強く踏んだ負担', u: '', ok: 'c', d: '回転が低いのに大きなトルク（最大の6割以上）。軸受の油膜が薄くなる側。時間×負荷×(中くらいの回転÷回転)' },
  { k: 'knock', g: 'エンジン', n: 'ノックしやすい時間', u: 's', ok: 'c', d: '低い回転（レッドラインの45%未満）でアクセルをほぼ全開。水温・気温が高いと重く数える' },
  { k: 'headTmf', g: 'エンジン', n: 'ヘッドの熱の繰り返し', u: '', ok: 'b', d: 'バルブの間の温度の上下を数え（レインフロー）、温度差の3乗で足す（Coffin-Manson の形）。踏む・離すの繰り返しで増える' },
  { k: 'pistTmf', g: 'エンジン', n: 'ピストンの熱の繰り返し', u: '', ok: 'b', d: 'ピストンの頂面の温度の上下。ヘッドと同じ数え方' },
  { k: 'oil', g: 'エンジン', n: 'エンジンオイルの劣化', u: 'h', ok: 'b', d: '100℃ で1時間を1として、10℃ 上がるごとに2倍で数える（酸化の目安）。交換の目安 15,000 km に対する割合も出す' },
  { k: 'peakTc', g: 'エンジン', n: '冷却水の最高温度', u: '℃', ok: 'c', d: 'ラジエーターは「最高出力を出し続けて外気 40℃ で 112℃」になる大きさとして計算（実車の値ではない）' },
  { k: 'peakTo', g: 'エンジン', n: 'エンジンオイルの最高温度', u: '℃', ok: 'c', d: 'オイルクーラーなし。140℃・150℃ を超えた時間も出す' },
  { k: 'cat', g: 'エンジン', n: '触媒が熱い時間', u: 's', ok: 'c', d: '触媒が 900℃ を超えた時間。実車は濃い燃料で冷やすがその制御は入れていない' },
  { k: 'sump', g: 'エンジン', n: 'オイルの片寄り', u: '回', ok: 'c', d: '前後左右の G が続けて 0.95G（仕切りのあるオイルパン 1.15G）を 1.5 秒より長く超えた回数。ドライサンプは数えない' },
  { k: 'clutch', g: '駆動系', n: 'クラッチの減り', u: 'kJ', ok: 'b', d: '滑りの仕事（発進の半クラッチ・シフトアップのつなぎ・シフトダウンの回転合わせ）。減りは仕事に比例とした' },
  { k: 'peakTcl', g: '駆動系', n: 'クラッチの最高温度', u: '℃', ok: 'c', d: 'クラッチの表面の熱容量と冷えは推定。ふつうのクラッチは 250℃ を超えると傷みやすい' },
  { k: 'syn', g: '駆動系', n: 'シンクロの仕事', u: 'J', ok: 'b', d: '変速のたびに、入力軸側の回転を合わせる仕事 ½·J·Δω²（ギアごと）。シフトダウンで大きい。ダブルクラッチで減る' },
  { k: 'dog', g: '駆動系', n: 'ドグの当たり', u: 'J', ok: 'c', d: 'シーケンシャル：シンクロがなく、ドグが当たって回転を合わせる仕事' },
  { k: 'shiftE', g: '駆動系', n: '変速のクラッチの仕事（DCT・AT）', u: 'kJ', ok: 'b', d: 'トルクの受け渡しの間に滑る仕事。DCT はクラッチ、AT は変速用のクラッチ（熱は ATF へ）' },
  { k: 'tc', g: '駆動系', n: 'トルコンの滑りの熱', u: 'kJ', ok: 'a', d: 'トルコンが滑って熱になった仕事（ATF を温める）' },
  { k: 'trOil', g: '駆動系', n: '変速機の油の劣化', u: 'h', ok: 'b', d: 'ATF は 80℃・11℃ ごとに2倍、ギアオイルは 90℃・10℃ ごとに2倍で数える（業界の目安）' },
  { k: 'peakTtr', g: '駆動系', n: '変速機の油の最高温度', u: '℃', ok: 'c', d: '油の量・ケースの重さ・冷え方は推定' },
  { k: 'root', g: '駆動系', n: 'ギアの歯の根元（曲げ）', u: '', ok: 'b', d: 'ギアごとに、入力軸の回転×(トルク÷最大トルク)^8.74（ISO 6336-6 の傾き、本文は未確認）。一番きついギアを出す' },
  { k: 'flank', g: '駆動系', n: 'ギアの歯の面（ピッチング）', u: '', ok: 'b', d: '同じく ^6.61（面圧の傾き 13.22 をトルクに直した値）' },
  { k: 'coast', g: '駆動系', n: 'ギアの歯の逆の面（エンジンブレーキ）', u: '', ok: 'b', d: 'エンジンブレーキで歯の反対側の面にかかる分' },
  { k: 'fd', g: '駆動系', n: '最終減速ギア', u: '', ok: 'b', d: 'デフのリングギア。歯の根元と同じ数え方' },
  { k: 'belt', g: '駆動系', n: 'CVT のベルト', u: '', ok: 'c', d: 'ベルトの疲れを入力軸の回転×(トルク÷最大)^8 で代用（形も推定）' },
  { k: 'lsd', g: '駆動系', n: 'LSD の板の仕事', u: 'kJ', ok: 'b', d: '左右の回転差×移したトルク。機械式（多板）LSD の板の減りと熱' },
  { k: 'pad', g: '足回り', n: 'ブレーキパッドの減り', u: '', ok: 'c', d: 'ブレーキの熱の量×2^((ディスク温度−200℃)÷100℃)。前後の大きいほう' },
  { k: 'tyre', g: '足回り', n: 'タイヤの減り', u: '', ok: 'c', d: 'タイヤの滑りの仕事に比例（ext.js のタイヤの摩耗）。4輪のうち一番減る輪' },
];
// レインフロー（ASTM E1049 の3点法）：温度の列 → [温度差, 回数(0.5 か 1)] の列
export function rainflow(x, gate = 5) {
  const r = []; for (const y of x) { if (r.length && Math.abs(y - r.at(-1)) < gate) continue; if (r.length >= 2 && (r.at(-1) - r.at(-2)) * (y - r.at(-1)) > 0) r[r.length - 1] = y; else r.push(y); }
  const st = [], out = [];
  for (const p of r) {
    st.push(p);
    while (st.length >= 3) {
      const X = Math.abs(st.at(-1) - st.at(-2)), Y = Math.abs(st.at(-2) - st.at(-3));
      if (X < Y) break;
      if (st.length === 3) { out.push([Y, .5]); st.shift(); } else { out.push([Y, 1]); st.splice(st.length - 3, 2); }
    }
  }
  for (let i = 1; i < st.length; i++) out.push([Math.abs(st[i] - st[i - 1]), .5]);
  return out;
}
const tmf = (log, k) => { const xs = log.filter(r => r.ic).map(r => r.ic[k]); return rainflow(xs).reduce((s, [d, n]) => s + n * (d / 100) ** 3, 0); };
const sum = a => a.reduce((s, x) => s + x, 0), maxv = a => a.length ? Math.max(...a) : 0;
// 走り1回の生の値（km は走った距離）
export function iceRaw(res, log, km) {
  const I = res.ext?.ice; if (!I) return null;
  const L = (log || []).filter(r => r.meas !== false), ty = res.ext?.tyre, cl = I.clutch;
  return {
    km, kind: I.kind, rev: I.rev, wrong: I.wrong.max, wrongOver: I.wrong.over, lug: I.lug, knock: I.knock, headTmf: tmf(L, 'Th'), pistTmf: tmf(L, 'Tp'), oil: I.oilH,
    peakTc: I.peak.Tc, peakTo: I.peak.To, peakTtr: I.peak.Ttr, peakTcl: I.clutchKind ? I.peak.Tcl : null, peakTe: I.peak.Te, peakTcat: I.peak.Tcat, peakTh: I.peak.Th, peakTp: I.peak.Tp,
    cat: I.catT900, sump: I.sumpEv, sumpT: I.sumpT, clutch: (cl.launch + cl.up + cl.dn) / 1000, clutchParts: { launch: cl.launch / 1000, up: cl.up / 1000, dn: cl.dn / 1000, max: cl.max / 1000 }, clutchHot: cl.tHot,
    syn: sum(I.syn), synG: I.syn, synMax: maxv(I.synMax), dog: sum(I.dog), dogG: I.dog, shiftE: sum(I.shiftE) / 1000, tc: cl.tc / 1000, trOil: I.trH, trOilKind: I.trOil,
    root: maxv(I.root), rootG: I.root, flank: maxv(I.flank), flankG: I.flank, coast: maxv(I.coast), coastG: I.coast, fd: I.fd, belt: I.belt,
    lsd: sum(I.lsd) / 1000, pad: maxv(I.pad), tyre: ty ? maxv(ty.W) : null, tHot: I.tHot, ups: I.ups, dns: I.dns, derateT: I.derateT, hist: I.hist, ev: I.ev,
  };
}
// WLTC 換算と寿命の割合
export function iceEval(raw, ref) {
  if (!raw) return null;
  const rk = ref || null, out = [];
  for (const M of METRICS) {
    const x = raw[M.k]; if (x == null || (typeof x === 'number' && !isFinite(x))) continue;
    if ((M.k === 'clutch' || M.k === 'peakTcl') && raw.peakTcl == null && !raw.clutch) continue;
    if (M.k === 'dog' && raw.kind !== 'seq') continue; if (M.k === 'syn' && !(raw.kind === 'mt' || raw.kind === 'dct')) continue;
    if (M.k === 'shiftE' && !(raw.kind === 'dct' || raw.kind === 'at')) continue; if (M.k === 'tc' && !(raw.kind === 'at' || raw.kind === 'cvt')) continue;
    if (M.k === 'belt' && raw.kind !== 'cvt') continue; if (M.k === 'wrong' && raw.kind !== 'mt') continue;
    if (M.k === 'clutch' && !(raw.kind === 'mt' || raw.kind === 'seq' || raw.kind === 'dct')) continue; if (M.k === 'peakTcl' && raw.peakTcl == null) continue;
    const o = { k: M.k, n: M.n, g: M.g, u: M.u, ok: M.ok, d: M.d, x };
    const isPeak = M.k.startsWith('peak') || M.k === 'wrong';
    if (!isPeak && rk && rk[M.k] != null) { const perKm = rk[M.k] / rk.km; o.wltcKm = perKm > 0 ? x / perKm : (x > 0 ? Infinity : 0); }
    if (raw.km > 0 && o.wltcKm != null && isFinite(o.wltcKm)) o.perKm = o.wltcKm / raw.km;   // 1 km 走るあいだに、WLTC の何 km 分を使うか
    const life = { oil: LIFE.oil, clutch: LIFE.clutch, trOil: LIFE.trOil, pad: LIFE.pad }[M.k];
    if (life && o.wltcKm != null && isFinite(o.wltcKm)) o.lifePct = 100 * o.wltcKm / life;
    if (M.k === 'tyre') o.lifePct = 100 * x;   // タイヤは溝を使い切って 1
    out.push(o);
  }
  return out;
}
export const refKey = (car, kind) => car + ':' + kind;
export const iceRef = (car, kind) => REF[refKey(car, kind)] || null;
export const transName = k => TRANS[k]?.n ?? k;
