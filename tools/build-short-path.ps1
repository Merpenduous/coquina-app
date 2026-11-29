# Builds the Android app from a short-path clone (default D:\cqb). React Native's CMake step fails under the real
# repo path (D:\VS_Claude\BluegrassDigital\Recipe\Claude\coquina-app\...): ninja's object paths pass Windows' 260-char
# limit, and a junction does not help because Gradle resolves it to the long path. The clone is a build folder only:
# it is reset to this repo's HEAD each time; never edit or commit there.
#
#   powershell -File tools\build-short-path.ps1 assembleRelease        (the .dev app, JS embedded, debug-signed)
#   powershell -File tools\build-short-path.ps1 assembleDebug
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [string]$Dir = 'D:\cqb',
    [string]$Variant = 'development'
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path (Join-Path $Dir '.git'))) {
    git clone -q $repo $Dir
}
Push-Location $Dir
try {
    git fetch -q $repo HEAD
    git reset -q --hard FETCH_HEAD
    git clean -q -fdx -e node_modules -e apps/mobile/android
    npm ci --no-audit --no-fund | Out-Null
    Copy-Item (Join-Path $repo 'apps\mobile\google-services.json') (Join-Path $Dir 'apps\mobile\google-services.json') -Force
    Push-Location apps\mobile
    try {
        $env:APP_VARIANT = $Variant
        # RevenueCat's PUBLIC Android SDK key, from the Flutter app's own build defines when the environment has none
        # (app.config.ts puts it in `extra`; without it packs are simply not on sale in the build). Never printed.
        if (-not $env:REVENUECAT_ANDROID_KEY) {
            $defines = Join-Path (Split-Path -Parent $repo) 'coquina_flutter\android-dart-defines.json'
            if (Test-Path $defines) {
                $k = (Get-Content $defines -Raw | ConvertFrom-Json).REVENUECAT_ANDROID_KEY
                if ($k) { $env:REVENUECAT_ANDROID_KEY = $k }
            }
        }
        npx expo prebuild --platform android --no-install | Out-Null
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}
& powershell -NoProfile -File (Join-Path $Dir 'tools\gradle-locked.ps1') $Task
exit $LASTEXITCODE
