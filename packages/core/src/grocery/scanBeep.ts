// The scanner's "checkout" beep (Todd 2026-12-01: "when you scan a barcode, can you make a 'checkout' beep?"). Made
// here as a tiny WAV (mono, 16-bit PCM): a short sine near a store scanner's pitch with a few milliseconds of fade
// in and out so it doesn't click. Original, generated in code; no sound file ships with the app.

/** A beep as WAV bytes: `ms` long at `hz`, `volume` 0..1. */
export function beepWav(hz = 2800, ms = 120, volume = 0.5, rate = 22050): Uint8Array {
  const n = Math.round((rate * ms) / 1000);
  const fade = Math.max(1, Math.round(rate * 0.005));
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // bytes per second
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  v.setUint32(40, n * 2, true);
  const peak = Math.min(Math.max(volume, 0), 1) * 32767;
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fade, (n - 1 - i) / fade);
    v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * peak * env), true);
  }
  return out;
}
