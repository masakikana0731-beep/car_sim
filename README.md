# car_sim

EVレイアウト×実コース走行シム（evsim）の正のコード。本体は `evsim/`、詳しい説明は `evsim/README.md`。

起動：`python -m http.server 8766 --directory evsim`

## 変更のルール
- `main` を直接書き換えず、変更案（プルリクエスト）で入れる。
- 新機能は `S.veh` の設定で切り替え、`'off'` で前の動きに戻せるようにする。
- 変更ごとに `node tools/refcheck.mjs`（`evsim/` で実行）を通し、結果を変更案に書く（基準 20/20）。
- 合わせ込みに使ったデータで検証しない。
- 日付・担当・理由を `CHANGELOG.md` に書く。

## 担当
- Claude Duet「くるま」：計算側の変更案、定期の照合、公開データ調べ
- car_sim プロジェクト：合流、描画・動画・画面、PCと公開ページへの反映
