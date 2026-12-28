param(
  [switch]$SkipWebExport,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$desktopDir = Join-Path $projectRoot 'desktop'
$distDir = Join-Path $projectRoot 'dist'
$webDistDir = Join-Path $desktopDir 'web-dist'
$releasesDir = Join-Path $projectRoot 'releases'

# Prefer Node 22+ (E:\code\nodejs) ahead of legacy Node in PATH
if (Test-Path 'E:\code\nodejs\node.exe') {
  $env:PATH = "E:\code\nodejs;$env:PATH"
}

# Forward Windows System Proxy automatically for npm / Electron binary downloads
try {
  $inet = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
  if ($inet.ProxyEnable -eq 1 -and $inet.ProxyServer) {
    $proxy = $inet.ProxyServer
    if ($proxy -match 'https=([^;]+)') { $proxy = $Matches[1] }
    elseif ($proxy -match 'http=([^;]+)') { $proxy = $Matches[1] }
    if ($proxy -notmatch '^https?://') { $proxy = "http://$proxy" }
    $env:HTTP_PROXY = $proxy
    $env:HTTPS_PROXY = $proxy
    $env:ELECTRON_GET_USE_PROXY = 'true'
    $env:GLOBAL_AGENT_HTTPS_PROXY = $proxy
    Write-Host "==> Proxy: $proxy"
  }
} catch {}

Write-Host "==> Environment"
Write-Host "    Node:    $(& node -v)"
Write-Host "    Project: $projectRoot"

# 1. Generate valid 256x256 Windows .ico from assets/images/icon.png using .NET System.Drawing
$iconPng = Join-Path $projectRoot 'assets\images\icon.png'
$iconIco = Join-Path $desktopDir 'build\icon.ico'
$icon256Png = Join-Path $desktopDir 'build\icon-256.png'
if (Test-Path $iconPng) {
  Write-Host "==> 1/4 Generating 256x256 Windows icon.ico from icon.png"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $iconIco) | Out-Null
  Add-Type -AssemblyName System.Drawing
  $srcImg = [System.Drawing.Image]::FromFile($iconPng)
  try {
    $sizes = @(256, 64, 48, 32, 16)
    $pngStreams = @()
    foreach ($sz in $sizes) {
      $bmp = New-Object System.Drawing.Bitmap($sz, $sz)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $g.DrawImage($srcImg, 0, 0, $sz, $sz)
      $g.Dispose()
      if ($sz -eq 256) {
        $bmp.Save($icon256Png, [System.Drawing.Imaging.ImageFormat]::Png)
      }
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $pngStreams += ,@($sz, $ms.ToArray())
      $ms.Dispose()
      $bmp.Dispose()
    }
    $fs = [System.IO.File]::Create($iconIco)
    $bw = New-Object System.IO.BinaryWriter($fs)
    $bw.Write([UInt16]0)                   # reserved
    $bw.Write([UInt16]1)                   # type = ICO
    $bw.Write([UInt16]$pngStreams.Count)   # count
    $offset = 6 + 16 * $pngStreams.Count
    foreach ($entry in $pngStreams) {
      $sz = $entry[0]
      $bytes = $entry[1]
      $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
      $bw.Write($dim)                      # width
      $bw.Write($dim)                      # height
      $bw.Write([byte]0)                   # palette
      $bw.Write([byte]0)                   # reserved
      $bw.Write([UInt16]1)                 # planes
      $bw.Write([UInt16]32)                # bpp
      $bw.Write([UInt32]$bytes.Length)     # size
      $bw.Write([UInt32]$offset)           # offset
      $offset += $bytes.Length
    }
    foreach ($entry in $pngStreams) {
      $bw.Write($entry[1])
    }
    $bw.Close()
    $fs.Close()
  } finally {
    $srcImg.Dispose()
  }
}

# 2. Export static Expo Web SPA bundle
if (-not $SkipWebExport) {
  Write-Host "==> 2/4 Exporting Expo Web bundle (dist/)"
  Push-Location $projectRoot
  try {
    if (Test-Path $distDir) { Remove-Item -Recurse -Force $distDir }
    npx expo export --platform web
    if ($LASTEXITCODE -ne 0) { throw "expo export --platform web failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path (Join-Path $distDir 'index.html'))) {
  throw "Web bundle missing at $distDir\index.html"
}

if (Test-Path $webDistDir) { Remove-Item -Recurse -Force $webDistDir }
Copy-Item -Recurse -Force $distDir $webDistDir

# electron-builder strips any nested folder named "node_modules" inside app.asar,
# which would otherwise delete Expo Web's icon fonts (Ionicons.ttf, etc.).
# Rename web-dist/assets/node_modules -> web-dist/assets/_nm; desktop/main.js maps it back.
$nestedNodeModules = Join-Path $webDistDir 'assets\node_modules'
$renamedAssetsDir = Join-Path $webDistDir 'assets\_nm'
if (Test-Path $nestedNodeModules) {
  if (Test-Path $renamedAssetsDir) { Remove-Item -Recurse -Force $renamedAssetsDir }
  Rename-Item -Path $nestedNodeModules -NewName '_nm'
}

# 3. Install Electron + electron-builder inside isolated desktop/ directory
if ((-not $SkipInstall) -or (-not (Test-Path (Join-Path $desktopDir 'node_modules\electron')))) {
  Write-Host "==> 3/4 Installing desktop Electron dependencies"
  Push-Location $desktopDir
  try {
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "desktop npm install failed ($LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
}

# 4. Package single-file portable Windows .exe
Write-Host "==> 4/4 Packaging Windows portable .exe"
Push-Location $desktopDir
try {
  $outDir = Join-Path $desktopDir 'out'
  if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  npm run pack:portable
  if ($LASTEXITCODE -ne 0) { throw "electron-builder portable build failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

$builtExe = Get-ChildItem -Path (Join-Path $desktopDir 'out') -Filter '*.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $builtExe) {
  throw "Could not find built portable .exe in desktop\out"
}

$appJson = Get-Content (Join-Path $projectRoot 'app.json') -Raw | ConvertFrom-Json
$appVersion = if ($appJson.expo.version) { $appJson.expo.version } else { '1.0.0' }

New-Item -ItemType Directory -Force -Path $releasesDir | Out-Null
Get-ChildItem -Path $releasesDir -Filter 'EasyRead-*-win-portable.exe' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$destExe = Join-Path $releasesDir "闪耀之书-${appVersion}-win-portable.exe"
$finalExe = $destExe
try {
  Copy-Item -Force $builtExe.FullName $destExe
} catch {
  Write-Warning "目标文件正在运行中，暂无法覆盖 $destExe；新包已生成在 $($builtExe.FullName)，关闭旧窗口后覆盖即可。"
  $finalExe = $builtExe.FullName
}

$info = Get-Item $finalExe
Write-Host ""
Write-Host "==> Done! Portable Windows .exe ready:"
[PSCustomObject]@{
  Name     = $info.Name
  SizeMB   = [Math]::Round($info.Length / 1MB, 2)
  FullName = $info.FullName
} | Format-Table -AutoSize
