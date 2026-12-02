// iPhone Share -> Coquina (Flutter features/common/ios_intake.dart IosIntake): the core's ShareInbox over the App Group
// folder the Share Extension writes (targets/share/ShareViewController.swift), drained at start and whenever the app
// comes back to the front. A link opens Add a recipe with it; a file opens the Import preview, exactly as a share does
// on Android. Also documents opened with Coquina ("Open in", Files, Mail): iOS hands them over as a file: URL.
import { ShareInbox, type ShareArrival, type ShareInboxFiles } from '@coquina/core';
import { Directory, File } from 'expo-file-system';
import { AppState, Linking, Platform } from 'react-native';
import { Intake, type SharedFile } from '../../modules/coquina-intake';
import { phonePaths } from '../data/phonePaths';

const uri = (path: string): string => (path.startsWith('file://') ? path : `file://${encodeURI(path)}`);
const plain = (u: string): string => decodeURI(u.replace(/^file:\/\//, '')).replace(/\/+$/, '');

const files: ShareInboxFiles = {
  list: (dir) => {
    const d = new Directory(uri(dir));
    return d.exists ? d.list().map((e) => e.name) : [];
  },
  isDirectory: (p) => new Directory(uri(p)).exists,
  readText: (p) => {
    const f = new File(uri(p));
    return f.exists ? f.textSync() : null;
  },
  copy: (from, to) => new File(uri(from)).copySync(new File(uri(to)), { overwrite: true }),
  mkdirs: (p) => {
    const d = new Directory(uri(p));
    if (!d.exists) d.create({ intermediates: true, idempotent: true });
  },
  deleteTree: (p) => {
    const d = new Directory(uri(p));
    if (d.exists) d.delete();
  },
};

/** Starts the inbox and "Open in" on iOS; returns the stop. Elsewhere it does nothing. [launch]: it is what started
 * the app (the first drain and the URL it was opened with), so it goes to the box last shown before (Todd 2026-12-02). */
export function startIosIntake(openLink: (text: string, launch: boolean) => void, openFile: (file: SharedFile, launch: boolean) => void): () => void {
  if (Platform.OS !== 'ios') return () => {};
  const where = Intake.shareInbox();
  let launch = true;
  const inbox = new ShareInbox(files, where === null ? null : plain(where), `${phonePaths().cacheDir}/share-inbox`, (a: ShareArrival) => {
    if (a.kind === 'link') openLink(a.text, launch);
    else openFile({ uri: uri(a.path), name: a.name }, launch);
  });
  void inbox.drain().finally(() => {
    launch = false;
  });
  const app = AppState.addEventListener('change', (s) => {
    if (s === 'active') void inbox.drain();
  });
  // A document opened with Coquina (iOS has already copied it into Documents/Inbox).
  const take = (url: string | null | undefined, first: boolean): void => {
    if (url == null || !url.startsWith('file:')) return;
    openFile({ uri: url, name: decodeURIComponent(url.substring(url.lastIndexOf('/') + 1)) }, first);
  };
  void Linking.getInitialURL().then((u) => take(u, true));
  const link = Linking.addEventListener('url', (e) => take(e.url, false));
  return () => {
    app.remove();
    link.remove();
  };
}
