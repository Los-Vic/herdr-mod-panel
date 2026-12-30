param(
  [string]$AppHome = $(if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME ".config\herdr-app" }),
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Source = Join-Path $RepoRoot "mod\herdr-mod-panel"
$ModsDir = Join-Path $AppHome "mods"
$Dest = Join-Path $ModsDir "herdr-mod-panel"

if (-not (Test-Path $Source)) {
  throw "Mod source not found: $Source"
}

if (-not (Test-Path $ModsDir)) {
  New-Item -ItemType Directory -Path $ModsDir -Force | Out-Null
}

if (Test-Path $Dest) {
  $item = Get-Item -LiteralPath $Dest -Force
  if ($item.LinkType) {
    if ($Force) {
      cmd /c rmdir "$Dest" | Out-Null
    } else {
      Write-Host "Already linked: $Dest -> $($item.Target)"
      exit 0
    }
  } else {
    throw "Destination already exists and is not a link: $Dest (remove it manually or pass a different AppHome)"
  }
}

try {
  New-Item -ItemType SymbolicLink -Path $Dest -Target $Source -ErrorAction Stop | Out-Null
  Write-Host "Linked (SymbolicLink): $Dest -> $Source"
} catch {
  cmd /c mklink /J "$Dest" "$Source" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to create symlink or junction at $Dest"
  }
  Write-Host "Linked (Junction): $Dest -> $Source"
}

Write-Host "Done! Open the Herdr command palette and run 'Mod Panel: Open Mod Manager'."
