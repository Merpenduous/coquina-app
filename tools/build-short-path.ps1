# Builds the Android app from a short-path clone (default D:\cqb). React Native's CMake step fails under the real
# repo path (D:\VS_Claude\BluegrassDigital\Recipe\Claude\coquina-app\...): ninja's object paths pass Windows' 260-char
# limit, and a junction does not help because Gradle resolves it to the long path. The clone is a build folder only:
# it is reset to this repo's HEAD each time; never edit or commit there.
#
#   powershell -File tools\build-short-path.ps1 assembleRelease        (the .dev app, JS embedded, debug-signed)
#   powershell -File tools\build-short-path.ps1 assembleDebug
#   powershell -File tools\build-short-path.ps1 bundleRelease -Variant production -PlaySigned
#       (the store app, digital.bluegrass.coquina, signed with the SAME upload key as the Flutter app, which Play
#        expects. The key's path and alias come from coquina_flutter\android\keystore.properties and its password from
#        the DPAPI secret that file names. The password reaches Gradle only through this process's environment as an
#        injected signing property: never printed, never on a command line, never written to disk.)
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [string]$Dir = 'D:\cqb',
    [string]$Variant = 'development',
    [switch]$PlaySigned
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
    # Re-check out every file under .gitattributes, so the native folders the runtime fingerprint hashes are LF as on
    # GitHub's Linux runners even when this clone was first checked out with CRLF (else no CI update fits the build).
    git rm -q -r --cached .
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
        # Switching between the .dev and the store app changes the package: the store app starts the native project over.
        if ($Variant -eq 'development') { npx expo prebuild --platform android --no-install | Out-Null }
        else { npx expo prebuild --platform android --no-install --clean | Out-Null }
        # CMake 3.31's ninja (1.12) understands long paths; 3.22's does not, and react-native-safe-area-context's
        # codegen objects pass 260 characters even from D:\cqb (314 measured). Use the newest SDK CMake when present.
        $cmake = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Android\Sdk\cmake') -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } | Select-Object -Last 1
        if ($cmake -and [version]$cmake.Name -ge [version]'3.31.0') {
            Set-Content -Path android\local.properties -Encoding ascii -Value ("cmake.dir=" + ($cmake.FullName -replace '\\', '/' -replace ':', '\:'))
        }
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}
$signing = @('store.file', 'store.password', 'key.alias', 'key.password') | ForEach-Object { "ORG_GRADLE_PROJECT_android.injected.signing.$_" }
if ($PlaySigned) {
    $props = Join-Path (Split-Path -Parent $repo) 'coquina_flutter\android\keystore.properties'
    if (-not (Test-Path $props)) { throw "No $props (the upload key's details live there)." }
    $kv = @{}
    Get-Content $props | Where-Object { $_ -match '^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$' } | ForEach-Object { $kv[$Matches[1]] = $Matches[2] }
    if (-not $kv.storeFile -or -not (Test-Path $kv.storeFile)) { throw 'The upload keystore named in keystore.properties does not exist.' }
    $blob = Join-Path $env:USERPROFILE ".claude\secrets\$($kv.passwordSecret).dpapi"
    $ss = Get-Content -LiteralPath $blob -Raw | ConvertTo-SecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
    try { $pw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    Set-Item -Path "env:$($signing[0])" -Value $kv.storeFile
    Set-Item -Path "env:$($signing[1])" -Value $pw
    Set-Item -Path "env:$($signing[2])" -Value $kv.keyAlias
    Set-Item -Path "env:$($signing[3])" -Value $pw
    $pw = $null
}
try {
    & powershell -NoProfile -File (Join-Path $Dir 'tools\gradle-locked.ps1') $Task
    $code = $LASTEXITCODE
} finally {
    foreach ($n in $signing) { Remove-Item -Path "env:$n" -ErrorAction SilentlyContinue }
}
# The runtime fingerprint this bundle carries. An over-the-air update reaches it only when release.yml's update was
# published for the same fingerprint (the publish log prints its runtime version), so record it with the build.
$aab = Join-Path $Dir 'apps\mobile\android\app\build\outputs\bundle\release\app-release.aab'
if ($code -eq 0 -and $Task -like 'bundle*' -and (Test-Path $aab)) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($aab)
    try {
        $e = $zip.GetEntry('base/assets/fingerprint')
        if ($e) { $r = New-Object IO.StreamReader($e.Open()); try { Write-Host "Runtime fingerprint: $($r.ReadToEnd().Trim())" } finally { $r.Dispose() } }
        else { Write-Host 'No runtime fingerprint in the bundle: over-the-air updates are off in this build.' }
    } finally { $zip.Dispose() }
}
exit $code
