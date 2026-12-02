// Family pantry (Todd 2026-12-01: "family should share a pantry (you should switch between 'Me' and 'Family' in
// pantry)"): the family_pantry rows and their sync, the Me | Family switch, the scanner's target, low items -> which
// list, Have everything / Cook mode's pantry, and moving between the two pantries.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DataContainer } from '../../src/data/dataContainer';
import { SyncMappers } from '../../src/data/syncOutboxWriter';
import { LocalSyncStore } from '../../src/data/localSyncStore';
import { scanIntoPantry, type BarcodeLookup } from '../../src/grocery/barcode';
import { kx } from '../../src/kotlin/jsonElement';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { groceryItem, pantryItem, recipe, withCount, type PantryItem } from '../../src/model/models';
import { ingredient } from '../../src/model/units';
import {
  addPantryItemsToList,
  FamilyPantryPaths,
  FamilyPantryRepository,
  FamilyPantrySync,
  FamilyPantryWords,
  NoFamilyPantry,
  PantryMoves,
  PantryPlaces,
  withPantry,
} from '../../src/pantry/familyPantry';
import { HaveEverything } from '../../src/pantry/haveEverything';
import { pantryGroceryItem } from '../../src/pantry/pantryScreen';
import { FieldMerge, StampedDocs } from '../../src/sync/fieldMerge';
import { stampsModified } from '../../src/sync/firestoreValues';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';
import { Denied, FakeSyncRemote, Offline } from '../sync/fakeSyncRemote';

const open: { close(): void }[] = [];
let dir: string;
let t = 10_000;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-fampantry-'));
  t = 10_000;
});
afterEach(() => {
  open.splice(0).forEach((d) => d.close());
  rmSync(dir, { recursive: true, force: true });
});

function openData(): DataContainer {
  const sql = nodeSql(join(dir, 'recipe.db'));
  const scratch = nodeSql();
  open.push(sql, scratch);
  return DataContainer.open(sql, scratch, nodeFiles, { filesDir: join(dir, 'files') }, { clock: () => ++t }).container;
}

const F = 'fam1';
const PATH = FamilyPantryPaths.path(F);
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A data container whose current family F syncs. */
function inFamily(): DataContainer {
  const d = openData();
  d.pantryPlaces.setFamily({ id: F, name: 'The Clarks' });
  return d;
}

describe('family pantry rows', () => {
  test('writes go to family_pantry, never to the person own pantry; every field comes back', () => {
    const d = inFamily();
    const p = { ...pantryItem('', 'Black pepper', { category: 'SPICES' }), brand: "McCormick", quantity: '4 oz', note: 'top shelf' };
    d.familyPantry.upsert([p]);
    const [got] = d.familyPantry.all();
    expect(got).toMatchObject({ name: 'Black pepper', category: 'SPICES', brand: 'McCormick', quantity: '4 oz', note: 'top shelf', level: 'FULL' });
    expect(d.pantry.all()).toEqual([]);
    d.familyPantry.setCount(got!, 3);
    expect(d.familyPantry.all()[0]!.count).toBe(3);
    d.familyPantry.setCounted(d.familyPantry.all()[0]!, false);
    d.familyPantry.addContainer(d.familyPantry.all()[0]!);
    expect(d.familyPantry.all()[0]!.containers).toEqual([1, 1, 1, 1]); // three cans became three containers, plus one
    // The stored document is the cloud's shape: every field stamped, waiting to be sent.
    const row = d.familyPantry.rows.get(F, got!.id)!;
    expect(row.pending).toBe(true);
    expect(row.doc.ts.get('containers')).toBe(row.doc.ts.get('level'));
    expect(row.doc.ts.get('containers')).toBe(row.doc.ts.get('fraction'));
  });

  test('a remove is a stamped tombstone; Undo brings it back', () => {
    const d = inFamily();
    d.familyPantry.upsert([pantryItem('a', 'Salt')]);
    const salt = d.familyPantry.all()[0]!;
    d.familyPantry.delete('a');
    expect(d.familyPantry.all()).toEqual([]);
    expect(StampedDocs.isDeleted(d.familyPantry.rows.get(F, 'a')!.doc)).toBe(true);
    d.familyPantry.upsert([salt]);
    expect(d.familyPantry.all().map((p) => p.name)).toEqual(['Salt']);
    expect(kx.booleanOrNull(d.familyPantry.rows.get(F, 'a')!.doc.fields.get('isDeleted'))).toBe(false);
  });

  test('no family shown: nothing to read and a write is refused', () => {
    const d = openData();
    expect(d.familyPantry.all()).toEqual([]);
    expect(() => d.familyPantry.upsert([pantryItem('a', 'Salt')])).toThrow(NoFamilyPantry);
  });

  test('another family rows stay apart', () => {
    const d = inFamily();
    d.familyPantry.upsert([pantryItem('a', 'Salt')]);
    d.pantryPlaces.setFamily({ id: 'other', name: 'Other' });
    expect(d.familyPantry.all()).toEqual([]);
    d.pantryPlaces.setFamily({ id: F, name: 'The Clarks' });
    expect(d.familyPantry.all().length).toBe(1);
  });

  test('family pantry pushes stamp _m like the other family collections', () => {
    expect(stampsModified(PATH)).toBe(true);
    expect(stampsModified('families/x/boxes')).toBe(false);
  });
});

describe('family pantry sync', () => {
  function synced(remote = new FakeSyncRemote()) {
    const d = inFamily();
    const sync = new FamilyPantrySync(d.familyPantry, () => remote, d.pantryPlaces.familyId);
    return { d, remote, sync };
  }

  test('pending rows go up as families/{fid}/pantry docs with per-field stamps, then settle', async () => {
    const { d, remote, sync } = synced();
    d.familyPantry.upsert([pantryItem('a', 'Cumin', { category: 'SPICES' })]);
    sync.start();
    await sync.push();
    const up = remote.doc(PATH, 'a')!;
    expect(SyncMappers.decodePantry('a', up.fields)?.name).toBe('Cumin');
    expect(up.ts.get('name')).toBeGreaterThan(0);
    expect(d.familyPantry.rows.get(F, 'a')!.pending).toBe(false);
    // A later change goes up on its own (the table watch).
    d.familyPantry.setBars(d.familyPantry.all()[0]!, 2);
    await tick();
    await sync.push();
    expect(SyncMappers.decodePantry('a', remote.doc(PATH, 'a')!.fields)?.fraction).toBe(0.4);
    sync.stop();
  });

  test('another member change arrives; a field changed here meanwhile is kept (per-field last write wins)', async () => {
    const remote = new FakeSyncRemote();
    remote.deliverInitial = true;
    const { d, sync } = synced(remote);
    d.familyPantry.upsert([pantryItem('a', 'Rice', { category: 'BAKING' })]);
    sync.start();
    await sync.push();
    remote.failWith = new Offline();
    d.familyPantry.upsert([{ ...d.familyPantry.all()[0]!, note: 'brown' }]);
    remote.remoteWrite(PATH, 'a', StampedDocs.stamped({ brand: kx.str('Uncle Ben') }, ++t));
    const local = d.familyPantry.all()[0]!;
    expect(local.brand).toBe('Uncle Ben');
    expect(local.note).toBe('brown');
    expect(d.familyPantry.rows.get(F, 'a')!.pending).toBe(true);
    remote.failWith = null;
    await sync.push();
    const up = SyncMappers.decodePantry('a', remote.doc(PATH, 'a')!.fields)!;
    expect([up.brand, up.note]).toEqual(['Uncle Ben', 'brown']);
    sync.stop();
  });

  test('a delete made on another phone removes it here', async () => {
    const remote = new FakeSyncRemote();
    const { d, sync } = synced(remote);
    d.familyPantry.upsert([pantryItem('a', 'Oats')]);
    sync.start();
    await sync.push();
    remote.remoteWrite(PATH, 'a', StampedDocs.deleted(++t));
    expect(d.familyPantry.all()).toEqual([]);
    sync.stop();
  });

  test('a refusal (not a member) stops sending until the family changes; nothing personal is sent', async () => {
    const remote = new FakeSyncRemote();
    const { d, sync } = synced(remote);
    remote.failWith = new Denied();
    d.familyPantry.upsert([pantryItem('a', 'Oats')]);
    d.pantry.upsert([pantryItem('b', 'Mine only')]);
    sync.start();
    await sync.push();
    remote.failWith = null;
    await sync.push();
    expect(remote.pushes).toBe(0);
    d.pantryPlaces.setFamily({ id: 'fam2', name: 'New' });
    d.pantryPlaces.setFamily({ id: F, name: 'The Clarks' });
    await sync.push();
    expect(remote.pushedIds).toEqual(['a']);
    expect([...remote.docs.keys()]).toEqual([PATH]);
    sync.stop();
  });
});

describe('Me | Family switch', () => {
  test('no family: always Me; with one: the remembered side, kept per phone', () => {
    const d = openData();
    d.pantryPlaces.show('family');
    expect(d.pantryPlaces.place.value).toEqual({ side: 'me', familyId: null, familyName: null });
    expect(d.pantryPlaces.current()).toBe(d.pantry);
    d.pantryPlaces.setFamily({ id: F, name: 'The Clarks' });
    expect(d.pantryPlaces.place.value.side).toBe('family');
    expect(d.pantryPlaces.current()).toBe(d.familyPantry);
    expect(d.settings.pantrySide.value).toBe('family');
    d.pantryPlaces.show('me');
    expect(d.pantryPlaces.current()).toBe(d.pantry);
    expect(d.pantryPlaces.other()).toBe(d.familyPantry);
    // The family stops syncing (or the person leaves): back to their own, the choice kept for later.
    d.pantryPlaces.show('family');
    d.pantryPlaces.setFamily(null);
    expect(d.pantryPlaces.current()).toBe(d.pantry);
    expect(d.pantryPlaces.other()).toBeNull();
    expect(d.settings.pantrySide.value).toBe('family');
  });

  test('a fresh container on the same phone remembers Family', () => {
    const d = inFamily();
    d.pantryPlaces.show('family');
    const again = inFamily();
    expect(again.pantryPlaces.place.value.side).toBe('family');
    expect(d.pantryPlaces.place.value.side).toBe('family');
  });

  test('the places flow follows the switch', () => {
    const places = new PantryPlaces(openData().pantry, new FamilyPantryRepository(openData().db, () => 1, () => null), null);
    const seen: string[] = [];
    places.place.subscribe((p) => seen.push(p.side));
    places.setFamily({ id: F, name: 'X' });
    places.show('family');
    places.show('me');
    expect(seen).toEqual(['me', 'me', 'family', 'me']); // the family arriving is a change too (the switch shows)
  });
});

describe('scanner target', () => {
  const lookup: BarcodeLookup = { lookup: async () => ({ name: 'Garlic Powder', brand: 'Badia', package: null }) };

  test('the Pantry target writes into the pantry it was opened from', async () => {
    const d = inFamily();
    await scanIntoPantry(withPantry(d, d.familyPantry), lookup, '012345678905');
    expect(d.familyPantry.all().map((p) => [p.name, p.brand])).toEqual([['Garlic Powder', 'Badia']]);
    expect(d.pantry.all()).toEqual([]);
    await scanIntoPantry(withPantry(d, d.pantry), lookup, '012345678905');
    expect(d.pantry.all().length).toBe(1);
    expect(withPantry(d, d.pantry)).toBe(d);
  });
});

describe('low items -> which grocery list', () => {
  test('family pantry items go on the family list (the table while the family syncs)', () => {
    const d = inFamily();
    d.familyRoute.route('me', F, { stash: { plan: [], grocery: [] } });
    const out = addPantryItemsToList(d, 'family', [pantryGroceryItem(pantryItem('a', 'Flour'))]);
    expect(out).toBe('family');
    expect(d.grocery.all().map((g) => g.name)).toEqual(['Flour']);
    expect(FamilyPantryWords.addedTo('Flour', out)).toBe('Added Flour to the family list.');
  });

  test('own pantry items wait on the person own list (its stash) while the table is the family list', () => {
    const d = inFamily();
    const mine = { id: 'g1', fieldsJson: kx.toString(kx.obj(SyncMappers.groceryFields(groceryItem('g1', 'flour', 'Flour'), 0))), deleted: false, pending: false, updatedAt: 1 };
    d.familyRoute.route('me', F, { stash: { plan: [], grocery: [mine] } });
    const out = addPantryItemsToList(d, 'me', [pantryGroceryItem(pantryItem('a', 'Flour')), pantryGroceryItem(pantryItem('b', 'Sugar'))]);
    expect(out).toBe('mineWaiting');
    expect(d.grocery.all()).toEqual([]);
    const stashed = d.familyRoute.stashOf('me')!.grocery;
    const names = stashed.map((r) => SyncMappers.decodeGrocery(r.id, LocalSyncStore.parseFields(r.fieldsJson))!.name).sort();
    expect(names).toEqual(['Flour', 'Sugar']); // flour merged into the line already there
    expect(stashed.find((r) => r.id !== 'g1')!.pending).toBe(true);
    // Leaving the family puts them in the table, pending, so sync sends them.
    d.familyRoute.route('me', null);
    expect(FamilyPantryWords.addedTo('2', out)).toContain('Switch the List tab to Me');
  });

  test('own pantry items with the person own list on the table go straight on it', () => {
    const d = openData();
    expect(addPantryItemsToList(d, 'me', [groceryItem('x', 'eggs', 'Eggs')])).toBe('mine');
    expect(d.grocery.all().map((g) => g.name)).toEqual(['Eggs']);
  });
});

describe('Have everything and Cook mode use the pantry the switch shows', () => {
  const pancakes = recipe('p', 'Pancakes', { ingredients: [ingredient('Flour'), ingredient('Eggs')] });

  test('the family kitchen covers what the person own pantry does not, and the other way round', () => {
    const d = inFamily();
    d.pantry.upsert([pantryItem('', 'Flour'), pantryItem('', 'Eggs')]);
    d.familyPantry.upsert([pantryItem('', 'Flour')]);
    d.pantryPlaces.show('me');
    expect([...HaveEverything.readyIds([pancakes], d.pantryPlaces.current().all())]).toEqual(['p']);
    d.pantryPlaces.show('family');
    expect([...HaveEverything.readyIds([pancakes], d.pantryPlaces.current().all())]).toEqual([]);
  });

  test('Made it draws down the family pantry when Family is shown, and Undo puts it back', () => {
    const d = inFamily();
    const salty = recipe('s', 'Soup', { ingredients: [ingredient('1 tbsp salt', { name: 'salt' })] });
    d.pantry.upsert([pantryItem('m', 'Salt', { category: 'BASICS' })]);
    d.familyPantry.upsert([pantryItem('f', 'Salt', { category: 'BASICS' })]);
    d.pantryPlaces.show('family');
    const uses = d.pantryPlaces.current().drawDown(salty);
    expect(uses.length).toBe(1);
    expect(d.familyPantry.all()[0]!.fraction).toBeLessThan(1);
    expect(d.pantry.all()[0]!.fraction).toBe(1);
    d.pantryPlaces.current().undoDraw(uses);
    expect(d.familyPantry.all()[0]!.fraction).toBe(1);
  });
});

describe('moving between the pantries', () => {
  test('Move to Family pantry: gone from mine, in the family one (all details kept); Undo reverses it', () => {
    const d = inFamily();
    d.pantry.upsert([{ ...withCount(pantryItem('m', 'Tomatoes', { category: 'PANTRY' }), 4), brand: 'Hunts' }]);
    const item = d.pantry.all()[0]!;
    const m = PantryMoves.move(d.pantry, d.familyPantry, item);
    expect(d.pantry.all()).toEqual([]);
    const fam = d.familyPantry.all();
    expect(fam.map((p: PantryItem) => [p.name, p.count, p.brand])).toEqual([['Tomatoes', 4, 'Hunts']]);
    expect(fam[0]!.id).not.toBe('m');
    PantryMoves.undo(d.pantry, d.familyPantry, m);
    expect(d.familyPantry.all()).toEqual([]);
    expect(d.pantry.all().map((p) => p.name)).toEqual(['Tomatoes']);
  });

  test('already in the other pantry: that one is kept, this one leaves', () => {
    const d = inFamily();
    d.familyPantry.upsert([pantryItem('f', 'Paprika', { category: 'SPICES', level: 'LOW' })]);
    d.pantry.upsert([pantryItem('m', 'paprika', { category: 'SPICES' })]);
    const m = PantryMoves.move(d.pantry, d.familyPantry, d.pantry.all()[0]!);
    expect(m.placed).toBeNull();
    expect(d.familyPantry.all().map((p) => [p.id, p.level])).toEqual([['f', 'LOW']]);
    expect(d.pantry.all()).toEqual([]);
    PantryMoves.undo(d.pantry, d.familyPantry, m);
    expect(d.familyPantry.all().length).toBe(1);
    expect(d.pantry.all().length).toBe(1);
  });

  test('Copy my pantry to Family copies what the family lacks, once each, and leaves mine alone', () => {
    const d = inFamily();
    d.pantry.upsert([pantryItem('', 'Salt'), pantryItem('', 'Basil', { category: 'SPICES' }), pantryItem('', 'Cumin', { category: 'SPICES' })]);
    d.familyPantry.upsert([pantryItem('', 'salt')]);
    expect(PantryMoves.copyAll(d.pantry, d.familyPantry)).toBe(2);
    expect(d.familyPantry.all().map((p) => p.name).sort()).toEqual(['Basil', 'Cumin', 'salt']);
    expect(d.pantry.all().length).toBe(3);
    expect(PantryMoves.copyAll(d.pantry, d.familyPantry)).toBe(0);
    const ids = new Set(d.pantry.all().map((p) => p.id));
    expect(d.familyPantry.all().some((p) => ids.has(p.id))).toBe(false);
  });
});

describe('Move my pantry to the family pantry (Todd, 2026-12-02)', () => {
  test('everything moves; duplicates are combined as Tidy pantry combines them; nothing is lost; Undo puts it all back', () => {
    const d = inFamily();
    d.familyPantry.upsert([withCount(pantryItem('f-beans', 'Black beans', { category: 'PANTRY' }), 2), pantryItem('f-pap', 'Paprika', { category: 'SPICES', level: 'LOW', note: 'smoked' })]);
    d.pantry.upsert([
      withCount(pantryItem('m-beans', 'black bean', { category: 'PANTRY' }), 3),
      { ...pantryItem('m-pap', 'paprika', { category: 'SPICES' }), brand: 'McCormick' },
      pantryItem('m-cumin', 'Cumin', { category: 'SPICES' }),
      pantryItem('m-cumin2', 'cumin', { category: 'SPICES', level: 'HALF' }),
    ]);
    const beforeFamily = d.familyPantry.all();
    const plan = PantryMoves.planMoveAll(d.pantry.all(), d.familyPantry.all());
    expect(plan.moved.length).toBe(4);
    expect(plan.combined.map((c) => c.before.id).sort()).toEqual(['f-beans', 'f-pap']);
    expect(plan.placed.length).toBe(1); // the two cumins become one new family item
    const m = PantryMoves.moveAll(d.pantry, d.familyPantry);
    expect(d.pantry.all()).toEqual([]);
    const fam = new Map(d.familyPantry.all().map((p) => [p.name.toLowerCase(), p]));
    expect(fam.size).toBe(3);
    // Counts add up; the family's own id stays (one edit there); a lone brand is kept.
    expect(fam.get('black beans')!.count).toBe(5);
    expect(fam.get('black beans')!.id).toBe('f-beans');
    expect(fam.get('paprika')!.id).toBe('f-pap');
    expect(fam.get('paprika')!.brand).toBe('McCormick');
    expect(fam.get('paprika')!.note).toBe('smoked');
    // Two containers of cumin, each with its own amount.
    expect(fam.get('cumin')!.containers?.length).toBe(2);
    PantryMoves.undoAll(d.pantry, d.familyPantry, m);
    expect(d.pantry.all().map((p) => p.id).sort()).toEqual(['m-beans', 'm-cumin', 'm-cumin2', 'm-pap']);
    expect(d.familyPantry.all().map((p) => [p.id, p.count, p.brand]).sort()).toEqual(beforeFamily.map((p) => [p.id, p.count, p.brand]).sort());
  });

  test('only the picked items, when some are picked', () => {
    const d = inFamily();
    d.pantry.upsert([pantryItem('a', 'Salt'), pantryItem('b', 'Pepper', { category: 'SPICES' })]);
    PantryMoves.moveAll(d.pantry, d.familyPantry, [d.pantry.all().find((p) => p.id === 'b')!]);
    expect(d.pantry.all().map((p) => p.id)).toEqual(['a']);
    expect(d.familyPantry.all().map((p) => p.name)).toEqual(['Pepper']);
  });

  test('the confirm says how many, and how many are combined', () => {
    expect(FamilyPantryWords.moveAllConfirm(12, 0)).toBe(
      'All 12 items in your pantry go into the family pantry, where everyone in the family sees them. Nothing is lost, and your own pantry is left empty.',
    );
    expect(FamilyPantryWords.moveAllConfirm(1, 1)).toContain('The 1 item in your pantry goes');
    expect(FamilyPantryWords.moveAllConfirm(5, 2)).toContain('2 the family pantry already has are combined with its own.');
    expect(FamilyPantryWords.movedAll(5)).toBe('Moved 5 items to the family pantry.');
  });
});

test('FieldMerge sanity: a tombstone older than an edit does not hide it', () => {
  const doc = FieldMerge.merge(StampedDocs.deleted(5), StampedDocs.stamped({ name: kx.str('Salt') }, 6));
  expect(StampedDocs.isDeleted(doc)).toBe(false);
  expect(new MutableStateFlow(1).value).toBe(1);
});
