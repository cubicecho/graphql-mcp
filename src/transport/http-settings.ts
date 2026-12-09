/**
 * What the Node and fetch doors share without either importing the other: the settings passed through to
 * `@cubicecho/mcp-host`, and the refusal of the removed `sessions` option. Kept free of `node:` imports so the fetch
 * door loads on any runtime.
 */

import type { HttpHostSettings } from '@cubicecho/mcp-host';
import { packageError } from '../core/errors.ts';

/** The door's settings this package passes through to `@cubicecho/mcp-host`; the body cap is `maxBodyBytes`. */
export type HttpSettings = Partial<Omit<HttpHostSettings, 'maxRequestBodyBytes'>>;

/**
 * Refuses the 3.x `sessions` option, which a JavaScript caller or a cast could still pass.
 *
 * @param options - The handler options as given.
 * @throws When `sessions` is present.
 */
export function refuseSessions(options: object): void {
  const passesSessions = 'sessions' in options && options.sessions !== undefined;
  if (passesSessions) {
    throw packageError(
      'the sessions option was removed in 4.0: the 2026-07-28 protocol has no sessions, and 2025-era clients are ' +
        'served statelessly. Remove it; see MIGRATING-4.md.',
    );
  }
}
