// Android's back / home / recent buttons covered the buttons of screens that slide up (a tester's Galaxy, 2026-11-30;
// again on four newer screens, 2026-12-24). A Modal is a window of its own, so the room App leaves at the bottom does
// not reach into it: a file with a slide-up Modal must use navBarInset or <AboveNavBar>.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), '../../../../apps/mobile');

test('every file with a slide-up Modal leaves room for the Android button bar', () => {
  const files = ['App.tsx', ...readdirSync(join(MOBILE, 'src/ui'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => join('src/ui', f))];
  const slides = files.map((f) => [f, readFileSync(join(MOBILE, f), 'utf8')] as const).filter(([, s]) => s.includes('<Modal') && s.includes("slide"));
  expect(slides.length).toBeGreaterThan(15);
  const forgot = slides.filter(([, s]) => !/paddingBottom: [^,}]*navBarInset|<AboveNavBar/.test(s)).map(([f]) => f);
  expect(forgot).toEqual([]);
});
