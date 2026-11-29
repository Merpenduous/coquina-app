// Twin of coquina_flutter test/domain/mealtrain/meal_train_logic_test.dart (itself the port of Kotlin
// MealTrainLogicTest.kt: all 27 tests, same names, inputs and expected values), plus its extra java.time checks.
// The Dart "returned lists are read-only" test is left out: JS arrays are not.
import { describe, expect, test } from 'vitest';
import { LocalDate, LocalDateTime, LocalTime, ZonedDateTime, ZoneId } from '../../src/kotlin/time';
import {
  ALL_DAYS,
  claim as mkClaim,
  claimResultToString,
  claimToString,
  duplicateWarningMessage,
  duplicateWarningToString,
  mealTrain,
  mealTrainSlot,
  mealTrainSlotToString,
  MealTrainLogic,
  reminderEpochMillis,
  slotIsOpen,
  type Claim,
  type ClaimKind,
  type ClaimResult,
  type MealTrainSlot,
} from '../../src/mealtrain/mealTrain';

const mon = LocalDate.of(2026, 3, 2); // a Monday
const tue = mon.plusDays(1);
const wed = mon.plusDays(2);
const thu = mon.plusDays(3);
const fri = mon.plusDays(4);

const train = mealTrain('t1', 'g1', 'org', 'the Parkers', mon, fri, {
  takeoutOk: false, householdSize: 4, allergies: 'No peanuts',
  address: '12 Elm Street', dropoffWindow: '5-6 pm', dropoffNotes: 'Cooler on the porch, call 859-555-0142',
});
const newYork = ZoneId.posix('America/New_York', 'EST5EDT,M3.2.0,M11.1.0');

const slots = (days: LocalDate[]): MealTrainSlot[] => days.map((it) => mealTrainSlot(`s${it.dayOfMonth}`, 't1', it));
const claim = (f: { name?: string; uid?: string; dish?: string; kind?: ClaimKind } = {}): Claim =>
  mkClaim(f.uid ?? 'ann', f.name ?? 'Ann Lee', f.dish ?? 'Beef lasagna', { kind: f.kind ?? 'MEAL' });
const claimed = (day: LocalDate, dish: string, f: { uid?: string; name?: string; kind?: ClaimKind } = {}): MealTrainSlot =>
  mealTrainSlot(`s${day.dayOfMonth}`, 't1', day, { claim: mkClaim(f.uid ?? `u${day}`, f.name ?? 'Sam Ray', dish, { kind: f.kind ?? 'MEAL' }) });

const ds = (xs: LocalDate[]): string[] => xs.map(String);
const show = (r: ClaimResult): string => claimResultToString(r);
function claimedSlot(r: ClaimResult): MealTrainSlot {
  if (r.kind !== 'Claimed') throw new Error(`expected Claimed, got ${show(r)}`);
  return r.slot;
}

test('openDaysAreSlotDaysMinusClaimed', () => {
  const s = [mealTrainSlot('a', 't1', mon), claimed(wed, 'Soup'), mealTrainSlot('c', 't1', fri)];
  expect(ds(MealTrainLogic.openDays(train, s))).toEqual(ds([mon, fri]));
});

test('openDaysFallBackToMaskWithoutSlots', () => {
  const t = { ...train, daysNeededMask: MealTrainLogic.maskOf([tue, thu]) };
  expect(ds(MealTrainLogic.openDays(t, []))).toEqual(ds([tue, thu]));
});

test('slotsOutsideRangeAreNotNeeded', () => {
  expect(ds(MealTrainLogic.neededDays(train, slots([mon, fri.plusDays(3)])))).toEqual(ds([mon]));
});

test('upcomingOpenDaysSkipPast', () => {
  expect(ds(MealTrainLogic.upcomingOpenDays(train, slots([mon, thu, fri]), wed))).toEqual(ds([thu, fri]));
});

test('claimOpenDaySucceeds', () => {
  const slot = claimedSlot(MealTrainLogic.claim(train, slots([mon, wed]), wed, claim(), 5));
  expect(slot.id).toBe('s4');
  expect(slot.day.equals(wed)).toBe(true);
  expect(slot.claim!.dishTitle).toBe('Beef lasagna');
  expect(slot.updatedAt).toBe(5);
});

test('claimFailsOutsideRange', () => {
  expect(show(MealTrainLogic.claim(train, slots([mon]), mon.minusDays(1), claim()))).toBe('OutsideRange');
  expect(show(MealTrainLogic.claim(train, slots([mon]), fri.plusDays(1), claim()))).toBe('OutsideRange');
});

test('claimFailsForAPastDay', () => {
  expect(show(MealTrainLogic.claim(train, slots([mon, wed]), mon, claim(), 0, tue))).toBe('PastDay');
  expect(MealTrainLogic.claim(train, slots([mon, wed]), wed, claim(), 0, wed).kind).toBe('Claimed');
  expect(MealTrainLogic.claim(train, slots([mon]), mon, claim()).kind).toBe('Claimed');
  expect(show(MealTrainLogic.claim(train, slots([mon]), mon.minusDays(1), claim(), 0, wed))).toBe('OutsideRange');
});

test('claimFailsWhenDayNotNeeded', () => {
  expect(show(MealTrainLogic.claim(train, slots([mon, wed]), tue, claim()))).toBe('NotNeeded');
});

test('claimFailsWhenAlreadyClaimed', () => {
  expect(show(MealTrainLogic.claim(train, [claimed(wed, 'Chili', { name: 'Sam Ray' })], wed, claim()))).toBe('AlreadyClaimed(by=Sam Ray)');
});

test('claimNeedsADish', () => {
  expect(show(MealTrainLogic.claim(train, slots([mon]), mon, claim({ dish: '  ' })))).toBe('MissingDish');
});

test('claimWithoutASlotIsRefused', () => {
  const t = { ...train, daysNeededMask: MealTrainLogic.maskBit(tue.dayOfWeek) };
  expect(show(MealTrainLogic.claim(t, [], tue, claim()))).toBe('NoSlot');
  expect(show(MealTrainLogic.claim(t, [], wed, claim()))).toBe('NotNeeded');
  expect(show(MealTrainLogic.claim(t, [], fri.plusDays(1), claim()))).toBe('OutsideRange');
  expect(show(MealTrainLogic.claim(t, [], tue, claim(), 0, wed))).toBe('PastDay');
  expect(claimedSlot(MealTrainLogic.claim(t, slots([tue]), tue, claim())).day.equals(tue)).toBe(true);
});

test('takeoutOnlyWhenAllowed', () => {
  const takeout = claim({ dish: '', kind: 'TAKEOUT' });
  expect(show(MealTrainLogic.claim(train, slots([mon]), mon, takeout))).toBe('TakeoutNotAllowed');
  const ok = claimedSlot(MealTrainLogic.claim({ ...train, takeoutOk: true }, slots([mon]), mon, takeout));
  expect(ok.claim!.dishTitle).toBe(MealTrainLogic.takeoutLabel);
  expect(ok.claim!.kind).toBe('TAKEOUT');
  const gift = claimedSlot(MealTrainLogic.claim({ ...train, takeoutOk: true }, slots([mon]), mon, { ...takeout, dishTitle: 'Gift card' }));
  expect(gift.claim!.dishTitle).toBe('Gift card');
});

test('takeoutSlotIsNotOpen', () => {
  const s = [claimed(mon, 'Gift card', { kind: 'TAKEOUT' }), mealTrainSlot('b', 't1', tue)];
  expect(ds(MealTrainLogic.openDays(train, s))).toEqual(ds([tue]));
});

test('unclaimRules', () => {
  const s = claimed(mon, 'Soup', { uid: 'ann' });
  expect(MealTrainLogic.canUnclaim(train, s, 'ann')).toBe(true);
  expect(MealTrainLogic.canUnclaim(train, s, 'org')).toBe(true);
  expect(MealTrainLogic.canUnclaim(train, s, 'bob')).toBe(false);
});

test('beefLasagnaClashesWithLasagna', () => {
  const w = MealTrainLogic.duplicateWarnings([claimed(tue, 'Lasagna')], 'Beef lasagna');
  expect(w.map(duplicateWarningToString)).toEqual(['DuplicateWarning(day=2026-03-03, title=Lasagna)']);
  expect(duplicateWarningMessage(w[0]!)).toBe('Lasagna already on Tue');
  expect(MealTrainLogic.duplicateWarnings([claimed(tue, 'Beef Lasagna')], 'lasagna')).toHaveLength(1);
});

test('duplicateIgnoresCaseFillerAndPlurals', () => {
  expect(MealTrainLogic.duplicateWarnings([claimed(wed, "Mom's Homemade Enchiladas")], 'chicken enchilada')).toHaveLength(1);
});

test('differentDishesDoNotClash', () => {
  const s = [claimed(tue, 'Chicken soup'), claimed(wed, 'Beef stew')];
  expect(MealTrainLogic.duplicateWarnings(s, 'Lasagna')).toEqual([]);
  expect(MealTrainLogic.duplicateWarnings(s, 'Chicken pot pie')).toEqual([]);
});

test('takeoutAndIgnoredDayNeverClash', () => {
  const s = [claimed(tue, 'Pizza', { kind: 'TAKEOUT' }), claimed(wed, 'Pizza')];
  expect(ds(MealTrainLogic.duplicateWarnings(s, 'pizza').map((it) => it.day))).toEqual(ds([wed]));
  expect(MealTrainLogic.duplicateWarnings(s, 'pizza', wed)).toEqual([]);
  expect(MealTrainLogic.duplicateWarnings(s, '  ')).toEqual([]);
});

test('duplicatesSortedByDay', () => {
  const s = [claimed(thu, 'Tacos'), claimed(mon, 'Fish tacos')];
  expect(ds(MealTrainLogic.duplicateWarnings(s, 'tacos').map((it) => it.day))).toEqual(ds([mon, thu]));
});

test('summaryNeverLeaksPrivateDetails', () => {
  const text = MealTrainLogic.recipientSummary(train, [claimed(mon, 'Lasagna, call 859-555-0142', { name: 'Ann Lee' }), mealTrainSlot('b', 't1', tue)]);
  expect(text).toContain('Meals for the Parkers');
  expect(text).toContain('Ann is bringing Lasagna');
  expect(text).toContain('still open');
  for (const leak of ['Elm', '5-6 pm', 'porch', '555', 'Lee']) expect(text).not.toContain(leak);
});

test('summaryShowsTakeout', () => {
  const text = MealTrainLogic.recipientSummary({ ...train, takeoutOk: true }, [claimed(mon, 'Gift card', { name: 'Bo', kind: 'TAKEOUT' })]);
  expect(text).toContain('Bo: Gift card');
});

test('nudgeListsOpenDaysWithoutAddress', () => {
  const text = MealTrainLogic.nudgeText(train, [claimed(mon, 'Soup'), mealTrainSlot('b', 't1', wed)], mon);
  expect(text).toContain('Wed Mar 4');
  expect(text).not.toContain('Mon Mar 2');
  expect(text).toContain('No peanuts');
  expect(text).not.toContain('Elm');
  expect(MealTrainLogic.nudgeText(train, [claimed(mon, 'Soup')], mon)).toContain('covered');
});

test('privateDetailsOnlyForOrganizerAndClaimers', () => {
  const s = [claimed(mon, 'Soup', { uid: 'ann' })];
  expect(MealTrainLogic.canSeePrivateDetails(train, s, 'org')).toBe(true);
  expect(MealTrainLogic.canSeePrivateDetails(train, s, 'ann')).toBe(true);
  expect(MealTrainLogic.canSeePrivateDetails(train, s, 'bob')).toBe(false);
  expect(MealTrainLogic.canSeePrivateDetails(train, s, null)).toBe(false);
  const hidden = MealTrainLogic.visibleTo(train, s, 'bob');
  expect([hidden.address, hidden.dropoffWindow, hidden.dropoffNotes, hidden.allergies]).toEqual([null, null, null, 'No peanuts']);
  expect(MealTrainLogic.visibleTo(train, s, 'ann').address).toBe('12 Elm Street');
});

test('remindersDayBefore6pmAndMorningOf8am', () => {
  const r = MealTrainLogic.reminderTimes(claimed(wed, 'Soup'), newYork);
  expect(r.map((it) => it.kind)).toEqual(['DAY_BEFORE', 'MORNING_OF']);
  expect(String(r[0]!.at.toLocalDateTime())).toBe('2026-03-03T18:00');
  expect(String(r[1]!.at.toLocalDateTime())).toBe('2026-03-04T08:00');
  expect(r[0]!.at.zone.equals(newYork)).toBe(true);
});

test('noRemindersForOpenSlotsAndPastOnesDropped', () => {
  expect(MealTrainLogic.reminderTimes(mealTrainSlot('a', 't1', wed), ZoneId.utc)).toEqual([]);
  const noonTue = ZonedDateTime.ofLocal(LocalDateTime.of(LocalDate.of(2026, 3, 3), LocalTime.of(19, 0)), ZoneId.utc).toEpochMilli();
  expect(MealTrainLogic.upcomingReminders(claimed(wed, 'Soup'), ZoneId.utc, noonTue).map((it) => it.kind)).toEqual(['MORNING_OF']);
});

test('reminderAcrossDstStaysAtLocalTime', () => {
  const r = MealTrainLogic.reminderTimes(claimed(LocalDate.of(2026, 3, 8), 'Soup'), newYork);
  expect(r[0]!.at.hour).toBe(18);
  expect(r[1]!.at.hour).toBe(8);
});

test('maskAndRange', () => {
  expect(MealTrainLogic.maskOf([mon, wed, fri])).toBe(21);
  expect(MealTrainLogic.datesInRange(train)).toHaveLength(5);
  expect(MealTrainLogic.datesInRange({ ...train, end: mon.minusDays(1) })).toEqual([]);
});

describe('beyond the Kotlin tests', () => {
  test('the New York reminders straddle the spring-forward day at the right instants', () => {
    const r = MealTrainLogic.reminderTimes(claimed(LocalDate.of(2026, 3, 8), 'Soup'), newYork);
    expect(r.map(reminderEpochMillis)).toEqual([1772924400000, 1772971200000]);
    expect(r.map((it) => String(it.at))).toEqual(['2026-03-07T18:00-05:00[America/New_York]', '2026-03-08T08:00-04:00[America/New_York]']);
  });

  test('toStrings follow the Kotlin data classes', () => {
    expect(claimToString(claim())).toBe('Claim(volunteerUid=ann, volunteerName=Ann Lee, dishTitle=Beef lasagna, kind=MEAL, recipeId=null, note=null)');
    expect(mealTrainSlotToString(mealTrainSlot('a', 't1', mon))).toBe('MealSlot(id=a, trainId=t1, day=2026-03-02, claim=null, updatedAt=0)');
    expect(slotIsOpen(mealTrainSlot('a', 't1', mon))).toBe(true);
    expect(slotIsOpen(claimed(mon, 'Soup'))).toBe(false);
    expect(ALL_DAYS).toBe(127);
    expect(String(MealTrainLogic.dayBeforeTime)).toBe('18:00');
    expect(String(MealTrainLogic.morningOfTime)).toBe('08:00');
  });

  test('java.time stand-ins: LocalTime, LocalDateTime, offsets', () => {
    expect(String(LocalTime.of(7, 5, 3))).toBe('07:05:03');
    expect(String(LocalTime.ofSecondOfDay(86399))).toBe('23:59:59');
    expect(() => LocalTime.of(24, 0)).toThrow(RangeError);
    expect(String(LocalDateTime.of(LocalDate.of(2026, 3, 3), LocalTime.of(18, 0)))).toBe('2026-03-03T18:00');
    expect(String(LocalDateTime.ofEpochSecond(-1, 0))).toBe('1969-12-31T23:59:59');
    expect(String(LocalDateTime.of(LocalDate.of(2026, 12, 31), LocalTime.of(23, 30)).plusSeconds(3600))).toBe('2027-01-01T00:30');
    expect(ZoneId.offsetIdOf(0)).toBe('Z');
    expect(ZoneId.offsetIdOf(19800)).toBe('+05:30');
    expect(ZoneId.offsetIdOf(-14400)).toBe('-04:00');
    expect(ZoneId.offsetIdOf(19815)).toBe('+05:30:15');
    expect(String(ZonedDateTime.of(wed, LocalTime.of(8, 0), ZoneId.ofOffsetSeconds(19800)))).toBe('2026-03-04T08:00+05:30');
    expect(String(ZonedDateTime.of(wed, LocalTime.of(8, 0), ZoneId.utc))).toBe('2026-03-04T08:00Z[UTC]');
    expect(() => ZoneId.ofOffsetSeconds(18 * 3600 + 1)).toThrow(RangeError);
  });

  test('LocalDate round trips and prints like Java across eras', () => {
    for (const s of ['0001-01-01', '-0001-01-01', '+10000-01-01', '2024-02-29', '1970-01-01', '1600-03-01']) {
      expect(String(LocalDate.parse(s))).toBe(s);
      expect(String(LocalDate.ofEpochDay(LocalDate.parse(s).toEpochDay()))).toBe(s);
    }
    expect(LocalDate.of(1970, 1, 1).toEpochDay()).toBe(0);
    expect(String(LocalDate.of(1970, 1, 1).dayOfWeek)).toBe('THURSDAY');
    expect(() => LocalDate.of(2026, 2, 29)).toThrow();
  });

  test('POSIX rules that cannot be read are refused', () => {
    for (const bad of ['', 'E5', 'EST', 'EST5EDT', 'EST5EDT,M3.2.0', 'EST5EDT,M13.2.0,M11.1.0', 'EST5EDT,M3.6.0,M11.1.0',
      'EST5EDT,M3.2.7,M11.1.0', 'EST5EDT,J0,J365', 'EST5x', '<AB>5']) {
      expect(() => ZoneId.posix('x', bad), bad).toThrow();
    }
    expect(String(ZoneId.posix('x', '<-03>3'))).toBe('x');
    expect(ZoneId.posix('a', 'EST5EDT,M3.2.0,M11.1.0').equals(ZoneId.posix('a', 'EST5EDT,M3.2.0,M11.1.0'))).toBe(true);
    expect(ZoneId.posix('a', 'EST5EDT,M3.2.0,M11.1.0').equals(ZoneId.posix('b', 'EST5EDT,M3.2.0,M11.1.0'))).toBe(false);
  });

  test('the system zone resolves local times as JS Date does on this machine', () => {
    const zone = ZoneId.systemDefault();
    for (let d = LocalDate.of(2026, 1, 1); d.isBefore(LocalDate.of(2028, 1, 1)); d = d.plusDays(1)) {
      for (const hour of [8, 18]) {
        const z = ZonedDateTime.of(d, LocalTime.of(hour, 0), zone);
        const local = new Date(d.year, d.month - 1, d.dayOfMonth, hour);
        expect(z.toEpochMilli(), `${d} ${hour}:00`).toBe(local.getTime());
        expect(z.hour).toBe(hour);
      }
    }
  });
});
