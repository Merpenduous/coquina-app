// Port of coquina_flutter lib/features/plus/demo_content.dart (app 1.0.13; Todd: "No free actions. Do a demo of a
// recipe"): the Advanced features example. The JSON is made ahead of time and ships with the app
// (apps/mobile/assets/demo/advanced_features_demo.json, Flutter's assets/demo file byte for byte): showing it never
// calls aiRequest, costs nothing, works offline and needs no sign-in.

export interface DemoText {
  readonly title: string;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
}

export interface DemoContent {
  /** A bundled sample photo name (SamplePhotos), e.g. sample_tomato_soup. */
  readonly photo: string;
  /** As a recipe site gives it. */
  readonly before: DemoText;
  /** After Clean up. */
  readonly cleaned: DemoText;
  readonly changes: readonly string[];
  /** Simplify, from cleaned's steps. */
  readonly simplified: readonly string[];
  /** Organize. */
  readonly courses: readonly string[];
  readonly tags: readonly string[];
  readonly cuisine: string;
}

const map = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('demo: not an object');
  return v as Record<string, unknown>;
};
const strings = (v: unknown): string[] => {
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string')) throw new Error('demo: not a list of strings');
  return v as string[];
};
const str = (v: unknown): string => {
  if (typeof v !== 'string') throw new Error('demo: not a string');
  return v;
};
const text = (j: Record<string, unknown>): DemoText => ({ title: str(j['title']), ingredients: strings(j['ingredients']), steps: strings(j['steps']) });

export const DemoContents = {
  /** From the asset's JSON (text, or the object Metro's require gives). Throws on a broken file. */
  parse(json: string | object): DemoContent {
    const j = map(typeof json === 'string' ? JSON.parse(json) : json);
    const clean = map(j['cleanUp']);
    const simp = map(j['simplify']);
    const org = map(j['organize']);
    return {
      photo: str(j['photo']),
      before: text(map(clean['before'])),
      cleaned: text(map(clean['after'])),
      changes: strings(clean['changes']),
      simplified: strings(simp['after']),
      courses: strings(org['courses']),
      tags: strings(org['tags']),
      cuisine: str(org['cuisine']),
    };
  },
};

export const DemoWords = {
  title: 'Example',
  seeExample: 'See an example',
  banner: 'Example: this is what Advanced features did to this recipe.',
  bannerDetail: (why: string): string => `It was made ahead of time and comes with the app, so nothing is sent and no action is used. ${why}`,
  cleanUpNote: 'As the recipe site gave it, and after Fix the text (1 action).',
  simplifyNote: (from: number, to: number): string => `${from} steps became ${to}, with every amount, temperature and time kept (1 action).`,
  organizeNote: 'Courses, tags and cuisine filled in (3 actions for up to 20 recipes).',
  takenOut: '(taken out)',
};

/** The Clean up card's rows: [before, after] for every line that changed (Flutter _cleanUp). */
export function demoCleanUpRows(d: DemoContent): [string, string][] {
  const out: [string, string][] = [[d.before.title, d.cleaned.title]];
  d.before.ingredients.forEach((b, i) => {
    if (i >= d.cleaned.ingredients.length) out.push([b, DemoWords.takenOut]);
    else if (b !== d.cleaned.ingredients[i]) out.push([b, d.cleaned.ingredients[i]!]);
  });
  for (let i = 0; i < d.before.steps.length && i < d.cleaned.steps.length; i++) if (d.before.steps[i] !== d.cleaned.steps[i]) out.push([d.before.steps[i]!, d.cleaned.steps[i]!]);
  return out;
}
