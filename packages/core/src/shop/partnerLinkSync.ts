// The "Shopping partner links" switch follows the account (Todd 2026-12-03: synced per user; the website has the same
// switch). It rides in the doc the Advanced features switches already use, users/{uid}/settings/advanced, as its own
// field `partnerLinks` (missing = on, the default), and is always written ON ITS OWN ({partnerLinks, updatedAt},
// merged) so a server that doesn't take the field yet can't stop the other switches from saving. Signed out, it stays
// on this phone only (settings.partnerLinksOn).
//
// The pure part is here; apps/mobile/src/services/advancedAccount.ts feeds it the doc and does the writing, and the
// website's Account page reads and writes the same field.
import type { Closeable } from '../cooktogether/cookTogether';
import type { SettingsStore } from '../settings/settingsStore';

export const PartnerLinkAccount = {
  FIELD: 'partnerLinks',
  /** The account's choice, or null when the doc has none (then the phone's choice goes up once, if not the default). */
  fromDoc(d: Record<string, unknown> | null | undefined): boolean | null {
    const v = d?.['partnerLinks'];
    return typeof v === 'boolean' ? v : null;
  },
  /** The fields written for [on] (plus the caller's updatedAt). */
  fields: (on: boolean): { partnerLinks: boolean } => ({ partnerLinks: on }),
};

/** Writes {partnerLinks} to the account doc (merged). A refused or failed write rejects. */
export type PartnerLinkWriter = (fields: { partnerLinks: boolean }) => Promise<void>;

/**
 * Keeps settings.partnerLinksOn and the account doc together while one account is signed in: start it when the doc
 * listener starts, give it every snapshot with onDoc, close it on sign-out.
 * - The doc has a choice: the phone takes it.
 * - The doc has none: the phone's choice goes up, unless it is the default (on), which needs nothing written.
 * - The switch flipped on this phone: written up.
 */
export class PartnerLinkSync implements Closeable {
  /** The account's value as last read or written (undefined = not read yet; null = the doc has none). */
  private remote: boolean | null | undefined = undefined;
  private applying = false;
  /** A write failed: the doc won't take it yet. Snapshots then never re-send on their own (no loop); a flip still does. */
  private refused = false;
  private readonly sub: Closeable;
  private closed = false;

  constructor(
    private readonly settings: SettingsStore,
    private readonly write: PartnerLinkWriter,
  ) {
    this.sub = settings.partnerLinksOn.subscribe(() => this.localChanged());
  }

  /** One snapshot of users/{uid}/settings/advanced (null: the doc doesn't exist). */
  onDoc(d: Record<string, unknown> | null): void {
    if (this.closed) return;
    const v = PartnerLinkAccount.fromDoc(d);
    if (v === null) {
      this.remote = null;
      const local = this.settings.partnerLinksOn.value;
      if (!local && !this.refused) this.send(local);
      return;
    }
    this.remote = v;
    if (this.settings.partnerLinksOn.value === v) return;
    this.applying = true;
    try {
      this.settings.setPartnerLinksOn(v);
    } finally {
      this.applying = false;
    }
  }

  private localChanged(): void {
    if (this.closed || this.applying || this.remote === undefined) return;
    const local = this.settings.partnerLinksOn.value;
    if (this.remote === local || (this.remote === null && local)) return;
    this.send(local);
  }

  private send(on: boolean): void {
    this.remote = on;
    this.write(PartnerLinkAccount.fields(on)).catch(() => {
      // Offline, or a server that doesn't take the field yet: the choice stays on this phone, and the next flip tries
      // again. (Firestore's rollback snapshot then shows the doc without it; `refused` keeps that from re-sending.)
      this.refused = true;
      if (this.remote === on) this.remote = null;
    });
  }

  close(): void {
    this.closed = true;
    this.sub.close();
  }
}
