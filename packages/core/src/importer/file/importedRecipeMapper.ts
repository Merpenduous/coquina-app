// Port of coquina_flutter lib/importer/file/imported_recipe_mapper.dart (Kotlin ImportedRecipeMapper.kt):
// ImportedRecipe -> Recipe, and finding copies. The import markers themselves are in importMarkers.ts.
import { KotlinChar, kotlinLowercase, kotlinTrim, substringBefore } from '../../kotlin/strings';
import { copyRecipe, CourseLogic, MY_BOX, recipe, type Course, type Recipe } from '../../model/models';
import { ingredient, step, type Ingredient, type Step } from '../../model/units';
import { IngredientParser, StepLinker } from '../../parse/parsing';
import { DuplicateChecker, type DuplicateCheckerPrint } from '../../tidy/duplicates';
import { RecipeKeeperMapper } from '../recipekeeper/recipeKeeperMapper';
import { TextUtils } from '../textUtils';
import { CoquinaBox } from './coquinaBox';
import { ImportMarkers } from './importMarkers';
import type { ImportedLine, ImportedRecipe } from './importModel';

/** ImportMarkers.sourceUrl(ImportedRecipe): the marked link, or the plain one when the file gave no id. */
export function importedSourceUrl(r: ImportedRecipe): string | null {
  const id = r.externalId;
  if (id === null) return r.sourceUrl;
  return ImportMarkers.marked(r.sourceUrl, ImportMarkers.token(r.format, id));
}

function parseLine(line: ImportedLine): Ingredient {
  try {
    return IngredientParser.parse(line.text, line.section);
  } catch (e) {
    if (e instanceof RangeError) return ingredient(line.text, { name: line.text, section: line.section });
    throw e;
  }
}

/** Todd's change (1.0.15): a Coquina export comes back whole. Without id it keeps its own (so a second import of the same
 * file finds it); photo is the copied picture; else a web link or bundled sample stays (an entry name is no photo). The
 * backed-up copy (photoRef) stays only when no picture came with it. */
function coquinaRecipe(r: Recipe, id: string, photo: string | null, boxId: string): Recipe {
  return copyRecipe(r, {
    id: id === '' ? r.id : id,
    photo: photo ?? (CoquinaBox.isEntry(r.photo) ? null : r.photo),
    photoRef: photo !== null ? null : r.photoRef,
    boxId,
  });
}

export const ImportedRecipeMapper = {
  /** The caller copies the photo's bytes first and passes the stored path. */
  toRecipe(r: ImportedRecipe, o: { id?: string; photo?: string | null; boxId?: string } = {}): Recipe {
    const id = o.id ?? '';
    const photo = o.photo ?? null;
    const boxId = o.boxId ?? MY_BOX;
    if (r.recipeKeeper !== null) return RecipeKeeperMapper.toRecipe(r.recipeKeeper, { id, photo, boxId });
    if (r.coquina !== null) return coquinaRecipe(r.coquina.recipe, id, photo, boxId);
    const ingredients = r.ingredients.map(parseLine);
    const steps: Step[] = r.steps.map((it) => step(it.text, { section: it.section }));
    const link = r.photoLink;
    const courses: Course[] = [];
    for (const it of r.tags) {
      const c = RecipeKeeperMapper.courseOf(it);
      if (c !== null) courses.push(c);
    }
    const notes: string[] = [];
    if (r.notes !== '') notes.push(r.notes);
    // A web picture is kept as words, not as Recipe.photo: showing it would fetch from a host the file chose.
    if (link !== null && photo === null) notes.push(`Photo: ${link}`);
    return recipe(id, r.title, {
      description: r.description,
      photo,
      prepMinutes: r.prepMinutes,
      cookMinutes: r.cookMinutes,
      totalMinutes: r.totalMinutes,
      servings: r.servings,
      yieldText: r.yieldText,
      sourceUrl: importedSourceUrl(r),
      sourceName: r.sourceName ?? (r.sourceUrl === null ? null : TextUtils.hostName(r.sourceUrl)),
      ingredients,
      steps: StepLinker.link(ingredients, steps),
      tags: r.tags.filter((it) => RecipeKeeperMapper.courseOf(it) === null),
      courses: CourseLogic.normalize(courses),
      favorite: r.favorite,
      rating: r.rating,
      notes: notes.join('\n\n'),
      boxId,
    });
  },
};

/** Kotlin ImportDuplicate.Reason. */
export type ImportDuplicateReason = 'SAME_IMPORT' | 'SAME_LINK' | 'SAME_TITLE' | 'SIMILAR';

/** Kotlin ImportDuplicate: why a recipe starts unticked. InBox: already in the box. InFile: twice in the file; first is
 * the one to keep. */
export type ImportDuplicate =
  | { readonly kind: 'IN_BOX'; readonly recipe: Recipe; readonly reason: ImportDuplicateReason }
  | { readonly kind: 'IN_FILE'; readonly first: ImportedRecipe; readonly reason: ImportDuplicateReason };

const NOT_WORD = /[^\p{L}\p{N}\p{M}]+/gu;
const LATIN = /[a-zà-ÿ]/;
const UNTITLED = 'untitled recipe';
const LIKE = 0.5;
const SIMILAR = 0.6;

/** Letters of every alphabet: the print keeps Latin ones only, so "Суп 1" and "Плов 1" would be the same there. */
class Title {
  readonly key: string;
  readonly words: Set<string>;
  /** The print's words say something about both titles. */
  private readonly plain: boolean;
  constructor(raw: string) {
    const k = kotlinTrim(kotlinLowercase(raw).replace(NOT_WORD, ' '));
    this.key = k === UNTITLED ? '' : k;
    this.words = this.key === '' ? new Set() : new Set(this.key.split(' '));
    let anyLetter = false;
    for (let i = 0; i < this.key.length; i++) {
      if (KotlinChar.isLetter(this.key.charCodeAt(i))) {
        anyLetter = true;
        break;
      }
    }
    this.plain = !anyLetter || LATIN.test(this.key);
  }
  comparable(o: Title): boolean {
    return this.plain && o.plain;
  }
  like(o: Title): boolean {
    if (this.key === '' || o.key === '' || this.key === o.key) return true;
    let shared = 0;
    for (const w of this.words) if (o.words.has(w)) shared++;
    return shared >= LIKE * (this.words.size + o.words.size - shared);
  }
}

interface Item {
  readonly recipe: Recipe;
  readonly from: ImportedRecipe | null;
  readonly print: DuplicateCheckerPrint;
  readonly title: Title;
  readonly id: string | null;
}

/** "paprika" of "paprika.ID". */
const sameAppOtherId = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b && substringBefore(a, '.') === substringBefore(b, '.');

function importId(r: Recipe): string | null {
  const rk = RecipeKeeperMapper.recipeIdOf(r);
  return rk !== null ? `recipe-keeper.${rk}` : ImportMarkers.tokenOf(r.sourceUrl);
}

class Index {
  private readonly byId = new Map<string, Item>();
  private readonly byUrl = new Map<string, Item[]>();
  private readonly byTitle = new Map<string, Item>();
  private readonly byToken = new Map<string, Item[]>();
  /** Todd's change (1.0.15): Coquina's own export keeps each recipe's id, and the same id is the same recipe. */
  private readonly byRecipeId = new Map<string, Item>();

  add(r: Recipe, from: ImportedRecipe | null): void {
    const item: Item = { recipe: r, from, print: DuplicateChecker.print(r), title: new Title(r.title), id: importId(r) };
    if (r.id !== '' && !this.byRecipeId.has(r.id)) this.byRecipeId.set(r.id, item);
    if (item.id !== null && !this.byId.has(item.id)) this.byId.set(item.id, item);
    const url = item.print.url;
    if (url !== null) {
      if (!this.byUrl.has(url)) this.byUrl.set(url, []);
      this.byUrl.get(url)!.push(item);
    }
    if (item.title.key !== '' && !this.byTitle.has(item.title.key)) this.byTitle.set(item.title.key, item);
    if (item.print.keys.size > 0) {
      for (const t of item.print.titleTokens) {
        if (!this.byToken.has(t)) this.byToken.set(t, []);
        this.byToken.get(t)!.push(item);
      }
    }
  }

  match(r: Recipe): [Item, ImportDuplicateReason] | null {
    const sameRecipe = r.id === '' ? undefined : this.byRecipeId.get(r.id);
    if (sameRecipe !== undefined) return [sameRecipe, 'SAME_IMPORT'];
    const id = importId(r);
    const same = id === null ? undefined : this.byId.get(id);
    if (same !== undefined) return [same, 'SAME_IMPORT'];
    const p = DuplicateChecker.print(r);
    const title = new Title(r.title);
    const u = p.url;
    if (u !== null) {
      // One page may hold several recipes ("Pie crust", "Apple filling"): the link alone is not enough.
      for (const it of (this.byUrl.get(u) ?? []).slice(0, 200)) {
        if (
          (p.query === it.print.query || title.key === it.title.key) &&
          !(sameAppOtherId(id, it.id) && title.key !== it.title.key) &&
          (title.like(it.title) || DuplicateChecker.overlap(p.keys, it.print.keys) >= SIMILAR)
        ) {
          return [it, 'SAME_LINK'];
        }
      }
    }
    if (title.key !== '') {
      const t = this.byTitle.get(title.key);
      if (t !== undefined) return [t, 'SAME_TITLE'];
    }
    if (p.titleTokens.size === 0 || p.titleTokens.size > 40 || p.keys.size === 0) return null;
    // Titles that share 60% of their words must share one of the few rarest: look only there.
    const need = p.titleTokens.size - Math.ceil(SIMILAR * p.titleTokens.size) + 1;
    const rarest = [...p.titleTokens]
      .map((t, i) => [t, this.byToken.get(t)?.length ?? 0, i] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2])
      .slice(0, Math.max(0, need))
      .map((x) => x[0]);
    for (const token of rarest) {
      for (const it of (this.byToken.get(token) ?? []).slice(0, 500)) {
        if (title.comparable(it.title) && !sameAppOtherId(id, it.id) && DuplicateChecker.compare(p, it.print) === 'SIMILAR_TITLE_AND_INGREDIENTS') {
          return [it, 'SIMILAR'];
        }
      }
    }
    return null;
  }
}

/** Kotlin ImportDuplicates: finds copies, against the box first and then earlier in the same file. Indexed: thousands
 * against thousands is fine. */
export const ImportDuplicates = {
  /** By ImportedRecipe.key; recipes that are not there are new. checkCancelled may throw to stop. */
  find(recipes: readonly ImportedRecipe[], box: readonly Recipe[], checkCancelled?: () => void): Map<string, ImportDuplicate> {
    const index = new Index();
    for (const it of box) {
      checkCancelled?.();
      index.add(it, null);
    }
    const inFile = new Index();
    const out = new Map<string, ImportDuplicate>();
    for (const r of recipes) {
      checkCancelled?.();
      const mapped = ImportedRecipeMapper.toRecipe(r);
      const hit = index.match(mapped);
      if (hit !== null) {
        out.set(r.key, { kind: 'IN_BOX', recipe: hit[0].recipe, reason: hit[1] });
        continue;
      }
      const twin = inFile.match(mapped);
      if (twin !== null) out.set(r.key, { kind: 'IN_FILE', first: twin[0].from!, reason: twin[1] });
      else inFile.add(mapped, r);
    }
    return out;
  },
};
