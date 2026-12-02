// Make owner (Todd, 2026-12-02): the current owner of a Family, Friend Group or Cooking Class hands it to another
// member through the server's transferGroupOwner callable (core groups/ownerTransfer.ts has the rules and words). The
// family, friend group and group docs are watched live, so every screen follows the new owner by itself.
import { FamilyException, OwnerTransfer, type OwnedGroupKind } from '@coquina/core';
import { getApp } from '@react-native-firebase/app';
import { getFunctions, httpsCallable } from '@react-native-firebase/functions';

const FUNCTIONS_REGION = 'us-central1';
const OFFLINE = "Can't reach Coquina right now. Check the connection and try again.";
const DIDNT_WORK = "That didn't work. Try again.";

/** Makes [newOwnerUid] the owner of [groupId]; throws FamilyException with words a person can read. */
export async function makeOwner(kind: OwnedGroupKind, groupId: string, newOwnerUid: string): Promise<void> {
  try {
    await httpsCallable(getFunctions(getApp(), FUNCTIONS_REGION), OwnerTransfer.CALLABLE, { timeout: 20_000 })(
      OwnerTransfer.request(kind, groupId, newOwnerUid),
    );
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? '').replace(/^functions\//, '');
    const raw = (e as { message?: unknown })?.message;
    const m = typeof raw === 'string' ? raw.replace(/^\[[^\]]*\]\s*/, '') : '';
    // The server's own sentences for the cases it explains (not the owner, not a member, yourself).
    if (['invalid-argument', 'failed-precondition', 'permission-denied'].includes(code) && m !== '' && m.length < 140) throw new FamilyException(m, code);
    if (code === 'not-found') throw new FamilyException(/isn't|not in/i.test(m) && m.length < 140 ? m : OwnerTransfer.NOT_READY, code);
    throw new FamilyException(code === 'unavailable' || code === 'deadline-exceeded' || code === '' ? OFFLINE : DIDNT_WORK, code || null);
  }
}
