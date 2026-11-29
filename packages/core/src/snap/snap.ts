// Port of coquina_flutter lib/domain/snap/snap.dart (Todd's change 1.0.10: "Snap a picture of handwritten" and "... of
// cookbook"). The pure part: deciding whether the text the phone read is clean enough to structure here (no advanced
// feature used), and turning the scan answer (the server's "scan" kind) into a draft. Amounts are never invented:
// unclear lines keep their [?] and are named in the recipe's notes for the cook to check.
//
// Dart's RegExp is JavaScript's, so the patterns carry over unchanged; Dart's trim also drops U+0085, so dartTrim.
import { PasteSplitter, type RecipeDraft } from '../parse/parsing';

export type SnapMode = 'handwritten' | 'cookbook';

export const SnapModes = {
  values: ['handwritten', 'cookbook'] as const,
  label: (m: SnapMode): string => (m === 'handwritten' ? 'Handwritten card' : 'Cookbook page'),
  wire: (m: SnapMode): string => m,
  fromWire: (w: string | null | undefined): SnapMode => (w === 'handwritten' ? 'handwritten' : 'cookbook'),
};

/** A draft from a scan, with what the cook should check. */
export interface SnapResult {
  readonly draft: RecipeDraft;
  /** Notes for the recipe (the card's own notes, then "Check: ..."). */
  readonly notes: string;
  /** Lines marked as hard to read. */
  readonly unsure: number;
  /** Structured on the phone (no advanced feature used). */
  readonly local: boolean;
}

export const snapResult = (draft: RecipeDraft, o: { notes?: string; unsure?: number; local?: boolean } = {}): SnapResult => ({
  draft,
  notes: o.notes ?? '',
  unsure: o.unsure ?? 0,
  local: o.local ?? false,
});

/** Dart's FormatException: the scan answer is not a draft. */
export class SnapFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormatException';
  }
}

/** The share of a line's characters that are letters or digits. */
function wordy(line: string): number {
  const t = line.replace(/\s/g, '');
  if (t.length === 0) return 1;
  return (t.match(/[A-Za-z0-9]/g)?.length ?? 0) / t.length;
}

function servingsOf(s: string): number | null {
  const m = /^\s*(\d{1,3})\s*$/.exec(s) ?? /(?:serves|servings?)\D{0,3}(\d{1,3})/i.exec(s);
  return m === null ? null : parseInt(m[1]!, 10);
}

/** Dart String.trim: JavaScript's whitespace plus U+0085 (NEL). */
const dartTrim = (s: string): string => s.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const SnapText = {
  /** The text the phone read, structured here when it is clean: a title, at least two ingredients and a step, and
   * hardly any garbled lines. Null = messy: let advanced features structure it. */
  local(text: string): SnapResult | null {
    const lines = text.split('\n').map((l) => dartTrim(l)).filter((l) => l.length > 0);
    if (lines.length < 4) return null;
    const garbled = lines.filter((l) => l.length > 3 && wordy(l) < 0.6).length;
    if (garbled / lines.length > 0.15) return null;
    let d: RecipeDraft;
    try {
      d = PasteSplitter.split(lines.join('\n'));
    } catch {
      return null;
    }
    if (dartTrim(d.title).length === 0 || d.ingredients.length < 2 || d.steps.length === 0) return null;
    return snapResult(d, { local: true });
  },

  /** The scan payload: mode, the phone's text, and (base64 JPEG) photos. */
  payload: (mode: SnapMode, text: string, imagesBase64: readonly string[]): string =>
    JSON.stringify({
      mode,
      text: text.length > 8000 ? text.substring(0, 8000) : text,
      images: imagesBase64.map((b) => ({ mediaType: 'image/jpeg', data: b })),
    }),

  /** The server's scan answer as a draft. Throws SnapFormatError when it isn't one (or isn't JSON at all). */
  fromAnswer(answerJson: string): SnapResult {
    let j: unknown;
    try {
      j = JSON.parse(answerJson);
    } catch (e) {
      throw new SnapFormatError(String(e));
    }
    if (!isMap(j)) throw new SnapFormatError('not an object');
    const lines = (v: unknown): [string, boolean][] =>
      Array.isArray(v)
        ? v
            .filter((e): e is Record<string, unknown> => isMap(e) && typeof e['text'] === 'string' && dartTrim(e['text'] as string).length > 0)
            .map((e) => [dartTrim(e['text'] as string), e['unsure'] === true])
        : [];
    const str = (v: unknown): string => dartTrim(typeof v === 'string' ? v : '');
    const ing = lines(j['ingredients']);
    const steps = lines(j['steps']);
    const title = str(j['title']);
    const servings = str(j['servings']);
    const cardNotes = str(j['notes']);
    const unclear = Array.isArray(j['unclear'])
      ? (j['unclear'] as unknown[]).filter((u): u is string => typeof u === 'string' && dartTrim(u).length > 0).map((u) => dartTrim(u))
      : [];
    const mark = ([text, unsure]: [string, boolean]): string => (unsure && !text.includes('[?]') ? `${text} [?]` : text);
    const unsure = ing.filter((l) => l[1]).length + steps.filter((l) => l[1]).length;
    const n = servingsOf(servings);
    const check = [...unclear, ...(unsure > 0 ? [`${unsure === 1 ? 'the line' : `the ${unsure} lines`} marked [?]`] : [])];
    const notes = [...(cardNotes.length > 0 ? [cardNotes] : []), ...(check.length > 0 ? [`Check: ${check.join('; ')}.`] : [])].join('\n\n');
    return snapResult(
      {
        title: title.length === 0 ? 'Scanned recipe' : title,
        description: '',
        servings: n,
        yieldText: n === null && servings.length > 0 ? servings : null,
        prepMinutes: null,
        cookMinutes: null,
        totalMinutes: null,
        ingredients: ing.map(mark),
        steps: steps.map(mark),
      },
      { notes, unsure },
    );
  },
};
