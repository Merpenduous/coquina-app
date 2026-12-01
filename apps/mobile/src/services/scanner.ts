// Helpers for the barcode scanner (GroceryScreens BarcodeScanScreen), Todd's changes 2026-12-01:
// - the names people gave unknown barcodes (files/barcode-names.json), so a code named once is known next time;
// - the "checkout" beep for each accepted scan, played through the CoquinaVoice module's file player. The WAV is
//   made in code (core beepWav) and written once per run to the cache folder: no sound asset, nothing native, so it
//   ships over the air. Fire and forget: a build without the player, a failed write or a failed play is ignored.
// - "Say it" (Todd: "add say it"): one free-form utterance for an unknown item's name, with the same engine choice as
//   Cook mode's hands-free (the phone's recognizer, else the downloaded offline voice pack). On the phone; not an
//   advanced feature, nothing sent to Coquina.
import { BarcodeNames, VoiceProblem, beepWav } from '@coquina/core';
import { audioOut, dictate, phoneVoice } from '../../modules/coquina-voice';
import { voicePack } from './voice';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';

let names: BarcodeNames | null = null;

export function barcodeNames(): BarcodeNames {
  if (names === null) {
    try {
      names = new BarcodeNames(expoFiles, BarcodeNames.pathIn(phonePaths().filesDir));
    } catch {
      names = new BarcodeNames(); // no files folder: memory only
    }
  }
  return names;
}

let beepPath: string | null | undefined; // undefined: not made yet; null: can't

function beepFile(): string | null {
  if (beepPath !== undefined) return beepPath;
  try {
    const path = `${phonePaths().cacheDir}/scan-beep.wav`;
    expoFiles.write(path, beepWav());
    beepPath = path;
  } catch {
    beepPath = null;
  }
  return beepPath;
}

/** One short beep; never throws and never waits. */
export function playScanBeep(): void {
  try {
    if (audioOut === null) return;
    const path = beepFile();
    if (path === null) return;
    audioOut.play(path).catch(() => {});
  } catch {
    // no sound this time
  }
}

/** Whether "Say it" can listen here: ready, only after the offline voice pack is downloaded, or not at all. */
export type SayReady = 'ready' | 'pack' | 'none';

async function offlineModel(): Promise<string | null> {
  const dir = voicePack()?.modelDir ?? null;
  return dir !== null && (await phoneVoice.canListenOffline()) ? dir : null;
}

export async function sayReady(): Promise<SayReady> {
  try {
    if ((await phoneVoice.canListen()) || (await offlineModel()) !== null) return 'ready';
    const pack = voicePack();
    return pack !== null && pack.modelDir === null && (await phoneVoice.canListenOffline()) ? 'pack' : 'none';
  } catch {
    return 'none';
  }
}

export type SayResult = { readonly heard: readonly string[] } | { readonly trouble: 'noRecognizer' | 'mic' | 'packBroken' | 'failed' };

/** Listens once for a name, as Cook mode picks the engine (falls back to the voice pack when the recognizer is gone). */
export async function listenForName(): Promise<SayResult> {
  const system = await phoneVoice.canListen();
  let model = system ? null : await offlineModel();
  if (!system && model === null) return { trouble: 'noRecognizer' };
  if (!(await phoneVoice.requestMic())) return { trouble: 'mic' };
  // The checkout beep and the recognizer share the audio session on the iPhone: no beep left playing while it listens.
  try {
    await audioOut?.stop();
  } catch {
    // nothing playing
  }
  for (let tries = 0; tries < 2; tries++) {
    try {
      return { heard: await dictate(model) };
    } catch (e) {
      const code = e instanceof VoiceProblem ? e.code : 'speech';
      if (code === 'mic') return { trouble: 'mic' };
      if (code === 'offline') return { trouble: 'packBroken' };
      if (code === 'unavailable' && model === null) {
        model = await offlineModel();
        if (model !== null) continue;
        return { trouble: 'noRecognizer' };
      }
      return { trouble: 'failed' };
    }
  }
  return { trouble: 'failed' };
}

export const stopListeningForName = (): Promise<void> => phoneVoice.stopListening();
