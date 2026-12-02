// Twins of coquina_flutter test/features/cooking/hands_free_loop_test.dart, voice_pack_test.dart and
// test/services/voice/natural_voice_test.dart (Todd's changes 1.0.22 and 1.0.39).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { HandsFree, handsFreeMessage, type HandsFreeTrouble } from '../../src/cooking/handsFree';
import { callableSpeak, currentVoiceId, isNaturalVoice, LEGACY_NATURAL_VOICES, NATURAL_VOICES, NaturalVoice, NaturalVoiceIO, recipeKeyOf, speakableText, speakPieces, type AudioOut, type SpeakResult } from '../../src/cooking/naturalVoice';
import { FakeVoiceIO, VoiceProblem } from '../../src/cooking/voice';
import type { VoiceCommand } from '../../src/cooking/voiceCommands';
import { VoicePack, voicePackLine, type VoicePackPort, type VoicePackState } from '../../src/cooking/voicePack';
import { nodeFiles } from '../data/nodeFiles';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'hands-free-')).replace(/\\/g, '/');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const until = async (ok: () => boolean, what = 'condition'): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > 5000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

class Run {
  readonly waits: number[] = [];
  readonly commands: VoiceCommand[] = [];
  readonly stopped: HandsFreeTrouble[] = [];
  readonly hands: HandsFree;
  /** A fake clock that moves `tick` ms each time it is read: 2000 = every listen took long enough to be a real one. */
  constructor(v: FakeVoiceIO, pack: { modelDir: string | null } | null = null, tick = 2000) {
    let t = 0;
    this.hands = new HandsFree(
      v,
      pack,
      async (ms) => {
        this.waits.push(ms);
        await Promise.resolve();
      },
      () => (t += tick),
    );
  }
  start() {
    return this.hands.start(async (c) => void this.commands.push(c), (w) => void this.stopped.push(w));
  }
  get backoffs(): number[] {
    return this.waits.filter((d) => d !== HandsFree.AFTER_NOTHING_MS);
  }
}

const listens = (v: FakeVoiceIO): number => v.log.filter((s) => s.startsWith('listen')).length;
const ready = { modelDir: '/pack/model' };

describe('hands-free loop', () => {
  test('keeps listening through timeouts and no-match, then hears a command', async () => {
    const v = new FakeVoiceIO();
    v.heard.push([], [], ['what was that'], ['next step']);
    const r = new Run(v);
    expect(await r.start()).toBeNull();
    await until(() => r.commands.length > 0, 'a command');
    expect(r.commands[0]).toEqual({ kind: 'Next' });
    expect(r.hands.on).toBe(true);
    expect(r.stopped).toEqual([]);
    expect(r.waits.filter((d) => d === HandsFree.AFTER_NOTHING_MS).length).toBe(3);
    await r.hands.stop();
  });

  test('a failing recognizer is retried with a growing pause, and the run carries on', async () => {
    const v = new FakeVoiceIO();
    v.fails.push(new VoiceProblem('speech'), new VoiceProblem('busy'), new VoiceProblem('speech'));
    v.heard.push(['go back']);
    const r = new Run(v);
    await r.start();
    await until(() => r.commands.length > 0, 'a command');
    expect(r.backoffs).toEqual([300, 600, 1200]);
    expect(r.commands[0]).toEqual({ kind: 'Back' });
    v.fails.push(new VoiceProblem('speech'));
    await until(() => r.backoffs.length === 4, 'the next backoff');
    expect(r.backoffs.at(-1)).toBe(300);
    await r.hands.stop();
  });

  test('gives up only after many failures in a row, capped pauses, and says why', async () => {
    const v = new FakeVoiceIO();
    for (let i = 0; i <= HandsFree.MAX_FAILURES; i++) v.fails.push(new VoiceProblem('speech'));
    const r = new Run(v);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['keepsFailing']);
    expect(r.hands.on).toBe(false);
    expect(r.backoffs).toEqual([300, 600, 1200, 2400, 4000, 4000, 4000, 4000]);
    expect(listens(v)).toBe(HandsFree.MAX_FAILURES + 1);
  });

  test('listening pauses while a step is read aloud, and resumes after', async () => {
    const v = new FakeVoiceIO();
    const r = new Run(v);
    await r.start();
    await until(() => listens(v) >= 1, 'listening');
    let release!: () => void;
    v.holdSpeech = new Promise<void>((res) => (release = res));
    const said = r.hands.say('Step 1. Chop the onion.');
    await until(() => v.log.includes('speak'), 'speaking');
    expect(v.log.lastIndexOf('stop')).toBeLessThan(v.log.indexOf('speak'));
    const before = listens(v);
    await new Promise((res) => setTimeout(res, 200));
    expect(listens(v)).toBe(before);
    release();
    await said;
    await until(() => listens(v) > before, 'listening again');
    expect(v.log.indexOf('spoken')).toBeLessThan(v.log.lastIndexOf('listen'));
    expect(r.hands.on).toBe(true);
    await r.hands.stop();
  });

  test('no recognizer: does not start, and stops if it goes away', async () => {
    const off = new Run(new FakeVoiceIO({ listens: false }));
    expect(await off.start()).toBe('noRecognizer');
    const v = new FakeVoiceIO();
    v.fails.push(new VoiceProblem('unavailable'));
    const r = new Run(v);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['noRecognizer']);
    expect(r.backoffs).toEqual([]);
  });

  test('a recognizer that never gets ready counts as none', async () => {
    const v = new FakeVoiceIO();
    v.fails.push(new VoiceProblem('nostart'), new VoiceProblem('nostart'));
    const r = new Run(v);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['noRecognizer']);
    expect(listens(v)).toBe(2);
  });

  test('microphone refused: does not start; taken away: stops', async () => {
    expect(await new Run(new FakeVoiceIO({ mic: false })).start()).toBe('mic');
    const v = new FakeVoiceIO();
    v.fails.push(new VoiceProblem('mic'));
    const r = new Run(v);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['mic']);
  });

  test('no recognizer but the voice pack is in: the offline engine listens for the commands', async () => {
    const v = new FakeVoiceIO({ listens: false, offline: true });
    v.heard.push(['step three']);
    const r = new Run(v, ready);
    expect(await r.start()).toBeNull();
    expect(r.hands.engine).toBe('offline');
    await until(() => r.commands.length > 0, 'a command');
    expect(r.commands[0]).toEqual({ kind: 'GoTo', step: 3 });
    expect(v.log[0]).toBe('listen offline');
    expect(v.lastOffline!.modelDir).toBe('/pack/model');
    expect(v.lastOffline!.phrases).toEqual(expect.arrayContaining(['next step', 'read step two', 'repeat']));
    await r.hands.stop();
  });

  test('a recognizer that never starts gives way to the voice pack', async () => {
    const v = new FakeVoiceIO({ offline: true });
    v.fails.push(new VoiceProblem('nostart'), new VoiceProblem('nostart'));
    v.heard.push(['next']);
    const r = new Run(v, ready);
    await r.start();
    expect(r.hands.engine).toBe('system');
    await until(() => r.commands.length > 0, 'a command');
    expect(r.hands.engine).toBe('offline');
    expect(v.log.slice(0, 2)).toEqual(['listen', 'listen offline']);
    expect(r.stopped).toEqual([]);
    await r.hands.stop();
  });

  test('any recognizer error but the microphone moves to the voice pack at once (as Say it does)', async () => {
    const v = new FakeVoiceIO({ offline: true });
    v.fails.push(new VoiceProblem('speech'));
    v.heard.push(['next step']);
    const r = new Run(v, ready);
    await r.start();
    await until(() => r.commands.length > 0, 'a command');
    expect(r.hands.engine).toBe('offline');
    expect(v.log.slice(0, 2)).toEqual(['listen', 'listen offline']);
    expect(r.backoffs).toEqual([]);
    await r.hands.stop();
  });

  test('an empty answer sooner than a person could speak counts as a broken recognizer: the pack takes over', async () => {
    const v = new FakeVoiceIO({ offline: true });
    v.heard.push([], ['next step']); // the first comes back at once (the fake clock moves 10 ms per read)
    const r = new Run(v, ready, 10);
    await r.start();
    await until(() => r.commands.length > 0, 'a command');
    expect(r.hands.engine).toBe('offline');
    expect(v.log.slice(0, 2)).toEqual(['listen', 'listen offline']);
    expect(r.stopped).toEqual([]);
    await r.hands.stop();
  });

  test('a quick empty answer is not a failure once it took long enough (a real timeout), and the system keeps listening', async () => {
    const v = new FakeVoiceIO({ offline: true });
    v.heard.push([], [], ['next step']);
    const r = new Run(v, ready, 2000);
    await r.start();
    await until(() => r.commands.length > 0, 'a command');
    expect(r.hands.engine).toBe('system');
    expect(v.log.some((l) => l === 'listen offline')).toBe(false);
    await r.hands.stop();
  });

  test('quick empty answers with no pack back off and finally stop with keepsFailing (the pack download is then offered)', async () => {
    const v = new FakeVoiceIO();
    const r = new Run(v, { modelDir: null }, 10);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['keepsFailing']);
    expect(r.backoffs).toEqual([300, 600, 1200, 2400, 4000, 4000, 4000, 4000]);
    expect(r.hands.on).toBe(false);
  });

  test('an unreadable voice pack stops with its own message', async () => {
    const v = new FakeVoiceIO({ listens: false, offline: true });
    v.fails.push(new VoiceProblem('offline'));
    const r = new Run(v, ready);
    await r.start();
    await until(() => r.stopped.length > 0, 'stopped');
    expect(r.stopped).toEqual(['packBroken']);
  });

  test('the voice pack is offered only where it would run and is not in yet', async () => {
    const missing = { modelDir: null };
    expect(await new HandsFree(new FakeVoiceIO({ offline: true }), missing).packOffered()).toBe(true);
    expect(await new HandsFree(new FakeVoiceIO(), missing).packOffered()).toBe(false);
    expect(await new HandsFree(new FakeVoiceIO({ offline: true })).packOffered()).toBe(false);
    expect(await new HandsFree(new FakeVoiceIO({ offline: true }), ready).packOffered()).toBe(false);
  });

  test('the messages say why and how to fix it', () => {
    const none = handsFreeMessage('noRecognizer', { packOffered: true });
    expect(none.title).toBe("Hands-free isn't available on this phone");
    expect(none.body).toContain('no speech recognizer');
    expect(none.body).toContain('Install one');
    expect(none.body).toContain('40 MB');
    expect(none.body).toContain('Wi-Fi recommended');
    expect(none.offerPack).toBe(true);
    expect(handsFreeMessage('noRecognizer', { packOffered: false }).body).not.toContain('voice pack');
    const mic = handsFreeMessage('mic', { packOffered: true });
    expect(mic.title).toContain('needs the microphone');
    expect(mic.body).toContain('Permissions > Microphone');
    expect(mic.offerPack).toBe(false);
    expect(handsFreeMessage('mic', { packOffered: false, iPhone: true }).body).toContain('Speech Recognition');
    expect(handsFreeMessage('keepsFailing', { packOffered: false }).body).toContain('try again');
  });
});

/** A port over node:fs whose "download" writes a folder tree shaped like the Vosk zip and whose unzip moves it. */
function fakePort(f: { real?: boolean; fail?: boolean; asked?: string[] } = {}): VoicePackPort {
  return {
    async download(url, to, progress) {
      f.asked?.push(url);
      writeFileSync(to, 'zip');
      if (f.fail === true) throw Object.assign(new Error('offline'), { code: 'network' });
      progress(2, 4);
      progress(4, 4);
    },
    async unzip(zip, dir) {
      if (!existsSync(zip)) throw new Error('no zip');
      const root = join(dir, 'vosk-model-small-en-us-0.15');
      mkdirSync(join(root, 'conf'), { recursive: true });
      writeFileSync(join(root, 'conf', 'model.conf'), '--min-active=200\n');
      writeFileSync(join(root, 'README'), 'small model\n');
      if (f.real !== false) {
        mkdirSync(join(root, 'am'), { recursive: true });
        writeFileSync(join(root, 'am', 'final.mdl'), 'model');
      }
    },
    deleteTree: (p) => rmSync(p, { recursive: true, force: true }),
  };
}

const files = { ...nodeFiles, rename: (a: string, b: string) => renameSync(a, b) };

describe('voice pack', () => {
  test('download: missing, downloading with progress, setting up, ready; kept on the phone; removable', async () => {
    const dir = `${tmp}/no_backup/voice-pack`;
    const asked: string[] = [];
    const pack = new VoicePack(dir, files, fakePort({ asked }));
    expect(pack.state.value.kind).toBe('Missing');
    expect(pack.modelDir).toBeNull();
    const seen: VoicePackState[] = [];
    pack.state.subscribe((s) => seen.push(s));
    seen.length = 0;
    expect(await pack.download()).toBe(true);
    expect(asked).toEqual(['https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip']);
    expect(seen[0]!.kind).toBe('Downloading');
    const progress = seen.filter((s) => s.kind === 'Downloading');
    expect(progress.length).toBe(3);
    expect(seen.at(-2)!.kind).toBe('Unpacking');
    expect(seen.at(-1)!.kind).toBe('Ready');
    expect(existsSync(`${pack.modelDir}/am/final.mdl`)).toBe(true);
    expect(existsSync(`${dir}/download.zip`)).toBe(false);
    expect(new VoicePack(dir, files, fakePort()).state.value.kind).toBe('Ready');
    await pack.remove();
    expect(pack.state.value.kind).toBe('Missing');
    expect(existsSync(dir)).toBe(false);
  });

  test('two taps download once', async () => {
    const asked: string[] = [];
    const pack = new VoicePack(`${tmp}/vp`, files, fakePort({ asked }));
    expect(await Promise.all([pack.download(), pack.download()])).toEqual([true, true]);
    expect(asked.length).toBe(1);
  });

  test('no connection: failed, says so, nothing half-installed', async () => {
    const dir = `${tmp}/vp`;
    const pack = new VoicePack(dir, files, fakePort({ fail: true }));
    expect(await pack.download()).toBe(false);
    const s = pack.state.value;
    expect(s.kind).toBe('Failed');
    expect(s.kind === 'Failed' && s.message).toContain("Couldn't download");
    expect(pack.modelDir).toBeNull();
    expect(existsSync(`${dir}/download.zip`)).toBe(false);
  });

  test('a zip that is not a voice pack is refused', async () => {
    const pack = new VoicePack(`${tmp}/vp`, files, fakePort({ real: false }));
    expect(await pack.download()).toBe(false);
    expect(pack.state.value.kind).toBe('Failed');
    expect(pack.modelDir).toBeNull();
    expect(readdirSync(`${tmp}/vp`)).toEqual([]);
  });

  test('the folder is no_backup', () => {
    expect(VoicePack.dirIn(`${tmp}/files`)).toBe(`${tmp}/no_backup/voice-pack`);
  });

  test('Settings lines: size and Wi-Fi first, then progress', () => {
    expect(voicePackLine({ kind: 'Missing' })).toContain('40 MB');
    expect(voicePackLine({ kind: 'Missing' })).toContain('Wi-Fi recommended');
    expect(voicePackLine({ kind: 'Downloading', received: 12 * 1024 * 1024, total: 40 * 1024 * 1024 })).toBe('Downloading: 12 of 40 MB.');
    expect(voicePackLine({ kind: 'Ready' })).toContain('On this phone');
  });
});

class Out implements AudioOut {
  readonly played: string[] = [];
  async play(path: string) {
    this.played.push(new TextDecoder().decode(nodeFiles.read(path)!));
  }
  async stop() {}
}

const VOICE = 'en-US-Wavenet-F';
const enc = (s: string) => new TextEncoder().encode(s);
const audio = (s: string): SpeakResult => ({ kind: 'Audio', bytes: enc(s), counted: false });

describe('natural voice', () => {
  test('long text is cut at sentence ends into pieces the server takes', () => {
    const step = Array.from({ length: 40 }, (_, i) => `Stir the pot for a while number ${i}.`).join(' ');
    const pieces = speakPieces(step);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((p) => p.length <= 800)).toBe(true);
    expect(pieces.every((p) => p.endsWith('.'))).toBe(true);
    expect(pieces.join(' ')).toBe(speakableText(step));
    expect(speakPieces('  Boil \n water. ')).toEqual(['Boil water.']);
    expect(speakPieces('   ')).toEqual([]);
  });

  test('a line is fetched once: the second read comes from the copy on the phone', async () => {
    let calls = 0;
    const out = new Out();
    const v = new NaturalVoice(async (t) => (calls++, audio(`mp3:${t}`)), out, nodeFiles, tmp, tmp);
    expect(await v.speak('Boil the water.', VOICE, recipeKeyOf('r1'))).toBe(true);
    expect(await v.speak('Boil   the water. ', VOICE, recipeKeyOf('r1'))).toBe(true);
    expect(calls).toBe(1);
    expect(out.played).toEqual(['mp3:Boil the water.', 'mp3:Boil the water.']);
    v.clearCopies();
    expect(readdirSync(tmp).filter((n) => n.startsWith('tts_'))).toEqual([]);
  });

  test('out of uses: says why once, stops asking, and the phone voice reads', async () => {
    let calls = 0;
    const v = new NaturalVoice(async () => (calls++, { kind: 'Refused', reason: 'balance', message: 'No advanced feature uses left.' }), new Out(), nodeFiles, tmp, tmp);
    expect(await v.speak('One.', VOICE, 'k')).toBe(false);
    expect(v.notice.value).toBe('No advanced feature uses left.');
    expect(await v.speak('Two.', VOICE, 'k')).toBe(false);
    expect(calls).toBe(1);
    v.reset();
    expect(v.stoppedForNow).toBe(false);
  });

  test('a lost connection only skips that line; the next one tries again', async () => {
    let calls = 0;
    const v = new NaturalVoice(async () => {
      calls++;
      if (calls === 1) throw new Error('gone');
      return audio('ok');
    }, new Out(), nodeFiles, tmp, tmp);
    expect(await v.speak('One.', VOICE, 'k')).toBe(false);
    expect(v.notice.value).toBeNull();
    expect(await v.speak('Two.', VOICE, 'k')).toBe(true);
  });

  test('a slow server falls back instead of keeping the cook waiting', async () => {
    const v = new NaturalVoice(() => new Promise((r) => setTimeout(() => r({ kind: 'Refused', reason: 'down', message: null }), 5000)), new Out(), nodeFiles, tmp, tmp, 20);
    expect(await v.speak('One.', VOICE, 'k')).toBe(false);
  });

  test('an unknown voice never goes to the server', async () => {
    const v = new NaturalVoice(async () => {
      throw new Error('asked');
    }, new Out(), nodeFiles, tmp, tmp);
    expect(await v.speak('One.', 'en-US-Studio-O', 'k')).toBe(false);
    expect(isNaturalVoice('en-US-Studio-O')).toBe(false);
  });

  // AI economics review (Todd 2026-12-02): WaveNet voices; a Neural2 voice picked before reads as its WaveNet twin.
  test('natural voices are WaveNet; an old Neural2 pick becomes its twin, same name', () => {
    expect(NATURAL_VOICES.every((v) => /^en-(US|GB)-Wavenet-[A-Z]$/.test(v.id))).toBe(true);
    for (const [old, now] of Object.entries(LEGACY_NATURAL_VOICES)) {
      expect(isNaturalVoice(old)).toBe(false);
      expect(currentVoiceId(old)).toBe(now);
      expect(isNaturalVoice(now)).toBe(true);
      expect(now).toBe(old.replace('Neural2', 'Wavenet'));
    }
    expect(currentVoiceId(null)).toBe(null);
    expect(currentVoiceId('en-US-Studio-O')).toBe('en-US-Studio-O');
  });

  test('Cook mode: the natural voice reads when it can, the phone voice when it can not', async () => {
    const phone = new FakeVoiceIO();
    let refuse = false;
    const out = new Out();
    const natural = new NaturalVoice(async (t) => (refuse ? { kind: 'Refused', reason: 'off', message: 'Off.' } : audio(`n:${t}`)), out, nodeFiles, tmp, tmp);
    let picked: string | null = VOICE;
    const io = new NaturalVoiceIO(phone, natural, () => picked, 'k');
    await io.speak('Step one.');
    expect(out.played).toEqual(['n:Step one.']);
    expect(phone.said).toEqual([]);
    refuse = true;
    await io.speak('Step two.');
    expect(phone.said).toEqual(['Step two.']);
    picked = null;
    await io.speak('Step three.');
    expect(phone.said).toEqual(['Step two.', 'Step three.']);
  });

  test('the callable answer is read: audio, a refusal with its words, a failed call', async () => {
    const ok = callableSpeak(async () => ({ ok: true, audio: Buffer.from([1, 2, 3]).toString('base64'), counted: true }));
    const a = await ok('x', VOICE, 'k');
    expect(a.kind === 'Audio' && [...a.bytes]).toEqual([1, 2, 3]);
    expect(a.kind === 'Audio' && a.counted).toBe(true);
    const no = callableSpeak(async () => ({ ok: false, reason: 'daily', message: 'Enough for today.' }));
    const b = await no('x', VOICE, 'k');
    expect(b).toEqual({ kind: 'Refused', reason: 'daily', message: 'Enough for today.' });
    const gone = callableSpeak(async () => {
      throw new Error('x');
    }, () => 'old');
    expect(await gone('x', VOICE, 'k')).toEqual({ kind: 'Refused', reason: 'old', message: null });
  });

  test('the recipe key is a hash: the recipe id never goes to the server', () => {
    const k = recipeKeyOf('recipe-123');
    expect(k).toMatch(/^[0-9a-f]{32}$/);
    expect(k.includes('123')).toBe(false);
    expect(recipeKeyOf('recipe-123')).toBe(k);
  });
});
