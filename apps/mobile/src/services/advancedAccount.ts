// Todd's change (2026-11-30): the Advanced features switches follow the account, and the family can turn them off for
// a person. Rules in packages/core/src/cloud/advancedAccount.ts.
//
// 1. users/{uid}/settings/advanced {enabled, off}: while signed in, the phone's switches follow the doc, and a switch
//    flipped on this phone is written to it (the website's Account page writes the same doc). An account without the
//    doc gets this phone's switches written up once, so the website shows what the phone has.
//    Todd (2026-12-03): the "Shopping partner links" switch rides in the same doc as `partnerLinks`, written on its own
//    (core shop/partnerLinkSync.ts), so a server that doesn't take that field yet never blocks the other switches.
// 2. families/{fid} for every family the person is in (familyMembers/{uid}.familyIds): settings.familyBlock is true
//    while any of them turns advanced features off for this person (the owner's per-member switch, or the family-wide
//    switch). The server refuses such a person's AI requests too, so a missed button still sends nothing.
import { AdvancedAccounts, FamilyOwners, MutableStateFlow, PartnerLinkSync, type AdvancedAccount, type AuthService, type Closeable, type SettingsStore, type StateFlow } from '@coquina/core';
import { doc, getFirestore, onSnapshot, serverTimestamp, setDoc } from '@react-native-firebase/firestore';

type Doc = Record<string, unknown>;

const families = new MutableStateFlow<ReadonlyMap<string, Doc>>(new Map());
/** The raw family docs this account is in, by id (the Family screen reads the owner and advancedOffUids from them). */
export const familyDocs: StateFlow<ReadonlyMap<string, Doc>> = families.asStateFlow();

export function startAdvancedAccountSync(auth: AuthService, settings: SettingsStore): Closeable {
  const db = getFirestore();
  let stops: (() => void)[] = [];
  /** The account's switches as last read (undefined = not read yet; null = the doc doesn't exist). */
  let remote: AdvancedAccount | null | undefined;
  let uid: string | null = null;
  /** True while the account's switches are being copied onto this phone (those changes are not sent back up). */
  let applying = false;

  const local = (): AdvancedAccount => ({ enabled: settings.advancedFeaturesChosen.value, off: settings.advancedOff.value, experience: settings.experienceHidden.value });
  const write = (a: AdvancedAccount): void => {
    if (uid === null) return;
    remote = a;
    // Experience (2026-12-01): the hidden list rides in the same doc; never chosen = no field written.
    const fields = { enabled: a.enabled, off: a.off, ...(a.experience !== null ? { experience: a.experience } : {}), updatedAt: serverTimestamp() };
    void setDoc(doc(db, `users/${uid}/settings/advanced`), fields, { merge: true }).catch(() => {
      remote = undefined; // offline or refused: the next change tries again
    });
  };

  const stopAll = (): void => {
    for (const s of stops) s();
    stops = [];
    remote = undefined;
    families.value = new Map();
    settings.familyBlock.value = false;
  };

  const recomputeBlock = (): void => {
    settings.familyBlock.value = [...families.value.values()].some((f) => FamilyOwners.blocks(f, uid));
  };

  const watchUser = (id: string): void => {
    const partner = new PartnerLinkSync(settings, (fields) =>
      setDoc(doc(db, `users/${id}/settings/advanced`), { ...fields, updatedAt: serverTimestamp() }, { merge: true }));
    stops.push(() => partner.close());
    stops.push(
      onSnapshot(
        doc(db, `users/${id}/settings/advanced`),
        (snap) => {
          partner.onDoc(snap.exists() ? (snap.data() as Doc) : null);
          const a = AdvancedAccounts.fromDoc(snap.exists() ? (snap.data() as Doc) : null);
          if (a === null) {
            remote = null;
            write(local());
            return;
          }
          remote = a;
          applying = true;
          try {
            if (settings.advancedFeaturesChosen.value !== a.enabled) settings.setAdvancedFeaturesEnabled(a.enabled);
            if (settings.advancedOff.value !== a.off) settings.setAdvancedOff(a.off);
            if (a.experience !== null && settings.experienceHidden.value !== a.experience) settings.setExperienceHidden(a.experience);
          } finally {
            applying = false;
          }
        },
        () => {},
      ),
    );
    // A switch flipped on this phone goes up (one that came down from the account matches `remote` and stops here).
    const up = (): void => {
      if (remote === undefined || applying) return;
      const now = local();
      // An account that has an Experience choice and a phone that has none yet: the account's wins (applied above).
      if (remote !== null && now.experience === null && remote.experience !== null) return;
      if (!AdvancedAccounts.same(remote, now)) write(now);
    };
    const a = settings.advancedFeaturesChosen.subscribe(up);
    const b = settings.advancedOff.subscribe(up);
    const c = settings.experienceHidden.subscribe(up);
    stops.push(() => a.close(), () => b.close(), () => c.close());

    const familyStops = new Map<string, () => void>();
    stops.push(() => {
      for (const s of familyStops.values()) s();
      familyStops.clear();
    });
    stops.push(
      onSnapshot(
        doc(db, 'familyMembers', id),
        (snap) => {
          const d = (snap.data() ?? {}) as Doc;
          const ids = new Set<string>(Array.isArray(d['familyIds']) ? (d['familyIds'] as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '') : []);
          if (typeof d['familyId'] === 'string' && d['familyId'] !== '') ids.add(d['familyId']);
          for (const [fid, stop] of familyStops) {
            if (ids.has(fid)) continue;
            stop();
            familyStops.delete(fid);
            const next = new Map(families.value);
            next.delete(fid);
            families.value = next;
          }
          for (const fid of ids) {
            if (familyStops.has(fid)) continue;
            familyStops.set(
              fid,
              onSnapshot(
                doc(db, 'families', fid),
                (f) => {
                  const next = new Map(families.value);
                  if (f.exists()) next.set(fid, (f.data() ?? {}) as Doc);
                  else next.delete(fid);
                  families.value = next;
                  recomputeBlock();
                },
                () => {
                  const next = new Map(families.value);
                  next.delete(fid);
                  families.value = next;
                  recomputeBlock();
                },
              ),
            );
          }
          recomputeBlock();
        },
        () => {},
      ),
    );
  };

  const sub = auth.signedInUser.subscribe((user) => {
    const id = user?.uid ?? null;
    if (id === uid) return;
    stopAll();
    uid = id;
    if (id !== null) watchUser(id);
  });
  return {
    close: () => {
      sub.close();
      stopAll();
      uid = null;
    },
  };
}

/** The owner's switch for one other member (server setMemberAdvanced). Throws the server's plain-English message. */
export async function setMemberAdvanced(familyId: string, memberUid: string, on: boolean): Promise<void> {
  const { getApp } = await import('@react-native-firebase/app');
  const { getFunctions, httpsCallable } = await import('./callables');
  try {
    await httpsCallable(getFunctions(getApp(), 'us-central1'), 'setMemberAdvanced')({ familyId, uid: memberUid, on });
  } catch (e) {
    const m = e instanceof Error ? e.message.replace(/^\[[^\]]*\]\s*/, '') : '';
    throw new Error(m !== '' && !/internal|not.?found.*function/i.test(m) ? m : "That didn't work. Try again.");
  }
}
