// Port of coquina_flutter lib/importer/work.dart and extracted.dart (Kotlin Work.kt, Extracted.kt): the per-document
// work budget, `attempt`, and what one extractor found.

/** The caller cancelled: attempt and the importers let it through. */
export class CancellationError extends Error {
  constructor(message = 'CancellationException') {
    super(message);
    this.name = 'CancellationException';
  }
}

/** One page would take more work than any recipe needs: that extractor found nothing. */
export class TooMuchWork extends Error {
  constructor() {
    super('TooMuchWork');
    this.name = 'TooMuchWork';
  }
}

/** Shared by everything that reads one page or document, so no shape of file can keep the thread busy for long or
 * past a cancel. check throws to cancel. */
export class Work {
  private left: number;
  private ticks = 0;

  constructor(o: { left?: number; check?: () => void } = {}) {
    this.left = o.left ?? 60_000_000;
    this.check = o.check ?? (() => {});
  }

  private readonly check: () => void;

  /** cost is about one character or one element looked at. */
  spend(cost = 1): void {
    this.left -= cost;
    if (this.left < 0) throw new TooMuchWork();
    if ((++this.ticks & 0xff) === 0) this.check();
  }

  checkNow(): void {
    this.check();
  }
}

/** Kotlin `attempt`: what block finds, or null when it fails. Cancelling goes through. */
export function attempt<T>(block: () => T | null): T | null {
  try {
    return block();
  } catch (e) {
    if (e instanceof CancellationError) throw e;
    return null;
  }
}

/** What one extractor found, before it becomes a ParsedRecipe. All text is already cleaned. */
export interface Extracted {
  readonly title: string;
  readonly description: string;
  readonly ingredients: readonly string[];
  readonly ingredientSections: readonly (string | null)[];
  readonly steps: readonly string[];
  readonly stepSections: readonly (string | null)[];
  readonly image: string | null;
  readonly prepMinutes: number | null;
  readonly cookMinutes: number | null;
  readonly totalMinutes: number | null;
  readonly servings: number | null;
  readonly yieldText: string | null;
  readonly tags: readonly string[];
  readonly publisherName: string | null;
}

export const extracted = (f: Partial<Extracted> = {}): Extracted => ({
  title: f.title ?? '',
  description: f.description ?? '',
  ingredients: f.ingredients ?? [],
  ingredientSections: f.ingredientSections ?? [],
  steps: f.steps ?? [],
  stepSections: f.stepSections ?? [],
  image: f.image ?? null,
  prepMinutes: f.prepMinutes ?? null,
  cookMinutes: f.cookMinutes ?? null,
  totalMinutes: f.totalMinutes ?? null,
  servings: f.servings ?? null,
  yieldText: f.yieldText ?? null,
  tags: f.tags ?? [],
  publisherName: f.publisherName ?? null,
});

export const hasBody = (e: Extracted): boolean => e.ingredients.length > 0 || e.steps.length > 0;
