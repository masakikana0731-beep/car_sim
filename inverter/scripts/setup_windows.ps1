<#
  evinv セットアップ（Windows / PowerShell）
  使い方（PowerShell で）:
      powershell -ExecutionPolicy Bypass -File .\scripts\setup_windows.ps1
  オプション:
      -RepoDir  <path>   リポジトリを置く場所（既定: $HOME\Documents\car_sim）
      -AutoInstall       Python 3.12 と Git が無ければ winget で入れる（管理者権限は不要）
      -SkipTests         動作確認（pytest）を省く
  途中で失敗したら、その場所と理由を表示して止まります。何度実行しても安全です（既存の環境は再利用）。
#>
[CmdletBinding()]
param(
    [string]$RepoDir = (Join-Path $HOME 'Documents\car_sim'),
    [switch]$AutoInstall,
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$Branch  = 'main'
$RepoUrl = 'https://github.com/masakikana0731-beep/car_sim.git'
$MinPy   = [version]'3.10'

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Ok($msg)   { Write-Host "    [OK] $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "    [!]  $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "`n[失敗] $msg" -ForegroundColor Red; exit 1 }

function Test-Cmd($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Install-Winget($id, $label) {
    if (-not (Test-Cmd 'winget')) { Fail "$label が無く、winget も使えません。手動で入れてから再実行してください。" }
    Warn "$label を winget で入れます（$id）…"
    winget install --id $id -e --source winget --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) { Fail "$label のインストールに失敗しました（winget の終了コード $LASTEXITCODE）。" }
    # 新しい PATH を現在のセッションに反映
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# ---------------------------------------------------------------- 1. Git
Step '1/6  Git を確認'
if (-not (Test-Cmd 'git')) {
    if ($AutoInstall) { Install-Winget 'Git.Git' 'Git' } else { Fail 'Git が見つかりません。https://git-scm.com/ から入れるか、-AutoInstall を付けて再実行してください。' }
}
Ok ((git --version) -join '')

# ---------------------------------------------------------------- 2. Python 3.10+
Step '2/6  Python 3.10 以上を確認'
function Find-Python {
    # 候補: py -3 / python / python3。見つかったら @{Exe=...; Args=...} を返す
    $cands = @(
        @{ Exe = 'py';      Args = @('-3') },
        @{ Exe = 'python';  Args = @() },
        @{ Exe = 'python3'; Args = @() }
    )
    foreach ($c in $cands) {
        if (-not (Test-Cmd $c.Exe)) { continue }
        $v = & $c.Exe @($c.Args) -c "import sys;print('%d.%d'%sys.version_info[:2])" 2>$null
        if ($LASTEXITCODE -eq 0 -and $v -and ([version]("$v".Trim()) -ge $MinPy)) { return $c }
    }
    return $null
}
function Invoke-Py([string[]]$rest) { & $py.Exe @($py.Args) @rest }

$py = Find-Python
if (-not $py) {
    if ($AutoInstall) { Install-Winget 'Python.Python.3.12' 'Python 3.12'; $py = Find-Python }
    if (-not $py) { Fail 'Python 3.10 以上が見つかりません。python.org から入れ、「Add python.exe to PATH」にチェックを入れてください（-AutoInstall でも可）。' }
}
Ok ("Python: " + (Invoke-Py @('--version')))

# ---------------------------------------------------------------- 3. リポジトリ
Step "3/6  リポジトリ（ブランチ $Branch）を取得"
$Inv = Join-Path $RepoDir 'inverter'
if (-not (Test-Path (Join-Path $RepoDir '.git'))) {
    New-Item -ItemType Directory -Force -Path (Split-Path $RepoDir) | Out-Null
    Warn '初回は GitHub のログイン画面が出ることがあります。'
    git clone -b $Branch $RepoUrl $RepoDir
    if ($LASTEXITCODE -ne 0) { Fail 'git clone に失敗しました。リポジトリの権限、ブランチ名、ネットワークを確認してください。' }
    Ok "取得しました: $RepoDir"
} else {
    git -C $RepoDir fetch origin $Branch
    if ($LASTEXITCODE -ne 0) { Fail 'git fetch に失敗しました（ネットワークか認証）。' }
    $dirty = git -C $RepoDir status --porcelain
    if ($dirty) { Warn '未コミットの変更があるため、更新（pull）は行わず、そのまま使います。' }
    else {
        git -C $RepoDir checkout $Branch | Out-Null
        git -C $RepoDir pull --ff-only origin $Branch
        if ($LASTEXITCODE -ne 0) { Fail 'git pull に失敗しました。' }
    }
    Ok "既存のリポジトリを使います: $RepoDir"
}
if (-not (Test-Path (Join-Path $Inv 'pyproject.toml'))) { Fail "inverter フォルダが見つかりません: $Inv" }

# ---------------------------------------------------------------- 4. venv
Step '4/6  専用の Python 環境（.venv）を作成'
$Venv = Join-Path $Inv '.venv'
$VPy  = Join-Path $Venv 'Scripts\python.exe'
if (-not (Test-Path $VPy)) {
    Invoke-Py @('-m', 'venv', $Venv)
    if ($LASTEXITCODE -ne 0) { Fail 'venv の作成に失敗しました。' }
    Ok "作成: $Venv"
} else { Ok '既存の .venv を使います' }

# PowerShell の実行ポリシーは venv の有効化には使わない（python.exe を直接使う）
# ---------------------------------------------------------------- 5. インストール
Step '5/6  evinv と連携部品をインストール（数分かかることがあります）'
Push-Location $Inv
try {
    & $VPy -m pip install --upgrade pip --quiet
    if ($LASTEXITCODE -ne 0) { Fail 'pip の更新に失敗しました。' }
    & $VPy -m pip install -e ".[all]"
    if ($LASTEXITCODE -ne 0) { Fail 'pip install に失敗しました。上に出ているエラーの行を確認してください（ネットワーク、または依存パッケージのビルド）。' }
} finally { Pop-Location }
Ok 'インストール完了'

$Evinv = Join-Path $Venv 'Scripts\evinv.exe'
if (-not (Test-Path $Evinv)) { $Evinv = $null }

# ---------------------------------------------------------------- 6. 動作確認
Step '6/6  動作確認'
Push-Location $Inv
try {
    if ($Evinv) { & $Evinv check } else { & $VPy -m evinv.cli check }
    if (-not $SkipTests) {
        & $VPy -m pytest tests -q
        if ($LASTEXITCODE -ne 0) { Fail 'テストに失敗しました。上の出力を確認してください。' }
        Ok 'テスト OK'
    }
} finally { Pop-Location }

# ---------------------------------------------------------------- 完了
Write-Host "`n完了しました。" -ForegroundColor Green
Write-Host '次の操作（PowerShell で、inverter フォルダから）:'
Write-Host '    .\.venv\Scripts\Activate.ps1          # 有効化（失敗したら：Set-ExecutionPolicy -Scope CurrentUser RemoteSigned）'
Write-Host '    evinv init myinv                      # 設計ファイルのひな形'
Write-Host '    evinv run myinv\design.yaml --open    # 計算してレポートを開く'
Write-Host '    evinv web                             # ブラウザツールを開く'
