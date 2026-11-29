// Port of coquina_flutter lib/domain/bounded_cache.dart (Kotlin BoundedCache.kt, `internal`, used by grocery and
// pantry). Kotlin uses an access-ordered LinkedHashMap with removeEldestEntry; a JS Map keeps insertion order, so a hit
// is deleted and set again to become the most recent, and the first key is the eldest. Every operation is O(1).

/** A least-recently-used memo of text -> something worked out from that text. Never holds more than `max` entries, and
 * never keeps a text longer than `maxKeyLength` (pasted page junk), so it cannot grow with the box. */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();
  private computed = 0;

  constructor(
    readonly max: number,
    readonly maxKeyLength = 200,
  ) {}

  /** How many times a value had to be worked out; tests use it to prove work is linear. */
  get computeCount(): number {
    return this.computed;
  }

  get size(): number {
    return this.map.size;
  }

  /** The remembered value for key, or compute's answer (remembered when the key is short enough). */
  get(key: string, compute: (key: string) => V): V {
    const hit = this.lookup(key);
    if (hit !== undefined) return hit;
    const value = compute(key);
    this.store(key, value);
    return value;
  }

  /** A hit becomes the most recently used entry. Undefined = not remembered. */
  lookup(key: string): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  /** Counts one computation, and remembers the value unless key is longer than maxKeyLength. A NEW key past max entries
   * evicts the least recently used one (as with LinkedHashMap.removeEldestEntry). */
  store(key: string, value: V): void {
    this.computed++;
    if (key.length > this.maxKeyLength) return;
    if (this.map.has(key)) {
      this.map.delete(key);
      this.map.set(key, value);
      return;
    }
    this.map.set(key, value);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  clear(): void {
    this.map.clear();
  }
}
