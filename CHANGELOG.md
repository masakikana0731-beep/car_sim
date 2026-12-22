# 変更履歴

## 2026-12-22（プロジェクト）旧リポジトリ cars を統合
- `research`・`inverter`・`lecture` を追加。PDFと出力結果（inverter/out、research/out、docs）は入れていない。
- セットアップの取得先を car_sim に変更（Windows での実行は未確認）。
- テスト：research 12件合格、inverter 19件合格・1件省略。
## 2026-12-22（プロジェクト）Duet版（12月15日）を合流
- 計算側の js と画面モード（modes.js・modes.css）を Duet 版に。描画側はプロジェクト版のまま。
- 追加車種：N-VAN・N-VAN e:・ヴィッツ・F2004（車体は近い形で代用）。
- refcheck 20/20。岡山限界：GT3 90.46→89.96、Model 3 AWD 115.82→113.01、サクラ 146.32→141.94、GR86 121.00→116.64 秒。
- 未収録：Duet 側の12月16〜22日の修理、tools/auto、courses。
## 2026-12-22（プロジェクト）Duet版（12月22日）を合流
- 計算側の js・画面モード・tools（auto・phonefit・python ほか）・courses を Duet 版に。描画側はプロジェクト版のまま。
- 計算側の js は Duet の 12月22日 zip と同一（違いは mobile.js と、プロジェクト側だけの carbody・look・scenery・movie）。
- Duet 側のこれまでの履歴は `evsim/CHANGELOG_duet.md`。
- 追加車種：N-VAN・N-VAN e:・ヴィッツ・F2004（車体は近い形で代用、専用の形は未作成）。
- refcheck 20/20。全15車種で岡山限界と暗峠全開を完走。
- 既知：F2004 は暗峠全開で最大 6.2 m はみ出す（FE 1.9 m、GT3 1.1 m）。
- 入れていないもの：Duet 側のバックアップ、検討用の資料とページ、旧結果。

## 2026-12-22（プロジェクト）
- 最初の登録。プロジェクト側の12月22日版（11車種、車体・風景・動画）。
