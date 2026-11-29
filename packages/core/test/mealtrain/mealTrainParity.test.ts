// Twin of coquina_flutter test/domain/mealtrain/meal_train_parity_test.dart: meal_train_parity.json was written by a
// Kotlin probe against the frozen MealTrain.kt on JDK 21 (160 random trains, dish keys, phone stripping, day names,
// reminders for every day of 2026-2027 in 16 zones, DST gaps and overlaps, fixed offsets). The JVM uses tzdata; here
// each zone is the POSIX TZ rule below, so this also checks PosixZone and ZonedDateTime against java.time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DayOfWeek, LocalDate, LocalTime, ZonedDateTime, ZoneId } from '../../src/kotlin/time';
import {
  ALL_DAYS,
  claim as mkClaim,
  claimResultToString,
  claimToString,
  duplicateWarningMessage,
  duplicateWarningToString,
  mealReminderToString,
  mealTrain,
  mealTrainSlot,
  mealTrainSlotToString,
  MealTrainLogic,
  mealTrainToString,
  reminderEpochMillis,
  slotIsOpen,
  type Claim,
  type ClaimKind,
  type MealTrain,
  type MealTrainSlot,
} from '../../src/mealtrain/mealTrain';

const POSIX_RULES: Record<string, string> = {
  'America/New_York': 'EST5EDT,M3.2.0,M11.1.0',
  'Europe/London': 'GMT0BST,M3.5.0/1,M10.5.0',
  'Australia/Sydney': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Asia/Kolkata': 'IST-5:30',
  'America/Sao_Paulo': '<-03>3',
  'Pacific/Auckland': 'NZST-12NZDT,M9.5.0,M4.1.0/3',
  'America/Santiago': '<-04>4<-03>,M9.1.6/24,M4.1.6/24',
  'Australia/Lord_Howe': '<+1030>-10:30<+11>-11,M10.1.0,M4.1.0',
  'Europe/Dublin': 'IST-1GMT0,M10.5.0,M3.5.0/1',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Phoenix': 'MST7',
  'Asia/Tehran': '<+0330>-3:30',
  'Pacific/Chatham': '<+1245>-12:45<+1345>,M9.5.0/2:45,M4.1.0/3:45',
  'Europe/Berlin': 'CET-1CEST,M3.5.0,M10.5.0/3',
};

const zoneOf = (id: string): ZoneId => (id === 'UTC' ? ZoneId.utc : ZoneId.posix(id, POSIX_RULES[id]!));
function offsetZone(id: string): ZoneId {
  if (id === 'Z') return ZoneId.ofOffsetSeconds(0);
  const sign = id.startsWith('-') ? -1 : 1;
  const [h, m] = id.substring(1).split(':').map(Number);
  return ZoneId.ofOffsetSeconds(sign * (h! * 3600 + m! * 60));
}
function timeOf(text: string): LocalTime {
  const p = text.split(':').map(Number);
  return LocalTime.of(p[0]!, p[1]!, p[2] ?? 0);
}
const dateOrNull = (v: unknown): LocalDate | null => (v == null ? null : LocalDate.parse(v as string));

type Row = Record<string, unknown>;
function claimOf(json: unknown): Claim | null {
  if (json == null) return null;
  const m = json as Row;
  return mkClaim(m['uid'] as string, m['name'] as string, m['dish'] as string, {
    kind: m['kind'] as ClaimKind, recipeId: (m['recipeId'] as string | null) ?? null, note: (m['note'] as string | null) ?? null,
  });
}
const slotOf = (json: unknown): MealTrainSlot => {
  const m = json as Row;
  return mealTrainSlot(m['id'] as string, m['trainId'] as string, LocalDate.parse(m['day'] as string), { claim: claimOf(m['claim']), updatedAt: m['updatedAt'] as number });
};
function trainOf(json: unknown): MealTrain {
  const m = json as Row;
  return mealTrain(m['id'] as string, m['groupId'] as string, m['organizerUid'] as string, m['recipientName'] as string,
    LocalDate.parse(m['start'] as string), LocalDate.parse(m['end'] as string), {
      daysNeededMask: m['daysNeededMask'] as number,
      takeoutOk: m['takeoutOk'] as boolean,
      householdSize: (m['householdSize'] as number | null) ?? null,
      allergies: (m['allergies'] as string | null) ?? null,
      address: (m['address'] as string | null) ?? null,
      dropoffWindow: (m['dropoffWindow'] as string | null) ?? null,
      dropoffNotes: (m['dropoffNotes'] as string | null) ?? null,
      createdAt: m['createdAt'] as number,
      updatedAt: m['updatedAt'] as number,
    });
}

const path = process.env.MEAL_TRAIN_PARITY_FILE ?? join(__dirname, '..', 'fixtures', 'mealtrain', 'meal_train_parity.json');
const data = JSON.parse(readFileSync(path, 'utf8')) as Row;
const rows = (key: string): Row[] => data[key] as Row[];
const days = (xs: LocalDate[]): string[] => xs.map(String);
const list = (xs: string[]): string => `[${xs.join(', ')}]`;

function check(key: string, mismatches: (row: Row) => string[]): void {
  const all = rows(key);
  expect(all.length).toBeGreaterThan(0);
  const bad = all.flatMap(mismatches);
  expect(bad.slice(0, 25), `${key}: ${bad.length} differences from Kotlin`).toEqual([]);
}
const diff = (what: string, ts: unknown, kotlin: unknown): string[] =>
  JSON.stringify(ts) === JSON.stringify(kotlin) ? [] : [`${what}\n  ts:     ${JSON.stringify(ts)}\n  kotlin: ${JSON.stringify(kotlin)}`];

test('toString of every type matches Kotlin', () => {
  const k = data['toStrings'] as Row;
  const ny = zoneOf('America/New_York');
  const c = mkClaim('ann', 'Ann Lee', 'Beef lasagna');
  const s = mealTrainSlot('s4', 't1', LocalDate.parse('2026-03-04'), { claim: c, updatedAt: 5 });
  const ts: Row = {
    claim: claimToString(c),
    claimFull: claimToString(mkClaim('a', 'B', 'C', { kind: 'TAKEOUT', recipeId: 'r1', note: 'n1' })),
    slot: mealTrainSlotToString(s),
    slotOpen: mealTrainSlotToString(mealTrainSlot('a', 't1', LocalDate.parse('2026-03-02'))),
    train: mealTrainToString(mealTrain('t1', 'g1', 'org', 'the Parkers', LocalDate.parse('2026-03-02'), LocalDate.parse('2026-03-06'))),
    claimed: claimResultToString({ kind: 'Claimed', slot: s }),
    outsideRange: claimResultToString({ kind: 'OutsideRange' }),
    notNeeded: claimResultToString({ kind: 'NotNeeded' }),
    pastDay: claimResultToString({ kind: 'PastDay' }),
    alreadyClaimed: claimResultToString({ kind: 'AlreadyClaimed', by: 'Sam Ray' }),
    takeoutNotAllowed: claimResultToString({ kind: 'TakeoutNotAllowed' }),
    missingDish: claimResultToString({ kind: 'MissingDish' }),
    noSlot: claimResultToString({ kind: 'NoSlot' }),
    warning: duplicateWarningToString({ day: LocalDate.parse('2026-03-03'), title: 'Lasagna' }),
    reminderNy: mealReminderToString({ kind: 'DAY_BEFORE', at: ZonedDateTime.of(LocalDate.parse('2026-03-03'), LocalTime.of(18, 0), ny) }),
    reminderUtc: mealReminderToString({ kind: 'MORNING_OF', at: ZonedDateTime.of(LocalDate.parse('2026-03-04'), LocalTime.of(8, 0), ZoneId.utc) }),
    kinds: ['MEAL', 'TAKEOUT', 'DAY_BEFORE', 'MORNING_OF'],
    times: [String(MealTrainLogic.dayBeforeTime), String(MealTrainLogic.morningOfTime), String(LocalTime.of(7, 5, 3))],
    allDays: ALL_DAYS,
    masks: DayOfWeek.values.map(MealTrainLogic.maskBit),
  };
  expect(new Set(Object.keys(ts))).toEqual(new Set(Object.keys(k)));
  for (const key of Object.keys(k)) expect(JSON.stringify(ts[key]), key).toBe(JSON.stringify(k[key]));
});

test('scenarios: needed and open days, texts, privacy, claims, duplicates', () => {
  const privUids = [null, '', ' ', 'org', 'ann', 'bob', 'u1', 'nobody'];
  const visibleUids = [null, 'org', 'ann', 'bob'];
  check('scenarios', (row) => {
    const t = trainOf(row['train']);
    const slots = (row['slots'] as unknown[]).map(slotOf);
    const today = LocalDate.parse(row['today'] as string);
    const id = `train ${row['trainStr']}`;
    const out = [
      ...diff(`${id} trainStr`, mealTrainToString(t), row['trainStr']),
      ...diff(`${id} slotsStr`, list(slots.map(mealTrainSlotToString)), row['slotsStr']),
      ...diff(`${id} needed`, days(MealTrainLogic.neededDays(t, slots)), row['needed']),
      ...diff(`${id} open`, days(MealTrainLogic.openDays(t, slots)), row['open']),
      ...diff(`${id} upcoming`, days(MealTrainLogic.upcomingOpenDays(t, slots, today)), row['upcoming']),
      ...diff(`${id} datesInRange`, days(MealTrainLogic.datesInRange(t)), row['datesInRange']),
      ...diff(`${id} maskOf`, MealTrainLogic.maskOf(slots.map((s) => s.day)), row['maskOf']),
      ...diff(`${id} inRange`, slots.map((s) => MealTrainLogic.inRange(t, s.day)), row['inRange']),
      ...diff(`${id} summary`, MealTrainLogic.recipientSummary(t, slots), row['summary']),
      ...diff(`${id} nudge`, MealTrainLogic.nudgeText(t, slots, today), row['nudge']),
      ...diff(`${id} canSee`, privUids.map((u) => MealTrainLogic.canSeePrivateDetails(t, slots, u)), row['canSee']),
      ...diff(`${id} visibleTo`, visibleUids.map((u) => mealTrainToString(MealTrainLogic.visibleTo(t, slots, u))), row['visibleTo']),
      ...diff(`${id} canUnclaim`, slots.map((s) => ['org', 'ann', 'bob', '', s.claim?.volunteerUid ?? 'x'].map((u) => MealTrainLogic.canUnclaim(t, s, u))), row['canUnclaim']),
      ...diff(`${id} isOpen`, slots.map(slotIsOpen), row['isOpen']),
    ];
    for (const a of row['claims'] as Row[]) {
      const r = MealTrainLogic.claim(t, slots, LocalDate.parse(a['day'] as string), claimOf(a['claim'])!, a['now'] as number, dateOrNull(a['today']));
      out.push(...diff(`${id} claim ${JSON.stringify(a)}`, claimResultToString(r), a['result']));
    }
    for (const d of row['dups'] as Row[]) {
      const w = MealTrainLogic.duplicateWarnings(slots, d['title'] as string, dateOrNull(d['ignoreDay']));
      out.push(...diff(`${id} dups ${JSON.stringify(d)}`, list(w.map(duplicateWarningToString)), d['result']));
      out.push(...diff(`${id} dup messages ${JSON.stringify(d)}`, w.map(duplicateWarningMessage), d['messages']));
    }
    return out;
  });
});

test('dishKey', () => {
  check('dishKeys', (row) => diff(`dishKey ${JSON.stringify(row['text'])}`, [...MealTrainLogic.dishKey(row['text'] as string)], row['key']));
});

test('stripPhoneNumbers', () => {
  check('phones', (row) => diff(`phone ${JSON.stringify(row['text'])}`, MealTrainLogic.stripPhoneNumbers(row['text'] as string), row['out']));
});

test('shortDay and longDay', () => {
  check('days', (row) => {
    const d = LocalDate.parse(row['day'] as string);
    return [...diff(`short ${d}`, MealTrainLogic.shortDay(d), row['short']), ...diff(`long ${d}`, MealTrainLogic.longDay(d), row['long'])];
  });
});

test('every zone has a POSIX rule here', () => {
  expect(new Set(rows('zones').map((z) => z['zone']))).toEqual(new Set([...Object.keys(POSIX_RULES), 'UTC']));
});

const soup = (d: LocalDate): MealTrainSlot => mealTrainSlot('s', 't1', d, { claim: mkClaim('u', 'n', 'Soup') });

test('reminderTimes in 16 zones, every day of 2026 and 2027', () => {
  check('zones', (row) => {
    const id = row['zone'] as string;
    const zone = zoneOf(id);
    const out: string[] = [];
    let d = LocalDate.of(2026, 1, 1);
    for (const expected of row['millis'] as unknown[]) {
      out.push(...diff(`${id} ${d} millis`, MealTrainLogic.reminderTimes(soup(d), zone).map(reminderEpochMillis), expected));
      d = d.plusDays(1);
    }
    expect(d.equals(LocalDate.of(2028, 1, 1))).toBe(true);
    for (const expected of row['strings'] as string[]) {
      const day = LocalDate.parse(expected.substring(0, 10));
      out.push(...diff(`${id} ${day} toString`, `${day}|${list(MealTrainLogic.reminderTimes(soup(day), zone).map(mealReminderToString))}`, expected));
    }
    return out;
  });
});

test('ZonedDateTime.of in DST gaps and overlaps resolves as java.time does', () => {
  check('zdts', (row) => {
    const z = ZonedDateTime.of(LocalDate.parse(row['date'] as string), timeOf(row['time'] as string), zoneOf(row['zone'] as string));
    const id = `${row['zone']} ${row['date']} ${row['time']}`;
    return [
      ...diff(`${id} str`, String(z), row['str']),
      ...diff(`${id} epochSecond`, z.toEpochSecond(), row['epochSecond']),
      ...diff(`${id} local`, String(z.toLocalDateTime()), row['local']),
      ...diff(`${id} hour`, z.hour, row['hour']),
    ];
  });
});

test('reminderTimes with fixed offsets', () => {
  check('offsets', (row) => {
    const r = MealTrainLogic.reminderTimes(soup(LocalDate.parse('2026-03-04')), offsetZone(row['zone'] as string));
    return [
      ...diff(`${row['zone']} str`, list(r.map(mealReminderToString)), row['str']),
      ...diff(`${row['zone']} millis`, r.map(reminderEpochMillis), row['millis']),
    ];
  });
});

test('upcomingReminders around each reminder', () => {
  const slot = soup(LocalDate.parse('2026-03-08'));
  check('upcoming', (row) =>
    diff(`now ${row['now']}`, MealTrainLogic.upcomingReminders(slot, zoneOf('America/New_York'), row['now'] as number).map((x) => x.kind), row['kinds']),
  );
});
