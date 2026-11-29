// Twin of the widget-free cases of coquina_flutter test/features/account/delete_account_test.dart.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AccountDeleter, AccountDeletionRunner, DeleteOutcomes, DeleteWords, FunctionsAccountDeletion, LocalDataWipe } from '../../src/account/accountDeleter';
import { AiCallException } from '../../src/ai/functionsAiGateway';
import { authUser } from '../../src/cloud/cloudContracts';
import { FakeAuthService } from '../../src/cloud/cloudFakes';
import { AppPaths } from '../../src/data/appPaths';
import { DataContainer } from '../../src/data/dataContainer';
import { AccountDeletionMessages, AccountDeletionResults, FakeAccountDeletion, type AccountDeletion, type AccountDeletionResult } from '../../src/misc/accountDeletion';
import { nodeFiles } from '../data/nodeFiles';
import { nodeSql } from '../data/nodeSql';

const ada = authUser('ada', 'ada@example.com', 'Ada', null);

test('deleterWipesNothingUnlessTheServerSaysDeleted', async () => {
  const auth = new FakeAuthService({ initialUser: ada });
  let wiped = 0;
  const wipe = async (): Promise<void> => void wiped++;
  const outcome = await new AccountDeleter(auth, new FakeAccountDeletion(AccountDeletionResults.failed('nope')), wipe).deleteAccount();
  expect(outcome.kind).toBe('Problem');
  expect(wiped).toBe(0);
  expect(auth.signedInUser.value).not.toBeNull();

  const again = await new AccountDeleter(auth, new FakeAccountDeletion(AccountDeletionResults.signInAgain), wipe).deleteAccount();
  expect(again).toEqual(DeleteOutcomes.problem(AccountDeletionMessages.SIGN_IN_AGAIN));
  const offline = await new AccountDeleter(auth, new FakeAccountDeletion(AccountDeletionResults.offline), wipe).deleteAccount();
  expect(offline).toEqual(DeleteOutcomes.problem(AccountDeletionMessages.OFFLINE, true));
  expect(wiped).toBe(0);

  expect(await new AccountDeleter(auth, new FakeAccountDeletion(), wipe).deleteAccount()).toEqual(DeleteOutcomes.done);
  expect(wiped).toBe(1);
  expect(auth.signedInUser.value).toBeNull();
});

test('syncIsStoppedDuringTheDelete_andStartsAgainOnlyWhenItFailed', async () => {
  const auth = new FakeAuthService({ initialUser: ada });
  const log: string[] = [];
  const deleter = (r: AccountDeletionResult): AccountDeleter => {
    const server: AccountDeletion = {
      deleteCloudAccount: async () => {
        log.push('server');
        return r;
      },
    };
    return new AccountDeleter(auth, server, async () => void log.push('wipe'), { stopSync: () => log.push('stop'), startSync: () => log.push('start') });
  };
  const refused = await deleter(AccountDeletionResults.failed(AccountDeletionMessages.NOT_VERIFIED)).deleteAccount();
  expect(log).toEqual(['stop', 'server', 'start']);
  expect(refused.kind === 'Problem' && refused.message.startsWith('Your account was NOT deleted')).toBe(true);
  expect(auth.signedInUser.value).not.toBeNull();
  log.length = 0;
  expect(await deleter(AccountDeletionResults.deleted).deleteAccount()).toEqual(DeleteOutcomes.done);
  expect(log).toEqual(['stop', 'server', 'wipe']);
  expect(auth.signedInUser.value).toBeNull();
});

test('aServerThatThrows_startsSyncAgain_andTheRunnerSaysNotDeleted', async () => {
  const log: string[] = [];
  const deleter = new AccountDeleter(new FakeAuthService({ initialUser: ada }), { deleteCloudAccount: () => Promise.reject(new Error('boom')) }, async () => void log.push('wipe'), {
    stopSync: () => log.push('stop'),
    startSync: () => log.push('start'),
  });
  const runner = new AccountDeletionRunner();
  expect(runner.start(() => deleter.deleteAccount())).toBe(true);
  expect(runner.start(() => deleter.deleteAccount())).toBe(false);
  await new Promise((r) => setTimeout(r, 0));
  expect(runner.state.value).toEqual({ kind: 'Finished', outcome: DeleteOutcomes.problem(AccountDeletionMessages.FAILED) });
  expect(log).toEqual(['stop', 'start']);
  runner.consume();
  expect(runner.state.value.kind).toBe('Idle');
});

test('appleAccount_revokedFirst_cancelStopsWithNothingDeleted_aFailedRevokeStillDeletes', async () => {
  const auth = new FakeAuthService({ initialUser: ada });
  const server = new FakeAccountDeletion();
  let wiped = 0;
  const cancelled = await new AccountDeleter(auth, server, async () => void wiped++, { apple: { revokeIfApple: async () => 'CANCELLED' } }).deleteAccount();
  expect(cancelled).toEqual(DeleteOutcomes.problem(DeleteWords.appleConfirmNeeded));
  expect([server.calls, wiped]).toEqual([0, 0]);
  expect(await new AccountDeleter(auth, server, async () => void wiped++, { apple: { revokeIfApple: async () => 'FAILED' } }).deleteAccount()).toEqual(DeleteOutcomes.done);
  expect([server.calls, wiped]).toEqual([1, 1]);
});

test('deletePhoneData_neverCallsTheServer', async () => {
  const server = new FakeAccountDeletion();
  let wiped = 0;
  expect(await new AccountDeleter(new FakeAuthService(), server, async () => void wiped++).deletePhoneData()).toEqual(DeleteOutcomes.done);
  expect([server.calls, wiped]).toEqual([0, 1]);
});

test('theDeleteDialogNamesWhatElseGoes', () => {
  const body = DeleteWords.accountBody('Google sign-in');
  for (const w of ['Google sign-in', 'Ideas you posted', 'people you blocked', 'advanced feature actions', "can't be undone"]) expect(body).toContain(w);
});

test('theCallable_mapsEveryFailureToWordsThatSayNotDeleted', async () => {
  const run = (e: unknown, online = true, signedIn = true): Promise<AccountDeletionResult> =>
    new FunctionsAccountDeletion(
      async () => (e === null ? {} : Promise.reject(e)),
      async () => online,
      () => signedIn,
    ).deleteCloudAccount();
  expect(await run(null)).toEqual(AccountDeletionResults.deleted);
  expect(await run(null, true, false)).toEqual(AccountDeletionResults.signInAgain);
  expect(await run(null, false)).toEqual(AccountDeletionResults.offline);
  expect(await run(new AiCallException('UNAUTHENTICATED'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.NOT_VERIFIED));
  expect(await run(new AiCallException('PERMISSION_DENIED'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.NOT_VERIFIED));
  expect(await run(new AiCallException('UNAVAILABLE'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.FAILED));
  expect(await run(new AiCallException('NOT_DEPLOYED'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.NOT_READY));
  expect(await run(new AiCallException('OTHER'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.FAILED));
  expect(await run(new Error('x'))).toEqual(AccountDeletionResults.failed(AccountDeletionMessages.FAILED));
  // Online when asked, offline by the time it failed.
  let calls = 0;
  const flaky = new FunctionsAccountDeletion(
    async () => Promise.reject(new AiCallException('TIMEOUT')),
    async () => calls++ === 0,
    () => true,
  );
  expect(await flaky.deleteCloudAccount()).toEqual(AccountDeletionResults.offline);
});

// ------------------------------------------------------------------------------------------------ the phone's half

let dir: string;
const open: { close(): void }[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coquina-wipe-'));
});
afterEach(() => {
  open.splice(0).forEach((d) => d.close());
  rmSync(dir, { recursive: true, force: true });
});

test('theWipe_leavesAFreshInstall: tables, photos, the app files, the cache folder and every setting', async () => {
  const filesDir = join(dir, 'files').replace(/\\/g, '/');
  const cacheDir = join(dir, 'cache').replace(/\\/g, '/');
  const paths = new AppPaths(filesDir, cacheDir);
  const sql = nodeSql(join(dir, 'recipe.db'));
  const scratch = nodeSql();
  open.push(sql, scratch);
  const auth = new FakeAuthService({ initialUser: ada });
  const data = DataContainer.open(sql, scratch, nodeFiles, { filesDir }, { auth, clock: () => 5000 }).container;
  await data.seedFirstRunSamples();
  data.settings.setFirstRunDone(true);
  data.settings.setStarterDone(true);
  expect(data.recipes.count()).toBe(3);
  expect(data.settings.firstRunDone.value).toBe(true);

  for (const name of LocalDataWipe.appFiles) writeFileSync(join(filesDir, name), '{}');
  for (const d of LocalDataWipe.appDirs) {
    mkdirSync(join(filesDir, d), { recursive: true });
    writeFileSync(join(filesDir, d, 'x.jpg'), 'jpg');
  }
  writeFileSync(join(filesDir, 'expo-takeover.json'), '{}');
  mkdirSync(join(cacheDir, 'images'), { recursive: true });
  writeFileSync(join(cacheDir, 'Coquina-2026-11-26.coquina'), 'zip');
  mkdirSync(join(dir, 'databases', 'flutter-backup'), { recursive: true });
  writeFileSync(join(dir, 'databases', 'flutter-backup', 'recipe.db'), 'db');

  const order: string[] = [];
  await LocalDataWipe.wipe({
    db: data.db,
    settings: data.settings,
    tidyStore: data.tidyStore,
    auth,
    files: nodeFiles,
    paths,
    hooks: {
      whileSyncStopped: async (wipe) => {
        order.push('stopped');
        await wipe();
        order.push('released');
      },
      stopFileImports: () => void order.push('imports'),
      clearFirestoreCache: async () => {
        order.push('firestore');
        throw new Error('a step that fails does not stop the wipe');
      },
      clearCloudPhotos: () => void order.push('cloudPhotos'),
    },
  });

  expect(order).toEqual(['stopped', 'imports', 'cloudPhotos', 'firestore', 'released']);
  expect(auth.signedInUser.value).toBeNull();
  expect(data.recipes.count()).toBe(0);
  expect(data.pantry.all()).toEqual([]);
  for (const name of LocalDataWipe.appFiles) expect(existsSync(join(filesDir, name)), name).toBe(false);
  for (const d of LocalDataWipe.appDirs) expect(existsSync(join(filesDir, d)), d).toBe(false);
  expect(readdirSync(cacheDir)).toEqual([]);
  expect(existsSync(join(dir, 'databases', 'flutter-backup'))).toBe(false);
  expect(existsSync(join(filesDir, 'expo-takeover.json'))).toBe(true);
  // Every setting is back to a fresh install: first run again, nothing seeded.
  expect(data.settings.firstRunDone.value).toBe(false);
  expect(data.settings.isSeeded()).toBe(false);
  // And the app can start over on the same files.
  await data.seedFirstRunSamples();
  expect(data.recipes.count()).toBe(3);
});
