# 使わせてもらっているデータと音

- 地図の形（岡山国際サーキット、暗峠）：© OpenStreetMap contributors、ODbL 1.0（https://www.openstreetmap.org/copyright）
- 標高・道幅区分・空中写真からの道幅：国土地理院（標高API、地理院タイル）
- EPA の走行モード（UDDS、HWFET、US06）：NREL FASTSim 2.1.2、BSD-3-Clause（https://pypi.org/project/fastsim/）
- WLTC クラス3b の車速：UN GTR No.15。数値は wltp パッケージ（JRC、EUPL）の表から転記
- エンジン音（`lecture/`）：WWS VolkswagenBeetle8211engine.ogg、Work With Sounds / Technical Museum of Slovenia、CC BY 4.0（加工あり。詳しくは `lecture/README.md`）
- 車体の形の作成：Blender（pip の `bpy`）、GPL-3.0-or-later。作るときだけ使い、アプリには含めていない
- 3D 表示：three.js、MIT（CDN から読み込み）

## コースデータ（`evsim/courses/`、2026-12-24）

各ファイルの `license`・`source` に、そのコースの分を書いてある。

- **サーキットの形**：© OpenStreetMap contributors、**ODbL 1.0**（https://www.openstreetmap.org/copyright 、条文 https://opendatacommons.org/licenses/odbl/1-0/ ）。Open Racetrack DB（https://github.com/markthebault/open-racetrack-db 、コミット 2ca6e88）にまとめられた OSM の線を、10 m おきに取り直した。サーキットのファイルは OSM から作ったデータベースなので、**配るときも ODbL 1.0 のまま、この出典を付ける**
- **一部のサーキットのスタート位置**：Raceline（https://github.com/aisaacs/raceline 、ODbL 1.0）
- **日本の標高（サーキット・峠）、峠の道の形と幅員区分**：国土地理院の数値標高モデル（基盤地図情報）と、ベクトルタイル提供実験の道路中心線を加工して作成。国土地理院コンテンツ利用規約（https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html ）
- **海外のサーキットの標高**：Mapzen Terrain Tiles（https://github.com/tilezen/joerd/blob/master/docs/attribution.md ）。元のデータの表記：
  - Global elevation data courtesy of the U.S. Geological Survey and NOAA.
  - Produced using Copernicus data and information funded by the European Union, EU-DEM layers.
  - © Environment Agency copyright and/or database right 2015. All rights reserved.
  - ArcticDEM: DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736.
  - Contains information licensed under the Open Government Licence, Canada.
  - Copyright 2011 Crown copyright © Land Information New Zealand and the New Zealand Government. All rights reserved.
  - © offene Daten Österreichs, Digitales Geländemodell Österreich.
  - © Commonwealth of Australia, Geoscience Australia 2017.
  - Regione Emilia-Romagna, DTM 0.5m RER 2023-24, CC BY 4.0
- **9つのサーキットの平均の道幅**：Open Racetrack DB の値のうち、元の航空写真が自由に使えるもの（パブリックドメイン、CC BY 4.0、Etalab 2.0）だけ。写真のライセンスは各ファイルの `widthNote`
- 公表の長さ（`lenRef`）は数字1つずつの引用で、出典は `lenRefSrc`

入れていないもの：TUMFTM racetrack-database（LGPL-3.0。元が OSM と衛星写真で、扱いがはっきりしない）、bacinger/f1-circuits（MIT とあるが元の出どころが不明）、haruna-cup（ライセンスの記載なし）。

タイヤ・モーター・インバーターなどの値の出典は、各フォルダの README を参照。
