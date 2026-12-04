// Twin of coquina_flutter test/domain/feedback/feedback_test.dart (Kotlin FeedbackTest.kt, 5 tests, plus the check
// against firestore.rules) and the MyFeedback group of test/features/feedback/your_feedback_test.dart.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { authUser } from '../../src/cloud/cloudContracts';
import {
  deviceInfo,
  FakeFeedbackSender,
  FakeFeedbackStatus,
  FEEDBACK_TYPE_ORDER,
  FEEDBACK_TYPES,
  FeedbackLimits,
  FeedbackMessages,
  FeedbackPayloads,
  FeedbackPrivacy,
  FeedbackSendResults,
  FeedbackValidator,
  myFeedback,
  MyFeedbacks,
  NoFeedbackStatus,
  NotConfiguredFeedbackSender,
} from '../../src/feedback/feedback';

const device = deviceInfo('0.2.3 (5)', 'Google Pixel 8', 'Android 15 (API 35)');
const ada = authUser('u-ada', 'ada@example.com', 'Ada', null);

describe('FeedbackTest', () => {
  test('validation_emptyBlank_2000_2001', () => {
    expect(FeedbackValidator.problem('')).toBe(FeedbackMessages.EMPTY);
    expect(FeedbackValidator.problem('   \n ')).toBe(FeedbackMessages.EMPTY);
    expect(FeedbackValidator.problem('x')).toBeNull();
    expect(FeedbackValidator.problem('a'.repeat(2000))).toBeNull();
    expect(FeedbackValidator.problem('a'.repeat(2001))).toBe(FeedbackMessages.TOO_LONG);
  });

  test('signedOut_payload_hasNullUidAndEmail', () => {
    const p = FeedbackPayloads.build('BUG', ' Crash on save ', 'Recipes', true, device, null);
    expect(p.uid).toBeNull();
    expect(p.email).toBeNull();
    expect(p.type).toBe('bug');
    expect(p.message).toBe('Crash on save');
    expect(p.screen).toBe('Recipes');
    expect(p.status).toBe('new');
  });

  test('signedIn_payload_fields_andExactKeySet', () => {
    const f = FeedbackPayloads.toFields(FeedbackPayloads.build('IDEA', 'Dark mode timer', 'Plan', true, device, ada));
    expect(Object.keys(f)).toEqual(['type', 'message', 'screen', 'appVersion', 'device', 'os', 'uid', 'email', 'status']);
    expect(f).toMatchObject({ type: 'idea', uid: 'u-ada', email: 'ada@example.com', appVersion: '0.2.3 (5)', device: 'Google Pixel 8', os: 'Android 15 (API 35)' });
  });

  test('screenLeftOut_whenNotIncluded_andAutoFieldsClipped', () => {
    const long = deviceInfo('v'.repeat(99), 'd'.repeat(500), 'o'.repeat(99));
    const p = FeedbackPayloads.build('OTHER', 'hi', 'Pantry', false, long, { ...ada, email: ' ' });
    expect(p.screen).toBe('');
    expect(p.type).toBe('other');
    expect(p.appVersion.length).toBe(FeedbackLimits.APP_VERSION_MAX);
    expect(p.device.length).toBe(FeedbackLimits.DEVICE_MAX);
    expect(p.os.length).toBe(FeedbackLimits.OS_MAX);
    expect(p.email).toBeNull();
  });

  test('build_refusesInvalidMessage', () => {
    expect(() => FeedbackPayloads.build('BUG', '', 'x', true, device, null)).toThrow();
  });

  test('toString is Kotlin data-class text', () => {
    expect(FeedbackPayloads.toString(FeedbackPayloads.build('BUG', 'x', 's', true, device, null))).toBe(
      'FeedbackPayload(type=bug, message=x, screen=s, appVersion=0.2.3 (5), device=Google Pixel 8, os=Android 15 (API 35), uid=null, email=null, status=new)',
    );
  });

  test('senders', async () => {
    const p = FeedbackPayloads.build('BUG', 'x', 's', true, device, null);
    expect(await NotConfiguredFeedbackSender.send(p)).toEqual({ kind: 'NotConfigured', message: FeedbackMessages.NOT_CONFIGURED });
    const fake = new FakeFeedbackSender();
    expect(await fake.send(p)).toEqual({ kind: 'Sent' });
    fake.result = FeedbackSendResults.failed();
    expect(await fake.send(p)).toEqual({ kind: 'Failed', message: FeedbackMessages.FAILED });
    expect(fake.sent.length).toBe(2);
  });

  const rulesFile = resolve(__dirname, '../../../../../firebase/firestore.rules');
  test.skipIf(!existsSync(rulesFile))('dartOnly_limitsAndKeysMatchFirestoreRules', () => {
    const all = readFileSync(rulesFile, 'utf8');
    const from = all.indexOf('function feedbackOk');
    const to = all.indexOf('match /feedback/{id}');
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    const rules = all.substring(from, to);
    const sizeOf = (field: string): number => Number(new RegExp(`d\\.${field}\\.size\\(\\) <= (\\d+)`).exec(rules)![1]);
    expect(sizeOf('message')).toBe(FeedbackLimits.MESSAGE_MAX);
    expect(sizeOf('screen')).toBe(FeedbackLimits.SCREEN_MAX);
    expect(sizeOf('appVersion')).toBe(FeedbackLimits.APP_VERSION_MAX);
    expect(sizeOf('device')).toBe(FeedbackLimits.DEVICE_MAX);
    expect(sizeOf('os')).toBe(FeedbackLimits.OS_MAX);
    expect(rules.includes(`d.status == '${FeedbackLimits.STATUS_NEW}'`)).toBe(true);
    expect(all.includes(`match /${FeedbackLimits.COLLECTION}/{id}`)).toBe(true);
    const keyList = /let keys = \[([^\]]*)\]/.exec(rules)![1]!;
    const ruleKeys = [...keyList.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
    const p = FeedbackPayloads.build('BUG', 'x', 's', true, device, ada);
    expect(new Set([...Object.keys(FeedbackPayloads.toFields(p)), 'createdAt'])).toEqual(new Set(ruleKeys));
    const types = /d\.type in \[([^\]]*)\]/.exec(rules)![1]!;
    expect([...types.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual(FEEDBACK_TYPE_ORDER.map((t) => FEEDBACK_TYPES[t].wire));
  });
});

describe('MyFeedback', () => {
  test('status: shipped wins, then closed, else received; blanks are none', () => {
    expect(MyFeedbacks.statusLabel(myFeedback('a', 'x', { shippedIn: '1.0.20', closedReason: 'dup' }))).toBe('Shipped in 1.0.20');
    expect(MyFeedbacks.statusLabel(myFeedback('a', 'x', { shippedIn: '  ', closedReason: 'dup' }))).toBe('Closed');
    expect(MyFeedbacks.statusLabel(myFeedback('a', 'x', { closedReason: '' }))).toBe('Received');
    expect(MyFeedbacks.statusLabel(myFeedback('a', 'x'))).toBe('Received');
  });

  test('fromFields reads loosely', () => {
    const f = MyFeedbacks.fromFields('id', { message: 'Hello', shippedIn: 20, closedReason: 'Fixed elsewhere', archived: true, uid: 'u' }, 5);
    expect(f.message).toBe('Hello');
    expect(f.shippedIn).toBeNull();
    expect(MyFeedbacks.statusLabel(f)).toBe('Closed');
    expect(f.createdAt).toBe(5);
    expect(MyFeedbacks.fromFields('id', {}).message).toBe('');
  });

  test('snippet is one line, cut with an ellipsis', () => {
    expect(MyFeedbacks.snippetOf('  two\n\nlines  ')).toBe('two lines');
    const long = MyFeedbacks.snippetOf('word '.repeat(40));
    expect(long.length).toBeLessThanOrEqual(MyFeedbacks.SNIPPET_MAX);
    expect(long.endsWith('…')).toBe(true);
  });

  test('newest first; just sent (no time yet) on top', () => {
    const sorted = MyFeedbacks.newestFirst([myFeedback('old', 'a', { createdAt: 1 }), myFeedback('pending', 'b'), myFeedback('new', 'c', { createdAt: 9 })]);
    expect(sorted.map((f) => f.id)).toEqual(['pending', 'new', 'old']);
  });

  test('no Firebase: never available; the fake', async () => {
    expect(await NoFeedbackStatus.mine('u')).toBeNull();
    const fake = new FakeFeedbackStatus({ byUid: new Map([['u', [myFeedback('a', 'x', { createdAt: 1 }), myFeedback('b', 'y', { createdAt: 2 })]]]) });
    expect((await fake.mine('u'))!.map((f) => f.id)).toEqual(['b', 'a']);
    fake.denied = true;
    expect(await fake.mine('u')).toBeNull();
    fake.throws = true;
    await expect(fake.mine('u')).rejects.toThrow('fake failure');
    expect(fake.asked).toEqual(['u', 'u', 'u']);
  });
});

// Todd (2026-12-04): signed-in feedback also goes on the public Ideas board; "Keep this private" starts ticked for a
// support request, and the person's own choice wins over the guess.
describe('FeedbackPrivacy', () => {
  test('support requests read as private', () => {
    for (const m of [
      "I can't sign in on my new phone",
      'I was charged twice for a pack, can I get a refund?',
      'Please delete my account',
      'All my recipes are gone after the update',
      "Can't access my account since yesterday",
      'Reach me at someone@example.com',
      'Call me at (270) 555-0123',
      'My subscription shows the wrong date',
      'Forgot my password',
    ]) {
      expect(FeedbackPrivacy.looksLikeSupport(m), m).toBe(true);
    }
  });
  test('ideas and plain bugs do not', () => {
    for (const m of [
      'Add a dark mode for cook mode',
      'The timer button is hard to tap on small screens',
      'Let me sort the pantry by expiry date',
      'Crashes when I open a recipe with no photo, build 202612021530',
      'It would be great to share a plan with my family',
    ]) {
      expect(FeedbackPrivacy.looksLikeSupport(m), m).toBe(false);
    }
  });
  test("the person's choice wins over the guess", () => {
    const support = 'Please refund my purchase';
    expect(FeedbackPrivacy.keepPrivate(null, support)).toBe(true);
    expect(FeedbackPrivacy.keepPrivate(false, support)).toBe(false);
    expect(FeedbackPrivacy.keepPrivate(null, 'Add dark mode')).toBe(false);
    expect(FeedbackPrivacy.keepPrivate(true, 'Add dark mode')).toBe(true);
  });
  test('the notice says it is public before sending', () => {
    expect(FeedbackPrivacy.NOTICE).toMatch(/public Ideas board/);
    expect(FeedbackPrivacy.KEEP_PRIVATE).toBe("Keep this private (don't post to Ideas)");
  });
});
