// Port of coquina_flutter lib/features/cooking/voice_pack.dart and voice_pack_section.dart's words (Todd's change
// 1.0.22): the offline voice pack, for hands-free on a phone with no speech recognizer (Todd's Pixel on GrapheneOS has
// none). Vosk's small English model (vosk-model-small-en-us-0.15, Apache-2.0, alphacephei.com), about 40 MB, downloaded
// only when the cook asks for it, unpacked into the app's no_backup folder (so Auto Backup never copies it) and
// removable in Settings. Never bundled in the app.
//
// Deviation: the download and the unzip are the native module's (VoicePackPort), streamed to disk there, so the 40 MB
// never passes through JavaScript. The states, the folder layout and the ready marker are Flutter's.
import { FileText, type FilePort } from '../data/filePort';
import { MutableStateFlow } from '../kotlin/stateFlow';

export type VoicePackState =
  | { readonly kind: 'Missing' }
  | { readonly kind: 'Downloading'; readonly received: number; readonly total: number | null }
  | { readonly kind: 'Unpacking' }
  | { readonly kind: 'Ready' }
  | { readonly kind: 'Failed'; readonly message: string };

/** What the phone does for the pack. */
export interface VoicePackPort {
  /** Downloads url into the file at to, reporting bytes as they come. Rejects on any failure (offline: 'network'). */
  download(url: string, to: string, progress: (received: number, total: number | null) => void): Promise<void>;
  /** Unpacks the zip at zip into the folder dir. Rejects on a broken zip. */
  unzip(zip: string, dir: string): Promise<void>;
  /** Deletes a file or a folder and everything in it (nothing there is fine). */
  deleteTree(path: string): void;
}

/** A failure the port marks as the network's (so the message says "download", not "set up"). */
export const isNetworkError = (e: unknown): boolean => {
  const m = typeof e === 'object' && e !== null ? `${(e as { code?: unknown }).code ?? ''} ${(e as { message?: unknown }).message ?? ''}` : String(e);
  return /network|offline|socket|timeout|http|connect|host/i.test(m);
};

export class VoicePack {
  static readonly URL = 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip';
  /** Said before the download (the zip is 41,205,931 bytes). */
  static readonly SIZE_LABEL = '40 MB';

  readonly state: MutableStateFlow<VoicePackState>;
  private running: Promise<boolean> | null = null;

  constructor(
    /** `<no_backup>/voice-pack`. */
    readonly dir: string,
    private readonly files: FilePort,
    private readonly port: VoicePackPort,
  ) {
    this.state = new MutableStateFlow<VoicePackState>(this.installed ? { kind: 'Ready' } : { kind: 'Missing' });
  }

  /** The app's no_backup folder (a sibling of files/, as AppPaths.noBackupDir). */
  static dirIn(filesDir: string): string {
    const parent = filesDir.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
    return `${parent}/no_backup/voice-pack`;
  }

  private get model(): string {
    return `${this.dir}/model`;
  }

  private get readyFile(): string {
    return `${this.model}/.coquina-ready`;
  }

  private get installed(): boolean {
    try {
      return this.files.exists(this.readyFile);
    } catch {
      return false;
    }
  }

  /** The model's folder when it is installed, else null. */
  get modelDir(): string | null {
    return this.installed ? this.model : null;
  }

  /** Downloads and unpacks it (once; a second call joins the first). True when it is ready. */
  download(): Promise<boolean> {
    this.running ??= this.get().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async get(): Promise<boolean> {
    if (this.installed) {
      this.state.value = { kind: 'Ready' };
      return true;
    }
    const zip = `${this.dir}/download.zip`;
    const unpack = `${this.dir}/unpack`;
    try {
      this.files.mkdirs(this.dir);
      this.port.deleteTree(unpack);
      this.state.value = { kind: 'Downloading', received: 0, total: null };
      try {
        await this.port.download(VoicePack.URL, zip, (received, total) => {
          this.state.value = { kind: 'Downloading', received, total };
        });
      } catch (e) {
        throw new VoicePackDownloadError(e);
      }
      this.state.value = { kind: 'Unpacking' };
      await this.port.unzip(zip, unpack);
      const found = this.findModel(unpack);
      if (found === null) throw new Error('not a voice pack');
      this.port.deleteTree(this.model);
      this.files.rename(found, this.model);
      FileText.writeAtomic(this.files, this.readyFile, 'vosk-model-small-en-us-0.15\n');
      this.state.value = { kind: 'Ready' };
      return true;
    } catch (e) {
      this.state.value = {
        kind: 'Failed',
        message: e instanceof VoicePackDownloadError ? "Couldn't download the voice pack. Check the connection and try again." : "Couldn't set up the voice pack. Try again.",
      };
      this.port.deleteTree(this.model);
      return false;
    } finally {
      this.port.deleteTree(zip);
      this.port.deleteTree(unpack);
    }
  }

  /** Removes it from the phone. */
  async remove(): Promise<void> {
    if (this.running !== null) await this.running;
    this.port.deleteTree(this.dir);
    this.state.value = { kind: 'Missing' };
  }

  /** The folder holding Vosk's model files (am/final.mdl and conf/), at most two levels down. */
  private findModel(root: string): string | null {
    const isModel = (d: string): boolean => this.files.exists(`${d}/am/final.mdl`) && this.files.isDirectory(`${d}/conf`);
    if (isModel(root)) return root;
    for (const name of this.files.list(root)) {
      const d = `${root}/${name}`;
      if (this.files.isDirectory(d) && isModel(d)) return d;
    }
    return null;
  }
}

class VoicePackDownloadError extends Error {
  constructor(readonly cause: unknown) {
    super('download failed');
  }
}

/** "12 of 40 MB". */
export function voicePackProgress(received: number, total: number | null): string {
  const mb = (b: number): string => `${Math.round(b / (1024 * 1024))}`;
  return total === null ? `${mb(received)} MB` : `${mb(received)} of ${mb(total)} MB`;
}

export const VOICE_PACK_TITLE = 'Offline voice pack';

/** Settings' line under "Offline voice pack" (voice_pack_section.dart). */
export function voicePackLine(s: VoicePackState): string {
  switch (s.kind) {
    case 'Missing':
      return `For hands-free on a phone with no speech recognizer. It only understands the hands-free commands and works without the internet. ${VoicePack.SIZE_LABEL} download, Wi-Fi recommended.`;
    case 'Downloading':
      return `Downloading: ${voicePackProgress(s.received, s.total)}.`;
    case 'Unpacking':
      return 'Setting it up...';
    case 'Ready':
      return 'On this phone. Hands-free uses it when the phone has no speech recognizer.';
    case 'Failed':
      return s.message;
  }
}
