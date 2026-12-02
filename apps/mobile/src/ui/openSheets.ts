// Which sheets (pop-up menus, dialogs, prompts) are open right now, anywhere in the app. Open to the meal I'm about to
// cook (ui/mealtime.ts) never jumps to a recipe while one is: the person is in the middle of something.
import { useEffect } from 'react';

let open = 0;

/** Counts this sheet as open while [visible]. */
export function useSheetOpen(visible: boolean): void {
  useEffect(() => {
    if (!visible) return;
    open += 1;
    return () => {
      open -= 1;
    };
  }, [visible]);
}

/** True while any sheet that counts itself is open. */
export const anySheetOpen = (): boolean => open > 0;
