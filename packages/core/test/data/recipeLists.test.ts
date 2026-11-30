// The shared recipe lists (RecipeRepository.observe / observeAll / all): whatever was written, by whatever path, they
// must hold exactly what the table's own statements give, in the same order, and read far less to get there.
import { afterEach, expect, test } from 'vitest';
import { RecipeDatabase, type RecipeEntity } from '../../src/data/recipeDatabase';
import { RecipeJson, RecipeRepository, toRecipeEntity } from '../../src/data/repositories';
import { prepareRoomDatabase } from '../../src/data/roomSchema';
import { SyncOutboxWriter } from '../../src/data/syncOutboxWriter';
import type { SqlPort } from '../../src/data/sqlPort';
import { copyRecipe, MY_BOX, recipe as mkRecipe, type Recipe } from '../../src/model/models';
import { step } from '../../src/model/units';
import { nodeSql } from './nodeSql';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((d) => d.close()));

/** A database whose SELECTs of the recipes table are counted: [whole rows read, statements]. */
function container() {
  const inner = nodeSql();
  const scratch = nodeSql();
  open.push(inner, scratch);
  prepareRoomDatabase(inner, scratch, { wal: false });
  const reads = { wholeRows: 0, statements: 0 };
  const sql: SqlPort = {
    exec: (q) => inner.exec(q),
    run: (q, p) => inner.run(q, p),
    all: (q, p) => {
      const rows = inner.all(q, p);
      if (/FROM recipes/.test(q)) {
        reads.statements++;
        if (q.startsWith('SELECT *')) reads.wholeRows += rows.length;
      }
      return rows;
    },
  };
  const db = new RecipeDatabase(sql);
  let t = 1000;
  const clock = () => ++t;
  return { db, reads, clock, recipes: new RecipeRepository(db, clock, new SyncOutboxWriter(db, () => null, clock)) };
}

const make = (id: string, title: string, boxId: string = MY_BOX): Recipe => mkRecipe(id, title, { boxId, steps: [step(`Cook ${title}.`)] });
const titles = (rs: readonly Recipe[]): string[] => rs.map((r) => `${r.id}:${r.title}`);

/** What the table's own statements give, decoded apart from any cache. */
const fromTable = (db: RecipeDatabase, boxId: string | null): Recipe[] => db.recipes.rows(boxId).map((e: RecipeEntity) => RecipeJson.decodeRecipe(e.json));

test('one save reads one row whole, however many screens watch, and each is told once', () => {
  const c = container();
  c.recipes.addNew(Array.from({ length: 300 }, (_, i) => make(`r${i}`, `Dish ${i}`)), 500);
  const seen: string[][] = [[], [], []];
  const subs = [c.recipes.observe((rs) => seen[0]!.push(`${rs.length}`)), c.recipes.observeAll((rs) => seen[1]!.push(`${rs.length}`)), c.recipes.observe((rs) => seen[2]!.push(`${rs.length}`))];
  // Two lists (my box, every recipe), each read whole once; the third watcher shares the first one's.
  expect(c.reads.wholeRows).toBe(600);
  c.reads.wholeRows = 0;
  c.reads.statements = 0;
  c.recipes.toggleFavorite('r7');
  // The save's own two gets (1 row each), then the one changed row; the rest is ids only.
  expect(c.reads.wholeRows).toBe(3);
  expect(seen).toEqual([['300', '300'], ['300', '300'], ['300', '300']]);
  expect(c.recipes.all().find((r) => r.id === 'r7')?.favorite).toBe(true);
  expect(c.recipes.all()[0]?.id).toBe('r7'); // newest change first
  // Sync's bookkeeping wakes nobody and reads nothing.
  c.reads.wholeRows = 0;
  c.db.writeQuietly('UPDATE recipes SET pendingSync = 0 WHERE id = ?', ['r7']);
  expect(c.reads.wholeRows).toBe(0);
  expect(seen[0]).toEqual(['300', '300']);
  subs.forEach((s) => s.close());
  c.recipes.toggleFavorite('r8');
  expect(seen[0]).toEqual(['300', '300']); // closed: not told again
});

test('unchanged recipes stay the very same objects, and a watcher whose list did not change is not told', () => {
  const c = container();
  c.recipes.saveAll([make('a', 'Mine'), make('g', 'Shared', 'group-1')]);
  const mine: Recipe[][] = [];
  const all: Recipe[][] = [];
  c.recipes.observe((rs) => mine.push(rs));
  c.recipes.observeAll((rs) => all.push(rs));
  c.recipes.update('g', (r) => copyRecipe(r, { title: 'Shared, renamed' }));
  expect(mine.length).toBe(1); // nothing in my box changed
  expect(all.length).toBe(2);
  expect(all[1]!.find((r) => r.id === 'a')).toBe(all[0]!.find((r) => r.id === 'a'));
  expect(all[1]!.find((r) => r.id === 'g')?.title).toBe('Shared, renamed');
  expect(all[0]).not.toBe(all[1]); // each telling has its own array
});

test('a read inside a transaction sees its own writes, and a rollback leaves nothing behind', () => {
  const c = container();
  c.recipes.saveAll([make('a', 'A'), make('b', 'B')]);
  const told: string[][] = [];
  c.recipes.observeAll((rs) => told.push(titles(rs)));
  expect(() =>
    c.db.transaction(() => {
      c.recipes.save(make('c', 'C'));
      c.recipes.delete('a');
      expect(titles(c.recipes.all()).sort()).toEqual(['b:B', 'c:C']);
      throw new Error('undo it');
    }),
  ).toThrow('undo it');
  expect(titles(c.recipes.all()).sort()).toEqual(['a:A', 'b:B']);
  expect(told.length).toBe(1); // watchers never saw the undone state
  c.db.transaction(() => {
    c.recipes.save(make('c', 'C'));
    c.recipes.delete('a');
  });
  expect(told.length).toBe(2); // told once, after the whole transaction
  expect(told[1]!.slice().sort()).toEqual(['b:B', 'c:C']);
});

test('a write that cannot name its rows, and a batch too big to read row by row, read the lists whole', () => {
  const c = container();
  c.recipes.addNew(Array.from({ length: 150 }, (_, i) => make(`r${i}`, `Dish ${i}`)), 5000);
  let last: Recipe[] = [];
  c.recipes.observeAll((rs) => (last = rs));
  c.db.write(['recipes'], "UPDATE recipes SET isDeleted = 1 WHERE id IN ('r1', 'r2')");
  expect(last.length).toBe(148);
  expect(titles(last)).toEqual(titles(fromTable(c.db, null)));
  c.reads.wholeRows = 0;
  c.recipes.addNew(Array.from({ length: 120 }, (_, i) => make(`n${i}`, `New ${i}`)), 6000);
  expect(last.length).toBe(268);
  expect(titles(last)).toEqual(titles(fromTable(c.db, null)));
});

test('the id-only statements run the same plan as the whole-row ones, so equal times keep their order', () => {
  const c = container();
  // An import stamps every recipe with one time: the order among them is the table's, and must not move.
  c.recipes.addNew(Array.from({ length: 400 }, (_, i) => make(`r${(i * 7919) % 400}`, `Dish ${i}`, i % 3 === 0 ? 'group-1' : MY_BOX)), 5000);
  const plan = (q: string, p: string[] = []): string => c.db.sql.all(`EXPLAIN QUERY PLAN ${q}`, p).map((r) => String(r['detail'])).join(' / ');
  expect(plan('SELECT id FROM recipes WHERE isDeleted = 0 ORDER BY updatedAt DESC')).toBe(plan('SELECT * FROM recipes WHERE isDeleted = 0 ORDER BY updatedAt DESC'));
  expect(plan('SELECT id FROM recipes WHERE isDeleted = 0 AND boxId = ? ORDER BY updatedAt DESC', [MY_BOX])).toBe(
    plan('SELECT * FROM recipes WHERE isDeleted = 0 AND boxId = ? ORDER BY updatedAt DESC', [MY_BOX]),
  );
  for (const box of [null, MY_BOX, 'group-1']) expect(c.db.recipes.ids(box)).toEqual(c.db.recipes.rows(box).map((e) => e.id));
});

test('whatever is written, by any path, the lists are what the table gives', () => {
  const c = container();
  let seed = 20261130;
  const next = (n: number): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const boxes = [MY_BOX, MY_BOX, 'group-1'];
  const id = (): string => `r${next(60)}`;
  const latest: { mine: Recipe[]; all: Recipe[]; group: Recipe[] } = { mine: [], all: [], group: [] };
  c.recipes.observe((rs) => (latest.mine = rs));
  c.recipes.observeAll((rs) => (latest.all = rs));
  c.recipes.observe((rs) => (latest.group = rs), 'group-1');
  const check = (when: string): void => {
    expect(titles(latest.all), when).toEqual(titles(fromTable(c.db, null)));
    expect(titles(latest.mine), when).toEqual(titles(fromTable(c.db, MY_BOX)));
    expect(titles(latest.group), when).toEqual(titles(fromTable(c.db, 'group-1')));
    expect(JSON.stringify(c.recipes.all()), when).toBe(JSON.stringify(fromTable(c.db, null)));
  };
  const ops: readonly (() => void)[] = [
    () => c.recipes.save(make(id(), `Saved ${next(1000)}`, boxes[next(3)])),
    () => c.recipes.save(make(id(), `Saved ${next(1000)}`, boxes[next(3)])),
    () => c.recipes.toggleFavorite(id()),
    () => c.recipes.setRating(id(), 1 + next(5)),
    () => c.recipes.delete(id()),
    () => c.recipes.saveAll(Array.from({ length: next(8) }, () => make(id(), `Batch ${next(1000)}`, boxes[next(3)]))),
    () => c.recipes.addNew(Array.from({ length: next(5) }, (_, i) => make(`x${next(100000)}-${i}`, `Import ${next(1000)}`)), 7000 + next(3)),
    () => c.recipes.restorePhoto(id(), `/photos/${next(9)}.jpg`),
    // Sync writes a row straight through the DAO, deleted or not, and marks rows sent without waking anyone.
    () => c.db.recipes.upsert({ ...toRecipeEntity(copyRecipe(make(id(), `Synced ${next(1000)}`, boxes[next(3)]), { updatedAt: 4000 + next(4000) })), isDeleted: next(4) === 0, pendingSync: false }),
    () => c.db.writeQuietly('UPDATE recipes SET pendingSync = 0 WHERE id = ?', [id()]),
    // A statement that names no rows.
    () => c.db.write(['recipes'], 'UPDATE recipes SET isDeleted = 1 WHERE id = ?', [id()]),
    () => c.db.write(['recipes'], 'UPDATE recipes SET updatedAt = updatedAt + 1 WHERE boxId = ?', ['group-1']),
    () => c.db.transaction(() => {
      c.recipes.save(make(id(), `In a transaction ${next(1000)}`));
      c.recipes.delete(id());
      expect(JSON.stringify(c.recipes.all())).toBe(JSON.stringify(fromTable(c.db, null)));
    }),
    () => {
      try {
        c.db.transaction(() => {
          c.recipes.save(make(id(), 'Never kept'));
          c.recipes.all();
          c.recipes.delete(id());
          throw new Error('rolled back');
        });
      } catch {
        // expected
      }
    },
  ];
  for (let i = 0; i < 1500; i++) {
    const op = next(ops.length);
    ops[op]!();
    check(`step ${i}, op ${op}`);
  }
  expect(latest.all.length).toBeGreaterThan(20);
}, 60_000);
