// The minimum-version gate (2026-12-02, Todd: "only the real app can call the AI"). The server says which builds are
// too old, with no deploy: Firestore doc config/app, readable by anyone (Merpenduous/coquina firestore.rules) and
// edited by Todd in the Firebase console:
//
//   minBuild        {android: 1012, ios: 1012}   below this the app shows a screen that blocks until it is updated
//   recommendBuild  {android: 1013, ios: 1013}   below this, a "new version is ready" card that can be closed
//   minWeb          202612021530                 the website's build stamp (yyyymmddHHMM, UTC) below which a page
//   recommendWeb    202612021530                 must reload / is asked to reload (the website's Account page shows it)
//   message         "This one fixes sign-in."    optional: shown above the usual words on both (300 characters at most)
//
// Every field is optional; a missing or bad one asks nothing. A doc that cannot be read (offline, no doc yet, rules not
// deployed) asks nothing either: the gate fails open. Nothing on the phone is ever deleted by it.
//
// Callables also carry the build: every request's data gets `_client: {build, platform}` (withClient), which the
// server takes off before the function sees the data (functions/lib/appVersion.js) and logs with the App Check marker.
// A callable refused because the build is too old answers failed-precondition with details {reason: 'updateRequired'}
// (isUpdateRequired), and the app then shows the blocking screen.

export type UpdatePlatform = 'android' | 'ios' | 'web';
export type UpdateNeed = 'none' | 'recommended' | 'required';

export interface AppVersionConfig {
  readonly minBuild: { readonly android: number | null; readonly ios: number | null };
  readonly recommendBuild: { readonly android: number | null; readonly ios: number | null };
  readonly minWeb: number | null;
  readonly recommendWeb: number | null;
  readonly message: string | null;
}

/** The data field callables carry the build in. */
export interface ClientInfo {
  readonly build: number;
  readonly platform: UpdatePlatform;
}

const NONE: AppVersionConfig = Object.freeze({
  minBuild: Object.freeze({ android: null, ios: null }),
  recommendBuild: Object.freeze({ android: null, ios: null }),
  minWeb: null,
  recommendWeb: null,
  message: null,
});

/** A whole, positive build number, or null. */
function buildOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

function perPlatform(v: unknown): { android: number | null; ios: number | null } {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { android: null, ios: null };
  const o = v as Record<string, unknown>;
  return { android: buildOf(o['android']), ios: buildOf(o['ios']) };
}

export const AppUpdate = {
  /** The Firestore doc the app and the website read. */
  DOC_PATH: 'config/app',
  /** Looked at on launch, then at most this often when the app comes back to the front. */
  CHECK_EVERY_MS: 60 * 60 * 1000,
  MESSAGE_MAX: 300,
  /** The store listings (Android package and App Store app id of the store app). */
  PLAY_URL: 'https://play.google.com/store/apps/details?id=digital.bluegrass.coquina',
  APP_STORE_URL: 'https://apps.apple.com/app/id6839231428',
  /** What a too-old callable request is refused with (functions/lib/appVersion.js). */
  REFUSED_CODE: 'failed-precondition',
  REFUSED_REASON: 'updateRequired',
  NONE,

  /** The settings a config/app doc's data gives. Anything missing or malformed asks nothing. */
  parse(data: unknown): AppVersionConfig {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return NONE;
    const d = data as Record<string, unknown>;
    const raw = typeof d['message'] === 'string' ? d['message'].trim() : '';
    return {
      minBuild: perPlatform(d['minBuild']),
      recommendBuild: perPlatform(d['recommendBuild']),
      minWeb: buildOf(d['minWeb']),
      recommendWeb: buildOf(d['recommendWeb']),
      message: raw === '' ? null : raw.slice(0, 300),
    };
  },

  /** What [build] on [platform] should be asked. An unknown build (null) is never asked anything. */
  need(cfg: AppVersionConfig, platform: UpdatePlatform, build: number | null): UpdateNeed {
    if (build === null) return 'none';
    const min = platform === 'web' ? cfg.minWeb : cfg.minBuild[platform];
    const rec = platform === 'web' ? cfg.recommendWeb : cfg.recommendBuild[platform];
    if (min !== null && build < min) return 'required';
    if (rec !== null && build < rec) return 'recommended';
    return 'none';
  },

  storeUrl(platform: 'android' | 'ios'): string {
    return platform === 'ios' ? AppUpdate.APP_STORE_URL : AppUpdate.PLAY_URL;
  },

  /** [data] with the build added, for a callable. A plain object gets `_client` beside its fields; no data (null /
   * undefined) becomes `{_client}` (every callable reads `request.data || {}`, and the server takes `_client` off
   * again); anything else (a list, a string) is sent as it is. */
  withClient(data: unknown, client: ClientInfo | null): unknown {
    if (client === null) return data;
    if (data === null || data === undefined) return { _client: { build: client.build, platform: client.platform } };
    if (typeof data !== 'object' || Array.isArray(data)) return data;
    return { ...(data as Record<string, unknown>), _client: { build: client.build, platform: client.platform } };
  },

  /** Is [e] (a callable's error: {code, details}) the server's "this build is too old"? */
  isUpdateRequired(e: unknown): boolean {
    if (e === null || typeof e !== 'object') return false;
    const err = e as { code?: unknown; details?: unknown };
    const code = typeof err.code === 'string' ? err.code.replace(/^functions\//, '') : '';
    if (code !== AppUpdate.REFUSED_CODE) return false;
    const details = err.details;
    return details !== null && typeof details === 'object' && (details as Record<string, unknown>)['reason'] === AppUpdate.REFUSED_REASON;
  },
};

/** The words, the same on the phone and the website (the website says Reload where the phone says Update). */
export const AppUpdateWords = {
  readyTitle: 'A new version of Coquina is ready',
  readyBody: (store: string): string => `Update from ${store} to get the newest features and fixes.`,
  requiredTitle: 'Time to update Coquina',
  requiredBody: (store: string): string =>
    `This version of Coquina is too old to keep using. Update from ${store} to carry on. Your recipes and everything else on this phone are kept.`,
  update: 'Update',
  later: 'Not now',
  /** The store's name, by platform. */
  storeName: (platform: 'android' | 'ios'): string => (platform === 'ios' ? 'the App Store' : 'Google Play'),
  // The website: a reload brings the newest site.
  webReadyBody: 'Reload the page to get the newest features and fixes.',
  webRequiredBody: 'This version of the Coquina website is too old to keep using. Reload the page to carry on. Everything you have saved is kept.',
  reload: 'Reload',
} as const;
