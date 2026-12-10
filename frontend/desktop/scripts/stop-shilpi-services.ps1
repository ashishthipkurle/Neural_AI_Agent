param(
    [switch]$IncludeOllama,
    [switch]$DryRun,
    [switch]$Quiet
)

$ErrorActionPreference = 'SilentlyContinue'

function Get-AncestorProcessIds {
    param([int]$StartPid)
    $ancestors = New-Object 'System.Collections.Generic.HashSet[int]'
    $current = $StartPid
    $depth = 0
    while ($current -gt 0 -and $depth -lt 32) {
        [void]$ancestors.Add($current)
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $current" -ErrorAction SilentlyContinue
        if (-not $proc -or -not $proc.ParentProcessId -or $proc.ParentProcessId -eq $current) {
            break
        }
        $current = [int]$proc.ParentProcessId
        $depth++
    }
    return $ancestors
}

$excludedPids = Get-AncestorProcessIds -StartPid $PID

$ports = @(8000, 5173, 8765)
$runtimePortsFile = if ($env:SHILPI_RUNTIME_PORTS_FILE) {
    $env:SHILPI_RUNTIME_PORTS_FILE
} else {
    Join-Path $env:LOCALAPPDATA 'Shilpi\runtime-ports.json'
}
if ($runtimePortsFile -and (Test-Path $runtimePortsFile)) {
    try {
        $rp = Get-Content $runtimePortsFile -Raw | ConvertFrom-Json
        if ($rp.backendHttpPort -and ($rp.backendHttpPort -is [int] -or $rp.backendHttpPort -match '^\d+$')) {
            $ports += [int]$rp.backendHttpPort
        }
    } catch {}
}
$ports = $ports | Sort-Object -Unique
$portPids = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in $ports } |
    Select-Object -ExpandProperty OwningProcess -Unique

$commandPattern = 'agent\.api_server|agent\.acp_server|electron-vite|neural-ai-agent|My AI Agent\\(?:frontend\\)?desktop|opencode\.exe|opencode-ai'
$procPids = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and ($_.CommandLine -match $commandPattern) } |
    Select-Object -ExpandProperty ProcessId

$ollamaPids = @()
if ($IncludeOllama) {
    $ollamaPids = Get-Process -Name 'ollama', 'ollama app', 'Ollama Helper' -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Id
}

$targets = @($portPids + $procPids + $ollamaPids |
    Where-Object { $_ -and (-not $excludedPids.Contains([int]$_)) } |
    Sort-Object -Unique)

if ($targets.Count -eq 0) {
    if (-not $Quiet) {
        Write-Host '  No active Shilpi processes found.'
    }
    exit 0
}

foreach ($targetId in $targets) {
    $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $targetId" -ErrorAction SilentlyContinue
    $procName = if ($procInfo -and $procInfo.Name) { $procInfo.Name } else { 'unknown' }
    if ($DryRun) {
        if (-not $Quiet) {
            $cmdPreview = if ($procInfo -and $procInfo.CommandLine) { $procInfo.CommandLine } else { '(listening port)' }
            Write-Host "  [DRY-RUN] Would stop PID $targetId ($procName): $cmdPreview"
        }
        continue
    }
    if (-not $Quiet) {
        Write-Host "  Stopping PID $targetId ($procName)..."
    }
    Stop-Process -Id $targetId -Force -ErrorAction SilentlyContinue
}
