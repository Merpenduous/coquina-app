// Port of coquina_flutter lib/data/tidy_store.dart (Kotlin TidyStore.kt and its @Serializable models): Tidy up's undo
// list and "Not duplicates" answers, files/tidy-up.json. Same JSON as Kotlin's default Json (encodeDefaults = false,
// ignoreUnknownKeys), so the file a Kotlin or Flutter phone left reads back here and the other way round.
import { kotlinJsonEncode } from '../kotlin/json';
import { enumOf, list, long, nul, obj, opt, req, str, type Json } from '../kotlin/kxDecode';
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import { pantryItemFromJson, pantryItemToJson, recipeFromJson, recipeToJson, type PantryItem, type Recipe } from '../model/models';
import { FileText, type FilePort } from './filePort';

export type TidyTool = 'ORGANIZE' | 'CLEAN_UP' | 'DUPLICATES' | 'PANTRY';
const TOOLS: readonly TidyTool[] = ['ORGANIZE', 'CLEAN_UP', 'DUPLICATES', 'PANTRY'];

export interface RecipeChange {
  readonly before: Recipe;
  readonly after: Recipe;
}
/** before is how the row was; after is how it was left, null = removed. */
export interface PantryChange {
  readonly before: PantryItem;
  readonly after: PantryItem | null;
}
export interface SourceChange {
  readonly itemId: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
}
/** Plan entries (planIds) and cook history (cookLogIds) that moved from a removed copy to the one kept. */
export interface Repointed {
  readonly from: string;
  readonly to: string;
  readonly planIds: readonly string[];
  readonly cookLogIds: readonly string[];
}
/** Everything one Apply changed, as it was before: what Undo puts back. uid: whose data it was (null = signed out). */
export interface UndoBatch {
  readonly id: string;
  readonly tool: TidyTool;
  readonly label: string;
  readonly at: number;
  readonly uid: string | null;
  readonly recipes: readonly RecipeChange[];
  readonly removed: readonly Recipe[];
  readonly repointed: readonly Repointed[];
  readonly sources: readonly SourceChange[];
  readonly pantry: readonly PantryChange[];
}
export interface TidyData {
  readonly batches: readonly UndoBatch[];
  /** Insertion-ordered, without repeats (a Kotlin Set). */
  readonly notDuplicates: readonly string[];
}

export const undoBatch = (id: string, tool: TidyTool, label: string, at: number, f: Partial<Omit<UndoBatch, 'id' | 'tool' | 'label' | 'at'>> = {}): UndoBatch => ({
  id, tool, label, at,
  uid: f.uid ?? null,
  recipes: f.recipes ?? [],
  removed: f.removed ?? [],
  repointed: f.repointed ?? [],
  sources: f.sources ?? [],
  pantry: f.pantry ?? [],
});

export const EMPTY_TIDY: TidyData = { batches: [], notDuplicates: [] };

const strings = list(str);

export const TidyJson = {
  batchFromJson(v: unknown, p: string): UndoBatch {
    const j = obj(v, p);
    return undoBatch(req(j, 'id', str), req(j, 'tool', enumOf<TidyTool>((s) => (TOOLS as readonly string[]).includes(s))), req(j, 'label', str), req(j, 'at', long), {
      uid: nul(j, 'uid', str),
      recipes: opt(j, 'recipes', list((x, q) => {
        const c = obj(x, q);
        return { before: req(c, 'before', (y, r) => recipeFromJson(y, r)), after: req(c, 'after', (y, r) => recipeFromJson(y, r)) };
      }), () => []),
      removed: opt(j, 'removed', list((x, q) => recipeFromJson(x, q)), () => []),
      repointed: opt(j, 'repointed', list((x, q) => {
        const c = obj(x, q);
        return { from: req(c, 'from', str), to: req(c, 'to', str), planIds: opt(c, 'planIds', strings, () => []), cookLogIds: opt(c, 'cookLogIds', strings, () => []) };
      }), () => []),
      sources: opt(j, 'sources', list((x, q) => {
        const c = obj(x, q);
        return { itemId: req(c, 'itemId', str), before: req(c, 'before', strings), after: req(c, 'after', strings) };
      }), () => []),
      pantry: opt(j, 'pantry', list((x, q) => {
        const c = obj(x, q);
        return { before: req(c, 'before', (y) => pantryItemFromJson(y)), after: nul(c, 'after', (y) => pantryItemFromJson(y)) };
      }), () => []),
    });
  },

  batchToJson(b: UndoBatch): Json {
    const out: Json = { id: b.id, tool: b.tool, label: b.label, at: b.at };
    if (b.uid !== null) out['uid'] = b.uid;
    if (b.recipes.length > 0) out['recipes'] = b.recipes.map((c) => ({ before: recipeToJson(c.before), after: recipeToJson(c.after) }));
    if (b.removed.length > 0) out['removed'] = b.removed.map((r) => recipeToJson(r));
    if (b.repointed.length > 0) {
      out['repointed'] = b.repointed.map((r) => {
        const o: Json = { from: r.from, to: r.to };
        if (r.planIds.length > 0) o['planIds'] = [...r.planIds];
        if (r.cookLogIds.length > 0) o['cookLogIds'] = [...r.cookLogIds];
        return o;
      });
    }
    if (b.sources.length > 0) out['sources'] = b.sources.map((s) => ({ itemId: s.itemId, before: [...s.before], after: [...s.after] }));
    if (b.pantry.length > 0) {
      out['pantry'] = b.pantry.map((c) => (c.after === null ? { before: pantryItemToJson(c.before) } : { before: pantryItemToJson(c.before), after: pantryItemToJson(c.after) }));
    }
    return out;
  },

  fromJson(v: unknown): TidyData {
    const j = obj(v, '$');
    return {
      batches: opt(j, 'batches', list((x, p) => TidyJson.batchFromJson(x, p)), () => []),
      notDuplicates: [...new Set(opt(j, 'notDuplicates', strings, () => []))],
    };
  },

  toJson(d: TidyData): Json {
    const out: Json = {};
    if (d.batches.length > 0) out['batches'] = d.batches.map(TidyJson.batchToJson);
    if (d.notDuplicates.length > 0) out['notDuplicates'] = [...d.notDuplicates];
    return out;
  },
};

/** Tidy up's own memory on this phone: the last MAX_BATCHES applied batches of each tool and account, and the "Not
 * duplicates" answers. path null = memory only. */
export class TidyStore {
  static readonly MAX_BATCHES = 50;
  private readonly state = new MutableStateFlow<TidyData>(EMPTY_TIDY);
  private loaded = false;

  constructor(private readonly files: FilePort | null, readonly path: string | null) {}

  /** Empty until load has run. */
  get data(): StateFlow<TidyData> {
    return this.state.asStateFlow();
  }

  load(): TidyData {
    if (!this.loaded) {
      if (this.files !== null && this.path !== null) {
        try {
          const text = FileText.read(this.files, this.path);
          if (text !== null) this.state.value = TidyJson.fromJson(JSON.parse(text));
        } catch {
          // runCatching: a missing or unreadable file is an empty undo list
        }
      }
      this.loaded = true;
    }
    return this.state.value;
  }

  update(change: (d: TidyData) => TidyData): void {
    const d = change(this.load());
    const kept = new Map<string, number>();
    const next: TidyData = {
      ...d,
      batches: d.batches.filter((b) => {
        const key = `${b.uid ?? '\u0000'}|${b.tool}`;
        const n = (kept.get(key) ?? 0) + 1;
        kept.set(key, n);
        return n <= TidyStore.MAX_BATCHES;
      }),
    };
    // Written beside and renamed, so a crash half-way never leaves a broken undo list.
    if (this.files !== null && this.path !== null) FileText.writeAtomic(this.files, this.path, kotlinJsonEncode(TidyJson.toJson(next)));
    this.state.value = next;
  }

  clear(): void {
    if (this.files !== null && this.path !== null && this.files.exists(this.path)) this.files.delete(this.path);
    this.loaded = true;
    this.state.value = EMPTY_TIDY;
  }
}
