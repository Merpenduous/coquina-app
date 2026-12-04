#!/usr/bin/env node
// Store releases, the steps the store-*.yml workflows run. docs/STORE-RELEASES.md explains the pipeline.
//
//   node tools/store-release/cli.mjs fingerprint --file fp.json     the hash from `eas fingerprint:generate --json` output
//   node tools/store-release/cli.mjs count-builds --builds builds.json
//   node tools/store-release/cli.mjs plan --platform android --fingerprint <hash> --builds builds.json [--force]
//   node tools/store-release/cli.mjs record-build --build build.json --platform android --fingerprint <hash>
//   node tools/store-release/cli.mjs key-scope [--fail]             store keys must not be repository secrets
//   node tools/store-release/cli.mjs version                       next marketing version (asks App Store Connect)
//   node tools/store-release/cli.mjs set-version --version 2.0.1   writes it into THIS checkout only (never committed)
//   node tools/store-release/cli.mjs remote-floor --remote remote.json   refuses an EAS counter below BUILD
//   node tools/store-release/cli.mjs gate --env env.json [--reviewer false --name store-rollout]   is the environment set up?
//   node tools/store-release/cli.mjs ready ...                     the release-ready summary
//   node tools/store-release/cli.mjs promote ... [--dry-run]       production: Play staged rollout, App Review
//                                                                  (refuses unless --store-releases on, or a dry run)
//   node tools/store-release/cli.mjs rollout --action advance|halt|resume|complete|status [--dry-run]
//
// Every change to a store is printed instead of made with --dry-run. Outputs go to $GITHUB_OUTPUT and the summary to
// $GITHUB_STEP_SUMMARY when those are set. Nothing here prints a key.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  DEFAULT_MAX_WEEKLY, crashFromRows, decideBuild, environmentGate, fingerprintHash, lastStoreCommit, nextMarketingVersion,
  normalizeBuildList, parseJsonOutput, prTitles, promotingRun, releaseReadySummary, rolloutDecision, stagedRelease,
  storeKeyScope,
} from './lib.mjs';
import { Play, hasPlayKey } from './play.mjs';
import { Asc, hasAscKey } from './asc.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const configPath = path.join(root, 'apps', 'mobile', 'app.config.ts');
const sharePlistPath = path.join(root, 'apps', 'mobile', 'targets', 'share', 'Info.plist');

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) out._.push(a);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = true;
  }
  return out;
}

const output = (name, value) => {
  console.log(`${name}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${String(value).replace(/\n/g, ' ')}\n`);
};
const summary = (md) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  else console.log(md);
};
const notice = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${msg}` : msg);
const warning = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : `warning: ${msg}`);
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
/** An eas-cli --json output file: it may start with plain lines (lib.mjs parseJsonOutput). */
const readEasJson = (p) => parseJsonOutput(readFileSync(p, 'utf8'));
const bool = (v) => v === true || v === 'true';

export function repoVersionAndBuild(text = readFileSync(configPath, 'utf8')) {
  const version = /^const VERSION = '([0-9.]+)';/m.exec(text)?.[1];
  const build = Number(/^const BUILD = (\d+);/m.exec(text)?.[1]);
  if (!version || !build) throw new Error('could not read VERSION / BUILD from apps/mobile/app.config.ts');
  return { version, build };
}

const commands = {
  // The runtime fingerprint from `eas fingerprint:generate --json` output (which can start with an
  // "Environment variables ... loaded" line). Prints only the hash.
  async fingerprint(a) {
    console.log(fingerprintHash(readFileSync(a.file, 'utf8')));
  },

  // How many builds an `eas build:list --json` output holds.
  async 'count-builds'(a) {
    console.log(normalizeBuildList(readEasJson(a.builds)).length);
  },

  // Store keys must not be repository (or organization) secrets: run in a job WITHOUT an environment, with each name
  // in STORE_KEY_SECRETS mapped from secrets.<name>. Prints names only. --fail makes a finding an error.
  async 'key-scope'(a) {
    const { ok, exposed } = storeKeyScope(process.env);
    if (ok) {
      console.log('Store keys: none is a repository or organization secret (good: they live in environment secrets only).');
      return;
    }
    const msg = `${exposed.join(', ')} ${exposed.length > 1 ? 'are' : 'is'} visible outside the store environments (a repository or organization secret). Every workflow job can read it. Delete it under Settings > Secrets and variables > Actions > Repository secrets; it belongs only in the store-production / store-rollout environment secrets (docs/STORE-RELEASES.md).`;
    summary(`**Store key exposed:** ${msg}`);
    if (bool(a.fail)) throw new Error(msg);
    warning(msg);
  },

  // Does this platform need a store build for the fingerprint of the merged commit?
  async plan(a) {
    const platform = a.platform;
    const baseline = readJson(path.join(here, 'baseline.json'));
    const builds = a.builds ? readEasJson(a.builds) : [];
    const d = decideBuild({ platform, fingerprint: a.fingerprint, baseline, builds, maxWeekly: Number(a['max-weekly'] || DEFAULT_MAX_WEEKLY), force: bool(a.force) });
    output('build', d.build);
    output('reason', d.reason);
    output('last_commit', lastStoreCommit({ platform, baseline, builds }) ?? '');
    if (d.error) throw new Error(d.reason);
    if (d.budget) warning(d.reason);
  },

  // The marketing version for the next store build.
  async version() {
    const { version: repoVersion } = repoVersionAndBuild();
    if (!hasAscKey()) {
      warning(`No App Store Connect key in the store-rollout environment: using VERSION ${repoVersion} from app.config.ts as is.`);
      output('version', repoVersion);
      return;
    }
    const asc = new Asc();
    const v = nextMarketingVersion({ repoVersion, ascVersions: await asc.versions() });
    output('version', v);
  },

  // Writes the version into this checkout's app.config.ts and the share extension's Info.plist (they must match for
  // App Store Connect). Neither is a fingerprint source. CI only; the change is never committed.
  async 'set-version'(a) {
    const v = a.version;
    if (!/^\d+\.\d+\.\d+$/.test(v ?? '')) throw new Error(`--version must be x.y.z, got ${v}`);
    const cfg = readFileSync(configPath, 'utf8');
    writeFileSync(configPath, cfg.replace(/^const VERSION = '[0-9.]+';/m, `const VERSION = '${v}';`));
    const plist = readFileSync(sharePlistPath, 'utf8');
    writeFileSync(sharePlistPath, plist.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${v}$2`));
    console.log(`Version for this build: ${v}`);
  },

  // `eas build:version:get --json` -> refuse when EAS would hand out a build number at or below one already shipped.
  async 'remote-floor'(a) {
    const { build } = repoVersionAndBuild();
    let remote;
    try {
      remote = a.remote ? readEasJson(a.remote) : {};
    } catch {
      remote = {};
    }
    for (const [key, label] of [['versionCode', 'Android versionCode'], ['buildNumber', 'iOS buildNumber']]) {
      if (remote[key] === undefined) {
        console.log(`${label}: no EAS counter yet; the first cloud build starts from BUILD ${build} + 1.`);
      } else if (Number(remote[key]) < build) {
        throw new Error(`EAS's ${label} counter is ${remote[key]}, below BUILD ${build} in app.config.ts: the next build would be rejected by the store. Run: eas build:version:set (in apps/mobile) and set it to ${build}.`);
      } else {
        console.log(`${label}: EAS counter ${remote[key]}, next build ${Number(remote[key]) + 1}.`);
      }
    }
  },

  // `eas build --json --wait` output -> store-build-<platform>.json (for the hand-off) and the run summary.
  async 'record-build'(a) {
    const platform = a.platform;
    const b = normalizeBuildList(readEasJson(a.build))[0];
    if (!b) throw new Error('eas build printed no build');
    const easFp = b.fingerprint?.hash ?? b.runtime?.version ?? '';
    const subs = (b.submissions ?? []).map((s) => s.status).join(',') || 'none';
    console.log('EAS build', b.id, b.status, b.appVersion, `(${b.appBuildVersion})`, 'submission', subs);
    if (easFp && easFp !== a.fingerprint) warning(`EAS fingerprint ${easFp} differs from CI ${a.fingerprint}: over-the-air updates published by CI will not reach this build.`);
    writeFileSync(a.out ?? `store-build-${platform}.json`, JSON.stringify({ platform, id: b.id, version: b.appVersion, build: b.appBuildVersion, fingerprint: a.fingerprint, submissions: subs }));
    summary(`- ${platform}: ${b.appVersion} (${b.appBuildVersion}), submission ${subs}`);
  },

  async gate(a) {
    let env;
    try {
      env = readJson(a.env);
    } catch {
      env = {};
    }
    const g = environmentGate(env, { reviewer: a.reviewer !== 'false', name: a.name ?? 'store-production' });
    output('gate_ok', g.ok);
    output('gate_reason', g.reason);
    if (!g.ok && bool(a.fail)) throw new Error(`Refusing: ${g.reason} (Settings > Environments; docs/STORE-RELEASES.md).`);
    if (!g.ok) warning(g.reason);
  },

  async ready(a) {
    const version = a.version;
    const toSha = a.sha;
    const fromSha = a['from-sha'] || null;
    let lines = [];
    try {
      lines = execFileSync('git', ['log', '--format=%s', fromSha ? `${fromSha}..${toSha}` : `-20`, ...(fromSha ? [] : [toSha])], { cwd: root, encoding: 'utf8' }).split('\n');
    } catch (e) {
      warning(`git log failed: ${e.message}`);
    }
    const android = a['android-version-code'] ? { versionCode: a['android-version-code'], fingerprint: a['android-fingerprint'] } : null;
    const ios = a['ios-build-number'] ? { buildNumber: a['ios-build-number'], fingerprint: a['ios-fingerprint'] } : null;
    // This job has no store key on purpose (the keys live only in the store-production environment). Approving runs
    // the promotion, which refuses a versionCode that is not on Play internal and waits for TestFlight processing.
    const notChecked = 'not checked here (no store key before approval); the promotion refuses a build that is not there';
    if (android) {
      if (!hasPlayKey()) android.testStatus = notChecked;
      else {
        try {
          const t = await new Play().readTrack('internal');
          const r = (t.releases ?? []).find((x) => (x.versionCodes ?? []).map(String).includes(String(android.versionCode)));
          android.testStatus = r ? `Play internal: ${r.status}` : 'not on Play internal';
        } catch (e) {
          android.testStatus = `Play check failed: ${e.message.slice(0, 120)}`;
        }
      }
    }
    if (ios) {
      if (!hasAscKey()) ios.testStatus = notChecked;
      else {
        try {
          ios.testStatus = `TestFlight: ${await new Asc().buildStatus({ version, buildNumber: ios.buildNumber })}`;
        } catch (e) {
          ios.testStatus = `App Store Connect check failed: ${e.message.slice(0, 120)}`;
        }
      }
    }
    const gate = { ok: bool(a['gate-ok']), reason: a['gate-reason'] ?? 'not checked' };
    summary(releaseReadySummary({ version, android, ios, changes: prTitles(lines), repo: process.env.GITHUB_REPOSITORY ?? 'Merpenduous/coquina-app', fromSha, toSha, gate, storeReleases: a['store-releases'], dryRun: bool(a['dry-run']), fraction: Number(a.fraction ?? 0.2) }));
  },

  async promote(a) {
    const dryRun = bool(a['dry-run']);
    const version = a.version;
    const vc = a['android-version-code'];
    const bn = a['ios-build-number'];
    const whatsNew = a['whats-new'] || 'Bug fixes and improvements.';
    if (!vc && !bn) throw new Error('nothing to promote: give --android-version-code and/or --ios-build-number');
    // The kill switch, read again when the promotion runs: an approval can come days after the ready job checked it.
    if (!dryRun && a['store-releases'] !== 'on') {
      throw new Error('STORE_RELEASES is not on (checked again after approval): nothing was sent to production.');
    }
    const failures = [];
    if (vc) {
      try {
        const play = new Play({ dryRun });
        await play.promoteToProduction({ versionCode: vc, name: `${version} (${vc})`, fraction: Number(a.fraction ?? 0.2), releaseNotes: whatsNew, replaceRollout: bool(a['replace-rollout']) });
        summary(`- Android ${version} (${vc}): ${dryRun ? 'dry run, nothing sent' : `sent to production at ${Math.round(Number(a.fraction ?? 0.2) * 100)} %`}`);
      } catch (e) {
        failures.push(`Android: ${e.message}`);
      }
    }
    if (bn) {
      try {
        const asc = new Asc({ dryRun });
        await asc.submitForReview({ version, buildNumber: bn, whatsNew });
        summary(`- iPhone ${version} (${bn}): ${dryRun ? 'dry run, nothing sent' : 'submitted for App Review (automatic release, phased)'}`);
      } catch (e) {
        failures.push(`iPhone: ${e.message}`);
      }
    }
    if (failures.length) {
      summary(failures.map((f) => `- **Failed** ${f}`).join('\n'));
      throw new Error(failures.join('\n'));
    }
  },

  async rollout(a) {
    const dryRun = bool(a['dry-run']);
    const action = a.action ?? 'advance';
    if (!hasPlayKey()) throw new Error('PLAY_SERVICE_ACCOUNT_JSON is not set: cannot read or change the Play rollout.');
    const play = new Play({ dryRun });
    const asc = hasAscKey() ? new Asc({ dryRun }) : null;

    if (action === 'halt' || action === 'resume' || action === 'complete') {
      await play.changeRollout(action);
      if (asc && action !== 'complete') await asc.setPhasedRelease(action === 'halt' ? 'PAUSED' : 'ACTIVE');
      if (!asc && action !== 'complete') warning('No App Store Connect key: the iPhone phased release was not touched.');
      summary(`Rollout ${action}${dryRun ? ' (dry run)' : ''} done.`);
      return;
    }

    // The halt flag also covers an iPhone-only release (pausing is idempotent).
    if (a.halt === 'on' && action === 'advance' && asc) await asc.setPhasedRelease('PAUSED');
    const prod = await play.readTrack('production');
    const release = stagedRelease(prod);
    summary(`Production track: ${(prod.releases ?? []).map((r) => `${r.name} ${r.status}${r.userFraction !== undefined ? ` ${Math.round(r.userFraction * 100)} %` : ''}`).join('; ') || 'empty'}`);
    if (action === 'status' || !release) {
      if (!release) notice('No staged production rollout in progress.');
      return;
    }
    const vc = (release.versionCodes ?? [])[0];
    // Only a rollout this pipeline started: the newest successful, non-dry store-production run that sent this
    // versionCode. Its finish time starts the clock. No such run (a rollout started by hand in Play Console): left
    // alone, except by the halt flag.
    let runs;
    try {
      runs = a.runs ? readJson(a.runs).workflow_runs ?? [] : [];
    } catch {
      runs = [];
    }
    const run = promotingRun(runs, vc);
    if (run) console.log(`versionCode ${vc} was sent by store-production run ${run.id}, finished ${run.finishedAt.toISOString()}.`);
    let crash = null;
    if (run) {
      try {
        crash = crashFromRows(await play.crashRows(7), vc);
      } catch (e) {
        notice(`No crash data (Play Developer Reporting API): ${e.message.slice(0, 160)}. Relying on the halt flag.`);
      }
    }
    const d = rolloutDecision({
      release, storeReleases: a['store-releases'], halt: a.halt === 'on', promotedAt: run?.finishedAt ?? null,
      hours: Number(a.hours ?? 72), maxCrashRate: Number(a['max-crash-rate'] ?? 0.0109), crash,
    });
    summary(`Rollout of ${release.name}: **${d.action}**, ${d.reason}`);
    if (d.action === 'halt') {
      await play.changeRollout('halt');
      if (asc) await asc.setPhasedRelease('PAUSED');
      if (d.alarm) throw new Error(`Halted ${release.name}: ${d.reason}`);
    } else if (d.action === 'complete') {
      await play.changeRollout('complete');
    }
  },
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const a = args(process.argv.slice(2));
  const cmd = commands[a._[0]];
  if (!cmd) {
    console.error(`usage: cli.mjs ${Object.keys(commands).join('|')} [...]`);
    process.exit(2);
  }
  cmd(a).catch((e) => {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${e.message.split('\n').join('%0A')}` : e.message);
    process.exit(1);
  });
}
