// Store releases: the decisions, with no network and no files, so tests can drive them (lib.test.mjs).
// docs/STORE-RELEASES.md explains the pipeline these feed.

/** EAS build statuses that will never produce a store binary. Everything else (new, queued, running, finished) counts
 * as "a build for this fingerprint exists or is coming", so two merges in a row never start two builds. */
const DEAD_BUILD = new Set(['ERRORED', 'CANCELED', 'PENDING_CANCEL']);

/** The tag the pipeline writes into an EAS build's message: the fingerprint CI computed for that commit. */
export function ciFingerprintTag(fingerprint) {
  return `ci-fp=${fingerprint}`;
}

export function parseCiFingerprint(message) {
  const m = /\bci-fp=([0-9a-f]{40})\b/.exec(message ?? '');
  return m ? m[1] : null;
}

/**
 * JSON printed by an eas-cli command. eas-cli can print plain lines on stdout before the JSON even with --json (e.g.
 * "Environment variables with visibility ... loaded from the "production" environment on EAS: ..."), so this parses
 * from the first `{` or `[` that starts valid JSON, ignoring anything after it. Throws without quoting the output.
 */
export function parseJsonOutput(text) {
  const s = String(text ?? '');
  try {
    return JSON.parse(s);
  } catch {
    // fall through: look for where the JSON starts
  }
  for (let i = 0; i < s.length; i++) {
    const open = s[i];
    if (open !== '{' && open !== '[') continue;
    const close = open === '{' ? '}' : ']';
    // Longest candidate first (the JSON runs to its last closing bracket), then a few shorter ones (trailing lines).
    for (let j = s.lastIndexOf(close), tries = 0; j > i && tries < 50; j = s.lastIndexOf(close, j - 1), tries++) {
      try {
        return JSON.parse(s.slice(i, j + 1));
      } catch {
        // not JSON from here to there
      }
    }
  }
  throw new Error(`no JSON in the command output (${s.length} characters)`);
}

/** The runtime fingerprint hash from `eas fingerprint:generate --json` output (40 hex characters), or an error. */
export function fingerprintHash(text) {
  const out = parseJsonOutput(text);
  const hash = out && !Array.isArray(out) ? out.hash : undefined;
  if (!/^[0-9a-f]{40}$/.test(hash ?? '')) throw new Error('eas fingerprint:generate printed JSON without a 40-character hash');
  return hash;
}

/** `eas build:list --json` prints an array; tolerate an object wrapper too. */
export function normalizeBuildList(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.builds)) return json.builds;
  return [];
}

/**
 * Default automatic production builds per platform per 7 days. The EAS free plan allows 15 iOS (and 15 Android) builds
 * a month (expo.dev/pricing, 2026-12-04). With at most 3 in any 7 days, any 31 days (four 7-day blocks and one of 3 days)
 * hold at most 5 x 3 = 15, so the automatic builds alone never pass the free monthly limit. Builds made by hand (any
 * profile) count against the same EAS quota, so leave room for them or set STORE_MAX_WEEKLY_BUILDS lower.
 */
export const DEFAULT_MAX_WEEKLY = 3;

/**
 * Does `platform` need a store build for `fingerprint`?
 * - covered by the baseline (the last store build made outside EAS) -> no
 * - covered by a live EAS production build (its fingerprint, runtime version, or our ci-fp tag) -> no
 * - more than `maxWeekly` automatic production builds in 7 days -> no, unless forced
 * Returns { build, reason, coveredBy }.
 */
export function decideBuild({ platform, fingerprint, baseline, builds, now = new Date(), maxWeekly = DEFAULT_MAX_WEEKLY, force = false }) {
  if (!/^[0-9a-f]{40}$/.test(fingerprint ?? '')) {
    return { build: false, reason: `no valid ${platform} fingerprint was computed ("${fingerprint ?? ''}")`, error: true };
  }
  if (force) return { build: true, reason: 'forced by workflow_dispatch' };
  const base = baseline?.[platform];
  if (base?.fingerprint === fingerprint) {
    return { build: false, reason: `same native code as store build ${base.build} (baseline)`, coveredBy: `baseline ${base.build}` };
  }
  const live = normalizeBuildList(builds).filter((b) => !DEAD_BUILD.has(String(b.status).toUpperCase()));
  for (const b of live) {
    const hashes = [b.fingerprint?.hash, b.runtime?.version, b.runtimeVersion, parseCiFingerprint(b.message)];
    if (hashes.includes(fingerprint)) {
      const what = `EAS build ${b.appBuildVersion ?? '?'} (${String(b.status).toLowerCase()}, ${b.id})`;
      return { build: false, reason: `same native code as ${what}`, coveredBy: what };
    }
  }
  const weekAgo = now.getTime() - 7 * 24 * 3600 * 1000;
  const recent = normalizeBuildList(builds).filter((b) => Date.parse(b.createdAt) >= weekAgo && !String(b.status).toUpperCase().includes('CANCEL'));
  if (recent.length >= maxWeekly) {
    return { build: false, reason: `native code changed, but ${recent.length} ${platform} production builds already ran in the last 7 days (limit ${maxWeekly}); run store-build with force to build anyway`, budget: true };
  }
  return { build: true, reason: 'native code changed since the last store build' };
}

/** The commit the last store build for a platform was made from: the newest live EAS production build, else the
 * baseline. Used for the "what changed" list. */
export function lastStoreCommit({ platform, baseline, builds }) {
  const live = normalizeBuildList(builds)
    .filter((b) => String(b.status).toUpperCase() === 'FINISHED' && b.gitCommitHash)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return live[0]?.gitCommitHash ?? baseline?.[platform]?.commit ?? null;
}

// ---- versions ---------------------------------------------------------------------------------------------------

export function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export function bumpPatch(v) {
  const x = parseVersion(v);
  if (!x) throw new Error(`not a version: ${v}`);
  return `${x[0]}.${x[1]}.${x[2] + 1}`;
}

/** App Store version states in which new builds can still be attached (the version's build train is open and nobody
 * is reviewing it). */
export const EDITABLE_STATES = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);

export function versionState(v) {
  return v?.attributes?.appVersionState ?? v?.attributes?.appStoreState ?? v?.state ?? 'UNKNOWN';
}

/**
 * The marketing version (CFBundleShortVersionString / versionName) for the next store build.
 * - an App Store version that is still editable is reused (its build train is open);
 * - any other version (in review, approved, live, replaced) closes its train, so the next one is a patch above it;
 * - never below VERSION in app.config.ts.
 */
export function nextMarketingVersion({ repoVersion, ascVersions = [] }) {
  if (!parseVersion(repoVersion)) throw new Error(`VERSION in app.config.ts is not x.y.z: ${repoVersion}`);
  const all = ascVersions
    .map((v) => ({ s: v?.attributes?.versionString ?? v?.versionString, state: versionState(v) }))
    .filter((v) => parseVersion(v.s));
  const closed = all.filter((v) => !EDITABLE_STATES.has(v.state));
  const editable = all.filter((v) => EDITABLE_STATES.has(v.state));
  const maxOf = (list) => list.map((v) => v.s).sort(compareVersions).at(-1);
  const maxClosed = maxOf(closed);
  const maxEditable = maxOf(editable);
  let candidate = repoVersion;
  if (maxEditable && compareVersions(maxEditable, candidate) > 0) candidate = maxEditable;
  if (maxClosed && compareVersions(candidate, maxClosed) <= 0) candidate = bumpPatch(maxClosed);
  return candidate;
}

// ---- rollout ------------------------------------------------------------------------------------------------------

/** The production release still rolling out (inProgress or halted, below 100 %), or null. */
export function stagedRelease(track) {
  return (track?.releases ?? []).find((r) => (r.status === 'inProgress' || r.status === 'halted') && r.userFraction !== undefined && Number(r.userFraction) < 1) ?? null;
}

/** The Android versionCode a store-production run sent, from its run name ("store-production 2.0.1: android 1015, ios
 * 1015", "... (dry run)"), or null. */
export function runVersionCode(displayTitle) {
  const m = /\bandroid (\d+),/.exec(String(displayTitle ?? ''));
  return m ? m[1] : null;
}

/**
 * The store-production run that sent `versionCode` to production: successful, not a dry run, on main. Answers
 * { id, finishedAt } for the newest such run, or null (a rollout started by hand in Play Console, or by a run that
 * failed or was rejected). `runs` is the GitHub API's workflow_runs list for store-production.yml.
 */
export function promotingRun(runs, versionCode) {
  const vc = String(versionCode ?? '');
  if (!vc) return null;
  const found = (runs ?? [])
    .filter((r) => r && r.conclusion === 'success' && r.status === 'completed' && (r.head_branch ?? 'main') === 'main')
    .filter((r) => !String(r.display_title ?? '').includes('(dry run)') && runVersionCode(r.display_title) === vc)
    .map((r) => ({ id: r.id, finishedAt: new Date(r.updated_at) }))
    .filter((r) => !Number.isNaN(r.finishedAt.getTime()))
    .sort((a, b) => b.finishedAt - a.finishedAt);
  return found[0] ?? null;
}

/**
 * What the scheduled rollout run does with a staged Play release.
 * promotedAt: when the successful, non-dry store-production run that sent this versionCode finished (promotingRun), or
 * null: then the rollout was not started by this pipeline (Play Console by hand) and is left alone, except that the
 * halt flag still halts it. crash: { available, rate, users } or null.
 * Returns { action: 'none'|'halt'|'wait'|'complete', reason }.
 */
export function rolloutDecision({ release, storeReleases, halt, promotedAt, now = new Date(), hours = 72, maxCrashRate = 0.0109, minUsers = 50, crash = null }) {
  if (!release) return { action: 'none', reason: 'no staged production rollout in progress' };
  if (halt) {
    return release.status === 'halted'
      ? { action: 'none', reason: 'STORE_ROLLOUT_HALT is on and the rollout is already halted' }
      : { action: 'halt', reason: 'STORE_ROLLOUT_HALT is on' };
  }
  if (storeReleases !== 'on') return { action: 'none', reason: 'STORE_RELEASES is not on: the rollout is left where it is' };
  if (release.status === 'halted') return { action: 'none', reason: 'the rollout is halted; resume it with store-rollout > resume' };
  if (!promotedAt) {
    return { action: 'none', reason: `versionCode ${(release.versionCodes ?? []).join(',') || '?'} was not sent by a successful store-production run (started by hand in Play Console?): left alone` };
  }
  if (crash?.available && crash.users >= minUsers && crash.rate > maxCrashRate) {
    return { action: 'halt', reason: `user-perceived crash rate ${(crash.rate * 100).toFixed(2)} % is above ${(maxCrashRate * 100).toFixed(2)} % (${crash.users} users)`, alarm: true };
  }
  const age = (now.getTime() - promotedAt.getTime()) / 3600000;
  if (age < hours) return { action: 'wait', reason: `out for ${age.toFixed(0)} h of ${hours} h at ${Math.round(Number(release.userFraction) * 100)} %` };
  return { action: 'complete', reason: `out for ${age.toFixed(0)} h (>= ${hours} h)${crash?.available ? `, crash rate ${(crash.rate * 100).toFixed(2)} % over ${crash.users} users` : ', no crash data (halt flag only)'}` };
}

/** Rows of a Play Developer Reporting crashRateMetricSet:query answer, for one versionCode. */
export function crashFromRows(rows, versionCode) {
  let users = 0;
  let weighted = 0;
  let firstDay = null;
  for (const row of rows ?? []) {
    const dim = (row.dimensions ?? []).find((d) => d.dimension === 'versionCode');
    if (String(dim?.stringValue ?? dim?.int64Value ?? '') !== String(versionCode)) continue;
    const metric = (name) => Number((row.metrics ?? []).find((m) => m.metric === name)?.decimalValue?.value ?? 0);
    const u = metric('distinctUsers');
    const r = metric('userPerceivedCrashRate');
    if (u > 0) {
      const t = row.startTime;
      const day = t ? new Date(Date.UTC(t.year, t.month - 1, t.day)) : null;
      if (day && (!firstDay || day < firstDay)) firstDay = day;
    }
    users += u;
    weighted += r * u;
  }
  return { available: true, users, rate: users > 0 ? weighted / users : 0, firstDay };
}

// ---- the approval gate --------------------------------------------------------------------------------------------

/**
 * GET /repos/{o}/{r}/environments/{name} answer -> is the environment set up as docs/STORE-RELEASES.md says?
 * Always: deployment branches limited (Selected branches: main) and "Allow administrators to bypass" off, since either
 * gap lets a job reach the environment's store keys without the rules. With reviewer (store-production): a required
 * reviewer too. Returns { ok, reason }.
 */
export function environmentGate(env, { reviewer = true, name = 'store-production' } = {}) {
  const envName = env?.name ?? name;
  if (!env || !env.name) return { ok: false, reason: `environment ${envName} does not exist (or could not be read)` };
  const rules = env.protection_rules ?? [];
  const reviewers = rules.filter((r) => r.type === 'required_reviewers').flatMap((r) => r.reviewers ?? []);
  if (reviewer && reviewers.length === 0) {
    return { ok: false, reason: `environment ${envName} has no required reviewer, so nothing would stop an unreviewed production release` };
  }
  if (!env.deployment_branch_policy) {
    return { ok: false, reason: `environment ${envName} allows every branch: set Deployment branches to Selected branches, main` };
  }
  if (env.can_admins_bypass !== false) {
    return { ok: false, reason: `environment ${envName} lets administrators bypass its rules: turn "Allow administrators to bypass configured protection rules" off` };
  }
  if (!reviewer) return { ok: true, reason: `environment ${envName}: limited branches, no administrator bypass` };
  const names = reviewers.map((r) => r.reviewer?.login ?? r.reviewer?.name ?? r.type).join(', ');
  return { ok: true, reason: `approval required from: ${names}` };
}

/**
 * Store keys must live only in environment secrets (store-production, store-rollout). A job WITHOUT an environment
 * sees a secret only when it is a repository or organization secret, so any of these names being non-empty there
 * means a store key is reachable by every workflow job. `env` maps secret name -> value as that job sees it.
 * Returns { ok, exposed: [names] } (names only, never values).
 */
export const STORE_KEY_SECRETS = ['PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON', 'PLAY_SERVICE_ACCOUNT_JSON', 'ASC_API_KEY_P8', 'ASC_API_KEY_ID', 'ASC_API_ISSUER_ID'];

export function storeKeyScope(env) {
  const exposed = STORE_KEY_SECRETS.filter((n) => String(env?.[n] ?? '').trim() !== '');
  return { ok: exposed.length === 0, exposed };
}

// ---- the release-ready summary ------------------------------------------------------------------------------------

export function prTitles(gitLogLines) {
  return gitLogLines
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const pr = /\(#(\d+)\)\s*$/.exec(s);
      return { title: s.replace(/\s*\(#\d+\)\s*$/, ''), pr: pr ? Number(pr[1]) : null, native: /\[\d+ native\]/i.test(s) };
    });
}

export function releaseReadySummary({ version, android, ios, changes, repo, fromSha, toSha, gate, storeReleases, dryRun, fraction = 0.2 }) {
  const lines = [];
  lines.push(`## Release ready: Coquina ${version}`);
  lines.push('');
  if (dryRun) lines.push('> **Dry run**: approving runs the promotion without changing anything in the stores.\n');
  if (storeReleases !== 'on' && !dryRun) lines.push('> **STORE_RELEASES is not on**: the promotion will refuse.\n');
  lines.push(`Approving sends this to **production**: ${[android && `Android ${android.versionCode} to ${Math.round(fraction * 100)} % (staged)`, ios && `iPhone ${ios.buildNumber} to App Review (phased release)`].filter(Boolean).join(' and ') || 'nothing'}.`);
  lines.push('');
  lines.push('| | Android | iPhone |');
  lines.push('|---|---|---|');
  lines.push(`| Build | ${android ? `${version} (${android.versionCode})` : 'no new build'} | ${ios ? `${version} (${ios.buildNumber})` : 'no new build'} |`);
  lines.push(`| Fingerprint | ${android?.fingerprint ? `\`${android.fingerprint.slice(0, 12)}\`` : '-'} | ${ios?.fingerprint ? `\`${ios.fingerprint.slice(0, 12)}\`` : '-'} |`);
  lines.push(`| Test track | ${android ? android.testStatus ?? 'unknown' : '-'} | ${ios ? ios.testStatus ?? 'unknown' : '-'} |`);
  lines.push('');
  lines.push(`### What changed since the last store build (${fromSha ? fromSha.slice(0, 7) : '?'}..${toSha ? toSha.slice(0, 7) : '?'})`);
  lines.push('');
  if (!changes?.length) lines.push('- (no commits found)');
  for (const c of changes ?? []) {
    const link = c.pr ? ` ([#${c.pr}](https://github.com/${repo}/pull/${c.pr}))` : '';
    lines.push(`- ${c.native ? '**native** ' : ''}${c.title}${link}`);
  }
  lines.push('');
  lines.push(`Approval gate: ${gate?.ok ? gate.reason : `**not protected** (${gate?.reason ?? 'not checked'})`}`);
  lines.push('');
  lines.push('Halt later: Actions > store-rollout > Run workflow > halt (or set STORE_ROLLOUT_HALT = on).');
  return lines.join('\n');
}
