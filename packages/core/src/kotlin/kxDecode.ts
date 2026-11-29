// kotlinx.serialization decoding helpers (the KotlinJson part of coquina_flutter lib/domain/kotlin_compat.dart), shared
// by every model's `xxxFromJson`. kotlinx with ignoreUnknownKeys: a missing key takes its default; a wrong type, an
// unknown enum name or a null in a non-null field throws SerializationError.

import { KDouble } from './json';
export class SerializationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerializationError';
  }
}

export type Json = Record<string, unknown>;
export type Decoder<T> = (v: unknown, path: string) => T;

/** KotlinJson.required. */
export function req<T>(json: Json, key: string, decode: Decoder<T>): T {
  if (!(key in json)) throw new SerializationError(`Field '${key}' is required`);
  return decode(json[key], key);
}
/** KotlinJson.optional: absent -> default. */
export function opt<T>(json: Json, key: string, decode: Decoder<T>, dflt: () => T): T {
  return key in json ? decode(json[key], key) : dflt();
}
/** KotlinJson.nullable: absent or null -> null. */
export function nul<T>(json: Json, key: string, decode: Decoder<T>): T | null {
  return !(key in json) || json[key] === null ? null : decode(json[key], key);
}
export const str: Decoder<string> = (v, p) => {
  if (typeof v !== 'string') throw new SerializationError(`${p}: expected a string`);
  return v;
};
export const bool: Decoder<boolean> = (v, p) => {
  if (typeof v !== 'boolean') throw new SerializationError(`${p}: expected a boolean`);
  return v;
};
export const dbl: Decoder<number> = (v, p) => {
  if (v instanceof KDouble) return v.value; // a model's own toJson output, read straight back
  if (typeof v !== 'number') throw new SerializationError(`${p}: expected a number`);
  return v;
};
export const int: Decoder<number> = (v, p) => {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new SerializationError(`${p}: expected an integer`);
  return v;
};
export const list =
  <T>(item: Decoder<T>): Decoder<T[]> =>
  (v, p) => {
    if (!Array.isArray(v)) throw new SerializationError(`${p}: expected an array`);
    return v.map((x, i) => item(x, `${p}[${i}]`));
  };
export const enumOf =
  <T extends string>(ok: (s: string) => boolean): Decoder<T> =>
  (v, p) => {
    const s = str(v, p);
    if (!ok(s)) throw new SerializationError(`${p}: unknown name ${s}`);
    return s as T;
  };
export const obj: Decoder<Json> = (v, p) => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SerializationError(`${p}: expected an object`);
  return v as Json;
};
/** Kotlin Long: an integer, or a quoted one ("4"). */
export const long: Decoder<number> = (v, p) => {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^-?[0-9]+$/.test(v)) {
    const n = Number(v);
    if (Number.isSafeInteger(n)) return n;
  }
  throw new SerializationError(`${p}: expected an integer`);
};
/** Kotlin Int: a Long that fits 32 bits. */
export const int32: Decoder<number> = (v, p) => {
  const n = long(v, p);
  if (n !== (n | 0)) throw new SerializationError(`${p}: expected a 32-bit integer`);
  return n;
};
/** Kotlin Boolean: true/false, or a quoted one in any ASCII case. */
export const boolLike: Decoder<boolean> = (v, p) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (/^[Tt][Rr][Uu][Ee]$/.test(v)) return true;
    if (/^[Ff][Aa][Ll][Ss][Ee]$/.test(v)) return false;
  }
  throw new SerializationError(`${p}: expected a boolean`);
};
/** A Kotlin `Map<String, V>`: a JSON object whose values all decode. */
export const mapOf =
  <T>(value: Decoder<T>): Decoder<Record<string, T>> =>
  (v, p) => {
    const j = obj(v, p);
    const out: Record<string, T> = {};
    for (const k of Object.keys(j)) out[k] = value(j[k], `${p}.${k}`);
    return out;
  };
