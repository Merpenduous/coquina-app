// Port of coquina_flutter lib/importer/charsets.dart: Java `Charset.forName(name)` + `String(bytes, charset)` for the
// charsets a recipe page or export names in practice. Lookup ignores case and knows Java's common aliases; what a
// charset cannot map becomes U+FFFD. UTF-8, UTF-16, ISO-8859-1, US-ASCII and windows-1252 are decoded here (so they
// work on every JavaScript engine); the rest go through TextDecoder where the engine has it (Node and browsers do;
// Hermes may not, and then forName answers null, as Kotlin does for a charset Java lacks).

export type JavaCharset = string;

const NAMES = new Map<string, JavaCharset>();
const add = (canonical: JavaCharset, names: readonly string[]): void => {
  for (const n of names) NAMES.set(n.toLowerCase(), canonical);
};

add('utf-8', ['UTF-8', 'UTF8', 'unicode-1-1-utf-8']);
add('iso-8859-1', ['ISO-8859-1', 'ISO8859-1', 'ISO8859_1', 'ISO_8859_1', 'ISO_8859-1', 'ISO_8859-1:1987', 'latin1', 'l1', 'iso-ir-100', 'IBM819', 'IBM-819', 'cp819', '819', 'csISOLatin1', '8859_1']);
add('us-ascii', ['US-ASCII', 'ASCII', 'iso-ir-6', 'ANSI_X3.4-1986', 'ISO_646.irv:1991', 'ANSI_X3.4-1968', 'iso646-us', 'us', 'IBM367', 'cp367', 'csASCII', 'default', '646', 'ascii7']);
add('utf-16', ['UTF-16', 'UTF_16', 'utf16', 'unicode']);
add('utf-16be', ['UTF-16BE', 'UTF_16BE', 'ISO-10646-UCS-2', 'X-UTF-16BE', 'UnicodeBigUnmarked']);
add('utf-16le', ['UTF-16LE', 'UTF_16LE', 'X-UTF-16LE', 'UnicodeLittleUnmarked']);
add('utf-32be', ['UTF-32', 'UTF_32', 'UTF32', 'UTF-32BE', 'UTF_32BE', 'X-UTF-32BE']);
add('utf-32le', ['UTF-32LE', 'UTF_32LE', 'X-UTF-32LE']);
for (const n of ['1250', '1251', '1252', '1253', '1254', '1255', '1256', '1257', '1258']) add(`windows-${n}`, [`windows-${n}`, `cp${n}`, `cp-${n}`]);
add('windows-874', ['x-windows-874', 'windows-874', 'ms874', 'ms-874']);
for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 15, 16]) add(n === 11 ? 'windows-874' : `iso-8859-${n}`, [`ISO-8859-${n}`, `ISO8859-${n}`, `ISO8859_${n}`, `ISO_8859-${n}`, `8859_${n}`]);
add('iso-8859-15', ['latin9', 'l9', 'csISOlatin9', 'IBM923', 'cp923']);
add('iso-8859-2', ['latin2', 'l2', 'csISOLatin2', 'iso-ir-101']);
add('iso-8859-9', ['latin5', 'l5', 'csISOLatin5', 'iso-ir-148']);
add('iso-8859-5', ['cyrillic', 'csISOLatinCyrillic', 'iso-ir-144']);
add('iso-8859-7', ['greek', 'greek8', 'csISOLatinGreek', 'iso-ir-126', 'ECMA-118', 'ELOT_928']);
add('iso-8859-8', ['hebrew', 'csISOLatinHebrew', 'iso-ir-138']);
add('iso-8859-6', ['arabic', 'csISOLatinArabic', 'iso-ir-127', 'ECMA-114', 'ASMO-708']);
add('shift_jis', ['Shift_JIS', 'shift-jis', 'sjis', 'ms_kanji', 'x-sjis', 'csShiftJIS']);
add('euc-jp', ['EUC-JP', 'eucjp', 'x-euc-jp', 'csEUCPkdFmtjapanese', 'euc_jp']);
add('euc-kr', ['EUC-KR', 'euckr', 'ksc5601', 'ks_c_5601-1987', 'ksc_5601', 'csEUCKR', 'euc_kr']);
add('gbk', ['GBK', 'CP936', 'windows-936', 'x-gbk', 'GB2312', 'gb2312-80', 'EUC-CN', 'euccn', 'x-EUC-CN']);

const OWN = new Set(['utf-8', 'iso-8859-1', 'us-ascii', 'utf-16', 'utf-16be', 'utf-16le', 'utf-32be', 'utf-32le', 'windows-1252']);

function engineHas(label: string): boolean {
  try {
    new TextDecoder(label);
    return true;
  } catch {
    return false;
  }
}

const WIN1252 = [
  0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0xfffd, 0x017d, 0xfffd,
  0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0xfffd, 0x017e, 0x0178,
];

export const JavaCharsets = {
  /** Java `Charset.forName(name)`, or null where Java would throw (or this engine cannot decode it). */
  forName(name: string | null | undefined): JavaCharset | null {
    if (name === null || name === undefined) return null;
    const c = NAMES.get(name.toLowerCase()) ?? null;
    if (c === null) return null;
    return OWN.has(c) || engineHas(c) ? c : null;
  },

  isUtf8: (c: JavaCharset): boolean => c === 'utf-8',

  /** Java `String(bytes, charset)`. */
  decode(bytes: Uint8Array, c: JavaCharset): string {
    switch (c) {
      case 'utf-8':
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      case 'iso-8859-1': {
        let s = '';
        for (const b of bytes) s += String.fromCharCode(b);
        return s;
      }
      case 'us-ascii': {
        let s = '';
        for (const b of bytes) s += b < 0x80 ? String.fromCharCode(b) : '�';
        return s;
      }
      case 'windows-1252': {
        let s = '';
        for (const b of bytes) s += String.fromCharCode(b >= 0x80 && b < 0xa0 ? WIN1252[b - 0x80]! : b);
        return s;
      }
      case 'utf-16':
      case 'utf-16be':
      case 'utf-16le': {
        let le = c === 'utf-16le';
        let start = 0;
        if (c === 'utf-16' && bytes.length >= 2) {
          if (bytes[0] === 0xff && bytes[1] === 0xfe) {
            le = true;
            start = 2;
          } else if (bytes[0] === 0xfe && bytes[1] === 0xff) start = 2;
        }
        let s = '';
        for (let i = start; i + 1 < bytes.length; i += 2) s += String.fromCharCode(le ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!);
        if ((bytes.length - start) % 2 === 1) s += '�';
        return s;
      }
      case 'utf-32be':
      case 'utf-32le': {
        let s = '';
        for (let i = 0; i + 3 < bytes.length; i += 4) {
          const cp =
            c === 'utf-32le'
              ? (bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24)) >>> 0
              : ((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) >>> 0;
          s += cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
        }
        if (bytes.length % 4 !== 0) s += '�';
        return s;
      }
      default:
        return new TextDecoder(c, { fatal: false }).decode(bytes);
    }
  },
};
