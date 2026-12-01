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

test('cards: your own, a family box recipe and a group recipe, each with its box and who added it', () => {
  expect(FoodCourtCards.own(recipe('r0', 'Toast'))).toMatchObject({ key: 'm_r0', from: 'My box', by: null, source: { kind: 'own' } });
  const fam = FoodCourtCards.family('F', famItem('a1', 'Soup', 'ann'));
  expect([fam.key, fam.recipe.title, fam.from, fam.by, fam.source.kind]).toEqual(['f_F_a1', 'Soup', 'Family box', 'Ann', 'family']);
  const grp = FoodCourtCards.group('G', 'Book club', groupRecipe('G', recipe('r1', 'Pie'), 'bob', { ownerName: 'Bob' }), recipe('r1', 'Pie', { rating: 4 }));
  expect([grp.key, grp.from, grp.by, grp.source.kind, grp.recipe.rating]).toEqual(['g_G_r1', 'Book club', 'Bob', 'group', 4]);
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

test('the deck is the next unrated ones in the order given, leaving out voted and repeated cards, up to the limit', () => {
  const rs = ['a', 'b', 'c', 'd', 'e', 'f'].map((i) => recipe(i, i.toUpperCase(), { rating: i === 'b' ? 3 : null }));
  const cards = rs.map(FoodCourtCards.own);
  expect(FoodCourtCards.deck([...cards, cards[0]!], new Set(['m_c']), 15).map((c) => c.key)).toEqual(['m_a', 'm_d', 'm_e', 'm_f']);
  expect(FoodCourtCards.deck(cards, new Set(), 2).map((c) => c.key)).toEqual(['m_a', 'm_c']);
  expect(FoodCourtCards.deck(cards, new Set(), 0)).toEqual([]);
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
  const cards = [FoodCourtCards.family('F', famItem('a', 'A', 'bob'))];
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
