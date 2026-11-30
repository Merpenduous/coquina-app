// CI (ci.yml "iOS project generates"): after `expo prebuild -p ios`, checks that the Share Extension target is in the
// Xcode project with the Flutter bundle id, that the app and the extension carry the App Group, that the app carries
// aps-environment, and that the extension's version matches the app's (App Store Connect rejects a mismatch).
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
console.log('iOS project OK: ShareExtension target, App Group on both, aps-environment, versions match');
