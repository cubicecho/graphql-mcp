/**
 * Turns a {@link GraphqlResult} into the `CallToolResult` an agent reads, shared by the generated tools (`server.ts`)
 * and the `execute` meta tool (`meta.ts`).
 *
 * A partial result is not a failure, so `isError` is set only when there are errors and no root field came back
 * non-null. Errors keep `message`, `path` and non-empty `extensions`, and lose `locations`, which point into a query
 * the agent never wrote. An oversized result is cut by dropping array elements from `data`, never by slicing the
 * serialized JSON, so the body always parses and `errors` and `note` survive.
 */

import type { CallToolResult } from '@cubicecho/mcp-host';
import { RESULT_DEFAULTS } from '../core/defaults.ts';
import { messageOf } from '../core/errors.ts';
import type { GraphqlError, GraphqlExecutor, GraphqlRequest, GraphqlResult } from '../core/types.ts';
import { isRecord } from '../core/values.ts';

/**
 * Truncates `value` to `maxChars`, appending a note that says how much was cut
 * and what to do about it.
 *
 * For **prose** bodies only (see {@link text}). This slices by character, so
 * applying it to serialized JSON cuts mid-token and yields something no client
 * can parse; {@link toCallToolResult} drops array elements from `data` instead.
 *
 * @param value - The text to clamp.
 * @param maxChars - Character budget.
 * @param [hint] - Optional extra advice appended to the note — {@link paginationHint}
 *   supplies one naming the field's paging argument.
 * @returns `value` unchanged when it fits, otherwise its first `maxChars` characters followed by the note.
 */
export function clamp(value: string, maxChars: number, hint?: string): string {
  const fits = value.length <= maxChars;
  if (fits) {
    return value;
  }
  const advice = adviceFor(hint);
  return `${value.slice(0, maxChars)}\n\n[truncated ${value.length - maxChars} of ${value.length} characters — ${advice}]`;
}

/**
 * What a truncation note tells the caller to do next.
 *
 * @param [hint] - Extra advice, such as the field's paging argument.
 * @returns The advice sentence, without a trailing period.
 */
function adviceFor(hint?: string): string {
  return `narrow the query or request fewer fields${hint ? `. ${hint}` : ''}`;
}

/**
 * Wraps a plain body as a (clamped) text tool result.
 *
 * @param body - The prose to return.
 * @param [maxChars] - Character budget before the body is clamped.
 * @returns A tool result holding the body as one text block.
 */
export function text(body: string, maxChars = RESULT_DEFAULTS.maxChars): CallToolResult {
  return { content: [{ type: 'text', text: clamp(body, maxChars) }] };
}

/** The line between a rejected document's errors and the SDL of the types they are about. */
const INVOLVED_TYPES_HEADING = 'Types involved:';

/** One type's SDL, as attached to a rejected document. */
export interface InvolvedType {
  /** The type's name, listed in the note when its SDL does not fit. */
  name: string;
  /** The SDL to show. */
  sdl: string;
}

/**
 * The error result for a document that failed validation: one line per message, then the SDL of the types the
 * errors are about.
 *
 * Types are added in order while they fit `maxChars`; a type that doesn't is skipped and named in a closing note,
 * so a smaller one after it can still be shown. The SDL is never cut mid-type.
 *
 * @param messages - The validation messages, at least one.
 * @param involved - The types the errors are about, most relevant first.
 * @param advice - What the closing note tells the caller to do about a type left out.
 * @param [maxChars] - Character budget for the whole body.
 * @returns A result with `isError` set.
 */
export function invalidDocumentResult(
  messages: readonly string[],
  involved: readonly InvolvedType[],
  advice: string,
  maxChars = RESULT_DEFAULTS.maxChars,
): CallToolResult {
  const listing = `Invalid document:\n${messages.map((message) => `- ${message}`).join('\n')}`;
  const budget = maxChars - listing.length - INVOLVED_TYPES_HEADING.length - RESULT_DEFAULTS.omittedNoteRoom;
  const shown: string[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const type of involved) {
    const cost = type.sdl.length + 2;
    const wouldOverflow = used + cost > budget;
    if (wouldOverflow) {
      omitted.push(type.name);
      continue;
    }
    shown.push(type.sdl);
    used += cost;
  }
  const parts = [listing];
  const hasShownTypes = shown.length > 0;
  if (hasShownTypes) {
    parts.push(`${INVOLVED_TYPES_HEADING}\n${shown.join('\n\n')}`);
  }
  const hasOmittedTypes = omitted.length > 0;
  if (hasOmittedTypes) {
    parts.push(`Also involved, left out for size: ${omitted.join(', ')}. ${advice}`);
  }
  return { content: [{ type: 'text', text: clamp(parts.join('\n\n'), maxChars) }], isError: true };
}

/**
 * What a result's `truncated` member says when `data` did not fit the budget.
 *
 * Counted in *array elements* anywhere under `data`, since that is the unit
 * actually dropped: a row of a collection, or a member of a nested list.
 */
export interface TruncationRecord {
  /** How many array elements were dropped. Absent when `data` went entirely. */
  droppedItems?: number;
  /** How many there were before dropping. */
  totalItems: number;
  /** Set when nothing could be kept and `data` was left out altogether. */
  dataOmitted?: true;
  /** What the agent can do about it, including any pagination hint. */
  advice: string;
}

const PARTIAL_NOTE = 'Partial result: some fields failed and are null in `data`; the rest is valid. See `errors`.';

/** How {@link toCallToolResult} and {@link toStructuredResult} fit a result into its budget. */
export interface ToolResultOptions {
  /**
   * Character budget for the serialized envelope; past it, array elements are dropped from `data`.
   *
   * @defaultValue `RESULT_DEFAULTS.maxChars`
   */
  maxChars?: number;
  /**
   * Advice added to the `truncated` record when the result is cut. {@link paginationHint} supplies one naming the
   * field's paging argument.
   */
  hint?: string;
}

/**
 * Wraps a GraphQL result as an MCP tool result. `isError` is set only when no usable data came back, so a partial
 * result stays usable and carries a `note` saying that some fields failed. Errors are condensed to `message`, `path`
 * and `extensions`. Over `maxChars`, array elements are dropped from `data` until the serialization fits and a
 * `truncated` member records what went, so the body stays parseable.
 *
 * @param result - The executor's GraphQL result.
 * @param [options] - The character budget and the truncation hint.
 * @returns A tool result whose one text block is the JSON envelope, with `isError` set as described above.
 */
export function toCallToolResult(
  result: GraphqlResult,
  { maxChars = RESULT_DEFAULTS.maxChars, hint }: ToolResultOptions = {},
): CallToolResult {
  const errors = result.errors ?? [];
  const hasData = hasUsableData(result.data);
  const hasErrors = errors.length > 0;
  const failed = hasErrors && !hasData;
  const isPartial = hasErrors && hasData;

  /** The envelope around whatever `data` survived, serialized. */
  const envelope = (data: unknown, truncated?: TruncationRecord): string => {
    const payload: Record<string, unknown> = {};
    if (data !== undefined) {
      payload.data = data;
    }
    if (hasErrors) {
      payload.errors = errors.map(condense);
    }
    if (isPartial) {
      payload.note = PARTIAL_NOTE;
    }
    if (truncated) {
      payload.truncated = truncated;
    }
    // Compact: indentation would spend a large share of `maxChars` and of the reader's context on whitespace.
    return JSON.stringify(payload);
  };

  const whole = envelope(result.data);
  const wholeFits = whole.length <= maxChars;
  const body = wholeFits ? whole : shrink(envelope, result.data, maxChars, hint);
  return { content: [{ type: 'text', text: body }], isError: failed };
}

/**
 * {@link toCallToolResult} with the envelope also attached as `structuredContent`, for a tool that registers
 * `resultEnvelopeSchema` as its output schema. A failed result (`isError`) gets none, as the SDK does not validate it.
 *
 * `structuredContent` is parsed back from the text body, so the two never disagree, truncation included, and a
 * value JSON would rewrite (a `Date`, a class instance) arrives as the JSON the text carries.
 *
 * @param result - The executor's GraphQL result.
 * @param [options] - The character budget and the truncation hint, as for {@link toCallToolResult}.
 * @returns The tool result, with `structuredContent` unless `isError` is set.
 */
export function toStructuredResult(result: GraphqlResult, options: ToolResultOptions = {}): CallToolResult {
  const plain = toCallToolResult(result, options);
  const [block] = plain.content;
  const getsNoStructuredContent = plain.isError || block?.type !== 'text';
  if (getsNoStructuredContent) {
    return plain;
  }
  return { ...plain, structuredContent: JSON.parse(block.text) };
}

/**
 * Fits the envelope into `maxChars` by dropping array elements from `data`. Every array is capped at the same length,
 * found by bisection, so the result keeps the shape that was asked for instead of showing one full collection and one
 * empty one. If even an empty `data` does not fit, `data` is left out and the errors stay attached. If the diagnostics
 * alone exceed the budget, the body stays whole and parseable and misses the budget.
 *
 * @param envelope - Serializes a `data` value and an optional truncation record into the body.
 * @param data - The result's `data` before any cut.
 * @param maxChars - Character budget for the serialized body.
 * @param [hint] - Extra advice for the `truncated` record, such as the paging argument.
 * @returns The body with the highest array cap that fits, or a body without `data` when no cap fits.
 */
function shrink(
  envelope: (data: unknown, truncated?: TruncationRecord) => string,
  data: unknown,
  maxChars: number,
  hint?: string,
): string {
  const advice = adviceFor(hint);
  const totalItems = countItems(data);

  let low = 0;
  let high = longestArray(data);
  let best: string | undefined;
  while (low <= high) {
    const keep = Math.floor((low + high) / 2);
    const { capped, dropped } = capArrays(data, keep);
    // A cap that drops nothing yields the oversized body we already rejected.
    const droppedSome = dropped > 0;
    const candidate = droppedSome ? envelope(capped, { droppedItems: dropped, totalItems, advice }) : envelope(capped);
    const fitsAfterDropping = candidate.length <= maxChars && droppedSome;
    if (fitsAfterDropping) {
      best = candidate;
      low = keep + 1;
    } else {
      high = keep - 1;
    }
  }
  return best ?? envelope(undefined, { dataOmitted: true, totalItems, advice });
}

/** A JSON value with its arrays capped, and how many elements the cap dropped. */
interface Capped {
  /** The capped copy. */
  capped: unknown;
  /** How many array elements were dropped, anywhere under the value. */
  dropped: number;
}

/**
 * `value` with every array under it cut to `keep` elements, counting what went.
 *
 * @param value - The JSON value to cap.
 * @param keep - The most elements any array may keep.
 * @returns A capped copy and the number of elements dropped. A value that is neither an array nor a plain object is
 *   returned as it is, with nothing dropped.
 */
function capArrays(value: unknown, keep: number): Capped {
  if (Array.isArray(value)) {
    const items = value.slice(0, keep).map((item) => capArrays(item, keep));
    return {
      capped: items.map((item) => item.capped),
      dropped: items.reduce((total, item) => total + item.dropped, Math.max(0, value.length - keep)),
    };
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, capArrays(item, keep)] as const);
    return {
      capped: Object.fromEntries(entries.map(([key, item]) => [key, item.capped])),
      dropped: entries.reduce((total, [, item]) => total + item.dropped, 0),
    };
  }
  return { capped: value, dropped: 0 };
}

/**
 * Total array elements anywhere under `value` — the unit {@link capArrays} drops.
 *
 * @param value - The JSON value to count under.
 * @returns The number of elements across all arrays, or 0 when there are none.
 */
function countItems(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((total, item) => total + countItems(item), value.length);
  }
  if (isPlainObject(value)) {
    return Object.values(value).reduce<number>((total, item) => total + countItems(item), 0);
  }
  return 0;
}

/**
 * The longest array anywhere under `value` — the upper bound for the bisection.
 *
 * @param value - The JSON value to search.
 * @returns The length of the longest array, or 0 when there are none.
 */
function longestArray(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((longest, item) => Math.max(longest, longestArray(item)), value.length);
  }
  if (isPlainObject(value)) {
    return Object.values(value).reduce<number>((longest, item) => Math.max(longest, longestArray(item)), 0);
  }
  return 0;
}

/**
 * Whether `value` is a JSON object rather than an array or a scalar. A custom
 * executor can return anything, and walking a `Date` or a class instance field
 * by field would rewrite it into something the caller never returned.
 *
 * @param value - The value to test.
 * @returns `true` when the prototype is `Object.prototype` or `null`.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

/**
 * A request as a *caller* writes one: `variables` may be omitted.
 *
 * {@link GraphqlRequest} keeps `variables` required so an executor never has to
 * check for it, which is the right guarantee for the implementer but noise for
 * a custom tool running a document that takes none. {@link runExecutor} fills
 * the gap in.
 */
export type ExecutorRequest = Omit<GraphqlRequest, 'variables'> & {
  variables?: Record<string, unknown>;
};

/**
 * Runs `request` through `executor`, turning a thrown error into a GraphQL-shaped
 * `{ errors }` result.
 *
 * Executors throw for reasons that have nothing to do with the schema — the
 * endpoint is down, `fetch` rejected, a custom executor has a bug — and an
 * uncaught throw reaches the SDK, which renders the bare message as the tool's
 * text body. That body is documented as parseable JSON, so a client handling a
 * network outage would hit a `JSON.parse` failure instead of the error it came
 * for. Catching here keeps every tool result the same shape.
 *
 * @param executor - Where the operation runs.
 * @param request - The GraphQL request to run.
 * @returns The executor's result, or a result with one error message when the executor throws.
 */
export async function runExecutor(executor: GraphqlExecutor, request: ExecutorRequest): Promise<GraphqlResult> {
  try {
    return await executor({ ...request, variables: request.variables ?? {} });
  } catch (cause) {
    return { errors: [{ message: messageOf(cause, 'The GraphQL executor failed.') }] };
  }
}

/**
 * Resolves a call's context, then runs `request` through `executor` with it, turning a thrown or rejected context
 * into an `{ errors }` result as {@link runExecutor} does for the executor.
 *
 * A missing or expired token is the usual reason a context factory throws, and that is the failure a client most
 * needs to read in the parseable body. The executor is not called when the context fails.
 *
 * @param executor - Where the operation runs.
 * @param request - The GraphQL request to run, without its context.
 * @param resolveContext - Derives the call's context; it may throw or reject.
 * @returns The executor's result, or a result with one error message when the context or the executor fails.
 */
export async function runWithContext(
  executor: GraphqlExecutor,
  request: Omit<ExecutorRequest, 'context'>,
  resolveContext: () => unknown,
): Promise<GraphqlResult> {
  let context: unknown;
  try {
    context = await resolveContext();
  } catch (cause) {
    return { errors: [{ message: messageOf(cause, 'The GraphQL context could not be resolved.') }] };
  }
  return runExecutor(executor, { ...request, context });
}

/**
 * Whether `data` holds anything the agent can use: at least one non-null root
 * field. `null`/absent `data` is a top-level or transport failure, and
 * `{ field: null }` — what a nullable root field yields when its resolver throws
 * — is just as empty despite being a present object.
 *
 * @param data - The result's `data` member.
 * @returns `false` when `data` is `null`, absent, or holds only `null` root fields.
 */
function hasUsableData(data: Record<string, unknown> | null | undefined): boolean {
  const isAbsent = data === null || data === undefined;
  if (isAbsent) {
    return false;
  }
  return Object.values(data).some((value) => value !== null);
}

/**
 * Keeps the parts of a GraphQL error an agent can act on.
 *
 * Empty containers are dropped, not just absent ones: graphql-js initialises
 * `extensions` to `{}` on every `GraphQLError`.
 *
 * @param error - The error as the executor reported it.
 * @returns A new error with `message`, plus `path` and `extensions` when they are not empty.
 */
function condense(error: GraphqlError): GraphqlError {
  const condensed: GraphqlError = { message: error.message };
  const hasPath = (error.path?.length ?? 0) > 0;
  if (hasPath) {
    condensed.path = error.path;
  }
  const { extensions } = error;
  const hasExtensions = isRecord(extensions) && Object.keys(extensions).length > 0;
  if (hasExtensions) {
    condensed.extensions = extensions;
  }
  return condensed;
}
