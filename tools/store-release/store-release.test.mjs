// node --test tools/store-release   (ci.yml runs it). No network: the store APIs are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_WEEKLY, bumpPatch, ciFingerprintTag, crashFromRows, decideBuild, environmentGate, fingerprintHash,
  lastStoreCommit, nextMarketingVersion, parseJsonOutput, prTitles, promotingRun, releaseReadySummary, rolloutDecision,
  runVersionCode, stagedRelease, storeKeyScope,
} from './lib.mjs';
import { Play, parsePlayKey } from './play.mjs';
import { Asc } from './asc.mjs';
import { repoVersionAndBuild } from './cli.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const baseline = { android: { build: 1014, commit: 'base', fingerprint: A }, ios: { build: 1014, commit: 'base', fingerprint: B } };
const now = new Date('2026-12-10T12:00:00Z');

test('no build when the fingerprint is the baseline store build', () => {
  const d = decideBuild({ platform: 'android', fingerprint: A, baseline, builds: [], now });
  assert.equal(d.build, false);
  assert.match(d.reason, /baseline/);
});

test('a changed fingerprint builds', () => {
  assert.equal(decideBuild({ platform: 'android', fingerprint: C, baseline, builds: [], now }).build, true);
});

test('a queued or finished EAS build with the same fingerprint (or our ci-fp tag) covers it', () => {
  for (const b of [
    { status: 'IN_QUEUE', fingerprint: { hash: C }, createdAt: '2026-12-10T00:00:00Z' },
    { status: 'FINISHED', runtime: { version: C }, createdAt: '2026-12-01T00:00:00Z' },
    { status: 'FINISHED', fingerprint: { hash: 'f'.repeat(40) }, message: `${ciFingerprintTag(C)} sha=abc`, createdAt: '2026-12-01T00:00:00Z' },
  ]) {
    assert.equal(decideBuild({ platform: 'android', fingerprint: C, baseline, builds: [b], now }).build, false, JSON.stringify(b));
  }
});

test('an errored or canceled build does not cover it', () => {
  const builds = [{ status: 'ERRORED', fingerprint: { hash: C }, createdAt: '2026-12-10T00:00:00Z' }, { status: 'CANCELED', fingerprint: { hash: C }, createdAt: '2026-12-10T00:00:00Z' }];
  assert.equal(decideBuild({ platform: 'android', fingerprint: C, baseline, builds, now }).build, true);
});

test('the weekly budget stops automatic builds, force overrides', () => {
  const builds = Array.from({ length: 4 }, (_, i) => ({ status: 'FINISHED', fingerprint: { hash: String(i).repeat(40) }, createdAt: '2026-12-08T00:00:00Z' }));
  const d = decideBuild({ platform: 'ios', fingerprint: C, baseline, builds, now, maxWeekly: 4 });
  assert.equal(d.build, false);
  assert.equal(d.budget, true);
  assert.equal(decideBuild({ platform: 'ios', fingerprint: C, baseline, builds, now, maxWeekly: 4, force: true }).build, true);
});

test('the default weekly budget keeps a month within the EAS free plan (15 iOS builds)', () => {
  assert.equal(DEFAULT_MAX_WEEKLY, 3);
  assert.ok(DEFAULT_MAX_WEEKLY * Math.ceil(31 / 7) <= 15, 'any 31 days hold at most 5 seven-day blocks');
  const builds = Array.from({ length: 3 }, (_, i) => ({ status: 'FINISHED', fingerprint: { hash: String(i).repeat(40) }, createdAt: '2026-12-08T00:00:00Z' }));
  assert.equal(decideBuild({ platform: 'ios', fingerprint: C, baseline, builds, now }).budget, true);
});

test('a missing fingerprint is an error, never a build', () => {
  const d = decideBuild({ platform: 'ios', fingerprint: '', baseline, builds: [], now });
  assert.equal(d.build, false);
  assert.equal(d.error, true);
});

test('the last store commit is the newest finished EAS build, else the baseline', () => {
  assert.equal(lastStoreCommit({ platform: 'ios', baseline, builds: [] }), 'base');
  const builds = [
    { status: 'FINISHED', gitCommitHash: 'old', createdAt: '2026-12-01T00:00:00Z' },
    { status: 'FINISHED', gitCommitHash: 'new', createdAt: '2026-12-05T00:00:00Z' },
    { status: 'ERRORED', gitCommitHash: 'bad', createdAt: '2026-12-06T00:00:00Z' },
  ];
  assert.equal(lastStoreCommit({ platform: 'ios', baseline, builds }), 'new');
});

const asv = (versionString, appVersionState) => ({ attributes: { versionString, appVersionState } });

test('marketing version: an editable App Store version is reused', () => {
  assert.equal(nextMarketingVersion({ repoVersion: '2.0.0', ascVersions: [asv('2.0.0', 'PREPARE_FOR_SUBMISSION'), asv('1.0.44', 'READY_FOR_DISTRIBUTION')] }), '2.0.0');
});

test('marketing version: a released or in-review version closes its train', () => {
  assert.equal(nextMarketingVersion({ repoVersion: '2.0.0', ascVersions: [asv('2.0.0', 'READY_FOR_DISTRIBUTION')] }), '2.0.1');
  assert.equal(nextMarketingVersion({ repoVersion: '2.0.0', ascVersions: [asv('2.0.0', 'WAITING_FOR_REVIEW')] }), '2.0.1');
  assert.equal(nextMarketingVersion({ repoVersion: '2.0.0', ascVersions: [asv('2.0.3', 'READY_FOR_SALE'), asv('2.0.4', 'REJECTED')] }), '2.0.4');
});

test('marketing version: never below the repo VERSION', () => {
  assert.equal(nextMarketingVersion({ repoVersion: '2.1.0', ascVersions: [asv('2.0.5', 'READY_FOR_SALE')] }), '2.1.0');
  assert.equal(nextMarketingVersion({ repoVersion: '2.0.0', ascVersions: [] }), '2.0.0');
  assert.equal(bumpPatch('2.0.9'), '2.0.10');
});

const staged = { name: '2.0.1 (1015)', versionCodes: ['1015'], status: 'inProgress', userFraction: 0.2 };

test('rollout: waits, then completes after the hours, counted from the promoting run', () => {
  const base = { release: staged, storeReleases: 'on', halt: false, hours: 72 };
  assert.equal(rolloutDecision({ ...base, promotedAt: new Date('2026-12-09T12:00:00Z'), now }).action, 'wait');
  assert.equal(rolloutDecision({ ...base, promotedAt: new Date('2026-12-07T11:00:00Z'), now }).action, 'complete');
});

test('rollout: a rollout no store-production run sent (started by hand in Play Console) is left alone', () => {
  const d = rolloutDecision({ release: staged, storeReleases: 'on', halt: false, promotedAt: null, now,
    crash: { available: true, rate: 0.5, users: 1000 } });
  assert.equal(d.action, 'none');
  assert.match(d.reason, /not sent by a successful store-production run/);
});

test('rollout: the halt flag halts even with STORE_RELEASES off, and even a rollout started by hand; the kill switch freezes', () => {
  assert.equal(rolloutDecision({ release: staged, storeReleases: 'off', halt: true, promotedAt: null, now }).action, 'halt');
  assert.equal(rolloutDecision({ release: staged, storeReleases: 'on', halt: true, promotedAt: null, now }).action, 'halt');
  assert.equal(rolloutDecision({ release: { ...staged, status: 'halted' }, storeReleases: 'on', halt: true, now }).action, 'none');
  assert.equal(rolloutDecision({ release: staged, storeReleases: 'off', halt: false, promotedAt: new Date('2026-12-01T00:00:00Z'), now }).action, 'none');
});

const run = (id, title, updated, extra = {}) => ({ id, display_title: title, status: 'completed', conclusion: 'success', head_branch: 'main', updated_at: updated, ...extra });

test('rollout: only a successful, non-dry store-production run on main for THAT versionCode starts the clock', () => {
  assert.equal(runVersionCode('store-production 2.0.1: android 1015, ios 1015'), '1015');
  assert.equal(runVersionCode('store-production 2.0.1: android -, ios 1015'), null);
  const runs = [
    run(1, 'store-production 2.0.1: android 1015, ios - (dry run)', '2026-12-08T10:00:00Z'),
    run(2, 'store-production 2.0.1: android 1015, ios -', '2026-12-08T09:00:00Z', { conclusion: 'failure' }),
    run(3, 'store-production 2.0.1: android 10150, ios -', '2026-12-08T11:00:00Z'),
    run(4, 'store-production 2.0.1: android 1015, ios -', '2026-12-08T12:00:00Z', { head_branch: 'other' }),
    run(5, 'store-production 2.0.1: android 1015, ios 1015', '2026-12-07T08:00:00Z'),
  ];
  const r = promotingRun(runs, '1015');
  assert.equal(r.id, 5);
  assert.equal(r.finishedAt.toISOString(), '2026-12-07T08:00:00.000Z');
  assert.equal(promotingRun(runs.slice(0, 4), '1015'), null, 'dry, failed, other versionCode, other branch: none counts');
  assert.equal(promotingRun([], '1015'), null);
  assert.equal(promotingRun(runs, undefined), null);
});

test('rollout: a high crash rate halts, too few users is no verdict', () => {
  const base = { release: staged, storeReleases: 'on', halt: false, promotedAt: new Date('2026-12-01T00:00:00Z'), now, maxCrashRate: 0.0109 };
  const d = rolloutDecision({ ...base, crash: { available: true, rate: 0.03, users: 400 } });
  assert.equal(d.action, 'halt');
  assert.equal(d.alarm, true);
  assert.equal(rolloutDecision({ ...base, crash: { available: true, rate: 0.5, users: 10 } }).action, 'complete');
});

test('crash rows are weighted by users and give the first day with users', () => {
  const row = (day, vc, rate, users) => ({ startTime: { year: 2026, month: 12, day }, dimensions: [{ dimension: 'versionCode', stringValue: vc }], metrics: [{ metric: 'userPerceivedCrashRate', decimalValue: { value: String(rate) } }, { metric: 'distinctUsers', decimalValue: { value: String(users) } }] });
  const c = crashFromRows([row(5, '1015', 0.02, 100), row(6, '1015', 0.0, 300), row(4, '1014', 0.9, 1000), row(3, '1015', 0, 0)], '1015');
  assert.equal(c.users, 400);
  assert.ok(Math.abs(c.rate - 0.005) < 1e-9);
  assert.equal(c.firstDay.toISOString().slice(0, 10), '2026-12-05');
});

test('stagedRelease finds only an unfinished staged release', () => {
  assert.equal(stagedRelease({ releases: [{ status: 'completed', versionCodes: ['1014'] }] }), null);
  assert.deepEqual(stagedRelease({ releases: [staged, { status: 'completed' }] }), staged);
});

test('the gate needs a required reviewer, main-only branches and no administrator bypass', () => {
  const good = { name: 'store-production', can_admins_bypass: false, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'someone' } }] }, { type: 'branch_policy' }] };
  const g = environmentGate(good);
  assert.equal(g.ok, true);
  assert.match(g.reason, /someone/);
  assert.equal(environmentGate({ ...good, protection_rules: [{ type: 'branch_policy' }] }).ok, false);
  assert.equal(environmentGate({}).ok, false);
  assert.match(environmentGate({ ...good, deployment_branch_policy: null }).reason, /every branch/);
  assert.match(environmentGate({ ...good, can_admins_bypass: true }).reason, /bypass/);
  assert.equal(environmentGate({ ...good, can_admins_bypass: undefined }).ok, false, 'unknown counts as on');
  // store-rollout: no reviewer, same branch and bypass rules.
  const rollout = { ...good, name: 'store-rollout', protection_rules: [{ type: 'branch_policy' }] };
  assert.equal(environmentGate(rollout, { reviewer: false }).ok, true);
  assert.equal(environmentGate({ ...rollout, deployment_branch_policy: null }, { reviewer: false }).ok, false);
});

test('the release-ready summary lists PRs, builds and the gate', () => {
  const changes = prTitles(['Packs: family note (JS only) (#224)', '[1015 native] New camera module (#230)', '']);
  assert.equal(changes.length, 2);
  assert.equal(changes[1].native, true);
  const md = releaseReadySummary({ version: '2.0.1', android: { versionCode: '1015', fingerprint: C, testStatus: 'Play internal: completed' }, ios: null, changes, repo: 'o/r', fromSha: 'a0d65cba', toSha: 'deadbeef', gate: { ok: true, reason: 'approval required from: x' }, storeReleases: 'on' });
  assert.match(md, /Android 1015 to 20 %/);
  assert.match(md, /\[#230\]\(https:\/\/github.com\/o\/r\/pull\/230\)/);
  assert.match(md, /\*\*native\*\* \[1015 native\] New camera module/);
  assert.match(md, /no new build/);
});

test('app.config.ts gives VERSION and BUILD', () => {
  const { version, build } = repoVersionAndBuild();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(build >= 1014);
});

// ---- store clients against fakes ----------------------------------------------------------------------------------

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url: String(url), body: init.body ? (typeof init.body === 'string' ? JSON.parse(init.body) : String(init.body)) : undefined });
    for (const [m, re, reply] of routes) {
      if (m === method && re.test(String(url))) {
        const body = typeof reply === 'function' ? reply(calls.at(-1)) : reply;
        return new Response(body === undefined ? '' : JSON.stringify(body), { status: 200 });
      }
    }
    return new Response(`no fake for ${method} ${url}`, { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const playKey = JSON.stringify({ client_email: 'ci@example.iam.gserviceaccount.com', private_key: rsaKey });

function playRoutes(production) {
  return [
    ['POST', /oauth2\.googleapis\.com\/token/, { access_token: 't' }],
    ['POST', /\/edits$/, { id: 'e1' }],
    ['GET', /tracks\/internal$/, { track: 'internal', releases: [{ name: '2.0.1 (1015)', versionCodes: ['1015'], status: 'completed' }] }],
    ['GET', /tracks\/production$/, production],
    ['PUT', /tracks\/production$/, (c) => c.body],
    ['POST', /edits\/e1:commit$/, {}],
    ['DELETE', /edits\/e1$/, undefined],
  ];
}

test('Play: promote puts a 20 % staged release beside the live one and commits', async () => {
  const f = fakeFetch(playRoutes({ track: 'production', releases: [{ name: '2.0.0 (1014)', versionCodes: ['1014'], status: 'completed' }] }));
  const play = new Play({ keyJson: playKey, fetchImpl: f, log: () => {} });
  assert.equal(await play.promoteToProduction({ versionCode: 1015, name: '2.0.1 (1015)', fraction: 0.2 }), true);
  const put = f.calls.find((c) => c.method === 'PUT');
  assert.deepEqual(put.body.releases.map((r) => [r.versionCodes[0], r.status, r.userFraction]), [['1015', 'inProgress', 0.2], ['1014', 'completed', undefined]]);
  assert.ok(f.calls.some((c) => c.url.endsWith(':commit')));
});

test('Play: dry run sends no change and discards the edit', async () => {
  const f = fakeFetch(playRoutes({ track: 'production', releases: [] }));
  const play = new Play({ keyJson: playKey, fetchImpl: f, dryRun: true, log: () => {} });
  await play.promoteToProduction({ versionCode: 1015, name: '2.0.1 (1015)', fraction: 0.2 });
  assert.equal(f.calls.filter((c) => c.method === 'PUT' || c.url.endsWith(':commit')).length, 0);
  assert.ok(f.calls.some((c) => c.method === 'DELETE'));
});

test('Play: refuses over an unfinished rollout and for a build not on internal', async () => {
  const busy = fakeFetch(playRoutes({ releases: [{ name: 'x', versionCodes: ['1013'], status: 'inProgress', userFraction: 0.2 }] }));
  await assert.rejects(new Play({ keyJson: playKey, fetchImpl: busy, log: () => {} }).promoteToProduction({ versionCode: 1015, name: 'n', fraction: 0.2 }), /unfinished/);
  const f = fakeFetch(playRoutes({ releases: [] }));
  await assert.rejects(new Play({ keyJson: playKey, fetchImpl: f, log: () => {} }).promoteToProduction({ versionCode: 1016, name: 'n', fraction: 0.2 }), /not on the Play internal track/);
  assert.equal(f.calls.filter((c) => c.method === 'PUT').length, 0);
});

test('Play: complete drops the fraction, halt keeps it', async () => {
  const prod = { releases: [{ name: '2.0.1 (1015)', versionCodes: ['1015'], status: 'inProgress', userFraction: 0.2 }, { name: '2.0.0 (1014)', versionCodes: ['1014'], status: 'completed' }] };
  const f1 = fakeFetch(playRoutes(prod));
  await new Play({ keyJson: playKey, fetchImpl: f1, log: () => {} }).changeRollout('complete');
  assert.deepEqual(f1.calls.find((c) => c.method === 'PUT').body.releases, [{ name: '2.0.1 (1015)', versionCodes: ['1015'], status: 'completed' }]);
  const f2 = fakeFetch(playRoutes(prod));
  await new Play({ keyJson: playKey, fetchImpl: f2, log: () => {} }).changeRollout('halt');
  assert.deepEqual(f2.calls.find((c) => c.method === 'PUT').body.releases.map((r) => [r.status, r.userFraction]), [['halted', 0.2], ['completed', undefined]]);
});

const ecKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const ascEnv = { ASC_API_KEY_ID: 'K', ASC_API_ISSUER_ID: 'I', ASC_API_KEY_P8: ecKey };

function ascRoutes(versions) {
  return [
    ['GET', /\/builds\?/, { data: [{ id: 'b1', attributes: { processingState: 'VALID' } }] }],
    ['GET', /\/apps\/123\/appStoreVersions/, { data: versions }],
    ['PATCH', /\/appStoreVersions\/v1$/, (c) => ({ data: { id: 'v1', attributes: c.body.data.attributes } })],
    ['POST', /\/appStoreVersions$/, { data: { id: 'v2', attributes: { versionString: '2.0.1' } } }],
    ['PATCH', /relationships\/build$/, undefined],
    ['GET', /appStoreVersionLocalizations$/, { data: [{ id: 'l1', attributes: { locale: 'en-US', whatsNew: null } }] }],
    ['PATCH', /appStoreVersionLocalizations\/l1$/, {}],
    ['GET', /appStoreVersionPhasedRelease$/, { data: null }],
    ['POST', /appStoreVersionPhasedReleases$/, { data: { id: 'p1' } }],
    ['GET', /\/reviewSubmissions\?/, { data: [] }],
    ['POST', /\/reviewSubmissions$/, { data: { id: 's1' } }],
    ['POST', /\/reviewSubmissionItems$/, { data: { id: 'i1' } }],
    ['PATCH', /\/reviewSubmissions\/s1$/, { data: { id: 's1' } }],
  ];
}

test('App Store Connect: submit reuses the editable version, turns on phased release and submits', async () => {
  const f = fakeFetch(ascRoutes([{ id: 'v1', attributes: { versionString: '2.0.0', appVersionState: 'PREPARE_FOR_SUBMISSION' } }]));
  const asc = new Asc({ env: ascEnv, appId: '123', fetchImpl: f, log: () => {}, sleep: async () => {} });
  await asc.submitForReview({ version: '2.0.0', buildNumber: '1015', whatsNew: 'Fixes.' });
  const writes = f.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${new URL(c.url).pathname}`);
  assert.deepEqual(writes, [
    'PATCH /v1/appStoreVersions/v1',
    'PATCH /v1/appStoreVersions/v1/relationships/build',
    'PATCH /v1/appStoreVersionLocalizations/l1',
    'POST /v1/appStoreVersionPhasedReleases',
    'POST /v1/reviewSubmissions',
    'POST /v1/reviewSubmissionItems',
    'PATCH /v1/reviewSubmissions/s1',
  ]);
  assert.equal(f.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersions/v1')).body.data.attributes.releaseType, 'AFTER_APPROVAL');
  assert.match(f.calls[0].url, /filter\[version\]=1015/);
});

test('App Store Connect: refuses while another version is with Apple; dry run writes nothing', async () => {
  const busy = fakeFetch(ascRoutes([{ id: 'v0', attributes: { versionString: '2.0.0', appVersionState: 'WAITING_FOR_REVIEW' } }]));
  await assert.rejects(new Asc({ env: ascEnv, appId: '123', fetchImpl: busy, log: () => {} }).submitForReview({ version: '2.0.1', buildNumber: '1015' }), /already with Apple/);
  const f = fakeFetch(ascRoutes([{ id: 'v1', attributes: { versionString: '2.0.0', appVersionState: 'PREPARE_FOR_SUBMISSION' } }]));
  await new Asc({ env: ascEnv, appId: '123', fetchImpl: f, dryRun: true, log: () => {} }).submitForReview({ version: '2.0.0', buildNumber: '1015', whatsNew: 'x' });
  assert.deepEqual(f.calls.filter((c) => c.method !== 'GET'), []);
});

// ---- review fixes: eas-cli output, key scope, kill switch, keys never echoed, half-finished App Review -----------------

const ENV_LINE = 'Environment variables with visibility "Plain text" and "Sensitive" loaded from the "production" environment on EAS: REVENUECAT_ANDROID_KEY.';

test('eas-cli JSON is read even after its "Environment variables ... loaded" line', () => {
  const fp = JSON.stringify({ hash: C, sources: [{ type: 'dir', filePath: 'android', hash: '{x}' }] }, null, 2);
  assert.equal(fingerprintHash(`${ENV_LINE}\n${fp}\n`), C);
  assert.equal(fingerprintHash(fp), C, 'plain JSON still works');
  assert.equal(fingerprintHash(`${ENV_LINE}\n${fp}\nSome trailing line } ]\n`), C, 'a trailing line too');
  assert.equal(fingerprintHash(`warning: {not json} [nor this]\n${fp}`), C, 'a brace before the JSON that is not JSON');
  assert.deepEqual(parseJsonOutput(`${ENV_LINE}\n[{"id":"b1"}]`), [{ id: 'b1' }], 'build:list prints an array');
  assert.throws(() => fingerprintHash(ENV_LINE), (e) => /no JSON/.test(e.message) && !e.message.includes('REVENUECAT'));
  assert.throws(() => fingerprintHash('{"hash":"short"}'), /40-character hash/);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = (args, env = {}) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [path.join(here, 'cli.mjs'), ...args], { encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, ...env } }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout}${e.stderr}` };
  }
};

test('cli fingerprint / count-builds / record-build read eas-cli output with the leading line', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'store-release-'));
  writeFileSync(path.join(dir, 'fp.json'), `${ENV_LINE}\n${JSON.stringify({ hash: C })}\n`);
  assert.deepEqual(cli(['fingerprint', '--file', path.join(dir, 'fp.json')]), { code: 0, out: `${C}\n` });
  writeFileSync(path.join(dir, 'builds.json'), `${ENV_LINE}\n[{"id":"a"},{"id":"b"}]`);
  assert.equal(cli(['count-builds', '--builds', path.join(dir, 'builds.json')]).out, '2\n');
  writeFileSync(path.join(dir, 'build.json'), `${ENV_LINE}\n${JSON.stringify([{ id: 'b1', status: 'FINISHED', appVersion: '2.0.1', appBuildVersion: '1015', fingerprint: { hash: C }, submissions: [{ status: 'FINISHED' }] }])}`);
  const out = path.join(dir, 'store-build-android.json');
  assert.equal(cli(['record-build', '--build', path.join(dir, 'build.json'), '--platform', 'android', '--fingerprint', C, '--out', out]).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { platform: 'android', id: 'b1', version: '2.0.1', build: '1015', fingerprint: C, submissions: 'FINISHED' });
});

test('store keys: any store key visible outside an environment is reported by name, never by value', () => {
  assert.deepEqual(storeKeyScope({}), { ok: true, exposed: [] });
  assert.deepEqual(storeKeyScope({ PLAY_SERVICE_ACCOUNT_JSON: ' ', ASC_API_KEY_P8: '' }), { ok: true, exposed: [] });
  assert.deepEqual(storeKeyScope({ PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON: '{"k":1}', ASC_API_KEY_P8: 'p8' }).exposed, ['PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON', 'ASC_API_KEY_P8']);
  const secret = 'SECRET-VALUE-123';
  const refused = cli(['key-scope', '--fail'], { PLAY_SERVICE_ACCOUNT_JSON: secret });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /PLAY_SERVICE_ACCOUNT_JSON is visible outside the store environments/);
  assert.ok(!refused.out.includes(secret));
  const warned = cli(['key-scope'], { ASC_API_KEY_P8: secret });
  assert.equal(warned.code, 0);
  assert.ok(!warned.out.includes(secret));
  assert.equal(cli(['key-scope', '--fail']).code, 0);
});

test('promote: the kill switch is read again at promotion time (an approval can come days later)', () => {
  for (const sr of ['off', '', 'ON']) {
    const r = cli(['promote', '--version', '2.0.1', '--android-version-code', '1015', '--store-releases', sr, '--dry-run', 'false'], { PLAY_SERVICE_ACCOUNT_JSON: playKey });
    assert.equal(r.code, 1, sr);
    assert.match(r.out, /STORE_RELEASES is not on \(checked again after approval\)/);
  }
});

test('a malformed Play key never shows up in an error', async () => {
  const leaky = '{"type":"service_account","private_key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg';
  for (const bad of [leaky, `x${playKey}`, playKey.slice(0, 60), '-----BEGIN PRIVATE KEY-----MIIEvQ', '{"client_email":"a","private_key":"no"}']) {
    let msg = '';
    try {
      parsePlayKey(bad);
    } catch (e) {
      msg = e.message;
    }
    assert.ok(msg, 'refused');
    assert.ok(!msg.includes('MIIE') && !msg.includes('BEGIN') && !msg.includes('service_account'), msg);
  }
  const damaged = JSON.stringify({ client_email: 'ci@example.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nMIIEdamaged\n-----END PRIVATE KEY-----\n' });
  const play = new Play({ keyJson: damaged, fetchImpl: fakeFetch([]), log: () => {} });
  await assert.rejects(play.auth(), (e) => /could not sign/.test(e.message) && !e.message.includes('MIIE'));
  const r = cli(['promote', '--version', '2.0.1', '--android-version-code', '1015', '--store-releases', 'on'], { PLAY_SERVICE_ACCOUNT_JSON: leaky });
  assert.equal(r.code, 1);
  assert.ok(!r.out.includes('MIIE') && !r.out.includes('BEGIN'), r.out);
});

function halfRoutes({ versionString, attachedBuild, openSubmission = true }) {
  return [
    ['GET', /\/builds\?/, { data: [{ id: 'b1', attributes: { processingState: 'VALID' } }] }],
    ['GET', /\/apps\/123\/appStoreVersions/, { data: [{ id: 'v1', attributes: { versionString, appVersionState: 'READY_FOR_REVIEW' } }] }],
    ['GET', /\/appStoreVersions\/v1\/build$/, { data: attachedBuild ? { id: attachedBuild, attributes: { version: attachedBuild === 'b1' ? '1015' : '1014' } } : null }],
    ['GET', /\/reviewSubmissions\?/, { data: openSubmission ? [{ id: 's9' }] : [] }],
    ['PATCH', /\/reviewSubmissions\/s9$/, { data: { id: 's9' } }],
  ];
}

test('App Store Connect: a half-finished submission of this version and build is finished (sent), nothing else redone', async () => {
  const f = fakeFetch(halfRoutes({ versionString: '2.0.1', attachedBuild: 'b1' }));
  const r = await new Asc({ env: ascEnv, appId: '123', fetchImpl: f, log: () => {}, sleep: async () => {} }).submitForReview({ version: '2.0.1', buildNumber: '1015', whatsNew: 'x' });
  assert.equal(r.resumed, true);
  const writes = f.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${new URL(c.url).pathname}`);
  assert.deepEqual(writes, ['PATCH /v1/reviewSubmissions/s9']);
  assert.equal(f.calls.at(-1).body.data.attributes.submitted, true);
});

test('App Store Connect: any other half-finished submission is refused with what to do, and nothing is written', async () => {
  for (const [opts, re] of [
    [{ versionString: '2.0.0', attachedBuild: 'b0' }, /2\.0\.0 is in a review submission that was never sent/],
    [{ versionString: '2.0.1', attachedBuild: 'b0' }, /with build 1014, not 1015/],
    [{ versionString: '2.0.1', attachedBuild: 'b1', openSubmission: false }, /no unsent review submission/],
  ]) {
    const f = fakeFetch(halfRoutes(opts));
    await assert.rejects(new Asc({ env: ascEnv, appId: '123', fetchImpl: f, log: () => {}, sleep: async () => {} }).submitForReview({ version: '2.0.1', buildNumber: '1015' }), (e) => re.test(e.message) && /App Store Connect/.test(e.message));
    assert.deepEqual(f.calls.filter((c) => c.method !== 'GET'), []);
  }
});

test('App Store Connect: a damaged .p8 never shows up in an error', async () => {
  const asc = new Asc({ env: { ...ascEnv, ASC_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nMIGHdamaged\n-----END PRIVATE KEY-----' }, appId: '123', fetchImpl: fakeFetch([]), log: () => {} });
  await assert.rejects(asc.versions(), (e) => /could not sign/.test(e.message) && !e.message.includes('MIGH'));
});
