# Use PowerShell 7. Run npm run build first to refresh both embedded surfaces.
$ErrorActionPreference='Stop'
Set-Location (Join-Path $PSScriptRoot '..')
[void][IO.Directory]::CreateDirectory((Join-Path (Get-Location) 'evidence'))
Push-Location src-tauri
try {
  cargo llvm-cov clean --workspace
  if ($LASTEXITCODE) { throw 'Cannot clean previous coverage artifacts' }
  cargo llvm-cov --no-report --locked --features custom-protocol
  if ($LASTEXITCODE) { throw 'Desktop test failure' }
  # Use a child process so coverage flags cannot leak into later release builds.
  pwsh -NoProfile -Command {
    $env:CARGO_TARGET_DIR=(Resolve-Path target/llvm-cov-target).Path
    cargo llvm-cov show-env --pwsh | ForEach-Object { Invoke-Expression $_ }
    cargo build --features custom-protocol --locked
    if ($LASTEXITCODE) {exit 1}
    $env:LLVM_PROFILE_FILE=Join-Path $env:CARGO_TARGET_DIR 'src-tauri-%p-%12m.profraw'
    Set-Location (Split-Path (Split-Path (Split-Path $env:CARGO_TARGET_DIR)))
    node tests/rehearsal.mjs audit src-tauri/target/llvm-cov-target/debug/acrochat.exe
    exit $LASTEXITCODE
  }
  if ($LASTEXITCODE) { throw 'WebView2 rehearsal failed' }
  cargo llvm-cov report --json --output-path ../evidence/desktop-coverage.json
  cargo llvm-cov report --show-missing-lines --output-path ../evidence/host-coverage.txt
  cargo llvm-cov report --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100
  if ($LASTEXITCODE) { throw 'Desktop coverage gate failed' }
} finally { Pop-Location }
