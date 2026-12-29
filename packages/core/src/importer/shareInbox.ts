// Port of coquina_flutter lib/features/common/ios_intake.dart IosShareInbox (iPhone Share -> Coquina). The Share
// Extension (apps/mobile/targets/share/ShareViewController.swift) cannot hand anything to the app, so each share is one
// folder in the App Group container:
//
//   <ShareInbox>/<millis>-<uuid>/share.json   {"text"?, "url"?, "files": [names in the folder]}
//   <ShareInbox>/<millis>-<uuid>/<file name>  (at most one)
//
// written as `.tmp-*` and renamed when complete. drain() reads every finished entry, oldest first (so the newest ends
// up on screen), turns it into what Android's Share would have handed over (a link in the text beats a file; a file
// beats text with no link in it; text with neither is dropped, as AppIntake does) and deletes it.
//
// Deviation: Flutter fed an IntentFacts to AppIntake and its copy step deleted the inbox file afterwards; here a file
// is copied out to the app's own staging folder first (the entry is deleted at once), and that copy is handed on.
import { SocialPosts } from './socialPost';
import { SharedText } from './webImporter';

export const SHARE_MANIFEST = 'share.json';

/** The narrow file access the inbox needs (plain absolute paths). */
export interface ShareInboxFiles {
  /** Folder and file names directly in dir; [] when it is not there. */
  list(dir: string): string[];
  isDirectory(path: string): boolean;
  readText(path: string): string | null;
  copy(from: string, to: string): void;
  mkdirs(path: string): void;
  /** Deletes a folder and everything in it. */
  deleteTree(path: string): void;
}

export interface ShareInboxEntry {
  readonly text: string | null;
  readonly url: string | null;
  /** File names inside the entry folder (never one that leaves it). */
  readonly files: readonly string[];
}

export type ShareArrival = { readonly kind: 'link'; readonly text: string } | { readonly kind: 'file'; readonly path: string; readonly name: string };

/** share.json, or null when it is not a JSON object. A file name that leaves the folder is ignored. */
export function parseShareManifest(json: string | null): ShareInboxEntry | null {
  if (json === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const s = (k: string): string | null => (typeof o[k] === 'string' && (o[k] as string).trim() !== '' ? (o[k] as string) : null);
  const names = Array.isArray(o['files']) ? (o['files'] as unknown[]) : [];
  const files = names.filter((n): n is string => typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && !/[\\/]/.test(n));
  return { text: s('text'), url: s('url'), files };
}

/** What the entry hands over: the link (url, or the first link in the text), else the first file, else nothing. */
export function shareArrivalOf(entry: ShareInboxEntry): { link: string | null; file: string | null } {
  // A post shared from Facebook, TikTok or Instagram: the words that came with the link are its caption, so they are
  // kept (link first, so it stays the link that is read). Any other link is handed over alone, as before.
  const post = entry.url !== null && entry.text !== null && SocialPosts.siteOf(entry.url) !== null && !entry.text.includes(entry.url);
  const shared = post ? `${entry.url}\n${entry.text}` : (entry.url ?? entry.text);
  const link = SharedText.firstUrl(shared) === null ? null : shared;
  return { link, file: link === null ? (entry.files[0] ?? null) : null };
}

/** Finished entries (never `.tmp-*` or any dot name), oldest first by name. */
export function shareEntryNames(names: readonly string[]): string[] {
  return names.filter((n) => !n.startsWith('.')).sort();
}

export class ShareInbox {
  private running: Promise<number> = Promise.resolve(0);

  constructor(
    private readonly files: ShareInboxFiles,
    /** The App Group inbox, or null when this build has no App Group (then drain does nothing). */
    private readonly inbox: string | null,
    /** The app's own folder a shared file is copied to before its entry goes. */
    private readonly staging: string,
    private readonly deliver: (a: ShareArrival) => void,
  ) {}

  /** One drain at a time; resolves to how many shares were handed on. */
  drain(): Promise<number> {
    this.running = this.running.then(
      () => this.drainOnce(),
      () => this.drainOnce(),
    );
    return this.running;
  }

  private drainOnce(): number {
    const inbox = this.inbox;
    if (inbox === null) return 0;
    let handed = 0;
    let names: string[];
    try {
      names = shareEntryNames(this.files.list(inbox));
    } catch {
      return 0;
    }
    for (const name of names) {
      const dir = `${inbox}/${name}`;
      try {
        if (!this.files.isDirectory(dir)) continue;
        const entry = parseShareManifest(this.files.readText(`${dir}/${SHARE_MANIFEST}`));
        if (entry === null) continue;
        const { link, file } = shareArrivalOf(entry);
        if (link !== null) {
          this.deliver({ kind: 'link', text: link });
          handed++;
        } else if (file !== null) {
          const target = `${this.staging}/${name}`;
          this.files.mkdirs(target);
          this.files.copy(`${dir}/${file}`, `${target}/${file}`);
          this.deliver({ kind: 'file', path: `${target}/${file}`, name: file });
          handed++;
        }
      } catch {
        // an unreadable share is dropped like an empty one
      } finally {
        try {
          this.files.deleteTree(dir);
        } catch {
          // tried again on the next drain
        }
      }
    }
    return handed;
  }
}
