// The first-run Welcome steps as places the person can be (apps/mobile/src/ui/screens/WelcomeScreen.tsx), and where
// Android's Back goes from each. Bug hunt 2026-12-02: Back on "Cook with family and friends" or on the starter's
// "2 of 3" left the app, and opening it again started over at Welcome with every pick gone. Now Back goes one step
// back (core misc/shellBack.ts: the screen on show answers first), only Back on Welcome itself leaves, and the step
// reached is kept in settings (first_run_step) so the app opens where the person was.

/** Welcome, sign-in, "How do you use Coquina?", the herb & spice starter, the sample recipes. */
export type FirstRunPlace = 'WELCOME' | 'SIGN_IN' | 'EXPERIENCE' | 'STARTER' | 'SAMPLES';

export const FIRST_RUN_PLACES: readonly FirstRunPlace[] = ['WELCOME', 'SIGN_IN', 'EXPERIENCE', 'STARTER', 'SAMPLES'];

export const FirstRunSteps = {
  /** The stored step, or Welcome when none (or one this version doesn't know). */
  parse(stored: string | null | undefined): FirstRunPlace {
    return FIRST_RUN_PLACES.find((p) => p === stored) ?? 'WELCOME';
  },

  /**
   * A step from the longer first run (before 2026-12-07) that this version no longer shows: a phone that opens on one
   * (left mid-way, then updated) finishes first run at once, with nothing more to ask. Welcome and sign-in still show.
   */
  finishesAtOnce(at: FirstRunPlace): boolean {
    return at !== 'WELCOME' && at !== 'SIGN_IN';
  },

  /**
   * One step back from [at]; null = Back leaves the app (Welcome, the first step). [starterSkipped]: the person's
   * Experience hides the Pantry or the starter, so the samples come straight after it. The starter's own pages step
   * back inside it first; this is its first page's Back.
   */
  back(at: FirstRunPlace, starterSkipped: boolean): FirstRunPlace | null {
    switch (at) {
      case 'WELCOME':
        return null;
      case 'SIGN_IN':
        return 'WELCOME';
      case 'EXPERIENCE':
        return 'SIGN_IN';
      case 'STARTER':
        return 'EXPERIENCE';
      case 'SAMPLES':
        return starterSkipped ? 'EXPERIENCE' : 'STARTER';
    }
  },
};
