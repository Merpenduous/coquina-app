// Port of coquina_flutter lib/features/cooking/voice.dart (Todd's changes 1.0.6 and 1.0.22): hands-free Cook mode's
// voice. The phone's own speech recognizer (on the device) and text-to-speech, through the app's own native module
// (apps/mobile/modules/coquina-voice, a port of Flutter's VoiceChannel.kt and CoquinaVoice). What is heard becomes a
// command in cooking/voiceCommands.ts. Android can also listen with the offline engine (Vosk) and its voice pack.

/** Why voice stopped: "mic", "unavailable", "speech", "nostart", "busy", "offline". */
export class VoiceProblem extends Error {
  constructor(readonly code: string) {
    super(`VoiceProblem(${code})`);
    this.name = 'VoiceProblem';
  }
}

/** One listen with the offline engine: the voice pack's folder and the phrases it may hear. */
export interface OfflineListen {
  readonly modelDir: string;
  readonly phrases: readonly string[];
}

export interface VoiceIO {
  /** Whether this phone can listen at all. */
  canListen(): Promise<boolean>;
  /** Whether this phone can run the offline engine (Android builds have it; iPhone does not). */
  canListenOffline(): Promise<boolean>;
  /** The microphone (and, on iPhone, speech recognition) permission. True = allowed. */
  requestMic(): Promise<boolean>;
  /** One utterance: the guesses, best first; [] when nothing was understood. Throws VoiceProblem. */
  listen(offline?: OfflineListen | null): Promise<string[]>;
  stopListening(): Promise<void>;
  /** Resolves when it has been said (or stopped). */
  speak(text: string): Promise<void>;
  stopSpeaking(): Promise<void>;
}

/** Tests and phones without the native half: can't listen. */
export const NoVoice: VoiceIO = {
  canListen: async () => false,
  canListenOffline: async () => false,
  requestMic: async () => false,
  listen: async () => {
    throw new VoiceProblem('unavailable');
  },
  stopListening: async () => {},
  speak: async () => {},
  stopSpeaking: async () => {},
};

/**
 * A scripted voice for tests: heard is answered one utterance per listen, then it waits until stopped (or 50 ms).
 * fails are thrown first; log records "listen", "listen offline", "stop", "speak", "spoken"; holdSpeech keeps speak
 * going until it resolves.
 */
export class FakeVoiceIO implements VoiceIO {
  readonly heard: string[][] = [];
  readonly fails: VoiceProblem[] = [];
  readonly said: string[] = [];
  readonly log: string[] = [];
  lastOffline: OfflineListen | null = null;
  holdSpeech: Promise<void> | null = null;
  stops = 0;
  private waiting: (() => void) | null = null;

  constructor(private readonly f: { listens?: boolean; mic?: boolean; offline?: boolean } = {}) {}

  async canListen(): Promise<boolean> {
    return this.f.listens ?? true;
  }
  async canListenOffline(): Promise<boolean> {
    return this.f.offline ?? false;
  }
  async requestMic(): Promise<boolean> {
    return this.f.mic ?? true;
  }

  async listen(offline: OfflineListen | null = null): Promise<string[]> {
    this.log.push(offline === null ? 'listen' : 'listen offline');
    if (offline !== null) this.lastOffline = offline;
    if (this.fails.length > 0) throw this.fails.shift()!;
    if (this.heard.length > 0) return this.heard.shift()!;
    await new Promise<void>((resolve) => {
      this.waiting = resolve;
      setTimeout(resolve, 50);
    });
    this.waiting = null;
    return [];
  }

  async stopListening(): Promise<void> {
    this.stops++;
    this.log.push('stop');
    const w = this.waiting;
    if (w !== null) w();
  }

  async speak(text: string): Promise<void> {
    this.log.push('speak');
    this.said.push(text);
    if (this.holdSpeech !== null) await this.holdSpeech;
    this.log.push('spoken');
  }

  async stopSpeaking(): Promise<void> {}
}
