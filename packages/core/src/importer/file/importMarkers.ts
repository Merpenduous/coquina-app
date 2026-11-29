// Port of ImportMarkers in coquina_flutter lib/importer/file/imported_recipe_mapper.dart (Kotlin ImportMarkers): the
// "coquina-import:" marker a file import leaves in Recipe.sourceUrl so a re-import is recognised. A stored, synced
// contract: keep it byte for byte. (sourceUrl(ImportedRecipe) comes with the file importer.)
import { sha1Hex } from '../../kotlin/sha1';
import { kotlinMatches, kotlinTrim } from '../../kotlin/strings';

const SCHEME = 'coquina-import:';
const FRAGMENT = 'coquina-import=';
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const ImportMarkers = {
  scheme: SCHEME,
  fragment: FRAGMENT,

  /** "<format>.<id>": the format's wire name in lower case with '-' for '_', and the id (or its SHA-1 when unusual). */
  token(formatWire: string, id: string): string {
    const safe = kotlinMatches(id, PLAIN_ID) ? id : sha1Hex(id);
    return `${formatWire.toLowerCase().replaceAll('_', '-')}.${safe}`;
  },

  /** The marked sourceUrl for an imported recipe with an external id. */
  marked(link: string | null, token: string): string {
    if (link === null) return SCHEME + token;
    const hash = link.indexOf('#');
    return `${hash < 0 ? link : link.substring(0, hash)}#${FRAGMENT}${token}`;
  },

  /** "paprika.ID" from a stored recipe, or null. */
  tokenOf(sourceUrl: string | null | undefined): string | null {
    const u = kotlinTrim(sourceUrl ?? '');
    if (u.startsWith(SCHEME)) {
      const rest = u.substring(SCHEME.length);
      return rest === '' ? null : rest;
    }
    const hash = u.indexOf('#');
    const frag = hash < 0 ? '' : u.substring(hash + 1);
    for (const part of frag.split('&')) {
      if (part.startsWith(FRAGMENT)) {
        const token = part.substring(FRAGMENT.length);
        return token === '' ? null : token;
      }
    }
    return null;
  },

  /** The real link behind a marker, unchanged when there is none; null when it was only a marker. */
  withoutMarker(sourceUrl: string | null | undefined): string | null {
    if (sourceUrl == null) return null;
    const u = sourceUrl;
    if (kotlinTrim(u).startsWith(SCHEME)) return null;
    if (ImportMarkers.tokenOf(u) === null) return u;
    const hash = u.indexOf('#');
    const before = hash < 0 ? u : u.substring(0, hash);
    const after = hash < 0 ? u : u.substring(hash + 1);
    const kept = after.split('&').filter((it) => !it.startsWith(FRAGMENT)).filter((it) => it !== '');
    return before + (kept.length === 0 ? '' : `#${kept.join('&')}`);
  },
};
