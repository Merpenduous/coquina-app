// Port of coquina_flutter lib/data/sample_recipes.dart (Kotlin SampleRecipes.kt, SamplePhotos.kt): four sample
// recipes so a signed-out first launch looks alive (written for this app, not copied from any site), and the bundled
// stock photos of the three starters.
import { recipe, type Recipe } from '../model/models';
import { step } from '../model/units';
import { IngredientParser, StepLinker } from '../parse/parsing';

/** The samples' fixed, very old write time (epoch millis 1): any real edit or delete of a sample in the cloud is newer
 * and wins the per-field merge, and a fresh phone seeding them again never overwrites the account's copy. */
export const SAMPLE_TIMESTAMP = 1;

interface Spec {
  readonly prep: number;
  readonly cook: number;
  readonly servings: number | null;
  readonly yieldText: string | null;
  readonly tags: readonly string[];
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly rating?: number;
  readonly favorite?: boolean;
  readonly photo?: string;
}

function build(id: string, title: string, description: string, s: Spec): Recipe {
  const ings = s.ingredients.map((it) => IngredientParser.parse(it));
  return recipe(id, title, {
    description,
    prepMinutes: s.prep,
    cookMinutes: s.cook,
    totalMinutes: s.prep + s.cook,
    servings: s.servings,
    yieldText: s.yieldText,
    ingredients: ings,
    steps: StepLinker.link(ings, s.steps.map((it) => step(it))),
    tags: [...s.tags],
    rating: s.rating ?? null,
    favorite: s.favorite ?? false,
    photo: s.photo ?? null,
    createdAt: SAMPLE_TIMESTAMP,
    updatedAt: SAMPLE_TIMESTAMP,
  });
}

const PHOTO_PREFIX = 'android.resource://digital.bluegrass.coquina/drawable/';

const soup = (): Recipe =>
  build('sample-tomato-soup', 'Roasted Tomato Basil Soup', 'Sheet-pan roasted tomatoes blended into a silky soup. Better the next day.', {
    prep: 15,
    cook: 40,
    servings: 4,
    yieldText: null,
    tags: ['Soups', 'Weeknight', 'Vegetarian'],
    rating: 5,
    favorite: true,
    photo: PHOTO_PREFIX + 'sample_tomato_soup',
    ingredients: [
      '3 lb ripe tomatoes, halved',
      '6 cloves garlic, peeled',
      '3 tbsp olive oil',
      '1 yellow onion, chopped',
      '1 tsp kosher salt',
      '½ tsp black pepper',
      '2 cups vegetable stock',
      '½ cup heavy cream',
      '1 cup fresh basil leaves',
    ],
    steps: [
      'Heat the oven to 425°F. Spread the tomatoes, garlic and onion on a sheet pan, drizzle with the olive oil and season with the salt and pepper.',
      'Roast for 35 minutes, until the tomatoes collapse and their edges start to char.',
      'Tip everything into a pot with the vegetable stock and simmer for 5 minutes.',
      'Add the basil and blend until smooth.',
      'Stir in the heavy cream, taste for salt and serve hot.',
    ],
  });

const shakshuka = (): Recipe =>
  build('sample-shakshuka', 'Weekend Shakshuka', 'Eggs poached in a spiced tomato and pepper sauce. One pan, lots of bread.', {
    prep: 10,
    cook: 25,
    servings: 4,
    yieldText: null,
    tags: ['Breakfast', 'Under 30', 'Vegetarian'],
    rating: 4,
    photo: PHOTO_PREFIX + 'sample_shakshuka',
    ingredients: [
      '2 tbsp olive oil',
      '1 onion, thinly sliced',
      '1 red bell pepper, sliced',
      '3 cloves garlic, minced',
      '1 tsp cumin',
      '1 tsp paprika',
      '¼ tsp red pepper flakes',
      '1 (28 oz) can crushed tomatoes',
      '6 eggs',
      'Kosher salt, to taste',
      'Chopped parsley, for serving',
    ],
    steps: [
      'Heat the olive oil in a large skillet over medium heat. Cook the onion and bell pepper for 8 minutes, until soft.',
      'Stir in the garlic, cumin, paprika and red pepper flakes and cook for 1 minute.',
      'Pour in the crushed tomatoes, season with salt and simmer for 10 minutes, until thick.',
      'Make six wells in the sauce and crack an egg into each. Cover and cook for 6 to 8 minutes, until the whites are set.',
      'Scatter with parsley and serve from the pan.',
    ],
  });

const bananaBread = (): Recipe =>
  build('sample-banana-bread', 'Brown Butter Banana Bread', 'Nutty brown butter and very ripe bananas. Slices cleanly once cool.', {
    prep: 20,
    cook: 55,
    servings: 10,
    yieldText: null,
    tags: ['Baking', 'Dessert'],
    rating: 5,
    photo: PHOTO_PREFIX + 'sample_banana_bread',
    ingredients: [
      '½ cup unsalted butter',
      '3 very ripe bananas, mashed',
      '¾ cup brown sugar',
      '2 eggs',
      '1 tsp vanilla extract',
      '1 ¾ cups all-purpose flour',
      '1 tsp baking soda',
      '½ tsp kosher salt',
      '½ tsp cinnamon',
    ],
    steps: [
      'Heat the oven to 350°F and grease a 9 x 5 inch loaf pan.',
      'Melt the butter in a small pan and cook for 4 minutes, swirling, until it smells nutty and turns golden. Let it cool for 10 minutes.',
      'Whisk the bananas, brown sugar, eggs and vanilla into the brown butter.',
      'In another bowl, whisk the flour, baking soda, salt and cinnamon.',
      'Stir the flour mixture into the banana mixture until just combined.',
      'Scrape into the pan and bake for 55 minutes, until a skewer comes out clean.',
      'Cool in the pan for 15 minutes, then turn out onto a rack.',
    ],
  });

const biscuits = (): Recipe =>
  build('sample-biscuits', 'Buttermilk Biscuits', 'Tall, flaky biscuits from cold butter and a quick fold.', {
    prep: 15,
    cook: 15,
    servings: null,
    yieldText: 'Makes 12',
    tags: ['Baking', 'Breakfast', 'Under 30'],
    ingredients: [
      '2 ½ cups all-purpose flour',
      '1 tbsp baking powder',
      '½ tsp baking soda',
      '1 tsp kosher salt',
      '1 tbsp sugar',
      '½ cup cold unsalted butter, cubed',
      '1 cup cold buttermilk',
    ],
    steps: [
      'Heat the oven to 450°F and line a baking sheet.',
      'Whisk the flour, baking powder, baking soda, salt and sugar in a large bowl.',
      'Rub in the butter until it looks like coarse crumbs with a few pea-sized pieces.',
      'Stir in the buttermilk until a shaggy dough forms.',
      'Pat the dough out, fold it in half three times, then pat to 1 inch thick and cut 12 biscuits.',
      'Bake for 13 to 15 minutes, until tall and golden.',
    ],
  });

export const SampleRecipes = {
  all: (): Recipe[] => [soup(), shakshuka(), bananaBread(), biscuits()],
  /** The three the first-run flow seeds ("Here are 3 recipes to get you started"): a soup, a breakfast, a bake. */
  starters: (): Recipe[] => [soup(), shakshuka(), bananaBread()],
};

export interface SamplePhotoCredit {
  readonly photographer: string;
  readonly site: string;
  readonly pageUrl: string;
}

const CREDITS: Readonly<Record<string, SamplePhotoCredit>> = {
  sample_tomato_soup: { photographer: 'Sacha Moreau', site: 'Pexels', pageUrl: 'https://www.pexels.com/photo/a-creamy-tomato-soup-17302314/' },
  sample_shakshuka: { photographer: 'Abdus Salam', site: 'Pexels', pageUrl: 'https://www.pexels.com/photo/delicious-shakshuka-with-fresh-salad-and-bread-28581598/' },
  sample_banana_bread: { photographer: 'Polina Tankilevitch', site: 'Pexels', pageUrl: 'https://www.pexels.com/photo/brown-bread-on-white-surface-5419308/' },
};

/** Bundled stock photos for the samples. A sample's Recipe.photo stores the stable URI
 * `android.resource://digital.bluegrass.coquina/drawable/<name>` (also synced, and seen by iPhones); it is matched on its
 * `/drawable/<name>` tail, so the `.dev` build and other phones resolve it too. The app maps the name to a bundled asset. */
export const SamplePhotos = {
  URI_PREFIX: PHOTO_PREFIX,
  uri: (name: string): string => PHOTO_PREFIX + name,
  /** The sample's name ("sample_shakshuka"), or null for anything else. */
  nameOf(photo: string | null): string | null {
    if (photo === null || !photo.startsWith('android.resource://')) return null;
    const i = photo.indexOf('/drawable/');
    if (i < 0) return null;
    const name = photo.substring(i + '/drawable/'.length);
    return name in CREDITS ? name : null;
  },
  isSample: (photo: string | null): boolean => SamplePhotos.nameOf(photo) !== null,
  creditFor: (photo: string | null): SamplePhotoCredit | null => {
    const n = SamplePhotos.nameOf(photo);
    return n === null ? null : CREDITS[n]!;
  },
  creditLine: (c: SamplePhotoCredit): string => `Photo: ${c.photographer} on ${c.site}`,
};
