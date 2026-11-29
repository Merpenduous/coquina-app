// Twin of the RateLater group of coquina_flutter test/features/cooking/ease_and_rate_later_test.dart.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { InProcessRateLaterNotifier, RateLater } from '../../src/cooking/rateLater';
import { nodeFiles } from '../data/nodeFiles';

const toast = { id: 'toast', title: 'Cinnamon Toast' };

test('asks half an hour after the cook, once, and cancels its notification when done', () => {
  let now = 1000;
  const n = new InProcessRateLaterNotifier();
  const r = new RateLater(null, null, n, () => now);
  r.ask(toast);
  const due = 1000 + 30 * 60 * 1000;
  expect(n.scheduled.get('rate-toast')).toEqual([due, 'How was Cinnamon Toast?', 'Tap to rate it.']);
  expect(r.due()).toBeNull();
  expect(r.next()).toBe(due);
  now = due;
  expect(r.due()!.recipeId).toBe('toast');
  const before = r.changes.value;
  r.done('toast');
  expect(r.changes.value).toBe(before + 1);
  expect(r.due()).toBeNull();
  expect(r.next()).toBeNull();
  expect(n.scheduled.size).toBe(0);
});

test('cooking it again moves the time, and the oldest waiting meal comes first', () => {
  let now = 0;
  const r = new RateLater(null, null, undefined, () => now);
  r.ask(toast);
  now = 10;
  r.ask({ id: 'soup', title: 'Soup' });
  now = 20;
  r.ask(toast);
  now = 2 ** 40;
  expect(r.due()!.recipeId).toBe('soup');
  expect(r.pending().size).toBe(2);
});

test('survives a restart in its file; a broken file means nothing waits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rate-later-'));
  try {
    const path = RateLater.pathIn(dir.replace(/\\/g, '/'));
    let now = 0;
    new RateLater(nodeFiles, path, undefined, () => now).ask(toast);
    now = 2 ** 40;
    expect(new RateLater(nodeFiles, path, undefined, () => now).due()!.recipeId).toBe('toast');
    writeFileSync(path, '{not json');
    expect(new RateLater(nodeFiles, path, undefined, () => now).due()).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
