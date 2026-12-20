# tools/start_preview.ps1
# Starts Driftwise on this computer with the TEST project (driftwise-preview),
# and offers the checks in tools/check_preview.py from one small menu.
#
#   powershell -ExecutionPolicy Bypass -File tools\start_preview.ps1 -Practice
#
#   -Practice   uses a made-up Supabase on this computer. Never type real keys there.
#   (without)   the real driftwise-preview project, and only for what has been approved.
#
# This script never sees a key: check_preview.py asks for them itself, with hidden
# typing, and keeps them only in its own memory until the window is closed. They are
# never put in a file, a setting, a command, or the list of earlier commands.

param([switch]$Practice)

$ErrorActionPreference = 'Stop'
$tool = Join-Path $PSScriptRoot 'check_preview.py'

$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { Write-Host 'Python was not found. Install it, or open a new window, and try again.'; exit 1 }

# -I: ignore Python settings from elsewhere.  -B: write no extra files.
$options = @('-I', '-B', $tool, 'menu')
if ($Practice) { $options += '--practice' }
& $python.Source $options
exit $LASTEXITCODE
