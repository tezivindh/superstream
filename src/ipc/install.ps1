param([string]$Executable,[string]$Installer,[string]$Digest,[string]$Version)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $Executable
$backup = Join-Path $PSScriptRoot ("rollback-" + [guid]::NewGuid())
$marker = Join-Path $PSScriptRoot 'started'
$failure = Join-Path $PSScriptRoot 'failure.txt'
$restore = $false

function Get-InstalledProcess {
    Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($Executable)) -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $Executable }
}
function Stop-InstalledProcess {
    foreach ($p in Get-InstalledProcess) { [void]$p.CloseMainWindow() }
    for ($i=0; $i -lt 60 -and (Get-InstalledProcess); $i++) { Start-Sleep -Milliseconds 250 }
    foreach ($p in Get-InstalledProcess) {
        if (!$p.HasExited -and $p.Path -eq $Executable) { $p.Kill(); [void]$p.WaitForExit(5000) }
    }
    if (Get-InstalledProcess) { throw 'Superstream is still running.' }
}
function Copy-Installation($source,$destination) {
    & "$env:SystemRoot\System32\robocopy.exe" $source $destination /E /XJ /R:3 /W:1 /NFL /NDL /NJH /NJS
    if ($LASTEXITCODE -ge 8) { throw "Cannot copy application files. Check disk space and permissions." }
}
try {
    if (!(Test-Path -LiteralPath (Join-Path $root 'resources\app.asar')) -or
        $PSScriptRoot.StartsWith($root + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe installation directory.' }
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot "helper-$PID"),"ready")
    $lock = [IO.File]::Open($Installer,'Open','Read','Read')
    try {
        if ((Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash -ne $Digest) { throw 'Installer checksum mismatch.' }
        Stop-InstalledProcess
        for ($i=0; $i -lt 30; $i++) {
            try {
                $probe = [IO.File]::Open($Executable,'Open','Read','None')
                $probe.Dispose()
                break
            } catch [IO.IOException] {
                if ($i -eq 29) { throw 'An external program is locking Superstream. Retry shortly.' }
                Start-Sleep -Milliseconds 500
            }
        }
        Copy-Installation $root $backup
        [IO.File]::Delete($marker)
        $restore = $true
        $process = Start-Process -FilePath $Installer -ArgumentList "/S --updated /D=$root" -Wait -PassThru
        if ($process.ExitCode -ne 0) { throw "Installer exited with code $($process.ExitCode)." }
    } finally { $lock.Dispose() }
    if (!(Get-InstalledProcess)) { Start-Process -FilePath $Executable -WorkingDirectory $root }
    for ($i=0; $i -lt 120; $i++) {
        Start-Sleep -Milliseconds 500
        if ((Test-Path -LiteralPath $marker) -and [IO.File]::ReadAllText($marker) -eq $Version -and (Get-InstalledProcess)) {
            $restore = $false
            if ((Split-Path -Parent $backup) -ne $PSScriptRoot -or (Split-Path -Leaf $backup) -notmatch '^rollback-[a-f0-9-]{36}$') { throw 'Invalid backup path.' }
            Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
            [IO.File]::Delete($Installer)
            exit 0
        }
    }
    throw 'Updated application failed its startup check.'
} catch {
    [IO.File]::WriteAllText($failure,$_.Exception.Message)
    if ($restore) {
        Stop-InstalledProcess
        Copy-Installation $backup $root
    }
    if (!(Get-InstalledProcess)) { Start-Process -FilePath $Executable -WorkingDirectory $root }
    exit 1
}
