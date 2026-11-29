// Twin of coquina_flutter test/services/notify/family_notify_test.dart.
import { createHash } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { authUser, type AuthUser } from '../../src/cloud/cloudContracts';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { FamilyNotifyDevices, type DeviceDocs, type PushTokens } from '../../src/notify/familyNotify';
import { SettingsStore } from '../../src/settings/settingsStore';

class Push implements PushTokens {
  tokenValue: string | null = 'tok-1';
  allowed = true;
  asked = 0;
  async askPermission(): Promise<boolean> {
    this.asked++;
    return this.allowed;
  }
  async token(): Promise<string | null> {
    return this.tokenValue;
  }
  onTokenRefresh(): () => void {
    return () => {};
  }
  onForeground(): () => void {
    return () => {};
  }
}

class Docs implements DeviceDocs {
  readonly docs = new Map<string, Record<string, unknown>>();
  writes = 0;
  async put(uid: string, id: string, data: Record<string, unknown>): Promise<void> {
    this.writes++;
    this.docs.set(`${uid}/${id}`, data);
  }
  async remove(uid: string, id: string): Promise<void> {
    this.docs.delete(`${uid}/${id}`);
  }
}

let push: Push;
let docs: Docs;
let user: MutableStateFlow<AuthUser | null>;
let family: MutableStateFlow<string | null>;
let settings: SettingsStore;
let devices: FamilyNotifyDevices;
const ann = authUser('ann', null, 'Ann', null);
const id = FamilyNotifyDevices.idOf('tok-1');

beforeEach(() => {
  push = new Push();
  docs = new Docs();
  user = new MutableStateFlow<AuthUser | null>(null);
  family = new MutableStateFlow<string | null>(null);
  settings = SettingsStore.inMemory();
  devices = new FamilyNotifyDevices(push, docs, user, settings, 'android', family);
});

test('theDocumentId_isDartsSha256Prefix', () => {
  expect(id).toBe(createHash('sha256').update('tok-1').digest('hex').substring(0, 24));
});

test('noFamily_noDocument_andNoPermissionQuestion', async () => {
  user.value = ann;
  await devices.refresh();
  expect(docs.docs.size).toBe(0);
  expect(push.asked).toBe(0);
});

test('inAFamily_writesTheDeviceOnce_untilSomethingChanges', async () => {
  user.value = ann;
  family.value = 'f1';
  await devices.refresh();
  await devices.refresh();
  expect(docs.writes).toBe(1);
  expect(docs.docs.get(`ann/${id}`)).toEqual({ token: 'tok-1', platform: 'android', familyNotify: true });
  await devices.setOn(false);
  expect(docs.docs.get(`ann/${id}`)!.familyNotify).toBe(false);
  expect(docs.writes).toBe(2);
});

test('signOut_forgetsTheDocumentFirst_soTheNextPersonDoesNotGetThem', async () => {
  user.value = ann;
  family.value = 'f1';
  await devices.refresh();
  await devices.forget();
  expect(docs.docs.size).toBe(0);
  expect(settings.familyNotifyRegistered()).toBeNull();
});

test('noToken_orPermissionRefused_writesNothing', async () => {
  user.value = ann;
  family.value = 'f1';
  push.tokenValue = null;
  await devices.refresh();
  push.tokenValue = 'tok-1';
  push.allowed = false;
  await devices.refresh();
  expect(docs.docs.size).toBe(0);
});

test('start_followsSignInAndTheFamily', async () => {
  devices.start();
  user.value = ann;
  family.value = 'f1';
  await new Promise((r) => setTimeout(r, 0));
  await devices.refresh();
  expect(docs.writes).toBe(1);
  devices.dispose();
});
