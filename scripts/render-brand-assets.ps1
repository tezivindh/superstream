# Regenerates every Superstream icon / splash / banner PNG from assets/logo-s.svg
# using headless Chrome. Run from the repo root:  powershell -File scripts/render-brand-assets.ps1
$ErrorActionPreference = "Stop"
$root   = (Resolve-Path "$PSScriptRoot\..").Path
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$page   = "file:///" + ($root -replace '\\','/') + "/assets/render.html"
$prof   = Join-Path $env:TEMP "superstream-render-profile"
$res    = "$root\android\app\src\main\res"

function Render($kind, $w, $h, $out) {
  if (-not $h -or [int]$h -eq 0) { $h = $w }
  New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
  Remove-Item $out -ErrorAction SilentlyContinue
  $a = @('--headless=new','--disable-gpu','--allow-file-access-from-files','--hide-scrollbars',
            '--default-background-color=00000000','--virtual-time-budget=2000',
            "--user-data-dir=$prof","--window-size=$w,$h","--screenshot=$out",
            "$page`?kind=$kind&w=$w&h=$h")
  Start-Process -FilePath $chrome -ArgumentList $a -Wait -NoNewWindow -RedirectStandardError "$prof-err.txt" | Out-Null
  if (-not (Test-Path $out)) { throw "render failed: $out" }
  Write-Host "  $kind ${w}x$h -> $($out.Substring($root.Length+1))"
}

# Launcher icons (legacy + round + adaptive foreground + themed monochrome)
$dens = @{ mdpi = 1; hdpi = 1.5; xhdpi = 2; xxhdpi = 3; xxxhdpi = 4 }
foreach ($d in $dens.Keys) {
  $f = $dens[$d]
  Render square ([int](48*$f))  0 "$res\mipmap-$d\ic_launcher.png"
  Render round  ([int](48*$f))  0 "$res\mipmap-$d\ic_launcher_round.png"
  Render fg     ([int](108*$f)) 0 "$res\mipmap-$d\ic_launcher_foreground.png"
  Render mono   ([int](108*$f)) 0 "$res\mipmap-$d\ic_launcher_monochrome.png"
}

# Legacy splash backgrounds (keep existing sizes)
$spl = @{
  'drawable'='480x320'; 'drawable-land-mdpi'='480x320'; 'drawable-land-hdpi'='800x480'; 'drawable-land-xhdpi'='1280x720'
  'drawable-land-xxhdpi'='1600x960'; 'drawable-land-xxxhdpi'='1920x1280'; 'drawable-port-mdpi'='320x480'
  'drawable-port-hdpi'='480x800'; 'drawable-port-xhdpi'='720x1280'; 'drawable-port-xxhdpi'='960x1600'; 'drawable-port-xxxhdpi'='1280x1920'
}
foreach ($k in $spl.Keys) { $w,$h = $spl[$k] -split 'x'; Render splash $w $h "$res\$k\splash.png" }

# Android TV banner (320x180dp @ xhdpi)
Render banner 640 360 "$res\drawable-xhdpi\tv_banner.png"

# Web / desktop icons
Render plain 512 0 "$root\public\icon.png"
foreach ($s in 16,32,48,64,128,256,512) { Render square $s 0 "$root\public\sized\${s}x$s.png" }
Copy-Item "$root\assets\logo-s.svg" "$root\public\logo.svg" -Force
Write-Host "done"

# Windows installer sidebar (NSIS wants a 164x314 24-bit BMP)
$side = "$env:TEMP\superstream-sidebar.png"
Render sidebar 164 314 $side
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($side)
$bmp = New-Object System.Drawing.Bitmap 164, 314, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.DrawImage($img, 0, 0, 164, 314); $g.Dispose(); $img.Dispose()
$bmp.Save("$root\public\installer-sidebar.bmp", [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose()
Write-Host "  sidebar -> public\installer-sidebar.bmp"
