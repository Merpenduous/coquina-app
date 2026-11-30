// Share -> Coquina on iPhone (the Flutter app's ios/ShareExtension target). @bacons/apple-targets links this folder
// into the Xcode project at prebuild. Same bundle id as the Flutter target (digital.bluegrass.coquina.ShareExtension,
// already registered with Apple), the same App Group as the app, and Flutter's iOS 15 floor.
/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'share',
  name: 'ShareExtension',
  displayName: 'Coquina',
  bundleIdentifier: '.ShareExtension',
  deploymentTarget: '15.1',
  frameworks: ['UniformTypeIdentifiers'],
  entitlements: {
    'com.apple.security.application-groups': config.ios.entitlements['com.apple.security.application-groups'],
  },
});
