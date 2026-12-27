param(
  [switch]$SkipPrebuild,
  [switch]$AllAbis,
  [string]$AndroidSdk = 'G:\Android\Sdk',
  [string]$GradleHome = 'G:\Android\gradle',
  [string]$KeystoreDir = 'G:\Android\keys'
)

$ErrorActionPreference = 'Stop'

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RootDir

# 1. Resolve Node 26+ & JDK 17 without modifying global system PATH/JAVA_HOME
if (Test-Path 'E:\code\nodejs\node.exe') {
  $env:PATH = "E:\code\nodejs;" + $env:PATH
}

$Jdk17 = Get-ChildItem 'C:\Program Files\Microsoft','C:\Program Files\Eclipse Adoptium','C:\Program Files\Java' -Directory -Filter '*17*' -ErrorAction SilentlyContinue |
  Where-Object { Test-Path (Join-Path $_.FullName 'bin\javac.exe') } |
  Select-Object -First 1 -ExpandProperty FullName

if (-not $Jdk17) {
  throw '未找到 JDK 17，请先运行: winget install Microsoft.OpenJDK.17'
}
if (-not (Test-Path (Join-Path $AndroidSdk 'platform-tools\adb.exe'))) {
  throw "未找到 Android SDK（$AndroidSdk），请检查目录是否存在。"
}

New-Item -ItemType Directory -Force -Path $GradleHome, $KeystoreDir, (Join-Path $RootDir 'releases') | Out-Null

$env:JAVA_HOME = $Jdk17
$env:ANDROID_HOME = $AndroidSdk
$env:ANDROID_SDK_ROOT = $AndroidSdk
$env:GRADLE_USER_HOME = $GradleHome
$env:EXPO_NO_TELEMETRY = '1'
$env:PATH = "$Jdk17\bin;$AndroidSdk\platform-tools;$AndroidSdk\cmdline-tools\latest\bin;" + $env:PATH

$AppJson = Get-Content (Join-Path $RootDir 'app.json') -Raw | ConvertFrom-Json
$Version = if ($AppJson.expo.version) { $AppJson.expo.version } else { '1.0.0' }
$Abis = if ($AllAbis) { 'arm64-v8a,armeabi-v7a' } else { 'arm64-v8a' }
$AbiSuffix = if ($AllAbis) { 'universal' } else { 'arm64' }
$OutApk = Join-Path $RootDir "releases\EasyRead-${Version}-${AbiSuffix}.apk"

Write-Host "==> Environment"
Write-Host "    Node:        $(node -v)"
Write-Host "    JDK 17:      $Jdk17"
Write-Host "    Android SDK: $AndroidSdk"
Write-Host "    Gradle Home: $GradleHome"
Write-Host "    ABIs:        $Abis"

# 2. Prebuild Android native project (CNG)
if (-not $SkipPrebuild -or -not (Test-Path (Join-Path $RootDir 'android\gradlew.bat'))) {
  Write-Host '==> 1/4 Expo prebuild (Android)'
  & npx expo prebuild --platform android --clean
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host '==> 1/4 Skipping prebuild (-SkipPrebuild)'
}

# Write local.properties explicitly so Gradle finds the SDK cleanly
$EscapedSdk = $AndroidSdk -replace '\\', '/'
Set-Content -Path (Join-Path $RootDir 'android\local.properties') -Value "sdk.dir=$EscapedSdk" -Encoding ASCII

# Use Tencent Cloud Gradle mirror so gradle-*-bin.zip downloads in seconds in CN
$WrapperProps = Join-Path $RootDir 'android\gradle\wrapper\gradle-wrapper.properties'
if (Test-Path $WrapperProps) {
  $wrapperContent = Get-Content $WrapperProps -Raw
  $patchedWrapper = $wrapperContent -replace 'https\\://services\.gradle\.org/distributions/', 'https\://mirrors.cloud.tencent.com/gradle/'
  if ($patchedWrapper -ne $wrapperContent) {
    Set-Content -Path $WrapperProps -Value $patchedWrapper -Encoding ASCII -NoNewline
  }
}

# Forward active Windows system proxy (e.g. 127.0.0.1:7897) to Gradle & Wrapper JVM
$GradleProxyArgs = @()
try {
  $inet = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
  if ($inet.ProxyEnable -eq 1 -and $inet.ProxyServer) {
    $proxyStr = $inet.ProxyServer -replace '^https?://', ''
    if ($proxyStr -match '^([^:;]+):(\d+)$') {
      $pHost = $Matches[1]
      $pPort = $Matches[2]
      $GradleProxyArgs = @(
        "-Dhttp.proxyHost=$pHost",
        "-Dhttp.proxyPort=$pPort",
        "-Dhttps.proxyHost=$pHost",
        "-Dhttps.proxyPort=$pPort"
      )
      $env:GRADLE_OPTS = ($GradleProxyArgs -join ' ')
      Write-Host "    Proxy:       ${pHost}:${pPort} (auto-forwarded to Gradle)"
    }
  }
} catch {
  # Ignore proxy detection failures
}

# 3. Compile Release APK via Gradle
# Use a Gradle init script with ultra-short CMake staging dir (G:/c) + CMAKE_OBJECT_PATH_MAX=230
# so CMake automatically MD5-hashes long Fabric codegen `.cpp.o` paths cleanly under 260 chars.
$ShortCxxDir = 'G:/c'
$InitScript = Join-Path $GradleHome 'short-cxx.gradle'
$InitContent = @"
allprojects { proj ->
  proj.pluginManager.withPlugin('com.android.application') {
    proj.android {
      externalNativeBuild {
        cmake {
          buildStagingDirectory = new File('$ShortCxxDir')
        }
      }
      defaultConfig {
        externalNativeBuild {
          cmake {
            arguments '-DCMAKE_OBJECT_PATH_MAX=230'
          }
        }
      }
    }
  }
}
"@
Set-Content -Path $InitScript -Value $InitContent -Encoding ASCII

Write-Host "==> 2/4 Gradle assembleRelease ($Abis)"
Push-Location (Join-Path $RootDir 'android')
try {
  $gradleArgs = @(
    'assembleRelease',
    '--init-script', $InitScript,
    "-PreactNativeArchitectures=$Abis",
    '-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=768m'
  ) + $GradleProxyArgs
  & .\gradlew.bat @gradleArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

$RawApk = Join-Path $RootDir 'android\app\build\outputs\apk\release\app-release.apk'
if (-not (Test-Path $RawApk)) {
  throw "未找到编译产物: $RawApk"
}

# 4. Sign with a persistent local release keystore (never committed to git) so future upgrades keep all data
Write-Host '==> 3/4 Ensuring persistent local release keystore'
$KeystorePath = Join-Path $KeystoreDir 'easyread-release.keystore'
$KeyAlias = 'easyread'
$KeyPass = 'easyread-local-release'

if (-not (Test-Path $KeystorePath)) {
  & (Join-Path $Jdk17 'bin\keytool.exe') -genkeypair -v `
    -keystore $KeystorePath `
    -storepass $KeyPass `
    -keypass $KeyPass `
    -alias $KeyAlias `
    -keyalg RSA `
    -keysize 2048 `
    -validity 10000 `
    -dname 'CN=EasyRead, OU=Personal, O=EasyRead, L=CN, S=CN, C=CN'
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$BuildToolsDir = Get-ChildItem (Join-Path $AndroidSdk 'build-tools') -Directory |
  Sort-Object Name -Descending |
  Select-Object -First 1 -ExpandProperty FullName
$Zipalign = Join-Path $BuildToolsDir 'zipalign.exe'
$Apksigner = Join-Path $BuildToolsDir 'apksigner.bat'

Write-Host "==> 4/4 Zipalign & Sign Release APK -> $OutApk"
$AlignedApk = Join-Path $env:TEMP "EasyRead-${Version}-aligned.apk"
Remove-Item -Force $AlignedApk, $OutApk, "$OutApk.idsig" -ErrorAction SilentlyContinue

& $Zipalign -f -p 4 $RawApk $AlignedApk
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& $Apksigner sign `
  --ks $KeystorePath `
  --ks-pass "pass:$KeyPass" `
  --key-pass "pass:$KeyPass" `
  --ks-key-alias $KeyAlias `
  --out $OutApk `
  $AlignedApk
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Remove-Item -Force $AlignedApk, "$OutApk.idsig" -ErrorAction SilentlyContinue

Write-Host ''
Write-Host "==> Done! Signed Android Release APK ready:"
Get-Item $OutApk | Format-Table Name, @{N='SizeMB';E={[math]::Round($_.Length/1MB,2)}}, FullName
