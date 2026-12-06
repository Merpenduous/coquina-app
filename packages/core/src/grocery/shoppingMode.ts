// Shopping mode on the List (Todd 2026-12-03: "on grocery list, can you add something similar to the ladle where it's
// basically actively shopping for stuff? if someone adds something while you are shopping (regardless of store) it
// puts a huge popup on the screen and says <family member> added X").
//
// The cart button beside the List's title starts it: a "Shopping · End" bar over the list, bigger rows for one hand, and
// the screen kept on. It ends from the bar, by itself after SHOPPING_MAX_MS, or once the List has been out of sight
// (another tab, or the app in the background) for SHOPPING_AWAY_MS. While it is on and the List is a SHARED one (the
// family's), a line another member adds pops up over the list: "Sarah added eggs · Kroger", the adds that come while
// it is open stacked into one ("Sarah added eggs, milk and 2 more"). Never for the person's own adds, from this device
// or another of theirs (the line's addedBy is their uid), and never on their own list (Me). Lines checked off or
// removed by others pop nothing. Who added a line is its `addedBy` (stamped by the device that first put it on a shared
// list); a line without one (an older app, or before the server takes the field) says "Someone added".
//
// No React, no Firebase: the phone (ui/shoppingMode.tsx) and the website (web/src/shopping_mode.js, the same rules
// until its coquina-core.ref reaches this file) draw it. The server's push to a shopper whose phone is locked
// (functions/familyNotify.js) words its message the same way (shoppingText there).

/** Shopping mode ends by itself this long after it started. */
export const SHOPPING_MAX_MS = 2 * 60 * 60 * 1000;
/** ...or once the List has been out of sight this long. */
export const SHOPPING_AWAY_MS = 30 * 60 * 1000;
/** While shopping, the phone tells the server again this often that it still is (its device doc's shoppingUntil). */
export const SHOPPING_HEARTBEAT_MS = 5 * 60 * 1000;
/** After the List's place changes, the lines that arrive this long are its list filling in, not adds. */
export const SHOPPING_SETTLE_MS = 15 * 1000;
/** The server sends a shopper at most one push this often; adds in between go together in the next one. */
export const SHOPPING_PUSH_GAP_MS = 20 * 1000;

export const ShoppingWords = {
  /** The cart button (accessibility). */
  start: 'Start shopping',
  startHint: 'Bigger rows, the screen stays on, and what your family adds pops up',
  /** The bar over the list. */
  bar: 'Shopping',
  end: 'End',
  endLabel: 'End shopping',
  /** The popup's button. */
  gotIt: 'Got it',
  /** Said once when it ends by itself. */
  endedMax: 'Shopping mode ended after 2 hours.',
  endedAway: 'Shopping mode ended while you were away from the List.',
  someone: 'Someone',
} as const;

/** Shopping mode right now: null = off. awaySince = when the List went out of sight (null = in sight). */
export interface ShoppingState {
  readonly startedAt: number;
  readonly awaySince: number | null;
}

export type ShoppingEnd = 'max' | 'away';

export const Shopping = {
  start: (now: number): ShoppingState => ({ startedAt: now, awaySince: null }),

  /** The List went out of sight at [now] (kept as the first time while it stays away). */
  away: (s: ShoppingState | null, now: number): ShoppingState | null => (s === null || s.awaySince !== null ? s : { ...s, awaySince: now }),

  /** The List is in sight again. */
  back: (s: ShoppingState | null): ShoppingState | null => (s === null || s.awaySince === null ? s : { ...s, awaySince: null }),

  /** Why it should end by itself at [now], or null while it goes on. */
  endsWhy(s: ShoppingState | null, now: number): ShoppingEnd | null {
    if (s === null) return null;
    if (now - s.startedAt >= SHOPPING_MAX_MS) return 'max';
    if (s.awaySince !== null && now - s.awaySince >= SHOPPING_AWAY_MS) return 'away';
    return null;
  },

  /** Milliseconds from [now] until it ends by itself if nothing changes (0 = now; null = off). */
  msLeft(s: ShoppingState | null, now: number): number | null {
    if (s === null) return null;
    const end = Math.min(s.startedAt + SHOPPING_MAX_MS, s.awaySince === null ? Infinity : s.awaySince + SHOPPING_AWAY_MS);
    return Math.max(0, end - now);
  },

  /** Until when the server should treat this phone as shopping (its shoppingUntil), told at [now]: never past the 2
   * hours, and while the List is in sight at most SHOPPING_AWAY_MS on (the heartbeat moves it on). Null = off. */
  until(s: ShoppingState | null, now: number): number | null {
    if (s === null || Shopping.endsWhy(s, now) !== null) return null;
    return Math.min(s.startedAt + SHOPPING_MAX_MS, (s.awaySince ?? now) + SHOPPING_AWAY_MS);
  },

  endedText: (why: ShoppingEnd): string => (why === 'max' ? ShoppingWords.endedMax : ShoppingWords.endedAway),
} as const;

/** A line someone else put on the shared list while this person was shopping. by = their uid (null = not known). */
export interface ListAdd {
  readonly id: string;
  readonly name: string;
  readonly store: string | null;
  readonly by: string | null;
}

/** What the watch reads of a list line (a GroceryItem, or the website's synced document). */
export interface WatchedLine {
  readonly id: string;
  readonly name: string;
  readonly checked: boolean;
  readonly store?: string | null;
  readonly addedBy?: string | null;
}

export interface WatchContext {
  /** The signed-in person's uid. */
  readonly me: string | null;
  /** The List shows a shared list (the family's), not the person's own. */
  readonly shared: boolean;
  /** Shopping mode is on. */
  readonly shopping: boolean;
  /** Lines this device put on the list itself (the website: its own new documents, which may come back without
   * addedBy while the server doesn't take the field yet). */
  readonly mine?: ReadonlySet<string>;
}

/**
 * Tells which lines are new since it last looked. The first look after reset() (shopping started, the place changed,
 * the list loaded) only learns what is there. Every look learns, so a line that came while the popup rules said no
 * (not shopping, or the person's own list) never pops later.
 */
export class AddWatch {
  private known: Set<string> | null = null;
  private quietUntil = 0;

  /** Learn again from the next look. [quietUntil]: and keep only learning until then (epoch ms): the phone's list
   * fills in batches from the server after the place changes, and those lines were not just added. */
  reset(quietUntil = 0): void {
    this.known = null;
    this.quietUntil = quietUntil;
  }

  /** The lines new since the last look that make a popup ([now]: for the quiet time after a reset). */
  see(lines: readonly WatchedLine[], c: WatchContext, now = 0): ListAdd[] {
    const before = this.known;
    this.known = new Set(lines.map((l) => l.id));
    if (before === null || now < this.quietUntil || !c.shopping || !c.shared) return [];
    const out: ListAdd[] = [];
    for (const l of lines) {
      if (before.has(l.id) || l.checked) continue;
      const by = l.addedBy ?? null;
      if (by !== null && by === c.me) continue;
      if (c.mine?.has(l.id) === true) continue;
      out.push({ id: l.id, name: l.name.trim() === '' ? 'something' : l.name.trim(), store: l.store ?? null, by });
    }
    return out;
  }
}

/** "Sarah Jane Smith" -> "Sarah"; blank -> null. */
export const firstName = (displayName: string | null | undefined): string | null => {
  const w = String(displayName ?? '').trim().split(/\s+/)[0] ?? '';
  return w === '' ? null : w;
};

/** "eggs", "eggs and milk", "eggs, milk and 2 more" (as the server's push). */
export const itemsText = (names: readonly string[]): string => {
  if (names.length === 0) return 'something';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
};

/** "Sarah", "Sarah and Tom", "Sarah, Tom and others". */
export const whoText = (names: readonly string[]): string => {
  if (names.length === 0) return ShoppingWords.someone;
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and others`;
};

export const AddPopup = {
  /** The popup's adds with [more] stacked on (a line already in it once). */
  stack(current: readonly ListAdd[] | null, more: readonly ListAdd[]): readonly ListAdd[] {
    const out = [...(current ?? [])];
    for (const a of more) if (!out.some((x) => x.id === a.id)) out.push(a);
    return out;
  },

  /** The popup's two parts: "Sarah added eggs, milk and 2 more" and the store, when every line is for the same one
   * (else null). [nameOf] gives a member's display name by uid (null = not known). */
  parts(adds: readonly ListAdd[], nameOf: (uid: string) => string | null | undefined): { readonly line: string; readonly store: string | null } {
    const who: string[] = [];
    for (const a of adds) {
      const n = (a.by === null ? null : firstName(nameOf(a.by))) ?? ShoppingWords.someone;
      if (!who.includes(n)) who.push(n);
    }
    // "Someone" beside a name says nothing more: it goes when anyone is named.
    const named = who.length > 1 ? who.filter((n) => n !== ShoppingWords.someone) : who;
    const stores = new Set(adds.map((a) => a.store?.trim() || null));
    const store = stores.size === 1 ? [...stores][0]! : null;
    return { line: `${whoText(named)} added ${itemsText(adds.map((a) => a.name))}`, store };
  },

  /** "Sarah added eggs · Kroger", "Sarah added eggs, milk and 2 more", "Someone added eggs". */
  text(adds: readonly ListAdd[], nameOf: (uid: string) => string | null | undefined): string {
    const { line, store } = AddPopup.parts(adds, nameOf);
    return store === null ? line : `${line} · ${store}`;
  },
} as const;

/**
 * Who put a line on the family's list, under the line (Todd, feedback 2026-12-06: "In family, put who added it to the
 * list"): "Added by Sarah", "Added by you". Only on a shared list; nothing for a line without addedBy (an older app)
 * or one from someone no longer in the family. [nameOf] as AddPopup's.
 */
export function addedByLine(
  by: string | null | undefined,
  c: { readonly me: string | null; readonly shared: boolean },
  nameOf: (uid: string) => string | null | undefined,
): string | null {
  if (!c.shared || by == null || by === '') return null;
  if (by === c.me) return 'Added by you';
  const n = firstName(nameOf(by));
  return n === null ? null : `Added by ${n}`;
}
