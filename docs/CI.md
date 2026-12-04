# Coquina (Expo) CI and releases

Full auto (Todd, 2026-11-29): a merge to `main` tests, then ships. Store builds are automatic too; production waits for
one approval (Todd, 2026-12-04). The store pipeline is described in [STORE-RELEASES.md](STORE-RELEASES.md).

| Trigger | Workflow | What it does |
|---|---|---|
| Every push, every pull request | `ci.yml` | `npm ci`, core tests (vitest), typecheck, lint, store-release script tests. Ships nothing |
| Push to `main` | `release.yml` > ota | CI, then an EAS Update to the **preview** channel (the internal `.dev` builds) |
| Push to `main`, `OTA_PRODUCTION` not `off` | `release.yml` > ota | also an EAS Update to the **production** channel |
| After `release` on `main` | `store-build.yml` | plan: did the runtime fingerprint change since the last store build? With `STORE_RELEASES` = `on`: EAS builds that platform and submits it to **Play internal** / **TestFlight**, then starts store-production |
| Started by store-build (or by hand) | `store-production.yml` | release-ready summary, then **waits for Todd's approval** (environment `store-production`): Android to production at 20 %, iPhone to App Review with phased release |
| Every 6 hours (or by hand) | `store-rollout.yml` | Play staged rollout to 100 % after ~72 h; halt / resume / complete |

## STORE_RELEASES

Off until Todd turns it on after the one-time setup in [STORE-RELEASES.md](STORE-RELEASES.md). Off = store-build only
reports what it would do; nothing is built or sent. It is also the kill switch.

## Release practices
1. **Store releases follow the native side**: a change to the runtime fingerprint gets a store build automatically;
   EAS owns the build number and the pipeline picks the version (STORE-RELEASES.md). No bump PRs.
2. **OTA is for JS-only changes**: `runtimeVersion` uses the fingerprint policy, so an update reaches only builds with
   the same native code. A native change gets a store build automatically.
3. **Backward-compatible server**: the Firebase project is shared with the Flutter app and the website.
4. **Feature flags**: ship unfinished work switched off (Remote Config or a Firestore config doc).
5. **Rollback**: `eas update:rollback` (or republish the previous update on expo.dev > Updates); Play internal >
   previous release; a production rollout: store-rollout > halt.

## Credentials (names only)

| Where | Name | What |
|---|---|---|
| GitHub secret | `EXPO_TOKEN` | robot token of the `bluegrass-digital-strategies` Expo organization |
| GitHub secret | `GOOGLE_SERVICES_JSON_BASE64` | `google-services.json`, base64 (the same value as in Merpenduous/coquina) |
| GitHub secret | `GOOGLE_SERVICES_PLIST_BASE64` | `GoogleService-Info.plist`, base64 |
| GitHub secret | `PLAY_SERVICE_ACCOUNT_JSON` | Play service account JSON key (production promotion, rollout, crash check) |
| GitHub secret | `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`, `ASC_API_KEY_P8` | App Store Connect team key, role App Manager (version, App Review, phased release) |
| GitHub variable | `STORE_RELEASES` | `on` to run store builds and production promotion (the kill switch) |
| GitHub variable | `STORE_ROLLOUT_HALT` and the other `STORE_*` | see STORE-RELEASES.md |
| GitHub environment | `store-production` | required reviewer: Todd (the production gate) |
| expo.dev > coquina > Credentials > Android | upload keystore | the SAME upload key as the Flutter app (Play rejects any other) |
| expo.dev > coquina > Credentials > Android | Google service account key | JSON key of `coquina-play-upload@recipe-14bb2` (needs testing and production release permissions in Play Console) |
| expo.dev > Credentials > iOS | App Store Connect API key | for EAS Submit (TestFlight) |
| expo.dev > coquina > Environment variables (production + preview) | `GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICES_PLIST` | file variables; `app.config.ts` reads them for EAS builds |

## Free-tier budget
GitHub Actions: a CI run is ~3-5 minutes (free on a public repo). EAS free plan (expo.dev/pricing, 2026-12-04): up to 15
Android and 15 iOS builds a month, low-priority queue, 45-minute build timeout, updates for up to 1,000 monthly users.
Store builds run only when the runtime fingerprint changes, at most `STORE_MAX_WEEKLY_BUILDS` (4) per platform a week.
