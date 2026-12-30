# rmm:reboot-cancel
$ErrorActionPreference = 'Stop'
trap { [Console]::Error.WriteLine($_); exit 1 }
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = Join-Path $env:SystemRoot 'System32\shutdown.exe'
$info.Arguments = '/a'
$info.UseShellExecute = $false
$process = [System.Diagnostics.Process]::Start($info)
$process.WaitForExit()
exit $process.ExitCode
