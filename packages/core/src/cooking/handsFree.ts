// Port of coquina_flutter lib/features/cooking/hands_free.dart (Todd's change 1.0.22, "Hands free stopped, the phone
// couldn't listen" on a Pixel 9 with GrapheneOS): the listening loop. It keeps listening through timeouts and failures
// (a short, growing pause between tries, capped), stops listening while a step is read aloud so it never hears itself,
// and only stops for good when there is no recognizer or no microphone permission. A phone with no recognizer uses the
// offline voice pack when it is installed. Todd 2026-12-01 (GrapheneOS again, as in Say it): the phone's recognizer
// counts as broken, for this run, on any error but the microphone being refused, or on an empty answer sooner than a
// person could have spoken (core systemFailed, the rule Say it uses); the loop then moves to the pack, or, with no
// pack, keeps trying with a growing pause and finally offers the download.
import { VoiceCommands, type VoiceCommand } from './voiceCommands';
import { VoicePack } from './voicePack';
import { VoiceProblem, type VoiceIO } from './voice';
import { systemFailed } from '../grocery/barcode';

export type HandsFreeEngine = 'system' | 'offline';

/** Why hands-free can't run (or stopped). */
export type HandsFreeTrouble = 'noRecognizer' | 'mic' | 'keepsFailing' | 'packBroken';

export interface HandsFreeMessage {
  readonly title: string;
  readonly body: string;
  /** Show "Download (40 MB)". */
  readonly offerPack: boolean;
}

/** What the cook's pack looks like to the loop (VoicePack, or nothing on an iPhone). */
export interface HandsFreePack {
  readonly modelDir: string | null;
}

export function handsFreeMessage(t: HandsFreeTrouble, f: { packOffered: boolean; iPhone?: boolean }): HandsFreeMessage {
  const size = VoicePack.SIZE_LABEL;
  switch (t) {
    case 'noRecognizer':
      if (f.iPhone === true) {
        return {
          title: "Hands-free isn't available on this phone",
          body: "Speech recognition isn't available right now. Check that Dictation is on in Settings > General > Keyboard, then try again.",
          offerPack: false,
        };
      }
      return {
        title: "Hands-free isn't available on this phone",
        body: f.packOffered
          ? `This phone has no speech recognizer. Install one (for example a speech services app), or download Coquina's offline voice pack (${size}, Wi-Fi recommended). It only understands the hands-free commands and works without the internet.`
          : 'This phone has no speech recognizer. Install one (for example a speech services app), then try again.',
        offerPack: f.packOffered,
      };
    case 'mic':
      return {
        title: 'Hands-free needs the microphone',
        body:
          f.iPhone === true
            ? 'Allow it in Settings > Coquina: turn on Microphone and Speech Recognition.'
            : 'Allow it in Settings > Apps > Coquina > Permissions > Microphone, then tap the mic again.',
        offerPack: false,
      };
    case 'keepsFailing':
      return {
        title: "Hands-free stopped: the phone couldn't listen",
        body: f.packOffered
          ? `The phone's speech recognizer keeps failing. Tap the mic to try again, or download Coquina's offline voice pack (${size}, Wi-Fi recommended).`
          : "The phone's speech recognizer keeps failing. Tap the mic to try again.",
        offerPack: f.packOffered,
      };
    case 'packBroken':
      return {
        title: "Hands-free stopped: the voice pack can't be read",
        body: 'Remove the offline voice pack in Settings and download it again.',
        offerPack: false,
      };
  }
}

export const HandsFreeWords = {
  listening: (engine: HandsFreeEngine | null): string =>
    engine === 'offline'
      ? 'Listening with the offline voice pack. Say "next step", "step 3" or "read step 2".'
      : 'Listening. Say "next step", "step 3" or "read step 2".',
  downloading: `Downloading the voice pack (${VoicePack.SIZE_LABEL}). Hands-free starts when it is ready.`,
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class HandsFree {
  /** Failures in a row before it gives up (each one waits backoff first). */
  static readonly MAX_FAILURES = 8;
  /** After nothing was heard, before listening again (a broken recognizer can answer at once, every time). */
  static readonly AFTER_NOTHING_MS = 150;

  /** 0.3 s, 0.6 s, 1.2 s ... at most 4 s. */
  static backoffMs(failures: number): number {
    return Math.min(300 * 2 ** Math.min(failures - 1, 10), 4000);
  }

  private _on = false;
  private run = 0;
  private _engine: HandsFreeEngine | null = null;
  private speaking = 0;
  private quiet: { promise: Promise<void>; resolve: () => void } | null = null;

  constructor(
    readonly io: VoiceIO,
    readonly pack: HandsFreePack | null = null,
    private readonly wait: (ms: number) => Promise<void> = sleep,
    private readonly now: () => number = Date.now,
  ) {}

  get on(): boolean {
    return this._on;
  }

  get engine(): HandsFreeEngine | null {
    return this._engine;
  }

  private async offlineModel(): Promise<string | null> {
    const dir = this.pack?.modelDir ?? null;
    if (dir === null || !(await this.io.canListenOffline())) return null;
    return dir;
  }

  /** This phone could use the voice pack, and it isn't installed yet. */
  async packOffered(): Promise<boolean> {
    return this.pack !== null && this.pack.modelDir === null && (await this.io.canListenOffline());
  }

  /** Starts listening; null when it is on, otherwise why it can't. onStopped is called if it stops by itself. */
  async start(onCommand: (c: VoiceCommand) => Promise<void>, onStopped: (why: HandsFreeTrouble) => void): Promise<HandsFreeTrouble | null> {
    if (this._on) return null;
    const system = await this.io.canListen();
    const model = system ? null : await this.offlineModel();
    if (!system && model === null) return 'noRecognizer';
    if (!(await this.io.requestMic())) return 'mic';
    this._engine = system ? 'system' : 'offline';
    this._on = true;
    void this.loop(++this.run, model, onCommand, onStopped);
    return null;
  }

  async stop(): Promise<void> {
    if (!this._on) return;
    this._on = false;
    this.run++;
    await this.io.stopListening();
    await this.io.stopSpeaking();
  }

  /** Reads text aloud. Listening pauses until it has been said, so it never hears itself. */
  async say(text: string): Promise<void> {
    this.speaking++;
    if (this.quiet === null) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      this.quiet = { promise, resolve };
    }
    try {
      if (this._on) await this.io.stopListening();
      await this.io.speak(text);
    } finally {
      if (--this.speaking === 0) {
        const q = this.quiet;
        this.quiet = null;
        q?.resolve();
      }
    }
  }

  private async loop(run: number, model0: string | null, onCommand: (c: VoiceCommand) => Promise<void>, onStopped: (why: HandsFreeTrouble) => void): Promise<void> {
    let model = model0;
    const alive = (): boolean => this._on && run === this.run;
    const end = (why: HandsFreeTrouble): void => {
      if (!alive()) return;
      this._on = false;
      this.run++;
      onStopped(why);
    };
    const toOffline = async (): Promise<boolean> => {
      if (this._engine === 'offline') return false;
      model = await this.offlineModel();
      if (model === null) return false;
      this._engine = 'offline';
      return true;
    };

    let failures = 0;
    let noStarts = 0;
    let worked = false;
    const phrases = VoiceCommands.phrases();
    while (alive()) {
      const q = this.quiet;
      if (q !== null) {
        await q.promise;
        continue;
      }
      let heard: string[];
      const started = this.now();
      try {
        heard = await this.io.listen(this._engine === 'offline' ? { modelDir: model!, phrases } : null);
        const ms = this.now() - started;
        if (this._engine === 'system' && alive() && this.quiet === null && systemFailed({ heard, ms })) {
          // Answered empty before anyone could speak: it never really listened.
          if (await toOffline()) {
            failures = 0;
            continue;
          }
          if (++failures > HandsFree.MAX_FAILURES) {
            end('keepsFailing');
            return;
          }
          await this.wait(HandsFree.backoffMs(failures));
          continue;
        }
        failures = 0;
        noStarts = 0;
        worked = true;
      } catch (e) {
        if (!alive()) return;
        if (this.quiet !== null) continue; // cut short to read a step aloud
        const code = e instanceof VoiceProblem ? e.code : 'speech';
        if (code === 'mic') {
          end('mic');
          return;
        }
        if (code === 'offline') {
          end('packBroken');
          return;
        }
        if (this._engine === 'system' && code !== 'offline' && systemFailed({ error: code }) && (await toOffline())) {
          failures = 0;
          continue;
        }
        if (code === 'unavailable') {
          if (await toOffline()) continue;
          end('noRecognizer');
          return;
        }
        if (code === 'nostart' && !worked && ++noStarts >= 2) {
          // Never got ready, twice, before it ever worked: as good as no recognizer.
          if (await toOffline()) {
            failures = 0;
            continue;
          }
          end('noRecognizer');
          return;
        }
        if (++failures > HandsFree.MAX_FAILURES) {
          if (await toOffline()) {
            failures = 0;
            continue;
          }
          end('keepsFailing');
          return;
        }
        await this.wait(HandsFree.backoffMs(failures));
        continue;
      }
      if (!alive()) return;
      if (this.quiet !== null) continue;
      const command = VoiceCommands.parseAny(heard);
      if (command !== null) await onCommand(command);
      else await this.wait(HandsFree.AFTER_NOTHING_MS);
    }
  }
}
