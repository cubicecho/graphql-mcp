/**
 * The input schema a tool is registered with: it lists as the tool's Zod schema, and lets every value through.
 *
 * The SDK validates a call's arguments before the tool's callback runs and reports a failure as bare text, while every
 * other outcome here is the JSON envelope `result.ts` documents. So validation moves into the callback
 * (`checkArguments` in `runtime/handlers.ts`), and the schema the SDK holds only describes. Both halves go through the
 * public Standard Schema interface the SDK reads (`~standard.validate` and `~standard.jsonSchema`), never its internals.
 *
 * The JSON Schema is rendered once per Zod schema and target, and reused by every server that lists it. The SDK
 * renders `tools/list` afresh on each request, and stateless HTTP builds a server per request, so without this every
 * listing would convert every tool's schema again.
 */

import type { StandardSchemaWithJSON } from '@cubicecho/mcp-host';
import { PACKAGE_NAME } from '../core/consts.ts';
import type { AnyZodType } from '../core/zod-compat.ts';

/** A tool input schema that describes like Zod and passes every value on, as sent, for the callback to check. */
export type GatedInput = StandardSchemaWithJSON<unknown, unknown>;

/** The JSON Schema options the SDK passes when it lists a tool. */
type JsonSchemaOptions = Parameters<GatedInput['~standard']['jsonSchema']['input']>[0];

/** The JSON Schema target the SDK lists tools in, for rendering what a client sees outside a server. */
export const LISTED_TARGET = 'draft-2020-12';

const gated = new WeakMap<AnyZodType, GatedInput>();

/**
 * The gated form of a Zod object schema, built once per schema.
 *
 * @param schema - The schema the tool's arguments are checked against in its callback.
 * @returns A Standard Schema whose JSON Schema is `schema`'s and whose validation always succeeds.
 */
export function gatedInput(schema: AnyZodType): GatedInput {
  const known = gated.get(schema);
  if (known !== undefined) {
    return known;
  }
  const converter = schema['~standard'].jsonSchema;
  const rendered = new Map<string, Record<string, unknown>>();
  /**
   * Renders the schema for one target, once.
   *
   * @param direction - Input or output JSON Schema.
   * @param options - The target the SDK asks for.
   * @returns The rendered JSON Schema, shared by every caller.
   */
  const render = (direction: 'input' | 'output', options: JsonSchemaOptions): Record<string, unknown> => {
    const key = `${direction}:${String(options.target)}`;
    const cached = rendered.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const json = converter[direction](options);
    rendered.set(key, json);
    return json;
  };
  const input: GatedInput = {
    '~standard': {
      version: 1,
      vendor: PACKAGE_NAME,
      validate: (value) => ({ value }),
      jsonSchema: {
        input: (options) => render('input', options),
        output: (options) => render('output', options),
      },
    },
  };
  gated.set(schema, input);
  return input;
}

/**
 * The JSON Schema a client is shown for a tool's arguments, as the SDK lists it.
 *
 * @param schema - The tool's Zod object schema.
 * @returns The rendered JSON Schema.
 */
export function listedInputSchema(schema: AnyZodType): Record<string, unknown> {
  return gatedInput(schema)['~standard'].jsonSchema.input({ target: LISTED_TARGET });
}
