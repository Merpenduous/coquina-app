// Port of coquina_flutter lib/domain/safety/content_filter.dart. 1.0.13 store readiness (Play UGC policy, App Store
// 1.2): a simple word filter run on the phone before an idea, a group name or any other text other people will see is
// posted. Deliberately small: whole words (and endings for the strongest ones), letters and digits only, common
// look-alike digits read as letters. Reports and blocking catch what it misses; it is not a moderator.
//
// Kitchen words are safe on purpose: the ambiguous words only match on their own and the dish names are allowed first.

/** Match as the start of a word. */
const STEMS = ['fuck', 'shit', 'cunt', 'motherf', 'nigger', 'nigga', 'kike', 'wetback', 'tranny', 'whore', 'slut', 'bitch', 'porn', 'asshole', 'bullshit'];

/** Match only as the whole word. */
const WORDS = new Set([
  'dick', 'dicks', 'cock', 'cocks', 'pussy', 'fag', 'fags', 'faggot', 'spic', 'chink', 'rape', 'raped', 'rapist',
  'nazi', 'kys', 'bastard', 'twat', 'wank', 'wanker', 'dildo', 'cum', 'jizz', 'tits', 'boobs', 'nude', 'nudes',
]);

/** Food (and other ordinary) phrases containing a word above; taken out before checking. */
const ALLOWED = [
  'spotted dick', 'cock a leekie', 'cockaleekie', 'cock-a-leekie', 'faggots and peas', 'rapeseed', 'rape seed',
  'cumin', 'cumberland', 'cucumber', 'shitake', 'shittake',
];

const LOOK_ALIKE: Readonly<Record<string, string>> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };

export const ContentFilter = {
  /** Lower case, look-alikes read as letters, everything else a single space. */
  normalize(text: string): string {
    let b = '';
    for (const c of text.toLowerCase()) b += LOOK_ALIKE[c] ?? c;
    return ` ${b.replace(/[^a-z0-9]+/g, ' ').trim()} `;
  },

  /** True when text holds a word the filter refuses. */
  flags(text: string): boolean {
    let s = ContentFilter.normalize(text);
    for (const ok of ALLOWED) s = s.replaceAll(ContentFilter.normalize(ok), ' ');
    for (const w of s.split(' ')) {
      if (w === '') continue;
      if (WORDS.has(w)) return true;
      if (STEMS.some((stem) => w.startsWith(stem))) return true;
    }
    return false;
  },

  /** What the app says when flags is true. */
  message: "That has words Coquina doesn't allow in things other people see. Please reword it.",
};
