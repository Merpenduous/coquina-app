// The value half of coquina_flutter lib/services/sync/firestore_field_sync.dart (Kotlin FirestoreFieldSync.kt):
// Firestore document data <-> StampedDoc, and which collections carry the delta-sync `_m` stamp. The Firestore calls
// themselves are the app's (React Native Firebase).
//
// Document layout: the fields themselves, plus `_ts: {field: epochMillis}`. Deletes are `isDeleted: true` with their
// own `_ts` entry.
//
// Numbers: a JavaScript number cannot say Long or Double, and React Native Firebase (like the web SDK) stores an
// integral number as int64 and any other as a double. So a Double whose value is integral (a pantry fraction 1.0, an
// amount 2.0) is written as int64 here where Kotlin and Flutter write a double. Every reader decodes it into the
// model's Double field and re-encodes it (SyncMappers.normalize), so 1 and 1.0 mean the same document; the rules only
// ever require `is int` of fields that are integers. Reading, a number becomes a Long element when integral and a
// Double otherwise, and normalize gives each field its model type again.
import { SyncCollections } from '../data/syncOutboxWriter';
import { kx, type JsonElement } from '../kotlin/jsonElement';
import { FieldMerge, type StampedDoc } from './fieldMerge';

/** Delta sync: the top-level field holding the server time of a document's last sync write. */
export const MODIFIED_FIELD = '_m';

/** Only the per-person and family sync collections carry `_m`; group and meal-train rules list the keys a write may
 * touch, so those are never stamped. */
export const stampsModified = (collectionPath: string): boolean =>
  SyncCollections.fromPath(collectionPath) !== null || /^families\/[^/]+\/pantry$/.test(collectionPath); // family pantry, 2026-12-01

/** A Firestore Timestamp as the SDKs hand it over. */
export interface TimestampLike {
  readonly seconds: number;
  readonly nanoseconds: number;
}

const isTimestamp = (v: unknown): v is TimestampLike =>
  typeof v === 'object' && v !== null && typeof (v as TimestampLike).seconds === 'number' && typeof (v as TimestampLike).nanoseconds === 'number';

/** `_m` as microseconds since the epoch; null when missing or not a timestamp (an old writer never sets it). */
export function modifiedMicrosOf(v: unknown): number | null {
  if (isTimestamp(v)) return v.seconds * 1_000_000 + Math.floor(v.nanoseconds / 1000);
  if (v instanceof Date) return v.getTime() * 1000;
  return null;
}

/** Kotlin `Double.toLong()`: NaN -> 0, saturating, else truncation (a double stamp is truncated toward zero). */
const toLong = (d: number): number => (Number.isNaN(d) ? 0 : Math.trunc(Math.max(Math.min(d, Number.MAX_SAFE_INTEGER), Number.MIN_SAFE_INTEGER)));

/** Kotlin `toJson`: a Firestore value -> JSON element. Timestamp -> epoch millis; lists and maps recurse; anything else
 * (GeoPoint, references, Blob) by its text. */
export function firestoreValueToJson(v: unknown): JsonElement {
  if (v === null || v === undefined) return kx.NULL;
  if (typeof v === 'string') return kx.str(v);
  if (typeof v === 'boolean') return kx.bool(v);
  if (typeof v === 'number') return Number.isInteger(v) && !Object.is(v, -0) ? kx.long(v) : kx.double(v);
  if (typeof v === 'bigint') return kx.long(v);
  if (isTimestamp(v)) return kx.long(v.seconds * 1000 + Math.floor(v.nanoseconds / 1_000_000));
  if (v instanceof Date) return kx.long(v.getTime());
  if (Array.isArray(v)) return kx.arr(v.map(firestoreValueToJson));
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return kx.obj(new Map(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, firestoreValueToJson(x)])));
  }
  return kx.str(String(v));
}

/** Kotlin `toFirestoreValue`: string, then boolean, then a number (int64 when integral), lists and maps recurse. A Long
 * past 2^53 is sent as the nearest number (Firestore's JS SDKs cannot send more). */
export function jsonToFirestoreValue(e: JsonElement): unknown {
  const plain = kx.toPlain(e);
  const fix = (x: unknown): unknown => {
    if (typeof x === 'bigint') return Number(x);
    if (Array.isArray(x)) return x.map(fix);
    if (typeof x === 'object' && x !== null) return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, fix(y)]));
    return x;
  };
  return fix(plain);
}

/** Firestore document data -> fields + `_ts`. Missing `_ts` entries count as time 0; `_ts` keys without a field are
 * dropped; `_m` is never a field. */
export function fromFirestore(data: Readonly<Record<string, unknown>>): StampedDoc {
  const rawTs = data[FieldMerge.tsField];
  const ts = new Map<string, number>();
  if (typeof rawTs === 'object' && rawTs !== null && !Array.isArray(rawTs)) {
    for (const [k, v] of Object.entries(rawTs as Record<string, unknown>)) {
      if (typeof v === 'number') ts.set(k, Number.isInteger(v) ? v : toLong(v));
      else if (typeof v === 'bigint') ts.set(k, Number(v));
    }
  }
  const fields = new Map<string, JsonElement>();
  for (const [k, v] of Object.entries(data)) if (k !== FieldMerge.tsField && k !== MODIFIED_FIELD) fields.set(k, firestoreValueToJson(v));
  return { fields, ts: new Map([...ts].filter(([k]) => fields.has(k))) };
}

/** Fields + `_ts` map, for `set(..., { merge: true })` (which merges the nested `_ts` map key by key). */
export function toFirestore(doc: StampedDoc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of doc.fields) out[k] = jsonToFirestoreValue(v);
  const ts: Record<string, number> = {};
  for (const k of doc.fields.keys()) ts[k] = doc.ts.get(k) ?? 0;
  out[FieldMerge.tsField] = ts;
  return out;
}

/** Kotlin NON_TRANSIENT: Firestore codes a retry can't fix; and the ones that mean "try later". */
export const NON_TRANSIENT_CODES: ReadonlySet<string> = new Set(['permission-denied', 'invalid-argument', 'failed-precondition', 'not-found']);
export const TRANSIENT_CODES: ReadonlySet<string> = new Set(['unavailable', 'deadline-exceeded', 'aborted', 'resource-exhausted']);

/** `firestore/permission-denied` (React Native Firebase) or `permission-denied`: the bare code, or null. */
export function firestoreCodeOf(e: unknown): string | null {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code.replace(/^firestore\//, '') : null;
}
