// Port of coquina_flutter lib/services/voice/natural_voice.dart and lib/features/cooking/natural_voice_io.dart (Todd's
// change 1.0.39): natural voices for Cook mode. The server's `speak` callable (functions/lib/speak.js) turns one line
// into MP3 with Google Cloud Text-to-Speech; this side keeps a copy of every line on the phone (so a second read needs
// no server), plays it, and falls back to the phone's own voice whenever anything goes wrong: signed out, offline, slow,
// out of uses, the server switched it off, or a server from before 1.0.39 (no `speak`).
//
// Cost: the first natural read of each recipe costs 1 advanced feature use; the rest of that recipe is free (the server
// keeps the "already paid" mark). recipeKey is a hash of the recipe id, so the id never leaves the phone.
import type { FilePort } from '../data/filePort';
import { MutableStateFlow } from '../kotlin/stateFlow';
import { sha256 } from '../photo/sha256';
import type { OfflineListen, VoiceIO } from './voice';

export interface NaturalVoiceOption {
  readonly id: string;
  readonly label: string;
}

/** Ids are the server's list (functions/lib/speak.js VOICES). AI economics review (Todd 2026-12-02): Google WaveNet
 * voices, a quarter of Neural2's price; the same names, languages and voices (same letter = same gender). */
export const NATURAL_VOICES: readonly NaturalVoiceOption[] = [
  { id: 'en-US-Wavenet-F', label: 'Ava (US)' },
  { id: 'en-US-Wavenet-D', label: 'Ben (US)' },
  { id: 'en-US-Wavenet-C', label: 'Cara (US)' },
  { id: 'en-GB-Wavenet-B', label: 'Hugh (UK)' },
  { id: 'en-GB-Wavenet-A', label: 'Rose (UK)' },
];

/** The Neural2 ids picked before the switch (saved in Settings): each is its WaveNet twin now (speak.js LEGACY_VOICES). */
export const LEGACY_NATURAL_VOICES: Readonly<Record<string, string>> = Object.freeze({
  'en-US-Neural2-F': 'en-US-Wavenet-F',
  'en-US-Neural2-D': 'en-US-Wavenet-D',
  'en-US-Neural2-C': 'en-US-Wavenet-C',
  'en-GB-Neural2-B': 'en-GB-Wavenet-B',
  'en-GB-Neural2-A': 'en-GB-Wavenet-A',
});

/** A saved voice id as it is now: an old Neural2 pick becomes its WaveNet twin; anything else is unchanged. */
export const currentVoiceId = (id: string | null): string | null =>
  id !== null && Object.prototype.hasOwnProperty.call(LEGACY_NATURAL_VOICES, id) ? LEGACY_NATURAL_VOICES[id]! : id;

export const isNaturalVoice = (id: string | null | undefined): boolean => id != null && NATURAL_VOICES.some((v) => v.id === id);

export const COOK_VOICE_TITLE = 'Reading voice';
export const COOK_VOICE_NOTE =
  'Cook mode reads steps out loud. A natural voice sounds like a person: the first read of each recipe uses 1 advanced ' +
  "feature use, and the rest of that recipe is free. It needs the internet, and the words are sent to Google to make the sound. When it can't, the phone's own voice reads.";

export type SpeakResult =
  | { readonly kind: 'Audio'; readonly bytes: Uint8Array; readonly counted: boolean }
  /** reason: the server's ('daily', 'global', 'off', 'down', 'balance', 'tooLong', 'voice') or the app's ('offline', 'old', 'signedOut'). */
  | { readonly kind: 'Refused'; readonly reason: string; readonly message: string | null };

/** Worth trying again later in the same session; the rest stop natural reading until Cook mode opens again. */
export const speakPassing = (r: { reason: string }): boolean => r.reason === 'offline' || r.reason === 'tooLong';

export type SpeakCall = (text: string, voice: string, recipeKey: string) => Promise<SpeakResult>;

/** Plays one MP3 file to the end (or until stop). */
export interface AudioOut {
  play(path: string): Promise<void>;
  stop(): Promise<void>;
}

/** The server's text rule (speak.js cleanText): single spaces, trimmed. Same text = same audio. */
export const speakableText = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Pieces of at most max characters, cut at sentence ends where it can (then at spaces). */
export function speakPieces(text: string, max = 800): string[] {
  const t = speakableText(text);
  if (t === '') return [];
  if (t.length <= max) return [t];
  const out: string[] = [];
  let rest = t;
  while (rest.length > max) {
    const head = rest.substring(0, max);
    let cut = -1;
    for (const m of head.matchAll(/[.!?;:]\s/g)) cut = m.index!;
    if (cut < Math.trunc(max / 3)) cut = head.lastIndexOf(' ');
    if (cut < 1) cut = max - 1;
    out.push(rest.substring(0, cut + 1).trim());
    rest = rest.substring(cut + 1).trim();
  }
  if (rest !== '') out.push(rest);
  return out;
}

const utf8 = new TextEncoder();
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The phone's own key for a recipe (what the server sees instead of the recipe id). */
export const recipeKeyOf = (recipeId: string): string => hex(sha256(utf8.encode(`coquina-voice\n${recipeId}`))).substring(0, 32);

const fileKey = (voice: string, text: string): string => hex(sha256(utf8.encode(`${voice}\n${text}`)));

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const h = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(h);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(h);
        reject(e);
      },
    );
  });
}

export class NaturalVoice {
  /** The last reason natural reading stopped for this Cook mode visit, said once on screen. */
  readonly notice = new MutableStateFlow<string | null>(null);
  private stopped = false;
  private gen = 0;

  constructor(
    private readonly call: SpeakCall,
    private readonly audio: AudioOut,
    private readonly files: FilePort,
    /** Where copies are kept; null = none kept (every line asks the server, played from tempDir). */
    private readonly cacheDir: string | null,
    private readonly tempDir: string,
    private readonly timeoutMs = 12000,
  ) {}

  /** Lets natural reading start again (a new Cook mode visit). */
  reset(): void {
    this.stopped = false;
    this.notice.value = null;
  }

  get stoppedForNow(): boolean {
    return this.stopped;
  }

  private cached(voice: string, text: string): string | null {
    return this.cacheDir === null ? null : `${this.cacheDir}/tts_${fileKey(voice, text)}.mp3`;
  }

  /** Reads text in voice. True when it was read naturally to the end (or stopped); false = read it with the phone's voice. */
  async speak(text: string, voice: string, recipeKey: string): Promise<boolean> {
    if (this.stopped || !isNaturalVoice(voice)) return false;
    const gen = ++this.gen;
    const pieces = speakPieces(text);
    if (pieces.length === 0) return true;
    const files: string[] = [];
    for (const piece of pieces) {
      const f = await this.fetch(piece, voice, recipeKey);
      if (gen !== this.gen) return true; // stopped meanwhile
      if (f === null) {
        // Nothing has been said yet when the first piece fails: the phone voice reads it all.
        if (files.length === 0) return false;
        break;
      }
      files.push(f);
    }
    for (const f of files) {
      if (gen !== this.gen) return true;
      try {
        await this.audio.play(f);
      } catch {
        return files[0] !== f;
      }
    }
    return true;
  }

  private async fetch(text: string, voice: string, recipeKey: string): Promise<string | null> {
    const copy = this.cached(voice, text);
    try {
      if (copy !== null && this.files.exists(copy) && (this.files.size?.(copy) ?? this.files.read(copy)?.length ?? 0) > 0) return copy;
    } catch {
      // can't read the copy: ask the server
    }
    let r: SpeakResult;
    try {
      r = await withTimeout(this.call(text, voice, recipeKey), this.timeoutMs);
    } catch {
      r = { kind: 'Refused', reason: 'offline', message: null };
    }
    if (r.kind === 'Audio') {
      if (r.bytes.length === 0) return null;
      const out = copy ?? `${this.tempDir}/coquina_tts_${fileKey(voice, text)}.mp3`;
      try {
        this.files.write(out, r.bytes);
        return out;
      } catch {
        return null;
      }
    }
    if (!speakPassing(r)) {
      this.stopped = true;
      this.notice.value = r.message ?? "Natural voice isn't available right now. The phone's own voice reads instead.";
    }
    return null;
  }

  async stop(): Promise<void> {
    this.gen++;
    try {
      await this.audio.stop();
    } catch {
      // nothing playing
    }
  }

  /** Settings > Delete data on this phone, or a voice change: the copies go. */
  clearCopies(): void {
    if (this.cacheDir === null) return;
    try {
      for (const name of this.files.list(this.cacheDir)) if (name.startsWith('tts_')) this.files.delete(`${this.cacheDir}/${name}`);
    } catch {
      // already gone
    }
  }
}

/** Standard base64 (padding and whitespace ignored) to bytes; throws on anything else. Also the family box photo. */
export function base64Bytes(s: string): Uint8Array {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = s.replace(/[\s=]/g, '');
  if (/[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) throw new Error('not base64');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (i + k < clean.length ? abc.indexOf(clean[i + k]!) : 0));
    const v = (n[0]! << 18) | (n[1]! << 12) | (n[2]! << 6) | n[3]!;
    out[o++] = (v >> 16) & 0xff;
    if (i + 2 < clean.length) out[o++] = (v >> 8) & 0xff;
    if (i + 3 < clean.length) out[o++] = v & 0xff;
  }
  return out.subarray(0, o);
}

/** Maps the callable's answer. invoke throws on transport and server errors, which become a refusal here. */
export function callableSpeak(
  invoke: (name: string, data: Record<string, unknown> | null, timeoutSeconds: number) => Promise<unknown>,
  reasonOf?: (error: unknown) => string,
): SpeakCall {
  return async (text, voice, recipeKey) => {
    let res: unknown;
    try {
      res = await invoke('speak', { text, voice, recipeKey }, 30);
    } catch (e) {
      return { kind: 'Refused', reason: reasonOf?.(e) ?? 'offline', message: null };
    }
    if (typeof res !== 'object' || res === null) return { kind: 'Refused', reason: 'down', message: null };
    const m = res as Record<string, unknown>;
    if (m['ok'] === true && typeof m['audio'] === 'string') {
      try {
        return { kind: 'Audio', bytes: base64Bytes(m['audio']), counted: m['counted'] === true };
      } catch {
        return { kind: 'Refused', reason: 'down', message: null };
      }
    }
    return { kind: 'Refused', reason: typeof m['reason'] === 'string' ? m['reason'] : 'down', message: typeof m['message'] === 'string' ? m['message'] : null };
  };
}

/** Cook mode reads with a natural voice when one is picked (and allowed), the phone's own otherwise. Listening is always the phone's. */
export class NaturalVoiceIO implements VoiceIO {
  constructor(
    private readonly inner: VoiceIO,
    private readonly natural: NaturalVoice,
    /** The picked voice id, read on every line; null = the phone's voice. */
    private readonly voice: () => string | null,
    private readonly recipeKey: string,
  ) {}

  canListen = (): Promise<boolean> => this.inner.canListen();
  canListenOffline = (): Promise<boolean> => this.inner.canListenOffline();
  requestMic = (): Promise<boolean> => this.inner.requestMic();
  listen = (offline: OfflineListen | null = null): Promise<string[]> => this.inner.listen(offline);
  stopListening = (): Promise<void> => this.inner.stopListening();

  async speak(text: string): Promise<void> {
    const v = this.voice();
    let done = false;
    if (v !== null) {
      try {
        done = await this.natural.speak(text, v, this.recipeKey);
      } catch {
        done = false;
      }
    }
    if (!done) await this.inner.speak(text);
  }

  async stopSpeaking(): Promise<void> {
    await this.natural.stop();
    await this.inner.stopSpeaking();
  }
}
