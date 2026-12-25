// The pure part of coquina_flutter features/add (drafts.dart draftToRecipe, add_controllers.dart WriteOwnController and
// CheckController.save): a draft (pasted, typed, imported) becomes a Recipe; the check screen's lines become the saved
// recipe, an edit keeping what it should (id, box, favourite, rating, photo, the parsed form of unchanged lines, and a
// simplified version only while the steps are untouched).
import { kotlinLines, kotlinTrim } from '../kotlin/strings';
import { copyRecipe, CourseLogic, MY_BOX, recipe, type Course, type Recipe } from '../model/models';
import { step, type Ingredient, type Step } from '../model/units';
import { OptionalIngredients } from '../model/optionalIngredients';
import { IngredientParser, PasteSplitter, StepLinker, type RecipeDraft } from '../parse/parsing';

/** A draft plus what an import knows beyond the text. */
export interface DraftExtras {
  readonly sourceUrl?: string | null;
  readonly sourceName?: string | null;
  readonly photo?: string | null;
  readonly tags?: readonly string[];
  readonly ingredientSections?: readonly (string | null)[];
  readonly stepSections?: readonly (string | null)[];
}

/** Kotlin `draftToRecipe`. Todd (2026-12-07): lines that say they are optional ("optional", "if desired", "for
 * garnish", or under an Optional heading) land in the Optional section, on. */
export function draftToRecipe(d: RecipeDraft, x: DraftExtras = {}): Recipe {
  const ingredients = OptionalIngredients.markFound(d.ingredients.map((line, i) => IngredientParser.parse(line, x.ingredientSections?.[i] ?? null)));
  const steps = d.steps.map((text, i) => step(text, { section: x.stepSections?.[i] ?? null }));
  return recipe('', kotlinTrim(d.title), {
    description: d.description,
    photo: x.photo ?? null,
    prepMinutes: d.prepMinutes,
    cookMinutes: d.cookMinutes,
    totalMinutes: d.totalMinutes,
    servings: d.servings,
    yieldText: d.yieldText,
    sourceUrl: x.sourceUrl ?? null,
    sourceName: x.sourceName ?? null,
    ingredients,
    steps: StepLinker.link(ingredients, steps),
    tags: [...(x.tags ?? [])],
  });
}

/** Non-empty trimmed lines. */
export const lineItems = (s: string): string[] => kotlinLines(s).map((it) => kotlinTrim(it)).filter((it) => it !== '');

/** Kotlin `toIntOrNull` of a digits-only field. */
export const intOrNull = (s: string): number | null => {
  const t = s.trim();
  if (!/^[+-]?\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= -2147483648 && n <= 2147483647 ? n : null;
};

/** Digits only (the number fields). */
export const digitsOnly = (s: string): string => s.replace(/\D/g, '');

/** "Paste it all": the whole text split into a recipe, or an error message. */
export function splitPaste(text: string): { recipe: Recipe } | { error: string } {
  if (text.trim() === '') return { error: "We couldn't split that up. Try “Type it in” instead." };
  try {
    return { recipe: draftToRecipe(PasteSplitter.split(text)) };
  } catch {
    return { error: "We couldn't split that up. Try “Type it in” instead." };
  }
}

/** Todd (2026-12-07, "simplify" #2): "Write my own" is one box, typed or pasted; the check screen after it has the fields. */
export const WRITE_OWN_HINT = 'Title on the first line, then the ingredients and steps. Type it, or paste a whole recipe and we split it up.';

/** "Write my own": the box split into a recipe (a title alone is fine: the check screen fills the rest), or a message. */
export function writtenToRecipe(text: string): { recipe: Recipe } | { error: string } {
  const empty = { error: 'Write the recipe first: at least its title, on the first line.' };
  const lines = lineItems(text);
  const first = lines[0];
  if (first === undefined) return empty;
  try {
    const r = draftToRecipe(PasteSplitter.split(text));
    return { recipe: r.title !== '' ? r : copyRecipe(r, { title: first }) };
  } catch {
    const draft = { title: first, description: '', servings: null, yieldText: null, prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: [], steps: lines.slice(1) };
    return { recipe: draftToRecipe(draft) };
  }
}

/** "Meals from memory" (Todd, 2026-12-24): a meal you know by heart, saved by its name alone. Null without a name. */
export function memoryToRecipe(name: string): Recipe | null {
  const title = kotlinTrim(name).replace(/\s+/g, ' ');
  return title === '' ? null : recipe('', title);
}

/** A recipe that is only a name (a meal from memory): nothing to shop for or cook from yet. */
export const isNameOnly = (r: Recipe): boolean => r.ingredients.length === 0 && r.steps.length === 0;

/** The check screen's save needs an ingredient or a step, except when editing a recipe that never had any (a meal from
 * memory can be renamed, or given a photo or a note, and stay just a name). */
export const missingContent = (base: Recipe, f: CheckFields, editingId: string | null): boolean =>
  lineItems(f.ingredients).length === 0 && lineItems(f.optional ?? '').length === 0 && lineItems(f.steps).length === 0 && !(editingId !== null && isNameOnly(base));

export interface TypedRecipe {
  readonly title: string;
  readonly serves: string;
  readonly prep: string;
  readonly cook: string;
  readonly total: string;
  readonly ingredients: string;
  readonly steps: string;
  readonly courses: readonly Course[];
}

/** "Type it in": null when the title is missing (the field shows "Give it a title."). */
export function typedToRecipe(t: TypedRecipe): Recipe | null {
  if (t.title.trim() === '') return null;
  const r = draftToRecipe({
    title: kotlinTrim(t.title),
    description: '',
    servings: intOrNull(t.serves),
    yieldText: null,
    prepMinutes: intOrNull(t.prep),
    cookMinutes: intOrNull(t.cook),
    totalMinutes: intOrNull(t.total),
    ingredients: PasteSplitter.splitLines(t.ingredients),
    steps: PasteSplitter.splitLines(t.steps),
  });
  return copyRecipe(r, { courses: CourseLogic.normalize(t.courses) });
}

/** Unchanged lines keep their parsed form and section; new lines join the section above them. [optional] (2026-12-07):
 * the lines of the editor's Optional box, after the main ones; a line keeps its on/off when it stays optional, and a
 * line moved between the boxes changes section (a main line is never "off"). */
export function rebuildIngredients(original: readonly Ingredient[], lines: readonly string[], optional: readonly string[] = []): Ingredient[] {
  const main = rebuildLines(original, lines).map((i) => OptionalIngredients.withOptional(i, false));
  if (optional.length === 0) return main;
  const opt = rebuildLines(original.filter(OptionalIngredients.isOptional).concat(original.filter((i) => !OptionalIngredients.isOptional(i))), optional, original.find(OptionalIngredients.isOptional)?.section ?? null)
    .map((i) => OptionalIngredients.withOptional(i, true));
  return [...main, ...opt];
}

function rebuildLines(original: readonly Ingredient[], lines: readonly string[], firstSection?: string | null): Ingredient[] {
  const pool = new Map<string, Ingredient[]>();
  for (const i of original) {
    const k = kotlinTrim(i.raw);
    pool.set(k, [...(pool.get(k) ?? []), i]);
  }
  let section = firstSection !== undefined ? firstSection : (original[0]?.section ?? null);
  return lines.map((line) => {
    const list = pool.get(line);
    const kept = list !== undefined && list.length > 0 ? list.shift()! : IngredientParser.parse(line, section);
    section = kept.section;
    return kept;
  });
}

export function rebuildSteps(original: readonly Step[], lines: readonly string[]): Step[] {
  const pool = new Map<string, Step[]>();
  for (const s of original) {
    const k = kotlinTrim(s.text);
    pool.set(k, [...(pool.get(k) ?? []), s]);
  }
  let section = original[0]?.section ?? null;
  return lines.map((line) => {
    const list = pool.get(line);
    const kept = list !== undefined && list.length > 0 ? list.shift()! : null;
    const s = step(line, { section: kept?.section ?? section, detail: kept?.detail ?? null, highlights: kept?.highlights ?? [] });
    section = s.section;
    return s;
  });
}

/** What the check screen shows and edits. */
export interface CheckFields {
  readonly title: string;
  /** Todd 2026-12-01: everything shown at the top of a recipe can be edited or cleared here. */
  readonly source: string;
  readonly description: string;
  readonly notes: string;
  readonly servings: string;
  readonly prep: string;
  readonly cook: string;
  readonly total: string;
  readonly ingredients: string;
  /** Todd (2026-12-07): the Optional section, one per line (blank when there is none). */
  readonly optional?: string;
  readonly steps: string;
  readonly tags: readonly string[];
  readonly courses: readonly Course[];
  readonly photo: string | null;
  readonly photoRef: string | null;
}

export const checkFieldsOf = (r: Recipe): CheckFields => ({
  title: r.title,
  source: r.sourceName ?? '',
  description: r.description,
  notes: r.notes,
  servings: r.servings === null ? '' : String(r.servings),
  prep: r.prepMinutes === null ? '' : String(r.prepMinutes),
  cook: r.cookMinutes === null ? '' : String(r.cookMinutes),
  total: r.totalMinutes === null ? '' : String(r.totalMinutes),
  ingredients: r.ingredients.filter((i) => !OptionalIngredients.isOptional(i)).map((i) => i.raw).join('\n'),
  optional: r.ingredients.filter(OptionalIngredients.isOptional).map((i) => i.raw).join('\n'),
  steps: r.steps.map((s) => s.text).join('\n'),
  tags: [...r.tags],
  courses: [...r.courses],
  photo: r.photo,
  photoRef: r.photoRef,
});

/** CheckController.save's recipe: give it to RecipeRepository.save. editingId null = a new recipe in my box. */
export function checkedRecipe(base: Recipe, f: CheckFields, editingId: string | null): Recipe {
  const ingredients = rebuildIngredients(base.ingredients, lineItems(f.ingredients), lineItems(f.optional ?? ''));
  const steps = StepLinker.link(ingredients, rebuildSteps(base.steps, lineItems(f.steps)));
  const stepsUnchanged = base.steps.map((it) => kotlinTrim(it.text)).join('\n') === lineItems(f.steps).join('\n') && base.steps.length === lineItems(f.steps).length;
  return copyRecipe(base, {
    id: editingId ?? '',
    boxId: editingId !== null ? base.boxId : MY_BOX,
    title: kotlinTrim(f.title),
    sourceName: kotlinTrim(f.source) === '' ? null : kotlinTrim(f.source),
    description: kotlinTrim(f.description),
    notes: kotlinTrim(f.notes),
    servings: intOrNull(f.servings),
    prepMinutes: intOrNull(f.prep),
    cookMinutes: intOrNull(f.cook),
    totalMinutes: intOrNull(f.total),
    ingredients,
    steps,
    simplifiedSteps: editingId !== null && stepsUnchanged && base.simplifiedSteps !== null ? StepLinker.link(ingredients, base.simplifiedSteps) : null,
    tags: [...f.tags],
    courses: CourseLogic.normalize(f.courses),
    photo: f.photo,
    photoRef: f.photoRef,
    createdAt: editingId !== null ? base.createdAt : 0,
    updatedAt: 0,
  });
}
