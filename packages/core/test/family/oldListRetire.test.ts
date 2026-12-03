// Bug hunt p4 (2026-12-03): every app start logged eight PERMISSION_DENIED writes, the take-down of the first version's
// titles list (families/{fid}/boxes/{uid}_0..3) for the family and the Friend Group (each has a FamilyBox), because the
// parts aren't there and the rules refuse deleting a document that doesn't exist; the "done" mark was in memory only.
// Now: only parts found on the server are deleted, the box is remembered as done on the phone (settings), a box the
// person is no longer in is skipped, and "can't tell" (offline) tries again at the next start. No rules change.
import { expect, test } from 'vitest';
import { family, familyMember, type Family } from '../../src/family/family';
import { FamilyBox, type FamilyBoxRemote } from '../../src/family/familyBox';
import { MutableStateFlow } from '../../src/kotlin/stateFlow';
import { SettingsStore } from '../../src/settings/settingsStore';

const fam = (id: string): Family => family(id, 'Home', [familyMember('ann', 'Ann', null)]);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class Remote {
  /** "fid/uid_part" documents on the server. */
  readonly server = new Set<string>();
  readonly deletes: string[] = [];
  reads = 0;
  offline = false;
  refuseDeletes = false;
  listenIndex() {
    return { close: () => {} };
  }
  async listPending() {
    return { owner: false, pending: [] };
  }
  async findOldList(fid: string, uid: string): Promise<number[]> {
    this.reads++;
    if (this.offline) throw new Error('unavailable');
    return [...this.server].filter((k) => k.startsWith(`${fid}/${uid}_`)).map((k) => Number(k.split('_').at(-1)));
  }
  async deleteOldList(fid: string, uid: string, part: number): Promise<void> {
    const k = `${fid}/${uid}_${part}`;
    this.deletes.push(k);
    // The rules: only an existing part of the person's own can be deleted.
    if (this.refuseDeletes || !this.server.has(k)) throw new Error('PERMISSION_DENIED');
    this.server.delete(k);
  }
}

function start(remote: Remote, settings: SettingsStore, families: MutableStateFlow<Family | null>): FamilyBox {
  const box = new FamilyBox({
    remote: remote as unknown as FamilyBoxRemote,
    family: families,
    uid: new MutableStateFlow<string | null>('ann'),
    recipes: { get: () => null, all: () => [], save: (r) => r, addNew: () => {}, delete: () => {} },
    oldListsRetired: { has: (k) => settings.oldListsRetired().includes(k), add: (k) => settings.addOldListRetired(k) },
  });
  box.start();
  return box;
}

interface Case {
  readonly name: string;
  readonly server: readonly string[];
  readonly offlineFirst?: boolean;
  readonly refuse?: boolean;
  /** Deletes sent at the first start, and at a second start (a new process, same settings). */
  readonly first: readonly string[];
  readonly second: readonly string[];
  readonly reads: number;
  readonly left: readonly string[];
}

const cases: Case[] = [
  { name: 'nothing there (the bug): no deletes at all, and no read at the next start', server: [], first: [], second: [], reads: 1, left: [] },
  { name: 'two parts left: just those go, once', server: ['f1/ann_0', 'f1/ann_1'], first: ['f1/ann_0', 'f1/ann_1'], second: [], reads: 1, left: [] },
  { name: "someone else's parts are not touched", server: ['f1/bob_0', 'f1/ann_2'], first: ['f1/ann_2'], second: [], reads: 1, left: ['f1/bob_0'] },
  { name: "offline at the first start: nothing marked, the next start does it", server: ['f1/ann_0'], offlineFirst: true, first: [], second: ['f1/ann_0'], reads: 2, left: [] },
  { name: 'a delete that fails: tried again at the next start', server: ['f1/ann_0'], refuse: true, first: ['f1/ann_0'], second: ['f1/ann_0'], reads: 2, left: [] },
];

test.each(cases.map((c) => [c.name, c] as const))('old titles list: %s', async (_n, c) => {
  const remote = new Remote();
  for (const k of c.server) remote.server.add(k);
  const settings = SettingsStore.inMemory();
  remote.offline = c.offlineFirst === true;
  remote.refuseDeletes = c.refuse === true;
  const one = start(remote, settings, new MutableStateFlow<Family | null>(fam('f1')));
  await tick();
  expect(remote.deletes).toEqual(c.first);
  one.close();

  remote.offline = false;
  remote.refuseDeletes = false;
  remote.deletes.length = 0;
  const two = start(remote, settings, new MutableStateFlow<Family | null>(fam('f1')));
  await tick();
  expect(remote.deletes).toEqual(c.second);
  expect(remote.reads).toBe(c.reads);
  expect([...remote.server]).toEqual(c.left);
  two.close();
});

test('each box is remembered on its own (the family and a Friend Group), per person', async () => {
  const remote = new Remote();
  const settings = SettingsStore.inMemory();
  const fams = new MutableStateFlow<Family | null>(fam('f1'));
  const box = start(remote, settings, fams);
  await tick();
  fams.value = fam('g1');
  await tick();
  expect(settings.oldListsRetired()).toEqual(['f1/ann', 'g1/ann']);
  box.close();
});

test('a box the person left while the read was out: nothing deleted, not marked', async () => {
  const remote = new Remote();
  remote.server.add('f1/ann_0');
  const settings = SettingsStore.inMemory();
  const fams = new MutableStateFlow<Family | null>(fam('f1'));
  const box = start(remote, settings, fams);
  fams.value = null; // left before the read came back
  await tick();
  expect(remote.deletes).toEqual([]);
  expect(settings.oldListsRetired()).toEqual([]);
  box.close();
});
