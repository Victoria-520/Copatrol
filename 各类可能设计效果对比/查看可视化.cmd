@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 exit /b 1
py -3 -c "import sys, tkinter; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto try_python
py -3 -X utf8 "%~dp0_viewer\viewer.py" %*
goto finished
:try_python
python -c "import sys, tkinter; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto missing
python -X utf8 "%~dp0_viewer\viewer.py" %*
goto finished
:missing
echo Python 3.10 or later with Tcl/Tk is required. Install Python with Tcl/Tk and enable py or python.
cmd /d /c exit 9009
:finished
set "rc=%errorlevel%"
if not "%rc%"=="0" if "%~1"=="" pause
popd
exit /b %rc%
