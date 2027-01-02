# Puts "Update MTerm-CLI" on the desktop. Run it from the clone that the button should use.
$ErrorActionPreference = 'Stop'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Update MTerm-CLI.lnk'))
# Straight to the window: conhost --headless starts PowerShell without any terminal showing.
$link.TargetPath = "$env:SystemRoot\System32\conhost.exe"
$link.Arguments = '--headless "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -File "{0}"' -f (Join-Path $PSScriptRoot 'window.ps1')
$link.WorkingDirectory = $PSScriptRoot
$link.IconLocation = "$env:SystemRoot\System32\shell32.dll,238"
$link.Description = 'Gets the newest Desktop Commander, tests it, and asks before it switches'
$link.Save()
# The shortcut from before the rename.
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Update MRDC.lnk') -ErrorAction SilentlyContinue
"Created $($link.FullName)"
