// The upload half of coquina_flutter lib/services/photos/photo_backup.dart (Kotlin core/photos/PhotoBackup.kt): uploads
// the person's OWN photos (files this app keeps in files/recipe-photos and files/cook-photos) to their private Storage
// folder and writes the path on the recipe (or the cook). Website links and the bundled samples are not files of ours,
// so they are never uploaded.
//
// There is no queue to lose: what is left is worked out from the recipes every time (a photo file here, no photoRef),
// so a killed app simply carries on. Paths are content-hashed (the first 16 bytes of SHA-256 of the JPEG), so a photo
// uploaded just before a crash is recognised.
//
// The delete sweep (photos of deleted recipes and their cooks go from Storage 30 days after the recipe was deleted) is
// Flutter's _sweep: the 30 days start when a recipe is deleted (refresh notes it), a photo in use again (Undo) stops
// the clock, nothing is deleted before the server's latest has been pulled (pulled), and at most 50 deletes go in one
// pass. Without a pulled answer (tests, a build with no sync) nothing is ever deleted: Flutter defaults to true there.
import type { AuthService } from '../cloud/cloudContracts';
import { PhotoNoteKinds, SYNC_OWNED_NEVER_SENT, type CookLogEntity, type PhotoNoteEntity, type RecipeDatabase } from '../data/recipeDatabase';
import type { FilePort } from '../data/filePort';
import { RecipeJson, type RecipeRepository } from '../data/repositories';
import type { Recipe } from '../model/models';
import { FieldMerge } from '../sync/fieldMerge';
import { SyncMappers, type SyncOutboxWriter } from '../data/syncOutboxWriter';
import { kx, KxLiteral, type JsonElement } from '../kotlin/jsonElement';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { SettingsStore } from '../settings/settingsStore';
import type { RemoteDoc } from '../sync/syncSupport';
import { photoFilePath } from './photoPath';
import { PhotoRefs, photoBackupStatus, type PhotoBackupState, type PhotoBackupStatus, type PhotoRefsKind, type PhotoStore } from './photoBackup';
import { photoHashOf } from './sha256';

/** Kotlin `PhotoBackup.Outcome`: DONE = nothing more now; MORE = stopped at `until`, run again; RETRY = with backoff. */
export type PhotoRunOutcome = 'DONE' | 'MORE' | 'RETRY';

/** Makes the copy that is uploaded (a fresh JPEG, metadata dropped); null = not a picture this phone can read. */
export type PhotoEncoder = (path: string) => Promise<Uint8Array | null>;

/** Asks for a background run (the app's runner); replace = a run going on stops and waits for the new constraints. */
export interface PhotoBackupScheduler {
  schedule(anyNetwork: boolean, replace: boolean): void;
  cancel(): void;
}

interface Job {
  readonly kind: PhotoRefsKind;
  readonly docId: string;
  readonly photo: string;
  readonly path: string;
  readonly cook: CookLogEntity | null;
}
interface Plan {
  readonly jobs: readonly Job[];
  readonly total: number;
  readonly unreadable: number;
}

const WRITE_BATCH = 20;
const GIVE_UP_AFTER = 3;
export const PHOTO_HOLD_MS = 6 * 60 * 60 * 1000;
/** How long a photo nothing points at waits before the sweep deletes it from Storage. */
export const PHOTO_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const SWEEP_MAX = 50;
/** The cook docs (users/{uid}/cooks, every one) are read again at most once a week. They bring back cook photos after a
 * reinstall, when this phone's notes are gone anyway, so a daily read of the whole collection bought nothing. */
const COOKS_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** The clean-up's "server's latest first" is a read of the whole box (sync's pullFresh): at most once a week, since the
 * photos it deletes have waited 30 days already. Before, every pass with something due read it, and a pass runs at each
 * return to the app and 5 s after each recipe edit: a box of 2,500 read again on every edit while a delete kept failing. */
const SWEEP_PULL_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const COOKS_RETRY_MS = 60 * 60 * 1000;
const UNREADABLE_MS = 7 * 24 * 60 * 60 * 1000;

/** The folder a path is in, by its text: null for one with "." or ".." segments (Flutter resolves the real path and
 * refuses what lands outside; refusing any such segment is stricter, never looser). */
function parentOf(path: string): string | null {
  const parts = path.split('/');
  if (parts.some((p) => p === '.' || p === '..')) return null;
  return parts.slice(0, -1).filter((p, i) => p !== '' || i === 0).join('/');
}
const trimSlashes = (p: string): string => p.replace(/\/+$/, '').replace(/\/{2,}/g, '/');

export class PhotoUpload {
  private readonly statusFlow = new MutableStateFlow<PhotoBackupStatus>(photoBackupStatus());
  private running = false;
  private pauses = 0;
  /** After a failed read of the cook docs. */
  private cooksNotBefore = 0;

  constructor(
    private readonly db: RecipeDatabase,
    private readonly recipes: RecipeRepository,
    private readonly settings: SettingsStore,
    private readonly auth: AuthService,
    private readonly outbox: SyncOutboxWriter,
    private readonly files: FilePort,
    private readonly filesDir: string | null,
    private readonly store: () => PhotoStore | null,
    private readonly clock: () => number,
    private readonly encoder: PhotoEncoder,
    private readonly o: {
      scheduler?: PhotoBackupScheduler | null;
      /** The account's cook docs (users/{uid}/cooks), or null when they can't be read now. */
      cookDocs?: (uid: string) => Promise<RemoteDoc[] | null>;
      /** The server's latest is on this phone (sync's pullFresh): the sweep deletes only after a true answer. */
      pulled?: (uid: string) => Promise<boolean>;
    } = {},
  ) {
    // Todd, 2026-12-01: photo backup is an advanced feature. Turned off, nothing is uploaded, read or swept (what is
    // already backed up stays); turned back on, a pass that is due is asked for at once.
    let first = true;
    settings.advancedFeaturesEnabled.subscribe((on) => {
      if (first) { first = false; return; }
      if (!on) this.o.scheduler?.cancel();
      try {
        if (this.refresh() && on) this.o.scheduler?.schedule(this.settings.photoBackupAnyNetwork.value, true);
      } catch {
        // Kotlin runCatching, as kickOnResume.
      }
    });
  }

  /** The person's own switch, and advanced features on (photo backup is one of them). */
  private backupOn(): boolean {
    return this.settings.photoBackupOn.value && this.settings.advancedFeaturesEnabled.value;
  }

  private advanced(): boolean {
    return this.settings.advancedFeaturesEnabled.value;
  }

  get status(): StateFlow<PhotoBackupStatus> {
    return this.statusFlow;
  }

  set scheduler(s: PhotoBackupScheduler | null) {
    this.o.scheduler = s;
  }

  private uid(): string | null {
    return this.auth.signedInUser.value?.uid ?? null;
  }

  /** Works out status again. True when there is something to do now. */
  refresh(): boolean {
    if (this.running) return false; // a run keeps the status itself
    const u = this.uid();
    const on = this.backupOn();
    if (u === null) {
      this.statusFlow.value = photoBackupStatus({ state: 'SIGNED_OUT' });
      return false;
    }
    if (this.store() === null) {
      this.statusFlow.value = photoBackupStatus({ state: 'NOT_AVAILABLE' });
      return false;
    }
    // Here, not only in a run: the 30 days start when a recipe is deleted, whether or not there is anything to upload.
    this.noteUnused(u, this.usage(u));
    const notes = this.db.photoNotes.of(u);
    const plan = this.plan(u, notes);
    const held = this.held(notes);
    const state: PhotoBackupState = !on ? 'OFF' : held ? 'NOT_AVAILABLE' : plan.jobs.length === 0 ? 'DONE' : 'WAITING';
    const told = this.settings.photoBackupTold.value;
    this.statusFlow.value = { ...this.statusOf(state, plan), ask: state === 'WAITING' && !told };
    return !held && ((on && told && plan.jobs.length > 0) || (this.advanced() && this.cooksDue(u, notes)));
  }

  private statusOf(state: PhotoBackupState, plan: Plan, uploaded = 0): PhotoBackupStatus {
    return photoBackupStatus({ state, done: plan.total - plan.jobs.length - plan.unreadable + uploaded, total: plan.total, unreadable: plan.unreadable });
  }

  private held(notes: readonly PhotoNoteEntity[]): boolean {
    return notes.some((it) => it.kind === PhotoNoteKinds.HOLD && it.at > this.clock());
  }

  setOn(on: boolean): void {
    this.settings.setPhotoBackupOn(on);
    this.settings.setPhotoBackupTold(true); // what it does is written right by the switch
    if (on) {
      const u = this.uid();
      if (u !== null) this.db.photoNotes.remove(holdKey(u)); // asking again is worth one try
    } else {
      this.o.scheduler?.cancel();
    }
    if (this.refresh()) this.o.scheduler?.schedule(this.settings.photoBackupAnyNetwork.value, true);
  }

  setAnyNetwork(any: boolean): void {
    this.settings.setPhotoBackupAnyNetwork(any);
    const running = this.running;
    if (this.refresh() || running) this.o.scheduler?.schedule(any, true);
  }

  /** A backup that is due is asked for whenever the app comes back to the front; one already waiting is left alone. */
  kickOnResume(): void {
    try {
      if (this.refresh()) this.o.scheduler?.schedule(this.settings.photoBackupAnyNetwork.value, false);
    } catch {
      // Kotlin runCatching.
    }
  }

  /** Only files the app itself put in its photo folders: a synced document can never name another file to upload. */
  private ownFile(photo: string | null): string | null {
    if (this.filesDir === null) return null;
    const raw = photoFilePath(photo);
    if (raw === null) return null;
    const path = trimSlashes(raw);
    const parent = parentOf(path);
    if (parent === null) return null;
    const ours = ['recipe-photos', 'cook-photos'].some((d) => trimSlashes(`${this.filesDir}/${d}`) === parent);
    try {
      return ours && this.files.exists(path) && !this.files.isDirectory(path) && (this.files.size?.(path) ?? 1) > 0 ? path : null;
    } catch {
      return null;
    }
  }

  private unreadableKey(path: string): string {
    return `file:${path.substring(path.lastIndexOf('/') + 1)}:${this.files.size?.(path) ?? 0}`;
  }

  private plan(uid: string, notes: readonly PhotoNoteEntity[]): Plan {
    const gone = new Set(notes.filter((n) => n.kind === PhotoNoteKinds.GONE).map((n) => n.key));
    // Tried again now and then: a failed read looks just like a broken picture.
    const unreadable = new Set(notes.filter((n) => n.kind === PhotoNoteKinds.UNREADABLE && n.at + UNREADABLE_MS > this.clock()).map((n) => n.key));
    const neverSentByOthers = new Set(this.db.syncOutbox.ownedByOthers(`recipes${SYNC_OWNED_NEVER_SENT}`, uid));
    const jobs: Job[] = [];
    let total = 0;
    let bad = 0;
    const consider = (kind: PhotoRefsKind, id: string, photo: string | null, ref: string | null, cook: CookLogEntity | null = null): void => {
      if (PhotoRefs.isOwn(ref, uid) && !gone.has(ref!)) {
        total++;
        return;
      }
      const path = this.ownFile(photo);
      if (path === null) return;
      total++;
      if (unreadable.has(this.unreadableKey(path)) || PhotoRefs.of(uid, kind, id, '0'.repeat(32)) === null) {
        bad++;
        return;
      }
      jobs.push({ kind, docId: id, photo: photo!, path, cook });
    };
    const box = this.recipes.all().filter((it) => !neverSentByOthers.has(it.id));
    const here = new Set(box.map((it) => it.id));
    for (const it of box) consider('RECIPE', it.id, it.photo, it.photoRef);
    // Its owner's only: recipe ids are not unique to one account (samples, Cook Together copies).
    for (const it of this.db.cookLog.withPhotos()) if (it.ownerUid === uid && here.has(it.recipeId)) consider('COOK', it.id, it.photo, it.photoRef, it);
    return { jobs, total, unreadable: bad };
  }

  /** One pass: uploads until done, until or trouble. cancelled is checked before each photo. */
  async runOnce(until = Number.MAX_SAFE_INTEGER, cancelled: () => boolean = () => false): Promise<PhotoRunOutcome> {
    if (this.running) return 'DONE';
    this.running = true;
    let outcome: PhotoRunOutcome = 'DONE';
    try {
      const u = this.uid();
      const s = this.store();
      if (u !== null && s !== null && this.pauses === 0 && this.advanced()) {
        // After a switch of accounts the rows on this phone are the old account's until sync has cleared them.
        if (this.settings.syncOwnerUid() !== u) outcome = 'RETRY';
        else {
          const notes = this.db.photoNotes.of(u);
          if (!this.held(notes)) {
            outcome = this.backupOn() && this.settings.photoBackupTold.value ? await this.upload(u, s, notes, until, cancelled) : 'DONE';
            if (outcome === 'DONE' && this.uid() === u && this.pauses === 0 && !cancelled() && !this.held(this.db.photoNotes.of(u))) {
              if (this.cooksDue(u, notes)) await this.readCooks(u);
              await this.sweep(u, s);
            }
          }
        }
      }
    } finally {
      this.running = false;
    }
    this.refresh();
    return outcome;
  }

  private async upload(u: string, s: PhotoStore, notes: readonly PhotoNoteEntity[], until: number, cancelled: () => boolean): Promise<PhotoRunOutcome> {
    const plan = this.plan(u, notes);
    if (plan.jobs.length === 0) return 'DONE';
    const waiting = new Map<Job, string>();
    let uploaded = 0;
    let failedInRow = 0;
    let failed = false;
    this.statusFlow.value = this.statusOf('RUNNING', plan);
    try {
      for (const job of plan.jobs) {
        if (cancelled()) return 'DONE';
        if (this.uid() !== u || this.pauses > 0 || !this.backupOn()) return 'DONE';
        if (this.clock() >= until) return 'MORE';
        let jpeg: Uint8Array | null;
        try {
          jpeg = await this.encoder(job.path);
        } catch {
          failed = true;
          continue;
        }
        const ref = jpeg === null ? null : PhotoRefs.of(u, job.kind, job.docId, photoHashOf(jpeg));
        if (jpeg === null || ref === null) {
          // A file removed meanwhile is not unreadable, just gone.
          if (this.files.exists(job.path)) this.db.photoNotes.put({ key: this.unreadableKey(job.path), uid: u, kind: PhotoNoteKinds.UNREADABLE, at: this.clock() });
          continue;
        }
        const r = await s.put(ref, jpeg);
        if (r.kind === 'Ok') {
          failedInRow = 0;
          uploaded++;
          waiting.set(job, ref);
          if (waiting.size >= WRITE_BATCH) this.record(u, waiting);
          this.statusFlow.value = this.statusOf('RUNNING', plan, uploaded);
        } else if (r.kind === 'NotFound' || r.kind === 'NotAvailable') {
          // Refused because someone else just signed in: not a reason to hold.
          if (this.uid() === u) this.db.photoNotes.put({ key: holdKey(u), uid: u, kind: PhotoNoteKinds.HOLD, at: this.clock() + PHOTO_HOLD_MS });
          return 'DONE';
        } else {
          failed = true;
          if (++failedInRow >= GIVE_UP_AFTER) return 'RETRY';
        }
      }
      return failed ? 'RETRY' : 'DONE';
    } finally {
      this.record(u, waiting);
    }
  }

  /** Many references per write: every write to the recipes makes every open screen read them again. */
  private record(u: string, uploaded: Map<Job, string>): void {
    if (uploaded.size === 0) return;
    // The outbox files a write under whoever is signed in: never another account's photos under this one.
    if (this.uid() === u) {
      for (const ref of uploaded.values()) this.db.photoNotes.remove(ref);
      this.recipes.setPhotoRefs(u, new Map([...uploaded].filter(([j]) => j.kind === 'RECIPE').map(([j, ref]) => [j.docId, [j.photo, ref] as const])));
      for (const [job, ref] of uploaded) {
        // As it is now: duplicates may have been merged (the cook moved) while its photo went up.
        if (job.cook === null) continue;
        const c = this.db.cookLog.get(job.cook.id);
        if (c === null || c.ownerUid !== u || c.photo !== job.photo) continue;
        this.db.cookLog.setPhotoRef(c.id, ref);
        this.outbox.enqueue(cooksPath(u), c.id, PhotoUpload.cookDocFields(c, ref), c.cookedAt + 1);
      }
    }
    uploaded.clear();
  }

  /** The fields of users/{uid}/cooks/{id} written for a backed-up cook photo (Kotlin's literal map, in its order). */
  static cookDocFields(c: CookLogEntity, ref: string): Map<string, JsonElement> {
    return new Map<string, JsonElement>([
      ['recipeId', kx.str(c.recipeId)],
      ['cookedAt', kx.long(c.cookedAt)],
      ['rating', c.rating !== null ? kx.long(c.rating) : kx.NULL],
      ['note', c.note !== null ? kx.str(c.note) : kx.NULL],
      ['photoRef', kx.str(ref)],
    ]);
  }

  private cooksDue(u: string, notes: readonly PhotoNoteEntity[]): boolean {
    return this.o.cookDocs !== undefined && this.clock() >= this.cooksNotBefore && !notes.some((it) => it.key === cooksKey(u) && it.at + COOKS_EVERY_MS > this.clock());
  }

  /** After a reinstall: the cooks that had a photo come back (at most once a day). Ones missing here are added; one whose
   * recipe another phone merged away follows it to the merged copy. False = could not be read now. */
  private async readCooks(u: string): Promise<boolean> {
    const docs = (await this.o.cookDocs?.(u)) ?? null;
    if (docs === null || this.uid() !== u) {
      this.cooksNotBefore = this.clock() + COOKS_RETRY_MS;
      return false;
    }
    const box = new Set(this.recipes.all().map((it) => it.id));
    const here = new Set(this.db.cookLog.ids());
    for (const d of docs) {
      if (kx.booleanOrNull(d.doc.fields.get('isDeleted')) === true) continue;
      const field = (name: string): KxLiteral | null => {
        const e = d.doc.fields.get(name);
        return e instanceof KxLiteral ? e : null;
      };
      const ref = field('photoRef')?.content ?? null;
      const recipeId = field('recipeId')?.content ?? null;
      const at = SyncMappers.longOrNull(field('cookedAt') ?? undefined);
      if (recipeId === null || at === null || !PhotoRefs.isOwn(ref, u)) continue;
      if (!here.has(d.id)) {
        const note = field('note');
        this.db.cookLog.upsert({ id: d.id, recipeId, cookedAt: at, rating: SyncMappers.intOrNull(field('rating') ?? undefined), note: note === null || !note.isString ? null : note.content, photo: null, photoRef: ref, ownerUid: u });
        continue;
      }
      const mine = this.db.cookLog.get(d.id);
      if (mine === null) continue;
      if (mine.ownerUid === u && !box.has(mine.recipeId) && box.has(recipeId) && this.db.syncOutbox.countForDoc(cooksPath(u), d.id) === 0) {
        this.db.cookLog.move([d.id], mine.recipeId, recipeId);
      }
    }
    this.db.photoNotes.put({ key: cooksKey(u), uid: u, kind: PhotoNoteKinds.COOKS_READ, at: this.clock() });
    return true;
  }

  /** used = photos something still shows; unused = those of deleted recipes and their cooks (goneCooks). */
  private usage(u: string): { used: Set<string>; unused: Set<string>; goneCooks: CookLogEntity[] } {
    const box = this.recipes.all();
    const here = new Set(box.map((it) => it.id));
    const cooks = this.db.cookLog.withPhotos().filter((it) => it.ownerUid === u);
    const used = new Set<string>();
    for (const r of box) if (r.photoRef !== null) used.add(r.photoRef);
    for (const c of cooks) if (here.has(c.recipeId) && c.photoRef !== null) used.add(c.photoRef);
    const deleted: Recipe[] = [];
    for (const json of this.db.recipes.deletedWithPhotoRef()) {
      try {
        deleted.push(RecipeJson.decodeRecipe(json));
      } catch {
        // Kotlin runCatching: an unreadable row is skipped.
      }
    }
    const deletedIds = new Set(this.db.recipes.deletedIds());
    // Cooks of a deleted recipe go with it. (A recipe that is merely not here, say before sync, is not deleted.)
    const goneCooks = cooks.filter((it) => deletedIds.has(it.recipeId) && it.photoRef !== null);
    const unused = new Set<string>();
    for (const ref of [...deleted.map((r) => r.photoRef), ...goneCooks.map((c) => c.photoRef)]) {
      if (ref !== null && PhotoRefs.isOwn(ref, u) && !used.has(ref)) unused.add(ref);
    }
    return { used, unused, goneCooks };
  }

  /** Starts the clock for photos nothing shows any more, and stops it for those in use again (Undo). */
  private noteUnused(u: string, usage: { used: Set<string>; unused: Set<string> }): void {
    const notes = this.db.photoNotes.of(u);
    const known = new Set(notes.map((it) => it.key));
    for (const it of usage.unused) if (!known.has(it)) this.db.photoNotes.addIfNew({ key: it, uid: u, kind: PhotoNoteKinds.DELETE, at: this.clock() });
    for (const it of notes) if (it.kind === PhotoNoteKinds.DELETE && usage.used.has(it.key)) this.db.photoNotes.remove(it.key);
  }

  /** Deletes photos nothing points at, after PHOTO_GRACE_MS, and only after asking the server for the latest. */
  private async sweep(u: string, s: PhotoStore): Promise<void> {
    this.noteUnused(u, this.usage(u));
    const due = this.db.photoNotes.of(u).filter((it) => it.kind === PhotoNoteKinds.DELETE && it.at + PHOTO_GRACE_MS <= this.clock());
    if (due.length === 0 || this.o.pulled === undefined) return;
    const swept = this.db.photoNotes.of(u).find((it) => it.key === sweptKey(u));
    if (swept !== undefined && swept.at + SWEEP_PULL_EVERY_MS > this.clock() && swept.at <= this.clock()) return;
    if (!(await this.o.pulled(u))) return;
    if (this.uid() === u) this.db.photoNotes.put({ key: sweptKey(u), uid: u, kind: PhotoNoteKinds.SWEPT, at: this.clock() });
    const cooksKnown = !due.some((it) => PhotoRefs.parse(it.key)?.kind === 'COOK') || (await this.readCooks(u));
    const now = this.usage(u);
    this.noteUnused(u, now);
    let asked = 0;
    for (const note of due) {
      if (this.uid() !== u || asked >= SWEEP_MAX || this.pauses > 0) return;
      if (now.used.has(note.key)) continue;
      if (!PhotoRefs.isOwn(note.key, u)) {
        this.db.photoNotes.remove(note.key);
        continue;
      }
      if (!cooksKnown && PhotoRefs.parse(note.key)?.kind === 'COOK') continue;
      asked++;
      const r = await s.delete(note.key);
      switch (r.kind) {
        case 'Ok':
        case 'NotFound':
          this.db.photoNotes.put({ ...note, kind: PhotoNoteKinds.GONE, at: this.clock() });
          for (const c of now.goneCooks.filter((it) => it.photoRef === note.key)) {
            this.db.cookLog.setPhotoRef(c.id, null);
            this.outbox.enqueue(cooksPath(u), c.id, new Map<string, JsonElement>([['photoRef', kx.NULL], [FieldMerge.deleted, kx.bool(true)]]), this.clock());
          }
          break;
        case 'NotAvailable':
          if (this.uid() === u) this.db.photoNotes.put({ key: holdKey(u), uid: u, kind: PhotoNoteKinds.HOLD, at: this.clock() + PHOTO_HOLD_MS });
          return;
        default:
          return;
      }
    }
  }

  /** Deleting the account did not answer "done": nothing uploads for a while. */
  hold(): void {
    const u = this.uid();
    if (u !== null) this.db.photoNotes.put({ key: holdKey(u), uid: u, kind: PhotoNoteKinds.HOLD, at: this.clock() + PHOTO_HOLD_MS });
  }

  /** Nothing is uploaded while block runs (deleting the account, wiping the phone). May nest. */
  async whilePaused<T>(block: () => Promise<T>): Promise<T> {
    this.pauses++;
    try {
      this.o.scheduler?.cancel();
      return await block();
    } finally {
      this.pauses--;
    }
  }
}

const holdKey = (u: string): string => `hold:${u}`;
const cooksKey = (u: string): string => `cooks:${u}`;
const sweptKey = (u: string): string => `swept:${u}`;
const cooksPath = (u: string): string => `users/${u}/cooks`;
