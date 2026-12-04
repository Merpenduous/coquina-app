// node --test tools/store-release   (ci.yml runs it). No network: the store APIs are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  bumpPatch, ciFingerprintTag, crashFromRows, decideBuild, environmentGate, lastStoreCommit, nextMarketingVersion,
  prTitles, releaseReadySummary, rolloutDecision, stagedRelease,
} from './lib.mjs';
import { Play } from './play.mjs';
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

test('rollout: waits, then completes after the hours', () => {
  const base = { release: staged, storeReleases: 'on', halt: false, hours: 72 };
  assert.equal(rolloutDecision({ ...base, startedAt: new Date('2026-12-09T12:00:00Z'), now }).action, 'wait');
  assert.equal(rolloutDecision({ ...base, startedAt: new Date('2026-12-07T11:00:00Z'), now }).action, 'complete');
  assert.equal(rolloutDecision({ ...base, startedAt: null, now }).action, 'wait');
});

test('rollout: the halt flag halts even with STORE_RELEASES off; the kill switch freezes', () => {
  assert.equal(rolloutDecision({ release: staged, storeReleases: 'off', halt: true, startedAt: null, now }).action, 'halt');
  assert.equal(rolloutDecision({ release: { ...staged, status: 'halted' }, storeReleases: 'on', halt: true, now }).action, 'none');
  assert.equal(rolloutDecision({ release: staged, storeReleases: 'off', halt: false, startedAt: new Date('2026-12-01T00:00:00Z'), now }).action, 'none');
});

test('rollout: a high crash rate halts, too few users is no verdict', () => {
  const base = { release: staged, storeReleases: 'on', halt: false, startedAt: new Date('2026-12-01T00:00:00Z'), now, maxCrashRate: 0.0109 };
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

test('the gate needs a required reviewer', () => {
  assert.equal(environmentGate({ name: 'store-production', protection_rules: [{ type: 'branch_policy' }] }).ok, false);
  assert.equal(environmentGate({}).ok, false);
  const g = environmentGate({ protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'someone' } }] }] });
  assert.equal(g.ok, true);
  assert.match(g.reason, /someone/);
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
