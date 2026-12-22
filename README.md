# car_sim

EVレイアウト×実コース走行シム（evsim）の正のコード。本体は `evsim/`、詳しい説明は `evsim/README.md`。

起動：`python -m http.server 8766 --directory evsim`

## フォルダ
- `evsim/`：シミュレーター本体
- `research/`：照合の相手に使う Python の車両モデル（vdyn、14自由度）
- `inverter/`：インバーターの損失・熱・寿命の計算（evinv）
- `lecture/`：教材「クルマの動き講座」と比較シミュレータ.1

`research`・`inverter`・`lecture` は旧リポジトリ `cars`（非公開）から移したもの。PDF・出力結果・当時の履歴はここには入れていない。

## 変更のルール
- `main` を直接書き換えず、変更案（プルリクエスト）で入れる（`HANDOFF.md` と `handoff/` だけは例外）。
- 新機能は `S.veh` の設定で切り替え、`'off'` で前の動きに戻せるようにする。
- 変更ごとに `node tools/refcheck.mjs`（`evsim/` で実行）を通し、結果を変更案に書く（基準 20/20）。
- 合わせ込みに使ったデータで検証しない。
- 日付・担当・理由を `CHANGELOG.md` に書く。

## 担当と引き継ぎ
作業の前に [HANDOFF.md](HANDOFF.md) を読む。今の状態、担当、定期タスク、連絡欄はすべてそこにある。
