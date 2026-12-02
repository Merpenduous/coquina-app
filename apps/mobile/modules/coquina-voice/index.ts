// The app side of the local CoquinaVoice module (android CoquinaVoiceModule.kt, ios CoquinaVoiceModule.swift): a
// VoiceIO, a VoicePackPort and an AudioOut for packages/core cooking/handsFree.ts, voicePack.ts and naturalVoice.ts.
// Optional on purpose: on web or a build without it, hands-free says this phone can't listen (NoVoice), as Flutter did
// with no native half.
import { NoVoice, VoiceProblem, type AudioOut, type OfflineListen, type VoiceIO, type VoicePackPort } from '@coquina/core';
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

interface NativeVoice {
  available(): { listen: boolean; speak: boolean; offline: boolean };
  requestMic(): Promise<boolean>;
  listen(engine: string | null, model: string | null, grammar: string | null): Promise<string[]>;
  stopListening(): Promise<void>;
  speak(text: string): Promise<void>;
  stopSpeaking(): Promise<void>;
  packDownload(url: string, to: string): Promise<void>;
  packUnzip(zip: string, dir: string): Promise<void>;
  deleteTree(path: string): void;
  play(path: string): Promise<void>;
  stopPlaying(): Promise<void>;
  // Only in native builds from the own-beep easter egg on (Todd 2026-12-01); older store builds lack them.
  record?(path: string, maxMs: number): Promise<number>;
  stopRecording?(): Promise<void>;
  addListener(event: 'onPackProgress', listener: (e: { received: number; total: number | null }) => void): EventSubscription;
}

const native = requireOptionalNativeModule<NativeVoice>('CoquinaVoice');

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown }).code;
  return typeof c === 'string' && c !== '' ? c.replace(/^ERR_/, '') : 'speech';
};

function available(): { listen: boolean; speak: boolean; offline: boolean } | null {
  try {
    return native?.available() ?? null;
  } catch {
    return null;
  }
}

/** The phone's recognizer and voice (Flutter ChannelVoiceIO). */
export const phoneVoice: VoiceIO =
  native === null
    ? NoVoice
    : {
        canListen: async () => available()?.listen === true,
        canListenOffline: async () => available()?.offline === true,
        requestMic: async () => {
          try {
            return await native.requestMic();
          } catch {
            return false;
          }
        },
        async listen(offline: OfflineListen | null = null) {
          try {
            const got =
              offline === null
                ? await native.listen(null, null, null)
                : // Vosk's grammar: the phrases, plus "[unk]" so anything else is heard as nothing.
                  await native.listen('offline', offline.modelDir, JSON.stringify([...offline.phrases, '[unk]']));
            return got.filter((s): s is string => typeof s === 'string');
          } catch (e) {
            throw new VoiceProblem(codeOf(e));
          }
        },
        stopListening: async () => {
          try {
            await native.stopListening();
          } catch {
            // nothing to stop
          }
        },
        speak: async (text) => {
          try {
            await native.speak(text);
          } catch {
            // can't say it: the step is on screen anyway
          }
        },
        stopSpeaking: async () => {
          try {
            await native.stopSpeaking();
          } catch {
            // nothing to stop
          }
        },
      };

/** The voice pack's download and unzip (Android only), or null where there is no offline engine. */
export const voicePackPort: VoicePackPort | null =
  native === null || available()?.offline !== true
    ? null
    : {
        async download(url, to, progress) {
          const sub = native.addListener('onPackProgress', (e) => progress(e.received, e.total ?? null));
          try {
            await native.packDownload(url, to);
          } finally {
            sub.remove();
          }
        },
        unzip: (zip, dir) => native.packUnzip(zip, dir),
        deleteTree: (path) => {
          try {
            native.deleteTree(path);
          } catch {
            // the next try clears it
          }
        },
      };

/** Plays one natural-voice MP3 (Flutter JustAudioOut). */
export const audioOut: AudioOut | null =
  native === null
    ? null
    : {
        play: (path) => native.play(path),
        stop: () => native.stopPlaying(),
      };

/**
 * Free-form dictation, one utterance (the scanner's "Say it", Todd 2026-12-01): guesses best first, [] when nothing was
 * understood. modelDir: the offline voice pack with no grammar (anything it knows), or null for the phone's recognizer.
 * Throws VoiceProblem (mic, unavailable, nostart, busy, speech, offline) like phoneVoice.listen.
 */
export async function dictate(modelDir: string | null): Promise<string[]> {
  if (native === null) throw new VoiceProblem('unavailable');
  try {
    const got = modelDir === null ? await native.listen(null, null, null) : await native.listen('offline', modelDir, null);
    return got.filter((s): s is string => typeof s === 'string');
  } catch (e) {
    throw new VoiceProblem(codeOf(e));
  }
}

/**
 * Whether this build's native half can record (the scanner's own-beep easter egg, Todd 2026-12-01: "as an easter egg,
 * long press 'Beep on scan' lets you record your voice for a beep"). False on web and on store builds from before it,
 * which still get this JavaScript over the air: there the easter egg simply doesn't appear.
 */
export const canRecord: boolean = native !== null && typeof native.record === 'function' && typeof native.stopRecording === 'function';

/**
 * Records the mic to path (AAC in .m4a) for at most maxMs and resolves with the ms recorded, at maxMs or on
 * stopRecording. Asks for the mic itself. Throws VoiceProblem: "mic" (refused), "unavailable", or "record".
 */
export async function recordClip(path: string, maxMs: number): Promise<number> {
  if (native === null || !canRecord || native.record === undefined) throw new VoiceProblem('unavailable');
  try {
    const ms = await native.record(path, maxMs);
    return typeof ms === 'number' ? ms : 0;
  } catch (e) {
    throw new VoiceProblem(codeOf(e));
  }
}

export async function stopRecordingClip(): Promise<void> {
  try {
    await native?.stopRecording?.();
  } catch {
    // nothing recording
  }
}
