# Run every mandatory quality gate for the Python engine on native Windows.
#
# The Windows counterpart of check.sh: the same gates, in the same order, with
# the venv a Windows Python makes (.venv\Scripts\python.exe). See check.sh for
# why each gate exists.
#
# Usage:
#   .\check.ps1          # run all gates
#   .\check.ps1 --fast   # skip the test suite (gates only)
#
# If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\check.ps1

Set-Location $PSScriptRoot

$Fast = ($args -contains '--fast') -or ($args -contains '-fast')

$Python = '.venv\Scripts\python.exe'
if (-not (Test-Path $Python)) {
    Write-Host "[ERROR] $Python not found. Create the venv and install:"
    Write-Host '        py -3.12 -m venv .venv'
    Write-Host '        .venv\Scripts\pip install -r requirements.txt -r requirements-dev.txt'
    exit 1
}

$script:Failed = 0
$Rule = '=' * 70

function Invoke-Gate([string]$Name, [scriptblock]$Gate) {
    Write-Host $Rule
    Write-Host "[GATE] $Name"
    Write-Host $Rule
    $ok = & $Gate
    if ($ok) {
        Write-Host "[SUCCESS] $Name passed"
    } else {
        Write-Host "[FAILED] $Name FAILED"
        $script:Failed = 1
    }
    Write-Host ''
}

# Run a native command, stream its output, and report success as a boolean.
function Invoke-Native([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments | Out-Host
    return ($LASTEXITCODE -eq 0)
}

# Every file under $Root with one of $Extensions, skipping the trees check.sh
# excludes.
function Get-SourceFiles([string]$Root, [string[]]$Extensions) {
    $skip = @('node_modules', '.git', 'vendor')
    $pending = New-Object System.Collections.Stack
    $pending.Push((Get-Item -LiteralPath $Root))
    while ($pending.Count -gt 0) {
        $dir = $pending.Pop()
        foreach ($item in Get-ChildItem -LiteralPath $dir.FullName -Force -ErrorAction SilentlyContinue) {
            if ($item.PSIsContainer) {
                if ($skip -notcontains $item.Name) { $pending.Push($item) }
            } elseif ($Extensions -contains $item.Extension) {
                $item
            }
        }
    }
}

function Test-ScriptExecBits {
    $bad = git ls-files -s -- '*.sh' '.githooks/*' |
        ForEach-Object { $parts = $_ -split '\s+', 4; if ($parts[0] -ne '100755') { $parts[3] } }
    if ($bad) {
        Write-Host 'Shell scripts committed without the executable bit:'
        $bad | ForEach-Object { Write-Host $_ }
        Write-Host 'Fix with: git update-index --chmod=+x <file>'
        return $false
    }
    Write-Host 'All committed shell scripts are executable.'
    return $true
}

function Test-CommitHookEnabled {
    if ($env:CI) {
        Write-Host 'Skipped on CI: core.hooksPath is developer-machine config.'
        return $true
    }
    $path = git config core.hooksPath
    if ($path -ne '.githooks') {
        $shown = if ($path) { $path } else { 'unset' }
        Write-Host "core.hooksPath is '$shown', expected '.githooks'."
        Write-Host 'The commit-msg hook is not active. Enable it with:'
        Write-Host '        git config core.hooksPath .githooks'
        return $false
    }
    if (-not (Test-Path '.githooks/commit-msg')) {
        Write-Host '.githooks/commit-msg is missing.'
        return $false
    }
    Write-Host 'commit-msg hook active via core.hooksPath.'
    return $true
}

function Test-NoSuppressions {
    $py = foreach ($dir in 'src', 'tests', 'stubs') {
        if (Test-Path $dir) {
            Get-SourceFiles $dir @('.py', '.pyi') |
                Select-String -Pattern '# *(type: *ignore|pylint: *disable|noqa|pragma)'
        }
    }
    $shell = Get-SourceFiles '.' @('.sh') | Select-String -Pattern '# *shellcheck +disable'
    $cfg = Select-String -Path 'mypy.ini', 'pyrightconfig.json' -Pattern 'ignore_missing_imports' -SimpleMatch -ErrorAction SilentlyContinue

    if ($py -or $shell -or $cfg) {
        Write-Host 'Found checker suppressions - fix the underlying issue instead:'
        @($py) + @($shell) + @($cfg) | Where-Object { $_ } | ForEach-Object { Write-Host $_ }
        return $false
    }
    Write-Host 'No type: ignore / pylint: disable / noqa / pragma / shellcheck disable found.'
    return $true
}

Invoke-Gate 'shell scripts executable in git' { Test-ScriptExecBits }
Invoke-Gate 'commit-msg hook enabled' { Test-CommitHookEnabled }
Invoke-Gate 'no checker suppressions' { Test-NoSuppressions }
Invoke-Gate 'Example Campaign world only' { Invoke-Native $Python @('-m', 'src.validation.example_world') }
Invoke-Gate 'CSS palette single source' { Invoke-Native $Python @('-m', 'src.validation.css_palette') }
Invoke-Gate 'dependencies declared' { Invoke-Native $Python @('-m', 'src.validation.dependency_declarations') }
Invoke-Gate 'pylint (src/ tests/)' { Invoke-Native $Python @('-m', 'pylint', 'src/', 'tests/') }
Invoke-Gate 'mypy (src/)' { Invoke-Native $Python @('-m', 'mypy', 'src/') }
Invoke-Gate 'mypy (tests/)' { Invoke-Native $Python @('-m', 'mypy', 'tests/') }
Invoke-Gate 'pyright (Pylance parity)' { Invoke-Native $Python @('-m', 'pyright') }

if (-not $Fast) {
    Invoke-Gate 'test suite' { Invoke-Native $Python @('tests/run_all_tests.py') }
}

Write-Host $Rule
if ($script:Failed -eq 0) {
    Write-Host '[SUCCESS] ALL GATES PASSED'
} else {
    Write-Host '[FAILED] ONE OR MORE GATES FAILED - do not commit'
}
Write-Host $Rule

exit $script:Failed
