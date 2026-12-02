// The Tidy up screen's words, in the app and on the website (Todd 2026-12-02: "give a more compelling description of
// what it all does"): each tool says plainly what changes for you, with its cost. No hype words.
// The order on the screen: Tidy everything, Organize recipes, Clean up recipes, Tidy pantry (directly below Clean up
// recipes: Todd, "give tidy pantry on the same screen below cleanup recipes"), then Find duplicates.

export interface TidyUpOption {
  readonly title: string;
  readonly body: string;
  readonly cost: string;
}

const FREE = 'Free, works offline';

export const TidyUpWords = {
  free: FREE,
  /** [withPantry] false on a family or group box's Tidy up, which has no pantry. */
  everything: (withPantry: boolean): TidyUpOption => ({
    title: 'Tidy everything',
    body: withPantry
      ? 'One tap cleans up every new or edited recipe: fixes spelling and formatting, fills in courses, tags and cuisine, and simplifies the steps. Then it straightens your pantry: brands out of names, sizes in their own field, items on the right shelf, duplicates combined. You see every change before it is made.'
      : 'One tap cleans up every new or edited recipe: fixes spelling and formatting, fills in courses, tags and cuisine, and simplifies the steps. You see every change before it is made.',
    cost: withPantry ? 'Shows the uses before it starts. The pantry part is free.' : 'Shows the uses before it starts',
  }),
  organize: {
    title: 'Organize recipes',
    body: 'Fills in courses, tags and cuisine, so you can find and filter recipes by them.',
    cost: '1 advanced feature use for every 20 recipes',
  } satisfies TidyUpOption,
  cleanUp: {
    title: 'Clean up recipes',
    body: 'Fixes spelling, capitals, stray web text and messy ingredient lines. Amounts, times and temperatures stay as they are.',
    cost: '1 advanced feature use per recipe',
  } satisfies TidyUpOption,
  pantry: {
    title: 'Tidy pantry',
    body: 'Moves brands out of names, puts sizes in their own field, puts items on the right shelf, and combines anything listed twice, like Egg and Eggs.',
    cost: FREE,
  } satisfies TidyUpOption,
  duplicates: {
    title: 'Find duplicates',
    body: 'Finds copies of the same recipe and merges them into one, keeping every tag, note, photo and rating.',
    cost: FREE,
  } satisfies TidyUpOption,
};
