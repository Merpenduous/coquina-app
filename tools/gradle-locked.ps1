# Runs one Gradle build of the Expo app's generated android\ project under the SAME machine-wide mutex as the Kotlin
# app's gradle-locked.ps1 and the Flutter app's flutter-locked.ps1 (Global\RecipeAndroidGradle), so two Android
# builds never run at once on this ~16 GB PC. Output goes to a log file; the errors and the tail are printed, so the
# build is never killed by a closed pipe.
#
#   powershell -File tools\gradle-locked.ps1 assembleDebug        (APP_VARIANT=development is set: the .dev app)
#   powershell -File tools\gradle-locked.ps1 assembleRelease
#
# Install with `adb install -r <apk>` only (keeps data, fails safely). Never uninstall Coquina on a phone that has it
# from Play: that deletes recipe.db, settings and photos.
$GradleArgs = @($args)
if ($GradleArgs.Count -eq 0) {
    Write-Host 'Usage: tools\gradle-locked.ps1 assembleDebug'
    exit 2
}

$root = Split-Path -Parent $PSScriptRoot
$android = Join-Path $root 'apps\mobile\android'
if (-not (Test-Path (Join-Path $android 'gradlew.bat'))) {
    Write-Host "No generated android\ project: run 'npx expo prebuild --platform android' in apps\mobile first."
    exit 1
}
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ("gradle-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))

if ($GradleArgs -match 'Debug') { $env:APP_VARIANT = 'development' }

$mutex = [System.Threading.Mutex]::new($false, 'Global\RecipeAndroidGradle')
$owned = $false
try {
    Write-Host 'Waiting for the Android build lock...'
    try { $owned = $mutex.WaitOne() } catch [System.Threading.AbandonedMutexException] { $owned = $true }
    Write-Host "Building: gradlew $($GradleArgs -join ' ')  (log: $log)"
    Push-Location $android
    try {
        & .\gradlew.bat @GradleArgs --no-daemon *> $log
        $code = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    Select-String -Path $log -Pattern 'FAILURE|error:|What went wrong' -Context 0, 4 | Select-Object -First 20 | ForEach-Object { $_.ToString() }
    Get-Content $log -Tail 15
    Write-Host "gradlew exited $code"
    exit $code
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
