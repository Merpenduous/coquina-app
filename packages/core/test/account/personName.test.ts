// The name other people see (core/src/account/personName.ts): first name from the sign-in, or a neutral label; never
// any part of an email address. The website runs these functions too (coquina-core.ref), and the server's port
// (coquina firebase/functions/lib/personName.js) is checked against this file's cases.
import { expect, test } from 'vitest';
import { NO_NAME, PersonNames } from '../../src/account/personName';
import { IDEA_NO_NAME, IdeaLimits } from '../../src/ideas/ideas';

// Fake names and addresses only. Keep in step with the server's parity cases (coquina firebase/functions/test).
const PERSON_NAME_CASES: readonly (readonly [string | null | undefined, string])[] = [
  ['Sam Example', 'Sam'],
  ['  Jo   Fakename  ', 'Jo'],
  ['José María', 'José'],
  ['Prince', 'Prince'],
  [null, NO_NAME],
  [undefined, NO_NAME],
  ['', NO_NAME],
  ['   ', NO_NAME],
  ['sam.example@example.com', NO_NAME],
  ['sam.example@example.com Example', NO_NAME],
  ['Sam sam@example.com', 'Sam'],
  ['x'.repeat(40), 'x'.repeat(30)],
];

test('first word of the sign-in name, cut to 30; no name or an @ -> the neutral label', () => {
  for (const [given, want] of PERSON_NAME_CASES) expect([given, PersonNames.firstName(given)]).toEqual([given, want]);
  expect(PersonNames.maxLength).toBe(30);
});

test('the neutral label is "A Coquina cook", fits every name rule (ideas 1..30, members 1..60) and names no email', () => {
  expect(NO_NAME).toBe('A Coquina cook');
  expect(NO_NAME.length).toBeGreaterThanOrEqual(1);
  expect(NO_NAME.length).toBeLessThanOrEqual(30);
  expect(NO_NAME).not.toContain('@');
});

test('a context can pass its own fallback; it is used only when there is no usable name', () => {
  expect(PersonNames.firstName(null, 'A member')).toBe('A member');
  expect(PersonNames.firstName('fake.person@example.com', 'A member')).toBe('A member');
  expect(PersonNames.firstName('Ann Lee', 'A member')).toBe('Ann');
});

test('the Ideas board uses the same rule', () => {
  expect(IDEA_NO_NAME).toBe(NO_NAME);
  expect(IdeaLimits.nameMax).toBe(PersonNames.maxLength);
  for (const [given, want] of PERSON_NAME_CASES) expect(IdeaLimits.firstName(given)).toBe(want);
});
