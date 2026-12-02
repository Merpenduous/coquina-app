// Todd (2026-12-01, a Pixel on GrapheneOS): "i'm getting the beep and see the 'say it' button, but it isn't working".
import { describe, expect, test } from 'vitest';
import { SAY_QUICK_MS, ScanWords, sayNext, sayStart, systemFailed, type SayPhone } from '../../src/grocery/barcode';
import { VoicePack } from '../../src/cooking/voicePack';

const phone = (p: Partial<SayPhone> = {}): SayPhone => ({ systemAvailable: true, systemBroken: false, packReady: false, packDownloadable: true, ...p });

describe('Say it: which engine', () => {
  test('the phone recognizer first; once it failed this run, the pack or its download', () => {
    expect(sayStart(phone())).toBe('system');
    expect(sayStart(phone({ systemBroken: true }))).toBe('offerPack');
    expect(sayStart(phone({ systemBroken: true, packReady: true }))).toBe('offline');
    expect(sayStart(phone({ systemAvailable: false, packReady: true }))).toBe('offline');
    expect(sayStart(phone({ systemAvailable: false }))).toBe('offerPack');
    expect(sayStart(phone({ systemAvailable: false, packDownloadable: false }))).toBe('none');
  });

  test('any recognizer failure but the mic, or an empty answer too soon, counts as the recognizer not working', () => {
    for (const error of ['unavailable', 'nostart', 'busy', 'network', 'speech', 'failed']) expect(systemFailed({ error })).toBe(true);
    expect(systemFailed({ error: 'mic' })).toBe(false);
    expect(systemFailed({ heard: [], ms: 200 })).toBe(true);
    expect(systemFailed({ heard: [], ms: SAY_QUICK_MS + 2000 })).toBe(false);
    expect(systemFailed({ heard: ['black beans'], ms: 100 })).toBe(false);
  });
});

describe('Say it: after a listen', () => {
  const ready = { packReady: true, packDownloadable: false };
  const none = { packReady: false, packDownloadable: true };
  const cannot = { packReady: false, packDownloadable: false };

  test('heard is heard, on either engine', () => {
    expect(sayNext('system', { heard: ['black beans'], ms: 2500 }, none)).toEqual({ next: 'heard', heard: ['black beans'] });
    expect(sayNext('offline', { heard: ['cumin'], ms: 2500 }, ready)).toEqual({ next: 'heard', heard: ['cumin'] });
  });

  test('the recognizer failing goes to the downloaded pack, else offers it, else says so', () => {
    expect(sayNext('system', { error: 'nostart' }, ready)).toEqual({ next: 'offline' });
    expect(sayNext('system', { heard: [], ms: 300 }, ready)).toEqual({ next: 'offline' });
    expect(sayNext('system', { error: 'network' }, none)).toEqual({ next: 'offerPack' });
    expect(sayNext('system', { error: 'busy' }, cannot)).toEqual({ next: 'trouble', trouble: 'systemFailed' });
  });

  test('the mic refused is the mic; a real listen with nothing said is "didn\'t catch that"', () => {
    expect(sayNext('system', { error: 'mic' }, ready)).toEqual({ next: 'trouble', trouble: 'mic' });
    expect(sayNext('offline', { error: 'mic' }, ready)).toEqual({ next: 'trouble', trouble: 'mic' });
    expect(sayNext('system', { heard: [], ms: 5000 }, ready)).toEqual({ next: 'trouble', trouble: 'nothingHeard' });
    expect(sayNext('offline', { heard: [], ms: 100 }, ready)).toEqual({ next: 'trouble', trouble: 'nothingHeard' });
  });

  test('the pack failing says which step failed', () => {
    expect(sayNext('offline', { error: 'offline' }, ready)).toEqual({ next: 'trouble', trouble: 'packBroken' });
    expect(sayNext('offline', { error: 'nostart' }, ready)).toEqual({ next: 'trouble', trouble: 'offlineFailed' });
  });

  test('the download offer says the speech service did not respond, and its size', () => {
    expect(ScanWords.speechServiceFailed).toContain(VoicePack.SIZE_LABEL);
    expect(ScanWords.speechServiceFailed).not.toMatch(/nostart|unavailable|error/i);
  });
});

describe('Read the label', () => {
  test('one base64 JPEG in Snap\'s image shape, under the Snap switch', async () => {
    const { LabelRead } = await import('../../src/grocery/barcode');
    const { AdvancedFeatures } = await import('../../src/cloud/advancedFeature');
    const { FunctionsAiGateway } = await import('../../src/ai/functionsAiGateway');
    expect(JSON.parse(LabelRead.payload('QUJD'))).toEqual({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] });
    // Todd 2026-12-02 ("build caches"): the scanned barcode goes along for the server's product cache; not a product code: left out
    expect(JSON.parse(LabelRead.payload('QUJD', ' 036000291452 '))).toEqual({ barcode: '036000291452', images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] });
    expect(JSON.parse(LabelRead.payload('QUJD', 'abc123'))).toEqual({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] });
    expect(JSON.parse(LabelRead.payload('QUJD', null))).toEqual({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] });
    expect(AdvancedFeatures.of('LABEL')).toBe('snap');
    expect(FunctionsAiGateway.serverKind('LABEL')).toBe('label');
  });

  test('the answer becomes a name for the box, or "" when it is not one', async () => {
    const { LabelRead } = await import('../../src/grocery/barcode');
    expect(LabelRead.name("  Bush's Best Black Beans \n")).toBe("Bush's Best Black Beans");
    expect(LabelRead.name('"Ground Cumin."')).toBe('Ground Cumin');
    expect(LabelRead.name('')).toBe('');
    expect(LabelRead.name('041196010015', '041196010015')).toBe('');
    const fifty = 'Pepperidge Farm Goldfish Cheddar Baked Snack Cracke'.slice(0, 50);
    expect(LabelRead.name(fifty)).toBe(fifty); // up to 50 kept whole
    expect(LabelRead.name('Pepperidge Farm Goldfish Cheddar Baked Snack Crackers Family Size')).toBe('Pepperidge Farm Goldfish Cheddar Baked Snack'); // cut at a word
  });
});
