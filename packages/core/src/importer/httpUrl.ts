// Port of coquina_flutter lib/importer/http_url.dart: the parts of OkHttp 5.5.1's `HttpUrl` the importer uses
// (`toHttpUrlOrNull()`, `resolve(link)`, `toString()`, `scheme`, `host`, `port`). The importer compares and stores these
// strings (a recipe's sourceUrl, its photo URL), so the canonical form matters: lower-case host, IDN to punycode, IPv6
// shortened, default port dropped, an empty path made "/", dot segments resolved, and OkHttp's own percent-encoding.
//
// Accepted difference (as in Dart): a non-ASCII host is mapped with NFKC and Unicode lower case instead of the full
// UTS #46 table, then punycoded and checked the same way. Exotic code points the table disallows may differ.
import { kotlinLowercase } from '../kotlin/strings';
import { kotlinToIntOrNull } from '../kotlin/numbers';

class UrlError extends Error {}

const USERNAME_ENCODE_SET = ' "\':;<=>@[]^`{}|/\\?#';
const PASSWORD_ENCODE_SET = ' "\':;<=>@[]^`{}|/\\?#';
const PATH_SEGMENT_ENCODE_SET = ' "<>^`{}|/\\?#';
const QUERY_ENCODE_SET = ' "\'<>#';
const FRAGMENT_ENCODE_SET = '';

export class HttpUrl {
  private readonly url: string;

  private constructor(
    /** "http" or "https". */
    readonly scheme: string,
    private readonly encodedUsername: string,
    private readonly encodedPassword: string,
    /** The canonical host: lower case, punycode, an IPv6 address without brackets. */
    readonly host: string,
    readonly port: number,
    private readonly pathSegments: readonly string[],
    readonly encodedQuery: string | null,
    readonly encodedFragment: string | null,
  ) {
    this.url = HttpUrl.render(scheme, encodedUsername, encodedPassword, host, port, pathSegments, encodedQuery, encodedFragment);
  }

  /** @internal */
  static make(scheme: string, user: string, pass: string, host: string, port: number, path: readonly string[], query: string | null, fragment: string | null): HttpUrl {
    return new HttpUrl(scheme, user, pass, host, port, [...path], query, fragment);
  }

  /** @internal */
  get parts(): { user: string; pass: string; path: readonly string[] } {
    return { user: this.encodedUsername, pass: this.encodedPassword, path: this.pathSegments };
  }

  /** Kotlin `String.toHttpUrlOrNull()`. */
  static parse(input: string): HttpUrl | null {
    try {
      return new Builder().parse(null, input).build();
    } catch (e) {
      if (e instanceof UrlError) return null;
      throw e;
    }
  }

  /** OkHttp `HttpUrl.resolve(link)`: link against this URL, or null when it is not a usable http(s) URL. */
  resolve(link: string): HttpUrl | null {
    try {
      return new Builder().parse(this, link).build();
    } catch (e) {
      if (e instanceof UrlError) return null;
      throw e;
    }
  }

  get encodedPath(): string {
    return `/${this.pathSegments.join('/')}`;
  }

  static defaultPort(scheme: string): number {
    return scheme === 'http' ? 80 : scheme === 'https' ? 443 : -1;
  }

  toString(): string {
    return this.url;
  }

  equals(other: HttpUrl): boolean {
    return other.url === this.url;
  }

  private static render(scheme: string, user: string, pass: string, host: string, port: number, path: readonly string[], query: string | null, fragment: string | null): string {
    let b = `${scheme}://`;
    if (user !== '' || pass !== '') {
      b += user;
      if (pass !== '') b += `:${pass}`;
      b += '@';
    }
    b += host.includes(':') ? `[${host}]` : host;
    if (port !== HttpUrl.defaultPort(scheme)) b += `:${port}`;
    for (const s of path) b += `/${s}`;
    if (query !== null) b += `?${query}`;
    if (fragment !== null) b += `#${fragment}`;
    return b;
  }
}

class Builder {
  scheme: string | null = null;
  encodedUsername = '';
  encodedPassword = '';
  host: string | null = null;
  port = -1;
  encodedPathSegments: string[] = [''];
  encodedQuery: string | null = null;
  encodedFragment: string | null = null;

  build(): HttpUrl {
    if (this.scheme === null) throw new UrlError('scheme == null');
    if (this.host === null) throw new UrlError('host == null');
    return HttpUrl.make(this.scheme, this.encodedUsername, this.encodedPassword, this.host, this.port !== -1 ? this.port : HttpUrl.defaultPort(this.scheme), this.encodedPathSegments, this.encodedQuery, this.encodedFragment);
  }

  parse(base: HttpUrl | null, input: string): Builder {
    let pos = indexOfFirstNonAsciiWhitespace(input, 0, input.length);
    const limit = indexOfLastNonAsciiWhitespace(input, pos, input.length);

    // Scheme.
    const schemeDelimiter = schemeDelimiterOffset(input, pos, limit);
    if (schemeDelimiter !== -1) {
      if (startsWithAsciiIgnoreCase(input, 'https:', pos)) {
        this.scheme = 'https';
        pos += 'https:'.length;
      } else if (startsWithAsciiIgnoreCase(input, 'http:', pos)) {
        this.scheme = 'http';
        pos += 'http:'.length;
      } else {
        throw new UrlError("Expected URL scheme 'http' or 'https'");
      }
    } else if (base !== null) {
      this.scheme = base.scheme;
    } else {
      throw new UrlError("Expected URL scheme 'http' or 'https' but no scheme was found");
    }

    // Authority.
    let hasUsername = false;
    let hasPassword = false;
    const slashes = slashCount(input, pos, limit);
    if (slashes >= 2 || base === null || base.scheme !== this.scheme) {
      pos += slashes;
      for (;;) {
        const componentDelimiter = delimiterOffset(input, '@/\\?#', pos, limit);
        const c = componentDelimiter !== limit ? input.charCodeAt(componentDelimiter) : -1;
        if (c === 0x40) {
          // '@': user info precedes.
          if (!hasPassword) {
            const passwordColon = delimiterOffset(input, ':', pos, componentDelimiter);
            const canonicalUsername = canonicalize(input, pos, passwordColon, USERNAME_ENCODE_SET, { alreadyEncoded: true });
            this.encodedUsername = hasUsername ? `${this.encodedUsername}%40${canonicalUsername}` : canonicalUsername;
            if (passwordColon !== componentDelimiter) {
              hasPassword = true;
              this.encodedPassword = canonicalize(input, passwordColon + 1, componentDelimiter, PASSWORD_ENCODE_SET, { alreadyEncoded: true });
            }
            hasUsername = true;
          } else {
            this.encodedPassword = `${this.encodedPassword}%40${canonicalize(input, pos, componentDelimiter, PASSWORD_ENCODE_SET, { alreadyEncoded: true })}`;
          }
          pos = componentDelimiter + 1;
        } else {
          // Host info precedes.
          const portColon = portColonOffset(input, pos, componentDelimiter);
          if (portColon + 1 < componentDelimiter) {
            this.host = toCanonicalHost(percentDecode(input, pos, portColon));
            this.port = parsePort(input, portColon + 1, componentDelimiter);
            if (this.port === -1) throw new UrlError('Invalid URL port');
          } else {
            this.host = toCanonicalHost(percentDecode(input, pos, portColon));
            this.port = HttpUrl.defaultPort(this.scheme!);
          }
          if (this.host === null) throw new UrlError('Invalid URL host');
          pos = componentDelimiter;
          break;
        }
      }
    } else {
      // A relative link: copy the authority, and maybe the path and query.
      const parts = base.parts;
      this.encodedUsername = parts.user;
      this.encodedPassword = parts.pass;
      this.host = base.host;
      this.port = base.port;
      this.encodedPathSegments = [...parts.path];
      if (pos === limit || input.charCodeAt(pos) === 0x23) this.encodedQuery = base.encodedQuery;
    }

    // Resolve the relative path.
    const pathDelimiter = delimiterOffset(input, '?#', pos, limit);
    this.resolvePath(input, pos, pathDelimiter);
    pos = pathDelimiter;

    // Query.
    if (pos < limit && input.charCodeAt(pos) === 0x3f) {
      const queryDelimiter = delimiterOffset(input, '#', pos, limit);
      this.encodedQuery = canonicalize(input, pos + 1, queryDelimiter, QUERY_ENCODE_SET, { alreadyEncoded: true, plusIsSpace: true });
      pos = queryDelimiter;
    }

    // Fragment.
    if (pos < limit && input.charCodeAt(pos) === 0x23) {
      this.encodedFragment = canonicalize(input, pos + 1, limit, FRAGMENT_ENCODE_SET, { alreadyEncoded: true, unicodeAllowed: true });
    }
    return this;
  }

  private resolvePath(input: string, startPos: number, limit: number): void {
    let pos = startPos;
    if (pos === limit) return; // Empty path: keep the base path as-is.
    const c = input.charCodeAt(pos);
    if (c === 0x2f || c === 0x5c) {
      this.encodedPathSegments = [''];
      pos++;
    } else {
      this.encodedPathSegments[this.encodedPathSegments.length - 1] = '';
    }
    let i = pos;
    while (i < limit) {
      const segmentEnd = delimiterOffset(input, '/\\', i, limit);
      const trailingSlash = segmentEnd < limit;
      this.push(input, i, segmentEnd, trailingSlash);
      i = segmentEnd;
      if (trailingSlash) i++;
    }
  }

  private push(input: string, pos: number, limit: number, addTrailingSlash: boolean): void {
    const segment = canonicalize(input, pos, limit, PATH_SEGMENT_ENCODE_SET, { alreadyEncoded: true });
    const lower = segment.toLowerCase();
    if (segment === '.' || lower === '%2e') return;
    if (segment === '..' || lower === '%2e.' || lower === '.%2e' || lower === '%2e%2e') {
      this.pop();
      return;
    }
    if (this.encodedPathSegments[this.encodedPathSegments.length - 1] === '') this.encodedPathSegments[this.encodedPathSegments.length - 1] = segment;
    else this.encodedPathSegments.push(segment);
    if (addTrailingSlash) this.encodedPathSegments.push('');
  }

  private pop(): void {
    const removed = this.encodedPathSegments.pop()!;
    if (removed === '' && this.encodedPathSegments.length > 0) this.encodedPathSegments[this.encodedPathSegments.length - 1] = '';
    else this.encodedPathSegments.push('');
  }
}

const isAsciiWs = (c: number): boolean => c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;

function indexOfFirstNonAsciiWhitespace(s: string, start: number, end: number): number {
  for (let i = start; i < end; i++) if (!isAsciiWs(s.charCodeAt(i))) return i;
  return end;
}

function indexOfLastNonAsciiWhitespace(s: string, start: number, end: number): number {
  for (let i = end - 1; i >= start; i--) if (!isAsciiWs(s.charCodeAt(i))) return i + 1;
  return start;
}

function schemeDelimiterOffset(input: string, pos: number, limit: number): number {
  if (limit - pos < 2) return -1;
  const c0 = input.charCodeAt(pos);
  if ((c0 < 0x61 || c0 > 0x7a) && (c0 < 0x41 || c0 > 0x5a)) return -1;
  for (let i = pos + 1; i < limit; i++) {
    const c = input.charCodeAt(i);
    if ((c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) continue;
    return c === 0x3a ? i : -1;
  }
  return -1;
}

function slashCount(s: string, pos: number, limit: number): number {
  let count = 0;
  for (let p = pos; p < limit; p++) {
    const c = s.charCodeAt(p);
    if (c === 0x5c || c === 0x2f) count++;
    else break;
  }
  return count;
}

function delimiterOffset(s: string, delimiters: string, start: number, end: number): number {
  for (let i = start; i < end; i++) if (delimiters.includes(s[i]!)) return i;
  return end;
}

function portColonOffset(input: string, pos: number, limit: number): number {
  let i = pos;
  while (i < limit) {
    const c = input.charCodeAt(i);
    if (c === 0x5b) {
      while (++i < limit) if (input.charCodeAt(i) === 0x5d) break;
    } else if (c === 0x3a) {
      return i;
    }
    i++;
  }
  return limit;
}

function parsePort(input: string, pos: number, limit: number): number {
  const i = kotlinToIntOrNull(canonicalize(input, pos, limit, ''));
  return i !== null && i >= 1 && i <= 65535 ? i : -1;
}

function codePointAt(s: string, i: number): number {
  const c = s.charCodeAt(i);
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
    const d = s.charCodeAt(i + 1);
    if (d >= 0xdc00 && d <= 0xdfff) return 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
  }
  return c;
}

const HEX = '0123456789ABCDEF';

function hexValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
  return -1;
}

const isPercentEncoded = (s: string, pos: number, limit: number): boolean =>
  pos + 2 < limit && s.charCodeAt(pos) === 0x25 && hexValue(s.charCodeAt(pos + 1)) !== -1 && hexValue(s.charCodeAt(pos + 2)) !== -1;

const encoder = new TextEncoder();

/** okio writeUtf8CodePoint: a lone surrogate becomes '?'. */
function utf8Of(cp: number): Uint8Array {
  if (cp >= 0xd800 && cp <= 0xdfff) return Uint8Array.of(0x3f);
  return encoder.encode(String.fromCodePoint(cp));
}

/** OkHttp `String.canonicalize`. */
function canonicalize(
  input: string,
  pos: number,
  limit: number,
  encodeSet: string,
  o: { alreadyEncoded?: boolean; strict?: boolean; plusIsSpace?: boolean; unicodeAllowed?: boolean } = {},
): string {
  const alreadyEncoded = o.alreadyEncoded ?? false;
  const strict = o.strict ?? false;
  const plusIsSpace = o.plusIsSpace ?? false;
  const unicodeAllowed = o.unicodeAllowed ?? false;
  const needsEncoding = (cp: number, i: number): boolean =>
    cp < 0x20 ||
    cp === 0x7f ||
    (cp >= 0x80 && !unicodeAllowed) ||
    (cp < 0x10000 && encodeSet.includes(String.fromCharCode(cp))) ||
    (cp === 0x25 && (!alreadyEncoded || (strict && !isPercentEncoded(input, i, limit)))) ||
    (cp === 0x2b && plusIsSpace);
  let i = pos;
  while (i < limit) {
    const cp = codePointAt(input, i);
    if (needsEncoding(cp, i) || (cp >= 0xd800 && cp <= 0xdfff)) {
      // Slow path.
      let out = input.substring(pos, i);
      let j = i;
      while (j < limit) {
        const c = codePointAt(input, j);
        if (alreadyEncoded && (c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d)) {
          // Skip this character.
        } else if (c === 0x2b && plusIsSpace) {
          out += alreadyEncoded ? '+' : '%2B';
        } else if (needsEncoding(c, j)) {
          for (const b of utf8Of(c)) out += `%${HEX[(b >> 4) & 0xf]}${HEX[b & 0xf]}`;
        } else if (c >= 0xd800 && c <= 0xdfff) {
          out += '?'; // okio writes '?' for a lone surrogate
        } else {
          out += String.fromCodePoint(c);
        }
        j += c > 0xffff ? 2 : 1;
      }
      return out;
    }
    i += cp > 0xffff ? 2 : 1;
  }
  return input.substring(pos, limit);
}

const utf8Lenient = new TextDecoder('utf-8', { fatal: false });

/** OkHttp `String.percentDecode`: %XX becomes the byte, then the bytes are read as UTF-8 (bad sequences U+FFFD). */
function percentDecode(s: string, pos: number, limit: number): string {
  if (!s.substring(pos, limit).includes('%')) return s.substring(pos, limit);
  const bytes: number[] = [];
  let i = pos;
  while (i < limit) {
    const c = codePointAt(s, i);
    if (c === 0x25 && i + 2 < limit) {
      const d1 = hexValue(s.charCodeAt(i + 1));
      const d2 = hexValue(s.charCodeAt(i + 2));
      if (d1 !== -1 && d2 !== -1) {
        bytes.push((d1 << 4) + d2);
        i += 3;
        continue;
      }
    }
    bytes.push(...utf8Of(c));
    i += c > 0xffff ? 2 : 1;
  }
  return utf8Lenient.decode(Uint8Array.from(bytes));
}

/** OkHttp `String.toCanonicalHost`. */
function toCanonicalHost(host: string): string | null {
  if (host.includes(':')) {
    const address = host.startsWith('[') && host.endsWith(']') ? decodeIpv6(host, 1, host.length - 1) : decodeIpv6(host, 0, host.length);
    if (address === null) return null;
    // An IPv4-mapped IPv6 address becomes the IPv4 address.
    let mapped = true;
    for (let i = 0; i < 10; i++) if (address[i] !== 0) mapped = false;
    if (mapped && address[10] === 0xff && address[11] === 0xff) return address.slice(12).join('.');
    return inet6AddressToAscii(address);
  }
  const result = idnToAscii(host);
  if (result === null || result === '') return null;
  if (containsInvalidHostnameAsciiCodes(result)) return null;
  if (containsInvalidLabelLengths(result)) return null;
  return result;
}

function containsInvalidHostnameAsciiCodes(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c >= 0x7f) return true;
    if (' #%/:?@[\\]'.includes(s[i]!)) return true;
  }
  return false;
}

function containsInvalidLabelLengths(s: string): boolean {
  if (s.length === 0 || s.length > 253) return true;
  let labelStart = 0;
  for (;;) {
    const dot = s.indexOf('.', labelStart);
    const labelLength = dot === -1 ? s.length - labelStart : dot - labelStart;
    if (labelLength < 1 || labelLength > 63) return true;
    if (dot === -1) break;
    if (dot === s.length - 1) break; // A trailing '.' is allowed.
    labelStart = dot + 1;
  }
  return false;
}

/** OkHttp `idnToAscii` (see the header for how the UTS #46 mapping is approximated). */
function idnToAscii(host: string): string | null {
  let mapped = '';
  let ascii = true;
  for (let i = 0; i < host.length; i++) if (host.charCodeAt(i) >= 0x80) ascii = false;
  if (ascii) {
    for (let i = 0; i < host.length; i++) {
      const c = host.charCodeAt(i);
      mapped += String.fromCharCode(c >= 0x41 && c <= 0x5a ? c + 0x20 : c);
    }
  } else {
    // Ideographic and fullwidth full stops are dots.
    mapped = kotlinLowercase(host.replace(/[。．｡]/g, '.').normalize('NFKC'));
  }
  const normalized = mapped.normalize('NFC');
  const decoded = Punycode.decode(normalized);
  if (decoded === null) return null;
  if (decoded !== decoded.normalize('NFC')) return null;
  return Punycode.encode(decoded);
}

function decodeIpv6(input: string, pos: number, limit: number): number[] | null {
  const address = new Array<number>(16).fill(0);
  let b = 0;
  let compress = -1;
  let groupOffset = -1;
  let i = pos;
  while (i < limit) {
    if (b === address.length) return null;
    if (i + 2 <= limit && input.startsWith('::', i)) {
      if (compress !== -1) return null;
      i += 2;
      b += 2;
      compress = b;
      if (i === limit) break;
    } else if (b !== 0) {
      if (input.startsWith(':', i)) i++;
      else if (input.startsWith('.', i)) {
        if (!decodeIpv4Suffix(input, groupOffset, limit, address, b - 2)) return null;
        b += 2;
        break;
      } else return null;
    }
    let value = 0;
    groupOffset = i;
    while (i < limit) {
      const hexDigit = hexValue(input.charCodeAt(i));
      if (hexDigit === -1) break;
      value = (value << 4) + hexDigit;
      i++;
    }
    const groupLength = i - groupOffset;
    if (groupLength === 0 || groupLength > 4) return null;
    address[b++] = (value >> 8) & 0xff;
    address[b++] = value & 0xff;
  }
  if (b !== address.length) {
    if (compress === -1) return null;
    const moved = address.slice(compress, b);
    for (let k = 0; k < moved.length; k++) address[address.length - (b - compress) + k] = moved[k]!;
    for (let k = compress; k < compress + (address.length - b); k++) address[k] = 0;
  }
  return address;
}

function decodeIpv4Suffix(input: string, pos: number, limit: number, address: number[], addressOffset: number): boolean {
  let b = addressOffset;
  let i = pos;
  while (i < limit) {
    if (b === address.length) return false;
    if (b !== addressOffset) {
      if (input.charCodeAt(i) !== 0x2e) return false;
      i++;
    }
    let value = 0;
    const groupOffset = i;
    while (i < limit) {
      const c = input.charCodeAt(i);
      if (c < 0x30 || c > 0x39) break;
      if (value === 0 && groupOffset !== i) return false;
      value = value * 10 + c - 0x30;
      if (value > 255) return false;
      i++;
    }
    if (i - groupOffset === 0) return false;
    address[b++] = value;
  }
  return b === addressOffset + 4;
}

function inet6AddressToAscii(address: readonly number[]): string {
  let longestRunOffset = -1;
  let longestRunLength = 0;
  let i = 0;
  while (i < address.length) {
    const currentRunOffset = i;
    while (i < 16 && address[i] === 0 && address[i + 1] === 0) i += 2;
    const currentRunLength = i - currentRunOffset;
    if (currentRunLength > longestRunLength && currentRunLength >= 4) {
      longestRunOffset = currentRunOffset;
      longestRunLength = currentRunLength;
    }
    i += 2;
  }
  let result = '';
  i = 0;
  while (i < address.length) {
    if (i === longestRunOffset) {
      result += ':';
      i += longestRunLength;
      if (i === 16) result += ':';
    } else {
      if (i > 0) result += ':';
      result += (((address[i]! << 8) | address[i + 1]!) >>> 0).toString(16);
      i += 2;
    }
  }
  return result;
}

/** OkHttp's Punycode (RFC 3492), label by label; "xn--" labels are decoded, non-ASCII labels encoded. */
const Punycode = {
  BASE: 36,
  T_MIN: 1,
  T_MAX: 26,
  SKEW: 38,
  DAMP: 700,
  INITIAL_BIAS: 72,
  INITIAL_N: 0x80,

  encode(s: string): string | null {
    const out: string[] = [];
    for (const label of s.split('.')) {
      if ([...label].some((ch) => ch.charCodeAt(0) >= 0x80)) {
        const enc = Punycode.encodeLabel(label);
        if (enc === null) return null;
        out.push(`xn--${enc}`);
      } else out.push(label);
    }
    return out.join('.');
  },

  decode(s: string): string | null {
    const out: string[] = [];
    for (const label of s.split('.')) {
      if (startsWithAsciiIgnoreCase(label, 'xn--', 0)) {
        const dec = Punycode.decodeLabel(label.substring(4));
        if (dec === null) return null;
        out.push(dec);
      } else out.push(label);
    }
    return out.join('.');
  },

  adapt(delta: number, numPoints: number, first: boolean): number {
    let d = first ? Math.trunc(delta / Punycode.DAMP) : Math.trunc(delta / 2);
    d += Math.trunc(d / numPoints);
    let k = 0;
    while (d > Math.trunc(((Punycode.BASE - Punycode.T_MIN) * Punycode.T_MAX) / 2)) {
      d = Math.trunc(d / (Punycode.BASE - Punycode.T_MIN));
      k += Punycode.BASE;
    }
    return k + Math.trunc(((Punycode.BASE - Punycode.T_MIN + 1) * d) / (d + Punycode.SKEW));
  },

  digit: (d: number): string => String.fromCharCode(d < 26 ? d + 0x61 : d - 26 + 0x30),

  encodeLabel(label: string): string | null {
    const cps = [...label].map((ch) => ch.codePointAt(0)!);
    let out = '';
    let b = 0;
    for (const c of cps) {
      if (c < 0x80) {
        out += String.fromCharCode(c);
        b++;
      }
    }
    if (b > 0) out += '-';
    let n = Punycode.INITIAL_N;
    let delta = 0;
    let bias = Punycode.INITIAL_BIAS;
    let h = b;
    while (h < cps.length) {
      let m = 0x7fffffff;
      for (const c of cps) if (c >= n && c < m) m = c;
      delta += (m - n) * (h + 1);
      n = m;
      for (const c of cps) {
        if (c < n) delta++;
        if (c === n) {
          let q = delta;
          for (let k = Punycode.BASE; ; k += Punycode.BASE) {
            const t = k <= bias ? Punycode.T_MIN : k >= bias + Punycode.T_MAX ? Punycode.T_MAX : k - bias;
            if (q < t) break;
            out += Punycode.digit(t + ((q - t) % (Punycode.BASE - t)));
            q = Math.trunc((q - t) / (Punycode.BASE - t));
          }
          out += Punycode.digit(q);
          bias = Punycode.adapt(delta, h + 1, h === b);
          delta = 0;
          h++;
        }
      }
      delta++;
      n++;
    }
    return out;
  },

  decodeLabel(input: string): string | null {
    const lastDelimiter = input.lastIndexOf('-');
    const output: number[] = [];
    let pos: number;
    if (lastDelimiter >= 0) {
      for (let i = 0; i < lastDelimiter; i++) {
        const c = input.charCodeAt(i);
        if (c >= 0x80) return null;
        output.push(c);
      }
      pos = lastDelimiter + 1;
    } else pos = 0;
    let n = Punycode.INITIAL_N;
    let i = 0;
    let bias = Punycode.INITIAL_BIAS;
    while (pos < input.length) {
      const oldI = i;
      let w = 1;
      for (let k = Punycode.BASE; ; k += Punycode.BASE) {
        if (pos === input.length) return null;
        const c = input.charCodeAt(pos++);
        let digit: number;
        if (c >= 0x61 && c <= 0x7a) digit = c - 0x61;
        else if (c >= 0x41 && c <= 0x5a) digit = c - 0x41;
        else if (c >= 0x30 && c <= 0x39) digit = c - 0x30 + 26;
        else return null;
        i += digit * w;
        if (i > 0x7fffffff) return null;
        const t = k <= bias ? Punycode.T_MIN : k >= bias + Punycode.T_MAX ? Punycode.T_MAX : k - bias;
        if (digit < t) break;
        w *= Punycode.BASE - t;
        if (w > 0x7fffffff) return null;
      }
      bias = Punycode.adapt(i - oldI, output.length + 1, oldI === 0);
      n += Math.trunc(i / (output.length + 1));
      if (n > 0x10ffff) return null;
      i %= output.length + 1;
      output.splice(i, 0, n);
      i++;
    }
    // Dart String.fromCharCodes: code points above 0xFFFF become pairs; a lone surrogate value stays one unit.
    return output.map((c) => (c >= 0xd800 && c <= 0xdfff ? String.fromCharCode(c) : String.fromCodePoint(c))).join('');
  },
};

/** Kotlin `startsWith(prefix, ignoreCase = true, startIndex)` for an ASCII prefix. */
function startsWithAsciiIgnoreCase(s: string, prefix: string, start: number): boolean {
  if (start + prefix.length > s.length) return false;
  return s.substring(start, start + prefix.length).toLowerCase() === prefix;
}
