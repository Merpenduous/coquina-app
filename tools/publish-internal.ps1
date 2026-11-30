# Uploads a Coquina (Expo) release bundle (.aab) to Google Play's INTERNAL testing track, and nothing else. A copy of
# the Flutter app's tools/publish-internal.ps1 with the version read from apps/mobile/app.config.ts.
#
#   powershell -File tools\build-short-path.ps1 bundleRelease -Variant production -PlaySigned
#   pwsh -NoProfile -File tools\publish-internal.ps1 -Aab <path to .aab> -Confirm 2.0.0
#
# Guards (do not loosen them):
# - The track is hard-wired to "internal". There is no parameter for it.
# - -Confirm must equal VERSION in app.config.ts, and BUILD there is the versionCode Play must report back for the
#   uploaded bundle (always above the Flutter app's, which stays below 1000).
# - Credentials: the Play service-account key is decrypted from DPAPI %USERPROFILE%\.claude\secrets\coquina-play-key.dpapi
#   inside this process only. It is never printed, written to disk or passed on a command line.
# - -DryRun authenticates and opens an edit, then deletes it without uploading.
#
# Needs PowerShell 7 (RSA.ImportFromPem). Todd's standing approval, 2026-11-25: "all builds are auto-approved. if you
# make it, push it." This script is the internal-track-only way to do that.
param(
    [Parameter(Mandatory)][string]$Aab,
    [Parameter(Mandatory)][string]$Confirm,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$package = 'digital.bluegrass.coquina'
$track = 'internal'
$root = Split-Path -Parent $PSScriptRoot

if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Run with pwsh (PowerShell 7).' }
if (-not (Test-Path -LiteralPath $Aab)) { throw "No bundle at $Aab" }
$config = Join-Path $root 'apps\mobile\app.config.ts'
$mv = Select-String -Path $config -Pattern "^const VERSION = '([0-9.]+)';" | Select-Object -First 1
$mb = Select-String -Path $config -Pattern '^const BUILD = ([0-9]+);' | Select-Object -First 1
if (-not $mv -or -not $mb) { throw 'Could not read VERSION / BUILD from app.config.ts' }
$versionName = $mv.Matches[0].Groups[1].Value
$versionCode = [int]$mb.Matches[0].Groups[1].Value
if ($versionCode -lt 1000) { throw "Refusing: BUILD $versionCode is not above the Flutter app's codes (1000 and up)." }
if ($Confirm -ne $versionName) { throw "Refusing: -Confirm '$Confirm' does not match VERSION '$versionName' in app.config.ts." }
Write-Host "Publishing $package $versionName ($versionCode) to the $track track from $Aab"

function ConvertTo-B64Url([byte[]]$b) { [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_') }

$blob = Join-Path $env:USERPROFILE '.claude\secrets\coquina-play-key.dpapi'
$ss = Get-Content -LiteralPath $blob -Raw | ConvertTo-SecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) | ConvertFrom-Json }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$header = ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes('{"alg":"RS256","typ":"JWT"}'))
$claims = @{ iss = $key.client_email; scope = 'https://www.googleapis.com/auth/androidpublisher'
    aud = 'https://oauth2.googleapis.com/token'; iat = $now; exp = $now + 3000 } | ConvertTo-Json -Compress
$unsigned = "$header." + (ConvertTo-B64Url ([Text.Encoding]::UTF8.GetBytes($claims)))
$rsa = [Security.Cryptography.RSA]::Create()
try {
    $rsa.ImportFromPem($key.private_key)
    $sig = $rsa.SignData([Text.Encoding]::UTF8.GetBytes($unsigned), [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
} finally { $rsa.Dispose() }
$jwt = "$unsigned." + (ConvertTo-B64Url $sig)
$key = $null
$token = (Invoke-RestMethod -Method Post -Uri 'https://oauth2.googleapis.com/token' -ContentType 'application/x-www-form-urlencoded' `
        -Body @{ grant_type = 'urn:ietf:params:oauth:grant-type:jwt-bearer'; assertion = $jwt }).access_token
$jwt = $null
$auth = @{ Authorization = "Bearer $token" }
$api = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/$package"

$edit = Invoke-RestMethod -Method Post -Uri "$api/edits" -Headers $auth -ContentType 'application/json' -Body '{}'
$editId = $edit.id
Write-Host "Opened edit."
try {
    if ($DryRun) {
        $t = Invoke-RestMethod -Method Get -Uri "$api/edits/$editId/tracks/$track" -Headers $auth
        Write-Host "Dry run OK. Current $track releases: $(($t.releases | ForEach-Object { "$($_.name) [$($_.versionCodes -join ',')] $($_.status)" }) -join '; ')"
        return
    }
    $upload = Invoke-RestMethod -Method Post -Headers $auth -ContentType 'application/octet-stream' -InFile $Aab `
        -Uri "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/$package/edits/$editId/bundles?uploadType=media" `
        -TimeoutSec 1800
    if ([int]$upload.versionCode -ne $versionCode) {
        throw "Refusing: Play read versionCode $($upload.versionCode) from the bundle, app.config.ts says $versionCode."
    }
    Write-Host "Uploaded bundle, versionCode $($upload.versionCode)."
    $body = @{ track = $track; releases = @(@{ name = $versionName; versionCodes = @("$versionCode"); status = 'completed' }) } |
        ConvertTo-Json -Depth 5
    $null = Invoke-RestMethod -Method Put -Uri "$api/edits/$editId/tracks/$track" -Headers $auth -ContentType 'application/json' -Body $body
    $null = Invoke-RestMethod -Method Post -Uri "$api/edits/${editId}:commit" -Headers $auth
    $editId = $null
    Write-Host "Committed: $versionName ($versionCode) is rolling out on the $track track."
}
finally {
    if ($editId) { try { $null = Invoke-RestMethod -Method Delete -Uri "$api/edits/$editId" -Headers $auth } catch { } ; Write-Host 'Edit discarded.' }
    $token = $null
}
