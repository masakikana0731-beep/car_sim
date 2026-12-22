// 自作の車（車両まるごとのプリセット）と、自作プリセットの書き出し・読み込み（2026-12-10）
// - 自作の車：いまの S（寸法・部品配置・付け替え・設定値すべて）に名前をつけて保存し、車種一覧から呼び出す（localStorage evsim.cars.v1）
// - 書き出し：自作の車・自作の部品プリセットを1つの JSON ファイルにまとめる。読み込みは同じ形式（名前が同じものは上書き）
// ブラウザでも Node でも動くように、localStorage は引数で渡す（Node では渡さない）
export const CARS_KEY = 'evsim.cars.v1', FILE_KIND = 'evsim-presets', FILE_VER = 1;
const MAX_CARS = 40, clone = o => JSON.parse(JSON.stringify(o));
export function loadCars(ls) { try { const L = JSON.parse(ls?.getItem(CARS_KEY)); return Array.isArray(L) ? L.filter(okCar) : []; } catch (e) { return []; } }
export function saveCars(ls, L) { try { ls?.setItem(CARS_KEY, JSON.stringify(L)); return true; } catch (e) { return false; } }   // 容量超えは false
// 車のデータとして最低限そろっているか（veh と comps が必要）
export function okS(S) { return !!S && typeof S === 'object' && S.veh && typeof S.veh === 'object' && Array.isArray(S.comps); }
const okVal = x => Number.isFinite(x) || (typeof x === 'string' && x.length <= 20);   // 部品の値は数値（デバイスの種類だけ短い文字）
const okCar = c => c && typeof c.n === 'string' && okS(c.S);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// 名前が同じなら置き換え（id は引き継ぐ）。新しいものを先頭に
export function addCar(L, n, S) {
  n = String(n || '').trim().slice(0, 40) || '自作の車'; const old = L.find(c => c.n === n);
  const car = { id: old?.id || newId(), n, cls: S.cls, t: new Date().toISOString(), S: clone(S) };
  return [car, ...L.filter(c => c.n !== n)].slice(0, MAX_CARS);
}
export const delCar = (L, id) => L.filter(c => c.id !== id);
export const findCar = (L, id) => L.find(c => c.id === id);
// 書き出し：cars（自作の車、全部か一部）と parts（スロットごとの自作部品プリセット）
export function exportBundle({ cars = [], parts = {} } = {}) {
  return { kind: FILE_KIND, ver: FILE_VER, t: new Date().toISOString(), cars: cars.map(c => ({ n: c.n, cls: c.cls, t: c.t, S: c.S })), parts };
}
// 読み込み：今の一覧にまとめる。名前が同じものは上書き。1台だけの S（レイアウトの JSON）も受け付ける
//  slots：部品スロットのキー（知らないスロットは読み飛ばす）
export function importBundle(o, cars, parts, slots) {
  const res = { cars: [...cars], parts: { ...parts }, nCar: 0, nPart: 0, skip: 0 };
  if (okS(o)) { res.cars = addCar(res.cars, o.name || '読み込んだ車', o); res.nCar = 1; return res; }
  if (!o || o.kind !== FILE_KIND) throw new Error('evsim のプリセットのファイルではありません');
  for (const c of (Array.isArray(o.cars) ? o.cars : []).slice().reverse()) { if (!okCar(c)) { res.skip++; continue; } res.cars = addCar(res.cars, c.n, c.S); res.nCar++; }
  for (const [k, L] of Object.entries(o.parts || {})) {
    if (!slots.includes(k) || !Array.isArray(L)) { res.skip++; continue; }
    for (const p of L) {
      if (!p || typeof p.n !== 'string' || !p.v || typeof p.v !== 'object' || !Object.values(p.v).every(okVal)) { res.skip++; continue; }
      const cur = res.parts[k] || [], old = cur.find(q => q.n === p.n);
      res.parts[k] = [...cur.filter(q => q.n !== p.n), { id: old?.id || newId(), n: p.n.slice(0, 40), v: { ...p.v } }]; res.nPart++;
    }
  }
  return res;
}
