// Todd's change (2026-11-30): the Advanced features switches follow the account, and the family can turn them off.
import { expect, test } from 'vitest';
import { AdvancedAccounts, FamilyOwners } from '../../src/cloud/advancedAccount';
import { SettingsStore } from '../../src/settings/settingsStore';

test('the account doc: missing is null, missing fields read as on, unknown feature names are dropped', () => {
  expect(AdvancedAccounts.fromDoc(null)).toBeNull();
  expect(AdvancedAccounts.fromDoc({})).toEqual({ enabled: true, off: '', experience: null });
  expect(AdvancedAccounts.fromDoc({ enabled: false, off: 'snap,laser,cleanUp' })).toEqual({ enabled: false, off: 'cleanUp,snap', experience: null });
  // Experience (2026-12-01): the hidden list rides along; unknown names dropped, '' = chosen with nothing hidden.
  expect(AdvancedAccounts.fromDoc({ experience: 'rate,zap,plan' })).toEqual({ enabled: true, off: '', experience: 'plan,rate' });
  expect(AdvancedAccounts.fromDoc({ experience: '' })?.experience).toBe('');
  expect(AdvancedAccounts.same({ enabled: true, off: '', experience: null }, { enabled: true, off: '', experience: null })).toBe(true);
  expect(AdvancedAccounts.same({ enabled: true, off: '', experience: null }, { enabled: true, off: '', experience: '' })).toBe(false);
  expect(AdvancedAccounts.same({ enabled: true, off: '', experience: null }, null)).toBe(false);
});

test('the owner: ownerUid, else the creator, else who joined first; the owner is never switched off', () => {
  const f = { createdBy: 'a', members: { a: { joinedAt: { seconds: 1 } }, b: { joinedAt: { seconds: 2 } } }, advancedOffUids: ['b', 'a'] };
  expect(FamilyOwners.ownerOf(f)).toBe('a');
  expect(FamilyOwners.ownerOf({ ...f, createdBy: 'gone' })).toBe('a');
  expect(FamilyOwners.ownerOf({ ...f, ownerUid: 'b' })).toBe('b');
  expect(FamilyOwners.ownerOf({ members: { c: { joinedAt: 9 }, b: { joinedAt: 3 } } })).toBe('b');
  expect(FamilyOwners.ownerOf({ members: {} })).toBeNull();
  expect(FamilyOwners.ownerTurnedOff(f, 'b')).toBe(true);
  expect(FamilyOwners.ownerTurnedOff(f, 'a')).toBe(false);
  expect(FamilyOwners.ownerTurnedOff(f, null)).toBe(false);
  expect(FamilyOwners.blocks(f, 'b')).toBe(true);
  expect(FamilyOwners.blocks({ ...f, advancedOffUids: [] }, 'b')).toBe(false);
  expect(FamilyOwners.blocks({ ...f, advancedOffUids: [], advancedOff: true }, 'a')).toBe(true);
  expect(FamilyOwners.blocks(null, 'b')).toBe(false);
});

test('the family block turns advanced features off without changing the person\'s own choice', () => {
  const s = SettingsStore.inMemory();
  const seen: boolean[] = [];
  const sub = s.advancedFeaturesEnabled.subscribe((v) => seen.push(v));
  expect(s.advancedFeaturesEnabled.value).toBe(true);
  s.familyBlock.value = true;
  expect(s.advancedFeaturesEnabled.value).toBe(false);
  expect(s.advancedFeaturesChosen.value).toBe(true);
  s.setAdvancedFeaturesEnabled(false);
  s.familyBlock.value = false;
  expect(s.advancedFeaturesEnabled.value).toBe(false);
  s.setAdvancedFeaturesEnabled(true);
  expect(s.advancedFeaturesEnabled.value).toBe(true);
  sub.close();
  expect(seen).toEqual([true, false, true]);
});
