import { describe, expect, test } from 'vitest';
import { EMPTY_USAGE, Experience, EXPERIENCE_PRESETS, FeatureUsage, type ExperienceFeature } from '../../src/settings/experience';

const DAY = 86400000;
const T0 = new Date(2026, 11, 1, 12).getTime();

describe('experience presets', () => {
  test('stored hidden list: order kept, unknown names dropped, null hides nothing', () => {
    expect([...Experience.parseHidden('rate,laser,plan')]).toEqual(['rate', 'plan']);
    expect(Experience.encodeHidden(Experience.parseHidden('rate,laser,plan'))).toBe('plan,rate');
    expect(Experience.parseHidden(null).size).toBe(0);
    expect(Experience.parseHidden('').size).toBe(0);
  });

  test('every preset is recognised from what it writes', () => {
    for (const p of EXPERIENCE_PRESETS) {
      const w = Experience.apply(p.id, 'snap');
      const back = Experience.presetOf({
        hidden: Experience.parseHidden(w.hidden),
        advanced: w.advanced,
        advancedOff: new Set(w.advancedOff.split(',').filter(Boolean)) as never,
      });
      expect(back).toBe(p.id);
    }
  });

  test('changing one switch makes it Custom', () => {
    const w = Experience.apply('homeCook', '');
    expect(Experience.presetOf({ hidden: Experience.parseHidden(w.hidden), advanced: true, advancedOff: new Set() })).toBeNull();
    const hidden = Experience.parseHidden(w.hidden);
    hidden.add('pantry');
    expect(Experience.presetOf({ hidden, advanced: false, advancedOff: new Set() })).toBeNull();
  });

  test('a preset that turns advanced features off keeps the one-by-one list for later', () => {
    expect(Experience.apply('simple', 'adapt,snap')).toEqual({ hidden: 'plan,list,pantry,starter,kroger,groups,rate,collection,cookingLab,prompts', advanced: false, advancedOff: 'adapt,snap' });
    expect(Experience.apply('collector', 'snap').advancedOff).toBe('adapt,voice');
  });
});

describe('tidy-up suggestion', () => {
  const visible: ExperienceFeature[] = ['plan', 'list', 'pantry', 'groups'];
  const use = (days: number, open: (d: number) => ExperienceFeature[] = () => []) => {
    let u = EMPTY_USAGE;
    for (let d = 0; d < days; d++) {
      u = FeatureUsage.shown(u, visible, T0 + d * DAY);
      u = FeatureUsage.shown(u, visible, T0 + d * DAY + 3600000); // twice the same day counts once
      for (const f of open(d)) u = FeatureUsage.opened(u, f, T0 + d * DAY);
    }
    return u;
  };

  test('nothing before 14 days and 10 days of use', () => {
    expect(FeatureUsage.due(use(9), new Set(), T0 + 9 * DAY)).toEqual([]);
    expect(FeatureUsage.due(use(13), new Set(), T0 + 13 * DAY)).toEqual([]);
  });

  test('after two weeks: shown on 5+ days and never opened', () => {
    const u = use(15, (d) => (d === 3 ? ['plan'] : []));
    expect(u.appDays).toBe(15);
    expect(u.features.list?.days).toBe(15);
    expect(FeatureUsage.due(u, new Set(), T0 + 15 * DAY)).toEqual(['list', 'pantry', 'groups']);
    expect(FeatureUsage.due(u, new Set(['pantry']), T0 + 15 * DAY)).toEqual(['list', 'groups']);
  });

  test('once a month, three times ever, and never again means never', () => {
    let u = use(15);
    u = FeatureUsage.asked(u, T0 + 15 * DAY);
    expect(FeatureUsage.due(u, new Set(), T0 + 40 * DAY)).toEqual([]);
    expect(FeatureUsage.due(u, new Set(), T0 + 46 * DAY).length).toBeGreaterThan(0);
    u = FeatureUsage.asked(FeatureUsage.asked(u, T0 + 46 * DAY), T0 + 80 * DAY);
    expect(FeatureUsage.due(u, new Set(), T0 + 200 * DAY)).toEqual([]);
    expect(FeatureUsage.due(FeatureUsage.asked(use(15), T0, true), new Set(), T0 + 300 * DAY)).toEqual([]);
  });

  test('round trip, and junk reads as empty', () => {
    const u = use(3, () => ['rate']);
    expect(FeatureUsage.parse(FeatureUsage.encode(u))).toEqual(u);
    expect(FeatureUsage.parse('{not json')).toEqual(EMPTY_USAGE);
  });
});
