// Port of coquina_flutter lib/domain/cooking/voice_commands.dart. Todd's change (1.0.6): hands-free Cook mode ("say
// next step or step 3", "read step 2 to me"). What was heard becomes one of these commands; anything else is ignored,
// so kitchen chatter does nothing. 1.0.22 added the fixed phrase list for the offline engine; 1.0.26 timers, the
// ingredient list, pause and read again.
import { dartIntTryParse } from '../tidy/tidyFilters';

export type VoiceCommand =
  /** "next", "next step", "go on" */
  | { readonly kind: 'Next' }
  /** "back", "previous step", "go back" */
  | { readonly kind: 'Back' }
  /** "step 3", "go to step three" (1-based, as on screen) */
  | { readonly kind: 'GoTo'; readonly step: number }
  /** "read step 2" (step set) or "read it" / "repeat" (step null = the one on screen) */
  | { readonly kind: 'Read'; readonly step: number | null }
  /** "stop", "quiet", "pause": stops reading aloud */
  | { readonly kind: 'Quiet' }
  /** "start timer": the first time on the step on screen */
  | { readonly kind: 'StartTimer' }
  /** "stop timer" / "cancel the timer": the newest running timer */
  | { readonly kind: 'StopTimer' }
  /** "ingredients" / "read the ingredients" */
  | { readonly kind: 'Ingredients' };

const WORDS: Readonly<Record<string, number>> = {
  one: 1, won: 1, first: 1,
  two: 2, to: 2, too: 2, second: 2,
  three: 3, third: 3, tree: 3,
  four: 4, for: 4, fourth: 4,
  five: 5, fifth: 5,
  six: 6, sixth: 6,
  seven: 7, seventh: 7,
  eight: 8, ate: 8, eighth: 8,
  nine: 9, ninth: 9,
  ten: 10, tenth: 10,
  eleven: 11, eleventh: 11,
  twelve: 12, twelfth: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

const numberOf = (w: string): number | null => dartIntTryParse(w.replace(/(st|nd|rd|th)$/, '')) ?? (Object.hasOwn(WORDS, w) ? WORDS[w]! : null);

/** The step number right after "step" in words, or null. */
function stepNumber(words: readonly string[]): number | null {
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i] === 'step' || words[i] === 'steps' || words[i] === 'number') {
      const n = numberOf(words[i + 1]!);
      if (n !== null && n > 0) return n;
    }
  }
  return null;
}

export const VoiceCommands = {
  /** One recognizer result (it may offer several guesses; the first that is a command wins: see parseAny). */
  parse(heard: string): VoiceCommand | null {
    const w = heard.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter((s) => s !== '');
    if (w.length === 0) return null;
    const set = new Set(w);
    const has = (...xs: string[]): boolean => xs.some((x) => set.has(x));
    const n = stepNumber(w);
    // Timers and the ingredient list come first ("stop the timer" is not "stop reading").
    if (has('timer', 'timers')) {
      if (has('stop', 'cancel', 'end')) return { kind: 'StopTimer' };
      if (has('start', 'set', 'begin')) return { kind: 'StartTimer' };
      return null;
    }
    if (has('ingredients', 'ingredient')) return { kind: 'Ingredients' };
    if (has('pause')) return { kind: 'Quiet' };
    if (has('read', 'repeat', 'say', 'again')) return { kind: 'Read', step: n };
    if (has('stop', 'quiet', 'shush', 'silence')) return { kind: 'Quiet' };
    if (n !== null) return { kind: 'GoTo', step: n };
    if (has('next', 'forward') || (set.has('go') && set.has('on'))) return { kind: 'Next' };
    if (has('back', 'previous', 'last')) return { kind: 'Back' };
    return null;
  },

  /** Every phrase the offline engine (for phones with no speech recognizer) may hear. Each one parses to a command. */
  phrases(): string[] {
    const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
      'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
    return [
      'next', 'next step', 'go on', 'forward',
      'back', 'go back', 'previous', 'previous step', 'last step',
      'read it', 'read this step', 'read the step', 'repeat', 'repeat that', 'say it again', 'again', 'read again',
      'stop', 'quiet', 'be quiet', 'silence', 'pause',
      'start timer', 'start the timer', 'set timer', 'set a timer', 'stop timer', 'stop the timer', 'cancel timer',
      'cancel the timer', 'ingredients', 'read the ingredients', 'read ingredients',
      ...numbers.flatMap((n) => [`step ${n}`, `go to step ${n}`, `read step ${n}`]),
    ];
  },

  parseAny(guesses: Iterable<string>): VoiceCommand | null {
    for (const g of guesses) {
      const c = VoiceCommands.parse(g);
      if (c !== null) return c;
    }
    return null;
  },
};
