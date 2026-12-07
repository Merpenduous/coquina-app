// Todd 2026-12-01 (item 8): "Standardize ingredients" on one recipe. The server's `standardize` kind (1 use) rewrites
// the ingredient lines in the house style ("1/2 cup", tbsp, digits) and puts them in the order the steps use them,
// within each section; every answer line names its place in the payload ("from"). The server's guards already put
// back any line whose numbers, units or diet words changed; this side checks the order again, builds the new list for
// the review, and applies it only when the person saves. Steps keep their text; their ingredient links are redone.
import type { AiResult } from '../cloud/cloudContracts';
import { copyRecipe, type Recipe } from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';
import type { Ingredient } from '../model/units';
import { IngredientParser, StepLinker } from '../parse/parsing';
import { FunctionsAiGateway } from './functionsAiGateway';

/** One line of the review: the new text and the line it came from. */
export interface StandardizedLine {
  readonly before: string;
  readonly after: string;
  readonly from: number;
}

export type StandardizeAnswer =
  | { readonly kind: 'ok'; readonly lines: readonly StandardizedLine[]; readonly changes: readonly string[] }
  /** Nothing to change (the server gave the use back). */
  | { readonly kind: 'unchanged' }
  /** Not done: the message says why (offline, limit, not switched on, an error). No use was counted. */
  | { readonly kind: 'failed'; readonly message: string };

const lineOf = (i: Ingredient): string => (i.raw.trim() === '' ? i.name : i.raw);

export const StandardizeIngredients = {
  failedMessage: "Couldn't standardize the ingredients right now. No AI help was used.",
  unchangedMessage: 'The ingredients already follow the house style. No AI help was used.',

  /** {"title", "ingredients": [lines], "steps": [text]}, plus "sections" (one per line) when a line has a heading. */
  payload(r: Recipe): string {
    const sections = r.ingredients.map((i) => (i.section === null ? '' : i.section.trim()));
    return JSON.stringify({
      title: r.title,
      ingredients: r.ingredients.map(lineOf),
      steps: r.steps.map((s) => s.text),
      ...(sections.some((s) => s !== '') ? { sections } : {}),
    });
  },

  answer(r: Recipe, result: AiResult): StandardizeAnswer {
    if (result.kind === 'LimitReached') return { kind: 'failed', message: result.message };
    if (result.kind === 'Error') return { kind: 'failed', message: result.message || StandardizeIngredients.failedMessage };
    return StandardizeIngredients.parse(r, result.text);
  },

  /** The server's answer as review lines; failed for a stub or anything that doesn't line up with the recipe. */
  parse(r: Recipe, text: string): StandardizeAnswer {
    let o: unknown;
    try {
      o = JSON.parse(text);
    } catch {
      return { kind: 'failed', message: StandardizeIngredients.failedMessage };
    }
    if (o === null || typeof o !== 'object') return { kind: 'failed', message: StandardizeIngredients.failedMessage };
    const obj = o as Record<string, unknown>;
    if (obj['stub'] === true) return { kind: 'failed', message: FunctionsAiGateway.notOnYetMessage };
    if (obj['unchanged'] === true) return { kind: 'unchanged' };
    const items = Array.isArray(obj['ingredients']) ? (obj['ingredients'] as unknown[]) : [];
    const n = r.ingredients.length;
    const seen = new Set<number>();
    const lines: StandardizedLine[] = [];
    for (const it of items) {
      if (it === null || typeof it !== 'object') break;
      const from = (it as Record<string, unknown>)['from'];
      const line = (it as Record<string, unknown>)['line'];
      if (typeof from !== 'number' || !Number.isInteger(from) || from < 0 || from >= n || seen.has(from) || typeof line !== 'string') break;
      seen.add(from);
      lines.push({ before: lineOf(r.ingredients[from]!), after: line.trim() === '' ? lineOf(r.ingredients[from]!) : line.trim(), from });
    }
    const sectionOf = (i: number): string => r.ingredients[i]!.section ?? '';
    if (lines.length !== n || lines.some((l, at) => sectionOf(l.from) !== sectionOf(at))) {
      return { kind: 'failed', message: StandardizeIngredients.failedMessage };
    }
    if (lines.every((l, at) => l.from === at && l.after === l.before)) return { kind: 'unchanged' };
    const changes = Array.isArray(obj['changes']) ? (obj['changes'] as unknown[]).filter((c): c is string => typeof c === 'string').slice(0, 4) : [];
    return { kind: 'ok', lines, changes };
  },

  /** Undo: the ingredient list from before, with the steps' links redone against it. */
  restore(r: Recipe, ingredients: readonly Ingredient[]): Recipe {
    return copyRecipe(r, {
      ingredients: [...ingredients],
      steps: StepLinker.link(ingredients, r.steps),
      simplifiedSteps: r.simplifiedSteps === null ? null : StepLinker.link(ingredients, r.simplifiedSteps),
    });
  },

  /** The recipe with the reviewed list saved: each line re-read (keeping its section), and the steps' links redone. */
  apply(r: Recipe, lines: readonly StandardizedLine[]): Recipe {
    const ingredients = lines.map((l) => {
      const old = r.ingredients[l.from]!;
      return l.after === l.before ? old : OptionalIngredients.keepFlags(old, IngredientParser.parse(l.after, old.section));
    });
    return copyRecipe(r, {
      ingredients,
      steps: StepLinker.link(ingredients, r.steps),
      simplifiedSteps: r.simplifiedSteps === null ? null : StepLinker.link(ingredients, r.simplifiedSteps),
    });
  },
};
