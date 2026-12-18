# Human-in-the-loop reproduction loop (Windows PowerShell 5.1)
# Copy this file to a temp path (e.g., "$env:TEMP\hitl-loop.ps1"), edit the steps below, and run:
#   powershell -ExecutionPolicy Bypass -File "$env:TEMP\hitl-loop.ps1"
#
# Helpers:
#   Invoke-Step "<instruction>"          -> show instruction and wait for Enter
#   Read-Capture "<key>" "<question>"    -> prompt user and record KEY=VALUE
#
# Security: never capture passwords, tokens, or cookies via Read-Capture.
# Leave authentication to Invoke-Step and capture only redacted observations.

$ErrorActionPreference = 'Stop'
$Captured = [ordered]@{}

function Invoke-Step {
    param([Parameter(Mandatory = $true)][string]$Instruction)
    Write-Host ""
    Write-Host ">>> $Instruction"
    [void](Read-Host "    [Press Enter when done]")
}

function Read-Capture {
    param(
        [Parameter(Mandatory = $true)][string]$Key,
        [Parameter(Mandatory = $true)][string]$Question
    )
    Write-Host ""
    Write-Host ">>> $Question"
    $answer = Read-Host "    >"
    $Captured[$Key] = $answer
}

# --- Edit reproduction steps below --------------------------------------

Invoke-Step "Open the app at http://localhost:3000 and sign in."
Read-Capture -Key "ERRORED" -Question "Click the 'Export' button. Did it throw an error? (y/n)"
Read-Capture -Key "ERROR_MSG" -Question "Paste the redacted error message (or 'none'):"

# --- Edit reproduction steps above --------------------------------------

Write-Host ""
Write-Host "--- Captured ---"
foreach ($entry in $Captured.GetEnumerator()) {
    Write-Host ("{0}={1}" -f $entry.Key, $entry.Value)
}
