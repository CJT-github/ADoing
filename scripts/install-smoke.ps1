$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$setup = (Resolve-Path -LiteralPath "src-tauri\target\release\bundle\nsis\ADoingInstallCheck_$($version)_x64-setup.exe").Path
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ADoingInstallCheck'
$shortcuts = @((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ADoingInstallCheck.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'ADoingInstallCheck.lnk'))
foreach ($path in @($key, 'HKCU:\Software\ADoingInstallCheck', "$env:LOCALAPPDATA\ADoingInstallCheck") + $shortcuts) {
  if (Test-Path -LiteralPath $path) {throw 'Existing installation or shortcut, skipping to preserve it'}
}
if (Get-Process -Name 'ADoingInstallCheck' -ErrorAction SilentlyContinue) {throw 'Test desktop is running'}
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$root = Join-Path $tempRoot ('adoing-install-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'app'
$homeDir = Join-Path $root 'data'
New-Item -ItemType Directory -Path $homeDir | Out-Null
$env:ADOING_DESKTOP_HOME = $homeDir
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root 'webview'
$marker = Join-Path $homeDir 'check.txt'
Set-Content -LiteralPath $marker -Value 'preserve'
function Invoke-SetupCheck($ExePath, $Options) {
  $p = Start-Process -FilePath $ExePath -ArgumentList $Options -WindowStyle Hidden -PassThru
  if (!$p.WaitForExit(90000) -or $p.ExitCode -ne 0) {throw 'Installer did not finish successfully'}
}
$exe = Join-Path $install 'ADoingInstallCheck.exe'
$uninstall = Join-Path $install 'uninstall.exe'
$process = $null
try {
  Invoke-SetupCheck $setup "/S /D=$install"
  if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $uninstall)) {throw 'Installed executable missing'}
  if (!(Test-Path -LiteralPath $key)) {throw 'Missing uninstall registration'}
  Write-Output 'Installed in a fresh directory and registered'
  $process = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 5
  if ($process.HasExited -or !(Test-Path -LiteralPath (Join-Path $homeDir 'desktop.lock'))) {throw 'Desktop launch failed'}
  Write-Output 'Installed desktop launched and opened isolated data directory'
} finally {
  if ($process -and !$process.HasExited) {
    $null = $process.CloseMainWindow()
    if (!$process.WaitForExit(5000)) { $process.Kill(); $process.WaitForExit() }
  }
  if (Test-Path -LiteralPath $uninstall) {
    Invoke-SetupCheck $uninstall '/S'
    for ($i = 0; $i -lt 100 -and ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $uninstall)); $i++) { Start-Sleep -Milliseconds 250 }
  }
}
foreach ($path in @($exe,$uninstall,$key) + $shortcuts) {
  if (Test-Path -LiteralPath $path) {throw "Uninstall left $path"}
}
if ((Get-Content -LiteralPath $marker) -ne 'preserve') { throw 'User data removed' }
Write-Output 'Uninstalled, shortcuts and registration removed, data preserved'

$full = (Resolve-Path -LiteralPath $root).Path
if ($full -eq $root -and (Split-Path -Parent $full) -eq $tempRoot.TrimEnd('\') -and (Split-Path -Leaf $full) -match '^adoing-install-[a-f0-9]{32}$') {
  [System.IO.Directory]::Delete($full,$true)
}
