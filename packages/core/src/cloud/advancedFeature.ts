// Port of coquina_flutter lib/domain/advanced_feature.dart (Todd's change 1.0.39: "give ability to turn advanced
// features off ... feature by feature"). Each feature that can be switched off on its own in Settings, and the server
// kinds it sends. With a feature off its buttons are hidden and the gate refuses its kinds, so a missed button still
// sends nothing. Kinds not listed here (Ask, substitutes, meal ideas, learning an import format) follow only the main
// switch. Stored by the Dart enum NAME (cleanUp, organize, ...), which Flutter's settings already hold.
import type { AiKind } from './cloudContracts';

export type AdvancedFeature = 'cleanUp' | 'organize' | 'simplify' | 'adapt' | 'snap' | 'voice' | 'compare';

export const ADVANCED_FEATURES: readonly {
  readonly name: AdvancedFeature;
  readonly label: string;
  readonly note: string;
  readonly kinds: ReadonlySet<AiKind>;
}[] = [
  { name: 'cleanUp', label: 'Tidy up: fix the text', note: 'Fixes spelling, capitals and messy lines.', kinds: new Set<AiKind>(['TIDY', 'TIDY_BATCH', 'CLEAN_UP']) },
  { name: 'organize', label: 'Tidy up: courses and tags', note: 'Suggests courses, tags, cuisine and collections.', kinds: new Set<AiKind>(['ORGANIZE', 'SUGGEST_TAGS', 'FILE_COLLECTIONS']) },
  { name: 'simplify', label: 'Make it simpler', note: 'Fewer, shorter steps on a recipe.', kinds: new Set<AiKind>(['SIMPLIFY', 'STANDARDIZE']) },
  { name: 'adapt', label: 'Adapt to my preferences', note: 'Swaps ingredients for what you eat, as a new copy.', kinds: new Set<AiKind>(['ADAPT', 'ADAPT_SAVE']) },
  { name: 'snap', label: 'Read a photo', note: 'Reads a handwritten card or a cookbook page from a photo.', kinds: new Set<AiKind>(['SCAN', 'LABEL']) },
  { name: 'voice', label: 'Natural reading voice', note: "Cook mode reads in a natural voice instead of the phone's.", kinds: new Set<AiKind>() },
  // Todd 2026-12-01 (collector build plan): the comparison lab's AI explanation.
  { name: 'compare', label: 'Compare versions', note: 'Explains what makes versions of the same dish different.', kinds: new Set<AiKind>(['COMPARE']) },
];

export const AdvancedFeatures = {
  /** The stored form: names, comma separated (unknown names from a newer app are ignored). */
  parse(stored: string): Set<AdvancedFeature> {
    const out = new Set<AdvancedFeature>();
    for (const n of stored.split(',')) for (const f of ADVANCED_FEATURES) if (f.name === n.trim()) out.add(f.name);
    return out;
  },
  /** In declaration order. */
  encode: (off: ReadonlySet<AdvancedFeature>): string => ADVANCED_FEATURES.filter((f) => off.has(f.name)).map((f) => f.name).join(','),
  /** The feature a kind belongs to, or null (main switch only). */
  of: (kind: AiKind): AdvancedFeature | null => ADVANCED_FEATURES.find((f) => f.kinds.has(kind))?.name ?? null,
};
