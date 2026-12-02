// Several containers of one thing, each with its own five bars. Todd (2026-12-01): "add something that allows for
// multiple copies of something, with bars for each item. (say I have two containers of pepper, etc)".
//
// A bars item keeps the amount left in each container (PantryItem.containers, 0.0..1.0 each) once it has two or more;
// one container is stored exactly as before (containers null). The item's own level and fraction hold the OVERALL
// amount, so everything that reads them (Out, Low, "Probably low", "do I have it", the grocery list's "At home",
// older phones and the website before this change) keeps working:
//   - out only when every container is used up (there are none left);
//   - low when the bars across all containers add up to no more than one container's Low (LOW_BARS);
//   - the fraction is the bars across all containers in fifths, at most full (two containers at 5 and 2 bars show an
//     older phone a full gauge).
// Counted items (cans, boxes: PantryItem.count) have no containers; a can's level doesn't matter.
//
// An older phone or website knows nothing of `containers` and only changes level / fraction. When the item's level and
// fraction no longer match its containers, that older change is applied to the containers (reconcileContainers): out
// = all used up; less = that much used from the container in use (the emptiest), as a tap or a recipe there meant;
// more = that much put back into the container in use.
import {
  barsFraction,
  clampFraction,
  levelOfFraction,
  PANTRY_BARS,
  withCount,
  type PantryItem,
  type PantryLevel,
} from '../model/models';

/** The most containers one item keeps (a typo, not a pantry). */
export const MAX_CONTAINERS = 20;

/** The single-item low threshold in bars: one bar is Low (levelOfFraction(barsFraction(1)) is LOW, two is HALF). */
export const LOW_BARS = 1;

/** Bars lit for one container's amount: 0 only when empty, otherwise at least 1 (as pantryBars). */
export function containerBars(amount: number): number {
  const a = clampFraction(amount);
  if (a <= 0) return 0;
  return Math.min(PANTRY_BARS, Math.max(1, Math.round(a * PANTRY_BARS)));
}

/** Amounts as stored: each clamped to 0..1 (3 places), empty ones dropped, at most MAX_CONTAINERS. */
export function normalizeAmounts(amounts: readonly number[]): number[] {
  return amounts.map((a) => clampFraction(a)).filter((a) => a > 0).slice(0, MAX_CONTAINERS);
}

/** The amount in each container: the stored list, or the one container of a bars item (none when it is out). */
export function amountsOf(p: PantryItem): number[] {
  if (p.count !== null) return [];
  if (p.containers !== null) return normalizeAmounts(p.containers);
  return p.level === 'OUT' ? [] : normalizeAmounts([p.fraction]);
}

/** How many containers the row shows ("×2"); 1 for an ordinary item, 0 when out. */
export const containerCount = (p: PantryItem): number => (p.count !== null ? 0 : amountsOf(p).length);

/** Bars across all containers. */
export const overallBars = (amounts: readonly number[]): number => normalizeAmounts(amounts).reduce((n, a) => n + containerBars(a), 0);

/** The item's overall amount: one container's own amount, or for several the bars across them in fifths (at most 1). */
export function overallFraction(amounts: readonly number[]): number {
  const n = normalizeAmounts(amounts);
  if (n.length === 0) return 0;
  if (n.length === 1) return n[0]!;
  return barsFraction(Math.min(PANTRY_BARS, overallBars(n)));
}

/** Out only when there are no containers left; Low when the bars across them are LOW_BARS or fewer. */
export function overallLevel(amounts: readonly number[]): PantryLevel {
  const n = normalizeAmounts(amounts);
  if (n.length === 0) return 'OUT';
  if (n.length === 1) return levelOfFraction(n[0]!);
  return overallBars(n) <= LOW_BARS ? 'LOW' : levelOfFraction(overallFraction(n));
}

/**
 * The item with these containers: level and fraction follow (overallLevel / overallFraction). None left is Out; one
 * is an ordinary bars item (containers null, so it looks and syncs exactly as before); a count is dropped.
 */
export function withContainers(p: PantryItem, amounts: readonly number[]): PantryItem {
  const n = normalizeAmounts(amounts);
  if (n.length === 0) return { ...p, count: null, containers: null, level: 'OUT', fraction: 0 };
  if (n.length === 1) return { ...p, count: null, containers: null, level: levelOfFraction(n[0]!), fraction: n[0]! };
  return { ...p, count: null, containers: n, level: overallLevel(n), fraction: overallFraction(n) };
}

/** The container in use: the emptiest (the first of equals). -1 when there is none. */
export function inUseIndex(amounts: readonly number[]): number {
  let at = -1;
  for (let i = 0; i < amounts.length; i++) if (at < 0 || amounts[i]! < amounts[at]!) at = i;
  return at;
}

/** "Add another container": a new full one. A counted item gets one more. */
export function addContainer(p: PantryItem): PantryItem {
  if (p.count !== null) return withCount(p, p.count + 1);
  return withContainers(p, [...amountsOf(p), 1.0]);
}

/** "Used up": container i goes; the last one going makes the item Out. */
export function usedUpContainer(p: PantryItem, i: number): PantryItem {
  const a = amountsOf(p);
  if (i < 0 || i >= a.length) return p;
  return withContainers(p, [...a.slice(0, i), ...a.slice(i + 1)]);
}

/** Tapping bars on container i: that many fifths; none is "Used up". */
export function setContainerBars(p: PantryItem, i: number, bars: number): PantryItem {
  const a = amountsOf(p);
  if (i < 0 || i >= a.length) return p;
  if (Math.round(bars) <= 0) return usedUpContainer(p, i);
  a[i] = barsFraction(bars);
  return withContainers(p, a);
}

/** "Same one, full again": the container in use is full again (none: one full container). */
export function refillContainer(p: PantryItem): PantryItem {
  const a = amountsOf(p);
  if (a.length === 0) return withContainers(p, [1.0]);
  a[inUseIndex(a)] = 1.0;
  return withContainers(p, a);
}

/** Takes `take` from the containers, the one in use first; an emptied one goes and the rest comes from the next. */
export function drainAmounts(amounts: readonly number[], take: number): number[] {
  let a = normalizeAmounts(amounts);
  let left = Number.isFinite(take) && take > 0 ? Math.round(take * 1000) / 1000 : 0;
  while (left > 0 && a.length > 0) {
    const i = inUseIndex(a);
    const has = a[i]!;
    if (has > left) {
      a[i] = clampFraction(has - left);
      left = 0;
    } else {
      left = Math.round((left - has) * 1000) / 1000;
      a = [...a.slice(0, i), ...a.slice(i + 1)];
    }
  }
  return normalizeAmounts(a);
}

/** A recipe used `take` (a fraction of a full container) of an item with containers. */
export const drainContainers = (p: PantryItem, take: number): PantryItem => withContainers(p, drainAmounts(amountsOf(p), take));

/** The containers agree with the item's level and fraction (what this app and the website write together). */
function agrees(p: PantryItem, n: readonly number[]): boolean {
  return p.level === overallLevel(n) && Math.abs(p.fraction - overallFraction(n)) < 0.0005;
}

/**
 * An item with containers as read (p's level and fraction already reconciled with each other): when its level and
 * fraction were changed by an older phone or website that doesn't know containers, that change goes into the
 * containers (see the top of this file). Pure and repeatable: the same stored item always gives the same answer.
 */
export function reconcileContainers(p: PantryItem): PantryItem {
  if (p.containers === null) return p;
  if (p.count !== null) return { ...p, containers: null };
  const n = normalizeAmounts(p.containers);
  if (agrees(p, n)) {
    const same = n.length === p.containers.length && n.every((a, i) => a === p.containers![i]);
    return same && n.length >= 2 ? p : withContainers(p, n);
  }
  if (p.level === 'OUT') return withContainers(p, []);
  const was = overallFraction(n);
  const now = clampFraction(p.fraction);
  if (now < was) return withContainers(p, drainAmounts(n, was - now));
  const a = [...n];
  const i = inUseIndex(a);
  if (i < 0) return withContainers(p, [now]);
  a[i] = clampFraction(a[i]! + (now - was));
  return withContainers(p, a);
}

// ------------------------------------------------------------------------------------------------ scanner

/** Scanning something already on bars: "Another one" (a new full container) or "Same one, full again". */
export type ScanContainerChoice = 'another' | 'same';

/** The scanner asks only for a bars item that isn't out (one that is out is simply full again). */
export const asksContainerChoice = (before: PantryItem | null): boolean => before !== null && before.count === null && before.level !== 'OUT';

/** The scanner's default: another one, so a second jar is never lost by refilling the first. */
export const defaultScanChoice = (before: PantryItem | null): ScanContainerChoice => (asksContainerChoice(before) ? 'another' : 'same');

/** What a scan of a bars item already there does to it (before: as it was before the scan). */
export function scanAgain(before: PantryItem, choice: ScanContainerChoice): PantryItem {
  const after = choice === 'another' && asksContainerChoice(before) ? addContainer(before) : refillContainer(before);
  return { ...after, usesSinceRestock: 0 };
}

/** The container the scanner's amount bars then set: the new one, or the one refilled. */
export function scannedSlot(before: PantryItem, choice: ScanContainerChoice): number {
  const a = amountsOf(before);
  if (choice === 'another' && asksContainerChoice(before)) return a.length;
  return Math.max(0, inUseIndex(a));
}
