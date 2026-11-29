// Coquina (Expo). Ships as an UPDATE to the Flutter app on the same listings, so the ids below must never change:
// Android package / iOS bundle digital.bluegrass.coquina, development builds digital.bluegrass.coquina.dev (the same
// suffix the Flutter and Kotlin debug builds used, already registered in Firebase recipe-14bb2).
//
// Version: Expo starts at 2.0.0 (1000) so it is always newer than Flutter, which is at 1.0.44 (144) and still shipping.
import type { ConfigContext, ExpoConfig } from 'expo/config';

const VERSION = '2.0.0';
const BUILD = 1000;

// APP_VARIANT=development -> the .dev app (installs beside the store app, never replaces it).
const isDev = process.env.APP_VARIANT === 'development';
const id = isDev ? 'digital.bluegrass.coquina.dev' : 'digital.bluegrass.coquina';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: isDev ? 'Coquina Dev' : 'Coquina',
  slug: 'coquina',
  // Expo organization that owns the EAS project (builds, updates).
  owner: 'bluegrass-digital-strategies',
  scheme: 'coquina',
  version: VERSION,
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  runtimeVersion: { policy: 'fingerprint' },
  // EAS project @bluegrass-digital-strategies/coquina (created 2026-11-29 by eas init).
  extra: { eas: { projectId: '64d7a0fa-0e3c-4358-b320-b1b62f4e37c4' } },
  updates: { url: 'https://u.expo.dev/64d7a0fa-0e3c-4358-b320-b1b62f4e37c4' },
  ios: {
    bundleIdentifier: id,
    buildNumber: String(BUILD),
    // The Flutter app is iPhone-only.
    supportsTablet: false,
    appleTeamId: 'M8QF559MUV',
    googleServicesFile: process.env.GOOGLE_SERVICES_PLIST ?? './GoogleService-Info.plist',
  },
  android: {
    package: id,
    versionCode: BUILD,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? './google-services.json',
    adaptiveIcon: {
      backgroundColor: '#E6F4FE',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    '@react-native-firebase/app',
    '@react-native-firebase/auth',
    // React Native Firebase on iOS needs static frameworks; Android matches Flutter's minSdk 26 / targetSdk 36.
    // Kotlin 2.4: firebase-auth 25 (Firebase BOM 35.2.0, React Native Firebase 27) ships Kotlin 2.4 metadata and does
    // not compile against React Native 0.88's default Kotlin 2.2.
    ['expo-build-properties', { ios: { useFrameworks: 'static' }, android: { minSdkVersion: 26, targetSdkVersion: 36, kotlinVersion: '2.4.0' } }],
    'expo-sqlite',
  ],
});
