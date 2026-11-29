// Twin of coquina_flutter test/domain/cooking/voice_commands_test.dart (Todd's changes 1.0.6, 1.0.22, 1.0.26).
import { expect, test } from 'vitest';
import { VoiceCommands } from '../../src/cooking/voiceCommands';

const p = VoiceCommands.parse;
const kind = (s: string): string | null => p(s)?.kind ?? null;

test('next and back', () => {
  for (const s of ['next step', 'Next.', 'okay go on']) expect(kind(s), s).toBe('Next');
  for (const s of ['go back', 'previous step']) expect(kind(s), s).toBe('Back');
});

test('a step by number, in digits or words', () => {
  expect(p('step 3')).toEqual({ kind: 'GoTo', step: 3 });
  expect(p('go to step three')).toEqual({ kind: 'GoTo', step: 3 });
  expect(p('Step 12')).toEqual({ kind: 'GoTo', step: 12 });
  expect(p('step for')).toEqual({ kind: 'GoTo', step: 4 });
  expect(p('step 0')).toBeNull();
});

test('read a step, or the one on screen', () => {
  expect(p('read step 2')).toEqual({ kind: 'Read', step: 2 });
  expect(p('can you read step two to me')).toEqual({ kind: 'Read', step: 2 });
  for (const s of ['read it', 'repeat that', 'say it again']) expect(p(s), s).toEqual({ kind: 'Read', step: null });
});

test('quiet stops reading; kitchen chatter does nothing', () => {
  expect(kind('stop')).toBe('Quiet');
  expect(kind('be quiet')).toBe('Quiet');
  for (const s of ['', 'where did I put the salt', 'the oven is hot']) expect(p(s), s).toBeNull();
});

test('the first guess that is a command wins', () => {
  expect(VoiceCommands.parseAny(['necks deep', 'next step'])?.kind).toBe('Next');
  expect(VoiceCommands.parseAny([])).toBeNull();
});

test('every offline phrase is a command', () => {
  const all = VoiceCommands.phrases();
  for (const s of all) expect(p(s), s).not.toBeNull();
  expect(new Set(all).size).toBe(all.length);
  expect(p('read step twenty')).toEqual({ kind: 'Read', step: 20 });
  expect(p('go to step seven')).toEqual({ kind: 'GoTo', step: 7 });
  expect(all).toEqual(expect.arrayContaining(['next step', 'go back', 'repeat', 'stop', 'start timer', 'stop the timer', 'ingredients', 'pause', 'read again']));
  expect(all).not.toContain('[unk]');
});

test('timers, ingredients, pause and read again (1.0.26)', () => {
  for (const s of ['start timer', 'start the timer', 'set a timer']) expect(kind(s), s).toBe('StartTimer');
  for (const s of ['stop the timer', 'cancel timer']) expect(kind(s), s).toBe('StopTimer');
  expect(p('timer')).toBeNull();
  expect(kind('read the ingredients')).toBe('Ingredients');
  expect(kind('ingredients')).toBe('Ingredients');
  expect(kind('pause')).toBe('Quiet');
  expect(p('read again')).toEqual({ kind: 'Read', step: null });
  expect(kind('stop')).toBe('Quiet');
});
