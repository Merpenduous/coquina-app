# Recipe Keeper fixture (synthetic)

`recipes.html` is hand-written in the shape of a Recipe Keeper "export all" file. All three recipes
("Test Garden Frittata", "Test Weeknight Chili", "Test Lemon Squares") are made up, plus one broken
block with no name that the importer must skip with a warning. It is **not** a real export.

There are no image files here on purpose: `RecipeKeeperFixture` (in `src/test/kotlin/.../recipekeeper/`)
builds the zip at test time, generating three tiny JPEGs in memory:

| Entry | For |
|---|---|
| `recipes.html` | this file |
| `images/11111111-aaaa-4bbb-8ccc-000000000001_0.jpg` | Frittata main photo |
| `images/11111111-aaaa-4bbb-8ccc-000000000001_1.jpg` | Frittata `photo0` extra |
| `images/22222222-aaaa-4bbb-8ccc-000000000002_0.jpg` | Chili main photo |

Lemon Squares has no photo. The app's Robolectric test reads this same html via a relative path
(`../importer/src/test/resources/fixtures/recipekeeper/recipes.html`), so keep it here.
