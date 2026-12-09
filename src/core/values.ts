/**
 * Checks on plain JavaScript values.
 */

/**
 * Tells whether a value is a non-null object, an array included.
 *
 * @param value - Anything.
 * @returns `true` for an object or array that is not `null`.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
