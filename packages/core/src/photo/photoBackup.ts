// Port of coquina_flutter lib/domain/photo_backup.dart (Kotlin PhotoBackup.kt) and fakes/fake_photo_store.dart.
//
// Photo backup (0.2.12). A backed-up photo is a Storage object in the person's own private folder, and the recipe or
// cook doc carries only its PATH (`photoRef`): never a path on a phone, never a public link.
//
//     users/{uid}/recipes/{recipeId}/{hash}.jpg
//     users/{uid}/cooks/{logId}/{hash}.jpg
//
// The same shape is enforced by Claude/firebase/storage.rules: change both together.
import { kotlinMatches } from '../kotlin/strings';
import type { Recipe } from '../model/models';

/** Kotlin `PhotoRefs.Kind`: which folder a backed-up photo sits in. */
export type PhotoRefsKind = 'RECIPE' | 'COOK';
export const PHOTO_KIND_SEGMENT: Readonly<Record<PhotoRefsKind, string>> = { RECIPE: 'recipes', COOK: 'cooks' };

/** Kotlin `PhotoRefs.Parsed`. */
export interface PhotoRefsParsed {
  readonly uid: string;
  readonly kind: PhotoRefsKind;
  readonly docId: string;
  readonly hash: string;
}
export const photoRefsParsedToString = (p: PhotoRefsParsed): string => `Parsed(uid=${p.uid}, kind=${p.kind}, docId=${p.docId}, hash=${p.hash})`;

const ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
const SHAPE = /^users\/([A-Za-z0-9_-]{1,128})\/(recipes|cooks)\/([A-Za-z0-9_-]{1,128})\/([0-9a-f]{32})\.jpg$/;

export const PhotoRefs = {
  /** The path, or null when an id could not be one path segment (nothing is uploaded for it then). */
  of(uid: string, kind: PhotoRefsKind, docId: string, hash: string): string | null {
    if (!kotlinMatches(uid, ID_SHAPE) || !kotlinMatches(docId, ID_SHAPE)) return null;
    const path = `users/${uid}/${PHOTO_KIND_SEGMENT[kind]}/${docId}/${hash}.jpg`;
    return kotlinMatches(path, SHAPE) ? path : null;
  },

  /** Null for anything that is not exactly such a path (a ref comes from a synced document, so it is never trusted). */
  parse(ref: string | null | undefined): PhotoRefsParsed | null {
    if (ref == null) return null;
    // No `m` flag, so `$` is the very end: "...jpg\n" does not match, as with Kotlin matchEntire.
    const m = SHAPE.exec(ref);
    if (m === null) return null;
    return { uid: m[1]!, kind: m[2] === 'recipes' ? 'RECIPE' : 'COOK', docId: m[3]!, hash: m[4]! };
  },

  isOwn: (ref: string | null | undefined, uid: string | null | undefined): boolean => uid != null && PhotoRefs.parse(ref)?.uid === uid,

  /** Which backed-up photo a save keeps. A screen may hold a copy of the recipe read before the backup finished, so a
   * save that does not change the photo never drops the reference; one that does change it does. */
  afterSave(existing: Recipe, incoming: Recipe): string | null {
    if (incoming.photo === existing.photo) return existing.photoRef ?? incoming.photoRef;
    if (incoming.photoRef !== existing.photoRef) return incoming.photoRef;
    return null;
  },
};

/** Kotlin `PhotoStore.Result<out T>`. NotFound = no such object; NotAvailable = no bucket, rules not deployed, or the
 * server refuses (trying again soon cannot help); TryLater = offline, timed out, over a limit. */
export type PhotoStoreResult<T> =
  | { readonly kind: 'Ok'; readonly value: T }
  | { readonly kind: 'NotFound' }
  | { readonly kind: 'NotAvailable' }
  | { readonly kind: 'TryLater' };
export type PhotoStoreFailure = Exclude<PhotoStoreResult<never>, { kind: 'Ok' }>;

export const PhotoStoreResults = {
  ok: <T>(value: T): PhotoStoreResult<T> => ({ kind: 'Ok', value }),
  okUnit: { kind: 'Ok', value: undefined } as PhotoStoreResult<void>,
  notFound: { kind: 'NotFound' } as PhotoStoreFailure,
  notAvailable: { kind: 'NotAvailable' } as PhotoStoreFailure,
  tryLater: { kind: 'TryLater' } as PhotoStoreFailure,
  /** Kotlin data-class equality: an Ok's value compares by identity (a ByteArray), the others by kind. */
  equals: (a: PhotoStoreResult<unknown>, b: PhotoStoreResult<unknown>): boolean =>
    a.kind === b.kind && (a.kind !== 'Ok' || a.value === (b as { value: unknown }).value),
  toString: (r: PhotoStoreResult<unknown>): string => (r.kind === 'Ok' ? `Ok(value=${r.value === undefined ? 'kotlin.Unit' : String(r.value)})` : r.kind),
};

/** Where photos are kept: Firebase Storage in the app, a map in tests. */
export interface PhotoStore {
  /** Stores the photo. One already there under the same (content-hashed) path is Ok too. */
  put(ref: string, jpeg: Uint8Array): Promise<PhotoStoreResult<void>>;
  get(ref: string, maxBytes: number): Promise<PhotoStoreResult<Uint8Array>>;
  /** NotFound = already gone. */
  delete(ref: string): Promise<PhotoStoreResult<void>>;
}

/** OFF = the Settings switch; NOT_AVAILABLE = Storage is not set up (or refuses): the app behaves as before backup. */
export type PhotoBackupState = 'SIGNED_OUT' | 'OFF' | 'NOT_AVAILABLE' | 'WAITING' | 'RUNNING' | 'DONE';
export const PHOTO_BACKUP_STATES: readonly PhotoBackupState[] = ['SIGNED_OUT', 'OFF', 'NOT_AVAILABLE', 'WAITING', 'RUNNING', 'DONE'];
export const photoBackupStateFromWire = (w: string): PhotoBackupState | null =>
  (PHOTO_BACKUP_STATES as readonly string[]).includes(w) ? (w as PhotoBackupState) : null;

/** What Settings shows: done of total photos are backed up; unreadable can't be (not a picture any more). ask = there
 * are photos to upload but the person has not been told yet: the app says so first. */
export interface PhotoBackupStatus {
  readonly state: PhotoBackupState;
  readonly done: number;
  readonly total: number;
  readonly unreadable: number;
  readonly ask: boolean;
}
export const photoBackupStatus = (f: Partial<PhotoBackupStatus> = {}): PhotoBackupStatus => ({
  state: f.state ?? 'SIGNED_OUT',
  done: f.done ?? 0,
  total: f.total ?? 0,
  unreadable: f.unreadable ?? 0,
  ask: f.ask ?? false,
});
export const photoBackupStatusToString = (s: PhotoBackupStatus): string =>
  `PhotoBackupStatus(state=${s.state}, done=${s.done}, total=${s.total}, unreadable=${s.unreadable}, ask=${s.ask})`;

/** In-memory Storage with knobs. Keeps every call, so tests can prove nothing loops or downloads twice. */
export class FakePhotoStore implements PhotoStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly puts: string[] = [];
  readonly gets: string[] = [];
  readonly deletes: string[] = [];
  /** Non-null = every call answers this. */
  failWith: PhotoStoreFailure | null = null;
  /** Runs before each put with the number of puts so far (a test can throw, sign out, switch failure on ...). */
  beforePut: ((putsSoFar: number) => void | Promise<void>) | null = null;

  async put(ref: string, jpeg: Uint8Array): Promise<PhotoStoreResult<void>> {
    const hook = this.beforePut;
    if (hook !== null) await hook(this.puts.length);
    this.puts.push(ref);
    if (this.failWith !== null) return this.failWith;
    this.objects.set(ref, jpeg);
    return PhotoStoreResults.okUnit;
  }

  async get(ref: string, _maxBytes: number): Promise<PhotoStoreResult<Uint8Array>> {
    this.gets.push(ref);
    if (this.failWith !== null) return this.failWith;
    const bytes = this.objects.get(ref);
    return bytes !== undefined ? PhotoStoreResults.ok(bytes) : PhotoStoreResults.notFound;
  }

  async delete(ref: string): Promise<PhotoStoreResult<void>> {
    this.deletes.push(ref);
    if (this.failWith !== null) return this.failWith;
    return this.objects.delete(ref) ? PhotoStoreResults.okUnit : PhotoStoreResults.notFound;
  }
}
