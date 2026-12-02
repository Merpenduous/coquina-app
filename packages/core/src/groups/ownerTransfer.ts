// Make owner (Todd, 2026-12-02: "make a 'designate owner' button on the current owner, and it would make another person
// the owner/manager of the group"; the website's Designate owner, and here a "Make owner" on each other member's row).
// One server callable for every kind of group that has an owner (Merpenduous/coquina firebase/functions/owners.js):
//   transferGroupOwner({groupId, newOwnerUid, kind}) -> {groupId, kind, ownerUid, previousOwnerUid, already}
// Family and Friend Group: families/{fid}; Cooking Class: groups/{g}. Only the current owner may call it, for a current
// member who isn't them; the screens follow the live docs afterwards, so nothing here changes local state.
// Same words as the website (web/src/views/owner_transfer.js).

export type OwnedGroupKind = 'family' | 'friends' | 'class';

export const OwnerTransfer = {
  CALLABLE: 'transferGroupOwner',

  /** Show "Make owner" on [memberUid]'s row: only to the current owner, never on their own row. */
  canOffer(ownerUid: string | null | undefined, me: string | null | undefined, memberUid: string): boolean {
    return typeof me === 'string' && me !== '' && ownerUid === me && memberUid !== me;
  },

  /** The callable's input. */
  request(kind: OwnedGroupKind, groupId: string, newOwnerUid: string): { groupId: string; newOwnerUid: string; kind: OwnedGroupKind } {
    return { groupId, newOwnerUid, kind };
  },

  confirmTitle: (name: string): string => `Make ${name} the owner?`,

  /** What the new owner takes on (a Friend Group and a Cooking Class have no approval queue). */
  confirmBody(kind: OwnedGroupKind): string {
    if (kind === 'family') return "You'll become a regular member and they'll approve recipes and manage the family.";
    if (kind === 'friends') return "You'll become a regular member and they'll manage the group: invite people in Coquina and remove members.";
    return "You'll become a regular member and they'll run the group: rename it, make invite codes and remove members.";
  },

  confirmButton: (name: string): string => `Make ${name} the owner`,

  done: (name: string): string => `${name} is the owner now.`,

  /** An older server without the callable answers not-found for the function itself. */
  NOT_READY: "Making someone else the owner isn't ready yet. Try again after the next update.",
} as const;
