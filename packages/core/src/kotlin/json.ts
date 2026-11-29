// kotlinx-serialization-json text, as the Kotlin app writes and reads it (coquina_flutter lib/domain/kotlin_compat.dart
// kotlinJsonEncode, and lib/domain/tidy/organize.dart AiJson for reading AI answers).
import { kotlinDoubleToString } from './numbers';

/** A Kotlin Double inside a value given to kotlinJsonEncode: JS numbers are written as Kotlin Ints/Longs ("3"), a
 * KDouble as a Double ("3.0", "1.0E7"). */
export class KDouble {
  constructor(readonly value: number) {}
}

/** JSON text exactly as kotlinx writes it: no spaces, keys in insertion order, strings escaped like kotlinx (only `"`,
 * `\` and U+0000..U+001F; `/`, U+007F, U+2028 and lone surrogates stay raw). Throws for NaN/Infinity. */
export function kotlinJsonEncode(value: unknown): string {
  const out: string[] = [];
  write(out, value);
  return out.join('');
}

function write(out: string[], v: unknown): void {
  if (v === null || v === undefined) out.push('null');
  else if (typeof v === 'boolean') out.push(v ? 'true' : 'false');
  else if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error(`${v} is not a Kotlin Int/Long; wrap a Double in KDouble`);
    out.push(String(v));
  } else if (typeof v === 'bigint') out.push(String(v));
  else if (v instanceof KDouble) {
    if (!Number.isFinite(v.value)) throw new Error('NaN and Infinity are not JSON');
    out.push(kotlinDoubleToString(v.value));
  } else if (typeof v === 'string') writeString(out, v);
  else if (Array.isArray(v)) {
    out.push('[');
    v.forEach((e, i) => {
      if (i > 0) out.push(',');
      write(out, e);
    });
    out.push(']');
  } else if (v instanceof Map) {
    writeEntries(out, [...(v as Map<unknown, unknown>).entries()]);
  } else if (typeof v === 'object') {
    writeEntries(out, Object.entries(v as Record<string, unknown>));
  } else throw new Error(`not a JSON value: ${String(v)}`);
}

function writeEntries(out: string[], entries: [unknown, unknown][]): void {
  out.push('{');
  entries.forEach(([k, val], i) => {
    if (typeof k !== 'string') throw new Error('JSON object keys must be strings');
    if (i > 0) out.push(',');
    writeString(out, k);
    out.push(':');
    write(out, val);
  });
  out.push('}');
}

function writeString(out: string[], s: string): void {
  let r = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    switch (c) {
      case 0x22: r += '\\"'; break;
      case 0x5c: r += '\\\\'; break;
      case 0x0a: r += '\\n'; break;
      case 0x0d: r += '\\r'; break;
      case 0x09: r += '\\t'; break;
      case 0x08: r += '\\b'; break;
      case 0x0c: r += '\\f'; break;
      default:
        r += c < 0x20 ? `\\u${c.toString(16).padStart(4, '0')}` : s[i];
    }
  }
  out.push(`${r}"`);
}
