// 2026-12-02 (AI economics review): the family syncs for 12 months after the family's last pack purchase by anyone in
// it. families/{fid}.syncUntil from the server; the same words as the website's model.js familySyncNote.
import { expect, test } from 'vitest';
import { FAMILY_SYNC, FamilySyncStatus, family, familyEquals, familySyncs } from '../../src/family/family';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2027-06-01T12:00:00Z');
const fam = (entitled: boolean, syncUntil: number | null) => family('f1', 'Clarks', [], { entitled, syncUntil });

test('the constants match the server (functions/config.js FAMILY_SYNC)', () => {
  expect(FAMILY_SYNC).toEqual({ months: 12, remindDays: 30, maxMembers: 20 });
  expect(FamilySyncStatus.date(Date.parse('2028-03-03T23:00:00Z'))).toBe('March 3, 2028');
});

test('syncs while entitled and the window is not over; no date = no end', () => {
  expect(familySyncs(fam(true, NOW + DAY), NOW)).toBe(true);
  expect(familySyncs(fam(true, NOW - DAY), NOW)).toBe(false);
  expect(familySyncs(fam(true, null), NOW)).toBe(true);
  expect(familySyncs(fam(false, NOW + DAY), NOW)).toBe(false);
  expect(fam(true, null).syncUntil).toBeNull();
  expect(family('f', 'n', []).syncUntil).toBeNull();
  expect(familyEquals(fam(true, 5), fam(true, 6))).toBe(false);
});

test('the note: on with the date, a reminder in the last 30 days, paused (nothing deleted), never, no end date', () => {
  expect(FamilySyncStatus.note(fam(true, Date.parse('2028-01-01T00:00:00Z')), NOW)).toEqual({
    kind: 'on', text: 'Sync on until January 1, 2028. Any pack purchase by anyone in the family extends it.' });
  const soon = FamilySyncStatus.note(fam(true, NOW + 20 * DAY), NOW);
  expect(soon.kind).toBe('remind');
  expect(soon.text).toBe('Family sync pauses on June 21, 2027. Nothing will be deleted. Any pack purchase by anyone in the family keeps it on for another 12 months.');
  const over = FamilySyncStatus.note(fam(true, NOW - DAY), NOW);
  expect(over.kind).toBe('paused');
  expect(over.text).toBe("Family sync paused on May 31, 2027. Nothing was deleted: the family's plan and list are kept, and everyone has their own meanwhile. Any pack purchase by anyone in the family turns it back on.");
  expect(FamilySyncStatus.note(fam(false, null), NOW)).toEqual({ kind: 'never',
    text: 'Your family shares one plan and one grocery list for 12 months after anyone in it buys a feature pack. Until then, everyone keeps their own.' });
  expect(FamilySyncStatus.note(fam(true, null), NOW)).toEqual({ kind: 'none', text: null });
  for (const f of [fam(true, NOW + 400 * DAY), fam(true, NOW + DAY), fam(true, NOW - DAY), fam(false, null)]) {
    expect((FamilySyncStatus.note(f, NOW).text ?? '').toLowerCase()).not.toContain('unlimited');
  }
});
