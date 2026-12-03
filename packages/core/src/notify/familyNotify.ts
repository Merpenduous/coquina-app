// Port of coquina_flutter lib/services/notify/family_notify.dart (Todd's change 1.0.37): this phone's push address
// for the family grocery list.
//
// The server (functions/familyNotify.js, onFamilyGroceryAdded) tells the other members when someone adds to the
// shared list. It finds each member's phones at users/{uid}/devices/{id} {token, platform, familyNotify, updatedAt}.
// This keeps that document current: written while someone is signed in and in a family (only when it changed: the
// last one written is remembered in settings), the Family screen's switch sets `familyNotify`, and sign-out deletes it
// first (after sign-out the rules no longer let this phone touch the account's documents). Same document id as
// Flutter (the first 24 hex of SHA-256 of the token), so a phone updated from Flutter rewrites its own document.
import type { AuthUser } from '../cloud/cloudContracts';
import { Mutex } from '../cooktogether/progressWriter';
import type { Closeable } from '../cooktogether/cookTogether';
import type { StateFlow } from '../kotlin/stateFlow';
import { sha256 } from '../photo/sha256';
import type { SettingsStore } from '../settings/settingsStore';

/** The push side (React Native Firebase Messaging in the app, a fake in tests). */
export interface PushTokens {
  /** Asks for notification permission where the OS wants it (Android 13+, iOS). True = may show them. */
  askPermission(): Promise<boolean>;
  /** This install's push token, or null (no Play services, no APNs key yet, offline). */
  token(): Promise<string | null>;
  onTokenRefresh(listener: (token: string) => void): () => void;
  /** Messages that arrive while the app is open (the OS shows the others itself). kind = the message's data.kind
   * ('familyGrocery', 'shoppingAdd'), when it has one. */
  onForeground(listener: (title: string, body: string, kind?: string) => void): () => void;
}

/** Where the device documents live (Firestore in the app, a map in tests). */
export interface DeviceDocs {
  put(uid: string, id: string, data: { token: string; platform: string; familyNotify: boolean }): Promise<void>;
  remove(uid: string, id: string): Promise<void>;
  /** Shopping mode (2026-12-03): until when this phone is shopping (epoch ms; null = not), on the same document as
   * {shoppingUntil, updatedAt}, merged in. The server pushes a family member's adds to a shopping phone at once. */
  shopping?(uid: string, id: string, until: number | null): Promise<void>;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

export class FamilyNotifyDevices {
  private readonly subs: (() => void)[] = [];
  private readonly lock = new Mutex();
  private tokenValue: string | null = null;

  constructor(
    private readonly push: PushTokens,
    private readonly docs: DeviceDocs,
    private readonly user: StateFlow<AuthUser | null>,
    private readonly settings: SettingsStore,
    private readonly platform: string,
    /** The family whose list this phone shares (FamilyService.routed): none = no document and no question. */
    private readonly family: StateFlow<string | null>,
  ) {}

  static idOf(token: string): string {
    return [...sha256(utf8(token))].map((b) => b.toString(16).padStart(2, '0')).join('').substring(0, 24);
  }

  onForeground(listener: (title: string, body: string, kind?: string) => void): () => void {
    return this.push.onForeground(listener);
  }

  /**
   * Shopping mode: tells the server until when this phone is shopping (null = it stopped), so a member's add reaches it
   * at once even with the screen locked (functions/familyNotify.js). Only in a family and with a push token; asks for
   * notification permission when the phone wants that asked. Never throws: offline, no token, or a server that doesn't
   * take the field yet (its rules PR) simply means no push, and the in-app popup still works.
   */
  setShopping(until: number | null): Promise<void> {
    return this.lock.withLock(async () => {
      const uid = this.user.value?.uid ?? null;
      const put = this.docs.shopping;
      if (uid === null || this.family.value === null || put === undefined) return;
      try {
        if (until !== null && !(await this.push.askPermission())) return;
        const t = this.tokenValue ?? (await this.push.token());
        if (t === null || t === '') return;
        this.tokenValue = t;
        await put.call(this.docs, uid, FamilyNotifyDevices.idOf(t), until);
      } catch {
        // offline or refused: no push this time
      }
    });
  }

  start(): void {
    const subUser: Closeable = this.user.subscribe(() => void this.refresh());
    const subFamily: Closeable = this.family.subscribe(() => void this.refresh());
    this.subs.push(() => subUser.close(), () => subFamily.close());
    this.subs.push(
      this.push.onTokenRefresh((t) => {
        this.tokenValue = t;
        void this.refresh();
      }),
    );
  }

  /** Writes this phone's document for whoever is signed in, when anything about it changed. */
  refresh(): Promise<void> {
    return this.lock.withLock(async () => {
      const uid = this.user.value?.uid ?? null;
      if (uid === null || this.family.value === null) return;
      try {
        const on = this.settings.familyNotifyOn();
        if (on && !(await this.push.askPermission())) return;
        const t = this.tokenValue ?? (await this.push.token());
        if (t === null || t === '') return;
        this.tokenValue = t;
        const id = FamilyNotifyDevices.idOf(t);
        const key = `${uid}|${id}|${on}`;
        if (this.settings.familyNotifyRegistered() === key) return;
        await this.docs.put(uid, id, { token: t, platform: this.platform, familyNotify: on });
        this.settings.setFamilyNotifyRegistered(key);
      } catch {
        // No token or offline: tried again at the next start or sign-in.
      }
    });
  }

  /** The Family screen's switch. */
  async setOn(on: boolean): Promise<void> {
    this.settings.setFamilyNotifyOn(on);
    await this.refresh();
  }

  /** Before sign-out: the account's document for this phone goes (while the rules still allow it). */
  forget(): Promise<void> {
    return this.lock.withLock(async () => {
      const uid = this.user.value?.uid ?? null;
      const t = this.tokenValue;
      try {
        if (uid !== null && t !== null) await this.docs.remove(uid, FamilyNotifyDevices.idOf(t));
      } catch {
        // offline: the server prunes it once FCM reports the token gone
      }
      this.settings.setFamilyNotifyRegistered(null);
    });
  }

  dispose(): void {
    for (const s of this.subs.splice(0)) s();
  }
}
