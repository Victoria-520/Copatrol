@echo off
setlocal
set "COPATROL_SIM_PAGE=%~dp0web\index.html"
set "COPATROL_SIM_SCENE=%~1"
if not defined COPATROL_SIM_SCENE set "COPATROL_SIM_SCENE=checkout"
set "COPATROL_SIM_SPATIAL=%~2"
set "COPATROL_SIM_COMMIT=%~3"
set "COPATROL_SIM_COORD=%~4"
set "COPATROL_SIM_PARKING=%~5"
set "COPATROL_SIM_JOINT_TREE=%~6"
set "COPATROL_SIM_BATCH_PRIORITY=%~7"
set "COPATROL_SIM_COMMIT_ANCHORS=%~8"
if not exist "%COPATROL_SIM_PAGE%" (
    echo CoPatrol index.html was not found.
    pause
    exit /b 1
)
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop';" ^
  "$url=[uri]::new($env:COPATROL_SIM_PAGE).AbsoluteUri;" ^
  "$query=@();" ^
  "if ($env:COPATROL_SIM_SPATIAL -cin @('dstar_lite','dijkstra_dstar')) {$query+=('spatial='+$env:COPATROL_SIM_SPATIAL)};" ^
  "$windows=@('20','25','30'); if ($env:COPATROL_SIM_COORD -ceq 'combined') {$query+='coordination=combined'; $windows+=@('35','40')} elseif ($env:COPATROL_SIM_COORD -ceq 'baseline') {$query+='coordination=baseline'};" ^
  "if ($env:COPATROL_SIM_COORD -ceq 'combined' -and $env:COPATROL_SIM_PARKING -ceq 'certified-homes') {$query+='certifiedHomes=1'};" ^
  "if ($env:COPATROL_SIM_COORD -ceq 'combined' -and $env:COPATROL_SIM_JOINT_TREE -ceq 'joint-tree') {$query+='jointTree=1'};" ^
  "if ($env:COPATROL_SIM_COORD -ceq 'combined' -and $env:COPATROL_SIM_JOINT_TREE -ceq 'joint-tree' -and 'commit-tree-anchors' -cin @($env:COPATROL_SIM_BATCH_PRIORITY,$env:COPATROL_SIM_COMMIT_ANCHORS)) {$query+='commitTreeAnchors=1'};" ^
  "if ($env:COPATROL_SIM_COORD -ceq 'combined' -and 'batch-priority' -cin @($env:COPATROL_SIM_JOINT_TREE,$env:COPATROL_SIM_BATCH_PRIORITY)) {$query+='batchPriority=1'};" ^
  "if ($env:COPATROL_SIM_COMMIT -cin $windows) {$query+=('commit='+$env:COPATROL_SIM_COMMIT)};" ^
  "if ($query.Count) {$url+='?'+($query -join '&')};" ^
  "if ($env:COPATROL_SIM_SCENE -ne '-') {$url+='#'+[uri]::EscapeDataString($env:COPATROL_SIM_SCENE)};" ^
  "$candidates=@((Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),(Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),(Join-Path $env:ProgramFiles 'Mozilla Firefox\firefox.exe'));" ^
  "$browser=$candidates | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1;" ^
  "if ($browser) {Start-Process -FilePath $browser -ArgumentList @($url)} else {Start-Process -FilePath $url}"
if errorlevel 1 (
    pause
    exit /b 1
)
