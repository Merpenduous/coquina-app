// The keyboard on a form screen (src/misc/formKeyboard.ts; the phone's side is apps/mobile/src/ui/formKeyboard.tsx).
// A tester on an iPhone (2026-12-26), on Write my own: "My keyboard won't disappear when I go to add my own recipe. I
// can't go to the next step." The box of several lines had no key to close the keyboard, nothing made room for the
// keyboard, and the Next button sat under it. The app has no UI test runner; the rule is tested here, and the add
// screens' source is held to using it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { FormKeyboard } from '../../src/misc/formKeyboard';

const ui = join(__dirname, '../../../../apps/mobile/src/ui');
const read = (f: string): string => readFileSync(join(ui, f), 'utf8').replace(/\r\n/g, '\n');

test('both phones pad the screen by what the keyboard covers (nothing where Android already resized the window)', () => {
  expect(FormKeyboard.avoiding()).toBe('padding');
});

test('on an iPhone a drag down the form takes the keyboard away', () => {
  expect(FormKeyboard.dismissMode('ios')).toBe('interactive');
  expect(FormKeyboard.dismissMode('android')).toBe('none');
});

test('the Hide keyboard button is there whenever the keyboard is up, and only then', () => {
  expect(FormKeyboard.hideButton({ keyboardUp: true })).toBe(true);
  expect(FormKeyboard.hideButton({ keyboardUp: false })).toBe(false);
});

test('an iPhone says the keyboard is coming as it starts to move', () => {
  expect(FormKeyboard.events('ios')).toEqual({ show: 'keyboardWillShow', hide: 'keyboardWillHide' });
  expect(FormKeyboard.events('android')).toEqual({ show: 'keyboardDidShow', hide: 'keyboardDidHide' });
});

test('the form body uses the rule: room, a button that closes the keyboard, and the drag', () => {
  const body = read('formKeyboard.tsx');
  expect(body).toContain('<KeyboardAvoidingView behavior={FormKeyboard.avoiding()}');
  expect(body).toContain('FormKeyboard.hideButton({ keyboardUp: useKeyboardUp() })');
  expect(body).toContain('onPress={() => Keyboard.dismiss()}');
  expect(body).toContain('keyboardDismissMode={FormKeyboard.dismissMode(Platform.OS)}');
  // The footer (Hide keyboard, then the screen's own button) is inside the part that ends at the keyboard.
  const avoid = body.slice(body.indexOf('<KeyboardAvoidingView'), body.indexOf('</KeyboardAvoidingView>'));
  expect(avoid).toContain('Hide keyboard');
  expect(avoid).toContain('{footer}');
});

test('every step of adding a recipe that has a box to type in sits in a form body', () => {
  const src = read('screens/EditRecipeScreen.tsx');
  // No bare ScrollView on these screens: each one holds a text box.
  expect(src).not.toMatch(/<ScrollView\b/);
  const screens = ['ImportLink', 'WriteOwn', 'FromMemory', 'Check'];
  for (let i = 0; i < screens.length; i++) {
    const from = src.indexOf(`\nfunction ${screens[i]}(`);
    expect(from, screens[i]).toBeGreaterThan(0);
    const next = src.indexOf('\nfunction ', from + 1);
    const code = src.slice(from, next < 0 ? src.length : next);
    expect(code, screens[i]).toContain('<TextInput');
    expect(code.indexOf('<FormBody'), screens[i]).toBeGreaterThan(0);
    expect(code.indexOf('<TextInput'), screens[i]).toBeGreaterThan(code.indexOf('<FormBody'));
    expect(code.lastIndexOf('<TextInput'), screens[i]).toBeLessThan(code.lastIndexOf('</FormBody>'));
  }
});

test('Write my own keeps Next under the box, out of the scrolling part, so the keyboard never covers it', () => {
  const src = read('screens/EditRecipeScreen.tsx');
  const from = src.indexOf('\nfunction WriteOwn(');
  const own = src.slice(from, src.indexOf('\nfunction ', from + 1));
  const footer = own.slice(own.indexOf('footer={'), own.indexOf('<TextInput'));
  expect(footer).toContain('<Button label="Next: check it" onPress={next} />');
  // The box fills the room that is left and scrolls inside itself; a fixed tall box is what pushed Next off screen.
  expect(own).not.toContain('minHeight');
});
