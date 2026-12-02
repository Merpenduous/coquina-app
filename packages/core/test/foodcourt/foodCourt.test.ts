// Food court (Todd, 2026-12-01): thumbs up or down on recipes, about 15 a round, no hard daily limit.
import { expect, test } from 'vitest';
import {
  CourtDays,
  FOOD_COURT_NO_PHOTO_RATE,
  FOOD_COURT_ROUND_SIZE,
  FoodCourt,
  FoodCourtCards,
  FoodCourtRound,
  FoodCourtWords,
  hasCourtPhoto,
  type CourtCard,
  type CourtDay,
  type FoodCourtRemote,
  type Verdict,
} from '../../src/foodcourt/foodCourt';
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
// A small seeded random number generator (mulberry32), so the dealing tests are repeatable.
const seeded = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const withPhoto = (i: string): CourtCard => FoodCourtCards.own(recipe(`p${i}`, `Photo ${i}`, { photo: `https://example.com/${i}.jpg` }));
const noPhoto = (i: string): CourtCard => FoodCourtCards.own(recipe(`n${i}`, `Plain ${i}`));
const range = (n: number): string[] => Array.from({ length: n }, (_, i) => String(i));
const plainIn = (round: readonly CourtCard[]): number => round.filter((c) => !hasCourtPhoto(c.recipe)).length;

test('a photo is the recipe\'s own, a family box photo or a stored one; blank does not count', () => {
  expect(hasCourtPhoto(recipe('a', 'A', { photo: 'file:///x.jpg' }))).toBe(true);
  expect(hasCourtPhoto(recipe('a', 'A', { photoRef: 'users/u/photos/a.jpg' }))).toBe(true);
  expect(hasCourtPhoto(FoodCourtCards.family('F', { ...famItem('a1', 'Soup', 'ann'), entry: { ...famItem('a1', 'Soup', 'ann').entry, ph: true } }).recipe)).toBe(true);
  expect(hasCourtPhoto(FoodCourtCards.family('F', famItem('a1', 'Soup', 'ann')).recipe)).toBe(false);
  expect(hasCourtPhoto(recipe('a', 'A', { photo: '  ' }))).toBe(false);
  expect(hasCourtPhoto(recipe('a', 'A'))).toBe(false);
});

test('a round never has more than one recipe without a photo while recipes with photos can fill it', () => {
  const deck = [...range(40).map(withPhoto), ...range(30).map(noPhoto)];
  const random = seeded(7);
  let some = 0;
  for (let i = 0; i < 2000; i++) {
    const round = FoodCourtRound.deal(deck, random);
    expect(round).toHaveLength(FOOD_COURT_ROUND_SIZE);
    expect(plainIn(round)).toBeLessThanOrEqual(1);
    expect(new Set(round.map((c) => c.key)).size).toBe(round.length);
    if (plainIn(round) > 0) some++;
  }
  // Some rounds have one, some don't (intermittent).
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(2000);
});

test('the recipes with photos keep the deck\'s order, with the odd photo-less one slotted in', () => {
  const deck = [noPhoto('a'), withPhoto('0'), withPhoto('1'), noPhoto('b'), withPhoto('2')];
  const never = FoodCourtRound.deal(deck, () => 0.99);
  // No throw-in: the photos first, then (photos used up) the photo-less ones fill the rest in the deck's order.
  expect(never.map((c) => c.key)).toEqual(['m_p0', 'm_p1', 'm_p2', 'm_na', 'm_nb']);
  // A throw-in at the first slot (random 0 picks the first photo-less one), then the photos, then the fill.
  expect(FoodCourtRound.deal(deck, () => 0).map((c) => c.key)).toEqual(['m_na', 'm_p0', 'm_p1', 'm_p2', 'm_nb']);
});

test('rounds still fill when few recipes have photos, and a deck without photos is still dealt', () => {
  const few = [...range(3).map(withPhoto), ...range(40).map(noPhoto)];
  const random = seeded(11);
  for (let i = 0; i < 200; i++) {
    const round = FoodCourtRound.deal(few, random);
    expect(round).toHaveLength(FOOD_COURT_ROUND_SIZE);
    expect(round.filter((c) => hasCourtPhoto(c.recipe))).toHaveLength(3);
  }
  expect(FoodCourtRound.deal(range(20).map(noPhoto), random)).toHaveLength(FOOD_COURT_ROUND_SIZE);
  expect(FoodCourtRound.deal(range(4).map(noPhoto), random).map((c) => c.key)).toEqual(['m_n0', 'm_n1', 'm_n2', 'm_n3']);
  // The round size rule is unchanged: 15, or all of them when 18 or fewer are left.
  expect(FoodCourtRound.deal(range(18).map(withPhoto), random)).toHaveLength(18);
  expect(FoodCourtRound.deal(range(19).map(withPhoto), random)).toHaveLength(15);
  expect(FoodCourtRound.deal([], random)).toEqual([]);
  // Plenty of photos and no photo-less ones: just the deck's order.
  expect(FoodCourtRound.deal(range(30).map(withPhoto), random).map((c) => c.key)).toEqual(range(15).map((i) => `m_p${i}`));
});

test('the no-photo rate holds over many seeded rounds', () => {
  const deck = [...range(60).map(withPhoto), ...range(60).map(noPhoto)];
  const random = seeded(2026);
  const rounds = 20000;
  let firstSlot = 0;
  let withOne = 0;
  let plainCards = 0;
  for (let i = 0; i < rounds; i++) {
    const round = FoodCourtRound.deal(deck, random);
    if (!hasCourtPhoto(round[0]!.recipe)) firstSlot++;
    if (plainIn(round) > 0) withOne++;
    plainCards += plainIn(round);
  }
  // Each slot (until one is thrown in) has the rate's chance: the first slot shows it directly...
  expect(Math.abs(firstSlot / rounds - FOOD_COURT_NO_PHOTO_RATE)).toBeLessThan(0.01);
  // ...and a round of 15 has one with chance 1 - (1 - rate)^15 (about 64% at 1 in 15), never more than one.
  const expected = 1 - (1 - FOOD_COURT_NO_PHOTO_RATE) ** FOOD_COURT_ROUND_SIZE;
  expect(Math.abs(withOne / rounds - expected)).toBeLessThan(0.015);
  expect(plainCards).toBe(withOne);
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
  // Every answer is read, however old (Todd, round 4: Sounds good never expires); the deck keeps its own 90 days.
  expect(remote.since).toBe(CourtDays.ALL);
  expect(CourtDays.ALL < '1970-01-01').toBe(true);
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

test('the words: who sees a thumbs up, by the box Rate is rating', () => {
  expect(FoodCourtWords.more('own', false, 'My box')).toContain('Nobody else sees your answers.');
  expect(FoodCourtWords.more('own', true, 'My box')).toContain('Your family sees your Sounds good');
  expect(FoodCourtWords.more('family', true, 'the family box')).toContain('Your family sees');
  expect(FoodCourtWords.more('friends', true, 'Pals')).toContain('Everyone in Pals can see your Sounds good');
  expect(FoodCourtWords.more('group', false, 'Supper Club')).toContain('Everyone in Supper Club can see');
  for (const k of ['own', 'family', 'friends', 'group'] as const) expect(FoodCourtWords.more(k, false, 'X')).toContain('until you change your answer');
});
