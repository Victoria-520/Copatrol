@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 exit /b 1
py -3 -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto try_python
py -3 -X utf8 "%~dp0suite.py" --mode bench %*
goto finished
:try_python
python -c "import sys; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto missing
python -X utf8 "%~dp0suite.py" --mode bench %*
goto finished
:missing
echo Python 3.10 or later is required. Install Python and make py or python available.
cmd /d /c exit 9009
:finished
set "rc=%errorlevel%"
if "%~1"=="" pause
popd
exit /b %rc%
