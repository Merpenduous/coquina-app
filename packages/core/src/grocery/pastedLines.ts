// Several items pasted at once (bug hunt p4, 2026-12-03). No imports beyond strings, so the List, the Pantry and the
// website (through coquina-core.ref) can all use it.
import { kotlinTrim } from '../kotlin/strings';

/** Bug hunt p4 (2026-12-03): a list pasted into an add box (the List's, the Pantry's, the website's) became ONE item
 * holding every line ("Cereal / Ground turkey / ... / Oranges", 19 lines under one checkbox). Each line is its own item
 * now, without the bullet or number it was pasted with; empty lines go. More than CONFIRM_OVER lines asks first. */
export const PastedLines = {
  /** More lines than this ask "Add N items?" first. */
  CONFIRM_OVER: 3,

  /** text's items, one per line: trimmed, bullets ("•", "- ", "* ", "+ ", "– ", checkboxes "[ ]" / "☐") and list
   * numbers ("1.", "2)") taken off, empty ones dropped. One plain line gives itself, trimmed. */
  split(text: string): string[] {
    const out: string[] = [];
    for (const line of String(text ?? '').split(/\r\n|[\r\n\u2028\u2029\u0085]/)) {
      let l = kotlinTrim(line);
      for (let i = 0; i < 3; i++) {
        const before = l;
        l = l
          .replace(/^[•·◦▪▫‣⁃●○■□☐☑☒✓✔➤►▸→]\s*/u, '')
          .replace(/^[-*+–—](?:\s+|$)/u, '')
          .replace(/^\[[ xX✓✔]?\]\s*/u, '')
          .replace(/^\(?\d{1,3}[.)]\s+/u, '');
        l = kotlinTrim(l);
        if (l === before) break;
      }
      if (l !== '') out.push(l);
    }
    return out;
  },

  /** Ask before adding them all (more than CONFIRM_OVER). */
  needsConfirm: (lines: readonly string[]): boolean => lines.length > PastedLines.CONFIRM_OVER,
  /** The question: "Add 19 items?". */
  confirmTitle: (n: number): string => `Add ${n} items?`,
  /** Under the question: the first few, "Cereal, Ground turkey, Red onions and 16 more". */
  confirmBody: (lines: readonly string[]): string => {
    const shown = lines.slice(0, 3).join(', ');
    return lines.length > 3 ? `${shown} and ${lines.length - 3} more` : shown;
  },
  /** The confirming button. */
  confirmButton: (n: number): string => `Add ${n}`,
};
