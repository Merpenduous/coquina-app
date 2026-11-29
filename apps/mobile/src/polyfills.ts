// Installed before anything else (index.ts imports it first). The core decodes UTF-8 with TextDecoder, which Node and
// browsers have; this fills it in only where the engine lacks it. UTF-8 only, decoded the WHATWG way (each maximal
// invalid subpart becomes one U+FFFD, or a TypeError with fatal), so results match Node. Any other label throws a
// RangeError, as a real TextDecoder does for a label it does not know; the core then uses its own decoders.
import { getRandomValues } from 'expo-crypto';

class Utf8Decoder {
  readonly encoding = 'utf-8';
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;

  constructor(label = 'utf-8', options: { fatal?: boolean; ignoreBOM?: boolean } = {}) {
    const l = String(label).trim().toLowerCase();
    if (l !== 'utf-8' && l !== 'utf8' && l !== 'unicode-1-1-utf-8') throw new RangeError(`The "${label}" encoding is not supported`);
    this.fatal = options.fatal === true;
    this.ignoreBOM = options.ignoreBOM === true;
  }

  decode(input?: ArrayBuffer | ArrayBufferView): string {
    if (input === undefined) return '';
    const b =
      input instanceof Uint8Array
        ? input
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : new Uint8Array(input);
    const out: number[] = [];
    let s = '';
    const bad = (): void => {
      if (this.fatal) throw new TypeError('The encoded data was not valid utf-8');
      out.push(0xfffd);
    };
    let i = 0;
    if (!this.ignoreBOM && b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
    while (i < b.length) {
      const c = b[i]!;
      if (c < 0x80) {
        out.push(c);
        i++;
      } else {
        let need: number;
        let cp: number;
        let lo = 0x80;
        let hi = 0xbf;
        if (c >= 0xc2 && c <= 0xdf) {
          need = 1;
          cp = c & 0x1f;
        } else if (c >= 0xe0 && c <= 0xef) {
          need = 2;
          cp = c & 0x0f;
          if (c === 0xe0) lo = 0xa0;
          if (c === 0xed) hi = 0x9f;
        } else if (c >= 0xf0 && c <= 0xf4) {
          need = 3;
          cp = c & 0x07;
          if (c === 0xf0) lo = 0x90;
          if (c === 0xf4) hi = 0x8f;
        } else {
          bad();
          i++;
          continue;
        }
        let j = i + 1;
        let ok = true;
        for (let k = 0; k < need; k++, j++) {
          const n = b[j];
          if (n === undefined || n < lo || n > hi) {
            ok = false;
            break;
          }
          cp = (cp << 6) | (n & 0x3f);
          lo = 0x80;
          hi = 0xbf;
        }
        if (!ok) {
          bad();
          i = j; // the maximal subpart is consumed; the byte that broke it starts over
          continue;
        }
        out.push(cp);
        i = j;
      }
      if (out.length >= 8192) {
        s += flush(out);
        out.length = 0;
      }
    }
    return s + flush(out);
  }
}

function flush(cps: readonly number[]): string {
  let s = '';
  for (let i = 0; i < cps.length; i += 4096) s += String.fromCodePoint(...cps.slice(i, i + 4096));
  return s;
}

const g = globalThis as { TextDecoder?: unknown };
if (typeof g.TextDecoder === 'undefined') g.TextDecoder = Utf8Decoder;

// Web Crypto's getRandomValues (the core's newId, invite codes and import staging names use it): Hermes has no
// `crypto`, so every new id threw and took the whole app down (found on the first emulator run, starting a cook
// timer). expo-crypto fills the array from the phone's secure random source.
const c = globalThis as { crypto?: { getRandomValues?: unknown } };
if (typeof c.crypto?.getRandomValues !== 'function') c.crypto = { ...(c.crypto ?? {}), getRandomValues };

export {};
