import { describe, expect, test } from 'vitest';
import { AppPaths } from '../../src/data/appPaths';

describe('AppPaths', () => {
  test('Android: the same files the Kotlin and Flutter apps use', () => {
    const p = new AppPaths('/data/user/0/digital.bluegrass.coquina/files', '/data/user/0/digital.bluegrass.coquina/cache');
    expect(p.recipeDb).toBe('/data/user/0/digital.bluegrass.coquina/databases/recipe.db');
    expect(p.settingsFile).toBe('/data/user/0/digital.bluegrass.coquina/files/datastore/settings.preferences_pb');
    expect(p.entitlementFile).toBe('/data/user/0/digital.bluegrass.coquina/files/datastore/entitlement.preferences_pb');
    expect(p.recipePhotosDir).toBe('/data/user/0/digital.bluegrass.coquina/files/recipe-photos');
    expect(p.flutterTakeoverMarker).toBe('/data/user/0/digital.bluegrass.coquina/files/flutter-takeover.json');
    expect(p.flutterBackupDir).toBe('/data/user/0/digital.bluegrass.coquina/databases/flutter-backup');
  });

  test('iPhone: Library/Application Support as filesDir, Library/databases beside it', () => {
    const p = new AppPaths('/var/mobile/Containers/Data/Application/X/Library/Application Support/', '/tmp');
    expect(p.recipeDb).toBe('/var/mobile/Containers/Data/Application/X/Library/databases/recipe.db');
    expect(p.settingsFile).toBe(
      '/var/mobile/Containers/Data/Application/X/Library/Application Support/datastore/settings.preferences_pb',
    );
  });
});
