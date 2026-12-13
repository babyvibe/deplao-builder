/**
 * Locate a bridge executable (Go binary) for the protocol v3 bridges.
 *
 * Lookup order (same as the Messenger lookup in FacebookUtils):
 *   1. environment variable override (returned as is);
 *   2. process.resourcesPath root, then one nested folder level (electron-builder extraResources);
 *   3. development build folders: src/<devDir>/build/ resolved from both the raw-TS layout
 *      (src/services/bridges) and the compiled layout (dist-electron/src/services/bridges).
 */
import fs from 'fs';
import path from 'path';

/** File name of the executable on this platform (adds .exe on Windows). */
export function bridgeBinaryName(baseName: string): string {
  return process.platform === 'win32' ? `${baseName}.exe` : baseName;
}

/**
 * @param baseName executable name without extension, e.g. "deplao-whatsapp-bridge"
 * @param envVar   environment variable that overrides the lookup, e.g. "DEPLAO_WHATSAPP_BIN"
 * @param devDirs  dev source folders under src/ (e.g. "bridge-whatsapp") or absolute build folders
 */
export function findBridgeBinary(baseName: string, envVar: string, devDirs: string[] = []): string | null {
  const override = process.env[envVar];
  if (override) return override;

  const binaryName = bridgeBinaryName(baseName);

  const resourcesPath = (process as any).resourcesPath as string | undefined;
  if (resourcesPath) {
    const bundled = path.join(resourcesPath, binaryName);
    if (fs.existsSync(bundled)) return bundled;
    try {
      for (const entry of fs.readdirSync(resourcesPath, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(resourcesPath, entry.name, binaryName);
        if (fs.existsSync(nested)) return nested;
      }
    } catch { /* ignore readdir errors */ }
  }

  for (const dir of devDirs) {
    const candidates = path.isAbsolute(dir)
      ? [path.join(dir, binaryName)]
      : [
        // raw TS: src/services/bridges -> src/<dir>/build/
        path.join(__dirname, '..', '..', dir, 'build', binaryName),
        // compiled: dist-electron/src/services/bridges -> <root>/src/<dir>/build/
        path.join(__dirname, '..', '..', '..', '..', 'src', dir, 'build', binaryName),
      ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}
