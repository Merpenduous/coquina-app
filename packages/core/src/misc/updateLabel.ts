// The update label under Settings (Todd, 2026-12-02): "where it says the version you are on, can we make it additional
// dot version #? 12.01.26.1a (with the last number being hour ...) 12.01.26.1a (first update that hour) 12.01.26.1b
// (second update that hour)". The label is MM.DD.YY.<hour><letter>: the hour (0-23, no leading zero) and date of the
// publish in US Central time, so every phone shows the same label for the same update whatever its own time zone (an
// iPhone set to Pacific and an Android on Central used to show 23:47 Dec 1 and 01:47 Dec 2 for one update), and a
// letter for the order within that hour: a = the first update published on that channel in that hour, b = the second.
//
// The letter can't be worked out on a phone, so the release workflow works the label out when it publishes
// (tools/update-label.mjs, which runs THIS file in Node: keep it free of imports and of TypeScript-only syntax such as
// enums) and bakes it into the bundle as EXPO_PUBLIC_UPDATE_LABEL. It also starts the update's message with
// "[label] ", which is how the next publish in the same hour finds the letters already used.

/** The one time zone of the label: Todd is in Kentucky (Central). */
export const UPDATE_LABEL_TIME_ZONE = 'America/Chicago';

const HOUR = 3_600_000;

/** Day of month of the nth Sunday (n = 1, 2, ...) of a month (0-based), by the UTC calendar. */
const nthSunday = (year: number, month: number, n: number): number => {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay(); // 0 = Sunday
  return 1 + ((7 - first) % 7) + 7 * (n - 1);
};

/** US Central wall-clock time of an instant: UTC-6, and UTC-5 from 2:00 on the second Sunday of March to 2:00 on the
 * first Sunday of November (the US rules since 2007). Worked out by hand, not with Intl, so it is the same in Node, in
 * Hermes on any phone and in every test. */
export function centralTime(ms: number): { year: number; month: number; day: number; hour: number; minute: number } {
  const year = new Date(ms).getUTCFullYear(); // the DST dates are in March and November, far from a year's edge
  const dstStart = Date.UTC(year, 2, nthSunday(year, 2, 2), 8); // 2:00 CST = 08:00 UTC
  const dstEnd = Date.UTC(year, 10, nthSunday(year, 10, 1), 7); // 2:00 CDT = 07:00 UTC
  const offset = ms >= dstStart && ms < dstEnd ? -5 : -6;
  const d = new Date(ms + offset * HOUR);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

const p2 = (n: number): string => String(n).padStart(2, '0');

/** "12.02.26.1": the date and hour (0-23, no leading zero) of an instant in Central time, without the letter. */
export function updateLabelHour(ms: number): string {
  const c = centralTime(ms);
  return `${p2(c.month)}.${p2(c.day)}.${p2(c.year % 100)}.${c.hour}`;
}

/** 0 -> "a", 1 -> "b", ..., 25 -> "z", 26 -> "aa", 27 -> "ab" (like spreadsheet columns, so it never runs out). */
export function updateLetter(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** The inverse of [updateLetter]: "a" -> 0, "z" -> 25, "aa" -> 26; -1 when it isn't lowercase letters. */
export function updateLetterIndex(letters: string): number {
  if (!/^[a-z]+$/.test(letters)) return -1;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 96);
  return n - 1;
}

/** A label in an update message: "[12.02.26.1a] ..." (the letter may be missing when the list call failed). */
const LABEL_IN_MESSAGE = /\[(\d{2}\.\d{2}\.\d{2}\.\d{1,2})([a-z]*)\]/g;

/** The label of an update published at [ms], given the messages of the updates already on that channel (any order,
 * any number; messages without a label are ignored). The letter comes after the highest letter already used in the
 * same Central hour: a for the first. [earlier] null means the list couldn't be read: the label then has no letter,
 * rather than a letter that might repeat one. */
export function nextUpdateLabel(ms: number, earlier: readonly string[] | null): string {
  const hour = updateLabelHour(ms);
  if (earlier === null) return hour;
  let highest = -1;
  for (const message of earlier) {
    for (const m of message.matchAll(LABEL_IN_MESSAGE)) {
      if (m[1] === hour) highest = Math.max(highest, updateLetterIndex(m[2] ?? ''));
    }
  }
  return hour + updateLetter(highest + 1);
}

/** The messages in `eas update:list --branch <name> --json` output: {currentPage: [{message, group, ...}]} today, read
 * loosely (any `message` string anywhere) so a change in the CLI's shape doesn't lose them. null when it isn't JSON. */
export function updateListMessages(json: string): string[] | null {
  let parsed: unknown;
  try {
    // The CLI may print a line or two before the JSON: start at the first brace.
    const start = json.indexOf('{');
    parsed = JSON.parse(start > 0 ? json.slice(start) : json);
  } catch {
    return null;
  }
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'message' && typeof x === 'string') out.push(x);
        else walk(x);
      }
    }
  };
  walk(parsed);
  return out;
}

/** What Settings shows under the account: "Coquina 2.0.0 (1012) · update 12.02.26.1a".
 * - [embedded]: the build's own code is running (no over-the-air update applied): "Coquina 2.0.0 (1012) · built in".
 * - an update with a [label] (published by the release workflow from 2026-12-02): that label.
 * - an older update without one: its [createdAt] as the Central date and hour, without a letter.
 * [name] is "Coquina 2.0.0 (1012)", or "Coquina 2.0.0" where the build number can't be read. */
export function versionLineText(name: string, run: { embedded: boolean; label?: string | null; createdAt?: Date | number | null }): string {
  if (run.embedded) return `${name} · built in`;
  const label = run.label?.trim();
  if (label) return `${name} · update ${label}`;
  const at = run.createdAt instanceof Date ? run.createdAt.getTime() : run.createdAt;
  if (typeof at === 'number' && Number.isFinite(at)) return `${name} · update ${updateLabelHour(at)}`;
  return `${name} · built in`;
}

/** The longest version string feedback and the Adapt consent record may carry (firestore.rules: feedbackOk and the
 * consents rule, `appVersion.size() <= 40`; FeedbackLimits.APP_VERSION_MAX). */
export const DIAGNOSTIC_VERSION_MAX = 40;

/** What feedback and the other records the app sends say about the code that is running (Todd, 2026-12-02: "update the
 * label in feedback"), in the words Settings uses: "2.0.0 (1013) · update 12.02.26.9a", "2.0.0 (1013) · built in".
 * [version] is "2.0.0 (1013)", or "2.0.0" where the build number can't be read. It goes in the existing `appVersion`
 * field, so no rules change: should it ever pass the rules' 40 characters, the version alone is sent rather than a
 * clipped label. */
export function diagnosticVersionText(version: string, run: { embedded: boolean; label?: string | null; createdAt?: Date | number | null }): string {
  const v = version.trim() === '' ? '2.0.0' : version.trim();
  const full = versionLineText(v, run);
  if (full.length <= DIAGNOSTIC_VERSION_MAX) return full;
  return v.length <= DIAGNOSTIC_VERSION_MAX ? v : v.substring(0, DIAGNOSTIC_VERSION_MAX);
}
