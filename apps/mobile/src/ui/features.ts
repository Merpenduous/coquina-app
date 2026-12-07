// Switches for features that are built but not shown right now. Flip one to true to bring it back.

/** Todd (2026-12-01): "drop meal train stuff for now". Hides the Meal Trains entry on the Groups tab. The screens,
 * reminders for trains already joined, sync and everyone's data stay as they are. */
export const MEAL_TRAINS_ON = false;

/** Todd (2026-12-07, "simplify" #4): fewer ways to say you like a recipe. Stars and the heart stay. These are hidden,
 * not deleted: every face, Sounds good and Rate answer already given stays stored and synced, and family and group
 * rules on the server are unchanged. */
/** The Ease of Cooking faces (your own row, and everyone else's on shared recipes). */
export const EASE_FACES_ON = false;
/** "Sounds good": the + menu's entry, the Recipes Filters section, Plan's wishes list and Plan my meals' switch. */
export const SOUNDS_GOOD_ON = false;
/** Rate (thumbs up or down on recipes with no stars yet), beside the sort on Recipes. */
export const RATE_ON = false;
