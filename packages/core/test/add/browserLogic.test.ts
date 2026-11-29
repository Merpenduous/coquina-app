// Twin of coquina_flutter test/features/add/browser_logic_test.dart (Todd's change 1.0.17). decodePageHtml has no
// twin: react-native-webview hands the page back as a message, already a plain string.
import { expect, test } from 'vitest';
import { addressToUrl, BROWSER_SEARCH_URL, navigationFor } from '../../src/add/browserLogic';

test('addressToUrl: addresses load, other text searches', () => {
  expect(addressToUrl('https://www.allrecipes.com/recipe/1')).toBe('https://www.allrecipes.com/recipe/1');
  expect(addressToUrl('  allrecipes.com/recipe/1 ')).toBe('https://allrecipes.com/recipe/1');
  expect(addressToUrl('localhost:8080')).toBe('https://localhost:8080');
  expect(addressToUrl('onion soup')).toBe('https://www.google.com/search?q=onion+soup');
  expect(addressToUrl('soup')).toBe('https://www.google.com/search?q=soup');
  expect(addressToUrl('mailto:me@example.test')!.startsWith(BROWSER_SEARCH_URL)).toBe(true);
  expect(addressToUrl('   ')).toBeNull();
});

test('navigationFor: web pages load, tel/mailto go outside, the rest is blocked', () => {
  expect(navigationFor('https://example.test/a')).toBe('allow');
  expect(navigationFor('http://example.test/a')).toBe('allow');
  expect(navigationFor('about:blank')).toBe('allow');
  expect(navigationFor('tel:+15555550100')).toBe('openOutside');
  expect(navigationFor('mailto:me@example.test')).toBe('openOutside');
  expect(navigationFor('intent://scan/#Intent;scheme=zxing;end')).toBe('block');
  expect(navigationFor('javascript:alert(1)')).toBe('block');
  expect(navigationFor('file:///etc/hosts')).toBe('block');
  expect(navigationFor('market://details?id=x')).toBe('block');
});
