@echo off
setlocal
set "COPATROL_SIM_PAGE=%~dp0index.html"
set "COPATROL_SIM_SCENE=%~1"
set "COPATROL_SIM_SPATIAL=%~2"
set "COPATROL_SIM_COMMIT=%~3"
if not exist "%COPATROL_SIM_PAGE%" (
    echo CoPatrol index.html was not found.
    pause
    exit /b 1
)
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop';" ^
  "$url=[uri]::new($env:COPATROL_SIM_PAGE).AbsoluteUri;" ^
  "$query=@();" ^
  "if ($env:COPATROL_SIM_SPATIAL -cin @('dstar_lite','dijkstra_dstar')) {$query+=('spatial='+$env:COPATROL_SIM_SPATIAL)};" ^
  "if ($env:COPATROL_SIM_COMMIT -cin @('20','25','30')) {$query+=('commit='+$env:COPATROL_SIM_COMMIT)};" ^
  "if ($query.Count) {$url+='?'+($query -join '&')};" ^
  "if ($env:COPATROL_SIM_SCENE) {$url+='#'+[uri]::EscapeDataString($env:COPATROL_SIM_SCENE)};" ^
  "$candidates=@((Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),(Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),(Join-Path $env:ProgramFiles 'Mozilla Firefox\firefox.exe'));" ^
  "$browser=$candidates | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1;" ^
  "if ($browser) {Start-Process -FilePath $browser -ArgumentList @($url)} else {Start-Process -FilePath $url}"
if errorlevel 1 (
    pause
    exit /b 1
)
