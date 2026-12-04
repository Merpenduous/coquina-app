// The name other people see for a person (2026-12-04, Todd: "fix anything that needs fixing" after the Ideas board fix):
// the first word of the account's name from its Google or Apple sign-in, or a neutral label when the sign-in has no
// name. Never any part of an email address: before this, groups, meal trains and the website's group shares fell back
// to the part of the email before the @ ("toddclark" from toddclark@...), which every other member could read.
// Used for a group's member and owner names, a meal train volunteer's name and an idea's poster (IdeaLimits.firstName).
// The website uses the same functions (web/src through coquina-core.ref); the server's family and group join callables
// carry a port of firstName (coquina firebase/functions/lib/personName.js, with a parity test against this file).

/** Shown for a person whose sign-in has no name (and for a stored idea name that came from an email address). */
export const NO_NAME = 'A Coquina cook';

export const PersonNames = {
  /** Longest first name kept (the Ideas board's rule allows 30; group and family member names allow 60). */
  maxLength: 30,

  /** The first word of a sign-in display name ("Sam Example" -> "Sam"), cut to maxLength. No name, or a name with an @
   * in it (some sign-ins put the email there), -> [fallback]. */
  firstName(displayName: string | null | undefined, fallback: string = NO_NAME): string {
    const n = (typeof displayName === 'string' ? displayName : '').trim().split(/\s+/)[0] ?? '';
    if (n === '' || n.includes('@')) return fallback;
    return n.length > PersonNames.maxLength ? n.substring(0, PersonNames.maxLength) : n;
  },
};
