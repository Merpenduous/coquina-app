// Port of coquina_flutter lib/domain/grocery/aisle_path.dart (Flutter-only; Todd's change 1.0.8: "Make it learn, by
// store, which items you check off the list and potentially sort by that over time (infer aisle)"). Learned on the
// phone from the order things are checked off in one store's list; no AI.
//
// One trip = the check-offs in a store with no gap over TRIP_GAP. Each counts at its place in the trip (0 = first,
// 1 = last). A run of quick taps at the end (at least BURST_MIN check-offs each within BURST_GAP of the one before:
// ticking everything after getting home) teaches nothing. Every item keeps a running average of where it comes; so does
// its aisle category, which places items never seen in this store. Dragging an item sets its place outright and counts
// as several trips. Immutable classes, like the Dart ones.
import { coerceIn } from '../kotlin/numbers';
import { AISLES, type AisleCategory, type GroceryItem } from '../model/models';

const AISLE_ORDER: readonly AisleCategory[] = AISLES.map(([c]) => c);
const isAisle = (s: string): s is AisleCategory => (AISLE_ORDER as readonly string[]).includes(s);
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Dart `a.toLowerCase().compareTo(b.toLowerCase())` (UTF-16 code units). */
export const compareLower = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};
const cmp = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** One check-off: the item's merge key, its aisle and when (epoch ms). */
export class CheckOff {
  constructor(
    readonly key: string,
    readonly category: AisleCategory,
    readonly at: number,
  ) {}

  toJson(): Record<string, unknown> {
    return { k: this.key, c: this.category, t: this.at };
  }

  static fromJson(j: unknown): CheckOff | null {
    if (!isMap(j)) return null;
    const k = j['k'];
    const c = j['c'];
    const t = j['t'];
    if (typeof k !== 'string' || typeof t !== 'number' || !Number.isInteger(t)) return null;
    return new CheckOff(k, typeof c === 'string' && isAisle(c) ? c : 'OTHER', t);
  }
}

/** A learned place: the average position 0..1 and how much it has been seen (weight). */
export class Place {
  constructor(
    readonly at: number,
    readonly weight: number,
  ) {}

  learn(seen: number, w: number): Place {
    return new Place((this.at * this.weight + seen * w) / (this.weight + w), this.weight + w);
  }

  toJson(): number[] {
    return [Number(this.at.toFixed(4)), Number(this.weight.toFixed(2))];
  }

  static fromJson(j: unknown): Place | null {
    if (!Array.isArray(j) || j.length !== 2) return null;
    const [a, w] = j;
    if (typeof a !== 'number' || typeof w !== 'number') return null;
    return new Place(coerceIn(a, 0, 1), coerceIn(w, 0, 1000));
  }
}

/** One store's learned path. */
export class AislePath {
  static readonly TRIP_GAP_MS = 2 * 60 * 60 * 1000;
  static readonly BURST_GAP_MS = 4 * 1000;
  static readonly BURST_MIN = 3;
  /** How much one drag counts, in trips. */
  static readonly DRAG_WEIGHT = 3;
  static readonly EMPTY = new AislePath();

  readonly items: ReadonlyMap<string, Place>;
  readonly categories: ReadonlyMap<string, Place>;
  readonly trips: number;

  constructor(f: { items?: ReadonlyMap<string, Place>; categories?: ReadonlyMap<string, Place>; trips?: number } = {}) {
    this.items = f.items ?? new Map();
    this.categories = f.categories ?? new Map();
    this.trips = f.trips ?? 0;
  }

  get learned(): boolean {
    return this.trips > 0 || this.items.size > 0;
  }

  /** The trips in events (oldest first), split at gaps over TRIP_GAP. */
  static tripsOf(events: readonly CheckOff[]): CheckOff[][] {
    const sorted = [...events].sort((a, b) => cmp(a.at, b.at));
    const out: CheckOff[][] = [];
    for (const e of sorted) {
      const last = out[out.length - 1];
      if (last === undefined || e.at - last[last.length - 1]!.at > AislePath.TRIP_GAP_MS) out.push([e]);
      else last.push(e);
    }
    return out;
  }

  /** trip without the quick run of taps at its end (and each item once, at its first check-off). */
  static meaningful(trip: readonly CheckOff[]): CheckOff[] {
    let end = trip.length;
    let run = 1;
    for (let i = trip.length - 1; i > 0; i--) {
      if (trip[i]!.at - trip[i - 1]!.at <= AislePath.BURST_GAP_MS) run++;
      else break;
    }
    if (run >= AislePath.BURST_MIN) end = trip.length - run;
    const seen = new Set<string>();
    const out: CheckOff[] = [];
    for (const e of trip.slice(0, end)) {
      if (!seen.has(e.key)) {
        seen.add(e.key);
        out.push(e);
      }
    }
    return out;
  }

  /** Learns one finished trip. */
  learnTrip(trip: readonly CheckOff[]): AislePath {
    const m = AislePath.meaningful(trip);
    if (m.length < 2) return this;
    const it = new Map(this.items);
    const cat = new Map(this.categories);
    for (let i = 0; i < m.length; i++) {
      const at = i / (m.length - 1);
      const e = m[i]!;
      it.set(e.key, (it.get(e.key) ?? new Place(at, 0)).learn(at, 1));
      cat.set(e.category, (cat.get(e.category) ?? new Place(at, 0)).learn(at, 1));
    }
    return new AislePath({ items: it, categories: cat, trips: this.trips + 1 });
  }

  /** The person dragged key between before and after (keys of the rows now around it; null at an end) in a list shown
   * in `shown` order. */
  placed(key: string, category: AisleCategory, before: string | null, after: string | null, shown: readonly GroceryItem[]): AislePath {
    const find = (k: string): GroceryItem | null => shown.find((g) => g.key === k) ?? null;
    const lo = before === null ? 0 : this.placeOf(find(before));
    const hi = after === null ? 1 : this.placeOf(find(after));
    const at = before === null ? coerceIn(hi - 0.02, 0, 1) : after === null ? coerceIn(lo + 0.02, 0, 1) : (lo + hi) / 2;
    const it = new Map(this.items);
    it.set(key, new Place(at, (it.get(key)?.weight ?? 0) + AislePath.DRAG_WEIGHT));
    const cat = new Map(this.categories);
    cat.set(category, (cat.get(category) ?? new Place(at, 0)).learn(at, 1));
    return new AislePath({ items: it, categories: cat, trips: this.trips });
  }

  /** Where item goes: its own place; else its category's; else the category's place in the store's usual order. */
  placeOf(item: GroceryItem | null): number {
    if (item === null) return 0.5;
    const own = this.items.get(item.key);
    if (own !== undefined) return own.at;
    const cat = this.categories.get(item.category);
    if (cat !== undefined) return cat.at;
    return AISLE_ORDER.indexOf(item.category) / (AISLE_ORDER.length - 1);
  }

  /** list in the order you usually walk this store (ties by name, then list order). */
  order(list: readonly GroceryItem[]): GroceryItem[] {
    return list
      .map((g, i) => [this.placeOf(g), i, g] as const)
      .sort((a, b) => cmp(a[0], b[0]) || compareLower(a[2].name, b[2].name) || cmp(a[1], b[1]))
      .map((k) => k[2]);
  }

  toJson(): Record<string, unknown> {
    const places = (m: ReadonlyMap<string, Place>): Record<string, unknown> => Object.fromEntries([...m].map(([k, v]) => [k, v.toJson()]));
    return { items: places(this.items), categories: places(this.categories), trips: this.trips };
  }

  static fromJson(j: unknown): AislePath {
    if (!isMap(j)) return AislePath.EMPTY;
    const places = (m: unknown): Map<string, Place> => {
      const out = new Map<string, Place>();
      if (isMap(m)) {
        for (const [k, v] of Object.entries(m)) {
          const p = Place.fromJson(v);
          if (p !== null) out.set(k, p);
        }
      }
      return out;
    };
    const t = j['trips'];
    return new AislePath({ items: places(j['items']), categories: places(j['categories']), trips: typeof t === 'number' && Number.isInteger(t) ? t : 0 });
  }
}
