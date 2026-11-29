// Twin of coquina_flutter test/services/consents/adapt_consent_test.dart (Todd's change 1.0.22).
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AdaptConsentException, AdaptConsentStore, InMemoryConsentRemote } from '../../src/ai/adaptConsent';
import { AdaptLogic } from '../../src/tidy/adapt';
import { nodeFiles } from '../data/nodeFiles';

let dir: string;
const dirs: string[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'adapt-consent'));
  dirs.push(dir);
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const store = (remote: InMemoryConsentRemote, at = dir) =>
  new AdaptConsentStore(nodeFiles, AdaptConsentStore.fileIn(at), remote, () => 'android', () => '1.0.22 (122)');

test('the record: exactly the fields the rules allow, the hash of the exact text (same as the server)', () => {
  expect(AdaptConsentStore.docId).toBe('adapt_v1');
  // functions config.js ADAPT_DISCLAIMER.textHash (functions test/model.test.js pins the same value).
  expect(AdaptConsentStore.textHash).toBe('b3d92b068425d377c7d124a4a2d12654764426adc17bdb5120e0445d35982211');
  expect(store(new InMemoryConsentRemote()).fields()).toEqual({
    disclaimerVersion: AdaptLogic.disclaimerVersion,
    textHash: AdaptConsentStore.textHash,
    appVersion: '1.0.22 (122)',
    platform: 'android',
  });
  const long = new AdaptConsentStore(null, null, new InMemoryConsentRemote(), () => 'ios', () => 'x'.repeat(60));
  expect(String(long.fields()['appVersion']).length).toBe(40);
});

test('accept writes the server record first, then the phone copy; later the phone copy answers offline', async () => {
  const remote = new InMemoryConsentRemote();
  const s = store(remote);
  expect(await s.acceptedHere('u1')).toBe(false);
  await s.accept('u1');
  expect([...remote.docs.keys()]).toEqual(['users/u1/consents/adapt_v1']);
  expect([...remote.docs.values()][0]!['acceptedAt']).toBe('server time');
  expect(await s.acceptedHere('u1')).toBe(true);
  expect(await s.acceptedHere('u2')).toBe(false); // per account
  remote.offline = true;
  expect(await store(remote).acceptedHere('u1')).toBe(true);
});

test('offline at "I understand": nothing is kept, so the next Adapt asks again', async () => {
  const remote = new InMemoryConsentRemote();
  remote.offline = true;
  const s = store(remote);
  await expect(s.accept('u1')).rejects.toBeInstanceOf(AdaptConsentException);
  expect(await s.acceptedHere('u1')).toBe(false);
  expect(remote.docs.size).toBe(0);
  await expect(new AdaptConsentStore().accept('u1')).rejects.toBeInstanceOf(AdaptConsentException);
});

test('a record already on the server (another phone) is kept, never written again (create-only)', async () => {
  const remote = new InMemoryConsentRemote();
  await store(remote).accept('u1');
  const other = mkdtempSync(join(tmpdir(), 'adapt-consent-2'));
  dirs.push(other);
  const phone2 = new AdaptConsentStore(nodeFiles, AdaptConsentStore.fileIn(other), remote);
  expect(await phone2.acceptedHere('u1')).toBe(false); // remembered per phone
  await phone2.accept('u1');
  expect(remote.creates).toBe(1);
  expect(await phone2.acceptedHere('u1')).toBe(true);
});

test('forget and clear ask again', async () => {
  const s = store(new InMemoryConsentRemote());
  await s.accept('u1');
  await s.accept('u2');
  await s.forget('u1');
  expect([await s.acceptedHere('u1'), await s.acceptedHere('u2')]).toEqual([false, true]);
  await s.clear();
  expect(await s.acceptedHere('u2')).toBe(false);
  expect(existsSync(AdaptConsentStore.fileIn(dir))).toBe(false);
});

test('an older version on the phone asks again', async () => {
  writeFileSync(AdaptConsentStore.fileIn(dir), '{"u1":0}');
  expect(await store(new InMemoryConsentRemote()).acceptedHere('u1')).toBe(false);
  writeFileSync(AdaptConsentStore.fileIn(dir), 'not json');
  expect(await store(new InMemoryConsentRemote()).acceptedHere('u1')).toBe(false);
});
