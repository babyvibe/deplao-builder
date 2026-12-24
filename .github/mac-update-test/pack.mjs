// Packs the app twice for the Mac update test (.github/workflows/test-mac-update.yml): as it is into mac-test/old, and as
// the next version into mac-test/new, next to its latest-mac.yml. In the project folder, after the usual build steps.
//
// usage: node pack.mjs <arm64|x64>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/** Where the packed apps look for a new version: run.mjs answers there. */
const FEED = 'http://127.0.0.1:27811';
const chip = process.argv[2];

const { version, build } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const [year, month, patch] = version.split('.').map(Number);

fs.mkdirSync('mac-test', { recursive: true });
for (const [name, packedVersion] of [['old', version], ['new', `${year}.${month}.${patch + 1}`]]) {
  const config = `mac-test/${name}.json`;
  // Everything as in package.json, except the version, the update address and no .dmg
  fs.writeFileSync(config, JSON.stringify({
    ...build,
    extraMetadata: { version: packedVersion },
    directories: { ...build.directories, output: `mac-test/${name}` },
    mac: { ...build.mac, target: ['zip'] },
    publish: { provider: 'generic', url: FEED },
  }, null, 2));
  execFileSync('npx', ['electron-builder', '--mac', `--${chip}`, '--config', config, '--publish', 'never'], { stdio: 'inherit' });
}
