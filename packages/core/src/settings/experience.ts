// Experience (Todd, 2026-12-01: "the simplest interface the user could have"; build plan
// https://claude.ai/artifact/Lhk1wV55CCe1HLmY2ry8p1). One question, "How do you use Coquina?", snaps the app to a preset;
// every feature it covers also has its own switch. Hiding never deletes data.
//
// Two kinds of switch:
// - the free parts of the app (tabs, buttons, prompts): ExperienceFeature, kept as the hidden list in settings
//   (`experience_hidden`; null = never chosen, so nothing is hidden and first start may ask);
// - advanced features (they cost money each time): the existing main switch and the one-by-one switches
//   (advancedFeature.ts), so the server still refuses what is off.
// A preset is not stored: it is whichever preset matches all the switches, else Custom.
import { ADVANCED_FEATURES, AdvancedFeatures, type AdvancedFeature } from '../cloud/advancedFeature';

export type ExperienceFeature = 'plan' | 'list' | 'pantry' | 'groups' | 'kroger' | 'rate' | 'collection' | 'madeIt' | 'cookingLab' | 'prompts' | 'starter';

export const EXPERIENCE_FEATURES: readonly { readonly name: ExperienceFeature; readonly label: string; readonly note: string }[] = [
  { name: 'plan', label: 'Plan', note: 'The Plan tab: your meals for the week.' },
  { name: 'list', label: 'Shopping list', note: 'The List tab.' },
  { name: 'pantry', label: 'Pantry', note: 'The Pantry tab: what you have at home.' },
  // Todd (2026-12-01): "give a toggle for herb and spice starter to be hidden."
  { name: 'starter', label: 'Herb & spice starter', note: 'Suggestions to stock your spice rack when the pantry is empty.' },
  { name: 'kroger', label: 'Kroger cart', note: 'Send the list to a Kroger cart, where it is offered.' },
  { name: 'groups', label: 'Groups', note: 'The Groups tab: family, friends and Cooking Class groups.' },
  { name: 'rate', label: 'Rate', note: 'Swipe through recipes that have no stars yet.' },
  { name: 'collection', label: 'My collection', note: 'The dashboard and time machine of your box.' },
  { name: 'madeIt', label: '"I made this"', note: 'Logging each time you cook a recipe.' },
  { name: 'cookingLab', label: 'Cooking lab', note: 'Notes on each time you cook: what worked, what failed, changes, time.' },
  { name: 'prompts', label: 'Occasional prompts', note: '"How was it?" and notes from the team.' },
];

export type ExperiencePreset = 'simple' | 'homeCook' | 'collector' | 'everything';

export interface ExperienceSwitches {
  /** Free features hidden. */
  readonly hidden: ReadonlySet<ExperienceFeature>;
  /** The main advanced features switch. */
  readonly advanced: boolean;
  /** Advanced features switched off one by one (meaningful while advanced is on). */
  readonly advancedOff: ReadonlySet<AdvancedFeature>;
}

const ALL_FREE = EXPERIENCE_FEATURES.map((f) => f.name);
const set = <T>(xs: readonly T[]): ReadonlySet<T> => new Set(xs);

export const EXPERIENCE_PRESETS: readonly {
  readonly id: ExperiencePreset;
  readonly label: string;
  readonly blurb: string;
  /** Says whether it uses advanced features (packs), so no choice reads as "paid". */
  readonly ai: string;
  readonly switches: ExperienceSwitches;
}[] = [
  {
    id: 'simple',
    label: 'Just my recipes',
    blurb: 'Keep recipes and cook from them. Nothing else on screen.',
    ai: 'No advanced features',
    switches: { hidden: set(ALL_FREE.filter((f) => f !== 'madeIt')), advanced: false, advancedOff: set([]) },
  },
  {
    id: 'homeCook',
    label: 'Home cook',
    blurb: 'Plan the week, shop the list, keep the pantry, cook with family.',
    ai: 'No advanced features until you turn them on',
    switches: { hidden: set<ExperienceFeature>(['rate', 'collection', 'cookingLab']), advanced: false, advancedOff: set([]) },
  },
  {
    id: 'collector',
    label: 'Collector',
    blurb: 'A big box, kept tidy: your collection dashboard, time machine, cooking lab and the tools to sort it.',
    ai: 'Tidy up, Make it simpler and Read a photo (advanced features, from packs)',
    switches: { hidden: set<ExperienceFeature>(['rate']), advanced: true, advancedOff: set<AdvancedFeature>(['adapt', 'voice']) },
  },
  {
    id: 'everything',
    label: 'Everything',
    blurb: 'Every feature, AI help included.',
    ai: 'Every advanced feature (from packs)',
    switches: { hidden: set([]), advanced: true, advancedOff: set([]) },
  },
];

const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

export const Experience = {
  /** The stored hidden list ('plan,rate'), unknown names from a newer app ignored. Null (never chosen) hides nothing. */
  parseHidden(stored: string | null): Set<ExperienceFeature> {
    const out = new Set<ExperienceFeature>();
    if (stored === null) return out;
    for (const n of stored.split(',')) for (const f of EXPERIENCE_FEATURES) if (f.name === n.trim()) out.add(f.name);
    return out;
  },
  /** In declaration order; '' when nothing is hidden (but chosen). */
  encodeHidden: (hidden: ReadonlySet<ExperienceFeature>): string => ALL_FREE.filter((f) => hidden.has(f)).join(','),

  /** The preset all the switches match, else null (Custom). Advanced one-by-one switches count only while it's on. */
  presetOf(s: ExperienceSwitches): ExperiencePreset | null {
    for (const p of EXPERIENCE_PRESETS) {
      if (!sameSet(p.switches.hidden, s.hidden) || p.switches.advanced !== s.advanced) continue;
      if (s.advanced && !sameSet(p.switches.advancedOff, s.advancedOff)) continue;
      return p.id;
    }
    return null;
  },

  /** What choosing a preset writes: the hidden list, the main switch, and the one-by-one list (stored forms). When the
   * preset turns advanced features off, the one-by-one list is left as it was, so turning them back on later finds it. */
  apply(id: ExperiencePreset, currentOff: string): { readonly hidden: string; readonly advanced: boolean; readonly advancedOff: string } {
    const p = EXPERIENCE_PRESETS.find((x) => x.id === id)!;
    return {
      hidden: Experience.encodeHidden(p.switches.hidden),
      advanced: p.switches.advanced,
      advancedOff: p.switches.advanced ? AdvancedFeatures.encode(p.switches.advancedOff) : currentOff,
    };
  },

  /** Advanced features that can be switched one by one, for the Experience screen. */
  advancedList: ADVANCED_FEATURES,
};

// ------------------------------------------------------------------------------------------------ tidy-up suggestion
//
// Todd (2026-12-01): "after every 30 interactions suggest features to hide? evaluate that". The plan's answer: by time
// and non-use, rarely. Counted on the phone only (nothing is sent): for each feature, the days it was on screen and
// how often it was opened. First suggestion after 14 days and 10 days of use; only features shown on 5+ days and
// never opened; at most 4 at a time; at most once every 30 days and 3 times ever; "Don't suggest this again" stops it.

export interface FeatureUse {
  /** Days (YYYY-MM-DD, local) the feature was on screen, as a count, and the last such day. */
  readonly days: number;
  readonly lastDay: string;
  readonly opens: number;
  readonly lastOpen: number;
}

export interface UsageState {
  /** First day anything was counted (epoch ms). */
  readonly since: number;
  /** Days the app was used. */
  readonly appDays: number;
  readonly lastAppDay: string;
  readonly features: Readonly<Partial<Record<ExperienceFeature, FeatureUse>>>;
  /** Suggestions shown so far, the last time one showed, and whether the person said never again. */
  readonly suggested: number;
  readonly suggestedAt: number;
  readonly never: boolean;
}

export const EMPTY_USAGE: UsageState = { since: 0, appDays: 0, lastAppDay: '', features: {}, suggested: 0, suggestedAt: 0, never: false };
const DAY = 86400000;
const two = (x: number): string => (x < 10 ? `0${x}` : String(x));
export const localDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** The features the suggestion may name (the ones the app counts). */
export const COUNTED_FEATURES: readonly ExperienceFeature[] = ['plan', 'list', 'pantry', 'groups', 'kroger', 'rate', 'collection'];

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const FeatureUsage = {
  parse(json: string | null): UsageState {
    if (json === null || json === '') return EMPTY_USAGE;
    try {
      const o = JSON.parse(json) as Record<string, unknown>;
      const fs: Partial<Record<ExperienceFeature, FeatureUse>> = {};
      const raw = (o['features'] ?? {}) as Record<string, Record<string, unknown>>;
      for (const f of COUNTED_FEATURES) {
        const u = raw[f];
        if (u !== undefined && u !== null) fs[f] = { days: num(u['days']), lastDay: str(u['lastDay']), opens: num(u['opens']), lastOpen: num(u['lastOpen']) };
      }
      return { since: num(o['since']), appDays: num(o['appDays']), lastAppDay: str(o['lastAppDay']), features: fs, suggested: num(o['suggested']), suggestedAt: num(o['suggestedAt']), never: o['never'] === true };
    } catch {
      return EMPTY_USAGE;
    }
  },
  encode: (u: UsageState): string => JSON.stringify(u),

  /** The app was used today with these features on screen (once a day counts once). */
  shown(u: UsageState, visible: readonly ExperienceFeature[], now: number): UsageState {
    const day = localDay(now);
    const features = { ...u.features };
    for (const f of visible) {
      if (!COUNTED_FEATURES.includes(f)) continue;
      const was = features[f] ?? { days: 0, lastDay: '', opens: 0, lastOpen: 0 };
      if (was.lastDay !== day) features[f] = { ...was, days: was.days + 1, lastDay: day };
    }
    const newDay = u.lastAppDay !== day;
    return { ...u, since: u.since === 0 ? now : u.since, appDays: u.appDays + (newDay ? 1 : 0), lastAppDay: day, features };
  },

  opened(u: UsageState, f: ExperienceFeature, now: number): UsageState {
    if (!COUNTED_FEATURES.includes(f)) return u;
    const was = u.features[f] ?? { days: 0, lastDay: '', opens: 0, lastOpen: 0 };
    return { ...u, since: u.since === 0 ? now : u.since, features: { ...u.features, [f]: { ...was, opens: was.opens + 1, lastOpen: now } } };
  },

  /** What to suggest hiding now (up to 4), or [] when it isn't time. hidden: already hidden (never suggested). */
  due(u: UsageState, hidden: ReadonlySet<ExperienceFeature>, now: number): ExperienceFeature[] {
    if (u.never || u.suggested >= 3 || u.since === 0) return [];
    if (now - u.since < 14 * DAY || u.appDays < 10) return [];
    if (u.suggestedAt > 0 && now - u.suggestedAt < 30 * DAY) return [];
    return COUNTED_FEATURES.filter((f) => {
      if (hidden.has(f)) return false;
      const use = u.features[f];
      return use !== undefined && use.days >= 5 && use.opens === 0;
    }).slice(0, 4);
  },

  /** A suggestion showed (whatever the answer). */
  asked: (u: UsageState, now: number, never = false): UsageState => ({ ...u, suggested: u.suggested + 1, suggestedAt: now, never: u.never || never }),
};
