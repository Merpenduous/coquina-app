// Twin of coquina_flutter test/data/meal_train_repository_test.dart (Kotlin MealTrainRepositoryTest, 5 tests), plus
// the organiser edit and the requeue after sign-in.
import { beforeEach, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { DataContainer } from '../../src/data/dataContainer';
import { MealTrainRepository } from '../../src/data/mealTrainRepository';
import { mealTrainEntity, mealTrainSlotEntity } from '../../src/data/recipeDatabase';
import { LocalDate } from '../../src/kotlin/time';
import { mealTrain, type MealTrain } from '../../src/mealtrain/mealTrain';
import { nodeSql } from './nodeSql';

let auth: FakeAuthService;
let c: DataContainer;
const mon = LocalDate.of(2026, 3, 2);

beforeEach(() => {
  auth = new FakeAuthService();
  c = DataContainer.inMemory(nodeSql(), nodeSql(), { auth });
});

const draft = (groupId = 'group-family'): MealTrain =>
  mealTrain('', groupId, '', 'The Parkers', mon, mon.plusDays(6), { address: '12 Elm Street', dropoffWindow: '5-6 pm', allergies: 'No peanuts' });

const outbox = () => c.db.syncOutbox.next(50);

test('createAndClaimSignedOutStaysLocal', () => {
  const id = c.mealTrains.create(draft(), [mon, mon.plusDays(2), mon.plusDays(9)]);
  const train = c.mealTrains.get(id)!;
  expect(train.organizerUid).toBe(MealTrainRepository.localUid);
  expect(c.mealTrains.slots(id).length).toBe(2); // the day outside the range is dropped
  expect(c.mealTrains.claim(id, mon, 'Lasagna', 'MEAL').kind).toBe('Claimed');
  expect(c.mealTrains.slots(id)[0]!.claim!.volunteerName).toBe('You');
  expect(c.mealTrains.claim(id, mon, 'Soup', 'MEAL').kind).toBe('AlreadyClaimed');
  expect(c.mealTrains.claim(id, mon.plusDays(1), 'Soup', 'MEAL')).toEqual({ kind: 'NotNeeded' });
  expect(c.db.syncOutbox.count()).toBe(0);
  expect(c.mealTrains.canSeePrivate(train, c.mealTrains.slots(id))).toBe(true);
});

test('signedInSharedGroupQueuesOutboxWithPrivateSplit', () => {
  auth.setUser(authUser('uid-1', 'a@example.com', 'Ann Lee', null));
  const id = c.mealTrains.create(draft('g42'), [mon]);
  const items = outbox();
  const train = items.filter((it) => it.collection === 'groups/g42/mealTrains');
  expect(train.length).toBe(1);
  expect(train[0]!.fieldsJson.includes('Elm')).toBe(false);
  expect(train[0]!.fieldsJson.includes('uid-1')).toBe(true);
  const priv = items.filter((it) => it.collection === `groups/g42/mealTrains/${id}/private`);
  expect(priv.length).toBe(1);
  expect(priv[0]!.docId).toBe('details');
  expect(priv[0]!.fieldsJson.includes('12 Elm Street')).toBe(true);
  expect(items.filter((it) => it.collection === `groups/g42/mealTrains/${id}/slots`).length).toBe(1);

  c.mealTrains.claim(id, mon, 'Chili', 'MEAL');
  const claims = outbox().filter((it) => it.collection === `groups/g42/mealTrains/${id}/claims`);
  expect(claims.length).toBe(1);
  expect(claims[0]!.docId).toBe('uid-1');
  const slotId = c.mealTrains.slots(id)[0]!.id;
  // The rules' claims/{uid} shape: {slotId, updatedAt} and nothing else.
  expect(new Set(Object.keys(JSON.parse(claims[0]!.fieldsJson) as object))).toEqual(new Set(['slotId', 'updatedAt']));
  expect(claims[0]!.fieldsJson.includes(slotId)).toBe(true);
  expect(c.mealTrains.slots(id)[0]!.claim!.volunteerName).toBe('Ann'); // the group sees the first name only

  // Releasing the only day writes no index (the stale one points at a free slot and grants nothing).
  c.db.syncOutbox.clear();
  expect(c.mealTrains.unclaim(id, mon)).toBe(true);
  const after = outbox();
  expect(after.every((it) => !it.collection.endsWith('/claims'))).toBe(true);
  const slots = after.filter((it) => it.collection.endsWith('/slots'));
  expect(slots.length).toBe(1);
  expect(slots[0]!.fieldsJson.includes('"volunteerUid":null')).toBe(true);
});

test('no name on the sign-in: the group sees "A Coquina cook" on the day, never part of the email', () => {
  auth.setUser(authUser('uid-1', 'cat.fakename@example.com', null, null));
  const id = c.mealTrains.create(draft('g42'), [mon]);
  c.mealTrains.claim(id, mon, 'Chili', 'MEAL');
  expect(c.mealTrains.slots(id)[0]!.claim!.volunteerName).toBe('A Coquina cook');
  const all = outbox().map((it) => it.fieldsJson).join('\n');
  expect(all).not.toContain('cat.fakename');
  expect(all).toContain('A Coquina cook');
});

test('localStubGroupNeverSyncsEvenSignedIn', () => {
  auth.setUser(authUser('uid-1', null, null, null));
  const id = c.mealTrains.create(draft(), [mon]);
  c.mealTrains.claim(id, mon, 'Chili', 'MEAL');
  expect(c.db.syncOutbox.count()).toBe(0);
});

const trainRow = (id: string, groupId: string, organizer: string, address: string | null, window: string | null) =>
  mealTrainEntity({
    id, groupId, organizerUid: organizer, recipientName: 'The Parkers', address, dropoffWindow: window, householdSize: 4,
    allergies: null, notes: null, startEpochDay: mon.toEpochDay(), endEpochDay: mon.plusDays(3).toEpochDay(), daysNeededMask: 127,
    giftCardOk: false, createdAt: 1, updatedAt: 1,
  });
const slotRow = (id: string, trainId: string, day: LocalDate, uid: string | null, name: string | null, dish: string | null) =>
  mealTrainSlotEntity({ id, trainId, epochDay: day.toEpochDay(), volunteerUid: uid, volunteerName: name, dishTitle: dish, recipeId: null, takeout: false, note: null, updatedAt: 1 });

test('claimOnADayWithoutASlotIsRefusedAndWritesNothing', () => {
  auth.setUser(authUser('uid-1', null, null, null));
  // A train synced from someone else with every weekday needed but no slots opened yet.
  c.db.mealTrains.upsert(trainRow('t8', 'g42', 'someone-else', null, null));
  expect(c.mealTrains.claim('t8', mon.plusDays(1), 'Tacos', 'MEAL')).toEqual({ kind: 'NoSlot' });
  expect(c.mealTrains.slots('t8')).toEqual([]);
  expect(c.db.syncOutbox.count()).toBe(0);
});

test('nonClaimerCannotSeePrivateAndCannotUnclaimOthers', () => {
  c.db.mealTrains.upsert(trainRow('t9', 'group-family', 'someone-else', '12 Elm Street', '5-6 pm'));
  c.db.mealTrains.upsertSlots([slotRow('s1', 't9', mon, 'bob', 'Bob', 'Soup')]);
  const train = c.mealTrains.get('t9')!;
  expect(c.mealTrains.canSeePrivate(train, c.mealTrains.slots('t9'))).toBe(false);
  expect(c.mealTrains.unclaim('t9', mon)).toBe(false);
  expect(c.mealTrains.delete('t9')).toBe(false);
  // Claim a day: now the address is visible.
  c.db.mealTrains.upsertSlots([slotRow('s2', 't9', mon.plusDays(1), null, null, null)]);
  expect(c.mealTrains.claim('t9', mon.plusDays(1), 'Tacos', 'MEAL').kind).toBe('Claimed');
  expect(c.mealTrains.canSeePrivate(train, c.mealTrains.slots('t9'))).toBe(true);
  expect(c.mealTrains.unclaim('t9', mon.plusDays(1))).toBe(true);
});

test('organiser edit asks before dropping a claimed day, then releases it', () => {
  const id = c.mealTrains.create(draft(), [mon, mon.plusDays(1)]);
  c.mealTrains.claim(id, mon, 'Lasagna', 'MEAL');
  const edited = { ...c.mealTrains.get(id)!, recipientName: '  The Parker family ' };
  const ask = c.mealTrains.updateDetails(id, edited, [mon.plusDays(1), mon.plusDays(3)]);
  expect(ask.kind).toBe('NeedsConfirm');
  expect(c.mealTrains.slots(id).length).toBe(2); // nothing written
  expect(c.mealTrains.updateDetails(id, { ...edited, recipientName: ' ' }, [mon])).toEqual({ kind: 'NoName' });
  expect(c.mealTrains.updateDetails(id, edited, [mon.plusDays(20)])).toEqual({ kind: 'NoDays' });
  const done = c.mealTrains.updateDetails(id, edited, [mon.plusDays(1), mon.plusDays(3)], true);
  expect(done).toEqual({ kind: 'Saved', removedSlotIds: [`${id}-${mon.toEpochDay()}`] });
  expect(c.mealTrains.slots(id).map((s) => s.day.toEpochDay())).toEqual([mon.plusDays(1).toEpochDay(), mon.plusDays(3).toEpochDay()]);
  expect(c.mealTrains.get(id)!.recipientName).toBe('The Parker family');
});

test('requeuePending queues the rows this account wrote and nothing twice', () => {
  auth.setUser(authUser('uid-1', null, 'Ann', null));
  const id = c.mealTrains.create(draft('g42'), [mon]);
  c.mealTrains.claim(id, mon, 'Chili', 'MEAL');
  expect(c.mealTrains.requeuePending('uid-1')).toBe(0); // everything is already queued
  c.db.syncOutbox.clear();
  expect(c.mealTrains.requeuePending('someone-else')).toBe(0);
  expect(c.mealTrains.requeuePending('uid-1')).toBe(2); // the train, its slot
  expect(outbox().some((it) => it.collection.endsWith('/claims') && it.docId === 'uid-1')).toBe(true);
});
