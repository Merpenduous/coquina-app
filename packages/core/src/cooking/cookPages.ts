// Cook mode's pages (apps/mobile/src/ui/screens/CookScreen.tsx). Todd (2026-12-29): "Add a step 1 when you go into
// cooking mode that is 'Gather your ingredients' and have it show everything you need."
//
// A recipe with ingredients opens on that page. It COUNTS as Step 1: the recipe's own first step is Step 2 and the
// total is one more, everywhere a step number is shown or spoken (the progress line, a timer's "(step 3)", hands-free
// "step 3" and "read step 2", Cook Together's "Step 2 of 10"). A recipe with no ingredients has no such page and is
// numbered as before.
//
// Two numbers, kept apart on purpose:
//   page  what is on screen: 0..pages-1, and pages itself is "You made it!". The gather page, when there is one, is 0.
//   step  an index into the recipe's own steps (0-based). Timer keys and the "back to cooking" chip keep using this,
//         so a timer started before this change, or on another phone, still belongs to the same step.
import { kotlinTrim } from '../kotlin/strings';
import { OptionalIngredients } from '../model/optionalIngredients';
import { displayFull, type Ingredient, type UnitSystem } from '../model/units';
import { IngredientFormatter } from '../units/units';
import { CookTogetherLimits } from '../cooktogether/cookTogether';

/** One ingredient on the gather page. */
export interface GatherLine {
  /** Its index in the recipe's stored list: what a tick is kept under. */
  readonly index: number;
  /** "1½ cups" at the servings and units chosen; '' when the line has no amount. */
  readonly amount: string;
  /** The whole line as shown and read aloud: "1½ cups flour, sifted". */
  readonly text: string;
  readonly optional: boolean;
}

/** The lines under one of the recipe's own headings ("For the sauce"); null = no heading. */
export interface GatherSection {
  readonly section: string | null;
  readonly lines: readonly GatherLine[];
}

/** Where a cook is, for Cook Together's progress record. */
export interface TogetherStep {
  readonly step: number;
  readonly total: number;
}

export interface CookPages {
  /** The first page is "Gather your ingredients". */
  readonly gather: boolean;
  /** Pages before "You made it!": the recipe's steps, plus one for the gather page. */
  readonly pages: number;
  /** The recipe's own steps. */
  readonly steps: number;
}

const blank = (i: Ingredient): boolean => kotlinTrim(i.raw) === '' && kotlinTrim(i.name) === '';

export const CookPages = {
  /** The page's title, on screen and read aloud. */
  GATHER_TITLE: 'Gather your ingredients',

  /**
   * Everything to get out, in the recipe's order, under the recipe's own section headings (a heading shows again if
   * the recipe comes back to it; nothing is reordered). Amounts are at [factor] servings in [units], as the recipe page
   * shows them. An optional ingredient is marked; one switched off is left out (the cook said to skip it this time), as
   * are empty lines.
   */
  gatherList(ingredients: readonly Ingredient[], factor: number, units: UnitSystem): GatherSection[] {
    const out: { section: string | null; lines: GatherLine[] }[] = [];
    ingredients.forEach((ing, index) => {
      if (blank(ing) || !OptionalIngredients.isOn(ing)) return;
      const heading = ing.section === null || kotlinTrim(ing.section) === '' ? null : kotlinTrim(ing.section);
      const shown = IngredientFormatter.display(ing, factor, units);
      let last = out[out.length - 1];
      if (last === undefined || last.section !== heading) {
        last = { section: heading, lines: [] };
        out.push(last);
      }
      last.lines.push({ index, amount: shown.amountText, text: displayFull(shown), optional: ing.optional === true });
    });
    return out;
  },

  /** How many ingredients the list holds. */
  count: (list: readonly GatherSection[]): number => list.reduce((n, s) => n + s.lines.length, 0),

  /** Cook mode's pages for a recipe with [steps] steps and [gatherCount] ingredients to gather (0 = no gather page). */
  of(steps: number, gatherCount: number): CookPages {
    const gather = gatherCount > 0;
    const n = Math.max(0, steps);
    return { gather, steps: n, pages: n + (gather ? 1 : 0) };
  },

  isGather: (p: CookPages, page: number): boolean => p.gather && page === 0,

  /** "You made it!" */
  isMadeIt: (p: CookPages, page: number): boolean => page >= p.pages,

  /** The recipe step a page shows; null on the gather page and on "You made it!". */
  stepOf(p: CookPages, page: number): number | null {
    if (CookPages.isGather(p, page) || page < 0 || page >= p.pages) return null;
    return page - (p.gather ? 1 : 0);
  },

  /** The page that shows recipe step [step]. */
  pageOf: (p: CookPages, step: number): number => step + (p.gather ? 1 : 0),

  /** The number a page goes by, on screen and aloud: the gather page is 1, so the recipe's first step is 2. */
  number: (page: number): number => page + 1,

  /** The step number a timer started on recipe step [step] carries ("Simmer (step 3)"): the one on screen. */
  timerStepNumber: (p: CookPages, step: number): number => CookPages.number(CookPages.pageOf(p, step)),

  /** The line over a step: "Step 2 of 9". */
  progressLabel(p: CookPages, page: number): string {
    if (p.pages === 0) return 'No steps';
    return `Step ${CookPages.number(Math.min(Math.max(0, page), p.pages - 1))} of ${p.pages}`;
  },

  /**
   * The page Cook mode opens on. A new cook opens on the first page (the gather page when there is one). Coming back
   * to a cook that is under way ([resumeStep]: the recipe step its running timer was started on, or a later step asked
   * for) opens on that step, never on the gather page.
   */
  start(p: CookPages, resumeStep: number | null): number {
    if (resumeStep === null || p.steps === 0) return 0;
    return CookPages.pageOf(p, Math.max(0, Math.min(resumeStep, p.steps - 1)));
  },

  /** The last page before "You made it!" (its "Last step" button). */
  last: (p: CookPages): number => Math.max(0, p.pages - 1),

  /** What hands-free reads for the gather page: the title, then each line ("Optional:" before an optional one). */
  gatherSpoken(list: readonly GatherSection[]): string {
    const lines = list.flatMap((s) => [
      ...(s.section === null ? [] : [s.section]),
      ...s.lines.map((l) => (l.optional ? `Optional: ${l.text}` : l.text)),
    ]);
    return [CookPages.GATHER_TITLE, ...lines].join('. ');
  },

  /** "3 of 12 gathered", under the title. */
  gatheredLabel: (ticked: number, total: number): string => `${Math.min(ticked, total)} of ${total} gathered`,

  /**
   * A page as Cook Together's progress record {step, totalSteps} (0-based step; the host's row says "Step step+1 of
   * totalSteps"). The gather page is counted, so the host's row says what the cook's own screen says: gathering is
   * "Step 1 of 10" and the recipe's first step "Step 2 of 10". An older version, which has no gather page, keeps
   * writing "Step 1 of 9" for the recipe's first step, which is what ITS screen says; each row is right for its cook,
   * whichever version the host has, because the label is made from the two numbers alone.
   *
   * The server's rule is 0 <= step <= totalSteps <= 200 (CookTogetherLimits.maxSteps). A recipe of exactly 200 steps
   * has no room for one more, so there the gather page is not counted: gathering and the first step both go as step 0
   * of 200.
   */
  together(p: CookPages, page: number): TogetherStep {
    if (p.pages <= CookTogetherLimits.maxSteps) return { step: Math.max(0, Math.min(page, p.pages)), total: p.pages };
    const total = Math.min(p.steps, CookTogetherLimits.maxSteps);
    return { step: Math.max(0, Math.min(page - (p.gather ? 1 : 0), total)), total };
  },
};
