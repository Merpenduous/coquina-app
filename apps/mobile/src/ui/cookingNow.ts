// A Cook timer left running (bug hunt 2026-12-02: leave Cook mode with a timer going and nothing shows it until it
// rings, and going back into Cook mode starts at step 1). Cook mode notes which recipe and step started the timers;
// the recipe page and the shell show a chip while any is running (TimerChip), and a tap goes back to that step.
import { MutableStateFlow } from '@coquina/core';
import { timers } from '../services/notifications';

export interface CookingNow {
  readonly recipeId: string;
  readonly title: string;
  /** The step (0-based) the last timer was started on. */
  readonly step: number;
  /** One of your own recipes (the shell can open it); a family or group box recipe only shows the chip on its page. */
  readonly own: boolean;
}

export const cookingNow = new MutableStateFlow<CookingNow | null>(null);

// Every timer gone (stopped, dismissed): nothing is cooking any more.
timers.timers.subscribe((list) => {
  if (list.length === 0 && cookingNow.value !== null) cookingNow.value = null;
});
