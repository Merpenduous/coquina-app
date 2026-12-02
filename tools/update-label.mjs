// Prints the update label for an over-the-air update about to be published on one EAS Update branch (channel):
// MM.DD.YY.<hour><letter> in US Central time, e.g. 12.02.26.1a (packages/core/src/misc/updateLabel.ts has the rules).
// Used by .github/workflows/release.yml, which bakes it into the bundle as EXPO_PUBLIC_UPDATE_LABEL and starts the
// update's message with "[label] ", which is how the next publish in the same hour finds the letters already used.
//
//   node tools/update-label.mjs production      (run where `eas` is installed and logged in, e.g. with EXPO_TOKEN)
//
// It NEVER fails the release: if the list of earlier updates can't be read, the label has no letter (12.02.26.1); if
// anything else goes wrong, it prints nothing and exits 0, and the workflow publishes without a label.
// Runs the core's TypeScript file directly (Node 22.18+ strips the types).
import { execFileSync } from 'node:child_process';

const branch = process.argv[2] || 'production';
try {
  const { nextUpdateLabel, updateListMessages } = await import('../packages/core/src/misc/updateLabel.ts');
  let earlier = null;
  try {
    const out = execFileSync('eas', ['update:list', '--branch', branch, '--limit', '50', '--json', '--non-interactive'], {
      encoding: 'utf8',
      timeout: 90_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    earlier = updateListMessages(out);
    if (earlier === null) console.error(`::warning::eas update:list for ${branch} gave no JSON: the update label has no letter.`);
  } catch (e) {
    // A branch with no updates yet makes the CLI fail too: the first update of the hour is "a" either way, but we
    // can't tell that apart from a real failure, so no letter (it never repeats a letter that way).
    console.error(`::warning::Couldn't list the ${branch} updates (${String(e?.message ?? e).split('\n')[0]}): the update label has no letter.`);
  }
  process.stdout.write(nextUpdateLabel(Date.now(), earlier) + '\n');
} catch (e) {
  console.error(`::warning::No update label (${String(e?.message ?? e).split('\n')[0]}).`);
}
