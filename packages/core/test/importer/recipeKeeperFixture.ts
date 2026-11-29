// The synthetic Recipe Keeper export (fixtures/recipekeeper, see its README): port of recipe_keeper_fixture.dart.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { javaZip } from './zipFixture';

const dir = join(__dirname, '..', 'fixtures', 'recipekeeper');
export const frittataId = '11111111-aaaa-4bbb-8ccc-000000000001';
export const chiliId = '22222222-aaaa-4bbb-8ccc-000000000002';
export const lemonId = '33333333-aaaa-4bbb-8ccc-000000000003';
export const html = new Uint8Array(readFileSync(join(dir, 'recipes.html')));
const jpeg = (rgb: number): Uint8Array => new Uint8Array(readFileSync(join(dir, `jpeg_${rgb.toString(16).padStart(6, '0')}.jpg`)));
export const photos: Record<string, Uint8Array> = {
  [`images/${frittataId}_0.jpg`]: jpeg(0xe0a030),
  [`images/${frittataId}_1.jpg`]: jpeg(0x40a040),
  [`images/${chiliId}_0.jpg`]: jpeg(0xa03020),
};
export const files = (): Record<string, Uint8Array> => ({ 'recipes.html': html, ...photos });
export const fixtureZip = (f: Record<string, Uint8Array | string> = files()): Uint8Array => javaZip(f);
