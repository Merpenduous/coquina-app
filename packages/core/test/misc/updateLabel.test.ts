import { describe, expect, it } from 'vitest';
import {
  centralTime,
  diagnosticVersionText,
  DIAGNOSTIC_VERSION_MAX,
  nextUpdateLabel,
  updateLabelHour,
  updateLetter,
  updateLetterIndex,
  updateListMessages,
  versionLineText,
  UPDATE_LABEL_TIME_ZONE,
} from '../../src/misc/updateLabel';
import { FeedbackLimits, FeedbackPayloads, deviceInfo } from '../../src/feedback/feedback';
import { AdaptConsentStore } from '../../src/ai/adaptConsent';

const at = (iso: string): number => Date.parse(iso);

describe('updateLabelHour (Central time)', () => {
  it('is the same for one instant whatever the phone: the update Todd saw as 23:47 Dec 1 (Pacific) and 01:47 Dec 2 (Central)', () => {
    expect(updateLabelHour(at('2026-12-02T07:47:00Z'))).toBe('12.02.26.1');
  });

  it('writes the hour 0-23 without a leading zero; the midnight hour is 0', () => {
    expect(updateLabelHour(at('2026-12-02T06:05:00Z'))).toBe('12.02.26.0');
    expect(updateLabelHour(at('2026-12-02T15:30:00Z'))).toBe('12.02.26.9');
    expect(updateLabelHour(at('2026-12-02T16:00:00Z'))).toBe('12.02.26.10');
    expect(updateLabelHour(at('2026-12-03T05:59:59Z'))).toBe('12.02.26.23');
  });

  it('pads month, day and year to two digits', () => {
    expect(updateLabelHour(at('2027-01-05T18:00:00Z'))).toBe('01.05.27.12');
  });

  it('follows daylight saving: CDT (UTC-5) in summer, CST (UTC-6) in winter, switching at 2:00 local', () => {
    expect(updateLabelHour(at('2026-07-04T17:00:00Z'))).toBe('07.04.26.12');
    expect(updateLabelHour(at('2026-01-04T18:00:00Z'))).toBe('01.04.26.12');
    // 2026: DST starts Sunday March 8 at 2:00 CST (08:00 UTC) and ends Sunday November 1 at 2:00 CDT (07:00 UTC).
    expect(updateLabelHour(at('2026-03-08T07:59:00Z'))).toBe('03.08.26.1');
    expect(updateLabelHour(at('2026-03-08T08:00:00Z'))).toBe('03.08.26.3');
    expect(updateLabelHour(at('2026-11-01T06:59:00Z'))).toBe('11.01.26.1');
    expect(updateLabelHour(at('2026-11-01T07:00:00Z'))).toBe('11.01.26.1'); // the repeated 1 o'clock hour
    expect(updateLabelHour(at('2026-11-01T08:00:00Z'))).toBe('11.01.26.2');
  });

  it('crosses the new year in Central time, not UTC', () => {
    expect(updateLabelHour(at('2027-01-01T03:00:00Z'))).toBe('12.31.26.21');
  });

  it('matches Intl (America/Chicago) every half hour from 2025 to 2030', () => {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: UPDATE_LABEL_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    });
    const end = at('2031-01-01T00:00:00Z');
    let checked = 0;
    for (let t = at('2025-01-01T00:00:00Z'); t < end; t += 1_800_000) {
      const parts = Object.fromEntries(fmt.formatToParts(t).map((p) => [p.type, p.value]));
      const c = centralTime(t);
      expect([c.year, c.month, c.day, c.hour, c.minute]).toEqual([Number(parts.year), Number(parts.month), Number(parts.day), Number(parts.hour), Number(parts.minute)]);
      checked++;
    }
    expect(checked).toBeGreaterThan(100_000);
  });
});

describe('update letters', () => {
  it('a for the first, b for the second, ..., z, then aa', () => {
    expect([0, 1, 2, 25, 26, 27, 51, 52].map(updateLetter)).toEqual(['a', 'b', 'c', 'z', 'aa', 'ab', 'az', 'ba']);
  });

  it('reads letters back', () => {
    for (let i = 0; i < 800; i++) expect(updateLetterIndex(updateLetter(i))).toBe(i);
    expect(updateLetterIndex('')).toBe(-1);
    expect(updateLetterIndex('A')).toBe(-1);
  });
});

describe('nextUpdateLabel', () => {
  const now = at('2026-12-02T07:47:00Z'); // 12.02.26.1 in Central

  it('is a when nothing was published that hour on the channel', () => {
    expect(nextUpdateLabel(now, [])).toBe('12.02.26.1a');
    expect(nextUpdateLabel(now, ['"Shop at Azure Standard" (2 hours ago by robot)'])).toBe('12.02.26.1a');
  });

  it('comes after the highest letter already used in the same hour, ignoring other hours and days', () => {
    const earlier = [
      '"[12.02.26.1a] First fix" (40 minutes ago by robot)',
      '"[12.02.26.1b] Second fix" (10 minutes ago by robot)',
      '"[12.02.26.0c] Midnight" (2 hours ago by robot)',
      '"[12.01.26.1d] Yesterday" (1 day ago by robot)',
      '"[11.02.26.1e] Last month" (1 month ago by robot)',
    ];
    expect(nextUpdateLabel(now, earlier)).toBe('12.02.26.1c');
  });

  it('does not confuse hour 1 with hours 10-19', () => {
    expect(nextUpdateLabel(now, ['"[12.02.26.12a] noon"', '"[12.02.26.13c] later"'])).toBe('12.02.26.1a');
  });

  it('never repeats a letter after a gap, and a label without a letter does not count', () => {
    expect(nextUpdateLabel(now, ['"[12.02.26.1c] x"', '"[12.02.26.1] list failed"'])).toBe('12.02.26.1d');
  });

  it('has no letter when the list could not be read', () => {
    expect(nextUpdateLabel(now, null)).toBe('12.02.26.1');
  });
});

describe('updateListMessages (eas update:list --json)', () => {
  it('reads the messages of the update groups', () => {
    const out = JSON.stringify({
      name: 'production',
      id: 'b1',
      currentPage: [
        { branch: 'production', message: '"[12.02.26.1a] One" (5 minutes ago by robot)', group: 'g1', platforms: 'android, ios' },
        { branch: 'production', message: '"Two" (1 hour ago by robot)', group: 'g2' },
      ],
    }, null, 2);
    expect(updateListMessages(out)).toEqual(['"[12.02.26.1a] One" (5 minutes ago by robot)', '"Two" (1 hour ago by robot)']);
    expect(nextUpdateLabel(at('2026-12-02T07:59:00Z'), updateListMessages(out))).toBe('12.02.26.1b');
  });

  it('skips a line printed before the JSON, and gives null when there is no JSON', () => {
    expect(updateListMessages('Warning: something\n{"currentPage":[{"message":"m"}]}')).toEqual(['m']);
    expect(updateListMessages('Error: not logged in')).toBeNull();
    expect(updateListMessages('')).toBeNull();
  });

  it('an empty branch gives no messages (the first update is a)', () => {
    expect(updateListMessages('{"name":"production","id":"N/A","currentPage":[]}')).toEqual([]);
  });
});

describe('versionLineText (Settings)', () => {
  const name = 'Coquina 2.0.0 (1012)';

  it('shows the label baked into the update', () => {
    expect(versionLineText(name, { embedded: false, label: '12.02.26.1a', createdAt: new Date('2026-12-02T07:47:00Z') })).toBe('Coquina 2.0.0 (1012) · update 12.02.26.1a');
  });

  it('says built in when the build’s own code runs, whatever label or date', () => {
    expect(versionLineText(name, { embedded: true })).toBe('Coquina 2.0.0 (1012) · built in');
    expect(versionLineText(name, { embedded: true, label: '12.02.26.1a', createdAt: new Date() })).toBe('Coquina 2.0.0 (1012) · built in');
  });

  it('an older update without a label: its publish time as the Central date and hour, without a letter', () => {
    expect(versionLineText(name, { embedded: false, label: undefined, createdAt: new Date('2026-12-02T07:47:00Z') })).toBe('Coquina 2.0.0 (1012) · update 12.02.26.1');
    expect(versionLineText(name, { embedded: false, label: '', createdAt: at('2026-12-02T07:47:00Z') })).toBe('Coquina 2.0.0 (1012) · update 12.02.26.1');
  });

  it('an update with neither: the version alone, as built in', () => {
    expect(versionLineText('Coquina 2.0.0', { embedded: false, label: null, createdAt: null })).toBe('Coquina 2.0.0 · built in');
  });
});

describe('diagnosticVersionText (feedback, the Adapt consent record, the backup manifest, crash reports)', () => {
  it('names the update the way Settings does, without "Coquina"', () => {
    expect(diagnosticVersionText('2.0.0 (1013)', { embedded: false, label: '12.02.26.9a', createdAt: null })).toBe('2.0.0 (1013) · update 12.02.26.9a');
    expect(diagnosticVersionText('2.0.0 (1013)', { embedded: true, label: '12.02.26.9a' })).toBe('2.0.0 (1013) · built in');
    expect(diagnosticVersionText('2.0.0 (1012)', { embedded: false, label: null, createdAt: new Date('2026-12-02T07:47:00Z') })).toBe('2.0.0 (1012) · update 12.02.26.1');
    expect(diagnosticVersionText('', { embedded: true })).toBe('2.0.0 · built in');
  });

  it('fits the rules’ 40 characters (feedbackOk, the consents rule): the longest real label does', () => {
    expect(DIAGNOSTIC_VERSION_MAX).toBe(FeedbackLimits.APP_VERSION_MAX);
    const longest = diagnosticVersionText('2.0.0 (10130)', { embedded: false, label: '12.31.26.23zz' });
    expect(longest).toBe('2.0.0 (10130) · update 12.31.26.23zz');
    expect(longest.length).toBeLessThanOrEqual(40);
  });

  it('past 40 characters it sends the version alone, never a clipped label', () => {
    expect(diagnosticVersionText('2.0.0 (1013)', { embedded: false, label: 'x'.repeat(40) })).toBe('2.0.0 (1013)');
    expect(diagnosticVersionText('9'.repeat(50), { embedded: true })).toBe('9'.repeat(40));
  });

  it('goes into feedback’s existing appVersion field (the rules’ key set is unchanged)', () => {
    const v = diagnosticVersionText('2.0.0 (1013)', { embedded: false, label: '12.02.26.9a' });
    const p = FeedbackPayloads.build('BUG', 'It broke', 'plan', true, deviceInfo(v, 'Google Pixel 8', 'Android 16 (API 36)'), null);
    expect(FeedbackPayloads.toFields(p)).toMatchObject({ appVersion: '2.0.0 (1013) · update 12.02.26.9a' });
    expect(Object.keys(FeedbackPayloads.toFields(p))).toEqual(['type', 'message', 'screen', 'appVersion', 'device', 'os', 'uid', 'email', 'status']);
  });

  it('and into the Adapt consent record’s appVersion', () => {
    const store = new AdaptConsentStore(null, null, null, () => 'android', () => diagnosticVersionText('2.0.0 (1013)', { embedded: true }));
    expect(store.fields()).toMatchObject({ appVersion: '2.0.0 (1013) · built in', platform: 'android' });
    expect(Object.keys(store.fields()).sort()).toEqual(['appVersion', 'disclaimerVersion', 'platform', 'textHash']);
  });
});
