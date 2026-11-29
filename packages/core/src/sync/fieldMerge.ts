// Port of coquina_flutter lib/domain/sync/field_merge.dart (Kotlin FieldMerge.kt).
//
// Kotlin, Dart and these phones merge the SAME Firestore documents, so every answer here must be byte-identical to
// Kotlin's. Field values are kotlinx JsonElements (kotlin/jsonElement.ts): they keep a Long apart from a Double and
// compare and print exactly as kotlinx does, which the equal-stamp tie-break depends on. Stamps are epoch millis.
//
// Map order follows Kotlin's LinkedHashMaps: merge() lists a's fields, then b's new ones; applyTo() keeps the local
// order and appends new fields. Firestore ignores field order, but toString() and nested object text do not.
import { kx, KxNull, KxObject, type JsonElement } from '../kotlin/jsonElement';

/** One synced document as the merge sees it: its field values plus, per field, the epoch millis when that field was
 * last written ("_ts" in Firestore). A field missing from ts counts as written at time 0. A JsonNull value means
 * "this field was cleared" and is kept, so a clear can win over an older edit. Deletes are the boolean field
 * `isDeleted` with its own timestamp, never a removed document. */
export interface StampedDoc {
  readonly fields: ReadonlyMap<string, JsonElement>;
  readonly ts: ReadonlyMap<string, number>;
}

type Fields = ReadonlyMap<string, JsonElement> | Readonly<Record<string, JsonElement>>;
const mapOf = <V>(m: ReadonlyMap<string, V> | Readonly<Record<string, V>>): Map<string, V> =>
  m instanceof Map ? new Map(m) : new Map(Object.entries(m as Record<string, V>));

const TS_FIELD = '_ts';
const DELETED = 'isDeleted';

export const StampedDocs = {
  empty: { fields: new Map(), ts: new Map() } as StampedDoc,

  of: (fields: Fields = {}, ts: ReadonlyMap<string, number> | Readonly<Record<string, number>> = {}): StampedDoc => ({ fields: mapOf(fields), ts: mapOf(ts) }),

  /** Every field stamped with the same time (one local write). */
  stamped(fields: Fields, at: number): StampedDoc {
    const f = mapOf(fields);
    return { fields: f, ts: new Map([...f.keys()].map((k) => [k, at])) };
  },

  /** A delete tombstone written at `at`. */
  deleted: (at: number): StampedDoc => StampedDocs.stamped({ [DELETED]: kx.bool(true) }, at),

  tsOf: (d: StampedDoc, field: string): number => d.ts.get(field) ?? 0,

  /** The isDeleted field read with kotlinx booleanOrNull, so a string "true" (any case) also counts. */
  isDeleted: (d: StampedDoc): boolean => kx.booleanOrNull(d.fields.get(DELETED)) === true,

  /** Latest timestamp of any field, or 0. Like Kotlin it reads every ts entry, even one without a field. */
  lastChange(d: StampedDoc): number {
    let max: number | null = null;
    for (const t of d.ts.values()) if (max === null || t > max) max = t;
    return max ?? 0;
  },

  isEmpty: (d: StampedDoc): boolean => d.fields.size === 0,

  /** Kotlin data-class equality: both maps equal (order ignored), values compared as kotlinx JsonElements. */
  equals: (a: StampedDoc, b: StampedDoc): boolean =>
    a.fields.size === b.fields.size &&
    [...a.fields].every(([k, v]) => kx.equals(v, b.fields.get(k))) &&
    a.ts.size === b.ts.size &&
    [...a.ts].every(([k, v]) => b.ts.has(k) && b.ts.get(k) === v),

  /** Kotlin's `StampedDoc(fields={title="Soup"}, ts={title=1})`, values printed as kotlinx JSON text. */
  toString: (d: StampedDoc): string =>
    `StampedDoc(fields={${[...d.fields].map(([k, v]) => `${k}=${kx.toString(v)}`).join(', ')}}, ts={${[...d.ts].map(([k, v]) => `${k}=${v}`).join(', ')}})`,
};

/** Applies the "an edit newer than the delete revives the document" rule. */
function revive(doc: StampedDoc): StampedDoc {
  if (!StampedDocs.isDeleted(doc)) return doc;
  const deletedAt = StampedDocs.tsOf(doc, DELETED);
  let newestOther: number | null = null;
  for (const [k, v] of doc.ts) {
    if (k === DELETED || !doc.fields.has(k)) continue;
    if (newestOther === null || v > newestOther) newestOther = v;
  }
  if (newestOther === null || newestOther <= deletedAt) return doc;
  // Kotlin `map + pair`: a copy where an existing key keeps its place.
  return { fields: new Map(doc.fields).set(DELETED, kx.bool(false)), ts: new Map(doc.ts).set(DELETED, newestOther) };
}

/** Last-write-wins **per field**. Pure and deterministic: both phones and the server compute the same answer from the
 * same two inputs, in either order, so everybody converges.
 * - Each field independently takes the value with the newer timestamp.
 * - Equal timestamps with different values: the value whose kotlinx JSON text sorts higher (UTF-16 order) wins.
 * - Delete vs edit: after the per-field merge, if the document is deleted but some other field was written after the
 *   delete, the edit revives it (isDeleted = false, stamped with that edit). An edit older than the delete stays
 *   deleted. */
export const FieldMerge = {
  /** Firestore field holding the per-field timestamps map. */
  tsField: TS_FIELD,
  deleted: DELETED,

  merge(a: StampedDoc, b: StampedDoc): StampedDoc {
    const fields = new Map<string, JsonElement>();
    const ts = new Map<string, number>();
    for (const key of new Set([...a.fields.keys(), ...b.fields.keys()])) {
      const inA = a.fields.has(key);
      const inB = b.fields.has(key);
      let takeB: boolean;
      if (!inA) takeB = true;
      else if (!inB) takeB = false;
      else {
        const ta = StampedDocs.tsOf(a, key);
        const tb = StampedDocs.tsOf(b, key);
        takeB = ta !== tb ? tb > ta : kx.toString(b.fields.get(key)!) > kx.toString(a.fields.get(key)!);
      }
      const src = takeB ? b : a;
      fields.set(key, src.fields.get(key)!);
      ts.set(key, StampedDocs.tsOf(src, key));
    }
    return revive({ fields, ts });
  },

  /** What base lacks compared with merged: the fields whose value or timestamp differ. */
  changes(base: StampedDoc, merged: StampedDoc): StampedDoc {
    const keys = [...merged.fields.keys()].filter(
      (k) => !base.fields.has(k) || !kx.equals(base.fields.get(k), merged.fields.get(k)) || StampedDocs.tsOf(base, k) !== StampedDocs.tsOf(merged, k),
    );
    return { fields: new Map(keys.map((k) => [k, merged.fields.get(k)!])), ts: new Map(keys.map((k) => [k, StampedDocs.tsOf(merged, k)])) };
  },

  /** The fields that differ between two snapshots of one object. A field present before and absent after was cleared
   * and comes back as JsonNull. before null = a new object: every field of after counts. */
  diff(before: ReadonlyMap<string, JsonElement> | null, after: ReadonlyMap<string, JsonElement>): ReadonlyMap<string, JsonElement> {
    if (before === null) return after;
    const out = new Map<string, JsonElement>();
    for (const [k, v] of after) if (!kx.equals(before.get(k), v)) out.set(k, v);
    for (const [k, v] of before) if (!after.has(k) && !(v instanceof KxNull)) out.set(k, kx.NULL);
    return out;
  },

  /** Folds queued local writes (oldest first) for one document into one stamped change. At an EQUAL stamp the
   * tie-break decides, not the order. */
  coalesce: (writes: readonly (readonly [Fields, number])[]): StampedDoc =>
    writes.reduce((acc, [fields, at]) => FieldMerge.merge(acc, StampedDocs.stamped(fields, at)), StampedDocs.empty),

  /** Overlays the merged values onto a local object's fields: merged fields replace local ones, a JsonNull removes the
   * field (so the model's default applies when it is decoded), and fields the merge doesn't know are kept. Decode the
   * result with `xxxFromJson(kx.toModelJson(applyTo(..)))`. */
  applyTo(local: Fields, merged: StampedDoc): KxObject {
    const out = mapOf(local);
    for (const [k, v] of merged.fields) {
      if (v instanceof KxNull) out.delete(k);
      else out.set(k, v);
    }
    return new KxObject(out);
  },
};
