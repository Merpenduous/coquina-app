// Port of the number half of coquina_flutter lib/domain/kotlin_compat.dart: Kotlin/JVM-exact number behaviour, so
// every number that reaches a string reads exactly as the Kotlin and Flutter apps print it. Kotlin `Long` is bigint
// here wherever the full 64-bit range matters (a rounded 1e19 prints 9223372036854775807, as Kotlin clamps).

export const LONG_MAX = 0x7fffffffffffffffn;
export const LONG_MIN = -LONG_MAX - 1n;
export const INT_MAX = 0x7fffffff;
export const INT_MIN = -0x80000000;

/** Kotlin `Double.toString()` (JDK 19+): `100.0`, `0.001`, `1.0E7`, `1.0E-4`, `4.9E-324`, `NaN`, `Infinity`. */
export function kotlinDoubleToString(d: number): string {
  if (Number.isNaN(d)) return 'NaN';
  if (!Number.isFinite(d)) return d > 0 ? 'Infinity' : '-Infinity';
  if (d === 0) return Object.is(d, -0) ? '-0.0' : '0.0';
  const sign = d < 0 ? '-' : '';
  const a = Math.abs(d);
  const parse = (exp: string): [string, number] => {
    const e = exp.indexOf('e');
    return [exp.substring(0, e).replace('.', ''), Number(exp.substring(e + 1))];
  };
  let [digits, exponent] = parse(a.toExponential());
  if (digits.length === 1) {
    // Java picks the decimal of length 1 or 2 closest to the value (Double.MIN_VALUE is 4.9E-324, not 5.0E-324).
    const two = a.toExponential(1);
    if (Number(two) === a) [digits, exponent] = parse(two);
  }
  digits = digits.replace(/0+$/, '');
  if (digits === '') digits = '0';
  if (exponent >= -3 && exponent < 7) {
    if (exponent >= 0) {
      const intPart = digits.length > exponent + 1 ? digits.substring(0, exponent + 1) : digits.padEnd(exponent + 1, '0');
      const frac = digits.length > exponent + 1 ? digits.substring(exponent + 1) : '0';
      return `${sign}${intPart}.${frac}`;
    }
    return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
  }
  const frac = digits.length > 1 ? digits.substring(1) : '0';
  return `${sign}${digits[0]}.${frac}E${exponent}`;
}

/** Kotlin `Double.toString()` for a nullable value, `"null"` for null (string templates). */
export const kotlinToString = (d: number | null | undefined): string =>
  d === null || d === undefined ? 'null' : kotlinDoubleToString(d);

/**
 * `BigDecimal.valueOf(value).setScale(scale, HALF_UP).toPlainString()`: rounds the SHORTEST decimal string, so 1.005
 * rounds to "1.01" (JS toFixed gives "1.00"). Zero never carries a sign. Throws for NaN/Infinity.
 */
export function bigDecimalHalfUp(value: number, scale: number): string {
  if (!Number.isFinite(value)) throw new RangeError('Infinite or NaN');
  if (scale < 0) throw new RangeError('scale must be >= 0');
  let s = kotlinDoubleToString(value);
  const negative = s.startsWith('-');
  if (negative) s = s.substring(1);
  let exp = 0;
  const e = s.indexOf('E');
  if (e >= 0) {
    exp = Number(s.substring(e + 1));
    s = s.substring(0, e);
  }
  const dot = s.indexOf('.');
  const curScale = (dot < 0 ? 0 : s.length - dot - 1) - exp;
  let unscaled = BigInt(s.replace('.', ''));
  if (scale >= curScale) {
    unscaled *= 10n ** BigInt(scale - curScale);
  } else {
    const divisor = 10n ** BigInt(curScale - scale);
    const q = unscaled / divisor;
    const r = unscaled % divisor;
    unscaled = r * 2n >= divisor ? q + 1n : q;
  }
  let digits = unscaled.toString();
  if (scale > 0) {
    digits = digits.padStart(scale + 1, '0');
    digits = `${digits.substring(0, digits.length - scale)}.${digits.substring(digits.length - scale)}`;
  }
  return negative && unscaled !== 0n ? `-${digits}` : digits;
}

/** `BigDecimal.stripTrailingZeros().toPlainString()` on a plain decimal: "1.50" -> "1.5", "2.00" -> "2". */
export function bigDecimalStripTrailingZeros(plain: string): string {
  if (!plain.includes('.')) return plain;
  let s = plain.replace(/0+$/, '');
  if (s.endsWith('.')) s = s.substring(0, s.length - 1);
  if (s === '-0') s = '0';
  return s;
}

export const bigDecimalHalfUpToDouble = (value: number, scale: number): number => Number(bigDecimalHalfUp(value, scale));

const bitsView = new DataView(new ArrayBuffer(8));
const doubleBits = (d: number): bigint => {
  bitsView.setFloat64(0, d);
  return bitsView.getBigInt64(0);
};

/** Kotlin `Double.toLong()`: truncates; NaN -> 0; clamps to the Long range. */
export function kotlinDoubleToLong(a: number): bigint {
  if (Number.isNaN(a)) return 0n;
  if (a >= 9223372036854775807) return LONG_MAX;
  if (a <= -9223372036854775808) return LONG_MIN;
  return BigInt(Math.trunc(a));
}

/** Kotlin `Double.toInt()`: truncates; NaN -> 0; clamps to the Int range. */
export function kotlinDoubleToInt(a: number): number {
  if (Number.isNaN(a)) return 0;
  if (a >= INT_MAX) return INT_MAX;
  if (a <= INT_MIN) return INT_MIN;
  return Math.trunc(a) | 0;
}

/** Java `Math.round(double)`: floor(x + 1/2) exactly, ties toward +infinity (-2.5 -> -2), NaN -> 0, clamped. */
export function javaMathRound(a: number): bigint {
  const bits = doubleBits(a);
  const biasedExp = Number((bits & 0x7ff0000000000000n) >> 52n);
  const shift = 53 - 2 + 1023 - biasedExp;
  if ((shift & -64) === 0) {
    let r = (bits & 0x000fffffffffffffn) | 0x0010000000000000n;
    if (bits < 0n) r = -r;
    return ((r >> BigInt(shift)) + 1n) >> 1n;
  }
  return kotlinDoubleToLong(a);
}

/** Kotlin `Double.roundToLong()`: javaMathRound, but NaN throws. */
export function kotlinRoundToLong(a: number): bigint {
  if (Number.isNaN(a)) throw new RangeError('Cannot round NaN value.');
  return javaMathRound(a);
}

/** kotlinRoundToLong as a number, for arithmetic on values well inside 2^53 (kitchen amounts). */
export const roundToLongN = (a: number): number => Number(kotlinRoundToLong(a));

/** Kotlin `Double.roundToInt()`: NaN throws; clamps to the Int range; ties toward +infinity. */
export function kotlinRoundToInt(a: number): number {
  if (Number.isNaN(a)) throw new RangeError('Cannot round NaN value.');
  if (a > INT_MAX) return INT_MAX;
  if (a < INT_MIN) return INT_MIN;
  return Number(javaMathRound(a));
}

/** Java `Character.digit(c, 10)` for one UTF-16 code unit: 0..9 for any Unicode decimal digit (Nd), else -1. */
function decimalDigit(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c < 0x80 || !isNd(c)) return -1;
  let zero = c;
  while (zero > 0 && isNd(zero - 1)) zero--;
  return (c - zero) % 10;
}

const ndRx = /^\p{Nd}$/u;
const isNd = (c: number): boolean => c < 0xd800 || c > 0xdfff ? ndRx.test(String.fromCharCode(c)) : false;

// The stdlib's toLongOrNull/toIntOrNull: accumulates negatively, so the MIN_VALUE of the range parses.
function parseDecimal(s: string, negativeLimit: bigint, positiveLimit: bigint): bigint | null {
  if (s.length === 0) return null;
  let start = 0;
  let negative = false;
  let limit = positiveLimit;
  const first = s.charCodeAt(0);
  if (first < 0x30) {
    if (s.length === 1) return null;
    start = 1;
    if (first === 0x2d) {
      negative = true;
      limit = negativeLimit;
    } else if (first !== 0x2b) {
      return null;
    }
  }
  const limitBeforeMul = limit / 10n;
  let result = 0n;
  for (let i = start; i < s.length; i++) {
    const digit = decimalDigit(s.charCodeAt(i));
    if (digit < 0) return null;
    if (result < limitBeforeMul) return null;
    result *= 10n;
    if (result < limit + BigInt(digit)) return null;
    result -= BigInt(digit);
  }
  return negative ? result : -result;
}

/** Kotlin `String.toLongOrNull()`: optional sign, then Unicode decimal digits, in the Long range; no whitespace. */
export const kotlinToLongOrNull = (s: string): bigint | null => parseDecimal(s, LONG_MIN, -LONG_MAX);

/** Kotlin `String.toIntOrNull()`. */
export function kotlinToIntOrNull(s: string): number | null {
  const v = parseDecimal(s, BigInt(INT_MIN), -BigInt(INT_MAX));
  return v === null ? null : Number(v);
}

/** Equality the way a Kotlin data class compares Doubles: NaN equals NaN, 0.0 does not equal -0.0. */
export function kotlinDoubleEquals(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a === null || a === undefined) && (b === null || b === undefined);
  }
  return Object.is(a, b);
}

/** Kotlin `coerceIn` for doubles: plain comparisons, so NaN stays NaN and -0.0 stays -0.0. */
export function coerceIn(v: number, min: number, max: number): number {
  if (min > max) throw new RangeError(`Cannot coerce value to an empty range: maximum ${max} is less than minimum ${min}.`);
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export const coerceAtLeast = (v: number, min: number): number => (v < min ? min : v);
export const coerceAtMost = (v: number, max: number): number => (v > max ? max : v);

/** Kotlin/Java Double.compareTo: -0.0 sorts before 0.0, NaN after everything (and equals itself). */
export function kotlinDoubleCompare(a: number, b: number): number {
  if (a < b) return -1;
  if (a > b) return 1;
  const ka = Number.isNaN(a) ? 2 : Object.is(a, -0) ? -1 : 0;
  const kb = Number.isNaN(b) ? 2 : Object.is(b, -0) ? -1 : 0;
  return ka === kb ? 0 : ka < kb ? -1 : 1;
}

/** Kotlin String.toDoubleOrNull: Java's Double.parseDouble on its accepted forms (decimal, exponent, NaN, Infinity, a
 * trailing f/F/d/D; hex floats are not used here), after Java's trim of characters up to U+0020. */
export function kotlinToDoubleOrNull(s: string): number | null {
  const t = s.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
  const hex = /^([+-]?)0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?[pP]([+-]?\d+)[fFdD]?$/.exec(t);
  if (hex !== null) {
    // Java's HexFloatingPointLiteral ("0x1p2" is 4.0): digits on at least one side of the point, a binary exponent.
    const [, sign, whole = '', frac = '', exp = '0'] = hex;
    if (whole === '' && frac === '') return null;
    let m = 0;
    for (const ch of whole + frac) m = m * 16 + parseInt(ch, 16);
    const v = m * 2 ** (Number(exp) - 4 * frac.length);
    return sign === '-' ? -v : v;
  }
  if (!/^[+-]?(?:NaN|Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?)$/.test(t)) return null;
  return Number(t.replace(/[fFdD]$/, ''));
}
