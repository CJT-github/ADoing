param([ValidateSet("dev","release","test","ui-test","web","service","install-test")] [string]$Mode = "dev")
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$env:Path = "$HOME\.cargo\bin;$env:Path"
# Preserve Unicode paths across the Visual Studio developer shell.
$targetDir = $env:CARGO_TARGET_DIR
$testSpec = $env:ADOING_TEST_OPENSPEC
$shots = $env:ADOING_SHOTS
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path -LiteralPath $vswhere) {
  $vs = & $vswhere -latest -products * -version '[17.0,18.0)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$vs) { $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath }
  if ($vs) {
    & (Join-Path $vs 'Common7\Tools\Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=(Get-Command link.exe).Source
  }
}
$env:CARGO_TARGET_DIR = $targetDir
$env:ADOING_TEST_OPENSPEC = $testSpec
$env:ADOING_SHOTS = $shots
switch ($Mode) {
  "dev" { npx tauri dev }
  "test" { cargo test --release --locked --manifest-path src-tauri/Cargo.toml }
  "ui-test" {
    npx tauri build --no-bundle --config src-tauri/ui-test.json
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    node scripts/desktop-smoke.mjs
  }
  "service" {
    npm.cmd run ui
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    cargo build --release --no-default-features --locked --manifest-path src-tauri/Cargo.toml --target-dir .cache/service
    if ($LASTEXITCODE -eq 0) { Copy-Item -LiteralPath .cache/service/release/adoing.exe -Destination .cache/service/release/ADoing-Server.exe }
  }
  "web" {
    npx tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & .\src-tauri\target\release\adoing.exe --web
  }
  "install-test" {
    npx tauri build --config src-tauri/install-test.json
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & "$PSScriptRoot/install-smoke.ps1"
  }
  "release" {
    if ($env:ADOING_BUILD_UPDATE -eq "1") { npx tauri build --config src-tauri/update.json }
    else { npx tauri build }
  }
}
exit $LASTEXITCODE
