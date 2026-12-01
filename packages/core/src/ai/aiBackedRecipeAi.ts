// Port of coquina_flutter lib/services/ai/ai_backed_recipe_ai.dart (Kotlin core/ai/AiBackedRecipeAi.kt): the RecipeAi
// the screens use. Simplify goes to the server AI when it can and falls back to the offline rules (FakeRecipeAi)
// whenever the server can't help: signed out, offline, limit reached, an error, an answer that doesn't parse, or the
// server's model is still the stub ("stub": true). Clean-up, tags and substitutions stay local. Answers are read with
// kotlinx's strict parser (kx.parse), as Kotlin's non-lenient `Json`.
import type { AiGateway } from '../cloud/cloudContracts';
import { StandardizeIngredients, type StandardizeAnswer } from './standardizeIngredients';
import { kx, KxArray, KxLiteral, KxObject, type JsonElement } from '../kotlin/jsonElement';
import { kotlinIsBlank, kotlinTrim } from '../kotlin/strings';
import { copyRecipe, type Recipe } from '../model/models';
import { step, type Step } from '../model/units';
import { StepLinker } from '../parse/parsing';
import { FakeRecipeAi, fakeRecipeAi, type CleanUpResult, type RecipeAi } from './fakeRecipeAi';

const norm = (s: readonly Step[]): string => s.map((it) => it.text.toLowerCase().replace(/[^a-z0-9]+/g, '')).join('|');

export class AiBackedRecipeAi implements RecipeAi {
  constructor(
    private readonly gateway: AiGateway,
    private readonly local: RecipeAi = fakeRecipeAi,
  ) {}

  async simplify(recipe: Recipe): Promise<Step[]> {
    const answer = await this.gateway.ask('SIMPLIFY', AiBackedRecipeAi.simplifyPayload(recipe));
    if (answer.kind === 'Ok') {
      const steps = AiBackedRecipeAi.parseSteps(answer.text);
      if (steps !== null && AiBackedRecipeAi.acceptableStepCount(recipe.steps.length, steps.length)) return StepLinker.linkWithDetail(recipe.ingredients, steps);
    }
    return this.local.simplify(recipe);
  }

  /** Todd's change (1.0.26): "Go further". Kept only when the answer has at least one step, no more than now, and says
   * something different; otherwise null and nothing changes. */
  async simplifyFurther(recipe: Recipe, current: readonly Step[], pass: number): Promise<Step[] | null> {
    const base = AiBackedRecipeAi.simplifyPayload({ ...recipe, steps: [...current] });
    const payload = `${base.substring(0, base.length - 1)},"pass":${Math.min(Math.max(pass, 2), 3)}}`;
    const answer = await this.gateway.ask('SIMPLIFY', payload);
    if (answer.kind !== 'Ok') return null;
    const steps = AiBackedRecipeAi.parseSteps(answer.text);
    if (steps === null || !AiBackedRecipeAi.acceptableStepCount(current.length, steps.length)) return null;
    if (norm(steps) === norm(current)) return null;
    return StepLinker.linkWithDetail(recipe.ingredients, steps);
  }

  cleanUp(recipe: Recipe): Promise<CleanUpResult> {
    return this.local.cleanUp(recipe);
  }

  suggestTags(recipe: Recipe): Promise<string[]> {
    return this.local.suggestTags(recipe);
  }

  substitute(ingredientName: string): Promise<string | null> {
    return this.local.substitute(ingredientName);
  }

  /** Todd 2026-12-01 (item 8): one use on the server; nothing changes until the person saves the review. */
  async standardizeIngredients(recipe: Recipe): Promise<StandardizeAnswer> {
    const answer = await this.gateway.ask('STANDARDIZE', StandardizeIngredients.payload(recipe));
    return StandardizeIngredients.answer(recipe, answer);
  }

  /** Same rule as the server's `sensibleStepCount` (functions/lib/model.js). */
  static acceptableStepCount(original: number, simplified: number): boolean {
    // Todd 2026-12-01: 1 to 3 long steps may become up to 5 short ones (the server's stepRange).
    const most = original <= 3 ? 5 : original;
    return (original <= 0 && simplified >= 1) || (simplified >= 1 && simplified <= most && !(original >= 4 && simplified < 2));
  }

  /** {"title", "ingredients": [raw lines], "steps": [step text]} (kotlinx's compact text), plus "sections" (one heading
   * per step, "" for none) when any step has one (Todd 2026-12-01: "For the sauce" parts were merged away). */
  static simplifyPayload(recipe: Recipe): string {
    const heading = (s: Step): string => (s.section === null ? '' : kotlinTrim(s.section));
    const sectioned = recipe.steps.some((s) => heading(s) !== '');
    return kx.toString(
      kx.obj({
        title: kx.str(recipe.title),
        ingredients: kx.arr(recipe.ingredients.map((it) => kx.str(kotlinIsBlank(it.raw) ? it.name : it.raw))),
        steps: kx.arr(recipe.steps.map((it) => kx.str(it.text))),
        ...(sectioned ? { sections: kx.arr(recipe.steps.map((it) => kx.str(heading(it)))) } : {}),
      }),
    );
  }

  /** Steps from `{"steps": ["...", {"text": "...", "detail": "...", "section": "..."}]}` ("section" only from newer
   * servers). Null for a stub, bad JSON or no usable steps. */
  static parseSteps(text: string): Step[] | null {
    let obj: KxObject | null;
    try {
      const e = kx.parse(text);
      obj = e instanceof KxObject ? e : null;
    } catch {
      obj = null;
    }
    if (obj === null) return null;
    if (kx.booleanOrNull(obj.get('stub')) === true) return null;
    const arr = obj.get('steps');
    if (!(arr instanceof KxArray)) return null;
    const content = (e: JsonElement | undefined): string | null => (e instanceof KxLiteral ? kotlinTrim(e.content) : null);
    const steps: Step[] = [];
    for (const el of arr.content) {
      if (el instanceof KxLiteral) {
        const t = content(el);
        if (t !== null && t !== '') steps.push(step(t));
      } else if (el instanceof KxObject) {
        const t = content(el.get('text'));
        if (t === null || t === '') continue;
        const d = content(el.get('detail'));
        const sec = content(el.get('section'));
        steps.push(step(t, { detail: d !== null && d !== '' ? d : null, section: sec !== null && sec !== '' ? sec : null }));
      }
    }
    return steps.length === 0 ? null : steps;
  }
}

/**
 * Todd 2026-12-01 (item 7): Simplify on the recipe page first takes out imported junk ("Advertisement", "Jump to
 * recipe", "Print", stray spacing), as Tidy everything cleans before it simplifies. It runs on this phone with the
 * offline clean-up rules, so it is free, and only the copy sent to Simplify is cleaned: the recipe itself is not
 * changed. The answer is linked back to the recipe's own ingredient list, since a junk ingredient line may be gone
 * from the copy and the step-to-ingredient links count by position.
 */
export const SimplifyPrep = {
  forAi(r: Recipe): Recipe {
    const c = FakeRecipeAi.cleanUpSync(r).recipe;
    return copyRecipe(r, { title: c.title, ingredients: c.ingredients, steps: c.steps.length > 0 ? c.steps : r.steps });
  },
  relink: (r: Recipe, steps: readonly Step[]): Step[] => StepLinker.linkWithDetail(r.ingredients, steps),
};
