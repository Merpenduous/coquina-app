// Port of coquina_flutter lib/importer/recipekeeper/recipe_keeper_photo_matcher.dart (Kotlin RecipeKeeperPhotoMatcher):
// pairs an export's photos with recipes already in the box that lost theirs (a reinstall, a new phone). In order: the
// Recipe Keeper id the import stored; the same web page; the same title with mostly the same ingredients. Anything that
// could be two recipes is listed instead of guessed. A recipe that still shows a photo is never touched.
import type { Recipe } from '../../model/models';
import { DuplicateChecker, RecipePhotos, type DuplicateCheckerPrint } from '../../tidy/duplicates';
import type { RecipeKeeperRecipe } from './recipeKeeper';
import { RecipeKeeperMapper } from './recipeKeeperMapper';

/** A recipe in the box with no photo to show, and the export's recipe whose photo it should get. */
export interface PhotoRestore {
  readonly recipe: Recipe;
  readonly from: RecipeKeeperRecipe;
}

/** matches are safe to restore; unsure are export titles that fit more than one recipe (or the other way round). */
export interface PhotoRestorePlan {
  readonly matches: readonly PhotoRestore[];
  readonly unsure: readonly string[];
}

const ENOUGH = 0.6;

function candidates(rk: RecipeKeeperRecipe, box: readonly [Recipe, DuplicateCheckerPrint][]): Recipe[] {
  const byId = box.filter(([r]) => RecipeKeeperMapper.recipeIdOf(r) === rk.recipeId).map(([r]) => r);
  if (byId.length > 0) return byId;
  // A recipe imported as ANOTHER Recipe Keeper recipe is that one, whatever its link or name.
  const others = box.filter(([r]) => RecipeKeeperMapper.recipeIdOf(r) === null);
  const mine = DuplicateChecker.print(RecipeKeeperMapper.toRecipe(rk));
  // Same page and same link query: a page that only differs in its query is another recipe.
  const mineUrl = mine.url;
  const samePage = others
    .filter(([, p]) => mineUrl !== null && !mineUrl.startsWith(RecipeKeeperMapper.markerScheme) && p.url === mineUrl && p.query === mine.query)
    .map(([r]) => r);
  if (samePage.length > 0) return samePage;
  return others.filter(([, p]) => mine.title !== '' && p.title === mine.title && DuplicateChecker.overlap(mine.keys, p.keys) >= ENOUGH).map(([r]) => r);
}

export const RecipeKeeperPhotoMatcher = {
  plan(exported: readonly RecipeKeeperRecipe[], box: readonly Recipe[]): PhotoRestorePlan {
    const prints = box.map((it): [Recipe, DuplicateCheckerPrint] => [it, DuplicateChecker.print(it)]);
    const unsure: string[] = [];
    const single: PhotoRestore[] = [];
    for (const rk of exported) {
      // Recipes without a photo compete too: a photo must not land on the recipe they really are.
      const all = candidates(rk, prints);
      const anyNeedy = all.some((it) => RecipePhotos.usable(it.photo) === null && it.photoRef === null); // a backed-up photo is not lost
      if (!anyNeedy) continue;
      if (all.length === 1) single.push({ recipe: all[0]!, from: rk });
      else if (rk.photoEntries.length > 0) unsure.push(rk.draft.title);
    }
    // Two export recipes for one of ours: an id match (written by our own import) beats a name or link match.
    const byRecipe = new Map<string, PhotoRestore[]>();
    for (const it of single) {
      if (!byRecipe.has(it.recipe.id)) byRecipe.set(it.recipe.id, []);
      byRecipe.get(it.recipe.id)!.push(it);
    }
    const matches: PhotoRestore[] = [];
    for (const same of byRecipe.values()) {
      const byId = same.filter((it) => RecipeKeeperMapper.recipeIdOf(it.recipe) === it.from.recipeId);
      let chosen: PhotoRestore | null = null;
      if (same.length === 1) chosen = same[0]!;
      else if (byId.length === 1) chosen = byId[0]!;
      else {
        const withPhoto = same.find((it) => it.from.photoEntries.length > 0);
        if (withPhoto !== undefined) unsure.push(withPhoto.from.draft.title);
      }
      if (chosen !== null && chosen.from.photoEntries.length > 0) matches.push(chosen);
    }
    return { matches, unsure: [...new Set(unsure)] };
  },
};
