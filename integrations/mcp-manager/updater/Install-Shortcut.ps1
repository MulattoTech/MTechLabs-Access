# Puts "Update MRDC" on the desktop. Run it from the clone that the button should use.
$ErrorActionPreference = 'Stop'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Update MRDC.lnk'))
$link.TargetPath = Join-Path $PSScriptRoot 'Update MRDC.cmd'
$link.WorkingDirectory = $PSScriptRoot
$link.IconLocation = "$env:SystemRoot\System32\shell32.dll,238"
$link.Description = 'Gets the newest Desktop Commander, tests it, and asks before it switches'
$link.Save()
"Created $($link.FullName)"
