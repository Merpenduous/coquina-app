// One "Join with a code" box for both kinds of invite (Todd 2026-12-01: "join with a code still doesn't work well").
// Group codes live in invites/{code}, family codes in familyInvites/{code}, and both are 8 characters from the same
// alphabet, so a person can't tell them apart. Twice on 2026-11-30/12-01 a family code typed into the Groups box
// failed with "isn't valid". The group is tried first; only a code no group has is then tried as a family code.
import { FamilyException, type JoinedFriendGroup } from '../family/family';
import { FakeGroupsRemote } from './fakeGroupsRemote';
import { GroupResults, InviteCodes, type Group, type GroupResult } from './groups';

export type JoinAnyResult =
  | { readonly kind: 'Group'; readonly group: Group | null; readonly message: string | null }
  | { readonly kind: 'Family'; readonly name: string; readonly message: string }
  | { readonly kind: 'Friends'; readonly familyId: string; readonly name: string; readonly message: string }
  | { readonly kind: 'NeedsSignIn' }
  | { readonly kind: 'Failed'; readonly message: string };

export const JoinAnyText = {
  /** Neither a group nor a family has this code. */
  NOT_FOUND: "That invite code isn't valid. Check it, or ask for a new one.",
  joinedFamily: (name: string): string => `You joined the family "${name}". You now share its meal plan and grocery list.`,
  joinedFriends: (name: string): string => `You joined the friend group "${name}". You now share its recipe box.`,
} as const;

const TRANSIENT = new Set(['unavailable', 'deadline-exceeded', 'cancelled', 'internal']);

/**
 * [joinGroup] is GroupsRepository.join; [joinFamily] is FamilyService.join (null when families aren't available, e.g.
 * signed out). A group answer other than "no such code" is final (expired, removed, full, offline, signed out).
 */
export async function joinAnyCode(
  input: string,
  joinGroup: (code: string) => Promise<GroupResult>,
  joinFamily: ((code: string) => Promise<string | JoinedFriendGroup>) | null,
): Promise<JoinAnyResult> {
  const r = await joinGroup(input);
  if (r.kind === 'Ok') return { kind: 'Group', group: r.group, message: r.message };
  if (r.kind === 'NeedsSignIn') return r;
  if (r.message !== FakeGroupsRemote.NOT_FOUND) return r;
  const code = InviteCodes.normalize(input);
  if (joinFamily === null || code === null) return { kind: 'Failed', message: JoinAnyText.NOT_FOUND };
  try {
    const j = await joinFamily(code);
    if (typeof j !== 'string') return { kind: 'Friends', familyId: j.familyId, name: j.name, message: JoinAnyText.joinedFriends(j.name) };
    return { kind: 'Family', name: j, message: JoinAnyText.joinedFamily(j) };
  } catch (e) {
    if (!(e instanceof FamilyException)) return { kind: 'Failed', message: JoinAnyText.NOT_FOUND };
    if (e.code === 'not-found' || e.code === 'invalid-argument') return { kind: 'Failed', message: JoinAnyText.NOT_FOUND };
    if (e.code === 'unauthenticated') return { kind: 'NeedsSignIn' };
    if (e.code !== null && TRANSIENT.has(e.code)) return { kind: 'Failed', message: GroupResults.OFFLINE_JOIN_MESSAGE };
    // Expired, already in five families, family full: the server's own fixed wording.
    return { kind: 'Failed', message: e.message };
  }
}

/**
 * The code box as the person types (Todd 2026-12-01: "clarify that the hyphen must be typed, too"): capitals, the
 * hyphen put in after four characters, at most 8 characters. A pasted link is left alone (normalize reads links).
 */
export function formatCodeInput(text: string): string {
  if (/[/:.]/.test(text)) return text;
  const raw = text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}
