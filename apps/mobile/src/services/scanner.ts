// Helpers for the barcode scanner (GroceryScreens BarcodeScanScreen), Todd's changes 2026-12-01:
// - the names people gave unknown barcodes (files/barcode-names.json), so a code named once is known next time;
// - the "checkout" beep for each accepted scan, played through the CoquinaVoice module's file player. The WAV is
//   made in code (core beepWav) and written once per run to the cache folder: no sound asset, nothing native, so it
//   ships over the air. Fire and forget: a build without the player, a failed write or a failed play is ignored.
// - the scanner's mic (Todd: "tap the microphone button at the start of scanning and be able to say what I want the
//   label to be"): one free-form utterance for the next item's name (or the one waiting for a name), with the same
//   engine choice as Cook mode's hands-free (the phone's recognizer, else the downloaded offline voice pack). On the
//   phone; not an advanced feature, nothing sent to Coquina.
import { BarcodeNames, VoiceProblem, beepWav, sayNext, sayStart, type SayAttempt, type SayEngine, type SayPhone, type SayTrouble } from '@coquina/core';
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

/** Whether the mic can listen here: ready, only after the offline voice pack is downloaded, or not at all. */
export type SayReady = 'ready' | 'pack' | 'none';

async function offlineModel(): Promise<string | null> {
  const dir = voicePack()?.modelDir ?? null;
  return dir !== null && (await phoneVoice.canListenOffline()) ? dir : null;
}

// Todd (2026-12-01, a Pixel on GrapheneOS): "i'm getting the beep and see the 'say it' button, but it isn't working".
// Once the phone's recognizer has failed (or answered empty before anyone could speak), it is not tried again this run:
// the mic goes to the offline voice pack, or offers its download (core sayStart / sayNext).
let systemBroken = false;

async function phone(): Promise<SayPhone> {
  const pack = voicePack();
  const packReady = (await offlineModel()) !== null;
  const canRunPack = await phoneVoice.canListenOffline();
  return {
    systemAvailable: systemBroken ? false : await phoneVoice.canListen(),
    systemBroken,
    packReady,
    packDownloadable: pack !== null && pack.modelDir === null && canRunPack,
  };
}

export async function sayReady(): Promise<SayReady> {
  try {
    const start = sayStart(await phone());
    return start === 'offerPack' ? 'pack' : start === 'none' ? 'none' : 'ready';
  } catch {
    return 'none';
  }
}

/** What the mic got: names heard, the pack download to offer (the phone's speech service didn't respond), or a trouble. */
export type SayResult = { readonly heard: readonly string[] } | { readonly offerPack: true } | { readonly trouble: SayTrouble };

async function listenOnce(engine: SayEngine): Promise<SayAttempt> {
  const started = Date.now();
  try {
    const model = engine === 'offline' ? await offlineModel() : null;
    if (engine === 'offline' && model === null) return { error: 'offline' };
    const heard = await dictate(model);
    return { heard, ms: Date.now() - started };
  } catch (e) {
    return { error: e instanceof VoiceProblem ? e.code : 'speech' };
  }
}

/** Listens once for a name: the phone's recognizer, else (or when it fails) the offline voice pack. */
export async function listenForName(): Promise<SayResult> {
  const p = await phone();
  const start = sayStart(p);
  if (start === 'offerPack') return { offerPack: true };
  if (start === 'none') return { trouble: 'noRecognizer' };
  if (!(await phoneVoice.requestMic())) return { trouble: 'mic' };
  // The checkout beep and the recognizer share the audio session on the iPhone: no beep left playing while it listens.
  try {
    await audioOut?.stop();
  } catch {
    // nothing playing
  }
  let engine: SayEngine = start;
  for (let tries = 0; tries < 2; tries++) {
    const attempt = await listenOnce(engine);
    const next = sayNext(engine, attempt, p);
    if (engine === 'system' && (next.next === 'offline' || next.next === 'offerPack' || (next.next === 'trouble' && next.trouble === 'systemFailed'))) systemBroken = true;
    if (next.next === 'heard') return { heard: next.heard };
    if (next.next === 'offerPack') return { offerPack: true };
    if (next.next === 'trouble') return { trouble: next.trouble };
    engine = 'offline'; // the phone's recognizer failed; the pack is downloaded: once more with it
  }
  return { trouble: 'offlineFailed' };
}

export const stopListeningForName = (): Promise<void> => phoneVoice.stopListening();
