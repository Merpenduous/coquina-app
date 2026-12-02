// The Recipes tab's "Have everything" filter. Todd (2026-12-01): "in recipes, add a filter at the top for recipes where
// you have everything you need to make it". Same matching as the old "You can make" Ready to cook list
// (WhatCanIMake with nothing short: a pantry mark per ingredient, low still counts as having it).
import type { PantryItem, Recipe } from '../model/models';
import { WhatCanIMake } from './whatCanIMake';

type Schedule = (f: () => void) => void;
const later: Schedule = (f) => void setTimeout(f, 0);

class Stale extends Error {}

export const HaveEverything = {
  /** The ids of the recipes the pantry fully covers. An empty pantry covers nothing. keepGoing runs once per recipe and
   * may throw to cancel. */
  readyIds(recipes: readonly Recipe[], pantry: readonly PantryItem[], keepGoing: () => void = () => {}): Set<string> {
    return new Set(WhatCanIMake.of(recipes, pantry, 0, keepGoing).map((m) => m.recipe.id));
  },

  /** The recipes whose id is in ready, in their order. */
  only<T extends { readonly id: string }>(recipes: readonly T[], ready: ReadonlySet<string>): T[] {
    return recipes.filter((r) => ready.has(r.id));
  },
};

/**
 * Works the ready ids out apart from the list, which never waits for it (a 1000-recipe box froze an old version). The
 * newest update wins: an older run stops at its next recipe and its answer is dropped.
 */
export class HaveEverythingRunner {
  private run = 0;
  constructor(
    private readonly onResult: (ready: ReadonlySet<string>) => void,
    private readonly schedule: Schedule = later,
  ) {}

  update(recipes: readonly Recipe[], pantry: readonly PantryItem[]): void {
    const run = ++this.run;
    this.schedule(() => {
      if (run !== this.run) return;
      let ready: Set<string>;
      try {
        ready = HaveEverything.readyIds(recipes, pantry, () => {
          if (run !== this.run) throw new Stale();
        });
      } catch {
        return;
      }
      if (run === this.run) this.onResult(ready);
    });
  }

  stop(): void {
    this.run++;
  }
}
