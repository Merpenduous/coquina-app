// Twin of the TidyStore group of coquina_flutter test/data/data_misc_test.dart: a Kotlin tidy-up.json reads back and
// is written as the same text; the newest MAX_BATCHES per account and tool are kept; an unreadable file is empty.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { EMPTY_TIDY, TidyJson, TidyStore, undoBatch } from '../../src/data/tidyStore';
import { nodeFiles } from './nodeFiles';

// What Kotlin's default Json (encodeDefaults = false) writes for this TidyData: fields in declaration order, defaults
// left out, Room's model JSON inside.
const kotlinText =
  '{"batches":[{"id":"b1","tool":"CLEAN_UP","label":"Clean up, 1 recipe","at":17,' +
  '"uid":"u1","recipes":[{"before":{"id":"r1","title":"Soup"},"after":{"id":"r1","title":"Soup!"}}]},' +
  '{"id":"b2","tool":"PANTRY","label":"Pantry","at":18,"pantry":[{"before":{"id":"p1","name":"Salt"}}],' +
  '"repointed":[{"from":"a","to":"b","planIds":["e1"]}]}],"notDuplicates":["r1|r2"]}';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-tidy-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('reads a Kotlin tidy-up.json and writes the same text back', () => {
  const f = join(dir, 'tidy-up.json');
  writeFileSync(f, kotlinText);
  const store = new TidyStore(nodeFiles, f);
  const d = store.load();
  expect(d.batches.map((b) => b.tool)).toEqual(['CLEAN_UP', 'PANTRY']);
  expect(d.batches[0]!.recipes[0]!.after.title).toBe('Soup!');
  expect(d.batches[1]!.pantry[0]!.after).toBeNull();
  expect(d.batches[1]!.repointed[0]!.planIds).toEqual(['e1']);
  expect(d.notDuplicates).toEqual(['r1|r2']);
  store.update((it) => it);
  // Key order inside a batch follows the Kotlin class (repointed before pantry), not the input text.
  expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual(JSON.parse(kotlinText));
  expect(readFileSync(f, 'utf8')).toBe(
    kotlinText.replace('"pantry":[{"before":{"id":"p1","name":"Salt"}}],"repointed":[{"from":"a","to":"b","planIds":["e1"]}]', '"repointed":[{"from":"a","to":"b","planIds":["e1"]}],"pantry":[{"before":{"id":"p1","name":"Salt"}}]'),
  );
  expect(TidyJson.fromJson(JSON.parse(readFileSync(f, 'utf8')))).toEqual(d);
  expect(existsSync(`${f}.tmp`)).toBe(false);
});

test('keeps the newest MAX_BATCHES per account and tool; an unreadable file is an empty list', () => {
  const f = join(dir, 'tidy-up.json');
  writeFileSync(f, 'not json');
  const store = new TidyStore(nodeFiles, f);
  expect(store.load()).toEqual(EMPTY_TIDY);
  store.update((d) => ({
    ...d,
    batches: [
      ...Array.from({ length: 60 }, (_, i) => undoBatch(`o${i}`, 'ORGANIZE', 'x', i)),
      ...Array.from({ length: 3 }, (_, i) => undoBatch(`d${i}`, 'DUPLICATES', 'x', i)),
      ...Array.from({ length: 55 }, (_, i) => undoBatch(`u${i}`, 'ORGANIZE', 'x', i, { uid: 'u' })),
    ],
  }));
  const d = store.data.value;
  expect(d.batches.filter((b) => b.tool === 'ORGANIZE' && b.uid === null)).toHaveLength(50);
  expect(d.batches.filter((b) => b.uid === 'u')).toHaveLength(50);
  expect(d.batches.filter((b) => b.tool === 'DUPLICATES')).toHaveLength(3);
  expect(d.batches[0]!.id).toBe('o0');
  store.clear();
  expect(existsSync(f)).toBe(false);
  expect(store.data.value).toEqual(EMPTY_TIDY);
});
