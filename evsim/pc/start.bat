@echo off
rem PC server for evsim: double-click to start. First run installs the libraries (a few minutes).
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  where py >nul 2>nul && (py -3 -m venv .venv) || (python -m venv .venv)
)
fc /b requirements.txt .venv\installed.txt >nul 2>nul
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt && copy /y requirements.txt .venv\installed.txt >nul
)
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8770/"
".venv\Scripts\python.exe" server.py %*
pause
