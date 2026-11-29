# Coquina (Expo) CI and releases

Full auto (Todd, 2026-11-29): a merge to `main` tests, then ships. Nobody presses anything.

| Trigger | Workflow | What it does |
|---|---|---|
| Every push, every pull request | `ci.yml` | `npm ci`, core tests (vitest), typecheck of core + mobile. Ships nothing |
| Push to `main` | `release.yml` > ota | CI, then an EAS Update to the **preview** channel (the internal `.dev` builds) |
| Push to `main`, `STORE_RELEASES` = `on` | `release.yml` > ota | also an EAS Update to the **production** channel |
| Push to `main` that changes `BUILD` in `apps/mobile/app.config.ts`, `STORE_RELEASES` = `on` | `release.yml` > store | EAS builds Android + iPhone (`production` profile) and submits them: Android to **Play internal**, iPhone to **TestFlight** |

Never automatic: Play closed/open/production, App Store review. Those stay by hand (beta tracks first, staged rollout
in Play Console). Until the one-time setup below is done, `release.yml` skips itself with a notice instead of failing.

## Why STORE_RELEASES is off

The Expo app ships as an update to the Flutter app: same package and bundle id, build numbers from 1000 (Flutter is at
144). The first Expo upload to Play internal or TestFlight replaces the Flutter build for every tester. Turn
`STORE_RELEASES` on (Settings > Secrets and variables > Actions > Variables) when the Expo app reaches parity.

## Release practices
1. **Bundle store releases**: bump `BUILD` (and `VERSION`) in `app.config.ts` only when a release is ready.
2. **OTA is for JS-only changes**: `runtimeVersion` uses the fingerprint policy, so an update reaches only builds with
   the same native code. A native change needs a store build (bump `BUILD`).
3. **Backward-compatible server**: the Firebase project is shared with the Flutter app and the website.
4. **Feature flags**: ship unfinished work switched off (Remote Config or a Firestore config doc).
5. **Rollback**: `eas update:rollback` (or republish the previous update on expo.dev > Updates); Play internal >
   previous release.

## Credentials (names only)

| Where | Name | What |
|---|---|---|
| GitHub secret | `EXPO_TOKEN` | robot token of the `bluegrass-digital-strategies` Expo organization |
| GitHub secret | `GOOGLE_SERVICES_JSON_BASE64` | `google-services.json`, base64 (the same value as in Merpenduous/coquina) |
| GitHub variable | `STORE_RELEASES` | `on` to ship production updates and store builds |
| GitHub variable | `ASC_APP_ID` | App Store Connect Apple ID of Coquina (a number) |
| expo.dev > coquina > Credentials > Android | upload keystore | the SAME upload key as the Flutter app (Play rejects any other) |
| expo.dev > coquina > Credentials > Android | Google service account key | JSON key of `coquina-play-upload@recipe-14bb2` (already "Release to testing tracks" in Play Console) |
| expo.dev > Credentials > iOS | App Store Connect API key | the `.p8` Codemagic uses |
| expo.dev > coquina > Environment variables (production + preview) | `GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICES_PLIST` | file variables; `app.config.ts` reads them for EAS builds |

## Free-tier budget
GitHub Actions: a CI run is ~3-5 minutes. EAS free plan: about 30 builds a month (at most 15 iPhone) (low priority queue), and
updates for up to 1,000 monthly users; store builds run only on a `BUILD` bump.
