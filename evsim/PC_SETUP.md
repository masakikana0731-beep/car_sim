# PC への入れ方（car_sim_full）

元の `C:\Users\<ユーザー名>\claude\CAR_SIM\evsim` は消さずに、**隣に別のフォルダで置く**のがおすすめです（あとで削るとき比べられるように）。

## 1. コピー

共有フォルダの `car_sim_full/evsim` を、PC の次の場所にまるごとコピーします。

```
C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full
```

元に戻したいときは `car_sim_full/orig_snapshot` が元の版です。

## 2. 画面で使う

元と同じ起動のしかたです（ポートを変えると元の版と並べて開けます）。

```bat
cd C:\Users\<ユーザー名>\claude\CAR_SIM
python -m http.server 8767 --directory evsim_full
```

ブラウザで http://localhost:8767 を開きます。

- 車種にヴィッツ（NCP13）・N-VAN・N-VAN e: が増えています
- 「走行・コース」の「コース・走り方」の下に「コースを読み込む」ボタンがあります（3. で作ったファイルを選ぶ）
- 保存先（localStorage）は元の版と同じキーです。ポートが違えば別々に保存されます
- 最初は「かんたん＋3モード」の画面で開きます。ほかの形（3ステップ・3モード・元の画面）には、右上の「⋯」→「画面の形を変える」で変えられます。計算はどれも同じです

## 3. コースを取る（鈴鹿・セントラル・峠6本）

Node.js 22 以上が要ります（`node -v` で確認）。地図（OpenStreetMap）と標高（国土地理院）をネットから取ります。

```bat
cd C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full
node tools/fetch_course.mjs --list        :: 登録してあるコースの一覧
node tools/fetch_course.mjs --all         :: 全部取る（1本あたり数十秒〜数分。標高を1点ずつ聞くため）
node tools/fetch_course.mjs suzuka        :: 1本だけ
```

- できるもの：`courses\<名前>.json`（シムが読む形）と `courses\<名前>.svg`（形の確認用。ブラウザで開く）
- 長さが公表の長さと 5% 以上違うと警告が出ます。そのときは svg で形を見て、`courses/sources.json` の範囲や道の名前を直してください（やり方は `courses/FORMAT.md`）
- 取った結果は `courses\.cache` に残るので、2回目からは速いです（`--refresh` で取り直し）
- 十三峠は道の名前が地図で分かれているので、うまく取れないかもしれません

## 4. Python から使う

```bat
cd C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full\tools\python
python example_sweep.py
```

- `evsim.py` を自分のスクリプトと同じフォルダに置くか、`sys.path` に足して `import evsim`
- 書き方は `tools/SCHEMA.md`。pandas があれば表で返ります
- 取ったコースを使うときは `evsim.run(runs, course_files=["../../courses/suzuka.json"])`
- 実走の記録に合わせる・合わせた値をシムや画面に戻す：`tools/python/PC_PYTHON.md`

重い計算（14自由度の1周・最短ラップ・電池と冷却）を PC で行い、同じ画面で見るには [pc/README.md](pc/README.md)。

## 5. 解析の道具（コマンド）

```bat
cd C:\Users\<ユーザー名>\claude\CAR_SIM\evsim_full
node tools/analyze.mjs energy gr86 oka_lim
node tools/analyze.mjs fit m3 oka_lim 自分の記録.csv
```

RaceChrono の CSV（エクスポートの「CSV v3」など）、GPX、一般的なスマホの記録アプリの CSV が読めます。

## 6. 動作確認

```bat
node tools/refcheck.mjs --quick
```

「合格 16／16」のように出れば、実車のタイムとの照合が通っています（全部なら `--quick` なし、数分）。
