/**
 * after-pack.js - runs after electron-builder packs the app (afterPack), and after it signs the macOS app (afterSign,
 * at the end of this file).
 *
 * On Windows: uses rcedit to embed the correct icon and version metadata
 * into the main Electron executable, because electron-builder's built-in
 * icon injection requires signAndEditExecutable=true (which also triggers
 * code signing). This script provides the icon embedding without signing.
 *
 * On macOS/Linux: nothing to do after packing - icons are handled by the bundle format.
 */

'use strict';

const path  = require('path');
const fs    = require('fs');
const { spawnSync } = require('child_process');

module.exports = async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context;

  if (electronPlatformName !== 'win32') return;

  // Path to the unpacked .exe
  const productName = packager.appInfo.productName;
  const exePath = path.join(appOutDir, `${productName}.exe`);

  if (!fs.existsSync(exePath)) {
    console.warn(`[after-pack] exe not found at ${exePath}, skipping icon embed`);
    return;
  }

  const iconPath = path.resolve(__dirname, '../resources/icons/icon.ico');
  if (!fs.existsSync(iconPath)) {
    console.warn(`[after-pack] icon.ico not found at ${iconPath}, skipping`);
    return;
  }

  try {
    const { rcedit } = require('rcedit');
    const pkg    = require('../package.json');

    await rcedit(exePath, {
      icon: iconPath,
      'version-string': {
        ProductName:      pkg.build.productName || pkg.name,
        // Tên hiện ở Task Manager, Ứng dụng khởi động, Trình trộn âm lượng, hộp thoại tường lửa: giữ ngắn "Deplao"
        // (trước đây là cả câu mô tả trong package.json). Dev: scripts/patch-electron-icon.js cũng dùng productName.
        FileDescription:  pkg.build.productName || pkg.name,
        CompanyName:      'Deplao',
        LegalCopyright:   `Copyright © ${new Date().getFullYear()} Deplao`,
        OriginalFilename: `${productName}.exe`,
      },
      'file-version':    pkg.version,
      'product-version': pkg.version,
    });

    console.log(`[after-pack] ✅ Icon & version metadata embedded into ${productName}.exe`);
  } catch (err) {
    console.error('[after-pack] ❌ rcedit failed:', err.message);
    // Non-fatal - build continues without icon embed
  }
};

/**
 * macOS: makes in-app updates possible without an Apple certificate.
 *
 * Squirrel installs a new build only if it satisfies the signing rule ("designated requirement") of the running one. The
 * default rule of an ad-hoc signature names that exact build, so every later build is refused. This signs the outer app
 * once more with a rule that only asks for the app id: builds signed here accept each other.
 *  - Every release needs it, and `appId` must never change: people on a build without it have to install by hand again.
 *  - Only the outer .app: `mac.requirements` would put the rule on the nested helpers too and break their signature.
 *  - With an Apple certificate (`mac.identity` no longer "-") the certificate gives the rule and this does nothing.
 */
module.exports.afterSign = async function afterSign(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  if (electronPlatformName !== 'darwin' || packager.platformSpecificBuildOptions.identity !== '-') return;

  const appPath = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  const rule = `designated => identifier "${packager.appInfo.macBundleIdentifier}"`;
  codesign('--force', '--sign', '-', '--preserve-metadata=entitlements,flags', '--requirements', `=${rule}`, appPath);
  codesign('--verify', '--deep', '--strict', appPath);
  if (!codesign('--display', '--requirements', '-', appPath).includes(rule)) {
    throw new Error(`[after-sign] ${appPath} does not carry the rule: ${rule}`);
  }
  console.log(`[after-sign] ✅ ${path.basename(appPath)} signed with the rule: ${rule}`);
};

/** Runs codesign and returns what it printed (it writes to both streams). A failure stops the build. */
function codesign(...args) {
  const run = spawnSync('codesign', args, { encoding: 'utf8' });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  if (run.error || run.status !== 0) {
    throw new Error(`[after-sign] codesign ${args[0]} failed: ${run.error ? run.error.message : output.trim()}`);
  }
  return output;
}
