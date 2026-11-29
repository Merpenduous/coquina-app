// java.time for the domain (port of the Dates and java.time section of coquina_flutter lib/domain/kotlin_compat.dart):
// LocalDate, DayOfWeek, LocalTime, LocalDateTime, ZoneId, ZonedDateTime, to the second. All arithmetic is on epoch
// days and epoch seconds (proleptic Gregorian, Howard Hinnant's civil-date algorithms), so DST never moves a date.
// There is no IANA database here: ZoneId.systemDefault() reads the device zone through JS Date, ZoneId.utc and
// ZoneId.ofOffsetSeconds are fixed, and ZoneId.posix builds a zone from a POSIX TZ rule.

const floorDiv = (a: number, b: number): number => Math.floor(a / b);
const floorMod = (a: number, b: number): number => ((a % b) + b) % b;
const two = (v: number): string => String(v).padStart(2, '0');

/** Days since 1970-01-01 of a proleptic Gregorian date (month 1..12). */
export function epochDayOf(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = floorDiv(y, 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = floorDiv(153 * mp + 2, 5) + day - 1;
  const doe = yoe * 365 + floorDiv(yoe, 4) - floorDiv(yoe, 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilOf(epochDay: number): [number, number, number] {
  const z = epochDay + 719468;
  const era = floorDiv(z, 146097);
  const doe = z - era * 146097;
  const yoe = floorDiv(doe - floorDiv(doe, 1460) + floorDiv(doe, 36524) - floorDiv(doe, 146096), 365);
  const doy = doe - (365 * yoe + floorDiv(yoe, 4) - floorDiv(yoe, 100));
  const mp = floorDiv(5 * doy + 2, 153);
  const d = doy - floorDiv(153 * mp + 2, 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const monthLength = (y: number, m: number): number => (m === 2 ? (isLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);

/** java.time.DayOfWeek; value is ISO (Monday = 1 .. Sunday = 7). */
export class DayOfWeek {
  private constructor(
    readonly value: number,
    /** The Java enum name. */
    readonly wire: string,
    /** getDisplayName(TextStyle.SHORT, Locale.US). */
    readonly shortName: string,
    /** getDisplayName(TextStyle.FULL, Locale.US). */
    readonly fullName: string,
  ) {}

  static readonly values: readonly DayOfWeek[] = [
    ['MONDAY', 'Mon', 'Monday'], ['TUESDAY', 'Tue', 'Tuesday'], ['WEDNESDAY', 'Wed', 'Wednesday'],
    ['THURSDAY', 'Thu', 'Thursday'], ['FRIDAY', 'Fri', 'Friday'], ['SATURDAY', 'Sat', 'Saturday'], ['SUNDAY', 'Sun', 'Sunday'],
  ].map(([w, s, f], i) => new DayOfWeek(i + 1, w!, s!, f!));

  static of(value: number): DayOfWeek {
    if (!Number.isInteger(value) || value < 1 || value > 7) throw new RangeError(`Invalid value for DayOfWeek: ${value}`);
    return DayOfWeek.values[value - 1]!;
  }

  toString(): string {
    return this.wire;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** java.time.LocalDate: a calendar date with no time zone. Compare with equals / compareTo, never ===. */
export class LocalDate {
  private constructor(readonly year: number, readonly month: number, readonly dayOfMonth: number) {}

  /** LocalDate.of; throws for a date that does not exist (Feb 30). */
  static of(year: number, month: number, dayOfMonth: number): LocalDate {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(dayOfMonth) ||
      month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > monthLength(year, month)) {
      throw new RangeError(`Invalid date ${year}-${month}-${dayOfMonth}`);
    }
    return new LocalDate(year, month, dayOfMonth);
  }

  static ofEpochDay(epochDay: number): LocalDate {
    const [y, m, d] = civilOf(epochDay);
    return new LocalDate(y, m, d);
  }

  /** LocalDate.now() in the device's zone. */
  static now(): LocalDate {
    const d = new Date();
    return LocalDate.of(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  /** LocalDate.parse("2026-11-24") (ISO yyyy-MM-dd, as toString writes it). */
  static parse(text: string): LocalDate {
    const m = /^([+-]?\d{4,})-(\d{2})-(\d{2})$/.exec(text);
    if (m === null) throw new Error(`Text '${text}' could not be parsed as a LocalDate`);
    return LocalDate.of(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  toEpochDay(): number {
    return epochDayOf(this.year, this.month, this.dayOfMonth);
  }

  get dayOfWeek(): DayOfWeek {
    return DayOfWeek.of(floorMod(this.toEpochDay() + 3, 7) + 1); // 1970-01-01 was a Thursday
  }

  get dayOfYear(): number {
    return this.toEpochDay() - epochDayOf(this.year, 1, 1) + 1;
  }

  get lengthOfMonth(): number {
    return monthLength(this.year, this.month);
  }

  /** getMonth().getDisplayName(TextStyle.SHORT, Locale.US): Jan .. Dec. */
  get monthShortName(): string {
    return MONTHS[this.month - 1]!;
  }

  plusDays(days: number): LocalDate {
    return LocalDate.ofEpochDay(this.toEpochDay() + days);
  }

  minusDays(days: number): LocalDate {
    return LocalDate.ofEpochDay(this.toEpochDay() - days);
  }

  compareTo(o: LocalDate): number {
    return this.year !== o.year ? Math.sign(this.year - o.year) : this.month !== o.month ? Math.sign(this.month - o.month) : Math.sign(this.dayOfMonth - o.dayOfMonth);
  }

  isBefore(o: LocalDate): boolean {
    return this.compareTo(o) < 0;
  }

  isAfter(o: LocalDate): boolean {
    return this.compareTo(o) > 0;
  }

  equals(o: LocalDate | null | undefined): boolean {
    return o != null && o.year === this.year && o.month === this.month && o.dayOfMonth === this.dayOfMonth;
  }

  /** ISO yyyy-MM-dd exactly as Java prints it ("0001-01-01", "-0001-01-01", "+10000-01-01"). */
  toString(): string {
    const abs = Math.abs(this.year);
    const y = abs < 1000 ? `${this.year < 0 ? '-' : ''}${String(abs).padStart(4, '0')}` : this.year > 9999 ? `+${this.year}` : `${this.year}`;
    return `${y}-${two(this.month)}-${two(this.dayOfMonth)}`;
  }
}

/** java.time.LocalTime to the second. */
export class LocalTime {
  private constructor(readonly hour: number, readonly minute: number, readonly second: number) {}

  static of(hour: number, minute: number, second = 0): LocalTime {
    const ok = (v: number, max: number): boolean => Number.isInteger(v) && v >= 0 && v <= max;
    if (!ok(hour, 23) || !ok(minute, 59) || !ok(second, 59)) throw new RangeError(`Invalid time ${hour}:${minute}:${second}`);
    return new LocalTime(hour, minute, second);
  }

  static ofSecondOfDay(secondOfDay: number): LocalTime {
    if (!Number.isInteger(secondOfDay) || secondOfDay < 0 || secondOfDay > 86399) throw new RangeError(`Invalid secondOfDay ${secondOfDay}`);
    return new LocalTime(floorDiv(secondOfDay, 3600), floorDiv(secondOfDay, 60) % 60, secondOfDay % 60);
  }

  toSecondOfDay(): number {
    return this.hour * 3600 + this.minute * 60 + this.second;
  }

  compareTo(o: LocalTime): number {
    return Math.sign(this.toSecondOfDay() - o.toSecondOfDay());
  }

  equals(o: LocalTime | null | undefined): boolean {
    return o != null && o.toSecondOfDay() === this.toSecondOfDay();
  }

  /** Java's format: 18:00, or 07:05:03 when the seconds are not zero. */
  toString(): string {
    return this.second === 0 ? `${two(this.hour)}:${two(this.minute)}` : `${two(this.hour)}:${two(this.minute)}:${two(this.second)}`;
  }
}

/** java.time.LocalDateTime to the second. */
export class LocalDateTime {
  private constructor(readonly date: LocalDate, readonly time: LocalTime) {}

  static of(date: LocalDate, time: LocalTime): LocalDateTime {
    return new LocalDateTime(date, time);
  }

  /** LocalDateTime.ofEpochSecond(epochSecond, 0, offset). */
  static ofEpochSecond(epochSecond: number, offsetSeconds: number): LocalDateTime {
    const local = epochSecond + offsetSeconds;
    const secondOfDay = floorMod(local, 86400);
    return new LocalDateTime(LocalDate.ofEpochDay((local - secondOfDay) / 86400), LocalTime.ofSecondOfDay(secondOfDay));
  }

  toEpochSecond(offsetSeconds: number): number {
    return this.date.toEpochDay() * 86400 + this.time.toSecondOfDay() - offsetSeconds;
  }

  plusSeconds(seconds: number): LocalDateTime {
    return LocalDateTime.ofEpochSecond(this.toEpochSecond(0) + seconds, 0);
  }

  compareTo(o: LocalDateTime): number {
    return this.date.compareTo(o.date) || this.time.compareTo(o.time);
  }

  equals(o: LocalDateTime | null | undefined): boolean {
    return o != null && this.date.equals(o.date) && this.time.equals(o.time);
  }

  /** 2026-03-03T18:00. */
  toString(): string {
    return `${this.date}T${this.time}`;
  }
}

/** Java's limit on a zone offset: 18 hours. */
const MAX_OFFSET = 18 * 3600;

/** java.time.ZoneId: what ZonedDateTime needs, which is the offset in force at an instant. */
export abstract class ZoneId {
  /** Java getId(). */
  abstract readonly id: string;
  /** Offset from UTC, in seconds, in force at epochSecond. */
  abstract offsetSecondsAt(epochSecond: number): number;
  /** True for a fixed ZoneOffset, which Java prints without a [zone] suffix. */
  get isOffset(): boolean {
    return false;
  }
  abstract equals(o: ZoneId): boolean;

  /** Java ZoneId.of("UTC"): a region whose offset is always zero (prints as ...Z[UTC]). */
  static readonly utc: ZoneId = new (class extends ZoneId {
    readonly id = 'UTC';
    offsetSecondsAt(): number {
      return 0;
    }
    equals(o: ZoneId): boolean {
      return o === this;
    }
  })();

  /** Java ZoneOffset.ofTotalSeconds, at most 18 hours either way; prints as Z, +05:30, -04:00. */
  static ofOffsetSeconds(totalSeconds: number): ZoneId {
    if (!Number.isInteger(totalSeconds) || Math.abs(totalSeconds) > MAX_OFFSET) throw new RangeError(`Zone offset out of range: ${totalSeconds}`);
    return new FixedOffset(totalSeconds);
  }

  /** Java ZoneId.systemDefault(): the device's zone through JS Date (minute precision). Its id is SYSTEM. */
  static systemDefault(): ZoneId {
    return SYSTEM;
  }

  /** A zone from a POSIX TZ rule, e.g. posix('America/New_York', 'EST5EDT,M3.2.0,M11.1.0'). Correct only for years in
   * which that rule is the zone's real rule. Throws for a rule it cannot read. */
  static posix(id: string, rule: string): ZoneId {
    return new PosixZone(id, rule);
  }

  /** Java ZoneOffset.getId(): Z, +05:30, -04:00, +05:30:15. */
  static offsetIdOf(totalSeconds: number): string {
    if (totalSeconds === 0) return 'Z';
    const abs = Math.abs(totalSeconds);
    const hm = `${totalSeconds < 0 ? '-' : '+'}${two(floorDiv(abs, 3600))}:${two(floorDiv(abs, 60) % 60)}`;
    return abs % 60 === 0 ? hm : `${hm}:${two(abs % 60)}`;
  }

  toString(): string {
    return this.id;
  }
}

class FixedOffset extends ZoneId {
  readonly id: string;
  constructor(private readonly seconds: number) {
    super();
    this.id = ZoneId.offsetIdOf(seconds);
  }
  override get isOffset(): boolean {
    return true;
  }
  offsetSecondsAt(): number {
    return this.seconds;
  }
  equals(o: ZoneId): boolean {
    return o instanceof FixedOffset && o.seconds === this.seconds;
  }
}

const SYSTEM: ZoneId = new (class extends ZoneId {
  readonly id = 'SYSTEM';
  offsetSecondsAt(epochSecond: number): number {
    return -new Date(epochSecond * 1000).getTimezoneOffset() * 60;
  }
  equals(o: ZoneId): boolean {
    return o === this;
  }
})();

interface PosixDate {
  /** 'M' (month a, week b, weekday c with 0 = Sunday), 'J' (day a in 1..365, no Feb 29) or 'n' (day a in 0..365). */
  readonly kind: 'M' | 'J' | 'n';
  readonly a: number;
  readonly b: number;
  readonly c: number;
  /** Seconds after local midnight (may be negative or past a day). */
  readonly time: number;
}

function posixEpochDay(d: PosixDate, year: number): number {
  const jan1 = epochDayOf(year, 1, 1);
  switch (d.kind) {
    case 'J':
      return jan1 + d.a - 1 + (isLeap(year) && d.a >= 60 ? 1 : 0);
    case 'n':
      return jan1 + d.a;
    case 'M': {
      const first = epochDayOf(year, d.a, 1);
      const firstWeekday = floorMod(first + 4, 7); // 0 = Sunday (1970-01-01 was a Thursday)
      let day = ((d.c - firstWeekday + 7) % 7) + (d.b - 1) * 7;
      const length = monthLength(year, d.a);
      while (day >= length) day -= 7;
      return first + day;
    }
  }
}
const posixLocalSeconds = (d: PosixDate, year: number): number => posixEpochDay(d, year) * 86400 + d.time;

class PosixReader {
  pos = 0;
  constructor(readonly text: string) {}
  get atEnd(): boolean {
    return this.pos >= this.text.length;
  }
  get peek(): string {
    return this.text[this.pos]!;
  }
  fail(what: string): never {
    throw new Error(`Bad POSIX TZ rule: ${what} (${this.text} at ${this.pos})`);
  }
  expect(ch: string): void {
    if (this.atEnd || this.text[this.pos] !== ch) this.fail(`expected '${ch}'`);
    this.pos++;
  }
  name(): void {
    if (!this.atEnd && this.peek === '<') {
      const close = this.text.indexOf('>', this.pos);
      if (close < 0 || close - this.pos - 1 < 3) this.fail('bad quoted name');
      this.pos = close + 1;
      return;
    }
    const start = this.pos;
    while (!this.atEnd && (this.text.charCodeAt(this.pos) | 0x20) >= 0x61 && (this.text.charCodeAt(this.pos) | 0x20) <= 0x7a) this.pos++;
    if (this.pos - start < 3) this.fail('a zone name needs at least three letters');
  }
  number(maxValue: number): number {
    const start = this.pos;
    while (!this.atEnd && this.pos - start < 3 && '0123456789'.includes(this.peek)) this.pos++;
    if (this.pos === start) this.fail('expected a number');
    const v = Number(this.text.substring(start, this.pos));
    if (v > maxValue) this.fail('number out of range');
    return v;
  }
  clock(maxHours: number): number {
    let sign = 1;
    if (!this.atEnd && (this.peek === '+' || this.peek === '-')) {
      if (this.peek === '-') sign = -1;
      this.pos++;
    }
    let seconds = this.number(maxHours) * 3600;
    if (!this.atEnd && this.peek === ':') {
      this.pos++;
      seconds += this.number(59) * 60;
      if (!this.atEnd && this.peek === ':') {
        this.pos++;
        seconds += this.number(59);
      }
    }
    return sign * seconds;
  }
  /** A UTC offset in POSIX sign (positive = west), up to 24 hours. */
  offset(): number {
    return this.clock(24);
  }
  date(): PosixDate {
    let d: PosixDate;
    if (!this.atEnd && this.peek === 'M') {
      this.pos++;
      const month = this.number(12);
      this.expect('.');
      const week = this.number(5);
      this.expect('.');
      const weekday = this.number(6);
      if (month < 1 || week < 1) this.fail('bad M rule');
      d = { kind: 'M', a: month, b: week, c: weekday, time: 7200 };
    } else if (!this.atEnd && this.peek === 'J') {
      this.pos++;
      const n = this.number(365);
      if (n < 1) this.fail('bad J rule');
      d = { kind: 'J', a: n, b: 0, c: 0, time: 7200 };
    } else {
      d = { kind: 'n', a: this.number(365), b: 0, c: 0, time: 7200 };
    }
    if (!this.atEnd && this.peek === '/') {
      this.pos++;
      return { ...d, time: this.clock(167) };
    }
    return d;
  }
}

/** A zone defined by a POSIX TZ rule: `std offset [dst [offset] , start[/time] , end[/time]]` (tzdata's extensions
 * included: times past 24 hours or negative, southern-hemisphere rules, negative DST such as Europe/Dublin's). */
export class PosixZone extends ZoneId {
  private readonly std: number;
  private readonly dst: number | null = null;
  private readonly start: PosixDate | null = null;
  private readonly end: PosixDate | null = null;

  constructor(readonly id: string, readonly rule: string) {
    super();
    const r = new PosixReader(rule);
    r.name();
    this.std = -r.offset();
    if (r.atEnd) return;
    r.name();
    this.dst = !r.atEnd && r.peek !== ',' ? -r.offset() : this.std + 3600;
    if (r.atEnd) r.fail('a daylight name but no start and end rules');
    r.expect(',');
    this.start = r.date();
    r.expect(',');
    this.end = r.date();
    if (!r.atEnd) r.fail('unexpected text');
  }

  offsetSecondsAt(epochSecond: number): number {
    const dst = this.dst;
    if (dst === null) return this.std;
    const local = epochSecond + this.std;
    const year = LocalDate.ofEpochDay(floorDiv(local, 86400)).year;
    // The latest transition at or before the instant decides; three years cover rules whose times run past midnight.
    // A start and an end at the same instant resolve to daylight time.
    let lastAt: number | null = null;
    let offset = this.std;
    for (let y = year - 1; y <= year + 1; y++) {
      const off = posixLocalSeconds(this.end!, y) - dst;
      if (off <= epochSecond && (lastAt === null || off > lastAt)) {
        lastAt = off;
        offset = this.std;
      }
      const on = posixLocalSeconds(this.start!, y) - this.std;
      if (on <= epochSecond && (lastAt === null || on >= lastAt)) {
        lastAt = on;
        offset = dst;
      }
    }
    return offset;
  }

  equals(o: ZoneId): boolean {
    return o instanceof PosixZone && o.id === this.id && o.rule === this.rule;
  }
}

/** java.time.ZonedDateTime to the second: a local date-time, the offset in force, and the zone. */
export class ZonedDateTime {
  private constructor(private readonly dateTime: LocalDateTime, readonly offsetSeconds: number, readonly zone: ZoneId) {}

  static of(date: LocalDate, time: LocalTime, zone: ZoneId): ZonedDateTime {
    return ZonedDateTime.ofLocal(LocalDateTime.of(date, time), zone);
  }

  /** Java's resolution: a time that occurs once takes its offset; a repeated time takes the EARLIER offset; a skipped
   * time moves later by the length of the gap and takes the offset after it. */
  static ofLocal(local: LocalDateTime, zone: ZoneId): ZonedDateTime {
    const l = local.toEpochSecond(0);
    const before = zone.offsetSecondsAt(l - MAX_OFFSET - 1);
    const after = zone.offsetSecondsAt(l + MAX_OFFSET);
    if (before === after) return new ZonedDateTime(local, before, zone);
    if (zone.offsetSecondsAt(l - before) === before) return new ZonedDateTime(local, before, zone);
    if (zone.offsetSecondsAt(l - after) === after) return new ZonedDateTime(local, after, zone);
    return new ZonedDateTime(local.plusSeconds(after - before), after, zone);
  }

  toLocalDateTime(): LocalDateTime {
    return this.dateTime;
  }
  toLocalDate(): LocalDate {
    return this.dateTime.date;
  }
  toLocalTime(): LocalTime {
    return this.dateTime.time;
  }
  get hour(): number {
    return this.dateTime.time.hour;
  }
  get offsetId(): string {
    return ZoneId.offsetIdOf(this.offsetSeconds);
  }
  toEpochSecond(): number {
    return this.dateTime.toEpochSecond(this.offsetSeconds);
  }
  toEpochMilli(): number {
    return this.toEpochSecond() * 1000;
  }
  equals(o: ZonedDateTime): boolean {
    return this.dateTime.equals(o.dateTime) && this.offsetSeconds === o.offsetSeconds && this.zone.equals(o.zone);
  }
  /** Java's format: 2026-03-03T18:00-05:00[America/New_York]; a fixed-offset zone has no [...]. */
  toString(): string {
    return `${this.dateTime}${this.offsetId}${this.zone.isOffset ? '' : `[${this.zone.id}]`}`;
  }
}
