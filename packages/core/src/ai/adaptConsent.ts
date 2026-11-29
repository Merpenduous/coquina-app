// Port of coquina_flutter lib/services/consents/adapt_consent.dart (Todd's change 1.0.22): the Adapt disclaimer
// acceptance. On "I understand" the app writes users/{uid}/consents/adapt_v{N} = {disclaimerVersion, textHash (sha256
// of the exact text), acceptedAt (the server's time), appVersion, platform}; the rules let the owner create it once and
// never change or delete it. aiRequest refuses kind 'adapt' while it is missing.
//
// A copy is kept on the phone (files/adapt-consent.json: uid -> version, the Flutter file), so a later Adapt does not
// ask again, even offline. The FIRST Adapt needs the server record: accept confirms it exists (or creates it) before
// anything is sent, and throws when it cannot.
import { FileText, type FilePort } from '../data/filePort';
import { sha256 } from '../photo/sha256';
import { AdaptLogic } from '../tidy/adapt';

/** The server side: one record per person and version. */
export interface ConsentRemote {
  /** True when users/{uid}/consents/{id} exists on the server (not from a cache). Throws when it cannot be told. */
  exists(uid: string, id: string): Promise<boolean>;
  /** Creates it with fields plus acceptedAt = the server's time. Throws when the server did not take it. */
  create(uid: string, id: string, fields: Record<string, string | number>): Promise<void>;
}

/** Tests and builds without Firebase: a map, with an offline switch. */
export class InMemoryConsentRemote implements ConsentRemote {
  readonly docs = new Map<string, Record<string, unknown>>();
  offline = false;
  creates = 0;
  async exists(uid: string, id: string): Promise<boolean> {
    if (this.offline) throw new Error('offline');
    return this.docs.has(`users/${uid}/consents/${id}`);
  }
  async create(uid: string, id: string, fields: Record<string, string | number>): Promise<void> {
    if (this.offline) throw new Error('offline');
    const path = `users/${uid}/consents/${id}`;
    if (this.docs.has(path)) throw new Error('create-only');
    this.creates++;
    this.docs.set(path, { ...fields, acceptedAt: 'server time' });
  }
}

export class AdaptConsentException extends Error {
  constructor() {
    super('The Adapt disclaimer could not be recorded.');
    this.name = 'AdaptConsentException';
  }
}

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

export class AdaptConsentStore {
  /** uid -> the disclaimer version accepted on this phone. */
  private cache: Map<string, number> | null = null;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
    readonly remote: ConsentRemote | null = null,
    private readonly platform: () => string = () => 'other',
    private readonly version: () => string = () => '',
  ) {}

  static fileIn(filesDir: string): string {
    return `${filesDir}/adapt-consent.json`;
  }

  static get docId(): string {
    return `adapt_v${AdaptLogic.disclaimerVersion}`;
  }

  /** sha256 (hex) of the exact disclaimer text, as the server's config.js ADAPT_DISCLAIMER.textHash. */
  static get textHash(): string {
    return hex(sha256(new TextEncoder().encode(AdaptLogic.disclaimerText)));
  }

  /** The record's fields (acceptedAt is added by the server). */
  fields(): Record<string, string | number> {
    const v = this.version();
    return { disclaimerVersion: AdaptLogic.disclaimerVersion, textHash: AdaptConsentStore.textHash, appVersion: v.length <= 40 ? v : v.substring(0, 40), platform: this.platform() };
  }

  private load(): Map<string, number> {
    if (this.cache !== null) return this.cache;
    const out = new Map<string, number>();
    if (this.files !== null && this.path !== null) {
      try {
        const text = FileText.read(this.files, this.path);
        const j: unknown = text === null ? null : JSON.parse(text);
        if (j !== null && typeof j === 'object' && !Array.isArray(j)) {
          for (const [k, v] of Object.entries(j as Record<string, unknown>)) if (typeof v === 'number' && Number.isInteger(v)) out.set(k, v);
        }
      } catch {
        // An unreadable file asks again; it never blocks.
      }
    }
    return (this.cache = out);
  }

  private save(): void {
    if (this.files === null || this.path === null || this.cache === null) return;
    try {
      FileText.writeAtomic(this.files, this.path, JSON.stringify(Object.fromEntries(this.cache)));
    } catch {
      // Asked again next time; the server record stays.
    }
  }

  /** Has uid accepted the current disclaimer on this phone? No network. */
  async acceptedHere(uid: string): Promise<boolean> {
    return (this.load().get(uid) ?? 0) >= AdaptLogic.disclaimerVersion;
  }

  /** "I understand": the server record first (kept when it is already there), then the phone copy. */
  async accept(uid: string): Promise<void> {
    const r = this.remote;
    if (r === null) throw new AdaptConsentException();
    try {
      if (!(await r.exists(uid, AdaptConsentStore.docId))) {
        try {
          await r.create(uid, AdaptConsentStore.docId, this.fields());
        } catch (e) {
          // A write that reached the server after all (or another phone's) is just as good.
          if (!(await r.exists(uid, AdaptConsentStore.docId))) throw e;
        }
      }
    } catch {
      throw new AdaptConsentException();
    }
    this.load().set(uid, AdaptLogic.disclaimerVersion);
    this.save();
  }

  /** The server says the record is missing although this phone has a copy: ask again next time. */
  async forget(uid: string): Promise<void> {
    this.load().delete(uid);
    this.save();
  }

  /** Local data wipe. */
  async clear(): Promise<void> {
    this.cache = new Map();
    try {
      if (this.files !== null && this.path !== null && this.files.exists(this.path)) this.files.delete(this.path);
    } catch {
      // nothing to keep
    }
  }
}
