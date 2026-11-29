// Port of RecipePhotos.fileOf in coquina_flutter lib/domain/recipe_photos.dart (Kotlin RecipePhotos.kt).
//
// Kotlin turns a "file:" photo into a java.io.File with `File(URI(p))`. This parses the uri the way java.net.URI +
// File(URI) do (a space, "[" or a bad %-escape is refused, "." and ".." segments are kept), then normalizes the path as
// java.io.File does: UnixFileSystem on Android and iOS (the default), WinNTFileSystem when asked for 'windows' (the
// Kotlin parity fixture was recorded on Windows). Core has no file system: the app asks its own whether the path is a
// file with bytes.
import { JavaRegexExt, kotlinEqualsIgnoreCase, kotlinMatches, kotlinTrim } from '../kotlin/strings';

export type PathOs = 'unix' | 'windows';

/** Kotlin `startsWith(prefix, ignoreCase = true)`. */
const startsWithIgnoreCase = (s: string, prefix: string): boolean =>
  prefix.length <= s.length && kotlinEqualsIgnoreCase(s.substring(0, prefix.length), prefix);

const DRIVE = new RegExp(`^[A-Za-z]:[\\\\/]${JavaRegexExt.dot}*`);

/** RecipePhotos.isLocal, without the duplicates module (which re-exports the whole RecipePhotos). */
export function photoIsLocal(photo: string | null): boolean {
  const p = kotlinTrim(photo ?? '');
  return p.startsWith('/') || startsWithIgnoreCase(p, 'file:') || startsWithIgnoreCase(p, 'content:') || kotlinMatches(p, DRIVE);
}

/** The file a local photo names (java.io.File.getPath), or null: a web link, a sample, a content uri, or a "file:" uri
 * that `File(URI(p))` refuses. */
export function photoFilePath(photo: string | null, os: PathOs = 'unix'): string | null {
  const p = kotlinTrim(photo ?? '');
  if (!photoIsLocal(p) || startsWithIgnoreCase(p, 'content:')) return null;
  if (startsWithIgnoreCase(p, 'file:')) {
    const path = fileUriPath(p);
    if (path === null) return null;
    const p2 = fromUriPath(path, os);
    return normalize(os === 'windows' ? p2.replace(/\//g, '\\') : p2, os);
  }
  return normalize(p, os);
}

// ------------------------------------------------------------------------------------------------ java.net.URI

/** The decoded path of a "file:" uri, or null where `File(URI(p))` throws. p starts with "file:" in any case. */
function fileUriPath(p: string): string | null {
  // The scheme must be ASCII "file" (URI refuses other letters, such as a dotless i that ignore-case let through).
  for (let i = 0; i < 4; i++) {
    if ((p.charCodeAt(i) | 0x20) !== 'file'.charCodeAt(i)) return null;
  }
  const r = p.substring(5);
  if (!r.startsWith('/')) return null; // empty ("Expected scheme-specific part") or opaque
  let start = 0;
  if (r.startsWith('//')) {
    let q = 2;
    while (q < r.length && !'/?#'.includes(r[q]!)) q++;
    if (q > 2 || q === r.length) return null; // an authority, or "file://" with nothing after it
    start = 2;
  }
  const path = r.substring(start);
  if (path.includes('?') || path.includes('#') || path.length === 0) return null;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c === 0x25) {
      if (i + 2 >= path.length || !isHex(path.charCodeAt(i + 1)) || !isHex(path.charCodeAt(i + 2))) return null;
      i += 2;
    } else if (!pathChar(c)) {
      return null;
    }
  }
  return decode(path);
}

const isHex = (c: number): boolean => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

const PATH_PUNCT = "-_.!~*'();:@&=+$,/";

/** java.net.URI path characters: unreserved, `;:@&=+$,/`, or a visible non-ASCII char (c > 128, not a space
 * separator and not an ISO control). */
function pathChar(c: number): boolean {
  if (c < 0x80) {
    return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || PATH_PUNCT.includes(String.fromCharCode(c));
  }
  if (c <= 0x9f) return false; // 0x80 is not > 128, and 0x81..0x9F are ISO controls
  // Character.isSpaceChar (Zs, Zl, Zp)
  return !(c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000);
}

const utf8 = new TextDecoder('utf-8', { fatal: false });

/** URI.getPath(): each run of %XX escapes is decoded as UTF-8, malformed bytes as U+FFFD. */
function decode(s: string): string {
  if (!s.includes('%')) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s.charCodeAt(i) !== 0x25) {
      out += s[i];
      i++;
      continue;
    }
    const bytes: number[] = [];
    while (i < s.length && s.charCodeAt(i) === 0x25) {
      bytes.push(parseInt(s.substring(i + 1, i + 3), 16));
      i += 3;
    }
    out += utf8.decode(new Uint8Array(bytes));
  }
  return out;
}

/** FileSystem.fromURIPath. */
function fromUriPath(path: string, os: PathOs): string {
  let p = path;
  if (os === 'windows') {
    if (p.length > 2 && p.charCodeAt(2) === 0x3a) {
      p = p.substring(1); // "/c:/foo" -> "c:/foo"
      if (p.length > 3 && p.endsWith('/')) p = p.substring(0, p.length - 1);
    } else if (p.length > 1 && p.endsWith('/')) {
      p = p.substring(0, p.length - 1);
    }
  } else if (p.endsWith('/') && p.length > 1) {
    p = p.substring(0, p.length - 1);
  }
  return p;
}

// ------------------------------------------------------------------------------------------------ java.io.File

const normalize = (path: string, os: PathOs): string => (os === 'windows' ? normalizeWindows(path) : normalizeUnix(path));

/** UnixFileSystem.normalize: runs of '/' become one, and a trailing '/' goes (a path of only slashes is "/"). */
function normalizeUnix(path: string): string {
  const collapsed = path.replace(/\/+/g, '/');
  return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.substring(0, collapsed.length - 1) : collapsed;
}

const isSlash = (c: number): boolean => c === 0x5c || c === 0x2f;
const isAsciiLetter = (c: number): boolean => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);

/** WinNTFileSystem.normalize (JDK 21). */
function normalizeWindows(path: string): string {
  const n = path.length;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const c = path.charCodeAt(i);
    if (c === 0x2f) return normalizeWindowsFrom(path, n, prev === 0x5c ? i - 1 : i);
    if (c === 0x5c && prev === 0x5c && i > 1) return normalizeWindowsFrom(path, n, i - 1);
    if (c === 0x3a && i > 1) return normalizeWindowsFrom(path, n, 0);
    prev = c;
  }
  if (prev === 0x5c) return normalizeWindowsFrom(path, n, n - 1);
  return path;
}

function normalizeWindowsFrom(path: string, len: number, offset: number): string {
  if (len === 0) return path;
  const off = offset < 3 ? 0 : offset;
  let sb = '';
  let src: number;
  if (off === 0) {
    // normalizePrefix
    src = 0;
    while (src < len && isSlash(path.charCodeAt(src))) src++;
    if (len - src >= 2 && isAsciiLetter(path.charCodeAt(src)) && path.charCodeAt(src + 1) === 0x3a) {
      sb += path[src] + ':';
      src += 2;
    } else {
      src = 0;
      if (len >= 2 && isSlash(path.charCodeAt(0)) && isSlash(path.charCodeAt(1))) {
        src = 1;
        sb += '\\';
      }
    }
  } else {
    src = off;
    sb += path.substring(0, off);
  }
  while (src < len) {
    const c = path.charCodeAt(src++);
    if (isSlash(c)) {
      while (src < len && isSlash(path.charCodeAt(src))) src++;
      if (src === len) {
        const sn = sb.length;
        if ((sn === 2 && sb.charCodeAt(1) === 0x3a) || sn === 0 || (sn === 1 && isSlash(sb.charCodeAt(0)))) sb += '\\';
        break;
      } else {
        sb += '\\';
      }
    } else {
      sb += String.fromCharCode(c);
    }
  }
  return sb;
}
