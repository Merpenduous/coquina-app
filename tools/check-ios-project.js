// CI (ci.yml "iOS project generates"): after `expo prebuild -p ios`, checks that the Share Extension target is in the
// Xcode project with the Flutter bundle id, that the app and the extension carry the App Group, that the app carries
// aps-environment and App Attest, that App Check starts before Firebase, and that the extension's version matches the
// app's (App Store Connect rejects a mismatch).
const fs = require('fs');
const path = require('path');

const mobile = path.join(__dirname, '..', 'apps', 'mobile');
const ios = path.join(mobile, 'ios');
const problems = [];
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const find = (dir, test, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== 'Pods') find(p, test, out);
    else if (test(e.name)) out.push(p);
  }
  return out;
};

const pbx = find(ios, (n) => n === 'project.pbxproj').map(read).join('\n');
if (!pbx.includes('digital.bluegrass.coquina.ShareExtension')) problems.push('no ShareExtension target with bundle id digital.bluegrass.coquina.ShareExtension');
if (!pbx.includes('com.apple.share-services') && !pbx.includes('ShareExtension.appex')) problems.push('the share target is not an app extension');

const ents = find(ios, (n) => n.endsWith('.entitlements')).map((p) => ({ p, s: read(p) }));
const group = 'group.digital.bluegrass.coquina';
const app = ents.find((e) => e.s.includes('aps-environment'));
if (app === undefined) problems.push('no entitlements file with aps-environment');
if (ents.filter((e) => e.s.includes(group)).length < 2) problems.push(`the App Group ${group} is not on both the app and the extension`);

// App Check (2026-12-02): the App Attest entitlement on the app, and the provider factory registered before Firebase
// starts (the @react-native-firebase/app-check config plugin edits AppDelegate.swift).
if (!ents.some((e) => e.s.includes('com.apple.developer.devicecheck.appattest-environment'))) problems.push('no App Attest entitlement (com.apple.developer.devicecheck.appattest-environment)');
const delegate = find(ios, (n) => n === 'AppDelegate.swift' || n === 'AppDelegate.mm' || n === 'AppDelegate.m').map(read).join('\n');
const factoryAt = delegate.search(/RNFBAppCheckModule\.sharedInstance\(\)|\[RNFBAppCheckModule sharedInstance\]/);
const configureAt = delegate.search(/FirebaseApp\.configure\(\)|\[FIRApp configure\]/);
if (factoryAt < 0) problems.push('AppDelegate does not register the App Check provider factory (RNFBAppCheckModule)');
else if (configureAt < 0 || factoryAt > configureAt) problems.push('AppDelegate registers App Check after FirebaseApp.configure() (it must come first)');
if ((delegate.match(/FirebaseApp\.configure\(\)/g) || []).length > 1) problems.push('AppDelegate calls FirebaseApp.configure() more than once');
const header = find(ios, (n) => n.endsWith('-Bridging-Header.h')).map(read).join('\n');
if (delegate.includes('RNFBAppCheckModule.sharedInstance()') && !header.includes('RNFBAppCheckModule.h')) problems.push('the Swift bridging header does not import RNFBAppCheckModule.h');

const config = read(path.join(mobile, 'app.config.ts'));
const version = /const VERSION = '([^']+)'/.exec(config)?.[1];
const build = /const BUILD = (\d+)/.exec(config)?.[1];
const share = read(path.join(mobile, 'targets', 'share', 'Info.plist'));
const shortV = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(share)?.[1];
const buildV = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(share)?.[1];
if (shortV !== version || buildV !== build) problems.push(`targets/share/Info.plist is ${shortV} (${buildV}), the app is ${version} (${build})`);

if (problems.length > 0) {
  console.error(problems.map((p) => `- ${p}`).join('\n'));
  process.exit(1);
}
console.log('iOS project OK: ShareExtension target, App Group on both, aps-environment, App Attest + App Check factory, versions match');
