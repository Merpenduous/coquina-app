// Port of coquina_flutter lib/services/agreements/agreements.dart and lib/services/ai/ai_gate.dart.
//
// AccountAgreements: what a person has agreed to, per account (AI disclosure + consent, App Store 5.1.2(i); Terms of
// Use, App Store 1.2 / Play UGC). Kept on the phone (agreements.json in the files folder, keyed by uid) and on the
// account (users/{uid} fields aiConsentVersion/aiConsentAt, termsVersion/termsAcceptedAt), so a second phone or a
// reinstall does not ask again. A failed cloud write is fine: the phone copy decides.
//
// AiGate: the one door every advanced feature goes through.
//  1. No actions left (the server's ledger says 0, not on the family allowlist): nothing is sent; onOutOfActions.
//     Not for `label`: the server charges it 1 action per 50 reads, so a person who paid for a block and has 0 left can
//     still use the rest of it; the server alone refuses ('balance') when a new block would start at 0.
//     Not for `learnformat` either (2026-12-02): it is free to anyone who has bought a pack; the server decides.
//  2. Consent: before a person's first real use, askConsent. "Not now" = nothing is sent. Kept per account.
//  3. Then the request goes to the server, which still decides and charges nothing for a failure.
import { AiQuotas, AiResults, type AiGateway, type AiKind, type AiQuota, type AiResult } from '../cloud/cloudContracts';
import { FileText, type FilePort } from '../data/filePort';
import { FunctionsAiGateway, type AiServerStatus } from './functionsAiGateway';

export interface Agreement {
  readonly key: 'aiConsent' | 'terms';
  /** Bump when the sheet's words change in a way people must see again. */
  readonly version: number;
  readonly versionField: string;
  readonly atField: string;
}
export const Agreements = {
  aiConsent: { key: 'aiConsent', version: 1, versionField: 'aiConsentVersion', atField: 'aiConsentAt' } as Agreement,
  terms: { key: 'terms', version: 1, versionField: 'termsVersion', atField: 'termsAcceptedAt' } as Agreement,
};

export interface AgreementsRemote {
  /** The account doc's fields, or null when it cannot be read (offline, no doc). */
  read(uid: string): Promise<Record<string, unknown> | null>;
  write(uid: string, a: Agreement): Promise<void>;
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    p.then(
      (v) => (clearTimeout(t), res(v)),
      (e) => (clearTimeout(t), rej(e)),
    );
  });

export class AccountAgreements {
  /** uid -> agreement key -> version agreed. */
  private cache: Map<string, Map<string, number>> | null = null;

  constructor(
    private readonly files: FilePort | null = null,
    private readonly path: string | null = null,
    private readonly remote: AgreementsRemote | null = null,
  ) {}

  static fileIn(filesDir: string): string {
    return `${filesDir}/agreements.json`;
  }

  private load(): Map<string, Map<string, number>> {
    if (this.cache !== null) return this.cache;
    const out = new Map<string, Map<string, number>>();
    if (this.files !== null && this.path !== null) {
      try {
        const text = FileText.read(this.files, this.path);
        const j: unknown = text === null ? null : JSON.parse(text);
        if (j !== null && typeof j === 'object' && !Array.isArray(j)) {
          for (const [uid, v] of Object.entries(j as Record<string, unknown>)) {
            if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
            const m = new Map<string, number>();
            for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (typeof n === 'number' && Number.isInteger(n)) m.set(k, n);
            out.set(uid, m);
          }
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
      const obj: Record<string, Record<string, number>> = {};
      for (const [uid, m] of this.cache) obj[uid] = Object.fromEntries(m);
      FileText.writeAtomic(this.files, this.path, JSON.stringify(obj));
    } catch {
      // The account copy still holds it.
    }
  }

  /** Has uid agreed to (this version of) a? The phone first, then the account (remembered on the phone). */
  async has(uid: string, a: Agreement): Promise<boolean> {
    const c = this.load();
    if ((c.get(uid)?.get(a.key) ?? 0) >= a.version) return true;
    if (this.remote === null) return false;
    try {
      const doc = await this.remote.read(uid);
      const v = doc?.[a.versionField];
      if (typeof v === 'number' && Math.trunc(v) >= a.version) {
        if (!c.has(uid)) c.set(uid, new Map());
        c.get(uid)!.set(a.key, Math.trunc(v));
        this.save();
        return true;
      }
    } catch {
      // Offline: ask (an answer is cheap and never wrong).
    }
    return false;
  }

  async record(uid: string, a: Agreement): Promise<void> {
    const c = this.load();
    if (!c.has(uid)) c.set(uid, new Map());
    c.get(uid)!.set(a.key, a.version);
    this.save();
    try {
      if (this.remote !== null) await withTimeout(this.remote.write(uid, a), 8000);
    } catch {
      // Kept on the phone; the account copy is a convenience.
    }
  }

  /** Local data wipe / account deletion. */
  clear(): void {
    this.cache = new Map();
    try {
      if (this.files !== null && this.path !== null && this.files.exists(this.path)) this.files.delete(this.path);
    } catch {
      // nothing to keep
    }
  }
}

export class AiGate implements AiServerStatus {
  /** Shows the advanced features sheet and answers true for Allow. Unset = nobody to ask, so nothing is sent. */
  askConsent: (() => Promise<boolean>) | null = null;
  /** Opens Settings > Advanced features when a person with no actions taps a feature. */
  onOutOfActions: (() => void) | null = null;

  private quota: AiQuota | null = null;
  private quotaUid: string | null = null;
  private asking: Promise<boolean> | null = null;

  constructor(
    private readonly inner: AiGateway,
    private readonly agreements: AccountAgreements,
    private readonly uid: () => string | null,
  ) {}

  get serverMissing(): boolean {
    const g = this.inner as Partial<AiServerStatus>;
    return g.serverMissing === true;
  }

  /** The last quota known for uid (null when it was never read or the account changed). */
  knownQuota(uid: string): AiQuota | null {
    return this.quotaUid === uid ? this.quota : null;
  }

  async remaining(): Promise<AiQuota | null> {
    const uid = this.uid();
    const q = await this.inner.remaining();
    if (q !== null && uid !== null) {
      this.quota = q;
      this.quotaUid = uid;
    }
    return q;
  }

  async ask(kind: AiKind, payload: string): Promise<AiResult> {
    const uid = this.uid();
    // Signed out: the inner gateway answers "sign in" without the network.
    if (uid === null) return this.inner.ask(kind, payload);

    let q = this.knownQuota(uid);
    if (q === null) {
      try {
        q = await this.remaining();
      } catch {
        q = null;
      }
    }
    // 2026-12-02: starter actions count only for the kinds they cover (the server says which); the server decides anyway.
    if (kind !== 'LABEL' && kind !== 'LEARN_FORMAT' && q !== null && AiQuotas.ledger(q) && !AiQuotas.family(q) && AiQuotas.spendableFor(q, FunctionsAiGateway.serverKind(kind)) <= 0) {
      this.onOutOfActions?.();
      const starterOnly = (q.starterBalance ?? 0) > 0;
      const why = !starterOnly ? FunctionsAiGateway.outOfActionsMessage
        : q.starterPausedUntil !== null ? FunctionsAiGateway.starterRestingMessage : FunctionsAiGateway.starterNotCoveredMessage;
      return AiResults.limitReached(why, null, true);
    }

    if (!(await this.consented(uid))) return AiResults.error(FunctionsAiGateway.notAllowedMessage);

    const r = await this.inner.ask(kind, payload);
    const now = this.knownQuota(uid);
    if (now !== null && AiQuotas.ledger(now) && !AiQuotas.family(now)) {
      // Out of actions for THIS kind: forget the quota so the next ask reads it again (starter actions may still cover
      // other features, so it is not simply 0).
      if (r.kind === 'LimitReached' && r.outOfActions) {
        if (now.starterKinds !== null && now.starterBalance !== 0) this.forget();
        else this.quota = { ...now, balance: r.balance ?? 0 };
      }
      // The split between starter and pack actions isn't in an answer: unknown (null) until getQuota is read again.
      if (r.kind === 'Ok' && r.remaining !== null) this.quota = { ...now, balance: r.remaining, starterBalance: null };
    }
    return r;
  }

  /** Tidy in the background (2026-12-02, tidy/tidyBatch.ts): the same advanced features sheet before a job is sent
   * (the job goes through its own callable, not ask()). False when signed out or the sheet said no. */
  async consentGiven(): Promise<boolean> {
    const uid = this.uid();
    if (uid === null) return false;
    return this.consented(uid);
  }

  private async consented(uid: string): Promise<boolean> {
    if (await this.agreements.has(uid, Agreements.aiConsent)) return true;
    // One sheet at a time (a Tidy run and a tap can both be waiting on it).
    if (this.asking === null) {
      const asking = (async () => {
        try {
          const ask = this.askConsent;
          if (ask === null) return false;
          const yes = await ask();
          if (yes) await this.agreements.record(uid, Agreements.aiConsent);
          return yes;
        } catch {
          return false;
        }
      })();
      this.asking = asking;
      // Cleared once settled, by identity: an answer that came back at once must not stay remembered.
      void asking.finally(() => {
        if (this.asking === asking) this.asking = null;
      });
    }
    return this.asking;
  }

  /** Account changed or local data wiped: forget the remembered quota. */
  forget(): void {
    this.quota = null;
    this.quotaUid = null;
  }
}
