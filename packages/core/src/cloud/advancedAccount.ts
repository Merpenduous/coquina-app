// Todd's change (2026-11-30): the Advanced features switches follow the account, so turning them off on the website
// or on one phone turns them off everywhere. The account's copy is users/{uid}/settings/advanced {enabled, off,
// updatedAt}; the website's Account page reads and writes the same doc. And the family can turn them off for a person:
// its owner per member (families/{fid}.advancedOffUids, server setMemberAdvanced; aiRequest refuses them too) or the
// family-wide switch (families/{fid}.advancedOff). These are the pure rules; apps/mobile/src/services/advancedAccount.ts
// does the listening and writing.
import { AdvancedFeatures } from './advancedFeature';
import { Experience } from '../settings/experience';

export interface AdvancedAccount {
  readonly enabled: boolean;
  /** The features switched off one by one, in the settings' stored form ('cleanUp,snap'; '' = none). */
  readonly off: string;
  /** Experience (2026-12-01): the free features hidden, stored form; null = never chosen (the doc has no field). */
  readonly experience: string | null;
}

export const AdvancedAccounts = {
  /** The account doc's switches, or null when it has none yet (missing fields read as on). */
  fromDoc(d: Record<string, unknown> | null | undefined): AdvancedAccount | null {
    if (d === null || d === undefined) return null;
    const off = typeof d['off'] === 'string' ? AdvancedFeatures.encode(AdvancedFeatures.parse(d['off'])) : '';
    const experience = typeof d['experience'] === 'string' ? Experience.encodeHidden(Experience.parseHidden(d['experience'])) : null;
    return { enabled: d['enabled'] !== false, off, experience };
  },
  same: (a: AdvancedAccount | null, b: AdvancedAccount | null): boolean =>
    a === b || (a !== null && b !== null && a.enabled === b.enabled && a.off === b.off && a.experience === b.experience),
};

const joinedMs = (m: unknown): number => {
  const j = m !== null && typeof m === 'object' ? (m as Record<string, unknown>)['joinedAt'] : undefined;
  if (typeof j === 'number') return j;
  if (j !== null && typeof j === 'object') {
    const t = j as { toMillis?: () => number; seconds?: number };
    if (typeof t.toMillis === 'function') return t.toMillis();
    if (typeof t.seconds === 'number') return t.seconds * 1000;
  }
  return Number.MAX_SAFE_INTEGER;
};

export const FamilyOwners = {
  /** The family's owner (server families.js familyOwner): ownerUid, else the creator, else who joined first. */
  ownerOf(family: Record<string, unknown> | null | undefined): string | null {
    const members = (family?.['members'] ?? {}) as Record<string, unknown>;
    const uids = Object.keys(members);
    if (uids.length === 0) return null;
    for (const k of ['ownerUid', 'createdBy']) {
      const v = family?.[k];
      if (typeof v === 'string' && uids.includes(v)) return v;
    }
    return uids.sort((a, b) => joinedMs(members[a]) - joinedMs(members[b]) || (a < b ? -1 : a > b ? 1 : 0))[0] ?? null;
  },
  offUids(family: Record<string, unknown> | null | undefined): string[] {
    const v = family?.['advancedOffUids'];
    return Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string' && u !== '') : [];
  },
  /** Has the owner switched advanced features off for [uid]? (Never the owner themself.) */
  ownerTurnedOff(family: Record<string, unknown> | null | undefined, uid: string | null): boolean {
    if (uid === null || family === null || family === undefined) return false;
    const members = (family['members'] ?? {}) as Record<string, unknown>;
    return Object.prototype.hasOwnProperty.call(members, uid) && FamilyOwners.offUids(family).includes(uid) && FamilyOwners.ownerOf(family) !== uid;
  },
  /** Does this family turn advanced features off for [uid]: the owner's switch for them, or the family-wide one. */
  blocks(family: Record<string, unknown> | null | undefined, uid: string | null): boolean {
    return family !== null && family !== undefined && (family['advancedOff'] === true || FamilyOwners.ownerTurnedOff(family, uid));
  },
};
