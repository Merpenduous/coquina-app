// The Tidy up screen's words, in the app and on the website (Todd 2026-12-02: "give a more compelling description of
// what it all does"): each tool says plainly what changes for you, with its cost. No hype words.
// Todd (2026-12-07, "simplify" #10): fewer tool names. The box's tools are all "Tidy up" and say what they do
// (Tidy up everything, Courses and tags, Fix the text); a recipe's own is "Make it simpler". Wording only.
// The order on the screen: Tidy up everything, Courses and tags, Fix the text, Tidy pantry (directly below Clean up
// recipes: Todd, "give tidy pantry on the same screen below cleanup recipes"), then Find duplicates.

import { ActionCosts, AiQuotas, type AiQuota } from '../cloud/cloudContracts';

export interface TidyUpOption {
  readonly title: string;
  readonly body: string;
  readonly cost: string;
}

const FREE = 'Free, works offline';

/** Todd 2026-12-02: prices in actions, the server's (getQuota `costs`: "Organize recipes: 3 actions per 20 recipes").
 *  A family account never spends actions; its own uses are counted instead (Organize 1 per 20 recipes). */
const amount = (n: number, family: boolean): string =>
  family ? (n === 1 ? '1 advanced feature use' : `${n} advanced feature uses`) : n === 1 ? '1 action' : `${n} actions`;

/** Tidy up's priced entries for the account in [q] (null = not read yet: the server's usual prices). */
function priced(q: AiQuota | null) {
  const family = q !== null && AiQuotas.family(q);
  return {
    everything: (withPantry: boolean): TidyUpOption => ({
      title: 'Tidy up everything',
      body: withPantry
        ? 'One tap cleans up every new or edited recipe: fixes spelling and formatting, fills in courses, tags and cuisine, and simplifies the steps. Then it straightens your pantry: brands out of names, sizes in their own field, items on the right shelf, duplicates combined. You see every change before it is made.'
        : 'One tap cleans up every new or edited recipe: fixes spelling and formatting, fills in courses, tags and cuisine, and simplifies the steps. You see every change before it is made.',
      cost: `${family ? 'Shows the uses before it starts' : 'Shows the actions before it starts'}${withPantry ? '. The pantry part is free.' : ''}`,
    }),
    organize: {
      title: 'Courses and tags',
      body: 'Fills in courses, tags and cuisine, so you can find and filter recipes by them.',
      cost: `${amount(ActionCosts.perGroup(q, 'organize'), family)} per 20 recipes`,
    } satisfies TidyUpOption,
    cleanUp: {
      title: 'Fix the text',
      body: 'Fixes spelling, capitals, stray web text and messy ingredient lines. Amounts, times and temperatures stay as they are.',
      cost: `${amount(1, family)} per recipe`,
    } satisfies TidyUpOption,
  };
}

/** Every Tidy up entry's words. */
export interface TidyUpWordSet {
  readonly free: string;
  /** [withPantry] false on a family or group box's Tidy up, which has no pantry. */
  readonly everything: (withPantry: boolean) => TidyUpOption;
  readonly organize: TidyUpOption;
  readonly cleanUp: TidyUpOption;
  readonly pantry: TidyUpOption;
  readonly duplicates: TidyUpOption;
}

const FREE_TOOLS = {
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

const wordsFor = (q: AiQuota | null): TidyUpWordSet => ({ free: FREE, ...priced(q), ...FREE_TOOLS });

export const TidyUpWords = {
  ...wordsFor(null),
  /** The same words at the prices getQuota sent for this account (the app's and the website's Tidy up). */
  forQuota: wordsFor,
};
