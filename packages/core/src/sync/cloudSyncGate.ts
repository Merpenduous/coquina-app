// Port of coquina_flutter lib/services/sync/cloud_sync_gate.dart (Todd's change 1.0.27, "Cloud sync needs a pack"):
// cloud sync and backup run only for an account that has EVER bought an Advanced features pack (any size; the balance
// does not matter) or is on the family allowlist. Everyone else still signs in; their data stays on the phone and
// waits in the outbox, and nothing is deleted. The sync service follows effectiveUid instead of the raw sign-in.
//
// The decision follows the entitlement, not the Advanced features switch.
import type { AuthService } from '../cloud/cloudContracts';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { SettingsStore } from '../settings/settingsStore';

/** Shown in Settings while sync is paused for want of a pack. */
export const CLOUD_SYNC_NEEDS_PACK = 'Cloud backup comes with any Advanced features pack';
export const CLOUD_SYNC_NEEDS_PACK_DETAIL =
  'Your recipes, plan and lists stay on this phone and nothing is deleted. Get any pack and they back up and sync ' +
  'again. Export my recipes is always free.';

export class CloudSyncGate {
  private readonly effective = new MutableStateFlow<string | null>(null);
  private readonly needs = new MutableStateFlow<boolean>(false);
  private readonly personal = new MutableStateFlow<boolean>(false);
  private personalUid: string | null = null;
  private familySyncsOn = false;
  private sub: { close(): void } | null = null;
  private generation = 0;

  /** The account sync may use: the signed-in uid once it is allowed to sync, else null. */
  readonly effectiveUid: StateFlow<string | null> = this.effective.asStateFlow();
  /** Family: whether the person's OWN data syncs (their pack). */
  readonly personalAllowed: StateFlow<boolean> = this.personal.asStateFlow();
  /** Signed in, checked, and not allowed: Settings shows CLOUD_SYNC_NEEDS_PACK with a link to the packs. */
  readonly needsPack: StateFlow<boolean> = this.needs.asStateFlow();

  /** remote asks the server for uid: true (a pack was bought or family), false (neither), null (could not tell). The
   * last confirmed account is kept in settings, so an offline start keeps syncing. */
  constructor(
    private readonly auth: AuthService,
    private readonly settings: SettingsStore,
    private readonly remote: (uid: string) => Promise<boolean | null>,
  ) {}

  /** Family: the signed-in person's family syncs (families/{fid}.entitled). */
  setFamilySyncs(on: boolean): void {
    this.familySyncsOn = on;
    this.publish();
  }

  private setPersonal(uid: string | null): void {
    this.personalUid = uid;
    this.publish();
  }

  private publish(): void {
    const signedIn = this.auth.signedInUser.value?.uid ?? null;
    this.personal.value = this.personalUid !== null;
    this.effective.value = this.personalUid ?? (this.familySyncsOn ? signedIn : null);
  }

  /** Starts following sign-in. Idempotent. */
  start(): void {
    if (this.sub === null) this.sub = this.auth.signedInUser.subscribe((u) => void this.check(u?.uid ?? null));
  }

  /** Asks again (after a purchase, on "Check again", when the app comes back to the front). */
  recheck(): Promise<void> {
    return this.check(this.auth.signedInUser.value?.uid ?? null);
  }

  private async check(uid: string | null): Promise<void> {
    const gen = ++this.generation;
    if (uid === null) {
      this.setPersonal(null);
      this.needs.value = false;
      return;
    }
    // A confirmed account syncs at once (offline starts included); the server can still say no below.
    let cached: string | null = null;
    try {
      cached = this.settings.cloudSyncEntitledUid();
    } catch {
      cached = null;
    }
    if (cached === uid) {
      this.setPersonal(uid);
      this.needs.value = false;
    } else if (this.personalUid !== uid) {
      // Another account than the one syncing: nothing syncs for it until the server says it may.
      this.setPersonal(null);
      this.needs.value = false;
    }
    let allowed: boolean | null;
    try {
      allowed = await this.remote(uid);
    } catch {
      allowed = null;
    }
    if (gen !== this.generation || (this.auth.signedInUser.value?.uid ?? null) !== uid) return;
    if (allowed === null) return; // could not tell: keep what we had (the cached account syncs, others wait)
    try {
      if (allowed) {
        this.setPersonal(uid);
        this.needs.value = false;
        if (cached !== uid) this.settings.setCloudSyncEntitledUid(uid);
      } else {
        this.setPersonal(null);
        this.needs.value = true;
        if (cached === uid) this.settings.setCloudSyncEntitledUid(null);
      }
    } catch {
      // settings writes never stop the gate
    }
  }

  dispose(): void {
    this.sub?.close();
    this.sub = null;
  }

  /** The server's ledger fields say a pack was bought at some point (bought, used or a balance left). */
  static everBought(ledger: Readonly<Record<string, unknown>> | null): boolean {
    if (ledger === null) return false;
    const n = (k: string): number => (typeof ledger[k] === 'number' ? (ledger[k] as number) : 0);
    return n('bought') > 0 || n('used') > 0 || n('balance') > 0;
  }

  /** The server's answer: family (getQuota) or a pack bought at some point (users/{uid}/entitlements/actions). True /
   * false, or null when it could not tell. */
  static async ask(o: { family: () => Promise<boolean | null>; ledger: (() => Promise<Readonly<Record<string, unknown>> | null>) | null }): Promise<boolean | null> {
    let fam: boolean | null;
    try {
      fam = await o.family();
    } catch {
      fam = null;
    }
    if (fam === true) return true;
    if (o.ledger === null) return null;
    try {
      if (CloudSyncGate.everBought(await o.ledger())) return true;
    } catch {
      return null;
    }
    // No pack on record; without the family answer we cannot be sure it is a "no".
    return fam === null ? null : false;
  }
}

/** getQuota's answer: on the family allowlist (plus, with source "family"). Null = not a quota answer. */
export function familyFromQuota(data: unknown): boolean | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (typeof d['used'] !== 'number' || typeof d['limit'] !== 'number') return null;
  return d['plus'] === true && typeof d['source'] === 'string' && d['source'].toLowerCase() === 'family';
}
