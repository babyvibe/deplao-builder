/**
 * build-bridge-e2ee.js - Cross-platform build script for every Go bridge.
 *
 * Bridges (BRIDGES table below):
 *   fbchat-bridge-e2ee      - Messenger E2EE chat bridge (protocol v2), src/bridge-e2ee,
 *                             pinned meta/ submodule; output src/bridge-e2ee/build/
 *   fbchat-login-bridge     - Messenger credential login wizard, src/bridge-e2ee/login (own
 *                             Go module, see manifest.loginHelper); output src/bridge-e2ee/build/
 *   deplao-whatsapp-bridge  - WhatsApp bridge (protocol v3), src/bridge-whatsapp; output <dir>/build/
 *   deplao-instagram-bridge - Instagram bridge (protocol v3), src/bridge-instagram; output <dir>/build/
 * The protocol v3 bridges import src/bridge-core (go vet + go test run on it too).
 * Upstream meta/ fixes newer than the pinned revision: manifest.metaOverlays, applied with
 * `go -overlay` (see prepareMetaOverlay).
 * A bridge whose folder does not exist yet is skipped.
 *
 * Usage:
 *   node scripts/build-bridge-e2ee.js [--skip-tests] [--fast] [--only <name>[,<name>]]
 *
 *   --fast        dev mode (predev): reuse a binary newer than all its Go inputs, no tests/vet
 *   --skip-tests  skip go test (go vet still runs)
 *   --only        build only these bridges (names above, or "bridge-core" for its checks)
 *
 * Environment:
 *   GOOS / GOARCH                 target platform (default: this machine); tests and vet always
 *                                 run for the host
 *   DEPLAO_BRIDGE_DARWIN_ARCHS    e.g. "arm64,amd64": when the target is macOS, build each arch
 *                                 and merge them with lipo into one universal binary (CI)
 *   GOCACHE                       defaults to tmp/go-build-cache inside the project
 *
 * Exit codes: 0 success, 1 failure.
 */

'use strict';

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT_DIR = path.resolve(__dirname, '..');
const BRIDGE_DIR = path.join(ROOT_DIR, 'src', 'bridge-e2ee');
const META_DIR = path.join(BRIDGE_DIR, 'meta');
const BUILD_DIR = path.join(BRIDGE_DIR, 'build');
const CORE_DIR = path.join(ROOT_DIR, 'src', 'bridge-core');
const GO_BUILD_CACHE = path.join(ROOT_DIR, 'tmp', 'go-build-cache');
const MANIFEST_PATH = path.join(ROOT_DIR, 'docs', 'fbchat-v2.3.5-vendor-manifest.json');
// DEPLAO_ADAPTER: separate Go module (own go.mod) so `./...` in BRIDGE_DIR
// never compiles it against the pinned meta/.
const LOGIN_DIR = path.join(BRIDGE_DIR, 'login');

const HOST_GOOS = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform] || process.platform;
const HOST_GOARCH = { x64: 'amd64', arm64: 'arm64', ia32: '386' }[process.arch] || process.arch;
const TARGET_GOOS = process.env.GOOS || HOST_GOOS;
const TARGET_GOARCH = process.env.GOARCH || HOST_GOARCH;
const EXE_SUFFIX = TARGET_GOOS === 'windows' ? '.exe' : '';

const BRIDGES = [
  { name: 'fbchat-bridge-e2ee', kind: 'messenger-e2ee', dir: BRIDGE_DIR, outDir: BUILD_DIR },
  { name: 'fbchat-login-bridge', kind: 'messenger-login', dir: LOGIN_DIR, outDir: BUILD_DIR },
  {
    name: 'deplao-whatsapp-bridge',
    kind: 'core',
    dir: path.join(ROOT_DIR, 'src', 'bridge-whatsapp'),
    outDir: path.join(ROOT_DIR, 'src', 'bridge-whatsapp', 'build'),
  },
  {
    name: 'deplao-instagram-bridge',
    kind: 'core',
    dir: path.join(ROOT_DIR, 'src', 'bridge-instagram'),
    outDir: path.join(ROOT_DIR, 'src', 'bridge-instagram', 'build'),
  },
];
const CORE_CHECK_NAME = 'bridge-core';

const argv = process.argv.slice(2);
const skipTests = argv.includes('--skip-tests');
const fastBuild = argv.includes('--fast');
const onlyNames = parseOnly(argv);

function parseOnly(args) {
  const names = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--only' && args[i + 1]) {
      names.push(...args[++i].split(','));
    } else if (args[i].startsWith('--only=')) {
      names.push(...args[i].slice('--only='.length).split(','));
    }
  }
  return names.map((name) => name.trim()).filter(Boolean);
}

function isSelected(name) {
  return onlyNames.length === 0 || onlyNames.includes(name);
}

function binaryName(bridge) {
  return `${bridge.name}${EXE_SUFFIX}`;
}

/** Environment for go test / go vet: always the host platform. */
function hostEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.GOOS;
  delete env.GOARCH;
  return env;
}

function run(cmd, opts = {}) {
  const cwd = opts.cwd || BRIDGE_DIR;
  console.log(`[build-bridge] $ ${cmd}`);
  return execSync(cmd, { cwd, stdio: 'inherit', ...opts });
}

function runCapture(cmd, opts = {}) {
  const cwd = opts.cwd || BRIDGE_DIR;
  return execSync(cmd, { cwd, encoding: 'utf8', ...opts }).trim();
}

function isGoInstalled() {
  try {
    execSync('go version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * The development command starts this script on every Electron launch. Go's
 * build cache helps, but linking a 20+ MB binary still delays Vite/Electron.
 * Reuse the current binary only when all Go inputs (and `extraInputs`, the
 * pinned manifest for Messenger) are older than it; any bridge source, module
 * or vendor update rebuilds normally. `skipDirs` are directory names left out
 * of the walk (build output, VCS data, nested modules that build separately).
 */
function isFastBuildOutputCurrent(outputPath, rootDirs, skipDirs, extraInputs = [MANIFEST_PATH]) {
  if (!fs.existsSync(outputPath)) return false;
  const outputMtime = fs.statSync(outputPath).mtimeMs;
  const stack = Array.isArray(rootDirs) ? [...rootDirs] : [rootDirs];
  let newestInput = 0;
  for (const input of extraInputs) {
    newestInput = Math.max(newestInput, fs.statSync(input).mtimeMs);
  }

  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.includes(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && (entry.name.endsWith('.go') || entry.name === 'go.mod' || entry.name === 'go.sum')) {
        newestInput = Math.max(newestInput, fs.statSync(fullPath).mtimeMs);
      }
    }
  }

  return newestInput <= outputMtime;
}

/** Target macOS architectures to merge into one universal binary, or null. */
function darwinUniversalArchs() {
  if (TARGET_GOOS !== 'darwin') return null;
  const archs = (process.env.DEPLAO_BRIDGE_DARWIN_ARCHS || '')
    .split(',').map((arch) => arch.trim()).filter(Boolean);
  return archs.length > 1 ? archs : null;
}

/**
 * go build for the target platform. On macOS with DEPLAO_BRIDGE_DARWIN_ARCHS
 * set, builds each architecture and merges them with lipo, so one file serves
 * both the arm64 and the x64 app.
 */
function goBuild({ cwd, outputPath, pkg = '.', ldflags, env = {}, extraFlags = '' }) {
  const flags = `-trimpath -buildvcs=false${extraFlags ? ` ${extraFlags}` : ''} -ldflags="${ldflags}"`;
  const archs = darwinUniversalArchs();
  if (!archs) {
    const escapedOutput = outputPath.replace(/\\/g, '/');
    run(`go build ${flags} -o "${escapedOutput}" ${pkg}`, { cwd, env: { ...process.env, ...env } });
    return;
  }
  const parts = [];
  try {
    for (const arch of archs) {
      const partPath = `${outputPath}-${arch}`;
      parts.push(partPath);
      run(`go build ${flags} -o "${partPath.replace(/\\/g, '/')}" ${pkg}`, {
        cwd,
        env: { ...process.env, ...env, GOOS: 'darwin', GOARCH: arch },
      });
    }
    run(`lipo -create -output "${outputPath}" ${parts.map((part) => `"${part}"`).join(' ')}`, { cwd });
    console.log(`[build-bridge] 🍎 universal binary: ${archs.join(' + ')}`);
  } finally {
    for (const part of parts) fs.rmSync(part, { force: true });
  }
}

function targetLabel() {
  const archs = darwinUniversalArchs();
  return `${TARGET_GOOS}/${archs ? archs.join('+') : TARGET_GOARCH}`;
}

// ── Messenger (protocol v2) ─────────────────────────────────────────────

/**
 * Read and check the pinned fbchat-v2 manifest. Exits on failure exactly as
 * the single-bridge script did.
 */
function readMessengerManifest() {
  if (!fs.existsSync(BRIDGE_DIR)) {
    console.error(`[build-bridge] ❌ Bridge directory not found: ${BRIDGE_DIR}`);
    process.exit(1);
  }

  // ── 1. Read vendor manifest ──────────────────────────────────────────
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`[build-bridge] ❌ Vendor manifest not found: ${MANIFEST_PATH}`);
    console.error('[build-bridge] Run Phase 0 first to create the manifest.');
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  if (manifest.upstream !== 'https://github.com/m008v/fbchat-v2' || !/^[0-9a-f]{40}$/i.test(manifest.commit || '')) {
    console.error('[build-bridge] ❌ Invalid fbchat-v2 vendor manifest. Refusing an unpinned build.');
    process.exit(1);
  }
  const metaManifest = manifest.submodules?.['bridge-e2ee/meta'];
  if (!metaManifest || !/^[0-9a-f]{40}$/i.test(metaManifest.commit || '')) {
    console.error('[build-bridge] ❌ Missing pinned bridge-e2ee/meta revision in vendor manifest.');
    process.exit(1);
  }
  console.log(`[build-bridge] 📋 fbchat-v2: version=${manifest.version} commit=${manifest.commit.slice(0, 12)}`);
  return manifest;
}

/** The checked-out meta revision must be exact. "Ahead" is not reproducible. */
function validateMetaSubmodule(manifest) {
  const metaManifest = manifest.submodules['bridge-e2ee/meta'];
  // ── 2. Validate meta submodule ────────────────────────────────────────
  const metaGoMod = path.join(META_DIR, 'go.mod');
  if (!fs.existsSync(metaGoMod)) {
    console.error(`[build-bridge] ❌ meta/ not found at ${META_DIR}`);
    console.error(`[build-bridge] Initialise the pinned submodule revision ${metaManifest.commit.slice(0, 12)} before building.`);
    process.exit(1);
  }

  try {
    // Do not mutate global git config in a user workspace. The local config
    // override is enough for the build process to inspect its own vendor dir.
    // Git normalizes safe.directory with forward slashes on Windows. Passing
    // the backslash form leaves nested vendor checkouts marked as dubious and
    // makes predev silently retain an older bridge binary.
    const safeMetaDir = META_DIR.split(path.sep).join('/');
    const metaGit = `git -c safe.directory=${JSON.stringify(safeMetaDir)} `;
    const currentRev = runCapture(`${metaGit}rev-parse HEAD`, { cwd: META_DIR });
    const manifestRev = metaManifest.commit;
    console.log(`[build-bridge] 📌 meta/ current: ${currentRev.slice(0, 12)} (manifest: ${manifestRev.slice(0, 12)})`);

    if (currentRev.toLowerCase() !== manifestRev.toLowerCase()) {
      console.error('[build-bridge] ❌ meta/ revision does not match the pinned vendor revision.');
      console.error(`[build-bridge] Expected ${manifestRev.slice(0, 12)}, found ${currentRev.slice(0, 12)}`);
      process.exit(1);
    }
    console.log('[build-bridge] ✅ meta/ revision OK');
  } catch (err) {
    console.error(`[build-bridge] ❌ Could not validate pinned meta revision: ${err.message}`);
    process.exit(1);
  }
}

/**
 * DEPLAO_ADAPTER: upstream mautrix/meta fixes that the pinned meta/ does not have yet. Each file
 * in manifest.metaOverlays.files replaces the same path in meta/ through `go -overlay`, so meta/
 * stays an untouched checkout of the pinned revision (CI checks it out fresh). The overlay names
 * the meta revision it was written for: moving the pin stops the build here until each file is
 * dropped (upstream has it) or refreshed. Returns the -overlay flag, or '' when there is none.
 */
function prepareMetaOverlay(manifest) {
  const overlay = manifest.metaOverlays;
  const files = Object.keys(overlay?.files || {});
  if (files.length === 0) return '';
  const pinned = manifest.submodules['bridge-e2ee/meta'].commit.toLowerCase();
  const writtenFor = String(overlay.metaCommit || '').toLowerCase();
  if (writtenFor !== pinned) {
    throw new Error(
      `metaOverlays was written for meta ${writtenFor.slice(0, 12) || '?'} but meta/ is pinned at ${pinned.slice(0, 12)}: ` +
      'drop the files upstream now has and refresh the others',
    );
  }
  if (typeof overlay.dir !== 'string' || !overlay.dir) {
    throw new Error('metaOverlays.dir is missing');
  }
  const overlayDir = path.join(ROOT_DIR, ...overlay.dir.split('/'));
  const replace = {};
  for (const rel of files) {
    const original = path.join(META_DIR, ...rel.split('/'));
    const backing = path.join(overlayDir, ...rel.split('/'));
    if (!fs.existsSync(original)) throw new Error(`metaOverlays: meta/${rel} does not exist`);
    if (!fs.existsSync(backing)) throw new Error(`metaOverlays: ${path.relative(ROOT_DIR, backing)} is missing`);
    replace[original] = backing;
  }
  const overlayPath = path.join(os.tmpdir(), `deplao-meta-overlay-${process.pid}.json`);
  fs.writeFileSync(overlayPath, JSON.stringify({ Replace: replace }, null, 2));
  // Also on process.exit() from a failed test / vet step.
  process.once('exit', () => fs.rmSync(overlayPath, { force: true }));
  console.log(`[build-bridge] 🩹 meta overlay: ${files.join(', ')}`);
  return `-overlay="${overlayPath.replace(/\\/g, '/')}"`;
}

function buildMessengerE2EE(bridge, manifest) {
  // ── 3. Ensure build/ directory ────────────────────────────────────────
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  const outputPath = path.join(BUILD_DIR, binaryName(bridge));
  if (fastBuild && isFastBuildOutputCurrent(outputPath, BRIDGE_DIR, ['build', '.git', 'login'])) {
    const fileSize = fs.statSync(outputPath).size;
    console.log(`[build-bridge] ⏭️ Fast dev build: bridge source unchanged; reusing ${binaryName(bridge)} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
    return;
  }

  // Tests and vet compile meta/ too: they see the same overlay as the binary.
  const overlayFlag = prepareMetaOverlay(manifest);
  const goFlags = overlayFlag ? ` ${overlayFlag}` : '';

  // ── 4. Download the already-pinned module graph ───────────────────────
  // Never run `go mod tidy` here: it mutates go.mod/go.sum based on the
  // local toolchain and makes release builds non-reproducible.
  if (fastBuild) {
    console.log('[build-bridge] ⏭️ Fast dev build: reusing module cache');
  } else {
    console.log('[build-bridge] 📦 go mod download...');
    run('go mod download');
  }

  // ── 5. go test (optional) ────────────────────────────────────────────
  if (!skipTests && !fastBuild) {
    console.log('[build-bridge] 🧪 go test...');
    try {
      run(`go test${goFlags} ./...`, { env: hostEnv() });
      console.log('[build-bridge] ✅ Tests passed');
    } catch {
      console.error('[build-bridge] ❌ Tests failed');
      process.exit(1);
    }
  } else {
    console.log(`[build-bridge] ⏭️ Skipping tests (${fastBuild ? '--fast' : '--skip-tests'})`);
  }

  // ── 6. go vet ─────────────────────────────────────────────────────────
  if (fastBuild) {
    console.log('[build-bridge] ⏭️ Fast dev build: skipping go vet');
  } else {
    console.log('[build-bridge] 🔍 go vet...');
    try {
      run(`go vet${goFlags} ./...`, { env: hostEnv() });
      console.log('[build-bridge] ✅ Vet passed');
    } catch {
      console.error('[build-bridge] ❌ Vet failed');
      process.exit(1);
    }
  }

  // ── 7. go build with version flag ────────────────────────────────────
  const bridgeVersion = manifest.version || '0.0.0';
  console.log(`[build-bridge] 🔨 Building v${bridgeVersion} (${targetLabel()})...`);
  // The bridge is vendored in a nested checkout, which may not have Git
  // metadata available in a packaged/dev environment. Version is injected
  // explicitly above, so VCS stamping is unnecessary and can otherwise make
  // predev keep an older binary after a failed rebuild.
  goBuild({ cwd: BRIDGE_DIR, outputPath, ldflags: `-s -w -X main.bridgeVersion=${bridgeVersion}`, extraFlags: overlayFlag });

  const fileSize = fs.statSync(outputPath).size;
  console.log(`[build-bridge] ✅ Built: ${binaryName(bridge)} v${bridgeVersion} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
}

/**
 * Build the credential login helper. Its module graph is pinned by
 * login/go.mod + go.sum (never tidied here); the manifest records the
 * mautrix-meta version so a bump is a deliberate, reviewed change.
 */
function buildLoginHelper(bridge, manifest) {
  const helper = manifest.loginHelper;
  const metaVersion = helper?.mautrixMeta?.version;
  if (!helper || !metaVersion) {
    throw new Error('vendor manifest has no loginHelper.mautrixMeta.version');
  }
  const goModPath = path.join(LOGIN_DIR, 'go.mod');
  if (!fs.existsSync(goModPath)) {
    throw new Error(`login helper module not found at ${LOGIN_DIR}`);
  }
  const goMod = fs.readFileSync(goModPath, 'utf8');
  if (!goMod.split(/\r?\n/).some((line) => line.trim() === `go.mau.fi/mautrix-meta ${metaVersion}`)) {
    throw new Error(`login/go.mod does not require go.mau.fi/mautrix-meta ${metaVersion} (manifest loginHelper)`);
  }
  console.log(`[build-bridge] 📌 login helper: mautrix-meta ${metaVersion}`);

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const outputPath = path.join(BUILD_DIR, binaryName(bridge));
  if (fastBuild && isFastBuildOutputCurrent(outputPath, LOGIN_DIR, ['.git'])) {
    const fileSize = fs.statSync(outputPath).size;
    console.log(`[build-bridge] ⏭️ Fast dev build: login helper unchanged; reusing ${binaryName(bridge)} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
    return;
  }

  // Downloaded even in --fast mode: unlike meta/, this module resolves from
  // the Go module proxy. With a warm module cache it is a no-op.
  console.log('[build-bridge] 📦 login helper: go mod download...');
  run('go mod download', { cwd: LOGIN_DIR });

  if (!skipTests && !fastBuild) {
    console.log('[build-bridge] 🧪 login helper: go test...');
    run('go test ./...', { cwd: LOGIN_DIR, env: hostEnv() });
    console.log('[build-bridge] 🔍 login helper: go vet...');
    run('go vet ./...', { cwd: LOGIN_DIR, env: hostEnv() });
  }

  const bridgeVersion = manifest.version || '0.0.0';
  console.log(`[build-bridge] 🔨 Building login helper v${bridgeVersion} (${targetLabel()})...`);
  goBuild({ cwd: LOGIN_DIR, outputPath, ldflags: `-s -w -X main.bridgeVersion=${bridgeVersion}` });
  const fileSize = fs.statSync(outputPath).size;
  console.log(`[build-bridge] ✅ Built: ${binaryName(bridge)} v${bridgeVersion} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
}

// ── Protocol v3 bridges (bridge-core) ───────────────────────────────────

/** go vet + go test for the shared core (host platform). */
function checkBridgeCore() {
  if (!fs.existsSync(path.join(CORE_DIR, 'go.mod'))) {
    throw new Error(`bridge-core module not found at ${CORE_DIR}`);
  }
  console.log('[build-bridge] 🔍 bridge-core: go vet...');
  run('go vet ./...', { cwd: CORE_DIR, env: hostEnv({ CGO_ENABLED: '0' }) });
  if (skipTests) {
    console.log('[build-bridge] ⏭️ bridge-core: skipping tests (--skip-tests)');
    return;
  }
  console.log('[build-bridge] 🧪 bridge-core: go test...');
  run('go test ./...', { cwd: CORE_DIR, env: hostEnv({ CGO_ENABLED: '0' }) });
  console.log('[build-bridge] ✅ bridge-core checks passed');
}

/** Version stamped into a v3 bridge: <dir>/VERSION, else package.json. */
function coreBridgeVersion(bridge) {
  const versionFile = path.join(bridge.dir, 'VERSION');
  if (fs.existsSync(versionFile)) {
    const version = fs.readFileSync(versionFile, 'utf8').trim();
    if (version) return version;
  }
  return require(path.join(ROOT_DIR, 'package.json')).version || '0.0.0';
}

/**
 * Build a protocol v3 bridge. Layout: <dir>/go.mod with
 * `replace github.com/babyvibe/deplao-builder/bridge-core => ../bridge-core`,
 * main package in <dir>/cmd/<name>/ (or <dir> itself), `var bridgeVersion`.
 * Always CGO_ENABLED=0 so every OS cross-builds the same way.
 */
function buildCoreBridge(bridge) {
  if (!fs.existsSync(path.join(bridge.dir, 'go.mod'))) {
    throw new Error(`${bridge.name}: ${path.relative(ROOT_DIR, bridge.dir)} has no go.mod`);
  }
  fs.mkdirSync(bridge.outDir, { recursive: true });
  const outputPath = path.join(bridge.outDir, binaryName(bridge));
  const pkg = fs.existsSync(path.join(bridge.dir, 'cmd', bridge.name, 'main.go')) ? `./cmd/${bridge.name}` : '.';

  if (fastBuild && isFastBuildOutputCurrent(outputPath, [bridge.dir, CORE_DIR], ['build', '.git', 'testdata'], [])) {
    const fileSize = fs.statSync(outputPath).size;
    console.log(`[build-bridge] ⏭️ Fast dev build: ${bridge.name} unchanged; reusing ${binaryName(bridge)} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
    return;
  }

  const env = { CGO_ENABLED: '0' };
  if (!fastBuild) {
    console.log(`[build-bridge] 📦 ${bridge.name}: go mod download...`);
    run('go mod download', { cwd: bridge.dir, env: { ...process.env, ...env } });
    if (!skipTests) {
      console.log(`[build-bridge] 🧪 ${bridge.name}: go test...`);
      run('go test ./...', { cwd: bridge.dir, env: hostEnv(env) });
    }
    console.log(`[build-bridge] 🔍 ${bridge.name}: go vet...`);
    run('go vet ./...', { cwd: bridge.dir, env: hostEnv(env) });
  }

  const version = coreBridgeVersion(bridge);
  console.log(`[build-bridge] 🔨 Building ${bridge.name} v${version} (${targetLabel()})...`);
  goBuild({ cwd: bridge.dir, outputPath, pkg, env, ldflags: `-s -w -X main.bridgeVersion=${version}` });
  const fileSize = fs.statSync(outputPath).size;
  console.log(`[build-bridge] ✅ Built: ${binaryName(bridge)} v${version} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`);
}

function main() {
  // Sandboxed Windows builds may not be able to write the user-level Go cache.
  // Keep the build cache inside the ignored project tmp directory so predev can
  // always compile the current bridge instead of falling back to an old .exe.
  if (!process.env.GOCACHE) {
    fs.mkdirSync(GO_BUILD_CACHE, { recursive: true });
    process.env.GOCACHE = GO_BUILD_CACHE;
  }

  const known = new Set([...BRIDGES.map((bridge) => bridge.name), CORE_CHECK_NAME]);
  const unknown = onlyNames.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    console.error(`[build-bridge] ❌ Unknown bridge in --only: ${unknown.join(', ')} (known: ${[...known].join(', ')})`);
    process.exit(1);
  }

  // ── 0. Prerequisites ──────────────────────────────────────────────────
  if (!isGoInstalled()) {
    console.error('[build-bridge] ❌ Go is not installed. Install the version in src/bridge-e2ee/go.mod from https://go.dev/dl/');
    process.exit(1);
  }

  const selected = BRIDGES.filter((bridge) => isSelected(bridge.name));
  const present = [];
  for (const bridge of selected) {
    if (fs.existsSync(bridge.dir)) {
      present.push(bridge);
    } else {
      console.log(`[build-bridge] ⏭️ ${bridge.name}: skipped (not present at ${path.relative(ROOT_DIR, bridge.dir)})`);
    }
  }

  // ── Messenger (protocol v2): same order and checks as before ──────────
  const e2ee = present.find((bridge) => bridge.kind === 'messenger-e2ee');
  const login = present.find((bridge) => bridge.kind === 'messenger-login');
  if (e2ee || login) {
    const manifest = readMessengerManifest();
    if (e2ee) {
      validateMetaSubmodule(manifest);
      buildMessengerE2EE(e2ee, manifest);
    }
    if (login) {
      // ── 8. Credential login helper ─────────────────────────────────────
      try {
        buildLoginHelper(login, manifest);
      } catch (err) {
        console.error(`[build-bridge] ❌ Login helper build failed: ${err.message}`);
        process.exit(1);
      }
    }
  }

  // ── Protocol v3 bridges ───────────────────────────────────────────────
  const coreBridges = present.filter((bridge) => bridge.kind === 'core');
  const coreChecksWanted = !fastBuild && (
    onlyNames.length === 0 ||
    onlyNames.includes(CORE_CHECK_NAME) ||
    selected.some((bridge) => bridge.kind === 'core')
  );
  if (coreChecksWanted) {
    try {
      checkBridgeCore();
    } catch (err) {
      console.error(`[build-bridge] ❌ bridge-core checks failed: ${err.message}`);
      process.exit(1);
    }
  }
  for (const bridge of coreBridges) {
    try {
      buildCoreBridge(bridge);
    } catch (err) {
      console.error(`[build-bridge] ❌ ${bridge.name} build failed: ${err.message}`);
      process.exit(1);
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`[build-bridge] ❌ Failed: ${err.message}`);
  process.exit(1);
}
