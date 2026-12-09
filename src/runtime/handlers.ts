/**
 * Checks a tool call's arguments inside the tool's callback, so a rejection comes back as the same JSON envelope as
 * every other outcome instead of the SDK's bare-text validation error. The SDK holds a gated schema that lists the
 * real one and lets every value through (`input/gated-input.ts`); this is where the real one is applied.
 */

import type { CallToolResult } from '@cubicecho/mcp-host';
import { messageOf } from '../core/errors.ts';
import type { GraphqlError } from '../core/types.ts';
import { isRecord } from '../core/values.ts';
import type { AnyZodType } from '../core/zod-compat.ts';
import { toCallToolResult } from '../output/result.ts';

/** The `extensions.code` values this package puts on the errors it raises. */
export const ErrorCode = {
  /** Argument validation failed: the caller can fix its arguments and retry. */
  BadInput: 'BAD_INPUT',
  /**
   * The server's own configuration produced a call that cannot be sent. Distinct from `BadInput` because the two ask
   * for opposite responses: retrying with other arguments cannot help.
   */
  BadToolConfig: 'BAD_TOOL_CONFIG',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * `extensions.code` on an error raised by argument validation.
 *
 * @deprecated Use `ErrorCode.BadInput`; removed in the next major.
 */
export const BAD_INPUT = ErrorCode.BadInput;

/**
 * `extensions.code` on an error the *caller* cannot fix: the server's own
 * configuration produced a call that cannot be sent.
 *
 * Distinct from {@link ErrorCode.BadInput} because the two ask for opposite responses. An
 * agent that reads `BAD_INPUT` should adjust its arguments and retry; an agent
 * that reads this should stop, because retrying its own arguments cannot
 * possibly help.
 *
 * @deprecated Use `ErrorCode.BadToolConfig`; removed in the next major.
 */
export const BAD_TOOL_CONFIG = ErrorCode.BadToolConfig;

/**
 * Parses a call's arguments against the tool's schema.
 *
 * Async to honour a schema with an async refinement.
 *
 * @param schema - The tool's Zod object schema.
 * @param args - The arguments as sent; the SDK passes `{}` for a call that sent none.
 * @param maxChars - Character budget for the rendered error body.
 * @returns The parsed arguments, or a `failure` carrying one `BAD_INPUT` error per issue.
 */
export async function checkArguments(
  schema: AnyZodType,
  args: unknown,
  maxChars: number,
): Promise<{ args: Record<string, unknown> } | { failure: CallToolResult }> {
  const parsed = await schema.safeParseAsync(args ?? {});
  if (parsed.success) {
    // Cast: every tool schema here is a Zod object schema, so a successful parse is an object.
    return { args: parsed.data as Record<string, unknown> };
  }
  return { failure: toCallToolResult({ errors: inputErrors(parsed.error) }, maxChars) };
}

/** The parts of a Zod issue an error is made from. */
interface ZodIssue {
  message: string;
  path?: ReadonlyArray<PropertyKey>;
}

/**
 * Tells whether a value has the parts of a Zod issue an error is made from.
 *
 * @param value - One entry of a `ZodError`'s `issues`.
 * @returns `true` when it has a string `message` and, if any, an array `path`.
 */
function isZodIssue(value: unknown): value is ZodIssue {
  return (
    isRecord(value) && typeof value.message === 'string' && (value.path === undefined || Array.isArray(value.path))
  );
}

/**
 * A Zod failure as GraphQL-shaped errors: one per issue, so a call that got two
 * arguments wrong is told about both rather than only the first (which is all
 * the SDK's message carries).
 *
 * @param error - The error from a failed parse, normally a `ZodError`.
 * @returns One `BAD_INPUT` error per issue, or a single one when the error carries no issues.
 */
function inputErrors(error: unknown): GraphqlError[] {
  const issues = isRecord(error) && Array.isArray(error.issues) ? error.issues.filter(isZodIssue) : [];
  const hasNoIssues = issues.length === 0;
  if (hasNoIssues) {
    return [
      {
        message: messageOf(error, 'The arguments were rejected.'),
        extensions: { code: ErrorCode.BadInput },
      },
    ];
  }
  return issues.map((issue) => {
    const where = argumentPath(issue.path);
    return {
      message: where ? `${issue.message} at \`${where}\`` : issue.message,
      extensions: { code: ErrorCode.BadInput },
    };
  });
}

/**
 * A Zod issue path as an agent would write it: `steps[0].order`.
 *
 * @param path - The keys and indexes leading to the rejected value.
 * @returns The rendered path, or an empty string when the path is missing or empty.
 */
function argumentPath(path: ReadonlyArray<PropertyKey> | undefined): string {
  if (!path?.length) {
    return '';
  }
  return path.reduce<string>((rendered, key) => {
    if (typeof key === 'number') {
      return `${rendered}[${key}]`;
    }
    return rendered ? `${rendered}.${String(key)}` : String(key);
  }, '');
}
