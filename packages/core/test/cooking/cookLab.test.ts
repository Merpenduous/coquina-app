// Cooking lab (2026-12-01): each cook's notes, kept in cook_lab beside Room's cook_log, and carried in the backup zip.
import { afterEach, expect, test } from 'vitest';
import { CookLabs, EMPTY_COOK_LAB } from '../../src/cooking/cookLab';
import { RecipeDatabase } from '../../src/data/recipeDatabase';
import { cookLog, RecipeRepository, type CookLog } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import { cookLogFromJson, cookLogToJson } from '../../src/importer/file/coquinaBox';
import { recipe } from '../../src/model/models';
import { nodeSql } from '../data/nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

function repo() {
  const sql = nodeSql();
  const scratch = nodeSql();
  open.push(sql, scratch);
  prepareRoomDatabase(sql, scratch, { wal: false });
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  return { db, recipes: new RecipeRepository(db, clock, new SyncOutboxWriter(db, () => null, clock)) };
}

test('tidied: trimmed text, whole minutes in range, zero minutes is none', () => {
  expect(CookLabs.of({ worked: '  crisp edges ', minutes: 12.4 })).toEqual({ ...EMPTY_COOK_LAB, worked: 'crisp edges', minutes: 12 });
  expect(CookLabs.of({ minutes: 0 }).minutes).toBeNull();
  expect(CookLabs.of({ minutes: 9999 }).minutes).toBe(600);
  expect(CookLabs.isEmpty(CookLabs.of({ worked: '   ' }))).toBe(true);
  expect(CookLabs.fromJson('junk')).toEqual(EMPTY_COOK_LAB);
  expect(CookLabs.minutesText(-5)).toBe('5 min shorter');
  expect(CookLabs.noteLine(CookLabs.of({ changes: 'yogurt for sour cream', minutes: 10 }), new Date(2026, 11, 1).getTime())).toBe('Dec 1, 2026: yogurt for sour cream; 10 min longer');
  expect(CookLabs.noteLine(CookLabs.of({ worked: 'great' }), 0)).toBeNull();
});

test('a cook keeps its notes; empty notes remove them, keeping only its time (madeSeconds, 2026-12-06)', () => {
  const c = repo();
  const r = c.recipes.save(recipe('', 'Bread'));
  const plain = c.recipes.logCook(cookLog('', r.id, 5));
  const id = c.recipes.logCook({ ...cookLog('', r.id, 9), lab: CookLabs.of({ failed: 'too salty', occasion: 'Christmas 2026' }) });
  let seen: CookLog[] = [];
  const sub = c.recipes.observeCooks(r.id, (cs) => (seen = cs));
  expect(seen.map((x) => x.id)).toEqual([id, plain]);
  expect(seen[0]!.lab).toEqual({ ...EMPTY_COOK_LAB, failed: 'too salty', occasion: 'Christmas 2026', madeSeconds: 0 });
  expect(CookLabs.hasNotes(seen[1]!.lab)).toBe(false);
  expect(seen[1]!.lab?.madeSeconds).toBe(0);
  c.recipes.setCookLab(plain, CookLabs.of({ worked: 'perfect crumb' }));
  expect(seen.find((x) => x.id === plain)?.lab?.worked).toBe('perfect crumb');
  c.recipes.setCookLab(id, EMPTY_COOK_LAB);
  expect(seen.find((x) => x.id === id)!.lab).toEqual({ ...EMPTY_COOK_LAB, madeSeconds: 0 });
  sub.close();
  expect(c.recipes.allCooks().map((x) => x.lab?.worked ?? null)).toEqual(['perfect crumb', '']);
});

test('the backup zip carries the notes, and an import brings them back', () => {
  const c = repo();
  const r = c.recipes.save(recipe('', 'Soup'));
  c.recipes.logCook({ ...cookLog('', r.id, 7), lab: CookLabs.of({ changes: 'less salt', minutes: -5 }) });
  const json = c.recipes.allCooks().map((x) => cookLogToJson(x));
  expect(json[0]!['lab']).toEqual({ changes: 'less salt', minutes: -5, madeSeconds: 0 });
  expect('lab' in cookLogToJson(cookLog('a', 'b', 1))).toBe(false);
  const back = json.map(cookLogFromJson);
  const d = repo();
  const r2 = d.recipes.save(recipe('', 'Soup'));
  d.recipes.addCooks(back.map((x) => ({ ...x, recipeId: r2.id })));
  expect(d.recipes.allCooks()[0]!.lab).toEqual({ ...EMPTY_COOK_LAB, changes: 'less salt', minutes: -5, madeSeconds: 0 });
});
