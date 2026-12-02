@echo off
setlocal
py -3 -c "import sys, tkinter; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto try_python
py -3 -B -X utf8 "%~dp0algorithm_setup.py"
goto done
:try_python
python -c "import sys, tkinter; raise SystemExit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 goto missing
python -B -X utf8 "%~dp0algorithm_setup.py"
goto done
:missing
echo Python 3.10 or later with Tcl/Tk is required.
pause
exit /b 1
:done
if errorlevel 1 (
    pause
    exit /b 1
)
exit /b 0
