// The Room JSON the real Kotlin models printed (kotlinx 1.13, encodeDefaults = false; coquina_flutter
// test/data/fixtures/kotlin_room_json.json): each row decodes and encodes back to the same bytes, Doubles included
// (`"min":6.0`, `"fraction":0.25`). KOTLIN_ROOM_JSON_FILE points the test at another copy (the tamper check).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { kotlinJsonEncode } from '../../src/kotlin/json';
import { groceryItemFromJson, groceryItemToJson, pantryItemFromJson, pantryItemToJson, recipeFromJson, recipeToJson } from '../../src/model/models';
import { planEntryFromJson, planEntryToJson } from '../../src/model/plan';

const file = process.env.KOTLIN_ROOM_JSON_FILE ?? join(__dirname, '..', 'fixtures', 'data', 'kotlin_room_json.json');
const room = (JSON.parse(readFileSync(file, 'utf8')) as { room: Record<string, string> }).room;

const codecs: [RegExp, (v: unknown) => unknown, (x: never) => unknown][] = [
  [/^recipe/, recipeFromJson, recipeToJson as (x: never) => unknown],
  [/^pantry/, pantryItemFromJson, pantryItemToJson as (x: never) => unknown],
  [/^plan/, planEntryFromJson, planEntryToJson as (x: never) => unknown],
  [/^grocery/, groceryItemFromJson, groceryItemToJson as (x: never) => unknown],
];

test('every Kotlin-printed model row round-trips byte for byte', () => {
  const problems: string[] = [];
  let checked = 0;
  for (const [key, text] of Object.entries(room)) {
    const codec = codecs.find(([rx]) => rx.test(key));
    if (codec === undefined) continue; // cook rows are table rows, not model JSON
    const again = kotlinJsonEncode(codec[2](codec[1](JSON.parse(text)) as never));
    checked++;
    if (again !== text) problems.push(`${key}:\n  Kotlin ${text}\n  TS     ${again}`);
  }
  expect(checked).toBe(11);
  expect(problems).toEqual([]);
});
