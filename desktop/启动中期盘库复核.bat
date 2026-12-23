@echo off
chcp 65001 >nul
cd /d "%~dp0"
py -3 -c "import openpyxl, reportlab"
if errorlevel 1 (
  echo 请先安装 Python 3.10+，然后运行：py -3 -m pip install -r checklist-requirements.txt
  pause
  exit /b 1
)
py -3 midterm_checklist.py
if errorlevel 1 pause
