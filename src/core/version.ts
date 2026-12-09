/**
 * The package's own version, read from `package.json` at load time.
 *
 * The MCP server advertises a version during `initialize`, and hardcoding it
 * meant semantic-release could bump `package.json` while every published server
 * kept announcing the version it shipped with. `createRequire` resolves
 * `../../package.json` correctly both unbuilt (from `src/core/`) and built (from
 * `dist/core/`), and needs no `resolveJsonModule` — which `rootDir: ./src` would
 * reject anyway.
 */

import { createRequire } from 'node:module';

const requireJson = createRequire(import.meta.url);

/** Reported when `package.json` can't be read. */
const UNKNOWN_VERSION = '0.0.0';

/** This package's version, or {@link UNKNOWN_VERSION} if `package.json` can't be read. */
export const VERSION: string = readVersion();

/**
 * Reads the `version` field of this package's `package.json`.
 *
 * @returns The version string, or {@link UNKNOWN_VERSION} when the manifest cannot be read or has no version.
 */
function readVersion(): string {
  try {
    // Cast: `require` of JSON is untyped; the field is checked below.
    const pkg = requireJson('../../package.json') as { version?: string };
    return pkg.version ?? UNKNOWN_VERSION;
  } catch {
    // A bundler that inlined this module without the manifest alongside it.
    // A wrong-looking version is better than failing to start a server.
    return UNKNOWN_VERSION;
  }
}
