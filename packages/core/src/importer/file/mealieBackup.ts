// Port of coquina_flutter lib/importer/file/mealie_backup.dart (Kotlin MealieBackup.kt): Mealie's full backup.
// database.json is a dump of EVERY table, people and secrets included. Only the tables and columns named here are ever
// built; everything else is skipped character by character and no other entry is opened (pictures excepted). Nothing
// read here is logged.
import { KxLiteral, KxNull, KxObject, type JsonElement } from '../../kotlin/jsonElement';
import { kotlinDoubleCompare, kotlinToDoubleOrNull } from '../../kotlin/numbers';
import { kotlinIsBlank } from '../../kotlin/strings';
import { ImportRefused } from './importSafety';
import { useStream } from './javaIo';
import { JsonFormats } from './jsonFormats';
import { Jo, JsonPull } from './jsonPull';
import { RecipeBuilder, type Sink } from './recipeBuilder';
import { TextSource, Txt } from './safeText';
import type { SafeZip } from './safeZip';

const TABLES = new Map<string, Set<string>>([
  ['recipes', new Set(['id', 'name', 'slug', 'description', 'recipe_yield', 'recipe_yield_quantity', 'recipe_servings', 'total_time', 'prep_time', 'perform_time', 'cook_time', 'rating', 'org_url', 'group_id', 'household_id'])],
  ['recipe_instructions', new Set(['recipe_id', 'position', 'title', 'summary', 'text'])],
  ['recipes_ingredients', new Set(['recipe_id', 'position', 'title', 'note', 'quantity', 'unit_id', 'food_id', 'original_text'])],
  ['ingredient_foods', new Set(['id', 'name'])],
  ['ingredient_units', new Set(['id', 'name'])],
  ['categories', new Set(['id', 'name'])],
  ['tags', new Set(['id', 'name'])],
  ['recipes_to_categories', new Set(['recipe_id', 'category_id'])],
  ['recipes_to_tags', new Set(['recipe_id', 'tag_id'])],
  ['notes', new Set(['recipe_id', 'position', 'title', 'text'])],
]);
const ID_RX = /^[0-9a-fA-F-]{8,40}$/;

/** Where a backup keeps pictures is not confirmed: data/recipes/<id>/images/original.*, id with or without dashes. */
function photoOf(zip: SafeZip, id: string): string | null {
  if (!ID_RX.test(id)) return null;
  const hex = id.replaceAll('-', '');
  if (hex.length !== 32) return null;
  const dashed = [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)].join('-');
  for (const dir of [`data/recipes/${dashed}/images/`, `data/recipes/${hex}/images/`, `recipes/${dashed}/images/`]) {
    const found = JsonFormats.imageIn(zip, dir);
    if (found !== null) return found;
  }
  return null;
}

export const MealieBackup = {
  /** False when this is not a Mealie backup. */
  read(zip: SafeZip, entry: string, sink: Sink): boolean {
    const rows = new Map<string, KxObject[]>();
    let count = 0;
    let chars = 0;
    let isMealie = false;
    const isObject = useStream(new TextSource(() => zip.open(entry)).reader(), (r) => {
      const json = new JsonPull(r, sink.ctx.limits, null);
      if (json.peekChar() !== '{') return false;
      json.obj((table) => {
        const columns = TABLES.get(table);
        if (table === 'alembic_version') isMealie = true;
        if (columns === undefined || json.peekChar() !== '[') json.skip();
        else {
          if (!rows.has(table)) rows.set(table, []);
          const list = rows.get(table)!;
          json.array(() => {
            sink.ctx.budget.check();
            if (json.peekChar() !== '{') json.skip();
            else {
              const row = new Map<string, JsonElement>();
              json.obj((col) => {
                if (columns.has(col)) row.set(col, json.element());
                else json.skip();
              });
              if (++count > sink.ctx.limits.maxTableRows) throw new ImportRefused('LIMIT', 'rows');
              for (const v of row.values()) chars += v instanceof KxLiteral || v instanceof KxNull ? v.content.length : 1000000;
              if (chars > sink.ctx.limits.maxTotalChars) throw new ImportRefused('LIMIT', 'text');
              list.push(new KxObject(row));
            }
          });
        }
      });
      return true;
    });
    if (!isObject) return false;
    if (!isMealie || !rows.has('recipes') || !rows.has('recipes_ingredients')) return false;

    const names = (table: string): Map<string, string> => {
      const m = new Map<string, string>();
      for (const o of rows.get(table) ?? []) {
        const id = Jo.text(o, ['id']);
        const name = Jo.text(o, ['name']);
        if (id !== null && name !== null) m.set(id, name);
      }
      return m;
    };
    const byRecipe = (table: string): Map<string, KxObject[]> => {
      const grouped = new Map<string, KxObject[]>();
      for (const o of rows.get(table) ?? []) {
        const k = Jo.text(o, ['recipe_id']) ?? '';
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k)!.push(o);
      }
      const pos = (it: KxObject): number => {
        const p = Jo.text(it, ['position']);
        return (p === null ? null : kotlinToDoubleOrNull(p)) ?? 0.0;
      };
      for (const [k, l] of grouped) {
        grouped.set(
          k,
          l
            .map((x, i) => [x, pos(x), i] as const)
            .sort((a, b) => kotlinDoubleCompare(a[1], b[1]) || a[2] - b[2])
            .map((t) => t[0]),
        );
      }
      return grouped;
    };
    const foods = names('ingredient_foods');
    const units = names('ingredient_units');
    const categories = names('categories');
    const tags = names('tags');
    const ingredients = byRecipe('recipes_ingredients');
    const steps = byRecipe('recipe_instructions');
    const notes = byRecipe('notes');
    const inCategory = byRecipe('recipes_to_categories');
    const inTag = byRecipe('recipes_to_tags');
    const recipes = rows.get('recipes') ?? [];
    const lookup = (m: Map<string, string>, k: string | null): string | null => (k === null ? null : (m.get(k) ?? null));

    for (const o of recipes) {
      const label = sink.nextLabel();
      sink.guard(
        () => Jo.text(o, ['name']) ?? label,
        () => {
          const id = Jo.text(o, ['id']) ?? '';
          const b = new RecipeBuilder(sink.ctx, 'MEALIE', label);
          b.externalId = id;
          b.titleOf(Jo.text(o, ['name']));
          b.descriptionOf(Jo.text(o, ['description']));
          for (const i of ingredients.get(id) ?? []) {
            const title = Jo.text(i, ['title']);
            if (title !== null && !kotlinIsBlank(title)) b.section = title;
            b.ingredient(
              JsonFormats.mealieLine(Jo.text(i, ['quantity']), lookup(units, Jo.text(i, ['unit_id'])), lookup(foods, Jo.text(i, ['food_id'])), Jo.text(i, ['note']), Jo.text(i, ['original_text']), b),
              b.section,
            );
          }
          b.section = null;
          for (const s of steps.get(id) ?? []) {
            const title = Jo.text(s, ['title']);
            if (title !== null && !kotlinIsBlank(title)) b.section = title;
            b.step(JsonFormats.joined(Jo.text(s, ['summary']), Jo.text(s, ['text'])), b.section);
          }
          const people = Txt.number(Jo.text(o, ['recipe_servings']));
          if (people !== '' && people !== '0') b.servings(people);
          const qn = Txt.number(Jo.text(o, ['recipe_yield_quantity']));
          const q = qn === '0' ? '' : qn;
          b.yields([q, Jo.text(o, ['recipe_yield']) ?? ''].filter((it) => !kotlinIsBlank(it)).join(' '));
          b.time('prep', Jo.text(o, ['prep_time']));
          b.time('cook', Jo.text(o, ['perform_time', 'cook_time']));
          b.time('total', Jo.text(o, ['total_time']));
          for (const it of inCategory.get(id) ?? []) b.tag(lookup(categories, Jo.text(it, ['category_id'])));
          for (const it of inTag.get(id) ?? []) b.tag(lookup(tags, Jo.text(it, ['tag_id'])));
          b.rating(Jo.text(o, ['rating']));
          b.sourceUrl(Jo.text(o, ['org_url']));
          for (const it of notes.get(id) ?? []) b.note(JsonFormats.joined(Jo.text(it, ['title']), Jo.text(it, ['text']), ': '));
          const photo = photoOf(zip, id);
          if (photo !== null) b.photoEntry(zip, photo);
          sink.add(b.build());
        },
      );
    }
    const distinct = (key: string): Set<string> => new Set(recipes.map((it) => Jo.text(it, [key])).filter((v): v is string => v !== null));
    if (distinct('group_id').size > 1 || distinct('household_id').size > 1) sink.warn("This backup holds recipes of more than one Mealie group or household. Untick what isn't yours.");
    sink.warn("This is a full Mealie backup. Only the recipes were read, never the accounts in it. Delete the file when you're done.");
    return true;
  },
};
