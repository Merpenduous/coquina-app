// The phone's voice pack (Flutter main.dart voicePackProvider: Android only, in <no_backup>/voice-pack) and the
// Cook-mode voice output (the phone's voice, or a natural one through Cloud.naturalVoice).
import { VoicePack } from '@coquina/core';
import { voicePackPort } from '../../modules/coquina-voice';
import { expoFiles } from '../data/expoFiles';
import { phonePaths } from '../data/phonePaths';

let pack: VoicePack | null | undefined;

/** The voice pack, or null where there is no offline engine (iPhone, a build without the module). */
export function voicePack(): VoicePack | null {
  if (pack !== undefined) return pack;
  try {
    pack = voicePackPort === null ? null : new VoicePack(VoicePack.dirIn(phonePaths().filesDir), expoFiles, voicePackPort);
  } catch {
    pack = null;
  }
  return pack;
}
