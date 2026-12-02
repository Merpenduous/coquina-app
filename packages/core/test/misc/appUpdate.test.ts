// The minimum-version gate (src/misc/appUpdate.ts): parsing config/app, what a build is asked, the callable field.
import { expect, test } from 'vitest';
import { AppUpdate, AppUpdateWords } from '../../src/misc/appUpdate';

test('a missing, empty or malformed doc asks nothing (fail open)', () => {
  for (const d of [null, undefined, 'x', 7, [], {}, { minBuild: 'x', recommendBuild: [1], minWeb: '2026', message: 5 }]) {
    const cfg = AppUpdate.parse(d);
    expect(AppUpdate.need(cfg, 'android', 1012)).toBe('none');
    expect(AppUpdate.need(cfg, 'ios', 1)).toBe('none');
    expect(AppUpdate.need(cfg, 'web', 202601010000)).toBe('none');
    expect(cfg.message).toBeNull();
  }
});

test('below minBuild is required, below recommendBuild is recommended, per platform', () => {
  const cfg = AppUpdate.parse({ minBuild: { android: 1012, ios: 1010 }, recommendBuild: { android: 1013, ios: 1013 } });
  expect(AppUpdate.need(cfg, 'android', 1011)).toBe('required');
  expect(AppUpdate.need(cfg, 'android', 1012)).toBe('recommended');
  expect(AppUpdate.need(cfg, 'android', 1013)).toBe('none');
  expect(AppUpdate.need(cfg, 'ios', 1011)).toBe('recommended');
  expect(AppUpdate.need(cfg, 'ios', 1009)).toBe('required');
  // An unknown build is never asked.
  expect(AppUpdate.need(cfg, 'android', null)).toBe('none');
  // The website has its own numbers.
  expect(AppUpdate.need(cfg, 'web', 1)).toBe('none');
});

test('only whole positive numbers count; one platform can be left out', () => {
  const cfg = AppUpdate.parse({ minBuild: { android: 1012.5, ios: -3 }, recommendBuild: { android: 1013 } });
  expect(cfg.minBuild).toEqual({ android: null, ios: null });
  expect(AppUpdate.need(cfg, 'android', 1012)).toBe('recommended');
  expect(AppUpdate.need(cfg, 'ios', 1)).toBe('none');
});

test('the website: minWeb and recommendWeb against its build stamp', () => {
  const cfg = AppUpdate.parse({ minWeb: 202612021200, recommendWeb: 202612030900 });
  expect(AppUpdate.need(cfg, 'web', 202612011200)).toBe('required');
  expect(AppUpdate.need(cfg, 'web', 202612021200)).toBe('recommended');
  expect(AppUpdate.need(cfg, 'web', 202612030900)).toBe('none');
});

test('message is trimmed and capped; blank is none', () => {
  expect(AppUpdate.parse({ message: '  This one fixes sign-in.  ' }).message).toBe('This one fixes sign-in.');
  expect(AppUpdate.parse({ message: '   ' }).message).toBeNull();
  expect(AppUpdate.parse({ message: 'x'.repeat(400) }).message).toHaveLength(AppUpdate.MESSAGE_MAX);
});

test('withClient adds _client to object data, makes it for no data, and leaves other shapes alone', () => {
  const c = { build: 1012, platform: 'android' as const };
  expect(AppUpdate.withClient({ kind: 'tags' }, c)).toEqual({ kind: 'tags', _client: { build: 1012, platform: 'android' } });
  expect(AppUpdate.withClient(null, c)).toEqual({ _client: { build: 1012, platform: 'android' } });
  expect(AppUpdate.withClient(undefined, c)).toEqual({ _client: { build: 1012, platform: 'android' } });
  expect(AppUpdate.withClient([1, 2], c)).toEqual([1, 2]);
  expect(AppUpdate.withClient('x', c)).toBe('x');
  // No build known: the data goes as it is.
  const data = { a: 1 };
  expect(AppUpdate.withClient(data, null)).toBe(data);
  // The caller's object is not changed.
  AppUpdate.withClient(data, c);
  expect(data).toEqual({ a: 1 });
});

test('isUpdateRequired: only failed-precondition with reason updateRequired (React Native and web codes)', () => {
  expect(AppUpdate.isUpdateRequired({ code: 'failed-precondition', details: { reason: 'updateRequired' } })).toBe(true);
  expect(AppUpdate.isUpdateRequired({ code: 'functions/failed-precondition', details: { reason: 'updateRequired' } })).toBe(true);
  expect(AppUpdate.isUpdateRequired({ code: 'failed-precondition', details: { reason: 'other' } })).toBe(false);
  expect(AppUpdate.isUpdateRequired({ code: 'failed-precondition', details: null })).toBe(false);
  expect(AppUpdate.isUpdateRequired({ code: 'unauthenticated', details: { reason: 'updateRequired' } })).toBe(false);
  expect(AppUpdate.isUpdateRequired(null)).toBe(false);
  expect(AppUpdate.isUpdateRequired(new Error('x'))).toBe(false);
});

test('store links and words', () => {
  expect(AppUpdate.storeUrl('android')).toBe('https://play.google.com/store/apps/details?id=digital.bluegrass.coquina');
  expect(AppUpdate.storeUrl('ios')).toBe('https://apps.apple.com/app/id6839231428');
  expect(AppUpdateWords.readyBody(AppUpdateWords.storeName('android'))).toBe('Update from Google Play to get the newest features and fixes.');
  expect(AppUpdateWords.requiredBody(AppUpdateWords.storeName('ios'))).toContain('Update from the App Store to carry on.');
  expect(AppUpdateWords.requiredBody('Google Play')).toContain('are kept');
});
