# Store releases: automatic builds, one tap for production

Todd, 2026-12-04: "I'd rather be full auto than touching it constantly. I can accept some risk", then "I'm ok to do 15
minutes of work each morning to keep things safe and simple." So: test tracks are fully automatic, production waits
for one approval in GitHub, and the staged rollout finishes by itself.

```
merge to main
  release.yml          CI, then over-the-air updates (JS-only changes, unchanged)
  store-build.yml      plan:  runtime fingerprint of main vs. the last store build, per platform
                       build: only a platform whose native side changed -> EAS cloud build + submit
                              Android -> Play internal, iPhone -> TestFlight              (automatic)
                       hands off to
  store-production.yml ready:   release-ready summary (PRs, fingerprints, test-track status)
                       promote: environment store-production, required reviewer -> ONE TAP
                                Android -> Production, staged 20 %
                                iPhone -> App Review, release automatically, phased release
  store-rollout.yml    every 6 h: 20 % -> 100 % after ~72 h unless halted or crashing
```

## When a store build happens

Only when the **runtime fingerprint** of the merged commit is not in a store yet. The fingerprint is computed exactly
as `eas update --environment production` computes it (`eas fingerprint:generate --environment production`, with the same
Firebase files), and compared with:

- `tools/store-release/baseline.json`: build 1014, made on the PC (EAS never saw the Android one);
- every EAS `production` build that did not error or get canceled (queued ones count), by its fingerprint or by the
  `ci-fp=<hash>` tag the pipeline writes in the build message.

The build number and the version are **not** fingerprint sources (`@expo/fingerprint`'s default preset skips
`ExpoConfigVersions` and `EasJson`), so bumping them never strands over-the-air updates.

Budget: at most `STORE_MAX_WEEKLY_BUILDS` (default 4) automatic builds per platform per 7 days. EAS free plan: up to 15
Android and 15 iOS builds a month (expo.dev/pricing).

## Build numbers and versions

- **Build number: EAS owns it** (`eas.json`: `cli.appVersionSource: remote`, `production.autoIncrement: true`). The first
  cloud build starts from BUILD in app.config.ts (1014) and makes 1015. EAS writes it into every iOS target, the share
  extension included. `BUILD` in app.config.ts is now only the floor for the PC's Gradle fallback
  (`tools/build-short-path.ps1 -PlaySigned`): before using that, set BUILD above `eas build:version:get -p android`.
- **Version (2.0.x)**: Apple closes a version's build train once it is approved or released. `store-build` asks App
  Store Connect: an editable version (Prepare for Submission, rejected) is reused, otherwise the next patch above the
  newest one with Apple; never below VERSION in app.config.ts. It is written into the CI checkout only (app.config.ts
  and targets/share/Info.plist), never committed. Without the App Store Connect key, VERSION is used as is.

## The morning check

1. GitHub notifies you: "store-production … is waiting for your review" (email and GitHub mobile).
2. Open the run. The **Release ready** job's summary lists the PRs since the last store build, the fingerprints, and
   whether Play internal / TestFlight have the build. Optionally install it from internal testing / TestFlight.
3. **Review deployments > Approve** (or Reject: nothing reaches production).

## Switches

| Name | Where | What |
|---|---|---|
| `STORE_RELEASES` | repo variable | `on` = the pipeline acts. Anything else: no store builds (plan only, as a dry run), promotion refuses, rollout never advances. **The kill switch.** |
| `STORE_ROLLOUT_HALT` | repo variable | `on` = the next rollout run halts Play and pauses the iPhone phased release. Works even with STORE_RELEASES off. |
| store-rollout > Run workflow | Actions | `halt`, `resume`, `complete`, `status` right now |
| `STORE_ROLLOUT_START` | repo variable | first production fraction, default `0.2` |
| `STORE_ROLLOUT_HOURS` | repo variable | hours before 100 %, default `72` |
| `STORE_MAX_CRASH_RATE` | repo variable | user-perceived crash rate that halts, default `0.0109` (Play's bad-behaviour line) |
| `STORE_MAX_WEEKLY_BUILDS` | repo variable | default `4` per platform |
| `STORE_WHATS_NEW` | repo variable | "What's New" / release notes text, default "Bug fixes and improvements." |
| `OTA_PRODUCTION` | repo variable | `off` stops production over-the-air updates (release.yml, unchanged) |

Every script takes `--dry-run`; store-production and store-rollout have a `dry_run` box on Run workflow. A dry run reads
the stores and prints every change instead of making it.

## Crash check

`store-rollout` asks the Play Developer Reporting API for the user-perceived crash rate of the rolling versionCode
(last 7 days, at least 50 users). Too high: it halts and the run fails, so GitHub emails it. When that API is not
enabled or the service account cannot read it, the run says so and relies on the halt flag. The 72 h clock starts on
the first day Play reports users on the new build (Google's review time does not count), or without that data when the
approval run finished.

## One-time setup (Todd)

1. `eas credentials -p android` (in apps/mobile) > production > Keystore > upload the Flutter upload keystore (the one
   `coquina_flutter\android\keystore.properties` names) and type its passwords. Play accepts no other key.
2. Play Console > Users and permissions > the service account: "Release apps to testing tracks", "Release to
   production, exclude devices, and use Play App Signing", "View app information (read-only)". Optional: enable the
   *Google Play Developer Reporting API* in its Google Cloud project (crash check).
3. `eas credentials -p android` > production > Google Service Account > upload its JSON key (EAS Submit).
4. App Store Connect > Users and Access > Integrations > Team Keys: a key with role **App Manager**; download the `.p8`.
   `eas credentials -p ios` > production > App Store Connect API Key > use it for EAS Submit.
5. GitHub > Settings > Secrets and variables > Actions > secrets: `PLAY_SERVICE_ACCOUNT_JSON` (the JSON key's text),
   `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`, `ASC_API_KEY_P8` (the `.p8` file's text). `EXPO_TOKEN`,
   `GOOGLE_SERVICES_JSON_BASE64`, `GOOGLE_SERVICES_PLIST_BASE64` already exist.
6. GitHub > Settings > Environments > New environment `store-production`: Required reviewers = you; "Prevent
   self-review" off; Deployment branches = Selected, `main`. store-production refuses to promote while this
   environment has no required reviewer.
7. Play Console: once 2.0.0 (1014) is published, turn **managed publishing off** (Publishing overview). The GitHub
   approval is the human check; with managed publishing on, every production change would also wait for a Publish
   click in Play Console (raising a staged rollout to 100 % is the exception).
8. Set `STORE_RELEASES` = `on`.

## Limits and notes

- Required reviewers on GitHub Free work only on **public** repos. On a private Free repo the gate check fails safe (no
  promotion) and the gate needs replacing.
- Production over-the-air updates (release.yml) do not pass through this gate: a JS-only merge reaches every store
  user right away unless `OTA_PRODUCTION` = `off`.
- Scheduled workflows stop after 60 days without repository activity (GitHub); a merge restarts them.
- Stays manual: store listings, screenshots, privacy labels / data safety, in-app purchase products, agreements, App
  Review replies and rejections.
