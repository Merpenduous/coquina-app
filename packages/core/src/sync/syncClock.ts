// The one place sync stamps are made (SY-1 of the 2026-12 database review): a hybrid logical clock (HLC) over this
// device's wall clock, corrected by what the server's own time (`_m`) says about it, plus the per-document rule the
// website has always used ("an edit made after seeing a stamp is stamped after it").
//
// Why. Stamps (`_ts.<field>`, epoch millis) decide last-write-wins per field (FieldMerge). They used to be the phone's
// bare Date.now(), so a phone whose clock ran 10 minutes slow silently lost its edits to any field someone changed in
// the last 10 minutes, and a phone running ahead pinned its values until real time caught up.
//
// What stays the same: a stamp is still a plain integer of epoch millis in the same `_ts` field, compared the same
// way. Old and new apps and the website read and merge each other's documents exactly as before; a new client only
// picks better numbers.
//
// The rules (the website's web/src/sync_clock.js has the same ones; test/fixtures/sync/sync_clock_golden.json is the
// shared check):
// 1. Server time estimate = wall clock + offset. The offset is learned only from evidence: every server `_m` seen at
//    local time R says server time was at least `_m` then (offset >= _m - R); this device's own write, sent at S and
//    seen back with `_m`, says offset <= _m - S too. The estimate is the value closest to 0 inside those bounds, so a
//    good clock is never "corrected", and the error left is at most one round trip.
// 2. tick() (every local edit's time): max(server-time estimate, last tick + 1). Strictly increasing, so two edits in
//    one millisecond keep their order. If the estimate moves back a lot (the clock was found to be fast), tick
//    starts again from the estimate; per-document floors (rule 4) keep each document's own order.
// 3. observe(stamp) (HLC receive): a stamp seen on the server moves the clock forward, but only when it is at most
//    ADOPT_AHEAD_MS past this clock's own time: one far-ahead clock elsewhere can't drag every later stamp here ahead.
// 4. stampAfter(now, floor) for an edit of a document whose newest stamp seen here (server copy or queued write) is
//    floor: max(now, floor + 1), exactly the website's rule since it began (web/src/model.js stampedWrite). So an
//    edit made after seeing a value beats it even when that value came from a clock running ahead (an old app
//    build). Only that document's edited fields go ahead with it: the clock itself never adopts such a stamp (rule
//    3), and plausible() tells a stamp more than MAX_FUTURE_MS ahead (the day the server-side clamp of SY-2 uses).
// 5. Evidence must agree before it moves the clock far (bug hunt p4, 2026-12-03: a phone with an exact clock was told
//    "about 29 hours ahead" right after sign-in, because one old server copy was taken for its own write's echo). The
//    evidence is grouped by reading (one batch of documents received at one moment; its tightest value counts) and:
//    - moving the clock FORWARD (the device is behind) by up to SKEW_WARN_MS needs one reading; further needs
//      CONFIRM_SAMPLES readings that each say at least that much;
//    - moving it BACK (the device is ahead) needs CONFIRM_SAMPLES readings of own-write echoes, however little: a back
//      shift stamps this device's edits earlier, so a wrong one would make them lose to other devices without a word;
//    - a reading more than MAX_OFFSET_MS (12 h) off is ignored until IMPLAUSIBLE_CONFIRM_SAMPLES readings say so.
//    So the Settings warning (more than SKEW_WARN_MS off) only ever shows on several readings that agree.
import type { Clock } from '../data/syncOutboxWriter';

export const SyncClockLimits = {
  /** A stamp more than this past the server-time estimate is implausible (plausible()); SY-2's clamp uses one day. */
  MAX_FUTURE_MS: 24 * 60 * 60 * 1000,
  /** observe() adopts a stamp at most this far ahead of the clock's own time. */
  ADOPT_AHEAD_MS: 2 * 60 * 1000,
  /** A device clock off by more than this is worth telling the person about. */
  SKEW_WARN_MS: 2 * 60 * 1000,
  /** Offset evidence older than this is dropped (clocks drift; NTP fixes them). */
  SAMPLE_TTL_MS: 30 * 60 * 1000,
  /** The wall clock moving this much against the monotonic clock means it was changed: all evidence is dropped. */
  WALL_JUMP_MS: 2000,
  /** An own write seen back later than this after it was sent is not used as evidence (a long gap = a loose bound). */
  ECHO_WINDOW_MS: 2 * 60 * 1000,
  /** A stamp this much older than the clock's time is a historic one (seeded samples, a re-upload of an old row). */
  FRESH_MS: 60 * 1000,
  /** Rule 5: readings that must agree before the clock moves back at all, or forward by more than SKEW_WARN_MS. */
  CONFIRM_SAMPLES: 3,
  /** Rule 5: an offset beyond this is implausible for a phone on automatic time; such readings need more agreement. */
  MAX_OFFSET_MS: 12 * 60 * 60 * 1000,
  /** Rule 5: readings that must agree before an implausible (beyond MAX_OFFSET_MS) one counts at all. */
  IMPLAUSIBLE_CONFIRM_SAMPLES: 5,
} as const;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Rule 4, pure: the stamp for a local edit at now of a document (or field) whose newest known stamp is floor
 * (null = none): max(now, floor + 1). */
export function stampAfter(now: number, floor: number | null | undefined): number {
  if (!finite(floor)) return now;
  return Math.max(now, Math.floor(floor) + 1);
}

/** Rule 5, pure: the lower bound the readings support. values = each reading's tightest lower bound (any order);
 * single = how far ONE reading may move the bound past 0 (SKEW_WARN_MS forward, 0 back). Readings beyond
 * MAX_OFFSET_MS count only when IMPLAUSIBLE_CONFIRM_SAMPLES of them say so; past single, CONFIRM_SAMPLES must agree
 * (the bound is the CONFIRM_SAMPLES-th largest, so a lone wrong reading can't set it). null = no readings. */
export function confirmedLowerBound(values: readonly number[], single: number): number | null {
  const L = SyncClockLimits;
  let v = values.filter(finite);
  const implausible = v.filter((x) => x > L.MAX_OFFSET_MS).length;
  if (implausible > 0 && implausible < L.IMPLAUSIBLE_CONFIRM_SAMPLES) v = v.filter((x) => x <= L.MAX_OFFSET_MS);
  if (v.length === 0) return null;
  v = [...v].sort((a, b) => b - a);
  let best = Number.NEGATIVE_INFINITY;
  v.forEach((x, i) => {
    best = Math.max(best, i + 1 >= L.CONFIRM_SAMPLES ? x : Math.min(x, single));
  });
  return best;
}

/** Rule 5 for upper bounds (the mirror of confirmedLowerBound): one reading never moves the clock back. */
export function confirmedUpperBound(values: readonly number[]): number | null {
  const low = confirmedLowerBound(
    values.filter(finite).map((x) => -x),
    0,
  );
  return low === null ? null : 0 - low; // 0 - low: never -0
}

/** Rule 1, pure: the offset closest to 0 within [lower, upper] (null = no bound). Conflicting bounds (lower > upper,
 * which only stale evidence can cause) give their midpoint. Whole millis. */
export function offsetWithin(lower: number | null, upper: number | null): number {
  if (lower !== null && upper !== null && lower > upper) return Math.round((lower + upper) / 2);
  if (lower !== null && lower > 0) return Math.ceil(lower);
  if (upper !== null && upper < 0) return Math.floor(upper);
  return 0;
}

interface Sample {
  readonly value: number;
  readonly at: number;
}

export interface SyncClockOptions {
  /** The device's wall clock, epoch millis (Date.now). */
  readonly wall?: () => number;
  /** A monotonic clock in millis (performance.now), to notice the wall clock being changed. Optional. */
  readonly mono?: (() => number) | null;
}

export class SyncClock {
  private readonly wall: () => number;
  private readonly mono: (() => number) | null;
  private last = Number.NEGATIVE_INFINITY;
  private lows: Sample[] = [];
  private highs: Sample[] = [];
  private wallMinusMono: number | null = null;

  constructor(o: SyncClockOptions = {}) {
    this.wall = o.wall ?? (() => Date.now());
    this.mono = o.mono ?? null;
  }

  /** The app's default clock: Date.now, with performance.now to notice clock changes when there is one. */
  static device(): SyncClock {
    const perf = (globalThis as { performance?: { now?: () => number } }).performance;
    return new SyncClock({ mono: typeof perf?.now === 'function' ? () => perf.now!() : null });
  }

  /** tick as a Clock, for the repositories (DataContainer.clock). */
  readonly clock: Clock = () => this.tick();

  /** This device's raw wall clock (offset evidence is measured against it). */
  wallNow(): number {
    const w = this.wall();
    this.checkJump(w);
    return w;
  }

  /** The estimated server time minus this device's wall clock, in millis (0 until there is evidence). */
  offsetMs(): number {
    const now = this.wallNow();
    this.expire(now);
    const lower = confirmedLowerBound(SyncClock.readings(this.lows, 1), SyncClockLimits.SKEW_WARN_MS);
    const upper = confirmedUpperBound(SyncClock.readings(this.highs, -1));
    return offsetWithin(lower, upper);
  }

  /** Rule 1: the estimated server time now (not monotonic; use tick for stamps). */
  serverNow(): number {
    return Math.round(this.wall() + this.offsetMs());
  }

  /** Rule 2: a stamp for a local write now. Strictly increasing within this process. */
  tick(): number {
    const now = this.serverNow();
    if (this.last > now + SyncClockLimits.ADOPT_AHEAD_MS) this.last = now - 1;
    this.last = Math.max(now, this.last + 1);
    return this.last;
  }

  /** Rule 3: a stamp read from the server (HLC receive). */
  observe(stamp: number): void {
    if (!finite(stamp) || stamp <= this.last) return;
    if (stamp <= this.serverNow() + SyncClockLimits.ADOPT_AHEAD_MS) this.last = Math.floor(stamp);
  }

  /** Rule 4 for a local edit stamped at (normally a tick) of a document whose newest known stamp is floor. A historic
   * at (more than FRESH_MS before now: seeded samples, a whole-row re-upload) is returned as it is. */
  stampFor(at: number, floor: number | null | undefined): number {
    if (!finite(floor) || floor < at) return at;
    if (at < this.serverNow() - SyncClockLimits.FRESH_MS) return at;
    return stampAfter(at, floor);
  }

  /** True when stamp is not absurdly far ahead (more than MAX_FUTURE_MS past the server-time estimate). */
  plausible(stamp: number): boolean {
    return finite(stamp) && stamp <= this.serverNow() + SyncClockLimits.MAX_FUTURE_MS;
  }

  /** Evidence: a server time (`_m`, millis) that this device received at its wall time receivedAt. */
  sawServerTime(serverMillis: number, receivedAt: number): void {
    if (!finite(serverMillis) || !finite(receivedAt)) return;
    this.wallNow();
    this.lows.push({ value: serverMillis - receivedAt, at: receivedAt });
    this.trim();
  }

  /** Evidence: this device's own write, sent at wall time sentAt, came back with server time serverMillis at receivedAt. */
  sawOwnWrite(serverMillis: number, sentAt: number, receivedAt: number): void {
    if (!finite(serverMillis) || !finite(sentAt) || !finite(receivedAt)) return;
    this.sawServerTime(serverMillis, receivedAt);
    // Only a prompt echo bounds the offset from above.
    if (receivedAt < sentAt || receivedAt - sentAt > SyncClockLimits.ECHO_WINDOW_MS) return;
    this.highs.push({ value: serverMillis - sentAt, at: receivedAt });
    this.trim();
  }

  /** How far this device's clock is off, when that is more than SKEW_WARN_MS (positive = the device is behind). */
  skewToReport(): number | null {
    const off = this.offsetMs();
    return Math.abs(off) > SyncClockLimits.SKEW_WARN_MS ? off : null;
  }

  /** Forgets all offset evidence (also done by itself when the wall clock is changed). */
  forgetEvidence(): void {
    this.lows = [];
    this.highs = [];
  }

  /** Rule 5: one value per reading (samples received at the same moment): its tightest (sign 1 = largest). */
  private static readings(samples: readonly Sample[], sign: 1 | -1): number[] {
    const by = new Map<number, number>();
    for (const s of samples) {
      const had = by.get(s.at);
      by.set(s.at, had === undefined ? s.value : sign > 0 ? Math.max(had, s.value) : Math.min(had, s.value));
    }
    return [...by.values()];
  }

  private expire(now: number): void {
    const keep = (s: Sample): boolean => now - s.at <= SyncClockLimits.SAMPLE_TTL_MS && s.at <= now + SyncClockLimits.WALL_JUMP_MS;
    if (this.lows.some((s) => !keep(s))) this.lows = this.lows.filter(keep);
    if (this.highs.some((s) => !keep(s))) this.highs = this.highs.filter(keep);
  }

  private trim(): void {
    // Only the tightest bounds matter, but a few are kept so the next tightest takes over when one expires.
    if (this.lows.length > 64) this.lows = this.lows.slice(-64);
    if (this.highs.length > 64) this.highs = this.highs.slice(-64);
  }

  private checkJump(wall: number): void {
    if (this.mono === null) return;
    const d = wall - this.mono();
    if (this.wallMinusMono !== null && Math.abs(d - this.wallMinusMono) > SyncClockLimits.WALL_JUMP_MS) this.forgetEvidence();
    this.wallMinusMono = d;
  }
}

/** What Settings says about this device's clock (skewToReport); null when it is fine. */
export function clockSkewText(skewMs: number | null): string | null {
  if (skewMs === null) return null;
  const minutes = Math.round(Math.abs(skewMs) / 60000);
  const amount = minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${Math.max(minutes, 2)} minutes`;
  return `This device's clock is about ${amount} ${skewMs > 0 ? 'behind' : 'ahead'}. Sync corrects for it, but setting the clock to automatic is best.`;
}
