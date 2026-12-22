# evinv — EV インバーターの損失・熱解析ツール（車両シミュレータ連携）

車両シミュレータの走行データを入力にして、トラクションインバーターの次の量を時系列で計算します。

- 素子損失（導通とスイッチング）
- 接合温度 Tj（周期平均と、電気角1周期の中のピーク）
- パワーサイクル寿命の消費

データの流れは次のとおりです。

```
ブラウザ版シミュレータ ──CSV──▶ 車両→モーター ──▶ IPMSM dq（MTPA/弱め界磁）
  (index.html)                 トルク・回転数       相電流・変調率・力率
                                                        │
                    寿命消費 ◀── Tj 履歴 ◀── Foster 熱回路 ⇄ 素子損失（72点/電気角周期、Tj 依存）
           （レインフロー＋Bayerer）        （周期内リップル: Zth(jω)）
```

> **注意：** `data/` のパラメータは、すべて**代表値・推定値**です。実在の車両・モーター・素子・冷却器の値ではありません。手法のデモ用なので、設計判断に使う場合は実データに差し替えてください。

## できること

| 機能 | 内容 |
|---|---|
| 走行データ連携 | ブラウザ版の任意の走行を `t, v, wheel_force (, grade, elevation …)` の CSV に書き出して入力にできます。CAN ログや規格モードも同じ形式なら読み込めます。合成条件として坂道停止保持（`hill_hold`）も用意しています。 |
| モーター動作点 | IPMSM の dq モデルです。i<sub>d</sub> を探索し、電圧制限（0.95·V<sub>dc</sub>/√3）と電流制限の中で電流が最小になる点を選びます（MTPA／弱め界磁）。電池の OCV(SOC) と内部抵抗による電圧降下も入ります。 |
| 素子損失 | 電気角1周期を72点に分けて、瞬時電流とデューティから計算します。SiC MOSFET は同期整流とデッドタイム中のボディダイオード、IGBT はダイオードを別チップとして扱います。E<sub>sw</sub> は I^k<sub>i</sub>·V^k<sub>v</sub>·(1+tc·ΔT) でスケーリングします。 |
| 熱 | Foster 網（接合–ケースはチップごと、ケース–冷却水は共通）を厳密な指数解で時間発展させます。電熱連成として、損失は1ステップ前の Tj で計算します。 |
| 周期内リップル | 損失波形の高調波 × Z<sub>th</sub>(jω) で、電気角周期の中の Tj ピークを出します。0.05 Hz 未満は準静的に扱い、最悪位相の値を使います。0 rpm の停止保持も扱えます。 |
| 寿命 | レインフロー法（ASTM E1049）、Bayerer（CIPS 2008）式、マイナー則で、1走行あたりの寿命消費を出します（**相対比較用**）。 |
| 設計スイープ | f<sub>sw</sub>、冷却水温度、素子（SiC ↔ IGBT）、電池などを振れます。 |
| 出力 | 時系列（dict / CSV）、`summary.json`、図、HTML/PDF レポート |

## 家の PC で使う（無料ツールだけ）

`pip install -e ".[all]"` でコマンド `evinv` が入ります。手順の詳細は `docs/setup_home.html`（PDF：`out/setup_home.pdf`）にあります。

```bash
evinv check                                   # 環境の確認（Python パッケージ・無料の外部ツール）
evinv init myinv                              # 設計ファイル design.yaml のひな形
evinv run myinv/design.yaml --open            # 案の比較 → report.html・summary.csv・時系列 CSV
evinv sweep myinv/design.yaml --set f_sw=5000,10000,20000
evinv import mdf log.mf4 --map v=VehicleSpeed:km/h --map motor_torque=EM_Tq -o run1.csv   # CAN ログ・CSV・.mat・vdyn
evinv web                                     # ブラウザの寿命シミュレータ・設計入力ガイド
```

## 使い方

```bash
cd inverter
python examples/sample_report.py              # 全ミッション × SiC/IGBT、スイープ、図、summary.json、report.html（約2分）
bash tools/build_pdf.sh                       # 本編＋付録 A（設計入力ガイドのまとめ）を out/sample_report.pdf に結合
python -m pytest tests -q                     # 解析解・整合性のテスト
node tools/export_missions.js                 # ブラウザ版から走行 CSV を書き出し直す（Playwright）
```

Python から使う場合は、次のように書きます。

```python
from evinv import Design, run, summarise, load_csv, smooth
d = Design(device='sic_mosfet_representative.json', f_sw=10e3, coolant_temp=65)
m = smooth(load_csv('missions/okayama_lap_model3.csv'), 0.2)
r = run(d, m)                 # r['Tj_s'], r['Tj_s_peak'], r['P_inv'], r['I'], r['M'] ...
print(summarise(r, d))        # 効率・損失[Wh]・Tj最高・寿命消費 など
```

## 設計入力ガイド（`docs/design_guide.html`）

計算に入れる設計情報を、**概算設計 → ベース設計（A サンプル）→ 試作設計（B サンプル）→ 量産設計（C サンプル〜SOP）** の 4 段階に分けて整理したブラウザ用ページです（9 分類・39 項目）。

| 表示 | 内容 |
|---|---|
| フェーズ別リスト | フェーズを選ぶと、そのフェーズで必須・推奨の項目と、用意する情報のレベルを表示します。入手済みのチェックはブラウザに保存されます。 |
| 比較マトリクス | 項目 × フェーズの一覧と、evinv での対応状況です。 |
| 計算ロジック・数式 | STEP 1–10 の計算の流れ、数式、前提、フェーズごとのモデルの高度化、今後追加する式をまとめています。 |
| まとめ | フェーズの概要、分類ごとの情報レベル、項目ごとの必要度です。`#pdf` 表示を PDF の付録 A に使っています。 |

ファイル単体でもブラウザで開けます（数式の表示に KaTeX を CDN から読み込みます）。

## 生涯の使われ方での試算（`examples/lifetime_report.py`）

限界走行ではなく、ふつうの使われ方を 15 年分積み上げた簡易試算です（約 2.5 分）。結果は `out/lifetime_report.pdf` に出ます。

- **距離で数える状況：**市街地・郊外・高速（WLTC クラス 3b の各フェーズ、`data/wltc_class3b.csv`）、山道（合成パターン）。
- **回数で数えるイベント：**合流・追い越し、坂道発進、全開加速、サーキット周回。
- **季節：**冷却水温度 30・45・60°C を重み付けします。
- **ユーザー：**平均的・多走行・走り好きの 3 タイプで、損失エネルギー、Tj の滞在時間、寿命消費の内訳を比べます。
- **前提：**使われ方の割合・回数は仮定です。`USERS` と `SITS` を書き換えて使ってください。
- **速度パターンからの計算：**`evinv/cycles.py` で、速度パターンから駆動力を計算します（走行抵抗＋回生上限。超えた分は摩擦ブレーキ）。

## ブラウザ版の寿命シミュレータ（`docs/lifetime_explorer.html`）

生涯の試算を、ブラウザの中で全パラメータを動かして計算し直せるページです（11 分類・約 100 個）。

- **計算エンジン：**`docs/lt_engine.js` は evinv を JavaScript に移植したもので、Web Worker で動きます。基準設定では Python 版と一致することを確認しています（損失 0.7% 以内、Tj 0.1 K 以内、寿命消費 0.01% 以内）。
- **並び順：**パラメータは分類ごとにまとめ、分類の中では「少し動かしたときに結果がどれだけ変わるか（感度）」の順に並べています。並べ替えの基準は、寿命消費・損失・Tj ピークのどれか、素子は SiC・IGBT のどちらかを選べます。上位 4 個だけを表示し、残りは折りたたみます。
- **グラフ（6 つのタブ）：**
  - 効きの強さ（全パラメータのトルネード図。棒を押すとそのスライダーへ移動）
  - 成立範囲マップ（任意の 2 パラメータを振ったヒートマップ）
  - 走行の再生（車速・トルク・電流・損失・Tj のアニメーション）
  - 動作点マップ（効率マップに状況ごとの動作点を重ねる）
  - 熱の階段（冷却水→ケース→チップ→周期内の上振れの積み上げ）
  - 寿命消費の累積（年ごとの積み上がりを基準と比較）
- **データの作り直し：**`node tools/build_lifetime_web.js` で `docs/lt_data.json` を作り直します。中身は入力データ、Python との突き合わせ、感度で、約 10 分かかります。
- **ローカルで開くとき：**Web Worker と JSON の読み込みがあるので、`file://` ではなく HTTP で配信してください（例：`docs` で `python -m http.server`）。

## 同梱の走行データ（`missions/`、ブラウザ版の Model 3 相当）

| ファイル | 内容 |
|---|---|
| `okayama_lap_model3.csv` | 岡山国際サーキット1周（お手本の走り、147 s） |
| `okayama_lap_limit_model3.csv` | 同じコースを摩擦円ギリギリで1周（143 s） |
| `kuragari_attack_model3.csv` | 暗峠を本気で登る（停止から峠まで、164 s） |
| `kuragari_normal_model3.csv` | 暗峠をふつうのペースで登る（30 km/h、400 s） |
| `launch_0_100_model3.csv` | 0→100 km/h 全開加速（10 s） |

ブラウザ版の速度保持制御は、駆動と回生を数十 ms ごとに切り替えることがあります。そのため `smooth(m, 0.2)`（0.2 s の一次遅れ）をかけてから使います。

## 実データへの差し替え

| 対象 | ファイル | 入れるもの |
|---|---|---|
| SiC MOSFET | `data/sic_mosfet_representative.json` | R<sub>ds(on)</sub>(T<sub>j</sub>) 表、V<sub>sd</sub>、デッドタイム、E<sub>on</sub>/E<sub>off</sub>/E<sub>rr</sub> の基準点と指数、Z<sub>th(j-c)</sub>・Z<sub>th(c-w)</sub> の Foster 係数 |
| IGBT | `data/igbt_representative.json` | V<sub>ce0</sub>・r<sub>ce</sub>・V<sub>f0</sub>・r<sub>d</sub>(T<sub>j</sub>)、E<sub>sw</sub>、IGBT とダイオード別の Z<sub>th</sub> |
| モーター | `data/motor_ipm_estimated.json` | 極対数、ψ<sub>m</sub>、L<sub>d</sub>、L<sub>q</sub>、R<sub>s</sub>、電流上限、鉄損係数 |
| 車両・電池 | `data/vehicle_model3_estimated.json` | 質量、タイヤ半径、減速比・効率、OCV–SOC、内部抵抗、容量 |

## 制限（現時点）

- **変調：**連続 PWM の正弦波デューティ近似です（M>1 はクリップ）。SVPWM の零ベクトル配分、DPWM、過変調は未実装です。
- **熱：**相どうし・チップどうしの熱干渉、冷却水の流量・温度上昇、並列チップのばらつきは入っていません。
- **モーター：**線形インダクタンスなので、磁気飽和・交差結合は入っていません。PWM 高調波によるモーター損失も未計算です。
- **寿命：**Bayerer 式は Si IGBT モジュールの係数です。SiC や焼結実装に使う場合は、自社のパワーサイクル試験の結果で係数を合わせ直してください。

## 今後の拡張案

- 変調方式：DPWM・SVPWM、低速域で f<sub>sw</sub> を下げる制御
- 電圧系：800 V 系（1200 V 素子）
- 冷却器モデル：並列チップ、ピンフィン・流量・圧損
- モーター：FEA マップの読み込み、PWM 高調波損失
- キャリブレーション：実測値で係数を自動で合わせる
- 他ツールとの連携：研究用の 14 自由度車両モデル `research/vdyn` とつなぐ、PLECS などへ動作点を書き出す
