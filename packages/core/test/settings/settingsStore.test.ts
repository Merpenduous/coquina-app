// Twin of the store groups of coquina_flutter test/data/settings_store_test.dart and settings_test.dart: the
// DataStore files the Kotlin app left (written by the real androidx.datastore 1.3.0 serializer) read through
// SettingsStore, writes that keep every other key, defaults, and corrupt-file recovery.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { decodePreferences, pref } from '../../src/settings/preferencesProto';
import { fillSlotsOf, PreferencesFile, SettingsStore } from '../../src/settings/settingsStore';
import { nodeFiles } from '../data/nodeFiles';

const fixtures = join(__dirname, '..', 'fixtures', 'datastore');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-settings-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const copy = (name: string): string => {
  const to = join(dir, name);
  copyFileSync(join(fixtures, name), to);
  return to;
};
const settingsAt = (path: string): SettingsStore => new SettingsStore(new PreferencesFile(nodeFiles, path));

test('reads every Settings.kt key with its Kotlin default rules', () => {
  const s = settingsAt(copy('settings.preferences_pb'));
  expect(s.unitSystem.value).toBe('METRIC');
  expect(s.starterDone.value).toBe(true);
  expect(s.isSeeded()).toBe(true);
  expect(s.firstRunDone.value).toBe(true); // absent: seeded || starter_done
  expect(s.storePreference.value).toBe('MEIJER');
  expect(s.lastSyncAt.value).toBe(1764000000123);
  expect(s.syncOwnerUid()).toBe('uid-Abc_123');
  expect(s.photoBackupOn.value).toBe(false);
  expect(s.photoBackupAnyNetwork.value).toBe(true);
  expect(s.photoBackupTold.value).toBe(true);
});

test('an explicit first_run_done wins; unknown enum names fall back to US and KROGER', () => {
  const s = settingsAt(copy('settings_explicit.preferences_pb'));
  expect(s.firstRunDone.value).toBe(false);
  expect(s.unitSystem.value).toBe('US');
  expect(s.storePreference.value).toBe('KROGER');
});

test('a missing or empty file reads every default and is not created by reading', () => {
  const missing = join(dir, 'datastore', 'settings.preferences_pb');
  for (const s of [settingsAt(missing), settingsAt(copy('empty.preferences_pb')), SettingsStore.inMemory()]) {
    expect(s.unitSystem.value).toBe('US');
    expect(s.starterDone.value).toBe(false);
    expect(s.isSeeded()).toBe(false);
    expect(s.firstRunDone.value).toBe(false);
    expect(s.storePreference.value).toBe('KROGER');
    expect(s.lastSyncAt.value).toBeNull();
    expect(s.syncOwnerUid()).toBeNull();
    expect(s.photoBackupOn.value).toBe(true);
    expect(s.photoBackupAnyNetwork.value).toBe(false);
    expect(s.photoBackupTold.value).toBe(false);
    expect(s.librarySort.value).toBe('recent');
    expect(s.fillFavoritePercent.value).toBe(50);
    expect(s.fillSlots.value).toEqual(['DINNER']);
    expect(s.advancedFeaturesEnabled.value).toBe(true);
    expect(s.readingTextPercent.value).toBe(100);
    expect(s.familyNotifyOn()).toBe(true);
  }
  expect(existsSync(missing)).toBe(false);
});

test('a write keeps every other key and leaves no scratch file', () => {
  const f = copy('settings.preferences_pb');
  settingsAt(f).setPhotoBackupOn(true);
  const after = decodePreferences(new Uint8Array(readFileSync(f)));
  expect(after.size).toBe(9);
  expect(after.get('photo_backup_on')).toEqual(pref.boolean(true));
  expect(after.get('last_sync_at')).toEqual(pref.long(1764000000123));
  expect([...after.keys()]).toEqual([...decodePreferences(new Uint8Array(readFileSync(join(fixtures, 'settings.preferences_pb')))).keys()]);
  expect(existsSync(`${f}.tmp`)).toBe(false);
});

test('a corrupt file reads as empty, is reset like Kotlin, and its bytes are kept aside', () => {
  const f = join(dir, 'settings.preferences_pb');
  writeFileSync(f, Uint8Array.from([0x0a, 0xff, 0x01]));
  const store = new PreferencesFile(nodeFiles, f);
  const s = new SettingsStore(store);
  expect(s.firstRunDone.value).toBe(false);
  expect(store.replacedCorruptFile).toBe(true);
  expect(readFileSync(f).length).toBe(0);
  expect([...readFileSync(`${f}.corrupt`)]).toEqual([0x0a, 0xff, 0x01]);
});

test("the team's note to people without a pack is not shown until it is marked shown", () => {
  const s = SettingsStore.inMemory();
  expect(s.freeNoteShown.value).toBe(false);
  s.setFreeNoteShown(true);
  expect(s.freeNoteShown.value).toBe(true);
  const f = copy('settings.preferences_pb');
  settingsAt(f).setFreeNoteShown(true);
  expect(decodePreferences(new Uint8Array(readFileSync(f))).get('free_note_shown')).toEqual(pref.boolean(true));
  expect(settingsAt(f).freeNoteShown.value).toBe(true);
});

// settings_test.dart
test('firstRunDone_defaultsToTheMilestone1FirstLaunchFlags', () => {
  const seeded = SettingsStore.inMemory();
  seeded.setSeeded();
  expect(seeded.firstRunDone.value).toBe(true);
  const starter = SettingsStore.inMemory();
  starter.setStarterDone(true);
  expect(starter.firstRunDone.value).toBe(true);
  starter.setFirstRunDone(false);
  expect(starter.firstRunDone.value).toBe(false);
});

test('syncOwnerUid_roundTripsAndIsWiped', () => {
  const s = SettingsStore.inMemory();
  s.setSyncOwnerUid('u1');
  expect(s.syncOwnerUid()).toBe('u1');
  s.clearAll();
  expect(s.syncOwnerUid()).toBeNull();
});

test('views emit once per change; clamps and slot lists', () => {
  const s = SettingsStore.inMemory();
  const seen: number[] = [];
  const sub = s.readingTextPercent.subscribe((v) => seen.push(v));
  s.setReadingTextPercent(500);
  s.setUnitSystem('METRIC'); // another key: no emission
  s.setReadingTextPercent(10);
  sub.close();
  expect(seen).toEqual([100, 200, 80]);
  s.setFillSlots(['SNACK', 'BREAKFAST']);
  expect(s.fillSlots.value).toEqual(['BREAKFAST', 'SNACK']);
  expect(fillSlotsOf(' LUNCH ,x')).toEqual(['LUNCH']);
  expect(fillSlotsOf('')).toEqual(['DINNER']);
  // Todd (2026-12-02): Plan my meals' "Include Sounds good recipes" is on until turned off, and stays as set.
  expect(s.fillSoundsGood.value).toBe(true);
  s.setFillSoundsGood(false);
  expect(s.fillSoundsGood.value).toBe(false);
  s.setFillSoundsGood(true);
  expect(s.fillSoundsGood.value).toBe(true);
});

// AI economics review (Todd 2026-12-02): natural voices moved from Neural2 to WaveNet. A voice saved before reads as its
// WaveNet twin, so Cook mode keeps the person's natural voice; a new pick is kept as it is.
test('a Neural2 cook voice saved before the WaveNet switch reads as its WaveNet twin', () => {
  const s = settingsAt(join(dir, 'voice.preferences_pb'));
  s.setCookVoice('en-GB-Neural2-A');
  expect(s.cookVoice()).toBe('en-GB-Wavenet-A');
  s.setCookVoice('en-US-Wavenet-D');
  expect(s.cookVoice()).toBe('en-US-Wavenet-D');
  s.setCookVoice(null);
  expect(s.cookVoice()).toBe(null);
});

test('firstRunStep_isKeptUntilFirstRunEnds_andAnExplicitFalseOutranksTheStarterFallback', () => {
  const s = SettingsStore.inMemory();
  expect(s.firstRunStep.value).toBeNull();
  s.setFirstRunDone(false);
  s.setFirstRunStep('STARTER');
  s.setStarterDone(true); // the starter step finished mid-way through first run
  expect(s.firstRunDone.value).toBe(false);
  expect(s.firstRunStep.value).toBe('STARTER');
  s.setFirstRunStep(null);
  s.setFirstRunDone(true);
  expect(s.firstRunStep.value).toBeNull();
  expect(s.firstRunDone.value).toBe(true);
});
