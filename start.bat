@echo off
rem Double-click this file to start Driftwise.
cd /d "%~dp0"

echo Checking Python packages...
python -m pip install --quiet --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
    echo.
    echo Could not install the packages. Is Python installed? See README.md.
    pause
    exit /b 1
)

python server.py --open
pause
