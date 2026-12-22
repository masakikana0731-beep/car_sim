/* evsim 用：cars/inverter/docs/lt_engine.js（evinv の JS 移植）を ES モジュールにしたもの。
   変更点：先頭の即時関数と末尾の Worker/Node 分岐を外し、API を export。runOne に evsim 用の2つの任意オプションを追加
   （opt.cool＝冷却水の温度を走行中に変化させる、opt.full＝全ステップの時系列を返す）。オプションなしなら元と同じ計算。 */
/* evinv lifetime engine (browser / Web Worker / Node).
   A line-by-line port of evinv (motor.py, devices.py, thermal.py, lifetime.py, simulate.py, cycles.py) and of the
   aggregation in examples/lifetime_report.py, so that every parameter can be changed in the browser.
   Checked against the Python results by tools/build_lifetime_web.js. */
'use strict';
const G = 9.81;

/* ------------------------------------------------------------------ parameter schema
   kind: 'usage' = only re-weights stored results, 'post' = recomputes damage from stored cycles, 'phys' = re-simulates
   sit:  the situation the parameter belongs to (only that one is re-simulated);  dev: device-specific parameter
   pert: perturbation used for the sensitivity ranking ({rel: 0.1} = +10 %, {abs: x} = +x) */
const GROUPS = [
  { id: 'usage', name: '使われ方', desc: '15 年間の距離・状況の割合・イベントの回数。結果の重み付けだけを変えるので即時に反映されます。' },
  { id: 'env', name: '季節・冷却水', desc: '冷却水入口温度（季節ごと）と、その季節の使用割合。' },
  { id: 'sit', name: '状況の強さ', desc: '合流・坂道発進・山道の速度パターンの決め方。' },
  { id: 'veh', name: '車両', desc: '質量・タイヤ・減速比・走行抵抗・回生の上限。' },
  { id: 'bat', name: '電池', desc: '電圧・内部抵抗・容量。' },
  { id: 'mot', name: 'モーター', desc: 'IPMSM の dq パラメータと鉄損。' },
  { id: 'inv', name: 'インバーター制御', desc: 'スイッチング周波数・デッドタイム・変調率の上限。' },
  { id: 'sic', name: 'SiC MOSFET', desc: '導通・スイッチング・熱抵抗（SiC の結果だけに効きます）。' },
  { id: 'igbt', name: 'Si IGBT', desc: '導通・スイッチング・熱抵抗（IGBT の結果だけに効きます）。' },
  { id: 'cap', name: 'DC リンクコンデンサ', desc: 'リップル電流・ESR・熱抵抗・寿命モデル。走行の再計算は不要なので即時に反映されます（fsw は「インバーター制御」）。' },
  { id: 'life', name: '寿命モデル', desc: 'Bayerer 式の係数と、サイクルの数え方。損傷の再計算だけなので即時に反映されます。' },
  { id: 'calc', name: '計算設定', desc: '時間刻み・平滑化・探索点数など。結果がほぼ変わらないことの確認用です。' }
];
const P = [];
function p(id, group, label, unit, def, min, max, step, o) { P.push(Object.assign({ id, group, label, unit, def, min, max, step, kind: 'phys', pert: { rel: 0.1 } }, o || {})); }
// usage
p('years', 'usage', '使用年数', '年', 15, 1, 30, 1, { kind: 'usage', int: true });
p('km_year', 'usage', '年間走行距離', 'km/年', 10000, 1000, 60000, 500, { kind: 'usage' });
p('mix_city', 'usage', '距離の割合：市街地', '%', 40, 0, 100, 1, { kind: 'usage', desc: '4 つの割合は合計で 100% に正規化します' });
p('mix_suburban', 'usage', '距離の割合：郊外・一般道', '%', 30, 0, 100, 1, { kind: 'usage' });
p('mix_highway', 'usage', '距離の割合：高速道路', '%', 25, 0, 100, 1, { kind: 'usage' });
p('mix_mountain', 'usage', '距離の割合：山道', '%', 5, 0, 100, 1, { kind: 'usage' });
p('ev_merge', 'usage', '合流・追い越しの回数', '回/年', 200, 0, 3000, 10, { kind: 'usage' });
p('ev_hillstart', 'usage', '坂道発進の回数', '回/年', 150, 0, 3000, 10, { kind: 'usage' });
p('ev_launch', 'usage', '全開加速の回数', '回/年', 20, 0, 2000, 5, { kind: 'usage' });
p('ev_track', 'usage', 'サーキット周回数', '周/年', 0, 0, 300, 1, { kind: 'usage', pert: { abs: 2 } });
p('yen_kwh', 'usage', '電気代', '円/kWh', 30, 0, 80, 1, { kind: 'usage', desc: '損失の電気代の計算だけに使います' });
// environment
p('cool_winter', 'env', '冷却水温度：冬', '°C', 30, 0, 95, 1, { pert: { abs: 5 } });
p('cool_mid', 'env', '冷却水温度：春・秋', '°C', 45, 0, 95, 1, { pert: { abs: 5 } });
p('cool_summer', 'env', '冷却水温度：夏', '°C', 60, 0, 95, 1, { pert: { abs: 5 }, desc: 'Tj ピークの判定はこの温度で行います' });
p('w_winter', 'env', '使用割合：冬', '%', 25, 0, 100, 1, { kind: 'usage', desc: '3 つの割合は合計で 100% に正規化します' });
p('w_mid', 'env', '使用割合：春・秋', '%', 50, 0, 100, 1, { kind: 'usage' });
p('w_summer', 'env', '使用割合：夏', '%', 25, 0, 100, 1, { kind: 'usage' });
// situations
p('merge_v0', 'sit', '合流：開始速度', 'km/h', 60, 10, 140, 5, { sit: 'merge' });
p('merge_v1', 'sit', '合流：到達速度', 'km/h', 110, 30, 180, 5, { sit: 'merge' });
p('merge_acc', 'sit', '合流：加速度', 'm/s²', 2.3, 0.5, 6, 0.1, { sit: 'merge' });
p('hill_grade', 'sit', '坂道発進：勾配', '%', 12, 0, 35, 0.5, { sit: 'hillstart' });
p('hill_hold', 'sit', '坂道発進：停止保持の時間', 's', 3, 0.5, 120, 0.5, { sit: 'hillstart' });
p('hill_acc', 'sit', '坂道発進：加速度', 'm/s²', 1.5, 0.3, 4, 0.1, { sit: 'hillstart' });
p('hill_v1', 'sit', '坂道発進：到達速度', 'km/h', 30, 5, 80, 1, { sit: 'hillstart' });
p('mtn_grade', 'sit', '山道：平均勾配', '%', 7, 0, 20, 0.5, { sit: 'mountain' });
p('mtn_amp', 'sit', '山道：勾配の変動幅', '%', 2.5, 0, 8, 0.5, { sit: 'mountain', desc: '平均 ± この値で、900 m 周期で変化します' });
p('mtn_len', 'sit', '山道：登りの長さ', 'km', 6, 1, 20, 0.5, { sit: 'mountain' });
p('mtn_vs', 'sit', '山道：直線の速度', 'km/h', 55, 20, 100, 1, { sit: 'mountain' });
p('mtn_vc_lo', 'sit', '山道：カーブ速度（下限）', 'km/h', 30, 10, 80, 1, { sit: 'mountain' });
p('mtn_vc_hi', 'sit', '山道：カーブ速度（上限）', 'km/h', 40, 10, 80, 1, { sit: 'mountain' });
// vehicle
p('mass', 'veh', '車両質量', 'kg', 1760, 900, 3500, 10, { desc: '全開加速とサーキットはブラウザ版の駆動力をそのまま使うので、質量・走行抵抗・回生の上限は効きません' });
p('rw', 'veh', 'タイヤ動半径', 'm', 0.334, 0.25, 0.45, 0.001);
p('gear', 'veh', '減速比', '', 9.04, 5, 15, 0.01);
p('geff', 'veh', 'ギア効率', '', 0.97, 0.85, 1.0, 0.005, { pert: { abs: -0.01 } });
p('crr', 'veh', '転がり抵抗係数', '', 0.009, 0.004, 0.02, 0.0005);
p('drag', 'veh', '空気抵抗 ½ρCdA', 'kg/m', 0.30, 0.1, 0.8, 0.01);
p('rotm', 'veh', '回転部分の等価質量比', '', 0.05, 0, 0.2, 0.01);
p('regen_g', 'veh', '回生の上限（減速度）', 'g', 0.17, 0, 0.5, 0.01);
p('regen_kw', 'veh', '回生の上限（電力）', 'kW', 75, 0, 300, 5);
// battery
p('ocv_nom', 'bat', '電池の公称電圧', 'V', 360, 200, 900, 5);
p('r_int', 'bat', '内部抵抗', 'mΩ', 50, 5, 200, 1);
p('cap', 'bat', '容量', 'kWh', 57.5, 20, 150, 0.5);
p('soc0', 'bat', '開始時の SOC', '%', 80, 10, 100, 1, { pert: { abs: -10 } });
// motor
p('pp', 'mot', '極対数', '', 3, 2, 8, 1, { int: true, pert: { abs: 1 } });
p('psi', 'mot', '磁石磁束 ψm', 'mWb', 72, 30, 150, 1);
p('ld', 'mot', 'd 軸インダクタンス Ld', 'mH', 0.11, 0.03, 0.5, 0.005);
p('lq', 'mot', 'q 軸インダクタンス Lq', 'mH', 0.30, 0.05, 1.0, 0.005);
p('rs', 'mot', '巻線抵抗 Rs', 'mΩ', 6.5, 1, 30, 0.1);
p('imax', 'mot', '相電流の上限（ピーク）', 'A', 800, 200, 1500, 10);
p('vmargin', 'mot', '電圧利用率 k_v', '', 0.95, 0.8, 1.0, 0.01, { pert: { abs: -0.02 } });
p('kh', 'mot', '鉄損係数 kh', 'W/Hz', 1.2, 0, 10, 0.1);
p('ke', 'mot', '鉄損係数 ke', 'W/Hz²', 0.0016, 0, 0.01, 0.0001);
// inverter
p('fsw', 'inv', 'スイッチング周波数', 'kHz', 10, 2, 40, 0.5);
p('tdead', 'inv', 'デッドタイム（SiC）', 'ns', 300, 0, 1500, 10, { dev: 'SiC' });
p('mmax', 'inv', '変調率の上限', '', 1.15, 1.0, 1.2, 0.01, { pert: { abs: -0.05 } });
// SiC
p('sic_rds', 'sic', 'Rds(on) 倍率', '×', 1, 0.3, 3, 0.05, { dev: 'SiC', desc: '基準：25°C で 1.8 mΩ、150°C で 2.8 mΩ（表全体に掛けます）' });
p('sic_vsd', 'sic', 'ボディダイオード Vsd', 'V', 3.8, 1, 6, 0.1, { dev: 'SiC' });
p('sic_eon', 'sic', 'Eon（400 A・400 V・150°C）', 'mJ', 7.5, 0, 40, 0.1, { dev: 'SiC' });
p('sic_eoff', 'sic', 'Eoff（同上）', 'mJ', 3.5, 0, 40, 0.1, { dev: 'SiC' });
p('sic_err', 'sic', 'Err（同上）', 'mJ', 0.4, 0, 10, 0.05, { dev: 'SiC' });
p('sic_ki_on', 'sic', 'Eon の電流指数', '', 1.15, 0.3, 2, 0.05, { dev: 'SiC' });
p('sic_ki_off', 'sic', 'Eoff の電流指数', '', 0.85, 0.3, 2, 0.05, { dev: 'SiC' });
p('sic_ki_rr', 'sic', 'Err の電流指数', '', 0.6, 0.2, 2, 0.05, { dev: 'SiC' });
p('sic_kv_on', 'sic', 'Eon の電圧指数', '', 1.3, 0.5, 2.5, 0.05, { dev: 'SiC' });
p('sic_kv_off', 'sic', 'Eoff の電圧指数', '', 1.3, 0.5, 2.5, 0.05, { dev: 'SiC' });
p('sic_kv_rr', 'sic', 'Err の電圧指数', '', 1.0, 0.5, 2.5, 0.05, { dev: 'SiC' });
p('sic_tc_on', 'sic', 'Eon の温度係数', '%/K', 0.1, -0.5, 1, 0.05, { dev: 'SiC', pert: { abs: 0.1 } });
p('sic_tc_off', 'sic', 'Eoff の温度係数', '%/K', 0.0, -0.5, 1, 0.05, { dev: 'SiC', pert: { abs: 0.1 } });
p('sic_tc_rr', 'sic', 'Err の温度係数', '%/K', 0.4, -0.5, 1.5, 0.05, { dev: 'SiC', pert: { abs: 0.1 } });
p('sic_rjc', 'sic', 'Rth(j-c)', 'K/W', 0.080, 0.02, 0.4, 0.002, { dev: 'SiC', desc: 'Foster 4 段の r を同じ比率で拡大・縮小します' });
p('sic_taujc', 'sic', 'τ(j-c) 倍率', '×', 1, 0.2, 5, 0.05, { dev: 'SiC' });
p('sic_rch', 'sic', 'Rth(c-w)', 'K/W', 0.075, 0.02, 0.4, 0.002, { dev: 'SiC' });
p('sic_tauch', 'sic', 'τ(c-w) 倍率', '×', 1, 0.2, 5, 0.05, { dev: 'SiC' });
p('sic_tjmax', 'sic', 'Tj 上限（判定）', '°C', 175, 125, 200, 1, { dev: 'SiC', kind: 'usage', pert: { abs: -5 }, desc: '判定の表示だけに使います' });
// IGBT
p('igbt_vce0', 'igbt', 'Vce0 倍率', '×', 1, 0.5, 2, 0.05, { dev: 'IGBT', desc: '基準：150°C で 0.70 V' });
p('igbt_rce', 'igbt', 'rce 倍率', '×', 1, 0.3, 3, 0.05, { dev: 'IGBT', desc: '基準：150°C で 1.6 mΩ' });
p('igbt_vf0', 'igbt', 'ダイオード Vf0 倍率', '×', 1, 0.5, 2, 0.05, { dev: 'IGBT', desc: '基準：150°C で 0.85 V' });
p('igbt_rd', 'igbt', 'ダイオード rd 倍率', '×', 1, 0.3, 3, 0.05, { dev: 'IGBT', desc: '基準：150°C で 1.1 mΩ' });
p('igbt_eon', 'igbt', 'Eon（400 A・400 V・150°C）', 'mJ', 20, 0, 80, 0.5, { dev: 'IGBT' });
p('igbt_eoff', 'igbt', 'Eoff（同上）', 'mJ', 25, 0, 80, 0.5, { dev: 'IGBT' });
p('igbt_err', 'igbt', 'Err（同上）', 'mJ', 9, 0, 40, 0.5, { dev: 'IGBT' });
p('igbt_ki_on', 'igbt', 'Eon の電流指数', '', 1.0, 0.3, 2, 0.05, { dev: 'IGBT' });
p('igbt_ki_off', 'igbt', 'Eoff の電流指数', '', 0.9, 0.3, 2, 0.05, { dev: 'IGBT' });
p('igbt_ki_rr', 'igbt', 'Err の電流指数', '', 0.6, 0.2, 2, 0.05, { dev: 'IGBT' });
p('igbt_kv_on', 'igbt', 'Eon の電圧指数', '', 1.3, 0.5, 2.5, 0.05, { dev: 'IGBT' });
p('igbt_kv_off', 'igbt', 'Eoff の電圧指数', '', 1.3, 0.5, 2.5, 0.05, { dev: 'IGBT' });
p('igbt_kv_rr', 'igbt', 'Err の電圧指数', '', 1.0, 0.5, 2.5, 0.05, { dev: 'IGBT' });
p('igbt_tc_on', 'igbt', 'Eon の温度係数', '%/K', 0.3, -0.5, 1.5, 0.05, { dev: 'IGBT', pert: { abs: 0.1 } });
p('igbt_tc_off', 'igbt', 'Eoff の温度係数', '%/K', 0.2, -0.5, 1.5, 0.05, { dev: 'IGBT', pert: { abs: 0.1 } });
p('igbt_tc_rr', 'igbt', 'Err の温度係数', '%/K', 0.5, -0.5, 1.5, 0.05, { dev: 'IGBT', pert: { abs: 0.1 } });
p('igbt_rjc', 'igbt', 'Rth(j-c) IGBT', 'K/W', 0.12, 0.03, 0.5, 0.002, { dev: 'IGBT' });
p('igbt_rjcd', 'igbt', 'Rth(j-c) ダイオード', 'K/W', 0.20, 0.05, 0.8, 0.002, { dev: 'IGBT' });
p('igbt_taujc', 'igbt', 'τ(j-c) 倍率', '×', 1, 0.2, 5, 0.05, { dev: 'IGBT' });
p('igbt_rch', 'igbt', 'Rth(c-w)', 'K/W', 0.075, 0.02, 0.4, 0.002, { dev: 'IGBT' });
p('igbt_tauch', 'igbt', 'τ(c-w) 倍率', '×', 1, 0.2, 5, 0.05, { dev: 'IGBT' });
p('igbt_tjmax', 'igbt', 'Tj 上限（判定）', '°C', 175, 125, 200, 1, { dev: 'IGBT', kind: 'usage', pert: { abs: -5 }, desc: '判定の表示だけに使います' });
// DC-link capacitor (post-processing of the stored ripple current)
p('cap_C', 'cap', '静電容量', 'µF', 500, 100, 3000, 10, { kind: 'post' });
p('cap_rs', 'cap', 'ESR（直列抵抗分）', 'mΩ', 0.5, 0.05, 5, 0.05, { kind: 'post' });
p('cap_tand', 'cap', '誘電正接 tanδ', '×10⁻⁴', 2, 0, 50, 0.5, { kind: 'post', desc: 'ESR = 直列抵抗 + tanδ /(2π fsw C)' });
p('cap_rth', 'cap', '熱抵抗（ホットスポット→基準）', 'K/W', 1.5, 0.2, 10, 0.05, { kind: 'post' });
p('cap_tau', 'cap', '熱時定数', 's', 900, 60, 5000, 30, { kind: 'post' });
p('cap_damb', 'cap', '基準温度（冷却水温度との差）', 'K', 10, 0, 50, 1, { kind: 'post', pert: { abs: 5 }, desc: 'コンデンサまわりの温度 = 冷却水温度 + この値' });
p('cap_share', 'cap', 'リップル電流のうちコンデンサが受ける割合', '%', 100, 30, 100, 1, { kind: 'post', pert: { rel: -0.1 } });
p('cap_irated', 'cap', 'リップル電流の定格', 'A', 150, 20, 600, 5, { kind: 'usage', desc: '判定の表示だけに使います' });
p('cap_thsmax', 'cap', 'ホットスポット温度の上限', '°C', 105, 70, 125, 1, { kind: 'usage', desc: '判定の表示だけに使います' });
p('cap_L0', 'cap', '定格寿命 L0', 'h', 100000, 5000, 500000, 5000, { kind: 'post' });
p('cap_T0', 'cap', '定格寿命の基準温度 T0', '°C', 70, 40, 105, 1, { kind: 'post', pert: { abs: 5 } });
p('cap_dthalf', 'cap', '寿命が半分になる温度上昇', 'K', 10, 4, 20, 0.5, { kind: 'post' });
p('cap_vr', 'cap', '定格電圧', 'V', 450, 300, 1200, 10, { kind: 'post' });
p('cap_nv', 'cap', '電圧の寿命指数', '', 7, 1, 15, 0.5, { kind: 'post' });
// lifetime model
p('la', 'life', '係数 A の倍率', '×', 1, 0.05, 20, 0.05, { kind: 'post', desc: '基準 A = 9.34×10¹⁴。寿命消費は 1/A に比例します' });
p('b1', 'life', 'β1（ΔTj の指数）', '', -4.416, -8, -2, 0.01, { kind: 'post' });
p('b2', 'life', 'β2（Tj,min の項）', 'K', 1285, 0, 3000, 5, { kind: 'post' });
p('b3', 'life', 'β3（通電時間の指数）', '', -0.463, -1.5, 0, 0.01, { kind: 'post' });
p('b4', 'life', 'β4（ワイヤ電流の指数）', '', -0.716, -2, 0, 0.01, { kind: 'post' });
p('b5', 'life', 'β5（耐圧の指数）', '', -0.761, -2, 0, 0.01, { kind: 'post' });
p('b6', 'life', 'β6（ワイヤ径の指数）', '', -0.5, -2, 0, 0.01, { kind: 'post' });
p('ibond', 'life', 'ワイヤ 1 本あたりの電流', 'A', 10, 1, 30, 0.5, { kind: 'post' });
p('vclass', 'life', '耐圧クラス ÷ 100 V', '', 6, 1, 17, 0.5, { kind: 'post' });
p('dbond', 'life', 'ボンドワイヤ径', 'µm', 300, 100, 600, 10, { kind: 'post' });
p('minrange', 'life', '数えるサイクルの最小 ΔTj', 'K', 2, 0.5, 10, 0.5, { kind: 'post', pert: { abs: 1 } });
p('tonmax', 'life', '通電時間の上限（式の外挿の打ち切り）', 's', 60, 5, 600, 5, { kind: 'post' });
// calculation settings
p('dt_drive', 'calc', '時間刻み（ふつうの走行）', 's', 0.1, 0.02, 0.5, 0.01, { pert: { rel: -0.5 } });
p('dt_event', 'calc', '時間刻み（合流・坂道発進）', 's', 0.05, 0.01, 0.2, 0.01, { pert: { rel: -0.5 } });
p('tau_s', 'calc', '駆動力の平滑化 τ', 's', 0.2, 0, 1, 0.05, { pert: { abs: 0.1 } });
p('n_id', 'calc', 'id の探索点数', '点', 300, 50, 800, 10, { int: true, pert: { rel: 0.5 } });
p('n_harm', 'calc', 'リップル計算の高調波次数', '次', 12, 0, 30, 1, { int: true, pert: { abs: 6 } });
const PARAMS = P;
const BY_ID = Object.fromEntries(P.map(q => [q.id, q]));

const SITS = [
  { key: 'city', label: '市街地', spec: 'WLTC Low＋Medium', kind: 'km' },
  { key: 'suburban', label: '郊外・一般道', spec: 'WLTC High', kind: 'km' },
  { key: 'highway', label: '高速道路', spec: 'WLTC Extra High', kind: 'km' },
  { key: 'mountain', label: '山道', spec: '合成：登り→下り', kind: 'km' },
  { key: 'merge', label: '合流・追い越し', spec: '合成：定速→加速→定速', kind: 'event', ev: 'ev_merge' },
  { key: 'hillstart', label: '坂道発進', spec: '合成：停止保持→発進', kind: 'event', ev: 'ev_hillstart' },
  { key: 'launch', label: '全開加速', spec: 'ブラウザ版 10 s 全開', kind: 'event', ev: 'ev_launch' },
  { key: 'track', label: 'サーキット', spec: 'ブラウザ版 岡山 限界 1 周', kind: 'event', ev: 'ev_track' }
];
const DEVS = ['SiC', 'IGBT'];
const PRESETS = {
  avg: { label: '平均的なユーザー', v: { years: 15, km_year: 10000, mix_city: 40, mix_suburban: 30, mix_highway: 25, mix_mountain: 5, ev_merge: 200, ev_hillstart: 150, ev_launch: 20, ev_track: 0 } },
  long: { label: '多走行ユーザー', v: { years: 15, km_year: 25000, mix_city: 20, mix_suburban: 30, mix_highway: 45, mix_mountain: 5, ev_merge: 600, ev_hillstart: 200, ev_launch: 20, ev_track: 0 } },
  sport: { label: '走り好きユーザー', v: { years: 15, km_year: 10000, mix_city: 30, mix_suburban: 30, mix_highway: 25, mix_mountain: 15, ev_merge: 400, ev_hillstart: 150, ev_launch: 300, ev_track: 20 } }
};
const EDGES0 = 20, EDGE_STEP = 5, NBIN = 35;      // Tj histogram 20..195 °C

function defaults() { const o = {}; for (const q of P) o[q.id] = q.def; return o; }

/* ------------------------------------------------------------------ numeric helpers (numpy semantics) */
function interp(x, xp, fp) {
  const n = xp.length;
  if (x <= xp[0]) return fp[0];
  if (x >= xp[n - 1]) return fp[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xp[m] <= x) lo = m; else hi = m; }
  const dx = xp[hi] - xp[lo];
  return dx === 0 ? fp[hi] : fp[lo] + (fp[hi] - fp[lo]) * (x - xp[lo]) / dx;
}
function arange(start, stop, step) { const n = Math.max(0, Math.ceil((stop - start) / step)); const a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = start + i * step; return a; }
function smooth(t, x, tau) {
  const y = new Float64Array(x.length); y[0] = x[0];
  for (let i = 1; i < x.length; i++) { const a = 1 - Math.exp(-(t[i] - t[i - 1]) / tau); y[i] = y[i - 1] + a * (x[i] - y[i - 1]); }
  return y;
}
function median(a) { const s = Array.from(a).sort((p, q) => p - q); const n = s.length; return n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]); }

/* ------------------------------------------------------------------ missions */
function vehicleOf(Q) {
  return { m: Q.mass, rw: Q.rw, G: Q.gear, eta: Q.geff, crr: Q.crr, drag: Q.drag, rot: Q.rotm, regenF: Q.regen_g * Q.mass * G, regenP: Q.regen_kw * 1000 };
}
function fromSpeed(t, v, veh, grade, dt, tau) {
  const tn = arange(t[0], t[t.length - 1] + 1e-9, dt), n = tn.length;
  const vn = new Float64Array(n), gr = new Float64Array(n), wheel = new Float64Array(n), dist = new Float64Array(n);
  const gArr = (typeof grade === 'number') ? null : grade;
  for (let i = 0; i < n; i++) { vn[i] = Math.max(interp(tn[i], t, v), 0); gr[i] = gArr ? interp(tn[i], t, gArr) : grade; }
  for (let i = 0; i < n; i++) {
    const a = n < 2 ? 0 : i === 0 ? (vn[1] - vn[0]) / dt : i === n - 1 ? (vn[n - 1] - vn[n - 2]) / dt : (vn[i + 1] - vn[i - 1]) / (2 * dt);
    const th = Math.atan(gr[i]);
    const F = veh.m * (1 + veh.rot) * a + veh.crr * veh.m * G * Math.cos(th) * (vn[i] > 0.1 ? 1 : 0) + veh.drag * vn[i] * vn[i] + veh.m * G * Math.sin(th);
    const Fr = Math.min(veh.regenF, veh.regenP / Math.max(vn[i], 0.1)) * Math.min(Math.max((vn[i] - 1) / 4, 0), 1);
    wheel[i] = F < 0 ? Math.max(F, -Fr) : F;
    if (i > 0) dist[i] = dist[i - 1] + 0.5 * (vn[i] + vn[i - 1]) * dt;
  }
  const t0 = tn[0]; for (let i = 0; i < n; i++) tn[i] -= t0;
  return { t: tn, v: vn, grade: gr, wheel: tau ? smooth(tn, wheel, tau) : wheel, distKm: dist[n - 1] / 1000 };
}
function lcg(seed) { let s = seed >>> 0; return (lo, hi) => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return lo + (hi - lo) * s / 4294967296; }; }
function profile(sPts, vPts, acc, dec) {
  const L = sPts[sPts.length - 1], s = arange(0, L + 1, 1), n = s.length, v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = interp(s[i], sPts, vPts);
  v[0] = 0;
  for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * acc));
  v[n - 1] = 0;
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * dec));
  return { s, v };
}
function distToTime(s, v, g, dt) {
  const n = s.length, t = new Float64Array(n);
  for (let i = 1; i < n; i++) { const a = Math.max(v[i], 0.3), b = Math.max(v[i - 1], 0.3); t[i] = t[i - 1] + 2 * (s[i] - s[i - 1]) / (a + b); }
  const tn = arange(0, t[n - 1], dt), vn = new Float64Array(tn.length), gn = new Float64Array(tn.length);
  for (let i = 0; i < tn.length; i++) { vn[i] = interp(tn[i], t, v); gn[i] = interp(tn[i], t, g); }
  return { t: tn, v: vn, g: gn };
}
function mountain(Q, veh) {
  const L = Q.mtn_len * 1000, gm = Q.mtn_grade / 100, ga = Q.mtn_amp / 100, vs = Q.mtn_vs / 3.6, dt = Q.dt_drive;
  const rnd = lcg(3); const draws = []; for (let i = 0; i < 40; i++) draws.push(rnd(250, 550));
  const sc = []; let acc = 0; for (const d of draws) { acc += d; if (acc < L - 200) sc.push(acc); }
  const sPts = [0], vPts = [vs];
  for (const c of sc) { sPts.push(c - 60, c, c + 60); vPts.push(vs, rnd(Q.mtn_vc_lo, Q.mtn_vc_hi) / 3.6, vs); }
  sPts.push(L); vPts.push(vs);
  const up = profile(sPts, vPts, 1.2, 1.8);
  const gUp = up.s.map(x => gm + ga * Math.sin(2 * Math.PI * x / 900));
  const a = distToTime(up.s, up.v, gUp, dt);
  const dn = profile(sPts, vPts.map(x => x * 0.9), 1.0, 1.8);
  const gDn = dn.s.map(x => -(gm + ga * Math.sin(2 * Math.PI * (L - x) / 900)));
  const b = distToTime(dn.s, dn.v, gDn, dt);
  const na = a.t.length, nb = b.t.length, t = new Float64Array(na + 1 + nb), v = new Float64Array(na + 1 + nb), g = new Float64Array(na + 1 + nb);
  t.set(a.t); v.set(a.v); g.set(a.g);
  t[na] = a.t[na - 1] + 20; v[na] = 0; g[na] = a.g[na - 1];
  for (let i = 0; i < nb; i++) { t[na + 1 + i] = t[na] + dt + b.t[i]; v[na + 1 + i] = b.v[i]; g[na + 1 + i] = b.g[i]; }
  return fromSpeed(t, v, veh, g, dt, Q.tau_s);
}
function recorded(rec, Q, veh, tail) {
  const t = Float64Array.from(rec.t), v = Float64Array.from(rec.v), F = Float64Array.from(rec.F), g = Float64Array.from(rec.grade);
  let wheel = Q.tau_s ? smooth(t, F, Q.tau_s) : F;
  let out = { t, v, grade: g, wheel };
  if (tail) {
    const d = [];
    for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]);
    const dt = median(d), nn = Math.floor(30 / dt), ve = v[v.length - 1], th = Math.atan(g[g.length - 1]);
    const Ft = veh.drag * ve * ve + veh.crr * veh.m * G * Math.cos(th) * (ve > 0.1 ? 1 : 0) + veh.m * G * Math.sin(th);
    const n = t.length + nn, t2 = new Float64Array(n), v2 = new Float64Array(n), g2 = new Float64Array(n), w2 = new Float64Array(n);
    t2.set(t); v2.set(v); g2.set(g); w2.set(wheel);
    for (let i = 0; i < nn; i++) { t2[t.length + i] = t[t.length - 1] + (i + 1) * dt; v2[t.length + i] = ve; g2[t.length + i] = g[g.length - 1]; w2[t.length + i] = Ft; }
    out = { t: t2, v: v2, grade: g2, wheel: w2 };
  }
  let dsum = 0; for (let i = 1; i < out.t.length; i++) dsum += (out.t[i] - out.t[i - 1]) * out.v[i];
  out.distKm = dsum / 1000;
  return out;
}
function buildMission(key, Q, D) {
  const veh = vehicleOf(Q);
  const W = D.wltc;           // 1 Hz km/h
  const seg = (a, b) => { const t = [], v = []; for (let i = a; i <= b; i++) { t.push(i); v.push(W[i] / 3.6); } return fromSpeed(Float64Array.from(t), Float64Array.from(v), veh, 0, Q.dt_drive, Q.tau_s); };
  if (key === 'city') return seg(0, 1022);
  if (key === 'suburban') return seg(1023, 1477);
  if (key === 'highway') return seg(1478, 1800);
  if (key === 'mountain') return mountain(Q, veh);
  if (key === 'merge') {
    const T = (Q.merge_v1 - Q.merge_v0) / 3.6 / Q.merge_acc;
    return fromSpeed(Float64Array.from([0, 10, 10 + T, 40 + T]), Float64Array.from([Q.merge_v0, Q.merge_v0, Q.merge_v1, Q.merge_v1].map(x => x / 3.6)), veh, 0, Q.dt_event, Q.tau_s);
  }
  if (key === 'hillstart') {
    const T = Q.hill_v1 / 3.6 / Q.hill_acc, h = Q.hill_hold;
    return fromSpeed(Float64Array.from([0, h, h + T, h + T + 20]), Float64Array.from([0, 0, Q.hill_v1 / 3.6, Q.hill_v1 / 3.6]), veh, Q.hill_grade / 100, Q.dt_event, Q.tau_s);
  }
  if (key === 'launch') return recorded(D.launch, Q, veh, true);
  if (key === 'track') return recorded(D.track, Q, veh, false);
  throw new Error('unknown situation ' + key);
}

/* ------------------------------------------------------------------ devices and thermal networks */
function deviceOf(dev, Q, D) {
  const s = (a, k) => a.map(x => x * k);
  if (dev === 'SiC') {
    const d = D.sic, kjc = Q.sic_rjc / d.zjc.r.reduce((a, b) => a + b, 0), kch = Q.sic_rch / d.zch.r.reduce((a, b) => a + b, 0);
    return { kind: 'sic', rdsT: d.rds.Tj, rds: s(d.rds.val, Q.sic_rds), vsd: Q.sic_vsd, tdead: Q.tdead * 1e-9,
      on: { E: Q.sic_eon * 1e-3, ki: Q.sic_ki_on, kv: Q.sic_kv_on, tc: Q.sic_tc_on / 100 },
      off: { E: Q.sic_eoff * 1e-3, ki: Q.sic_ki_off, kv: Q.sic_kv_off, tc: Q.sic_tc_off / 100 },
      rr: { E: Q.sic_err * 1e-3, ki: Q.sic_ki_rr, kv: Q.sic_kv_rr, tc: Q.sic_tc_rr / 100 },
      zjc: { r: s(d.zjc.r, kjc), tau: s(d.zjc.tau, Q.sic_taujc) }, zch: { r: s(d.zch.r, kch), tau: s(d.zch.tau, Q.sic_tauch) }, tjmax: Q.sic_tjmax };
  }
  const d = D.igbt, sum = a => a.reduce((x, y) => x + y, 0);
  return { kind: 'igbt', T: d.Vce0.Tj, vce0: s(d.Vce0.val, Q.igbt_vce0), rce: s(d.rce.val, Q.igbt_rce), Td: d.Vf0.Tj, vf0: s(d.Vf0.val, Q.igbt_vf0), rd: s(d.rd.val, Q.igbt_rd),
    on: { E: Q.igbt_eon * 1e-3, ki: Q.igbt_ki_on, kv: Q.igbt_kv_on, tc: Q.igbt_tc_on / 100 },
    off: { E: Q.igbt_eoff * 1e-3, ki: Q.igbt_ki_off, kv: Q.igbt_kv_off, tc: Q.igbt_tc_off / 100 },
    rr: { E: Q.igbt_err * 1e-3, ki: Q.igbt_ki_rr, kv: Q.igbt_kv_rr, tc: Q.igbt_tc_rr / 100 },
    zjc: { r: s(d.zjc.r, Q.igbt_rjc / sum(d.zjc.r)), tau: s(d.zjc.tau, Q.igbt_taujc) }, zjcd: { r: s(d.zjcd.r, Q.igbt_rjcd / sum(d.zjcd.r)), tau: s(d.zjcd.tau, Q.igbt_taujc) },
    zch: { r: s(d.zch.r, Q.igbt_rch / sum(d.zch.r)), tau: s(d.zch.tau, Q.igbt_tauch) }, tjmax: Q.igbt_tjmax };
}
function esw(e, I, V, Tj) { return e.E === 0 ? 0 : e.E * Math.pow(Math.max(I, 0) / 400, e.ki) * Math.pow(V / 400, e.kv) * (1 + e.tc * (Tj - 150)); }
class Foster {
  constructor(z) { this.r = z.r; this.tau = z.tau; this.T = new Float64Array(z.r.length); this.R = z.r.reduce((a, b) => a + b, 0); this._dt = -1; this.a = new Float64Array(z.r.length); }
  step(P, dt) {
    if (dt !== this._dt) { for (let i = 0; i < this.r.length; i++) this.a[i] = Math.exp(-dt / this.tau[i]); this._dt = dt; }
    let s = 0; for (let i = 0; i < this.r.length; i++) { this.T[i] = this.T[i] * this.a[i] + P * this.r[i] * (1 - this.a[i]); s += this.T[i]; }
    return s;
  }
}
const NW = 72, COS = new Float64Array(NW * (NW / 2 + 1)), SIN = new Float64Array(NW * (NW / 2 + 1)), TH = new Float64Array(NW), STH = new Float64Array(NW);
for (let m = 0; m < NW; m++) { TH[m] = 2 * Math.PI * m / NW; STH[m] = Math.sin(TH[m]); for (let k = 0; k <= NW / 2; k++) { COS[k * NW + m] = Math.cos(k * TH[m]); SIN[k * NW + m] = Math.sin(k * TH[m]); } }
// peak junction temperature rise above the period average (thermal.ripple_peak)
function ripplePeak(pw, fe, nets, nh) {
  let mean = 0; for (let m = 0; m < NW; m++) mean += pw[m]; mean /= NW;
  if (Math.abs(fe) < 0.05) {
    let R = 0; for (const z of nets) R += z.R;
    let mx = -Infinity; for (let m = 0; m < NW; m++) mx = Math.max(mx, (pw[m] - mean) * R); return mx;
  }
  const K = Math.min(nh, NW / 2), ac = new Float64Array(NW);
  for (let k = 1; k <= K; k++) {
    let fr = 0, fi = 0; for (let m = 0; m < NW; m++) { fr += pw[m] * COS[k * NW + m]; fi -= pw[m] * SIN[k * NW + m]; }
    fr /= NW; fi /= NW;
    const w = 2 * Math.PI * Math.abs(fe) * k; let zr = 0, zi = 0;
    for (const z of nets) for (let i = 0; i < z.r.length; i++) { const wt = w * z.tau[i], den = 1 + wt * wt; zr += z.r[i] / den; zi -= z.r[i] * wt / den; }
    const pr = fr * zr - fi * zi, pi = fr * zi + fi * zr;
    for (let m = 0; m < NW; m++) ac[m] += 2 * (pr * COS[k * NW + m] - pi * SIN[k * NW + m]);
  }
  let mx = -Infinity; for (let m = 0; m < NW; m++) mx = Math.max(mx, ac[m]); return mx;
}

/* ------------------------------------------------------------------ DC-link capacitor (capacitor.py) */
const PH3 = [0, -2 * Math.PI / 3, 2 * Math.PI / 3];
const CR = { d1: new Float64Array(NW), d2: new Float64Array(NW), d3: new Float64Array(NW), i1: new Float64Array(NW), i3: new Float64Array(NW), loc: new Float64Array(NW) };
// ripple current of the capacitor for one operating point: [I_rms^2, q_pp (A x switching period)]
function capRipple(I, M, phi) {
  let msq = 0, sumLoc = 0; const d = [0, 0, 0], ii = [0, 0, 0], o = [0, 1, 2];
  for (let m = 0; m < NW; m++) {
    let loc = 0;
    for (let x = 0; x < 3; x++) { const a = TH[m] + PH3[x]; ii[x] = I * Math.sin(a); let dd = 0.5 * (1 + M * Math.sin(a + phi)); d[x] = dd < 0 ? 0 : dd > 1 ? 1 : dd; loc += d[x] * ii[x]; }
    o[0] = 0; o[1] = 1; o[2] = 2;                       // stable sort, descending duty
    for (let a = 1; a < 3; a++) for (let b = a; b > 0 && d[o[b]] > d[o[b - 1]]; b--) { const t = o[b]; o[b] = o[b - 1]; o[b - 1] = t; }
    const d1 = d[o[0]], d2 = d[o[1]], d3 = d[o[2]], i1 = ii[o[0]], i3 = ii[o[2]];
    msq += (d1 - d2) * i1 * i1 + (d2 - d3) * i3 * i3; sumLoc += loc;
    CR.d1[m] = d1; CR.d2[m] = d2; CR.d3[m] = d3; CR.i1[m] = i1; CR.i3[m] = i3;
  }
  const Iavg = sumLoc / NW, i2 = Math.max(msq / NW - Iavg * Iavg, 0);
  let qpp = 0;
  for (let m = 0; m < NW; m++) {
    const d1 = CR.d1[m], d2 = CR.d2[m], d3 = CR.d3[m], i1 = CR.i1[m], i3 = CR.i3[m];
    const T = [(1 - d1) / 2, (d1 - d2) / 2, (d2 - d3) / 2, d3, (d2 - d3) / 2, (d1 - d2) / 2, (1 - d1) / 2], C = [0, i1, -i3, 0, -i3, i1, 0];
    let q = 0, lo = 0, hi = 0; for (let j = 0; j < 7; j++) { q += (C[j] - Iavg) * T[j]; if (q < lo) lo = q; if (q > hi) hi = q; }
    if (hi - lo > qpp) qpp = hi - lo;
  }
  return [i2, qpp];
}
// post-processing of one run (capacitor.evaluate): 1 s bins, RC hot spot started from the run's mean-loss steady state
function capEval(r, Q, coolant) {
  const k = Q.cap_share / 100, C = Q.cap_C * 1e-6, fsw = Q.fsw * 1e3, esr = Q.cap_rs * 1e-3 + Q.cap_tand * 1e-4 / (2 * Math.PI * fsw * C);
  const W = r.capW, I2 = r.capI2, V = r.capV, nb = W.length, Rth = Q.cap_rth, tau = Q.cap_tau;
  let Wt = 0, PW = 0; const P = new Float64Array(nb);
  for (let j = 0; j < nb; j++) { P[j] = W[j] > 0 ? k * k * I2[j] / W[j] * esr : 0; Wt += W[j]; PW += W[j] * P[j]; }
  const Pm = Wt > 0 ? PW / Wt : 0, Tref = coolant + Q.cap_damb; let dT = Pm * Rth, Tmax = Tref + dT, life = 0;
  for (let j = 0; j < nb; j++) {
    if (W[j] <= 0) continue;
    const a = Math.exp(-W[j] / tau); dT = dT * a + P[j] * Rth * (1 - a); const Th = Tref + dT; if (Th > Tmax) Tmax = Th;
    const L = Q.cap_L0 * Math.pow(2, (Q.cap_T0 - Th) / Q.cap_dthalf) * Math.pow(Q.cap_vr / Math.max(V[j] / W[j], 1), Q.cap_nv);
    life += W[j] / 3600 / L;
  }
  return { Irms: k * Math.sqrt(r.capI2sum / Math.max(Wt, 1e-12)), Ipk: k * Math.sqrt(r.capI2max), P: Pm, Ths: Tmax, Tss: Tref + Pm * Rth, life, dV: k * r.capQmax / (fsw * C), Tref };
}

/* ------------------------------------------------------------------ motor (IPMSM dq, minimum current within limits) */
function motorOp(Q, T, wm, Vdc) {
  // evsim C2（2026-12-10）：Q.tmag・Q.amag で磁石の温度による磁束の低下、Q.lqs で q 軸の磁気飽和（Imax で Lq が lqs だけ下がる）。なければ evinv と同じ
  const pp = Q.pp, psi = Q.psi * 1e-3 * (Q.tmag != null ? 1 + (Q.amag ?? -.0011) * (Q.tmag - 20) : 1), Ld = Q.ld * 1e-3, Lq0 = Q.lq * 1e-3, Rs = Q.rs * 1e-3, Imax = Q.imax, n = Q.n_id, ls = Q.lqs || 0;
  const LqAt = (id, T) => { if (!ls) return Lq0; let iq = T / (1.5 * pp * (psi + (Ld - Lq0) * id)), L = Lq0; for (let r = 0; r < 2; r++) { L = Lq0 * (1 - ls * Math.min(1, Math.abs(iq) / Imax)); iq = T / (1.5 * pp * (psi + (Ld - L) * id)); } return L; };
  const we = wm * pp, Vlim = Q.vmargin * Vdc / Math.sqrt(3);
  let best = -1, bestI = Infinity, fb = 0, fbC = Infinity;
  for (let j = 0; j < n; j++) {
    const id = -(n > 1 ? j / (n - 1) : 0) * Imax, Lq = LqAt(id, T), k = 1.5 * pp * (psi + (Ld - Lq) * id), iq = T / k;
    const vd = Rs * id - we * Lq * iq, vq = Rs * iq + we * (Ld * id + psi), V = Math.hypot(vd, vq), I = Math.hypot(id, iq);
    if (V <= Vlim && I <= Imax && I < bestI) { bestI = I; best = j; }
    const c = V + 1e3 * (I > Imax ? 1 : 0); if (c < fbC) { fbC = c; fb = j; }
  }
  const j = best >= 0 ? best : fb;
  const id = -(n > 1 ? j / (n - 1) : 0) * Imax, Lq = LqAt(id, T), iq = T / (1.5 * pp * (psi + (Ld - Lq) * id));
  const vd = Rs * id - we * Lq * iq, vq = Rs * iq + we * (Ld * id + psi), I = Math.hypot(id, iq), V = Math.hypot(vd, vq);
  const fe = we / (2 * Math.PI), afe = Math.abs(fe);
  return { I, V, M: V / (Vdc / 2), phi: I > 1e-3 ? Math.atan2(vq, vd) - Math.atan2(iq, id) : 0, fe,
           Pac: 1.5 * (vd * id + vq * iq) + Q.kh * afe + Q.ke * afe * afe, feasible: best >= 0 };
}

/* ------------------------------------------------------------------ rainflow (lifetime.rainflow) */
function rainflow(x, t) {
  const n = x.length, xs = [], ts = [];
  for (let i = 0; i < n; i++) {
    const keep = (i === 0 || i === n - 1) ? true : ((x[i] - x[i - 1]) * (x[i + 1] - x[i]) < 0);
    if (keep) { xs.push(x[i]); ts.push(t[i]); }
  }
  const st = [], out = [];
  for (let i = 0; i < xs.length; i++) {
    st.push([xs[i], ts[i]]);
    while (st.length >= 3) {
      const [x1, t1] = st[st.length - 3], [x2, t2] = st[st.length - 2], [x3] = st[st.length - 1];
      const X = Math.abs(x3 - x2), Y = Math.abs(x2 - x1);
      if (X < Y) break;
      if (st.length === 3) { out.push([Y, 0.5, Math.min(x1, x2), 2 * Math.abs(t2 - t1)]); st.shift(); }
      else { out.push([Y, 1.0, Math.min(x1, x2), 2 * Math.abs(t2 - t1)]); st.splice(st.length - 3, 2); }
    }
  }
  for (let i = 0; i + 1 < st.length; i++) out.push([Math.abs(st[i + 1][0] - st[i][0]), 0.5, Math.min(st[i][0], st[i + 1][0]), 2 * Math.abs(st[i + 1][1] - st[i][1])]);
  return out;
}
// evsim C4（2026-12-10）：Q.life==='epe20' で SiC MOSFET モジュールのパワーサイクル寿命式（Chalmers の論文にある EPE20 モデル、
//  Nf = K·ΔTj^β1'·exp(β2/Tj,min)、β1' = exp(−(ΔTj−θ1)/θ2) + β1、K 1.31e10・β1 −3.581・β2 1537・θ1 26・θ2 13。通電時間・ワイヤの項はない）。
//  Q.la（係数の倍率）は共通。なければ従来の Bayerer 式（Si IGBT 向け）
function damageFromCycles(cyc, Q) {
  if (Q.life === 'epe20') {
    let D = 0; const K = 1.31e10 * Q.la;
    for (let i = 0; i < cyc.length; i += 4) {
      const r = cyc[i]; if (r < Q.minrange) continue;
      // 式のままだと ΔTj が約 5 K 以下で寿命が逆に短くなる（指数が正になる）ので、10 K 未満は 10 K の寿命より短くしない（evsim の仮定）
      const nf = x => Math.pow(x, Math.exp(-(x - 26) / 13) - 3.581), Nf = K * Math.max(nf(Math.max(r, 1e-3)), r < 10 ? nf(10) : 0) * Math.exp(1537 / (cyc[i + 2] + 273.15));
      D += cyc[i + 1] / Nf;
    }
    return D;
  }
  let D = 0; const A = 9.34e14 * Q.la;
  const K = Math.pow(Q.ibond, Q.b4) * Math.pow(Q.vclass, Q.b5) * Math.pow(Q.dbond, Q.b6);
  for (let i = 0; i < cyc.length; i += 4) {
    const r = cyc[i]; if (r < Q.minrange) continue;
    const ton = Math.min(Math.max(cyc[i + 3] / 2, 0.1), Q.tonmax);
    const Nf = A * Math.pow(Math.max(r, 1e-3), Q.b1) * Math.exp(Q.b2 / (cyc[i + 2] + 273.15)) * Math.pow(ton, Q.b3) * K;
    D += cyc[i + 1] / Nf;
  }
  return D;
}

/* ------------------------------------------------------------------ device losses over one electrical period (devices.waveforms) */
// fills pw (switch) and pd (diode, IGBT only) with the instantaneous losses; returns [mean switch, mean diode, mean conduction]
function lossAt(dv, fsw, I, M, phi, Vdc, TjS, TjD, pw, pd) {
  let ps = 0, pdd = 0, pc = 0;
  if (dv.kind !== 'igbt') {
    const Rds = interp(TjS, dv.rdsT, dv.rds), kd = 2 * dv.tdead * fsw * dv.vsd;
    for (let m = 0; m < NW; m++) {
      const i = I * STH[m]; let d = 0.5 * (1 + M * Math.sin(TH[m] + phi)); d = d < 0 ? 0 : d > 1 ? 1 : d;
      const ai = Math.abs(i), pos = i > 0;
      const cond = Rds * i * i * d + (pos ? 0 : kd * ai);
      const sw = fsw * (pos ? esw(dv.on, ai, Vdc, TjS) + esw(dv.off, ai, Vdc, TjS) : esw(dv.rr, ai, Vdc, TjS));
      pw[m] = cond + sw; ps += pw[m]; pc += cond;
    }
    return [ps / NW, 0, pc / NW];
  }
  const vce0 = interp(TjS, dv.T, dv.vce0), rce = interp(TjS, dv.T, dv.rce), vf0 = interp(TjD, dv.Td, dv.vf0), rd = interp(TjD, dv.Td, dv.rd);
  for (let m = 0; m < NW; m++) {
    const i = I * STH[m]; let d = 0.5 * (1 + M * Math.sin(TH[m] + phi)); d = d < 0 ? 0 : d > 1 ? 1 : d;
    const ai = Math.abs(i), pos = i > 0;
    const ct = pos ? (vce0 + rce * ai) * ai * d : 0, cd = pos ? 0 : (vf0 + rd * ai) * ai * d;
    const st = pos ? fsw * (esw(dv.on, ai, Vdc, TjS) + esw(dv.off, ai, Vdc, TjS)) : 0, sd = pos ? 0 : fsw * esw(dv.rr, ai, Vdc, TjD);
    pw[m] = ct + st; pd[m] = cd + sd; ps += pw[m]; pdd += pd[m]; pc += ct + cd;
  }
  return [ps / NW, pdd / NW, pc / NW];
}

/* ------------------------------------------------------------------ one run: situation x device x coolant (simulate.run + summarise)
   opt.trace: also return decimated time series (for the replay view) */
function runOne(Q, D, mis, dev, coolant, opt) {
  const dv = deviceOf(dev, Q, D), igbt = dv.kind === 'igbt';
  const t = mis.t, n = t.length, rw = Q.rw, Gr = Q.gear, eta = Q.geff, fsw = Q.fsw * 1e3, nh = Q.n_harm;
  const zjc = new Foster(dv.zjc), zch = new Foster(dv.zch), zjd = igbt ? new Foster(dv.zjcd) : null;
  const ocvT = D.ocv.map(r => r[0]), ocvV = D.ocv.map(r => r[1] * Q.ocv_nom), R = Q.r_int * 1e-3, capJ = Q.cap * 3.6e6;
  let soc = Q.soc0 / 100, TjS = coolant, TjD = coolant, Pdc = 0;
  // evsim：冷却水を1つの熱容量として扱う（C dTw/dt = インバーター＋モーターの損失 − UA(v)·(Tw − 外気)）
  const CL = opt && opt.cool; let cool = coolant, coolMax = coolant;
  const FL = opt && opt.full ? { Tj: new Float32Array(n), pk: new Float32Array(n), Tw: new Float32Array(n), Pinv: new Float32Array(n), Pmot: new Float32Array(n), T: new Float32Array(n), rpm: new Float32Array(n) } : null;
  const TjArr = new Float64Array(n), hist = new Float64Array(NBIN);
  const pw = new Float64Array(NW), pd = new Float64Array(NW);
  let loss = 0, batt = 0, en = 0, ed = 0, tjMax = -Infinity, tjPk = -Infinity, infeas = 0, Ipk = 0, condE = 0, stack = null;
  const opsStride = Math.max(1, Math.ceil(n / 250)), ops = [];
  const nbin = Math.floor(t[n - 1] - t[0]) + 1, capW = new Float64Array(nbin), capI2 = new Float64Array(nbin), capV = new Float64Array(nbin);
  let capI2sum = 0, capI2max = 0, capQmax = 0;
  const tr = opt && opt.trace ? { stride: Math.max(1, Math.ceil(n / 3000)), t: [], v: [], T: [], rpm: [], I: [], P: [], Tc: [], Tj: [], pk: [], Td: [] } : null;
  for (let k = 0; k < n; k++) {
    const dt = k === 0 ? (n > 1 ? t[1] - t[0] : 0.01) : t[k] - t[k - 1];
    const dts = k === 0 ? 0 : t[k] - t[k - 1];
    const F = mis.wheel[k], T = F >= 0 ? F * rw / (Gr * eta) : F * rw * eta / Gr, wm = mis.v[k] / rw * Gr;
    const ocv = interp(soc, ocvT, ocvV), disc = Math.max(ocv * ocv - 4 * R * Pdc, 0.25 * ocv * ocv);
    const Vdc = ocv - R * (ocv - Math.sqrt(disc)) / (2 * R);
    const op = motorOp(Q, T, wm, Vdc); if (!op.feasible) infeas++;
    const M = Math.min(op.M, Q.mmax), I = op.I; if (I > Ipk) Ipk = I;
    const [ps, pdd, pc] = lossAt(dv, fsw, I, M, op.phi, Vdc, TjS, TjD, pw, pd);
    const [ci2, cq] = capRipple(I, M, op.phi), bj = Math.floor(t[k] - t[0]);
    capW[bj] += dts; capI2[bj] += dts * ci2; capV[bj] += dts * Vdc; capI2sum += dts * ci2; if (ci2 > capI2max) capI2max = ci2; if (cq > capQmax) capQmax = cq;
    const Pinv = 6 * (ps + pdd);
    const Tc = cool + zch.step(ps + pdd, dt);
    TjS = Tc + zjc.step(ps, dt);
    if (igbt) TjD = Tc + zjd.step(pdd, dt);
    const pkS = TjS + ripplePeak(pw, op.fe, [zjc, zch], nh), pkD = igbt ? TjD + ripplePeak(pd, op.fe, [zjd, zch], nh) : -Infinity;
    const pk = Math.max(pkS, pkD);
    const Pac = op.Pac, PdcNow = Pac + Pinv; Pdc = PdcNow;
    soc -= PdcNow * dt / capJ;
    TjArr[k] = TjS; if (TjS > tjMax) tjMax = TjS;
    const Pmot = Math.max(Pac - T * wm, 0);   // モーターの損失（銅損＋鉄損）
    if (FL) { FL.Tj[k] = TjS; FL.pk[k] = pk; FL.Tw[k] = cool; FL.Pinv[k] = Pinv; FL.Pmot[k] = Pmot; FL.T[k] = T; FL.rpm[k] = wm * 30 / Math.PI; }
    if (CL) { const UA = Math.min(CL.UA0 + CL.UAv * mis.v[k] * 3.6, CL.UAmax || 1e9); cool += dts * (Pinv + Pmot - UA * (cool - CL.Tamb)) / CL.C; if (cool > coolMax) coolMax = cool; }
    if (pk > tjPk) {
      tjPk = pk;
      const diode = pkD > pkS, tj = diode ? TjD : TjS;
      stack = { cool, ch: Tc - cool, jc: tj - Tc, rip: pk - tj, die: diode ? 'diode' : 'switch', t: t[k], I };
    }
    loss += Pinv * dts; batt += PdcNow * dts; condE += 6 * pc * dts;
    if (Pac > 0) { en += Pac * dts; ed += (Pac + Pinv) * dts; }
    const x = Math.min(Math.max(TjS, EDGES0), EDGES0 + EDGE_STEP * NBIN - 1e-6);
    hist[Math.floor((x - EDGES0) / EDGE_STEP)] += dts / 3600;
    if (k % opsStride === 0 && Math.abs(T) > 1) ops.push(+T.toFixed(1), +(wm * 30 / Math.PI).toFixed(0));
    if (tr && k % tr.stride === 0) {
      tr.t.push(t[k]); tr.v.push(mis.v[k] * 3.6); tr.T.push(T); tr.rpm.push(wm * 30 / Math.PI); tr.I.push(I); tr.P.push(Pinv / 1000);
      tr.Tc.push(Tc); tr.Tj.push(TjS); tr.pk.push(pk); tr.Td.push(igbt ? TjD : NaN);
    }
  }
  const cyc = rainflow(TjArr, t), flat = [];
  for (const c of cyc) if (c[0] >= 0.5) flat.push(c[0], c[1], c[2], c[3]);
  const out = { dur: t[n - 1] - t[0], dist: mis.distKm, loss_Wh: loss / 3600, batt_Wh: batt / 3600, cond_Wh: condE / 3600, en, ed, tjMax, tjPeak: tjPk,
                hist: Array.from(hist), cyc: flat, infeas: infeas / n, Ipk, stack, ops,
                capW: Array.from(capW), capI2: Array.from(capI2), capV: Array.from(capV), capI2sum, capI2max, capQmax };
  if (tr) out.trace = tr;
  out.coolEnd = cool; out.coolMax = coolMax; if (FL) out.full = FL;
  return out;
}

/* ------------------------------------------------------------------ efficiency map on the torque-speed plane (fixed Tj) */
function opMap(Q, D, dev, Vdc, Tj, nr, nt) {
  const dv = deviceOf(dev, Q, D), fsw = Q.fsw * 1e3, pw = new Float64Array(NW), pd = new Float64Array(NW);
  const rpmMax = 16000, rpm = Array.from({ length: nr }, (_, i) => 200 + (rpmMax - 200) * i / (nr - 1));
  const env = rpm.map(r => {          // maximum motoring torque (bisection), as motor.envelope
    const wm = r * Math.PI / 30; let lo = 0, hi = 1.5 * Q.pp * Q.imax * (Q.psi * 1e-3 + (Q.lq - Q.ld) * 1e-3 * Q.imax);
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (motorOp(Q, mid, wm, Vdc).feasible) lo = mid; else hi = mid; }
    return lo;
  });
  const Tm = Math.max(...env) * 1.05, T = Array.from({ length: nt }, (_, i) => -Tm + 2 * Tm * i / (nt - 1));
  const eff = T.map(tq => rpm.map(r => {
    const wm = r * Math.PI / 30, op = motorOp(Q, tq, wm, Vdc);
    if (!op.feasible || Math.abs(op.Pac) < 2000) return null;
    const [ps, pdd] = lossAt(dv, fsw, op.I, Math.min(op.M, Q.mmax), op.phi, Vdc, Tj, Tj, pw, pd), Pinv = 6 * (ps + pdd);
    return op.Pac > 0 ? op.Pac / (op.Pac + Pinv) : (Math.abs(op.Pac) - Pinv) / Math.abs(op.Pac);
  }));
  return { rpm, T, eff, env };
}

/* ------------------------------------------------------------------ caching keys and job lists */
function coolants(Q) { return [Q.cool_winter, Q.cool_mid, Q.cool_summer]; }
function physKey(Q, sit, dev, ci) {
  const parts = [sit, dev, ci, coolants(Q)[ci]];
  for (const q of P) {
    if (q.kind !== 'phys' || q.group === 'env') continue;
    if (q.sit && q.sit !== sit) continue;
    if (q.dev && q.dev !== dev) continue;
    parts.push(Q[q.id]);
  }
  return parts.join('|');
}
function missionKey(Q, sit) {
  const ids = ['mass', 'crr', 'drag', 'rotm', 'regen_g', 'regen_kw', 'tau_s', 'dt_drive', 'dt_event'];
  for (const q of P) if (q.sit === sit) ids.push(q.id);
  return sit + '|' + ids.map(i => Q[i]).join('|');
}
function jobsFor(Q, cache, devs) {
  const jobs = [];
  for (const s of SITS) for (const dev of devs || DEVS) for (let ci = 0; ci < 3; ci++) {
    const key = physKey(Q, s.key, dev, ci);
    if (!cache.has(key)) jobs.push({ key, sit: s.key, dev, ci });
  }
  // de-duplicate identical keys (e.g. two seasons with the same coolant temperature)
  const seen = new Set(); return jobs.filter(j => (seen.has(j.key) ? false : (seen.add(j.key), true)));
}
const MCACHE = new Map();
function runJob(Q, D, job, opt) {
  const mk = missionKey(Q, job.sit);
  let mis = MCACHE.get(mk);
  if (!mis) { mis = buildMission(job.sit, Q, D); if (MCACHE.size > 40) MCACHE.clear(); MCACHE.set(mk, mis); }
  return runOne(Q, D, mis, job.dev, coolants(Q)[job.ci], opt);
}

/* ------------------------------------------------------------------ aggregation (examples/lifetime_report.py) */
function aggregate(Q, cache, devs) {
  const wRaw = [Q.w_winter, Q.w_mid, Q.w_summer], wSum = wRaw.reduce((a, b) => a + b, 0) || 1, W = wRaw.map(x => x / wSum);
  const cools = coolants(Q), hot = cools.indexOf(Math.max(...cools));
  const mixRaw = { city: Q.mix_city, suburban: Q.mix_suburban, highway: Q.mix_highway, mountain: Q.mix_mountain };
  const mSum = Object.values(mixRaw).reduce((a, b) => a + b, 0) || 1;
  const km = Q.years * Q.km_year;
  const S = {}, tot = {};
  for (const dev of devs || DEVS) {
    tot[dev] = { km, hours: 0, loss_kWh: 0, batt_kWh: 0, D: 0, share: {}, hist: new Array(NBIN).fill(0), tjPeak: -Infinity, tjPeakSit: null, en: 0, ed: 0, infeas: 0,
                 capLife: 0, capShare: {}, capThs: -Infinity, capThsSit: null, capIrms: 0, capIrmsSit: null, capIpk: 0, capDv: 0 };
    for (const s of SITS) {
      const r = [0, 1, 2].map(ci => cache.get(physKey(Q, s.key, dev, ci)));
      if (r.some(x => !x)) return null;
      const a = { D: 0, loss_Wh: 0, batt_Wh: 0, cond_Wh: 0, en: 0, ed: 0, hist: new Array(NBIN).fill(0), dur: r[0].dur, dist: r[0].dist, infeas: 0, capLife: 0 };
      r.forEach((x, ci) => {
        const d = damageFromCycles(x.cyc, Q);
        a.capLife += W[ci] * capEval(x, Q, cools[ci]).life;
        a.D += W[ci] * d; a.loss_Wh += W[ci] * x.loss_Wh; a.batt_Wh += W[ci] * x.batt_Wh; a.cond_Wh += W[ci] * x.cond_Wh;
        a.en += W[ci] * x.en; a.ed += W[ci] * x.ed; a.infeas = Math.max(a.infeas, x.infeas);
        for (let b = 0; b < NBIN; b++) a.hist[b] += W[ci] * x.hist[b];
      });
      a.tjPeakHot = r[hot].tjPeak; a.tjMaxHot = r[hot].tjMax; a.Ipk = r[hot].Ipk; a.eff = a.en / Math.max(a.ed, 1e-9);
      a.stack = r[hot].stack; a.ops = r[1].ops; a.cap = capEval(r[hot], Q, cools[hot]);
      const n = s.kind === 'km' ? km * (mixRaw[s.key] / mSum) / a.dist : Q.years * Q[s.ev];
      a.count = n;
      S[s.key + '|' + dev] = a;
      const T = tot[dev];
      if (n > 0) {
        T.hours += n * a.dur / 3600; T.loss_kWh += n * a.loss_Wh / 1000; T.batt_kWh += n * a.batt_Wh / 1000;
        T.D += n * a.D; T.share[s.key] = n * a.D; T.en += n * a.en; T.ed += n * a.ed;
        for (let b = 0; b < NBIN; b++) T.hist[b] += n * a.hist[b];
        if (a.tjPeakHot > T.tjPeak) { T.tjPeak = a.tjPeakHot; T.tjPeakSit = s.key; }
        T.infeas = Math.max(T.infeas, a.infeas);
        T.capLife += n * a.capLife; T.capShare[s.key] = n * a.capLife;
        if (a.cap.Ths > T.capThs) { T.capThs = a.cap.Ths; T.capThsSit = s.key; }
        if (s.kind === 'km' && a.cap.Irms > T.capIrms) { T.capIrms = a.cap.Irms; T.capIrmsSit = s.key; }
        T.capIpk = Math.max(T.capIpk, a.cap.Ipk); T.capDv = Math.max(T.capDv, a.cap.dV);
      }
    }
    const T = tot[dev];
    for (const k in T.share) T.share[k] /= Math.max(T.D, 1e-300);
    for (const k in T.capShare) T.capShare[k] /= Math.max(T.capLife, 1e-300);
    T.eff = T.en / Math.max(T.ed, 1e-9); T.cost = T.loss_kWh * Q.yen_kwh;
    T.tjmax = dev === 'SiC' ? Q.sic_tjmax : Q.igbt_tjmax;
    // equivalences: one track lap / one launch, in km of everyday driving of this user (events excluded)
    let dDrive = 0, kmDrive = 0;
    for (const s of SITS) if (s.kind === 'km') { const a = S[s.key + '|' + dev]; dDrive += a.count * a.D; kmDrive += a.count * a.dist; }
    const perKm = dDrive / Math.max(kmDrive, 1e-9);
    T.trackKm = S['track|' + dev].D / Math.max(perKm, 1e-300);
    T.launchKm = S['launch|' + dev].D / Math.max(perKm, 1e-300);
    T.lifeLaps = T.D / Math.max(S['track|' + dev].D, 1e-300);
  }
  return { sit: S, tot, W, cools };
}
function metrics(agg) {
  const o = {}; for (const dev of Object.keys(agg.tot)) { const T = agg.tot[dev]; o[dev] = { D: T.D, loss: T.loss_kWh, tj: T.tjPeak, capT: T.capThs, capL: T.capLife }; } return o;
}
function perturbed(Q, q) {
  const v = Q[q.id], o = Object.assign({}, Q);
  let nv = q.pert.abs !== undefined ? v + q.pert.abs : v * (1 + q.pert.rel);
  if (q.int) nv = Math.round(nv) === v ? v + Math.sign(q.pert.abs || q.pert.rel || 1) : Math.round(nv);
  nv = Math.min(Math.max(nv, q.min), q.max);
  if (nv === v) nv = Math.min(Math.max(v - (q.pert.abs !== undefined ? q.pert.abs : v * q.pert.rel), q.min), q.max);
  o[q.id] = nv; return o;
}
function effect(base, pert) {
  const o = {};
  for (const dev of Object.keys(pert)) {
    const b = base[dev], p = pert[dev], lr = (x, y) => (x > 0 && y > 0) ? Math.log(y / x) * 100 : 0;
    o[dev] = { D: lr(b.D, p.D), loss: lr(b.loss, p.loss), tj: p.tj - b.tj, capT: (p.capT - b.capT) || 0, capL: lr(b.capL, p.capL) };
  }
  return o;
}
function pertLabel(q, Q) {
  const nq = perturbed(Q, q)[q.id], d = nq - Q[q.id];
  if (q.pert.abs !== undefined || q.int) return (d > 0 ? '+' : '−') + Math.abs(+d.toFixed(4)) + (q.unit && q.unit !== '×' ? ' ' + q.unit : '');
  if (Q[q.id] < 0) return '×' + (1 + q.pert.rel).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return (d > 0 ? '+' : '−') + Math.round(Math.abs(q.pert.rel) * 100) + '%';
}

const API = { GROUPS, PARAMS, BY_ID, SITS, DEVS, PRESETS, NBIN, EDGES0, EDGE_STEP, defaults, buildMission, runOne, runJob, jobsFor, physKey,
              aggregate, metrics, perturbed, effect, pertLabel, rainflow, damageFromCycles, motorOp, opMap, coolants, capRipple, capEval, lossAt, deviceOf };   // lossAt・deviceOf：evsim の走行中の電力マップ（emap.js）用に公開

export const LT = API;
