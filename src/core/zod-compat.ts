/**
 * The Zod types and metadata helpers the package builds schemas with.
 *
 * `ZodTypeAny` is the core `$ZodType`, which has no `.parse` or `.describe`, and `ZodRawShape` is read-only, which
 * rejects a shape built by assignment. Import {@link AnyZodType} and {@link ZodShape} from here instead of from `zod`;
 * `z` itself is fine to import anywhere.
 */

import type { ZodType } from 'zod';

/** Any Zod schema with `.parse` and `.describe`. Use it instead of `ZodTypeAny`. */
export type AnyZodType = ZodType;

/**
 * A Zod "raw shape" — field name → schema — mutable, so shapes can be built up
 * by assignment. Use it instead of `ZodRawShape`.
 */
export type ZodShape = Record<string, AnyZodType>;

/**
 * Names a schema, so a JSON Schema render that hoists it into `definitions` keys it by that name instead of by
 * position (`__schema0`).
 *
 * The name is carried by a clone that `.meta()` returns, so use the return value.
 *
 * @param schema - The schema to name.
 * @param name - The id the schema is hoisted under in `definitions`.
 * @returns The named clone.
 */
export function withName<T extends AnyZodType>(schema: T, name: string): T {
  return schema.meta({ id: name });
}

/**
 * Advertises a value as the schema's JSON Schema `default`, without making Zod apply it.
 *
 * Zod's `.default(v)` would substitute the value at parse time and put it into the GraphQL `variables`, making this
 * package decide the default instead of the server. Apply it after any nullability wrapping, so the keyword lands on
 * the property rather than inside one branch of an `anyOf`. Like {@link withName} it returns a clone, so store the
 * return value.
 *
 * @param schema - The schema to annotate.
 * @param value - The default to advertise, as the JSON a caller would send.
 * @returns The annotated clone.
 */
export function withDefault<T extends AnyZodType>(schema: T, value: unknown): T {
  return schema.meta({ default: value });
}
