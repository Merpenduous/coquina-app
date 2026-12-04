// App Store Connect API, for store-build.yml (which marketing version is next), store-production.yml (submit for
// review with phased release) and store-rollout.yml (pause / resume the phased release). The key comes from the
// ENVIRONMENT secrets ASC_API_KEY_ID, ASC_API_ISSUER_ID and ASC_API_KEY_P8 (an App Manager team key; environments
// store-production and store-rollout only, docs/STORE-RELEASES.md) and is never printed or quoted in an error.
//
// Dry run: reads happen, every change is printed instead of sent.
import { readFileSync } from 'node:fs';
import { sign } from 'node:crypto';
import { EDITABLE_STATES, versionState } from './lib.mjs';

const API = 'https://api.appstoreconnect.apple.com/v1';
const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** The App Store Connect app id, from eas.json's submit config (not a secret). */
export function ascAppId(easJsonPath = new URL('../../apps/mobile/eas.json', import.meta.url)) {
  const id = JSON.parse(readFileSync(easJsonPath, 'utf8')).submit?.production?.ios?.ascAppId;
  if (!id) throw new Error('apps/mobile/eas.json has no submit.production.ios.ascAppId');
  return String(id);
}

export function hasAscKey(env = process.env) {
  return Boolean(env.ASC_API_KEY_ID && env.ASC_API_ISSUER_ID && env.ASC_API_KEY_P8);
}

/** States in which a version is with Apple and nothing new can be submitted until it is through. */
const BUSY_STATES = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_APPLE_RELEASE', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_APP_STORE', 'PROCESSING_FOR_DISTRIBUTION', 'ACCEPTED', 'WAITING_FOR_EXPORT_COMPLIANCE']);
/** A version added to a review submission that was never sent (e.g. an earlier run stopped between "add to the
 * submission" and "submit"). It is not with Apple yet. */
const HALF_SUBMITTED = 'READY_FOR_REVIEW';
const LIVE_STATES = new Set(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION']);

export class Asc {
  constructor({ env = process.env, appId = ascAppId(), dryRun = false, fetchImpl = fetch, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    if (!hasAscKey(env)) throw new Error('ASC_API_KEY_ID, ASC_API_ISSUER_ID and ASC_API_KEY_P8 must all be set (environment secrets of store-production / store-rollout).');
    this.keyId = env.ASC_API_KEY_ID.trim();
    this.issuer = env.ASC_API_ISSUER_ID.trim();
    this.p8 = env.ASC_API_KEY_P8.replace(/\\n/g, '\n');
    this.appId = appId;
    this.dryRun = dryRun;
    this.fetch = fetchImpl;
    this.log = log;
    this.sleep = sleep;
  }

  jwt() {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'ES256', kid: this.keyId, typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: this.issuer, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' }))}`;
    let sig;
    try {
      sig = sign('sha256', Buffer.from(unsigned), { key: this.p8, dsaEncoding: 'ieee-p1363' });
    } catch {
      throw new Error('ASC_API_KEY_P8 could not sign: store the whole AuthKey_XXXX.p8 text as the secret (its text is not shown here).');
    }
    return `${unsigned}.${b64url(sig)}`;
  }

  async call(method, path, body) {
    const res = await this.fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.jwt()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`App Store Connect ${method} ${path}: HTTP ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  }

  /** A change: sent, or printed in a dry run (returning a stand-in id). */
  async write(method, path, body, what) {
    if (this.dryRun) {
      this.log(`[dry run] would ${what}: ${method} ${path}`);
      return { data: { id: `dry-run-${what.replace(/\W+/g, '-')}` } };
    }
    this.log(what);
    return this.call(method, path, body);
  }

  async versions() {
    return (await this.call('GET', `/apps/${this.appId}/appStoreVersions?filter[platform]=IOS&limit=20`)).data ?? [];
  }

  async findBuild({ version, buildNumber }) {
    const q = `/builds?filter[app]=${this.appId}&filter[version]=${encodeURIComponent(buildNumber)}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&filter[preReleaseVersion.platform]=IOS&limit=5`;
    return (await this.call('GET', q)).data?.[0] ?? null;
  }

  /** Waits until the uploaded build has finished processing (VALID). */
  async waitForBuild({ version, buildNumber, minutes = 90 }) {
    const until = Date.now() + minutes * 60000;
    for (;;) {
      const b = await this.findBuild({ version, buildNumber });
      const state = b?.attributes?.processingState ?? 'NOT_FOUND';
      if (state === 'VALID') return b;
      if (this.dryRun) {
        this.log(`[dry run] build ${version} (${buildNumber}) is ${state}; a real run would wait for VALID.`);
        return b ?? { id: 'dry-run-build' };
      }
      if (state === 'FAILED' || state === 'INVALID') throw new Error(`App Store Connect build ${version} (${buildNumber}) is ${state}.`);
      if (Date.now() > until) throw new Error(`App Store Connect build ${version} (${buildNumber}) is still ${state} after ${minutes} minutes.`);
      this.log(`Build ${version} (${buildNumber}): ${state}, waiting...`);
      await this.sleep(60000);
    }
  }

  /** TestFlight status line for the release-ready summary. */
  async buildStatus({ version, buildNumber }) {
    const b = await this.findBuild({ version, buildNumber });
    if (!b) return 'not in App Store Connect yet';
    const a = b.attributes ?? {};
    return `${a.processingState ?? '?'}${a.expired ? ', expired' : ''} (uploaded ${String(a.uploadedDate ?? '').slice(0, 16)})`;
  }

  /** The open (never sent) review submission, or null. */
  async openSubmission() {
    return (await this.call('GET', `/reviewSubmissions?filter[app]=${this.appId}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW&limit=5`)).data?.[0] ?? null;
  }

  /**
   * A half-finished submission (a version READY_FOR_REVIEW in a submission that was never sent): when it is this
   * version with this build, finish it (send the submission); anything else is refused with what to do by hand.
   */
  async finishHalfSubmitted(half, { version, buildNumber, build }) {
    const s = half.attributes?.versionString;
    const fix = 'In App Store Connect > Coquina > App Review, either submit that draft submission or remove the version from it, then run store-production again.';
    if (s !== version) {
      throw new Error(`App Store version ${s} is in a review submission that was never sent (READY_FOR_REVIEW), so ${version} cannot be submitted. ${fix}`);
    }
    const attached = (await this.call('GET', `/appStoreVersions/${half.id}/build`)).data ?? null;
    if (!attached || attached.id !== build.id) {
      throw new Error(`App Store version ${version} is waiting in an unsent review submission with build ${attached?.attributes?.version ?? 'none'}, not ${buildNumber}. ${fix}`);
    }
    const submission = await this.openSubmission();
    if (!submission) throw new Error(`App Store version ${version} is READY_FOR_REVIEW but no unsent review submission was found. ${fix}`);
    this.log(`App Store version ${version} (${buildNumber}) was already added to a review submission that was never sent: sending it now.`);
    await this.write('PATCH', `/reviewSubmissions/${submission.id}`, { data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } } }, `submit ${version} (${buildNumber}) for App Review (finishing the earlier submission)`);
    return { versionId: half.id, submissionId: submission.id, resumed: true };
  }

  /**
   * Submit `version (buildNumber)` for App Review: release automatically after approval, phased release on.
   * Refuses when another version is already with Apple. A half-finished submission of this same version and build
   * (READY_FOR_REVIEW, never sent) is finished; any other half-finished one is refused with what to do.
   */
  async submitForReview({ version, buildNumber, whatsNew }) {
    const build = await this.waitForBuild({ version, buildNumber });
    const all = await this.versions();
    const busy = all.filter((v) => BUSY_STATES.has(versionState(v)));
    if (busy.length) {
      throw new Error(`App Store version ${busy.map((v) => `${v.attributes.versionString} (${versionState(v)})`).join(', ')} is already with Apple; submit ${version} after it is released, or remove it from review in App Store Connect.`);
    }
    const half = all.find((v) => versionState(v) === HALF_SUBMITTED);
    if (half) return this.finishHalfSubmitted(half, { version, buildNumber, build });
    let v = all.find((x) => EDITABLE_STATES.has(versionState(x)));
    if (v && v.attributes.versionString !== version) {
      v = (await this.write('PATCH', `/appStoreVersions/${v.id}`, { data: { type: 'appStoreVersions', id: v.id, attributes: { versionString: version, releaseType: 'AFTER_APPROVAL' } } }, `rename App Store version ${v.attributes.versionString} to ${version}`)).data ?? v;
    } else if (v) {
      await this.write('PATCH', `/appStoreVersions/${v.id}`, { data: { type: 'appStoreVersions', id: v.id, attributes: { releaseType: 'AFTER_APPROVAL' } } }, `set ${version} to release automatically after approval`);
    } else {
      v = (await this.write('POST', '/appStoreVersions', { data: { type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: version, releaseType: 'AFTER_APPROVAL' }, relationships: { app: { data: { type: 'apps', id: this.appId } } } } }, `create App Store version ${version}`)).data;
    }
    await this.write('PATCH', `/appStoreVersions/${v.id}/relationships/build`, { data: { type: 'builds', id: build.id } }, `attach build ${buildNumber} to ${version}`);

    if (!this.dryRun || !String(v.id).startsWith('dry-run')) {
      const locs = (await this.call('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations`)).data ?? [];
      for (const loc of locs) {
        if (!loc.attributes?.whatsNew && whatsNew) {
          await this.write('PATCH', `/appStoreVersionLocalizations/${loc.id}`, { data: { type: 'appStoreVersionLocalizations', id: loc.id, attributes: { whatsNew } } }, `fill What's New (${loc.attributes?.locale})`);
        }
      }
      const phased = (await this.call('GET', `/appStoreVersions/${v.id}/appStoreVersionPhasedRelease`).catch(() => ({ data: null }))).data;
      if (!phased) {
        await this.write('POST', '/appStoreVersionPhasedReleases', { data: { type: 'appStoreVersionPhasedReleases', attributes: { phasedReleaseState: 'INACTIVE' }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: v.id } } } } }, `turn on phased release for ${version}`);
      }
    }

    const submission = (await this.openSubmission()) ?? (await this.write('POST', '/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: this.appId } } } } }, 'open a review submission')).data;
    await this.write('POST', '/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } }, appStoreVersion: { data: { type: 'appStoreVersions', id: v.id } } } } }, `add ${version} to the review submission`);
    await this.write('PATCH', `/reviewSubmissions/${submission.id}`, { data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } } }, `submit ${version} (${buildNumber}) for App Review`);
    return { versionId: v.id, submissionId: submission.id };
  }

  /** Pauses ('PAUSED') or resumes ('ACTIVE') the phased release of the version now live or pending release. */
  async setPhasedRelease(state) {
    const all = await this.versions();
    const target = all.find((v) => LIVE_STATES.has(versionState(v)) || versionState(v) === 'PENDING_DEVELOPER_RELEASE' || versionState(v) === 'PENDING_APPLE_RELEASE');
    if (!target) {
      this.log('No App Store version is releasing: nothing to pause or resume.');
      return false;
    }
    const phased = (await this.call('GET', `/appStoreVersions/${target.id}/appStoreVersionPhasedRelease`).catch(() => ({ data: null }))).data;
    if (!phased) {
      this.log(`${target.attributes.versionString} has no phased release.`);
      return false;
    }
    const now = phased.attributes?.phasedReleaseState;
    if (now === 'COMPLETE' || now === state) {
      this.log(`${target.attributes.versionString} phased release is ${now}.`);
      return false;
    }
    await this.write('PATCH', `/appStoreVersionPhasedReleases/${phased.id}`, { data: { type: 'appStoreVersionPhasedReleases', id: phased.id, attributes: { phasedReleaseState: state } } }, `${state === 'PAUSED' ? 'pause' : 'resume'} the phased release of ${target.attributes.versionString}`);
    return true;
  }
}
