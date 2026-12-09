/**
 * The output schema a tool registers when results carry `structuredContent`: the JSON envelope `toCallToolResult`
 * writes, with `data` made deep-nullable.
 *
 * Deep-nullable because a partial result is not an error, so it is validated, and a server may null any field it
 * failed to resolve, a non-null one included. Every key the envelope can carry is described, `truncated` and a missing
 * `data` among them, so a clamped result validates too.
 */

import { z } from 'zod';
import type { AnyZodType } from '../core/zod-compat.ts';

/**
 * Makes a schema accept `null` at every position: the value itself, each object field, each array element and each
 * union member, all the way down.
 *
 * Objects become loose, so a key the schema does not name is let through rather than refused. A leaf (scalar, enum,
 * literal, `unknown`) is kept as it is and only made nullable. A field's description is carried over.
 *
 * A pipe, such as a `scalars` mapping written with `.transform()`, is replaced by its input side: `structuredContent`
 * is the JSON body parsed, so it holds the wire value the transform would start from, and a transform has no JSON
 * Schema, so leaving it in would make the SDK fail the whole tool listing. A bare transform becomes `unknown`.
 *
 * @param schema - The schema to loosen, such as a descriptor's `outputSchema`.
 * @returns A schema that accepts everything `schema` accepts, plus `null` anywhere.
 */
export function deepNullable(schema: z.core.$ZodType): AnyZodType {
  // A schema from outside zod's classic API has no methods to rebuild it with, so it is only made nullable.
  return schema instanceof z.ZodType ? rebuilt(schema).nullable() : z.nullable(schema);
}

/**
 * The schema with its containers rebuilt over deep-nullable children, not yet nullable itself.
 *
 * @param schema - The schema to rebuild.
 * @returns The rebuilt schema, carrying `schema`'s description.
 */
function rebuilt(schema: AnyZodType): AnyZodType {
  const inner = rebuiltContainer(schema);
  const { description } = schema;
  const hasNoDescriptionToCarry = inner === schema || description === undefined;
  if (hasNoDescriptionToCarry) {
    return inner;
  }
  return inner.describe(description);
}

/**
 * Rebuilds a container schema (object, array, union, nullable or optional wrapper) over deep-nullable children, and
 * replaces a pipe or transform with the wire value it reads.
 *
 * @param schema - The schema to rebuild.
 * @returns The rebuilt container, or `schema` itself for a leaf.
 */
function rebuiltContainer(schema: AnyZodType): AnyZodType {
  if (schema instanceof z.ZodPipe) {
    const input = schema.in;
    return input instanceof z.ZodType ? rebuilt(input) : z.unknown();
  }
  if (schema instanceof z.ZodTransform) {
    return z.unknown();
  }
  if (schema instanceof z.ZodNullable) {
    const inner = schema.unwrap();
    return inner instanceof z.ZodType ? rebuilt(inner) : schema;
  }
  if (schema instanceof z.ZodOptional) {
    return deepNullable(schema.unwrap()).optional();
  }
  if (schema instanceof z.ZodObject) {
    return z.looseObject(
      Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => [key, deepNullable(field)])),
    );
  }
  if (schema instanceof z.ZodArray) {
    return z.array(deepNullable(schema.element));
  }
  if (schema instanceof z.ZodUnion) {
    const [first, ...rest] = schema.options.map(deepNullable);
    return first ? z.union([first, ...rest]) : schema;
  }
  return schema;
}

/** One condensed GraphQL error, as `toCallToolResult` writes it. */
const ERROR_SCHEMA = z.looseObject({
  message: z.string(),
  path: z.array(z.union([z.string(), z.number()])).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

/** The `truncated` record of a result whose `data` did not fit its budget. */
const TRUNCATED_SCHEMA = z.looseObject({
  droppedItems: z.number().optional(),
  totalItems: z.number(),
  dataOmitted: z.literal(true).optional(),
  advice: z.string(),
});

/**
 * The schema of the whole result envelope around a tool's `data`: `data` deep-nullable and absent when truncation
 * left it out, then the optional `errors`, `note` and `truncated` members.
 *
 * @param dataSchema - What the result's `data` holds when nothing failed: an object keyed by the root fields.
 * @returns A loose object schema for the envelope.
 */
export function resultEnvelopeSchema(dataSchema: AnyZodType): AnyZodType {
  return z.looseObject({
    data: deepNullable(dataSchema).optional(),
    errors: z.array(ERROR_SCHEMA).optional(),
    note: z.string().optional(),
    truncated: TRUNCATED_SCHEMA.optional(),
  });
}
