// Twin of the IosShareInbox cases in coquina_flutter test/features/common/ios_intake_test.dart: finished entries only,
// oldest first, a link beats a file, a file beats plain text, a name that leaves the folder is ignored, every entry
// read is deleted (even a broken one).
import { expect, test } from 'vitest';
import { parseShareManifest, ShareInbox, shareArrivalOf, shareEntryNames, type ShareArrival, type ShareInboxFiles } from '../../src/importer/shareInbox';

function fakeFiles(): ShareInboxFiles & { readonly tree: Map<string, string>; readonly dirs: Set<string> } {
  const tree = new Map<string, string>();
  const dirs = new Set<string>();
  return {
    tree,
    dirs,
    list: (dir) => [...new Set([...tree.keys(), ...dirs].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.substring(dir.length + 1).split('/')[0]!))],
    isDirectory: (p) => dirs.has(p),
    readText: (p) => tree.get(p) ?? null,
    copy(from, to) {
      const v = tree.get(from);
      if (v === undefined) throw new Error('no file');
      tree.set(to, v);
    },
    mkdirs: (p) => void dirs.add(p),
    deleteTree(p) {
      for (const k of [...tree.keys()]) if (k === p || k.startsWith(`${p}/`)) tree.delete(k);
      for (const d of [...dirs]) if (d === p || d.startsWith(`${p}/`)) dirs.delete(d);
    },
  };
}

const IN = '/group/ShareInbox';
const put = (f: ReturnType<typeof fakeFiles>, entry: string, manifest: string, files: Record<string, string> = {}): void => {
  f.dirs.add(`${IN}/${entry}`);
  f.tree.set(`${IN}/${entry}/share.json`, manifest);
  for (const [n, v] of Object.entries(files)) f.tree.set(`${IN}/${entry}/${n}`, v);
};

test('the manifest: strings trimmed-empty are null; file names that leave the folder are dropped', () => {
  expect(parseShareManifest('{"text":"  ","url":"https://a.b/c","files":["x.zip","../evil","a/b","",".",7]}')).toEqual({
    text: null,
    url: 'https://a.b/c',
    files: ['x.zip'],
  });
  expect(parseShareManifest('not json')).toBeNull();
  expect(parseShareManifest('[1]')).toBeNull();
  expect(parseShareManifest(null)).toBeNull();
});

test('a link beats a file; a file beats text with no link; text alone with no link is nothing', () => {
  expect(shareArrivalOf({ text: null, url: 'https://x.y/r', files: ['a.zip'] })).toEqual({ link: 'https://x.y/r', file: null });
  expect(shareArrivalOf({ text: 'Look: https://x.y/r', url: null, files: [] })).toEqual({ link: 'Look: https://x.y/r', file: null });
  expect(shareArrivalOf({ text: 'just words', url: null, files: ['a.zip'] })).toEqual({ link: null, file: 'a.zip' });
  expect(shareArrivalOf({ text: 'just words', url: null, files: [] })).toEqual({ link: null, file: null });
});

test('entries: finished only, oldest first', () => {
  expect(shareEntryNames(['0000000000002-b', '.tmp-0000000000001-a', '0000000000001-c', '.DS_Store'])).toEqual(['0000000000001-c', '0000000000002-b']);
});

test('drain hands every finished share on, oldest first, copies a file out first, and deletes each entry', async () => {
  const f = fakeFiles();
  put(f, '0000000000002-b', '{"url":"https://site/recipe","files":[]}');
  put(f, '0000000000001-a', '{"files":["Recipes.paprikarecipes"]}', { 'Recipes.paprikarecipes': 'ZIP' });
  put(f, '0000000000003-c', 'broken');
  f.dirs.add(`${IN}/.tmp-0000000000004-d`);
  f.tree.set(`${IN}/.tmp-0000000000004-d/share.json`, '{"url":"https://half/written"}');
  const got: ShareArrival[] = [];
  const inbox = new ShareInbox(f, IN, '/cache/share', (a) => got.push(a));
  expect(await inbox.drain()).toBe(2);
  expect(got).toEqual([
    { kind: 'file', path: '/cache/share/0000000000001-a/Recipes.paprikarecipes', name: 'Recipes.paprikarecipes' },
    { kind: 'link', text: 'https://site/recipe' },
  ]);
  expect(f.tree.get('/cache/share/0000000000001-a/Recipes.paprikarecipes')).toBe('ZIP');
  expect(f.list(IN)).toEqual(['.tmp-0000000000004-d']);
  expect(await inbox.drain()).toBe(0);
});

test('no App Group in the build: nothing to drain', async () => {
  expect(await new ShareInbox(fakeFiles(), null, '/cache', () => {}).drain()).toBe(0);
});
