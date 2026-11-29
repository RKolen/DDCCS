# Start all D&D Character Consultant systems on native Windows (no WSL).
#
# The Windows counterpart of start.sh: same services, same order, same .env.
# Needs DDEV with Docker Desktop, Node.js, and a venv made by Windows Python
# (.venv\Scripts\python.exe).
#
# Usage:
#   .\start.ps1          # start everything, then open the Python CLI
#   .\start.ps1 -NoCli   # start background services only (useful for dev)
#
# If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\start.ps1
param([switch]$NoCli)

# Not 'Stop': in Windows PowerShell 5.1 that turns any stderr line from a
# native command into a terminating error. Failures are checked explicitly.
$ErrorActionPreference = 'Continue'

$Root = $PSScriptRoot
$FrontendDir = Join-Path $Root 'frontend'
$DrupalDir = Join-Path $Root 'drupal-cms'
$QueueLoop = Join-Path $Root 'scripts\windows\job-queue-loop.ps1'

$Python = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $Python)) {
    Write-Host "[ERROR] $Python not found. Create the venv and install:"
    Write-Host '        py -3.12 -m venv .venv'
    Write-Host '        .venv\Scripts\pip install -r requirements.txt -r requirements-dev.txt'
    exit 1
}

# ---------------------------------------------------------------------------
# .env, loaded into this process so every child inherits it (start.sh sources
# it with `set -a`). Handles quoted values and trailing `# comments`.
# ---------------------------------------------------------------------------
function Import-DotEnv([string]$Path) {
    if (-not (Test-Path $Path)) { return }
    foreach ($line in Get-Content $Path) {
        if ($line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { continue }
        $name = $Matches[1]
        $value = $Matches[2].Trim()
        if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") {
            $value = $Matches[1]
        } else {
            $value = ($value -replace '\s+#.*$', '').Trim()
        }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
}

function Get-RequiredEnv([string]$Name) {
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ([string]::IsNullOrEmpty($value)) {
        Write-Host "[ERROR] set $Name in .env"
        exit 1
    }
    return $value
}

function Get-EnvOrDefault([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if ([string]::IsNullOrEmpty($value)) { return $Default }
    return $value
}

Import-DotEnv (Join-Path $Root '.env')

# Service hosts/ports are authoritative in .env - fail loudly when missing.
$DrupalUrl = Get-RequiredEnv 'DRUPAL_URL'
$GatsbyHost = Get-RequiredEnv 'GATSBY_HOST'
$GatsbyPort = Get-RequiredEnv 'GATSBY_PORT'
$SidecarHost = Get-RequiredEnv 'SIDECAR_HOST'
$SidecarPort = Get-RequiredEnv 'SIDECAR_PORT'
$OllamaHost = Get-RequiredEnv 'OLLAMA_HOST'
$OllamaPort = Get-RequiredEnv 'OLLAMA_PORT'
$DdevOllamaHost = Get-RequiredEnv 'DDEV_OLLAMA_HOST'

$GatsbyDefaultPort = Get-EnvOrDefault 'GATSBY_DEFAULT_PORT' $GatsbyPort
$GatsbyCleanOnStart = Get-EnvOrDefault 'GATSBY_CLEAN_ON_START' 'true'
$GatsbyKillStale = Get-EnvOrDefault 'GATSBY_KILL_STALE_LISTENERS' 'true'
$GatsbyLog = Get-EnvOrDefault 'GATSBY_LOG_FILE' (Join-Path $Root '.gatsby.log')
$SidecarKillStale = Get-EnvOrDefault 'SIDECAR_KILL_STALE_LISTENERS' 'true'
$SidecarLog = Get-EnvOrDefault 'SIDECAR_LOG_FILE' (Join-Path $Root '.sidecar.log')
$ComfyKillStale = Get-EnvOrDefault 'COMFYUI_KILL_STALE_LISTENERS' 'true'
$ComfyLog = Get-EnvOrDefault 'COMFYUI_LOG_FILE' (Join-Path $Root '.comfyui.log')
$QueueEnabled = Get-EnvOrDefault 'JOB_QUEUE_ENABLED' 'true'
$QueueLog = Get-EnvOrDefault 'JOB_QUEUE_LOG_FILE' (Join-Path $Root '.jobqueue.log')

# Start-Process cannot send stdout and stderr to one file, so stderr gets a
# sibling log next to each service's own.
function Get-ErrLog([string]$Log) { return [IO.Path]::ChangeExtension($Log, '.err.log') }

# The CA that signs DDEV's TLS cert, for Node (NODE_EXTRA_CA_CERTS) and the
# sidecar's HTTPS reads from Drupal. DDEV on Windows ships its own mkcert,
# and asking it for CAROOT returns the CA that DDEV actually signed with.
if ([string]::IsNullOrEmpty($env:MKCERT_CA)) {
    $mkcert = Get-Command mkcert -ErrorAction SilentlyContinue
    if ($mkcert) {
        $caRoot = (& $mkcert.Source -CAROOT 2>$null | Select-Object -First 1)
        if ($caRoot -and (Test-Path (Join-Path $caRoot 'rootCA.pem'))) {
            $env:MKCERT_CA = Join-Path $caRoot 'rootCA.pem'
        }
    }
    if ([string]::IsNullOrEmpty($env:MKCERT_CA)) {
        Write-Host '==> WARNING: no mkcert rootCA.pem found on this machine.'
        Write-Host '    HTTPS calls to Drupal will fail certificate verification.'
        Write-Host '    Set MKCERT_CA in .env to the rootCA.pem that signs the DDEV cert.'
    } else {
        Write-Host "==> Trusting mkcert CA $env:MKCERT_CA"
    }
}

# ---------------------------------------------------------------------------
# Process helpers. Never stop whatever holds a port blindly: only a process
# whose command line shows it is the service being restarted. Anything else
# on the port is reported and left alone.
# ---------------------------------------------------------------------------
function Get-ProcessesByCommandLine([string]$Pattern) {
    Get-CimInstance Win32_Process |
        Where-Object { $_.CommandLine -and $_.CommandLine -like $Pattern -and $_.ProcessId -ne $PID }
}

# Children first, then the process itself. A process that has already exited
# is not an error: a launcher often takes its child down with it.
function Stop-ProcessTree([int]$ProcessId) {
    Get-CimInstance Win32_Process -Filter "ParentProcessId=$ProcessId" |
        ForEach-Object { Stop-ProcessTree $_.ProcessId }
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
}

function Stop-StaleListener([string]$Port, [string]$Pattern, [string]$Label) {
    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    foreach ($owner in ($conns | Select-Object -ExpandProperty OwningProcess -Unique)) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$owner"
        if ($proc -and $proc.CommandLine -like $Pattern) {
            Stop-ProcessTree $owner
            Write-Host "    Stopped stale $Label on :$Port - PID: $owner"
        } elseif ($proc) {
            Write-Host "    WARNING: :$Port is held by PID $owner ($($proc.Name)), not a $Label; left running."
        }
    }
}

# Probes use 127.0.0.1 for localhost: Windows resolves localhost to ::1 first,
# the services listen on IPv4, and every probe would sit out its timeout.
function Test-Http([string]$Url) {
    $Url = $Url -replace '://localhost([:/])', '://127.0.0.1$1'
    try {
        $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 $Url
        return $true
    } catch {
        return $false
    }
}

function Wait-Http([string]$Url, [int]$Seconds) {
    for ($i = 0; $i -lt $Seconds; $i++) {
        if (Test-Http $Url) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

# ---------------------------------------------------------------------------
# 1. Drupal CMS + DDEV services (Solr; Milvus unless a local override
#    disables it). Ollama runs on the host.
# ---------------------------------------------------------------------------
Write-Host '==> Starting Drupal CMS (DDEV; Ollama runs on the host)...'
Push-Location $DrupalDir
# `ddev start` on a running project rebuilds and recreates its containers,
# which is slow and has failed on a Mutagen flush or a database health wait
# when all that needed restarting was the frontend. Leave a running project be.
$ddevStatus = $null
try { $ddevStatus = (ddev describe -j 2>$null | ConvertFrom-Json).raw.status } catch { $ddevStatus = $null }
if ($ddevStatus -eq 'running') {
    Write-Host '    Already running - leaving the containers as they are.'
} else {
    ddev start
    if ($LASTEXITCODE -ne 0) { Pop-Location; Write-Host '[ERROR] ddev start failed'; exit 1 }
}
Pop-Location
Write-Host "    Drupal:  $DrupalUrl"
Write-Host "    Ollama:  http://${OllamaHost}:$OllamaPort (inside ddev: http://${DdevOllamaHost}:$OllamaPort)"

# ---------------------------------------------------------------------------
# 2. Search query parser sidecar (background)
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '==> Starting search query parser sidecar (background)...'
if ($SidecarKillStale -eq 'true') {
    Stop-StaleListener $SidecarPort '*run_sidecar.py*' 'sidecar'
    # A venv launcher sits in front of the real interpreter; clear both.
    Get-ProcessesByCommandLine '*run_sidecar.py*' | ForEach-Object { Stop-ProcessTree $_.ProcessId }
}
$sidecar = Start-Process -FilePath $Python -ArgumentList 'run_sidecar.py' `
    -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $SidecarLog -RedirectStandardError (Get-ErrLog $SidecarLog)
Write-Host "    Sidecar PID: $($sidecar.Id) (logs: $SidecarLog)"
# The sidecar imports the image stack at startup, which takes a few seconds.
if (Wait-Http "http://${SidecarHost}:$SidecarPort/health" 60) {
    Write-Host "    Sidecar:     http://${SidecarHost}:$SidecarPort (healthy)"
} else {
    Write-Host "    WARNING: sidecar did not come up (port $SidecarPort in use, or an error)."
    Write-Host "    Last log lines ($(Get-ErrLog $SidecarLog)):"
    Get-Content (Get-ErrLog $SidecarLog) -Tail 3 -ErrorAction SilentlyContinue | ForEach-Object { "      $_" }
}

# ---------------------------------------------------------------------------
# 3. ComfyUI portrait service (host, background) - only when COMFYUI_ENABLED
# ---------------------------------------------------------------------------
$comfy = $null
if ($env:COMFYUI_ENABLED -eq 'true') {
    $ComfyHost = Get-RequiredEnv 'COMFYUI_HOST'
    $ComfyPort = Get-RequiredEnv 'COMFYUI_PORT'
    $ComfyDir = Get-RequiredEnv 'COMFYUI_DIR'
    Write-Host ''
    Write-Host '==> Starting ComfyUI portrait service (background)...'
    if ($ComfyKillStale -eq 'true') { Stop-StaleListener $ComfyPort '*main.py*' 'ComfyUI' }
    $comfyPython = Join-Path $ComfyDir 'venv\Scripts\python.exe'
    if (-not (Test-Path $comfyPython)) { $comfyPython = 'python' }
    $comfyArgs = @('main.py', '--port', $ComfyPort)
    if ($env:COMFYUI_EXTRA_ARGS) { $comfyArgs += $env:COMFYUI_EXTRA_ARGS -split '\s+' }
    $comfy = Start-Process -FilePath $comfyPython -ArgumentList $comfyArgs `
        -WorkingDirectory $ComfyDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $ComfyLog -RedirectStandardError (Get-ErrLog $ComfyLog)
    Write-Host "    ComfyUI PID: $($comfy.Id) (logs: $ComfyLog)"
    if (Wait-Http "http://${ComfyHost}:$ComfyPort/system_stats" 15) {
        Write-Host "    ComfyUI:     http://${ComfyHost}:$ComfyPort (healthy)"
    } else {
        Write-Host "    WARNING: ComfyUI did not come up on :$ComfyPort (portraits will 503)."
    }
}

# ---------------------------------------------------------------------------
# 4. Gatsby frontend (dev server in background)
# ---------------------------------------------------------------------------
# Gatsby is launched directly rather than through `npm run develop`: that
# script sets its env var POSIX-style, which cmd.exe cannot run. The same
# variable is set here instead.
$gatsby = $null
if (-not (Test-Path (Join-Path $FrontendDir '.env.development'))) {
    Write-Host ''
    Write-Host '  WARNING: frontend/.env.development not found.'
    Write-Host '  Copy frontend/.env.example to frontend/.env.development and fill it in.'
    Write-Host '  Skipping Gatsby dev server.'
} else {
    if ($GatsbyKillStale -eq 'true') {
        # The port is held by a worker running from frontend\.cache, so match
        # on this project's frontend path, then stop the `gatsby develop`
        # parent too so it cannot respawn the worker.
        foreach ($port in ($GatsbyDefaultPort, $GatsbyPort | Select-Object -Unique)) {
            Stop-StaleListener $port "*$FrontendDir\*" 'Gatsby listener'
        }
        Get-ProcessesByCommandLine "*$FrontendDir\node_modules\*gatsby*cli.js*develop*" |
            ForEach-Object { Stop-ProcessTree $_.ProcessId }
    }
    $gatsbyCli = Join-Path $FrontendDir 'node_modules\gatsby\cli.js'
    $node = (Get-Command node).Source
    if ($GatsbyCleanOnStart -eq 'true') {
        Write-Host '==> Clearing Gatsby cache...'
        Push-Location $FrontendDir
        & $node $gatsbyCli clean *> $null
        Pop-Location
    }
    Write-Host '==> Starting Gatsby dev server (background)...'
    $env:ENABLE_GATSBY_REFRESH_ENDPOINT = 'true'
    if ($env:MKCERT_CA) { $env:NODE_EXTRA_CA_CERTS = $env:MKCERT_CA }
    # Heap ceiling for the dev server. `gatsby develop` serves from a child
    # Node process, which inherits NODE_OPTIONS but not command-line flags.
    $heapMb = Get-EnvOrDefault 'GATSBY_MAX_OLD_SPACE_MB' ''
    if ($heapMb -match '^\d+$') {
        $env:NODE_OPTIONS = "$env:NODE_OPTIONS --max-old-space-size=$heapMb".Trim()
        Write-Host "    Node heap limit: $heapMb MB"
    }
    # Answer Gatsby's interactive port-conflict prompt with 'n' so the
    # background process never blocks waiting for keyboard input.
    $answer = Join-Path $env:TEMP 'ddccs-gatsby-answer.txt'
    Set-Content -Path $answer -Value 'n' -Encoding ascii
    $gatsby = Start-Process -FilePath $node -ArgumentList "`"$gatsbyCli`"", 'develop' `
        -WorkingDirectory $FrontendDir -WindowStyle Hidden -PassThru `
        -RedirectStandardInput $answer `
        -RedirectStandardOutput $GatsbyLog -RedirectStandardError (Get-ErrLog $GatsbyLog)
    Write-Host "    Gatsby PID: $($gatsby.Id) (logs: $GatsbyLog)"
    Write-Host "    Frontend:   http://${GatsbyHost}:$GatsbyPort"
}

# ---------------------------------------------------------------------------
# 5. AI job queue processor (host, background)
# ---------------------------------------------------------------------------
# One processor, one job at a time - that is what keeps two large models from
# being resident at once. A loop already running is left alone, so starting
# again never doubles it.
$queue = $null
if ($QueueEnabled -eq 'true') {
    Write-Host ''
    Write-Host '==> Starting AI job queue processor (background)...'
    $running = Get-ProcessesByCommandLine '*job-queue-loop.ps1*'
    if ($running) {
        Write-Host "    Already running - PID: $(($running | Select-Object -ExpandProperty ProcessId) -join ', ')"
    } else {
        $queue = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$QueueLoop`"",
            '-DrupalDir', "`"$DrupalDir`"", '-LogFile', "`"$QueueLog`""
        )
        Write-Host "    Queue PID:  $($queue.Id) (logs: $QueueLog)"
    }
    Write-Host '    Queue:      dnd_ai (portraits, arcs, stories, summaries - one at a time)'
}

# ---------------------------------------------------------------------------
# 6. Python consultant CLI (foreground, unless -NoCli)
# ---------------------------------------------------------------------------
Set-Location $Root
if ($NoCli) {
    Write-Host ''
    Write-Host "All background services started. Run '$Python dnd_consultant.py' to open the CLI."
    exit 0
}

Write-Host ''
Write-Host '==> Starting D&D Character Consultant...'
Write-Host '    Press Ctrl+C to exit (background services will keep running).'
Write-Host ''
& $Python dnd_consultant.py

# On CLI exit, offer to stop background services.
Write-Host ''
if ((Read-Host 'Stop search query parser sidecar? [y/N]') -eq 'y') {
    Get-ProcessesByCommandLine '*run_sidecar.py*' | ForEach-Object { Stop-ProcessTree $_.ProcessId }
    Write-Host 'Sidecar stopped.'
}
if ($comfy -and (Read-Host 'Stop ComfyUI portrait service? [y/N]') -eq 'y') {
    Stop-ProcessTree $comfy.Id
    Write-Host 'ComfyUI stopped.'
}
if ($QueueEnabled -eq 'true' -and (Read-Host 'Stop AI job queue processor? [y/N]') -eq 'y') {
    # Stop the restart loop first, then the drush process it supervises.
    Get-ProcessesByCommandLine '*job-queue-loop.ps1*' | ForEach-Object { Stop-ProcessTree $_.ProcessId }
    Get-ProcessesByCommandLine '*advancedqueue:queue:process dnd_ai*' | ForEach-Object { Stop-ProcessTree $_.ProcessId }
    Write-Host 'Queue processor stopped.'
}
if ($gatsby -and (Read-Host 'Stop Gatsby dev server? [y/N]') -eq 'y') {
    Stop-ProcessTree $gatsby.Id
    Write-Host 'Gatsby stopped.'
}
if ((Read-Host 'Stop DDEV (Drupal + Solr)? [y/N]') -eq 'y') {
    Push-Location $DrupalDir
    ddev stop
    Pop-Location
}
