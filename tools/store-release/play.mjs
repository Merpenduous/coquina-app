// Google Play Developer API (publishing) and Play Developer Reporting API (vitals), for store-production.yml and
// store-rollout.yml. The service-account key comes from the PLAY_SERVICE_ACCOUNT_JSON environment variable, which the
// workflows fill from the ENVIRONMENT secret PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON (store-production / store-rollout
// environments only; docs/STORE-RELEASES.md). It never leaves this process: it is not printed, written to disk or put on
// a command line, and no error message quotes any part of it (a malformed key fails with a fixed message).
//
// Dry run: reads happen, every change is printed instead of sent, and the edit is discarded.
import { createSign } from 'node:crypto';

export const PACKAGE = 'digital.bluegrass.coquina';
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
const REPORTING = `https://playdeveloperreporting.googleapis.com/v1beta1/apps/${PACKAGE}`;
const SCOPES = 'https://www.googleapis.com/auth/androidpublisher https://www.googleapis.com/auth/playdeveloperreporting';

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

export function hasPlayKey(env = process.env) {
  return Boolean(env.PLAY_SERVICE_ACCOUNT_JSON && env.PLAY_SERVICE_ACCOUNT_JSON.trim());
}

/**
 * The service-account key from its JSON text. Never quotes the input: JSON.parse's own error shows the start of the
 * text, which for a pasted key could be part of it, so every failure here is a fixed message.
 */
export function parsePlayKey(keyJson) {
  let key;
  try {
    key = JSON.parse(keyJson);
  } catch {
    throw new Error('the Play service account key is not valid JSON: paste the whole downloaded .json file as the secret (its text is not shown here).');
  }
  if (!key || typeof key !== 'object' || typeof key.client_email !== 'string' || typeof key.private_key !== 'string' || !key.private_key.includes('PRIVATE KEY')) {
    throw new Error('the Play service account key has no client_email / private_key: use a service account JSON key (its text is not shown here).');
  }
  return key;
}

export class Play {
  constructor({ keyJson = process.env.PLAY_SERVICE_ACCOUNT_JSON, dryRun = false, fetchImpl = fetch, log = console.log } = {}) {
    if (!keyJson) throw new Error('PLAY_SERVICE_ACCOUNT_JSON is not set (environment secret PLAY_PRODUCTION_SERVICE_ACCOUNT_JSON: the production Play service account JSON key).');
    this.key = parsePlayKey(keyJson);
    this.dryRun = dryRun;
    this.fetch = fetchImpl;
    this.log = log;
    this.token = null;
  }

  async auth() {
    if (this.token) return this.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: this.key.client_email, scope: SCOPES, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 }))}`;
    let signature;
    try {
      signature = createSign('RSA-SHA256').update(unsigned).sign(this.key.private_key);
    } catch {
      throw new Error('the Play service account private_key could not sign (a damaged or truncated key?); its text is not shown here.');
    }
    const res = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signature)}` }),
    });
    if (!res.ok) throw new Error(`Play sign-in failed: HTTP ${res.status} ${await res.text()}`);
    this.token = (await res.json()).access_token;
    return this.token;
  }

  async call(method, url, body) {
    const token = await this.auth();
    const res = await this.fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Play ${method} ${url.replace(API, '').replace(REPORTING, '')}: HTTP ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  }

  /** Runs `fn(editId)` inside a Play edit; commits only when fn returns true and this is not a dry run. */
  async withEdit(fn) {
    const { id } = await this.call('POST', `${API}/edits`, {});
    let commit = false;
    try {
      commit = await fn(id);
      if (commit && !this.dryRun) {
        await this.call('POST', `${API}/edits/${id}:commit`);
        return true;
      }
      if (commit) this.log('[dry run] would commit the edit');
      return false;
    } finally {
      if (!(commit && !this.dryRun)) await this.call('DELETE', `${API}/edits/${id}`).catch(() => {});
    }
  }

  async track(editId, track) {
    return this.call('GET', `${API}/edits/${editId}/tracks/${track}`);
  }

  async putTrack(editId, track, releases) {
    const body = { track, releases };
    if (this.dryRun) {
      this.log(`[dry run] would set the ${track} track to: ${JSON.stringify(releases)}`);
      return body;
    }
    return this.call('PUT', `${API}/edits/${editId}/tracks/${track}`, body);
  }

  /** Read-only snapshot of a track (opens and discards an edit). */
  async readTrack(track) {
    let out = null;
    await this.withEdit(async (editId) => {
      out = await this.track(editId, track);
      return false;
    });
    return out;
  }

  /**
   * Internal -> Production as a staged rollout. Refuses when the versionCode is not on the internal track, or when
   * production already has an unfinished staged rollout (unless replaceRollout).
   */
  async promoteToProduction({ versionCode, name, fraction, releaseNotes, replaceRollout = false }) {
    const vc = String(versionCode);
    return this.withEdit(async (editId) => {
      const internal = await this.track(editId, 'internal');
      if (!(internal.releases ?? []).some((r) => (r.versionCodes ?? []).map(String).includes(vc))) {
        throw new Error(`versionCode ${vc} is not on the Play internal track; refusing to send it to production.`);
      }
      const prod = await this.track(editId, 'production');
      const releases = prod.releases ?? [];
      if (releases.some((r) => (r.versionCodes ?? []).map(String).includes(vc))) {
        this.log(`versionCode ${vc} is already on production (${releases.map((r) => `${r.name}:${r.status}`).join(', ')}); nothing to do.`);
        return false;
      }
      const unfinished = releases.filter((r) => r.status === 'inProgress' || r.status === 'halted' || r.status === 'draft');
      if (unfinished.length && !replaceRollout) {
        throw new Error(`production already has an unfinished release (${unfinished.map((r) => `${r.name} ${r.status} ${r.userFraction ?? ''}`).join(', ')}). Finish or halt it first, or run with replace_rollout.`);
      }
      const completed = releases.filter((r) => r.status === 'completed').slice(0, 1);
      const release = { name, versionCodes: [vc], status: 'inProgress', userFraction: fraction };
      if (releaseNotes) release.releaseNotes = [{ language: 'en-US', text: releaseNotes.slice(0, 500) }];
      await this.putTrack(editId, 'production', [release, ...completed]);
      this.log(`Production: ${name} (${vc}) staged at ${Math.round(fraction * 100)} %${this.dryRun ? ' (dry run)' : ''}.`);
      return true;
    });
  }

  /** Changes the staged production release: 'complete' (100 %), 'halt', 'resume', or a new fraction. */
  async changeRollout(action, fraction) {
    return this.withEdit(async (editId) => {
      const prod = await this.track(editId, 'production');
      const releases = prod.releases ?? [];
      const staged = releases.find((r) => (r.status === 'inProgress' || r.status === 'halted') && r.userFraction !== undefined);
      if (!staged) {
        this.log('No staged production rollout to change.');
        return false;
      }
      const others = releases.filter((r) => r !== staged && r.status === 'completed');
      let next;
      if (action === 'complete') next = [{ ...withoutFraction(staged), status: 'completed' }];
      else if (action === 'halt') next = [{ ...staged, status: 'halted' }, ...others];
      else if (action === 'resume') next = [{ ...staged, status: 'inProgress' }, ...others];
      else if (action === 'fraction') next = [{ ...staged, status: 'inProgress', userFraction: fraction }, ...others];
      else throw new Error(`unknown rollout action ${action}`);
      await this.putTrack(editId, 'production', next);
      this.log(`Production ${staged.name} (${(staged.versionCodes ?? []).join(',')}): ${action}${this.dryRun ? ' (dry run)' : ''}.`);
      return true;
    });
  }

  /** Daily crash-rate rows for the last `days` days with data, by versionCode. Throws when the Reporting API is not
   * enabled or the account lacks access; callers treat that as "no vitals". */
  async crashRows(days = 7) {
    const meta = await this.call('GET', `${REPORTING}/crashRateMetricSet`);
    const daily = (meta.freshnessInfo?.freshnesses ?? []).find((f) => f.aggregationPeriod === 'DAILY');
    const end = daily?.latestEndTime;
    if (!end) throw new Error('the Reporting API has no daily crash data yet');
    const endDate = new Date(Date.UTC(end.year, end.month - 1, end.day));
    const startDate = new Date(endDate.getTime() - days * 86400000);
    const tz = end.timeZone ?? { id: 'America/Los_Angeles' };
    const asDate = (d) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), timeZone: tz });
    const res = await this.call('POST', `${REPORTING}/crashRateMetricSet:query`, {
      timelineSpec: { aggregationPeriod: 'DAILY', startTime: asDate(startDate), endTime: asDate(endDate) },
      dimensions: ['versionCode'],
      metrics: ['userPerceivedCrashRate', 'distinctUsers'],
      pageSize: 1000,
    });
    return res.rows ?? [];
  }
}

function withoutFraction(r) {
  const copy = { ...r };
  delete copy.userFraction;
  return copy;
}
