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

Store keys live only in two GitHub **environments**, never in repository secrets (see "Where the keys live"):
`store-production` (required reviewer) for the promotion, `store-rollout` (main only, no reviewer) for the rollout and
the version lookup.

## When a store build happens

Only when the **runtime fingerprint** of the merged commit is not in a store yet. The fingerprint is computed exactly
as `eas update --environment production` computes it (`eas fingerprint:generate --environment production`, with the same
Firebase files), and compared with the list below. eas-cli prints an "Environment variables ... loaded from the
"production" environment" line before its JSON even with `--json`, so every eas-cli JSON output is written to a file and
read by `cli.mjs` from where the JSON starts (`parseJsonOutput`). The run summary says, per platform, "no build needed"
with the reason (e.g. "same native code as store build 1014 (baseline)") or "needs a store build".

- `tools/store-release/baseline.json`: build 1014, made on the PC (EAS never saw the Android one);
- every EAS `production` build that did not error or get canceled (queued ones count), by its fingerprint or by the
  `ci-fp=<hash>` tag the pipeline writes in the build message.

The build number and the version are **not** fingerprint sources (`@expo/fingerprint`'s default preset skips
`ExpoConfigVersions` and `EasJson`), so bumping them never strands over-the-air updates.

Budget: at most `STORE_MAX_WEEKLY_BUILDS` (default **3**) production builds per platform in any 7 days (builds made by
hand count too). The EAS free plan (expo.dev/pricing, checked 2026-12-04) allows "Up to 15 Android and 15 iOS builds"
a month, with a low-priority queue and a 45-minute build timeout. With 3 in any 7 days, any 31 days hold at most 5 x 3 =
15, so the automatic builds alone stay within the monthly iOS limit. Development and preview builds use the same quota:
leave room for them, or set the variable lower. `force` on Run workflow goes past the budget.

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
3. **Review deployments > Approve** (or Reject: nothing reaches production). The approval can come days later (GitHub
   waits up to 30 days); the promotion reads `STORE_RELEASES` again when it starts, so turning the kill switch off
   after the prompt still stops it.

The summary does not show the Play internal / TestFlight status any more: that job holds no store key on purpose. The
promotion itself refuses a versionCode that is not on Play internal and waits for TestFlight processing.

### When one platform's build failed

`handoff` starts store-production only when EVERY platform in the run built and reached its test track. If one failed
(e.g. iPhone), there is no production prompt for the one that worked either. Recovery: fix or re-run the failed one
(store-build > Run workflow with `force` = that platform), or send the good one alone: Actions > store-production > Run
workflow on `main` with `version`, and only `android_version_code` (or only `ios_build_number`) from the store-build
run's summary, plus `sha`. It then waits for approval as usual.

## Switches

| Name | Where | What |
|---|---|---|
| `STORE_RELEASES` | repo variable | `on` = the pipeline acts. Anything else: no store builds (plan only, as a dry run), promotion refuses, rollout never advances. **The kill switch.** |
| `STORE_ROLLOUT_HALT` | repo variable | `on` = the next rollout run halts Play and pauses the iPhone phased release. Works even with STORE_RELEASES off. |
| store-rollout > Run workflow | Actions | `halt`, `resume`, `complete`, `status` right now |
| `STORE_ROLLOUT_START` | repo variable | first production fraction, default `0.2` |
| `STORE_ROLLOUT_HOURS` | repo variable | hours before 100 %, default `72` |
| `STORE_MAX_CRASH_RATE` | repo variable | user-perceived crash rate that halts, default `0.0109` (Play's bad-behaviour line) |
| `STORE_MAX_WEEKLY_BUILDS` | repo variable | default `3` per platform per 7 days (at most 15 a month: the EAS free plan's iOS limit) |
| `STORE_WHATS_NEW` | repo variable | "What's New" / release notes text, default "Bug fixes and improvements." |
| `OTA_PRODUCTION` | repo variable | `off` stops production over-the-air updates (release.yml, unchanged) |

Every script takes `--dry-run`; store-production and store-rollout have a `dry_run` box on Run workflow. A dry run reads
the stores and prints every change instead of making it.

## Rollout and crash check

`store-rollout` only advances a rollout this pipeline started: the staged versionCode must match a **successful,
non-dry store-production run on main** that sent it. The 72 h clock starts when that run finished. A staged rollout
started by hand in Play Console (no such run) is left alone: never raised, never completed, never crash-halted. The
halt flag (`STORE_ROLLOUT_HALT` = `on`) still halts any staged rollout, including a manual one.

For a rollout it manages, it asks the Play Developer Reporting API for the user-perceived crash rate of the rolling
versionCode (last 7 days, at least 50 users). Too high: it halts and the run fails, so GitHub emails it. When that API
is not enabled or the service account cannot read it, the run says so and relies on the halt flag.

## Where the keys live

| Key | Where | Can do |
|---|---|---|
| Play upload key (keystore) | EAS credentials | signs the Android build |
| `coquina-play-upload@recipe-14bb2` JSON key | EAS credentials (EAS Submit) | **testing tracks only** (Play internal). Never production |
| A SEPARATE production Play service account, JSON key | environment secret `PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON` in `store-production` and `store-rollout` | Play production track: promotion, rollout, halt; crash data |
| App Store Connect key for EAS Submit | EAS credentials | TestFlight uploads |
| App Store Connect team key, App Manager, for production | environment secrets `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`, `ASC_API_KEY_P8` in `store-production` and `store-rollout` | App Review submission, phased release pause / resume, the next version |

None of these may be a **repository** (or organization) secret: every workflow job could read it. The jobs without an
environment check that: store-production's `ready` refuses, store-build and store-rollout warn, naming the secret (never
its value). The same production keys sit in `store-rollout` because the rollout job needs them without a reviewer;
that environment is limited to `main` and both workflows refuse to use it otherwise. A malformed key fails with a fixed
message; no error prints any part of a key.

**Residual risk (owner's decision).** Anyone who can push to `main` can change these workflows, and a changed workflow
on `main` can use the `store-rollout` environment's keys without any approval (the environments protect against other
branches and against skipping the reviewer, not against a new workflow on `main`). Automation that can merge to `main`
can do the same if its token may change workflow files. Recommendation: give agent and automation tokens (fine-grained
tokens, GitHub App installations) no **Workflows** permission, so they cannot change `.github/workflows/*`, and keep
workflow changes to PRs a person reviews. Whether to restrict this is the owner's decision; until then this risk stands.


## One-time setup (the owner, in this order)

1. `eas credentials -p android` (in apps/mobile) > production > Keystore > upload the Flutter upload keystore (the one
   `coquina_flutter\android\keystore.properties` names) and type its passwords. Play accepts no other key.
2. **Testing-track Play account (EAS).** Play Console > Users and permissions > `coquina-play-upload@recipe-14bb2`:
   "Release apps to testing tracks" and "View app information (read-only)" ONLY. If it already has "Release to
   production, exclude devices, and use Play App Signing", remove that. `eas credentials -p android` > production >
   Google Service Account > its JSON key (EAS Submit, Play internal).
3. **Production Play account (GitHub only).** Google Cloud console, project `recipe-14bb2` > IAM > Service accounts >
   create a separate one (e.g. `coquina-play-release`), JSON key. Play Console > Users and permissions > invite it:
   "Release to production, exclude devices, and use Play App Signing" and "View app information (read-only)".
   Optional: enable the *Google Play Developer Reporting API* in that project (crash check). This key goes ONLY into
   the environment secrets (step 6), never into EAS; delete the downloaded file afterwards.
4. **App Store Connect.** The key EAS Submit uses for TestFlight stays in EAS (`eas credentials -p ios` > production >
   App Store Connect API Key). For production, App Store Connect > Users and Access > Integrations > Team Keys: a
   separate key, role **App Manager**; download the `.p8`. It goes ONLY into the environment secrets (step 6), never
   into EAS.
5. **Environments first, before any secret.** GitHub > Settings > Environments:
   - `store-production`: Required reviewers = you; "Prevent self-review" **off**; Deployment branches = Selected
     branches, `main` only; "Allow administrators to bypass configured protection rules" **off**.
   - `store-rollout`: no reviewer; Deployment branches = Selected branches, `main` only; "Allow administrators to
     bypass configured protection rules" **off**.
   store-production refuses to promote, and store-rollout / store-build refuse to use `store-rollout`, unless the
   environment is set up this way (`cli.mjs gate`).
6. **Environment secrets** (Settings > Environments > the environment > Environment secrets), in BOTH environments:
   `PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON` (step 3's JSON key text), `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`,
   `ASC_API_KEY_P8` (step 4's `.p8` text). Under Secrets and variables > Actions > **Repository secrets** there must be
   none of these, nor an older `PLAY_SERVICE_ACCOUNT_JSON`: delete any. `EXPO_TOKEN`,
   `GOOGLE_SERVICES_JSON_BASE64`, `GOOGLE_SERVICES_PLIST_BASE64` stay repository secrets (no store access).
7. Play Console: once 2.0.0 (1014) is published, turn **managed publishing off** (Publishing overview). The GitHub
   approval is the human check; with managed publishing on, every production change would also wait for a Publish
   click in Play Console (raising a staged rollout to 100 % is the exception).
8. Check: Actions > store-production > Run workflow on `main` with `dry_run`, a `version` and the build numbers now on
   Play internal / TestFlight; approve it. It reads the stores and prints every change without making it. Actions >
   store-rollout > Run workflow > `status`.
9. Set `STORE_RELEASES` = `on`.

## Limits and notes

- **A half-finished App Store submission.** If a promotion stopped after adding the version to a review submission but
  before sending it, the version shows READY_FOR_REVIEW. Approving again with the SAME version and build sends that
  submission. Anything else (another version, or another build attached) is refused with the fix: App Store Connect >
  Coquina > App Review, submit the draft or remove the version from it, then run store-production again.
- Pinned: the actions in store-*.yml are pinned to commit SHAs (version in a comment) and eas-cli to one version
  (`eas-version`). Bump them on purpose, in a PR.

- Required reviewers on GitHub Free work only on **public** repos. On a private Free repo the gate check fails safe (no
  promotion) and the gate needs replacing.
- Production over-the-air updates (release.yml) do not pass through this gate: a JS-only merge reaches every store
  user right away unless `OTA_PRODUCTION` = `off`.
- Scheduled workflows stop after 60 days without repository activity (GitHub); a merge restarts them.
- Stays manual: store listings, screenshots, privacy labels / data safety, in-app purchase products, agreements, App
  Review replies and rejections.
