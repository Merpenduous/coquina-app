// Small wording helpers the app and the website share (bug hunt p4, 2026-12-03): a count with its noun ("1 recipe",
// "953 recipes", never "1 recipes"), and the big letter a recipe tile shows when it has no photo.

/** "1 recipe", "2 recipes", "1,240 recipes": the count (grouped as en-US) and the noun, singular for exactly 1.
 * many: the plural when it is not one + "s" ("1 dish", "2 dishes"). */
export function countNoun(n: number, one: string, many: string = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** The letter on a recipe tile with no photo: the title's first letter or digit, upper case ("[test] Toast" -> "T",
 * "(Mom's) chili" -> "M", "7-layer dip" -> "7"). Leading brackets, quotes, punctuation and emoji are skipped; a title
 * with no letter or digit at all shows its first character, and an empty one "?". */
export function tileLetter(title: string): string {
  const t = title.trim();
  const m = /[\p{L}\p{N}]/u.exec(t);
  if (m !== null) return m[0].toLocaleUpperCase();
  const first = Array.from(t)[0];
  return first === undefined ? '?' : first;
}
