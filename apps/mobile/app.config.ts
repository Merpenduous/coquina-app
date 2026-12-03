// Coquina (Expo). Ships as an UPDATE to the Flutter app on the same listings, so the ids below must never change:
// Android package / iOS bundle digital.bluegrass.coquina, development builds digital.bluegrass.coquina.dev (the same
// suffix the Flutter and Kotlin debug builds used, already registered in Firebase recipe-14bb2).
//
// Version: Expo starts at 2.0.0 (1000) so it is always newer than Flutter, which is at 1.0.44 (144) and still shipping.
// The config runs in Node (no @types/node in this app, so typed by hand).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { existsSync, readFileSync } = require('fs') as { existsSync(p: string): boolean; readFileSync(p: string, enc: 'utf8'): string };
import type { ConfigContext, ExpoConfig } from 'expo/config';

/** The Flutter iPhone app's own Info.plist entries for "Open in" (recipe exports and other apps' formats), copied
 * verbatim into ios-document-types.json: CFBundleDocumentTypes, UTImportedTypeDeclarations,
 * LSSupportsOpeningDocumentsInPlace (NO: iOS copies the document into Documents/Inbox) and ITSAppUsesNonExemptEncryption. */
const IOS_DOCUMENT_TYPES = JSON.parse(readFileSync('./ios-document-types.json', 'utf8')) as Record<string, unknown>;
/** The Share Extension (targets/share) and the app share this App Group, as in the Flutter app's entitlements. */
const APP_GROUP = 'group.digital.bluegrass.coquina';
// The one microphone text (iOS NSMicrophoneUsageDescription, also given to expo-camera and expo-image-picker so they
// don't overwrite it): hands-free Cook mode, saying a scanned item's name, and recording your own scan beep.
const HANDS_FREE_MIC = "Coquina uses the microphone only for hands-free Cook mode, for saying a pantry item's name when you scan it, and for recording your own scan beep.";
const VERSION = '2.0.0';
const BUILD = 1014;

// APP_ENV=staging -> the STAGING app (2026-12-02; Merpenduous/coquina docs/STAGING.md): its own id
// digital.bluegrass.coquina.staging (installs beside the store and .dev apps), the staging Firebase project's config
// files, the "staging" update channel and no packs on sale. Unset (the default) is production, and then this file gives
// exactly the config it gave before, so store builds keep the same runtime fingerprint.
const isStaging = process.env.APP_ENV === 'staging';
// APP_VARIANT=development -> the .dev app (installs beside the store app, never replaces it).
const isDev = !isStaging && process.env.APP_VARIANT === 'development';
const id = isStaging ? 'digital.bluegrass.coquina.staging' : isDev ? 'digital.bluegrass.coquina.dev' : 'digital.bluegrass.coquina';

// Staging reads its own files (EAS file variables GOOGLE_SERVICES_JSON_STAGING / GOOGLE_SERVICES_PLIST_STAGING), never
// the production ones.
const googleServicesJson = isStaging
  ? process.env.GOOGLE_SERVICES_JSON_STAGING ?? './google-services.staging.json'
  : process.env.GOOGLE_SERVICES_JSON ?? './google-services.json';

/** The OAuth web client (client_type 3) Google sign-in asks for an id token for, as Kotlin's BuildConfig.WEB_CLIENT_ID
 * and Flutter's firebase config did. Not a secret (it is in google-services.json); empty = sign-in "being set up". */
function webClientId(): string {
  try {
    if (!existsSync(googleServicesJson)) return process.env.WEB_CLIENT_ID ?? '';
    const json = JSON.parse(readFileSync(googleServicesJson, 'utf8')) as { client?: { oauth_client?: { client_id: string; client_type: number }[] }[] };
    for (const c of json.client ?? []) for (const o of c.oauth_client ?? []) if (o.client_type === 3) return o.client_id;
  } catch {
    // fall through
  }
  return process.env.WEB_CLIENT_ID ?? '';
}

const googleServicesPlist = isStaging
  ? process.env.GOOGLE_SERVICES_PLIST_STAGING ?? './GoogleService-Info.staging.plist'
  : process.env.GOOGLE_SERVICES_PLIST ?? './GoogleService-Info.plist';

/** The iPhone's Google sign-in URL scheme: REVERSED_CLIENT_ID of the iOS app in Firebase recipe-14bb2, as it is in
 * GoogleService-Info.plist (and as codemagic.yaml added it for Flutter). Not a secret: every iPhone build carries it as
 * a URL scheme. A CONSTANT on purpose, never read from the plist: the plugin entry it goes into is part of the runtime
 * fingerprint on BOTH platforms, and the plist is present for EAS (file variable GOOGLE_SERVICES_PLIST) but not for
 * this PC's Android builds, so reading it made every published update miss every locally built store app. */
const IOS_URL_SCHEME = isStaging ? stagingUrlScheme() : 'com.googleusercontent.apps.235618445593-4t1daq5t9ro796dtoqfr74bh8v0f5fo6';

/** The staging iPhone app's REVERSED_CLIENT_ID: IOS_URL_SCHEME_STAGING, else read from the staging plist (staging
 * updates are published by hand with that plist present, so the fingerprint stays the same), else a placeholder that
 * only breaks Google sign-in on a staging iPhone build. */
function stagingUrlScheme(): string {
  if (process.env.IOS_URL_SCHEME_STAGING) return process.env.IOS_URL_SCHEME_STAGING;
  try {
    if (existsSync(googleServicesPlist)) {
      const m = /<key>REVERSED_CLIENT_ID<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(googleServicesPlist, 'utf8'));
      if (m?.[1]) return m[1];
    }
  } catch {
    // fall through
  }
  return 'com.googleusercontent.apps.staging-not-set';
}

export default ({ config }: ConfigContext): ExpoConfig => withPlainNavBar(withOptionalHardware({
  ...config,
  name: isStaging ? 'Coquina Staging' : isDev ? 'Coquina Dev' : 'Coquina',
  slug: 'coquina',
  // Expo organization that owns the EAS project (builds, updates).
  owner: 'bluegrass-digital-strategies',
  scheme: 'coquina',
  version: VERSION,
  orientation: 'portrait',
  // The chef hat on tomato red, the app's original icon (Todd, 2026-11-30, after trying a terracotta and a marble tile).
  // The .dev app gets it on charcoal.
  icon: isDev || isStaging ? './assets/icon-dev.png' : './assets/icon.png',
  userInterfaceStyle: 'automatic',
  runtimeVersion: { policy: 'fingerprint' },
  // EAS project @bluegrass-digital-strategies/coquina (created 2026-11-29 by eas init).
  // RevenueCat's PUBLIC SDK keys (not secrets), from the build environment; empty = packs are not on sale in this build.
  extra: {
    eas: { projectId: '64d7a0fa-0e3c-4358-b320-b1b62f4e37c4' },
    webClientId: webClientId(),
    // Staging: its own RevenueCat keys if any (*_STAGING), else none, so a staging build never sells real packs.
    revenueCatAndroidKey: isStaging ? process.env.REVENUECAT_ANDROID_KEY_STAGING ?? '' : process.env.REVENUECAT_ANDROID_KEY ?? '',
    // The iPhone key is a constant, not an env variable: an env value that CI has and the PC does not would give the
    // same app two runtime fingerprints (the whole config is hashed). RevenueCat app "Coquina (iPhone)".
    revenueCatIosKey: isStaging ? process.env.REVENUECAT_IOS_KEY_STAGING ?? '' : process.env.REVENUECAT_IOS_KEY ?? 'appl_nlapnarDNmTPXbbSeIngBdwQsHC',
    // Only a staging build has this key (production's extra stays exactly as it was).
    ...(isStaging ? { appEnv: 'staging' } : {}),
  },
  // Over-the-air updates (EAS Update). The channel is baked in HERE because store builds are made locally with Gradle
  // (tools\build-short-path.ps1), not by EAS Build, which is what normally writes it: without it a build asks for
  // updates with no channel and never gets one (2.0.0 (1005) shipped that way). The store app follows "production",
  // the .dev app "preview"; release.yml publishes both on every merge. An EAS Build overrides this with eas.json's
  // channel, which is the same name. runtimeVersion's fingerprint keeps an update off any build whose native side
  // differs, so a native change needs a new store build and the update waits for it.
  updates: {
    url: 'https://u.expo.dev/64d7a0fa-0e3c-4358-b320-b1b62f4e37c4',
    requestHeaders: { 'expo-channel-name': isStaging ? 'staging' : isDev ? 'preview' : 'production' },
  },
  ios: {
    bundleIdentifier: id,
    buildNumber: String(BUILD),
    // The Flutter app is iPhone-only.
    supportsTablet: false,
    appleTeamId: 'M8QF559MUV',
    googleServicesFile: googleServicesPlist,
    // Phase 7: Sign in with Apple beside Google (App Review 4.8), as the Flutter app's Runner.entitlements.
    usesAppleSignIn: true,
    // Share -> Coquina (targets/share) hands shares over through the App Group; push for family grocery changes and
    // meal-train reminders (React Native Firebase Messaging). The Flutter iPhone build never had aps-environment.
    entitlements: {
      'com.apple.security.application-groups': [APP_GROUP],
      'aps-environment': 'production',
      // Firebase App Check's App Attest provider (src/services/appCheck.ts). 'production' works for TestFlight, ad hoc
      // and App Store builds; EAS turns on the App Attest capability for the App ID from this entitlement.
      'com.apple.developer.devicecheck.appattest-environment': 'production',
    },
    // The mic (modules/coquina-voice: hands-free Cook mode, the scanner's mic and own beep), "Open in" and push.
    infoPlist: {
      NSMicrophoneUsageDescription: HANDS_FREE_MIC,
      ...IOS_DOCUMENT_TYPES,
      UIBackgroundModes: ['remote-notification'],
      NSSpeechRecognitionUsageDescription: 'Hands-free Cook mode turns what you say into "next step" or "read step 2", on your iPhone where it can.',
    },
  },
  android: {
    package: id,
    versionCode: BUILD,
    googleServicesFile: googleServicesJson,
    adaptiveIcon: {
      // The Flutter/Kotlin chef hat: a transparent foreground on tomato red (charcoal for the .dev app), and the same
      // foreground as the themed-icon layer, exactly as the Flutter Android app has it.
      backgroundColor: isDev || isStaging ? '#2B2B2B' : '#EC4A3E',
      foregroundImage: './assets/android-icon-foreground.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    // As the Flutter AndroidManifest (the module in modules/coquina-intake reads them): Share -> Coquina with a link
    // as text; an export file shared, or opened with Coquina from a file manager or a download (copied, then the
    // Import preview works out what it is from its content). Open with is NOT offered for every text file or web page,
    // and only for content: and file:, never a web address; odd file types only by the names exports have.
    intentFilters: [
      { action: 'SEND', category: ['DEFAULT'], data: [{ mimeType: 'text/plain' }] },
      {
        action: 'SEND',
        category: ['DEFAULT'],
        data: [
          'application/zip',
          'application/x-zip-compressed',
          'application/octet-stream',
          'application/gzip',
          'application/x-gzip',
          'application/json',
          'application/ld+json',
          'application/xml',
          'text/xml',
          'text/html',
          'text/csv',
          'text/comma-separated-values',
        ].map((mimeType) => ({ mimeType })),
      },
      {
        action: 'VIEW',
        category: ['DEFAULT'],
        data: [
          { scheme: 'content' },
          { scheme: 'file' },
          ...['application/zip', 'application/x-zip-compressed', 'application/gzip', 'application/x-gzip', 'application/json', 'application/ld+json', 'text/csv', 'text/comma-separated-values'].map((mimeType) => ({ mimeType })),
        ],
      },
      {
        action: 'VIEW',
        category: ['DEFAULT'],
        data: [
          { scheme: 'content' },
          { scheme: 'file' },
          { host: '*' },
          { mimeType: '*/*' },
          ...['zip', 'paprikarecipes', 'paprikarecipe', 'mxp', 'mx2', 'mz2', 'mmf', 'fdx', 'fdxz', 'coquina'].flatMap((ext) => [{ pathPattern: `.*\\\\.${ext}` }, { pathPattern: `.*\\\\..*\\\\.${ext}` }]),
        ],
      },
    ],
  },
  plugins: [
    '@react-native-firebase/app',
    '@react-native-firebase/auth',
    // App Check (2026-12-02): registers the provider factory before FirebaseApp.configure() in the iPhone's AppDelegate.
    // A native module: needs a store build (src/services/appCheck.ts).
    '@react-native-firebase/app-check',
    // Audit item 12 (2026-12-01): crash reports. A native module: needs a store build (src/services/crashReports.ts).
    '@react-native-firebase/crashlytics',
    // 2.0.0 (1011): work while the app is in the background (WorkManager on Android, BGTaskScheduler on iPhone). Only
    // the native half ships in this build; the sync and photo backup tasks that use it come over the air.
    'expo-background-task',
    // Google's account sheet (Credential Manager on Android), for the id token Firebase Auth exchanges.
    ['@react-native-google-signin/google-signin', { iosUrlScheme: IOS_URL_SCHEME }],
    // Sign in with Apple's sheet (iPhone only; nothing on Android).
    'expo-apple-authentication',
    // The iPhone Share Extension (targets/share), linked into the Xcode project at prebuild. iOS only.
    '@bacons/apple-targets',
    // React Native Firebase on iOS needs DYNAMIC frameworks (Firebase 13+ is SPM-only and RNFB refuses SPM with static pods); Android matches Flutter's minSdk 26 / targetSdk 36.
    // Kotlin 2.4: firebase-auth 25 (Firebase BOM 35.2.0, React Native Firebase 27) ships Kotlin 2.4 metadata and does
    // not compile against React Native 0.88's default Kotlin 2.2.
    ['expo-build-properties', { ios: { useFrameworks: 'dynamic' }, android: { minSdkVersion: 26, targetSdkVersion: 36, kotlinVersion: '2.4.0' } }],
    'expo-sqlite',
    // A recipe's photo from the photo library (Android's photo picker needs no permission; iOS asks once).
    ['expo-image-picker', { photosPermission: 'Coquina uses your photos only when you pick one for a recipe.', cameraPermission: 'Coquina uses the camera only when you snap a recipe.', microphonePermission: HANDS_FREE_MIC }],
    // The barcode scanner (List and Pantry). The camera text is the Flutter app's NSCameraUsageDescription.
    ['expo-camera', {
      cameraPermission: 'Coquina uses the camera only if you choose to take a photo of a recipe or a dish, or to scan a barcode onto your grocery list.',
      // Not false: false makes these plugins strip RECORD_AUDIO from the merged manifest, which silenced the
      // coquina-voice module's own permission (hands-free could never listen). Hands-free Cook mode needs it.
      microphonePermission: HANDS_FREE_MIC,
      recordAudioAndroid: true,
    }],
    // The Flutter app's own fonts (lib/design/type.dart): Anton for titles, Nunito Sans for everything else. On Android
    // Nunito Sans is one family with its four weights, so fontWeight picks the right file.
    ['expo-font', {
      android: {
        fonts: [
          {
            fontFamily: 'NunitoSans',
            fontDefinitions: [
              { path: './assets/fonts/nunito_sans_regular.ttf', weight: 400 },
              { path: './assets/fonts/nunito_sans_semibold.ttf', weight: 600 },
              { path: './assets/fonts/nunito_sans_bold.ttf', weight: 700 },
              { path: './assets/fonts/nunito_sans_extrabold.ttf', weight: 800 },
            ],
          },
          { fontFamily: 'Anton', fontDefinitions: [{ path: './assets/fonts/anton_regular.ttf', weight: 400 }] },
        ],
      },
      ios: {
        fonts: [
          './assets/fonts/nunito_sans_regular.ttf',
          './assets/fonts/nunito_sans_semibold.ttf',
          './assets/fonts/nunito_sans_bold.ttf',
          './assets/fonts/nunito_sans_extrabold.ttf',
          './assets/fonts/anton_regular.ttf',
        ],
      },
    }],
  ],
}));

/**
 * Android's 3-button navigation bar: edge to edge (Android 15+), the system laid a translucent whitish "contrast" strip
 * over the bottom of the app, under the tab bar, because React Native leaves `enforceNavigationBarContrast` at its
 * default (true). The app already paints that strip itself (navBarInset in theme.ts), so the strip is turned off, and
 * the bar's buttons are drawn dark on the light theme and light on the dark theme (values-night) so they stay visible.
 * Gesture navigation only loses the strip.
 */
function withPlainNavBar(config: ExpoConfig): ExpoConfig {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { withAndroidStyles, withDangerousMod } = require('expo/config-plugins') as {
    withAndroidStyles(c: ExpoConfig, f: (c: { modResults: AndroidStyles }) => unknown): ExpoConfig;
    withDangerousMod(c: ExpoConfig, mod: ['android', (c: { modRequest: { platformProjectRoot: string } }) => unknown]): ExpoConfig;
  };
  type AndroidStyles = { resources: { style?: { $: { name: string }; item?: { $: { name: string }; _: string }[] }[] } };
  const withStyles = withAndroidStyles(config, (c) => {
    const theme = (c.modResults.resources.style ?? []).find((s) => s.$.name === 'AppTheme');
    if (theme !== undefined) {
      const set = (name: string, value: string): void => {
        const items = (theme.item ??= []);
        const found = items.find((i) => i.$.name === name);
        if (found) found._ = value;
        else items.push({ $: { name }, _: value });
      };
      set('android:enforceNavigationBarContrast', 'false');
      set('android:windowLightNavigationBar', '@bool/coquina_light_nav_bar');
    }
    return c;
  });
  return withDangerousMod(withStyles, ['android', (c) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as { mkdirSync(p: string, o: { recursive: true }): void; writeFileSync(p: string, s: string): void };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as { join(...parts: string[]): string };
    const res = path.join(c.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res');
    for (const [folder, light] of [['values', 'true'], ['values-night', 'false']] as const) {
      fs.mkdirSync(path.join(res, folder), { recursive: true });
      fs.writeFileSync(
        path.join(res, folder, 'coquina_nav_bar.xml'),
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <bool name="coquina_light_nav_bar">${light}</bool>\n</resources>\n`,
      );
    }
    return c;
  }]);
}

/**
 * Play filters devices by `<uses-feature>`: the camera and audio plugins declare their hardware as required, which made
 * 2.0.0 (1000) unavailable on 442 devices the Flutter app reaches (Chromebooks, cars, some tablets). The camera and the
 * mic are optional extras here (the scanner and hands-free say so when there is none), as they were in Flutter.
 */
function withOptionalHardware(config: ExpoConfig): ExpoConfig {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { withAndroidManifest } = require('expo/config-plugins') as {
    withAndroidManifest(c: ExpoConfig, f: (c: { modResults: { manifest: Record<string, unknown> } }) => unknown): ExpoConfig;
  };
  return withAndroidManifest(config, (c) => {
    const manifest = c.modResults.manifest as { 'uses-feature'?: { $: Record<string, string> }[] };
    const optional = ['android.hardware.camera', 'android.hardware.camera.any', 'android.hardware.camera.autofocus', 'android.hardware.microphone'];
    const features = (manifest['uses-feature'] ?? []).filter((f) => !optional.includes(f.$['android:name'] ?? ''));
    for (const name of optional) features.push({ $: { 'android:name': name, 'android:required': 'false' } });
    manifest['uses-feature'] = features;
    return c;
  });
}
