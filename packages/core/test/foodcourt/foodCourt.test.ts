// Food court (Todd, 2026-12-01): thumbs up or down on recipes, about 15 a round, no hard daily limit.
import { expect, test } from 'vitest';
import { CourtDays, FoodCourt, FoodCourtCards, FoodCourtRound, type CourtDay, type FoodCourtRemote, type Verdict } from '../../src/foodcourt/foodCourt';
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

test('the deck is the next unrated ones in the order given, leaving out voted and repeated cards, and takes them all', () => {
  const rs = ['a', 'b', 'c', 'd', 'e', 'f'].map((i) => recipe(i, i.toUpperCase(), { rating: i === 'b' ? 3 : null }));
  const cards = rs.map(FoodCourtCards.own);
  expect(FoodCourtCards.deck([...cards, cards[0]!], new Set(['m_c'])).map((c) => c.key)).toEqual(['m_a', 'm_d', 'm_e', 'm_f']);
  expect(FoodCourtCards.deck(cards, new Set()).map((c) => c.key)).toEqual(['m_a', 'm_c', 'm_d', 'm_e', 'm_f']);
});
test('a round is about 15: it ends at 15 rated, unless 3 or fewer are left (then it finishes them) or none are', () => {
  expect(FoodCourtRound.over(0, 40)).toBe(false);
  expect(FoodCourtRound.over(14, 40)).toBe(false);
  expect(FoodCourtRound.over(15, 40)).toBe(true);
  expect(FoodCourtRound.over(15, 4)).toBe(true);
  expect(FoodCourtRound.over(15, 3)).toBe(false);
  expect(FoodCourtRound.over(17, 1)).toBe(false);
  expect(FoodCourtRound.over(18, 0)).toBe(true);
  expect(FoodCourtRound.over(3, 0)).toBe(true);
});
test('day docs: ids, reading, and judged cards within the memory window', () => {
  expect(CourtDays.idOf(DAY)).toBe('2026-12-01');
  expect(CourtDays.sinceId(DAY)).toBe('2026-09-03');
  expect(CourtDays.from('2026-12-01', { votes: { a: 'up', b: 'down', c: 'maybe' } })?.votes).toEqual(new Map([['a', 'up'], ['b', 'down']]));
  expect(CourtDays.from('nope', {})).toBeNull();
  const days: CourtDay[] = [
    { day: '2026-01-01', votes: new Map([['old', 'up']]) },
    { day: '2026-11-30', votes: new Map([['y', 'down']]) },
    { day: '2026-12-01', votes: new Map([['a', 'up'], ['b', 'down']]) },
  ];
  expect([...CourtDays.judged(days, DAY)].sort()).toEqual(['a', 'b', 'y']);
});

test('no daily limit in the app; votes share the day doc across phones; undo takes one back; yesterday still keeps a card out', () => {
  const remote = new FakeRemote();
  remote.days.set('ann', [{ day: '2026-12-01', votes: new Map(Array.from({ length: 13 }, (_, i) => [`k${i}`, 'up' as Verdict])) }]);
  const uid = new MutableStateFlow<string | null>('ann');
  let today = DAY;
  const court = new FoodCourt(remote, uid, () => today);
  const h = court.open();
  expect(remote.since).toBe('2026-09-03');
  expect(court.loaded.value).toBe(true);
  court.vote('x1', 'up');
  const second = court.vote('x2', 'down');
  // Past 15 a day is fine (Todd 2026-12-01: no hard limit of 15).
  expect(() => court.vote('x3', 'up')).not.toThrow();
  expect(() => court.vote('x2', 'up')).not.toThrow();
  void court.undo('x2', second.day);
  expect(court.days.value[0]!.votes.has('x2')).toBe(false);
  expect(remote.puts).toEqual([
    ['ann', '2026-12-01', 'x1', 'up'],
    ['ann', '2026-12-01', 'x2', 'down'],
    ['ann', '2026-12-01', 'x3', 'up'],
    ['ann', '2026-12-01', 'x2', 'up'],
    ['ann', '2026-12-01', 'x2', null],
  ]);
  today = DAY + 1;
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
