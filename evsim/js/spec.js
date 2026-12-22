// 共通の車両SPEC
// - spec_base.js：EVレイアウト検討ツールの部品ライブラリ・車両パラメータ・車格プリセット（そのまま）
// - ここで追加：パワートレイン（EV／エンジン車）、回生、最高速、駆動方式、GR86・Model 3 のプリセット
import { CATS, LIB, DEF_VEH as DEF0, PRESETS as P0 } from './spec_base.js';
export { CATS, LIB };

// 追加の車両パラメータ（既定値）
//  pt   : 'ev' または 'ice'
//  drv  : 'auto'（eDUの配置で決める）/ 'F' / 'R' / 'AWD'
//  vmax : 最高速 km/h（EVのモーター上限）
//  rgG  : アクセルを離したときの回生の強さ G（EV）/ エンジンブレーキ G（エンジン車）
//  rgP  : 回生の最大電力 kW（ブレーキ時も駆動輪の回生を優先し、残りを摩擦ブレーキで出す）
//  etaM : モーター＋インバーターの効率（電費の計算用、一定値）
export const DEF_VEH = { ...DEF0, pt: 'ev', drv: 'auto', vmax: 180, rgG: 0.12, rgP: 60, etaM: 0.9 };

const sedanProf = P0.pre.prof;
// GR86（RZ・6MT）：車重1270kg、WB 2575mm、173kW/250N·m、ギア比、最終減速比4.100、215/40R18 は公表値。
// それ以外（重心高・慣性・ばね・スタビ・K&C・タイヤ）は推定（research/data/gr86_estimated.json の値を換算）。
const GR86 = {
  n: 'トヨタ GR86（推定値を含む）', paint: 0xb3202a,
  veh: { L: 2575, T: 1535, fo: 845, OL: 4265, Wd: 1775, Ht: 1310, gc: 130, tr: 315, tw: 215, steer: 36, jnc: 45, reb: 85,
    kf: 34, kr: 37.8, arb: 368, arbF: .66, rch: 75, mu: 39, Cf: 75000, Cr: 80000, fr: 1.15, m0: 1270, x0: 1210, h0: 460, Iz0: 1950,
    zeta: .3, kt: 250, ko: 50, sig: .45, pF: 0, tqF: 0, pR: 173, tqR: 0, bF: .72, CdA: .6, It: 1.1,
    cam0F: -1, cam0R: -1.5, cgF: -1.5, cgR: -3, toeF: 0, toeR: .11, bsF: 0, bsR: 0, csF: .12, csR: .05, Ks: 1000, tp: 35, mt: 20,
    adF: .15, adR: .25, Ktw: 25000, gcReq: 110, tireClr: 20, crF: 380, crR: 280, crS: 130, cx1: 700, cx2: 2400, cz1: 250, cz2: 1230, cw: 1400,
    pt: 'ice', drv: 'R', lsdR: 'torsen', vmax: 226, rgG: .09, rgP: 0, etaM: .9 },
  // エンジン：トルクカーブ（形は推定）、6速、最終減速比
  ice: { TQ: [[0, 170], [1000, 190], [2000, 215], [3000, 238], [3700, 250], [4500, 248], [5500, 244], [6500, 240], [7000, 236], [7500, 215]],
    gears: [3.626, 2.188, 1.541, 1.213, 1.0, 0.767], final: 4.1, eta: .88, redline: 7400, idle: 800, disp: 2.387 },   // disp：排気量 L（公表値、燃料の計算用 2026-12-11）
  lib: {}, pos: [], prof: { ...sedanProf, H: 1460 } };
// 走行抵抗（CdA・crr・crrV）：Model 3 RWD・Model 3 AWD・IONIQ 5 N は米EPAの Test Car List の目標係数 A・B・C（試験重量）から換算（2026-12-09、validation/data/reference.json）。
//   惰行試験の値なので、駆動系の引きずりも含む。CdA は空力だけの値ではない
// テスラ Model 3 RWD（2024）：車重約1760kg、WB 2875mm、1段減速、235/45R18、最高速201km/h は公表値。
// モーター 194kW・390N·m、減速比9.04、重量配分47:53、重心高、慣性、回生（0.17G・75kW）は推定（cars/index.html と同じ値）。
const M3 = {
  n: 'テスラ Model 3 RWD（推定値を含む）', paint: 0xdfe3e6,
  veh: { L: 2875, T: 1580, fo: 850, OL: 4720, Wd: 1850, Ht: 1441, gc: 140, tr: 334, tw: 235, steer: 36, jnc: 75, reb: 90,
    kf: 32, kr: 36, arb: 800, arbF: .6, rch: 90, mu: 45, Cf: 85000, Cr: 92000, fr: 1.05, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .3, kt: 250, ko: 50, sig: .45, pF: 0, tqF: 0, pR: 194, tqR: 3170, bF: .7, CdA: .453, crr: .0064, crrV: .000151, It: 1.0,
    cam0F: -.6, cam0R: -1.2, cgF: -1.4, cgR: -1.8, toeF: .05, toeR: .15, bsF: -.2, bsR: .25, csF: .1, csR: .05, Ks: 1100, tp: 36, mt: 22,
    adF: .25, adR: .3, Ktw: 24000, gcReq: 130, tireClr: 25, crF: 400, crR: 320, crS: 150, cx1: 650, cx2: 2650, cz1: 300, cz2: 1380, cw: 1450,
    pt: 'ev', drv: 'auto', vmax: 201, rgG: .17, rgP: 75, etaM: .9 },
  lib: { bat: { L: 1900, W: 1400, H: 130, m: 420, n: 'バッテリーパック 60kWh（推定）' }, redu: { L: 480, W: 720, H: 380, m: 90 } },
  pos: [['bat', 1400, 0, 215], ['redu', 2890, 0, 340], ['obc', 3300, 0, 640], ['dcdc', -380, -200, 600], ['pdu', 2915, 0, 635], ['comp', -560, -420, 430], ['chil', -250, 300, 620], ['rad', -760, 0, 420], ['lv', -560, 480, 580], ['inlet', 3650, 860, 860]],
  prof: { ...sedanProf, H: 1441 },
  // ベース車体（EV部品を除く）は、総質量・前後配分・重心高・ヨー慣性が目標に合うように自動で決める
  target: { m: 1760, front: .47, h: 480, Iz: 2900 } };

// ---- 2026-12-09 追加の4車種 ----
// 共通：寸法・車重・出力・トルク・タイヤは公表値（出典は README の「車両ライブラリ」）。
// 重量配分・重心高・ヨー慣性・ばね・スタビ・K&C・タイヤ特性・回生・部品寸法は推定。
// ベース車体は target（総質量・前軸配分・重心高・ヨー慣性）に合わせて calibrateBase で自動決定。
// 駆動輪トルク tqF/tqR = モータートルク × 減速比 × 0.9（伝達効率、推定）
const keiProf = P0.kei.prof, stdProf = P0.std.prof;
// 日産 サクラ X（2022）：公表 WB2495・トレッド1300/1295・全長3395・全幅1475・全高1655・最低地上高145・
// 車重1070kg・47kW/195N·m・最終減速比8.153・155/65R14・20kWh。最高速は公表なし（130km/h は推定）。
const SAKURA = {
  n: '日産 サクラ（推定値を含む）', s: 'サクラ', paint: 0xd9c9b8,
  veh: { L: 2495, T: 1298, fo: 500, OL: 3395, Wd: 1475, Ht: 1655, gc: 145, tr: 279, tw: 155, steer: 38, jnc: 70, reb: 80,
    kf: 23, kr: 25, arb: 450, arbF: .65, rch: 80, mu: 30, Cf: 46000, Cr: 49000, fr: 1, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .32, kt: 180, ko: 45, sig: .4, pF: 47, tqF: 1430, pR: 0, tqR: 0, bF: .68, CdA: .85, It: .6,
    cam0F: -.3, cam0R: -.8, cgF: -1, cgR: -.4, toeF: .05, toeR: .1, bsF: -.2, bsR: .1, csF: .15, csR: .08, Ks: 650, tp: 30, mt: 18,
    adF: .15, adR: .4, Ktw: 10000, gcReq: 130, tireClr: 20, crF: 300, crR: 200, crS: 120, cx1: 350, cx2: 2350, cz1: 300, cz2: 1580, cw: 1250,
    pt: 'ev', drv: 'auto', vmax: 130, rgG: .12, rgP: 30, etaM: .9 },
  lib: { bat: { L: 1650, W: 1150, H: 120, m: 190, n: 'バッテリーパック 20kWh（寸法・質量は推定）' }, fedu: { L: 400, W: 600, H: 330, m: 55 }, obc: { L: 300, W: 230, H: 100, m: 7, n: 'OBC 3kW' }, rad: { W: 620, H: 400, m: 8 } },
  // 2026-12-10 干渉の見直し：前の張り出し 500 mm（推定）では軽と同じ前の配置が入らない（ラジエターが外形からはみ出し、12V・コンプレッサーが干渉）。
  //  12V補機バッテリーと車載充電器を荷室の床下、電動コンプレッサーを右上へ（実車の配置ではない、サンプル）
  pos: [['bat', 1250, 0, 205], ['fedu', 0, 0, 310], ['obc', 2550, 300, 450], ['dcdc', -290, -200, 580], ['pdu', 80, 0, 600], ['comp', -290, 300, 600], ['chil', -40, -330, 700], ['rad', -475, 0, 420], ['lv', 2600, -380, 430], ['inlet', 2620, 690, 850]],
  prof: { ...keiProf, H: 1780 },
  target: { m: 1070, front: .6, h: 560, Iz: 1100 } };
// テスラ Model 3 Long Range AWD（2024）：公表 WB2875・全長4720・全幅1848（ミラー除く）・全高1442・最高速201km/h・235/45R18。
// 車重1851kg・前137kW/219N·m・後194kW/340N·m・減速比9.03・82kWh は第三者の諸元サイト（evspecifications）の値で、未確認。
const M3AWD = {
  n: 'テスラ Model 3 AWD（推定値を含む）', s: 'Model 3 AWD', paint: 0x9a1d22,
  veh: { ...M3.veh, gc: 138, pF: 137, tqF: 1780, pR: 194, tqR: 2760, drv: 'auto', rgP: 90, bF: .7, CdA: .523, crr: .0073, crrV: .000084 },
  lib: { bat: { L: 1900, W: 1400, H: 135, m: 480, n: 'バッテリーパック 82kWh（推定）' }, fedu: { L: 420, W: 680, H: 360, m: 70 }, redu: { L: 480, W: 720, H: 380, m: 90 } },
  pos: [['bat', 1400, 0, 215], ['fedu', 0, 0, 340], ...M3.pos.slice(1)],
  prof: M3.prof,
  target: { m: 1851, front: .48, h: 480, Iz: 3050 } };
// BYD ATTO 3（日本仕様）：公表 WB2720・トレッド1575/1580・全長4455・全幅1875・全高1615・車重1750kg・
// 150kW/310N·m・235/50R18・58.56kWh・FF（前モーター）。最低地上高・最高速・減速比は推定。
const ATTO3 = {
  n: 'BYD ATTO 3（推定値を含む）', s: 'ATTO 3', paint: 0x5d86b8,
  veh: { L: 2720, T: 1578, fo: 900, OL: 4455, Wd: 1875, Ht: 1615, gc: 175, tr: 346, tw: 235, steer: 36, jnc: 80, reb: 90,
    kf: 29, kr: 31, arb: 700, arbF: .62, rch: 90, mu: 42, Cf: 76000, Cr: 80000, fr: 1, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .3, kt: 230, ko: 55, sig: .45, pF: 150, tqF: 2510, pR: 0, tqR: 0, bF: .66, CdA: .75, It: .95,
    cam0F: -.5, cam0R: -1, cgF: -1.2, cgR: -1.6, toeF: .05, toeR: .15, bsF: -.3, bsR: .25, csF: .12, csR: .05, Ks: 900, tp: 35, mt: 20,
    adF: .25, adR: .3, Ktw: 20000, gcReq: 150, tireClr: 25, crF: 380, crR: 300, crS: 140, cx1: 500, cx2: 2470, cz1: 340, cz2: 1500, cw: 1420,
    pt: 'ev', drv: 'auto', vmax: 160, rgG: .12, rgP: 70, etaM: .9 },
  lib: { bat: { L: 1900, W: 1350, H: 125, m: 440, n: 'ブレードバッテリー 58.56kWh（寸法・質量は推定）' }, fedu: { L: 450, W: 680, H: 370, m: 75 }, rad: { W: 720, H: 460 } },
  pos: [['bat', 1370, 0, 250], ['fedu', 0, 0, 360], ['obc', -380, 250, 650], ['dcdc', -380, -200, 620], ['pdu', 0, 0, 690], ['comp', -600, -420, 450], ['chil', -220, -460, 700], ['rad', -800, 0, 480], ['lv', -600, 500, 600], ['inlet', -850, 600, 800]],
  prof: { ...stdProf, H: 1550 },
  target: { m: 1750, front: .55, h: 570, Iz: 2750 } };
// ヒョンデ IONIQ 5 N：公表 WB3000・トレッド1667/1672・全長4715・全幅1940・全高1585・最低地上高142・車重2200kg（2,200–2,230）・
// 448kW（前166kW/350N·m・後282kW/390N·m、N Grin Boost 時 478kW）・最高速260km/h・275/35R21・84kWh・回生 最大0.6G。
// 減速比（10.65）・重量配分・重心高・慣性・回生電力は推定。
const IONIQ5N = {
  n: 'ヒョンデ IONIQ 5 N（推定値を含む）', s: 'IONIQ 5 N', paint: 0x4f6f8f,
  veh: { L: 3000, T: 1670, fo: 830, OL: 4715, Wd: 1940, Ht: 1585, gc: 142, tr: 363, tw: 275, steer: 35, jnc: 75, reb: 85,
    kf: 42, kr: 46, arb: 1300, arbF: .58, rch: 90, mu: 52, Cf: 110000, Cr: 118000, fr: 1, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .34, kt: 280, ko: 60, sig: .5, pF: 166, tqF: 3350, pR: 282, tqR: 3740, bF: .64, CdA: .899, crr: .0084, crrV: .000108, It: 1.2,
    cam0F: -1, cam0R: -1.5, cgF: -2, cgR: -2.2, toeF: .05, toeR: .2, bsF: -.2, bsR: .35, csF: .08, csR: .04, Ks: 1400, tp: 38, mt: 25,
    adF: .35, adR: .45, Ktw: 34000, gcReq: 130, tireClr: 25, crF: 420, crR: 320, crS: 150, cx1: 550, cx2: 2750, cz1: 320, cz2: 1450, cw: 1500,
    pt: 'ev', drv: 'auto', lsdR: 'elsd', vmax: 260, rgG: .2, rgP: 250, etaM: .9 },
  lib: { bat: { L: 2150, W: 1500, H: 135, m: 520, n: 'バッテリーパック 84kWh（寸法・質量は推定）' }, fedu: { L: 450, W: 700, H: 380, m: 85 }, redu: { L: 520, W: 780, H: 420, m: 105 }, rad: { W: 760, H: 460 } },
  pos: [['bat', 1500, 0, 215], ['fedu', 0, 0, 355], ['redu', 3015, 0, 360], ['obc', 3450, 0, 700], ['dcdc', -380, -200, 620], ['pdu', 0, 0, 700], ['comp', -620, -430, 480], ['chil', -300, 300, 640], ['rad', -790, 0, 450], ['lv', -600, 520, 600], ['inlet', 3550, 900, 880]],
  prof: { ...stdProf, H: 1550 },
  target: { m: 2200, front: .53, h: 520, Iz: 4100 } };

// ---- レーシング車両（2026-12-10 追加）----
// ダウンフォース ClA（m²、0.6×ClA×u² N）と前配分 clF を使う。グリップ fr はスリック・レース用タイヤ相当の推定。
// GT3クラス相当（エンジン車・後輪駆動）：特定の車ではない。GT3は性能調整（BoP）で毎年値が変わるため、寸法・質量・出力はクラスの目安（推定）。
const preProf = P0.pre.prof;
const GT3 = {
  n: 'GT3クラス相当（推定値）', s: 'GT3級', paint: 0xf2b705,
  veh: { L: 2650, T: 1690, fo: 980, OL: 4650, Wd: 2040, Ht: 1200, gc: 75, tr: 355, tw: 305, steer: 25, jnc: 40, reb: 50,
    kf: 110, kr: 125, arb: 2500, arbF: .6, rch: 50, mu: 40, Cf: 140000, Cr: 160000, fr: 1.668, m0: 1400, x0: 1430, h0: 420, Iz0: 1900,
    zeta: .5, kt: 320, ko: 30, sig: .35, pF: 0, tqF: 0, pR: 0, tqR: 0, bF: .58, CdA: .85, ClA: 3.2, clF: .42, aClH: .004, aBal: .015, aCdCl: .12, It: 1.4,   /* aClH・aBal・aCdCl：空力マップ（2026-12-10、推定） */
    cam0F: -3.5, cam0R: -2.5, cgF: -1, cgR: -1, toeF: -.05, toeR: .1, bsF: 0, bsR: .05, csF: .03, csR: .02, Ks: 2000, tp: 30, mt: 20,
    adF: .2, adR: .3, Ktw: 40000, gcReq: 50, tireClr: 20, crF: 300, crR: 250, crS: 120, cx1: 1100, cx2: 2300, cz1: 120, cz2: 1150, cw: 900,
    pt: 'ice', drv: 'R', lsdR: 'clutch', vmax: 290, rgG: .12, rgP: 0, etaM: .9 },
  // 2026-12-10 見直し：グリップ fr 1.6→1.8、ダウンフォース ClA 2.6→3.2（どちらも推定）。根拠：市販の 911 GT3 RS でも 860 kg（285 km/h）＝ClA 約2.2 と公表されており、
  //  レース用の GT3 はそれより大きいと考えられる。レース用スリックのμは 1.6 より高めと推定（数値の出典は見つからず）。μ を 2.0 にしても岡山は約94 s で、
  //  GT300 の予選（2024年第1戦 1分26秒前後）との差の大半は μ 以外（運転ロボットの損失・速度計画・GT300 専用タイヤ）と考えられる
  // 2026-12-11 公開データで見直し（出典は README「GT3 の値を公開データで見直す」）：
  //  m0 1380→1400 kg（ドライバー込み）：SRO/FIA GT3 BoP 2024 の総重量 1285〜1345 kg（ドライバー抜き）＋ドライバー約75〜80 kg。燃料の量は不明（推定）
  //  ClA 3.2 のまま：下限＝911 GT3 RS（公道用）860 kg@285 km/h→約2.2、上限＝Lamborghini Essenza SCV12 が「GT3 より多い」とする 1200 kg@250 km/h→約4.1。その間（推定）
  //  fr 1.8→1.9：タイヤのμの公表値は見つからず、S耐 2024 第6戦 岡山 ST-X 予選（GT3・共通タイヤ、最速 約1分30秒0）に岡山限界を合わせた逆算値
  //  GT300（1分26秒台）は専用タイヤの競争があり、GT3 の代表にはしない
  // 2026-12-14 夜：fr 1.9→1.668（合わせ込み直し）。1.9 は 12月11日に S耐 ST-X 予選 B ドライバー最速 約 1分29秒97 に合わせた値だが、そのあと運転ロボット・計画の改修
  //  （減速中のシフトダウン、走行抵抗の式、曲がりながらのブレーキ量、曲がりながらの限界の物理での確認）で岡山限界が 約 90.0→86.5 秒に速くなり、離れていた。
  //  1.9 には当時の運転・計画の損失を埋める分が入っていたと考えられる。同じ目標 89.97 秒に合わせ直し：89.96 秒。μ の公表値はないので確かめた値ではない
  // エンジン：約400kW（8000rpm付近）・最大トルク約500N·m の目安。6速シーケンシャル（ギア比・最終減速比は推定）
  // tCut：シフトアップでトルクが切れる時間。レース用のパドル式シーケンシャルは数十ミリ秒とされる（推定 0.05 s、既定は0.25 s）
  ice: { tCut: .05, TQ: [[0, 300], [1500, 380], [2500, 440], [3500, 495], [5000, 505], [6500, 500], [7500, 485], [8500, 440], [9000, 380]],
    gears: [2.9, 2.13, 1.68, 1.39, 1.18, 1.03], final: 3.6, eta: .9, redline: 8800, idle: 1500, disp: 4.0, etaI: .40 },   // disp・etaI：燃料の計算用（2026-12-11、推定。GT3 の代表として 4.0 L 自然吸気）
  lib: {}, pos: [], prof: { ...preProf, H: 1460, wings: [[.955, 320, 1260, 30, .92], [.01, 120, 140, 20, .98]] } };
// Formula E Gen3 相当（EV）：公表 全長5016・全幅1700・全高1023・WB 2970、最低重量840kg（ドライバー込み）、
// 後モーター 300kW（レースモード、予選350kW）、前ユニットは回生専用（250kW）、回生 計600kW、最高速 理論値322km/h、電池 47kWh（出典は README）。
// トレッド・タイヤ・重量配分・重心高・慣性・ダウンフォース・グリップ・ばね・トルクは推定。前輪の駆動（Gen3 Evo の50kW）は入れていない。
const FE3 = {
  n: 'Formula E Gen3 相当（推定値を含む）', s: 'Formula E', paint: 0x1f4fd6,
  veh: { L: 2970, T: 1440, fo: 1100, OL: 5016, Wd: 1700, Ht: 1023, gc: 55, tr: 340, tw: 260, steer: 22, jnc: 30, reb: 40,
    kf: 60, kr: 70, arb: 1200, arbF: .6, rch: 30, mu: 25, Cf: 95000, Cr: 115000, fr: 1.35, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .5, kt: 280, ko: 20, sig: .35, pF: 0, tqF: 0, pR: 300, tqR: 4000, bF: .6, CdA: .75, ClA: 1.6, clF: .45, aClH: .003, aBal: .01, aCdCl: .1, It: 1.0,
    cam0F: -3, cam0R: -2, cgF: -.8, cgR: -.8, toeF: -.05, toeR: .1, bsF: 0, bsR: .05, csF: .02, csR: .02, Ks: 2200, tp: 28, mt: 18,
    adF: .2, adR: .3, Ktw: 60000, gcReq: 35, tireClr: 20, crF: 300, crR: 200, crS: 80, cx1: 500, cx2: 1500, cz1: 60, cz2: 950, cw: 520,
    pt: 'ev', drv: 'auto', vmax: 322, rgG: .25, rgP: 600, etaM: .95 },
  lib: { bat: { L: 700, W: 780, H: 520, m: 284, n: '電池 47kWh（寸法・質量は推定）' }, fedu: { L: 300, W: 420, H: 260, m: 25, n: 'フロント回生ユニット 250kW（駆動なし）' },
    redu: { L: 450, W: 500, H: 300, m: 60, n: 'リアモーター＋減速機 300kW' }, pdu: { L: 280, W: 220, H: 120, m: 6 }, rad: { W: 450, H: 350, m: 6 } },
  pos: [['bat', 1860, 0, 330], ['fedu', 0, 0, 260], ['redu', 2700, 0, 290], ['pdu', 2400, 0, 620], ['rad', 1700, 625, 320], ['lv', 1300, -380, 200]],
  prof: { H: 1023, gh: .6, ws: [2, 2], rw: [2, 2], open: 1,
    top: [[0, 200], [.1, 330], [.25, 470], [.31, 560], [.38, 640], [.44, 820], [.5, 760], [.62, 600], [.78, 480], [.88, 430], [1, 400]],
    belt: [[0, 180], [.22, 360], [.33, 420], [.45, 470], [.62, 430], [.8, 360], [1, 330]],
    bot: [[0, 100], [.05, 70], [.95, 70], [1, 120]],
    wid: [[0, .12], [.1, .22], [.25, .3], [.32, .42], [.4, .76], [.6, .76], [.7, .42], [.82, .3], [1, .34]],
    wings: [[.012, 380, 120, 45, .94], [.95, 300, 900, 130, .52]] },
  target: { m: 840, front: .44, h: 300, Iz: 900 } };


// ---- 2026-12-11 追加：ヴィッツ RS（NCP13）、N-VAN（エンジン・6MT）、N-VAN e:（EV） ----
// ヴィッツ RS（CBA-NCP13、2004年・4AT）：全長3660・全幅1660・全高1485・WB2370・最低地上高120・車重960〜980kg・1NZ-FE 1.5L
//  80kW/6000rpm・141N·m/4200rpm・185/55R15 は公表値（221616.com のカタログ）。トレッド1440/1420 は先代 NCP10 の公表値を流用（推定）。
//  ここでは 5MT 仕様として、ギア比・最終減速比（トヨタの同世代の5MTの値）・トルクカーブの形・重心・慣性・ばね・タイヤ特性・CdA は推定。
const VITZ = {
  n: 'トヨタ ヴィッツ RS NCP13（推定値を含む）', s: 'ヴィッツ', paint: 0x3d6fb4,
  veh: { L: 2370, T: 1430, fo: 760, OL: 3660, Wd: 1660, Ht: 1485, gc: 120, tr: 292, tw: 185, steer: 37, jnc: 50, reb: 80,
    kf: 24, kr: 20, arb: 320, arbF: .72, rch: 70, mu: 32, Cf: 60000, Cr: 62000, fr: 1, m0: 960, x0: 900, h0: 520, Iz0: 1250,
    zeta: .3, kt: 200, ko: 45, sig: .42, pF: 80, tqF: 0, pR: 0, tqR: 0, bF: .72, CdA: .66, crr: .0095, It: .8,
    cam0F: -.5, cam0R: -1, cgF: -1, cgR: -.3, toeF: 0, toeR: .1, bsF: -.2, bsR: .1, csF: .14, csR: .07, Ks: 700, tp: 32, mt: 18,
    adF: .2, adR: .45, Ktw: 12000, gcReq: 110, tireClr: 20, crF: 330, crR: 220, crS: 120, cx1: 400, cx2: 2300, cz1: 260, cz2: 1300, cw: 1380,
    pt: 'ice', drv: 'F', vmax: 180, rgG: .07, rgP: 0, etaM: .9 },
  ice: { TQ: [[0, 95], [1000, 108], [2000, 122], [3000, 132], [4200, 141], [5000, 138], [6000, 127], [6400, 118]],
    gears: [3.545, 1.904, 1.310, 1.031, .815], final: 4.312, eta: .9, redline: 6400, idle: 700, disp: 1.496 },
  lib: {}, pos: [], prof: { ...stdProf, H: 1485 } };
// N-VAN（JJ1、G・6MT・2WD）：全長3395・全幅1475・全高1945・WB2520・トレッド1310・最低地上高155・145/80R12 LT・
//  S07B 658cc 39kW/6800rpm・64N·m/4800rpm・6MT ギア比 3.923/2.318/1.606/1.097/0.829/0.634・最終減速比4.454 は公表値（ホンダ諸元表）。
//  車重950kg（グレードで約930〜1020kg、組み合わせを確認できず推定）、重心・慣性・ばね・タイヤ特性・CdA・トルクカーブの形は推定。荷物なし。
const NVAN = {
  n: 'ホンダ N-VAN 6MT（推定値を含む）', s: 'N-VAN', paint: 0xe9e4d4,
  veh: { L: 2520, T: 1310, fo: 560, OL: 3395, Wd: 1475, Ht: 1945, gc: 155, tr: 268, tw: 145, steer: 38, jnc: 60, reb: 85,
    kf: 25, kr: 30, arb: 380, arbF: .7, rch: 80, mu: 30, Cf: 42000, Cr: 46000, fr: .95, m0: 940, x0: 1010, h0: 650, Iz0: 1300,
    zeta: .32, kt: 170, ko: 45, sig: .4, pF: 39, tqF: 0, pR: 0, tqR: 0, bF: .7, CdA: .9, crr: .014, It: .6,
    cam0F: -.3, cam0R: -.5, cgF: -1, cgR: -.3, toeF: .05, toeR: .1, bsF: -.2, bsR: .1, csF: .15, csR: .08, Ks: 600, tp: 30, mt: 18,
    adF: .15, adR: .4, Ktw: 10000, gcReq: 130, tireClr: 20, crF: 300, crR: 200, crS: 120, cx1: 350, cx2: 2450, cz1: 300, cz2: 1850, cw: 1250,
    pt: 'ice', drv: 'F', vmax: 140, rgG: .07, rgP: 0, etaM: .9, Je: .06, wotThr: .97 },
  ice: { TQ: [[0, 42], [1000, 47], [2000, 53], [3000, 58], [4000, 62], [4800, 64], [6000, 61], [6800, 55], [7300, 49]],
    gears: [3.923, 2.318, 1.606, 1.097, .829, .634], final: 6.307, eta: .93, redline: 7000, idle: 800, disp: .658, etaI: .35, fmepK: .7 },
  lib: {}, pos: [], prof: { ...keiProf, H: 1945 } };
// N-VAN e:（2024）：全長3395・全幅1475・WB2520・トレッド1310/1315・最低地上高165・145/80R13 LT・モーター 47kW・162N·m・
//  最終減速比11.001・電池 82.7Ah×358V（29.6kWh）・WLTC 127Wh/km は公表値（ホンダ諸元表）。全高1950、車重1130kg（グレードで1060〜1140kg、
//  組み合わせを確認できず推定）。重心・慣性・ばね・タイヤ特性・CdA・回生・部品の寸法と配置は推定（サクラの配置を流用したサンプル）。
const NVANE = {
  n: 'ホンダ N-VAN e:（推定値を含む）', s: 'N-VAN e:', paint: 0xcfd9c8,
  veh: { L: 2520, T: 1312, fo: 560, OL: 3395, Wd: 1475, Ht: 1950, gc: 165, tr: 281, tw: 145, steer: 38, jnc: 70, reb: 85,
    kf: 26, kr: 32, arb: 400, arbF: .68, rch: 80, mu: 30, Cf: 44000, Cr: 48000, fr: .95, m0: 0, x0: 0, h0: 0, Iz0: 0,
    zeta: .32, kt: 170, ko: 45, sig: .4, pF: 47, tqF: 1604, pR: 0, tqR: 0, bF: .68, CdA: .9, crr: .014, It: .6,
    cam0F: -.3, cam0R: -.5, cgF: -1, cgR: -.3, toeF: .05, toeR: .1, bsF: -.2, bsR: .1, csF: .15, csR: .08, Ks: 620, tp: 30, mt: 18,
    adF: .15, adR: .4, Ktw: 10000, gcReq: 130, tireClr: 20, crF: 300, crR: 200, crS: 120, cx1: 350, cx2: 2450, cz1: 300, cz2: 1850, cw: 1250,
    pt: 'ev', drv: 'auto', vmax: 130, rgG: .12, rgP: 40, etaM: .9 },
  lib: { bat: { L: 1700, W: 1150, H: 140, m: 250, n: 'バッテリーパック 29.6kWh（寸法・質量は推定）' }, fedu: { L: 400, W: 600, H: 330, m: 55 }, obc: { L: 330, W: 250, H: 100, m: 9, n: 'OBC 6kW' }, rad: { W: 620, H: 400, m: 8 } },
  pos: [['bat', 1300, 0, 215], ['fedu', 0, 0, 320], ['obc', 2600, 300, 460], ['dcdc', -290, -200, 590], ['pdu', 80, 0, 610], ['comp', -290, 300, 610], ['chil', -40, -330, 710], ['rad', -475, 0, 420], ['lv', 2650, -380, 440], ['inlet', -560, 0, 600]],
  prof: { ...keiProf, H: 1950 },
  target: { m: 1130, front: .56, h: 620, Iz: 1450 } };

// ---- 2026-12-12 追加：フェラーリ F2004（2004年 F1） ----
// 公表値：全長4545・全幅1796・全高959・WB3050・トレッド1470/1405（f1technical.net）、最低重量605kg（水・オイル・ドライバー込み、ferrari.com）、
//  エンジン 053 型 3.0L V10 自然吸気・636kW（865hp）/18300rpm（決勝仕様、ferrari.com）、7速シーケンシャル＋LSD、13インチ ブリヂストン（溝付き）。
// 推定（出典なし・私の見積もり）：重心・慣性・ばね・タイヤ特性（fr）・ダウンフォース ClA 4.4・CdA 1.35（2004年末の揚力係数 Cl 約3.2［Autosport］×前面投影面積 約1.4m²［推定］、
//  揚抗比 約3.3［推定］）、トルクカーブの形、ギア比（7速 19000rpm で約330km/h に合わせた）、積んでいる燃料の量（下の m0・fuelL0 の説明）。
const F2004 = {
  n: 'フェラーリ F2004（推定値を含む）', s: 'F2004', paint: 0xd40000,
  veh: { L: 3050, T: 1438, fo: 1000, OL: 4545, Wd: 1796, Ht: 959, gc: 45, tr: 330, tw: 340, steer: 20, jnc: 25, reb: 35,
    kf: 220, kr: 200, arb: 3000, arbF: .6, rch: 30, mu: 25, Cf: 120000, Cr: 150000, fr: 2.014, m0: 625, x0: 1640, h0: 270, Iz0: 750,
    zeta: .5, kt: 300, ko: 20, sig: .3, pF: 0, tqF: 0, pR: 0, tqR: 0, bF: .56, CdA: 1.35, crr: .012, ClA: 4.4, clF: .47, aClH: .004, aBal: .015, aCdCl: .12, It: .6,
    /* clF .47（2026-12-14、推定）：前のダウンフォース配分を .44 から 3 ポイント前へ。モンツァのパラボリカで前タイヤが先に滑って外へ 3〜4m ふくらみ、計画 173km/h に対して 154km/h だったのが 167km/h に。鈴鹿のラップはほぼ同じ（92.66→92.73 秒）なのでグリップ fr は合わせ直していない。.48 より前にすると鈴鹿・モンツァとも遅くなる。旧値 .44 */
    cam0F: -3.5, cam0R: -1.5, cgF: -.5, cgR: -.5, toeF: -.05, toeR: .1, bsF: 0, bsR: .05, csF: .02, csR: .02, Ks: 2400, tp: 25, mt: 16,
    adF: .2, adR: .3, Ktw: 60000, gcReq: 35, tireClr: 20, crF: 300, crR: 200, crS: 80, cx1: 500, cx2: 1500, cz1: 60, cz2: 900, cw: 520,
    pt: 'ice', drv: 'R', lsdR: 'clutch', vmax: 340, rgG: .2, rgP: 0, etaM: .9, fuelL0: 27 },
  // m0 625 kg・fuelL0 27 L：605 kg＋燃料 20 kg（決勝の速いラップのときの量として推定。実際の量は不明、5〜45 kg くらいと見ている）。予選（決勝スタート分）は燃料 約40 kg（推定）＝ m0 645・fuelL0 54
  // 2026-12-14 夜：fr 2.135→2.014（合わせ込み）。曲がりながらの加速・減速の限界を物理で確かめるようにしたら（combocal.js）鈴鹿 92.26→91.70 秒と速くなったので、鈴鹿 92.73 秒に合わせ直した：92.70 秒。物理の見積もり 約 2.0 より 1% ほど高い。モンツァ 85.65・岡山 69.06・ヘアピン 60 km/h
  // 2026-12-14 案2：capT .8 は外した（曲がりながらのブレーキ量は run.js で限界線図から出す。鈴鹿 92.745・ヘアピン 61・モンツァ 85.644。fr は合わせ直していない）
  // 以下は外す前の記録。fr 2.135・capT .8（2026-12-14 夕方 2回目：ブレーキしながら曲がるときの摩擦円を 0.8 倍にしたら鈴鹿ヘアピン 60→64km/h・鈴鹿限界 92.74→92.64 秒になったので合わせ直し：92.71 秒、物理の見積もり 2.0 より 7% 高い。capT を消せば従来の運転） // fr 2.145（2026-12-14 夕方、ブレーキ中のシフトダウン veh.dsBrk が既定オンになり鈴鹿限界が 92.73→92.63 秒に縮んだので 2.155 から合わせ直し：92.74 秒、物理からの見積もり 2.0 より 7% 高い）。以下は前の値 2.155 のときの記録 // fr 2.155：2004年 鈴鹿 決勝の最速ラップ 1分32秒730（バリチェロ、formula1.com）に鈴鹿限界（courses/suzuka_tum.json の suzuka_tum_lim）を合わせた逆算値（2026-12-12、ggv.js の低速の横の限界の補正を直して 2.49→2.453、ラインの端の余裕を車幅と縁石に合わせて 2.453→2.415、2026-12-14 曲がりの山を低くするライン（track.js の lineP 3）とコーナーの中の前方注視距離（run.js の ldR）で 2.415→2.155、物理からの見積もり 2.0 より 8% 高い。鈴鹿限界 92.66 秒：グリップを少し変えるとラップが 0.1 秒ほど飛ぶので、これ以上は合わせていない）。物理的な見積もりは 2.0 前後（推定）で、
  //  差の大半は μ 以外（シムの運転・ライン・標高なし）と考えられる（GT3 の fr 1.9 と同じ扱い）。ClA だけで合わせると 9 前後が要り、ありえない値になる
  // tCut 0.03 s（推定。2004年のパドルシフトは数十ミリ秒以下と言われる）。idle は推定。fmepK 0.17：Heywood の摩擦の式は 19000rpm で約20bar と大きすぎるため、約3.4bar（摩擦 約150kW）に下げた（推定）
  ice: { tCut: .03, TQ: [[0, 150], [6000, 220], [10000, 285], [13000, 320], [15500, 345], [17000, 346], [18300, 332], [19000, 312], [19400, 280]],
    gears: [5.69, 4.72, 3.90, 3.23, 2.67, 2.21, 1.82], final: 3.9, eta: .92, redline: 19000, idle: 4000, disp: 2.997, etaI: .38, fmepK: .17 },
  lib: {}, pos: [], prof: { ...FE3.prof, H: 959 } };
export const PRESETS = { ...P0, gr86: GR86, m3: M3, sakura: SAKURA, m3awd: M3AWD, atto3: ATTO3, i5n: IONIQ5N, gt3: GT3, fe3: FE3, vitz: VITZ, nvan: NVAN, nvane: NVANE, f2004: F2004 };
// 変速機の区分（2026-12-12、trans.js）：veh.trans と、実車の別の変速機（ice.alt）。走りの計算は setTrans で入れ替えたときだけ変わる
//  GR86 6AT：トヨタ公式の主要諸元（2023年9月、gr86_spec_202309.pdf）の変速比・最終減速比［出典］。ストール回転 2400 rpm［推定］。車重は 6MT より 20 kg 重いが入れていない
//  ヴィッツ RS（NCP13）4AT：カタログに 4AT（Super ECT）があることは確認。変速比は見つからず、同じ形式の 4速AT（U340E 系）の代表値で仮置き［推定］
//  N-VAN CVT：ホンダ公式の主要諸元（自然吸気の CVT の変速比 3.677〜0.753）［出典］。最終減速比 5.176 は2つの公表値のどちらが CVT 用か確かめられず［推定］
//  GT3・F2004 はシーケンシャル（ドグ）。DCT は同じギア比での仮の組み合わせ
Object.assign(GR86.veh, { trans: 'mt' }); GR86.ice.alt = { at: { gears: [3.538, 2.060, 1.404, 1.000, .713, .582], final: 3.909, eta: .86, stall: 2400, src: 'トヨタ公式 主要諸元（2023年9月）' } };
Object.assign(GT3.veh, { trans: 'seq' }); Object.assign(F2004.veh, { trans: 'seq' });
Object.assign(VITZ.veh, { trans: 'mt' });   // ヴィッツ RS（NCP13）は 5MT。推定の 4AT（ice.alt.at）は 2026-12-12 に外した（ユーザーの車が MT）
Object.assign(NVAN.veh, { trans: 'mt' }); NVAN.ice.alt = { cvt: { gears: [3.677, .753], final: 5.176, eta: .88, stall: 2700, est: true, src: 'ホンダ公式 主要諸元（変速比）、最終減速比は推定' } };
// 切替メニューの短い名前
Object.assign(PRESETS.kei, { s: '軽' }); Object.assign(PRESETS.std, { s: '普通' }); Object.assign(PRESETS.pre, { s: 'プレミアム' });
Object.assign(GR86, { s: 'GR86' }); Object.assign(M3, { s: 'Model 3' });
// 既存の3車格は EV。回生と最高速の既定値だけ足す（推定）
Object.assign(PRESETS.kei.veh, { pt: 'ev', vmax: 135, rgG: .12, rgP: 30 });
Object.assign(PRESETS.std.veh, { pt: 'ev', vmax: 170, rgG: .14, rgP: 70 });
Object.assign(PRESETS.pre.veh, { pt: 'ev', vmax: 240, rgG: .15, rgP: 150 });

let uid = 0;
export const nid = () => 'c' + Date.now().toString(36) + (uid++);
export function mk(k, x, y, z, cls) {
  const p = { ...LIB.find(l => l.k === k), ...(PRESETS[cls]?.lib?.[k] || {}) };
  return { id: nid(), name: p.n, cat: p.cat, hv: !!p.hv, L: p.L, W: p.W, H: p.H, m: p.m, clr: p.clr, x, y, z, rx: 0, ry: 0, rz: 0, vis: true };
}
// 電池の公称電圧 V（C2、2026-12-10）。サクラ 350 V（日産の諸元表）、ATTO 3 403 V（ev-database）、IONIQ 5 N 697 V（batterydesign.net）。
//  Model 3 の 350 V と Formula E の 800 V は推定（未確認）。ほかの車種は 360 V
export const VNOM = { nvane: 358, sakura: 350, m3: 350, m3awd: 350, atto3: 403, i5n: 697, fe3: 800 };
export function defaults(cls = 'std') {
  const P = PRESETS[cls];
  const S = { cls, veh: { ...DEF_VEH, ...P.veh }, comps: P.pos.map(p => mk(...p, cls)) };
  if (S.veh.vnom == null && VNOM[cls]) S.veh.vnom = VNOM[cls];
  if (P.ice) S.ice = JSON.parse(JSON.stringify(P.ice));
  if (P.target) calibrateBase(S, P.target);
  return S;
}
// 古い保存データに新しい項目を補う
export function normalize(S) {
  S.veh = { ...DEF_VEH, ...S.veh };
  if (!PRESETS[S.cls]) S.cls = 'std';
  if (S.veh.vnom == null && VNOM[S.cls]) S.veh.vnom = VNOM[S.cls];
  if (S.veh.pt === 'ice' && !S.ice) S.ice = JSON.parse(JSON.stringify((PRESETS[S.cls].ice || PRESETS.gr86.ice)));
  return S;
}
// 総質量・前後配分・重心高・ヨー慣性の目標から、ベース車体（m0, x0, h0, Iz0）を逆算する
export function calibrateBase(S, t) {
  const v = S.veh, cs = S.comps.filter(c => c.vis);
  const mc = cs.reduce((s, c) => s + c.m, 0), m0 = t.m - mc;
  const xc = t.m * (1 - t.front) * v.L, hc = t.m * t.h;
  v.m0 = Math.round(m0);
  v.x0 = Math.round((xc - cs.reduce((s, c) => s + c.m * c.x, 0)) / m0);
  v.h0 = Math.round((hc - cs.reduce((s, c) => s + c.m * c.z, 0)) / m0);
  // ヨー慣性：部品の寄与を引いた残り
  const xg = (1 - t.front) * v.L / 1000;
  let Ic = 0; for (const c of cs) { const dx = c.x / 1000 - xg, dy = c.y / 1000; Ic += c.m * ((c.L / 1000) ** 2 + (c.W / 1000) ** 2) / 12 + c.m * (dx * dx + dy * dy); }
  v.Iz0 = Math.round(Math.max(t.Iz - Ic - m0 * (v.x0 / 1000 - xg) ** 2, 300));
  return S;
}
// 駆動方式：auto のときは表示中の駆動ユニットの位置で決める（前後どちらにも無ければ後輪）
export function driveAxles(S) {
  const v = S.veh;
  if (v.drv === 'F') return [1, 0];
  if (v.drv === 'R') return [0, 1];
  if (v.drv === 'AWD') return [1, 1];
  if (v.pt === 'ice') return [0, 1];   // エンジン車で auto のときは後輪
  const edu = S.comps.filter(c => c.vis && c.cat === 'edu');
  const f = edu.some(c => c.x < v.L / 2) ? 1 : 0, r = edu.some(c => c.x >= v.L / 2) ? 1 : 0;
  return f || r ? [f, r] : [0, 0];
}
