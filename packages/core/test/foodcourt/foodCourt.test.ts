// Food court (Todd, 2026-12-01): swipe shared recipes up or down, 15 votes a day per person.
import { expect, test } from 'vitest';
import { CourtDays, FOOD_COURT_DAILY_VOTES, FoodCourt, FoodCourtCards, FoodCourtLimitError, type CourtDay, type FoodCourtRemote, type Verdict } from '../../src/foodcourt/foodCourt';
import type { FamilyBoxItem } from '../../src/family/familyBox';
import { groupRecipe } from '../../src/groups/groups';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { LocalDate } from '../../src/kotlin/time';
import { recipe } from '../../src/model/models';
import { ingredient } from '../../src/model/units';

const DAY = LocalDate.of(2026, 12, 1).toEpochDay();

const famItem = (i: string, t: string, by: string | null, name = 'Ann'): FamilyBoxItem => ({
  key: i,
  entry: { i, t, tg: ['Dinner'], m: 30, s: 4, ph: false, by, g: ['chicken', 'rice'] },
  addedByName: name,
});

class FakeRemote implements FoodCourtRemote {
  days = new Map<string, CourtDay[]>();
  puts: [string, string, string, Verdict | null][] = [];
  since: string | null = null;
  listen(uid: string, sinceId: string, cb: (d: CourtDay[]) => void) {
    this.since = sinceId;
    cb(this.days.get(uid) ?? []);
    return { close: () => {} };
  }
  async put(uid: string, dayId: string, key: string, verdict: Verdict | null) {
    this.puts.push([uid, dayId, key, verdict]);
  }
}

test('cards come from the family box and groups, never your own, with their box and who added them', () => {
  const fam = FoodCourtCards.fromFamily('F', [famItem('a1', 'Soup', 'ann'), famItem('a2', 'Mine', 'me', 'Me')], 'me');
  expect(fam.map((c) => [c.key, c.recipe.title, c.from, c.by])).toEqual([['f_F_a1', 'Soup', 'Family box', 'Ann']]);
  const grp = FoodCourtCards.fromGroup('G', 'Book club', [groupRecipe('G', recipe('r1', 'Pie'), 'bob', { ownerName: 'Bob' }), groupRecipe('G', recipe('r2', 'My pie'), 'me')], 'me');
  expect(grp.map((c) => [c.key, c.from, c.by, c.source.kind])).toEqual([['g_G_r1', 'Book club', 'Bob', 'group']]);
});

test('summary facts and the ingredient line use only what is stored', () => {
  const r = recipe('x', 'Stew', {
    prepMinutes: 20,
    cookMinutes: 70,
    servings: 6,
    tags: ['Comfort', ' ', 'Winter', 'Beef', 'Extra'],
    ingredients: ['beef', 'carrots', 'Beef', 'onion', 'stock', 'thyme', 'salt'].map((n) => ingredient(n, { name: n })),
  });
  expect(FoodCourtCards.facts(r)).toEqual(['1 hr 30 min', 'Serves 6', 'Comfort', 'Winter']);
  expect(FoodCourtCards.ingredientLine(r)).toBe('Beef, carrots, onion, stock and 2 more');
  expect(FoodCourtCards.facts(recipe('y', 'Toast'))).toEqual([]);
  expect(FoodCourtCards.ingredientLine(recipe('y', 'Toast'))).toBeNull();
});

test('the deck drops judged and repeated cards and keeps one order all day', () => {
  const cards = FoodCourtCards.fromFamily('F', ['a', 'b', 'c', 'd', 'e'].map((i) => famItem(i, i.toUpperCase(), 'ann')), 'me');
  const deck = FoodCourtCards.deck([...cards, cards[0]!], new Set(['f_F_c']), DAY);
  expect(deck.map((c) => c.key).sort()).toEqual(['f_F_a', 'f_F_b', 'f_F_d', 'f_F_e']);
  expect(FoodCourtCards.deck(cards, new Set(['f_F_c']), DAY).map((c) => c.key)).toEqual(deck.map((c) => c.key));
});

test('day docs: ids, reading, counting today, and judged cards within the memory window', () => {
  expect(CourtDays.idOf(DAY)).toBe('2026-12-01');
  expect(CourtDays.sinceId(DAY)).toBe('2026-09-03');
  expect(CourtDays.from('2026-12-01', { votes: { a: 'up', b: 'down', c: 'maybe' } })?.votes).toEqual(new Map([['a', 'up'], ['b', 'down']]));
  expect(CourtDays.from('nope', {})).toBeNull();
  const days: CourtDay[] = [
    { day: '2026-01-01', votes: new Map([['old', 'up']]) },
    { day: '2026-11-30', votes: new Map([['y', 'down']]) },
    { day: '2026-12-01', votes: new Map([['a', 'up'], ['b', 'down']]) },
  ];
  expect(CourtDays.votesOn(days, DAY)).toBe(2);
  expect(CourtDays.left(days, DAY)).toBe(FOOD_COURT_DAILY_VOTES - 2);
  expect([...CourtDays.judged(days, DAY)].sort()).toEqual(['a', 'b', 'y']);
});

test('fifteen votes a day per person, shared across phones through the day doc; undo gives one back; tomorrow starts fresh', () => {
  const remote = new FakeRemote();
  remote.days.set('ann', [{ day: '2026-12-01', votes: new Map(Array.from({ length: 13 }, (_, i) => [`k${i}`, 'up' as Verdict])) }]);
  const uid = new MutableStateFlow<string | null>('ann');
  let today = DAY;
  const court = new FoodCourt(remote, uid, () => today);
  const h = court.open();
  expect(remote.since).toBe('2026-09-03');
  expect(court.loaded.value).toBe(true);
  expect(court.left()).toBe(2);
  court.vote('x1', 'up');
  const second = court.vote('x2', 'down');
  expect(court.left()).toBe(0);
  expect(() => court.vote('x3', 'up')).toThrow(FoodCourtLimitError);
  // Re-voting a card already voted today isn't a new vote.
  expect(() => court.vote('x2', 'up')).not.toThrow();
  void court.undo('x2', second.day);
  expect(court.left()).toBe(1);
  expect(remote.puts).toEqual([
    ['ann', '2026-12-01', 'x1', 'up'],
    ['ann', '2026-12-01', 'x2', 'down'],
    ['ann', '2026-12-01', 'x2', 'up'],
    ['ann', '2026-12-01', 'x2', null],
  ]);
  today = DAY + 1;
  expect(court.left()).toBe(FOOD_COURT_DAILY_VOTES);
  // Yesterday's verdicts still keep those cards out.
  const cards = FoodCourtCards.fromFamily('F', [famItem('a', 'A', 'bob')], 'ann');
  court.vote('f_F_a', 'down');
  expect(court.deck(cards)).toEqual([]);
  h.close();
  expect(court.signedIn).toBe(false);
});

test('signed out: nothing to listen to and no votes', () => {
  const court = new FoodCourt(new FakeRemote(), new MutableStateFlow<string | null>(null), () => DAY);
  const h = court.open();
  expect(court.loaded.value).toBe(true);
  expect(() => court.vote('a', 'up')).toThrow(/Sign in/);
  h.close();
});
