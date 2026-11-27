# AI job queue processor loop for native Windows, launched by start.ps1.
#
# Same loop as the one start.sh runs in a subshell: recover jobs orphaned by
# a worker that died mid-run, then drain the dnd_ai queue one job at a time,
# and restart if the processor ever exits. A file of its own, rather than an
# inline command, so start.ps1 can find a running loop by its command line
# and never start a second processor next to it.
param(
    [Parameter(Mandatory = $true)][string]$DrupalDir,
    [Parameter(Mandatory = $true)][string]$LogFile
)

Set-Location $DrupalDir
while ($true) {
    ddev drush dnd-jobs:recover *>> $LogFile
    ddev drush advancedqueue:queue:process dnd_ai --timeout=0 *>> $LogFile
    "[job-queue-loop] queue processor exited; restarting in 5s" | Out-File -Append -Encoding utf8 $LogFile
    Start-Sleep -Seconds 5
}
