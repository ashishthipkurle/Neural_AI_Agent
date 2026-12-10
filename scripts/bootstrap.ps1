param(
    [switch]$Check
)

$ErrorActionPreference = 'Stop'

Write-Host '=== Shilpi Windows Environment Bootstrap ==='

foreach ($cmd in @('node', 'npm', 'python', 'git')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "Required prerequisite missing from PATH: $cmd"
    }
}

Write-Host ("Node:   " + (& node -v))
Write-Host ("npm:    " + (& npm -v))
Write-Host ("Python: " + (& python --version))
Write-Host ("Git:    " + (& git --version))

$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) {
    Write-Host ("Ollama: " + $ollamaCmd.Source)
} else {
    Write-Host "Ollama: not found on PATH (check $env:LOCALAPPDATA\Programs\Ollama\ollama.exe)"
}

if ($Check) {
    Write-Host 'Check-only mode (-Check): prerequisites verified.'
    exit 0
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
    npm --prefix frontend/desktop install
    npm --prefix frontend/desktop run typecheck
    Write-Host 'Bootstrap complete. Launch Shilpi with .\start-all.bat or .\force-restart.bat'
} finally {
    Pop-Location
}
