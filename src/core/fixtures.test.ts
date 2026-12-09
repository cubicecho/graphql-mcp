/**
 * Shared test fixture: a small "todos" schema (the example from the brief) built
 * as an executable schema via graphql-js's `buildSchema` + a resolver root, so
 * tests can run real operations with no extra dependencies. Nested fields
 * resolve through graphql-js's default field resolver (plain property access).
 *
 * This file is named `*.test.ts` only so it sits alongside the suites; it
 * registers no tests of its own.
 */

import http from 'node:http';
import { buildSchema, type GraphQLField, type GraphQLOutputType, type GraphQLSchema, graphql, Source } from 'graphql';
import { z } from 'zod';
import type { McpFieldExtensions } from '../catalog/tools.ts';
import type { ZodShape } from '../core/zod-compat.ts';
import { listedInputSchema } from '../input/gated-input.ts';

export const TODO_SDL = /* GraphQL */ `
  "A user in the system"
  type User {
    "The unique id for the user, a UUID"
    id: String!
    "The list of todos this user has created."
    todos: [Todo!]!
  }

  "A todo entity, able to be marked as completed"
  type Todo {
    "The unique id for the todo, a UUID"
    id: String!
    "If the todo is complete or not."
    completed: Boolean!
    "A textual description of what the todo is."
    description: String!
    "The user who created this todo."
    createdBy: User!
  }

  input CreateTodoInput {
    "Who the todo belongs to."
    userId: String!
    "What the todo is about."
    description: String!
  }

  enum TodoStatus {
    OPEN
    DONE
  }

  type Query {
    "Fetch a single todo by id."
    todo(id: String!): Todo
    "List every todo, optionally filtered by status."
    todos(status: TodoStatus): [Todo!]!
  }

  type Mutation {
    "Create a new todo for a user."
    createTodo(input: CreateTodoInput!): Todo!
    "Mark a todo completed (or not)."
    setCompleted(id: String!, completed: Boolean!): Todo
  }
`;

interface TodoRecord {
  id: string;
  completed: boolean;
  description: string;
  userId: string;
}

/** Builds the executable todo schema with an in-memory store seeded with `seed`. */
export function makeTodoSchema(seed: TodoRecord[] = defaultSeed()): {
  schema: GraphQLSchema;
  root: Record<string, unknown>;
  store: TodoRecord[];
} {
  const store = [...seed];
  const schema = buildSchema(TODO_SDL);

  const present = (todo: TodoRecord) => ({
    ...todo,
    createdBy: { id: todo.userId, todos: store.filter((t) => t.userId === todo.userId) },
  });

  const root = {
    todo: ({ id }: { id: string }) => {
      const found = store.find((t) => t.id === id);
      return found ? present(found) : null;
    },
    todos: ({ status }: { status?: string }) => {
      const filtered =
        status === 'DONE'
          ? store.filter((t) => t.completed)
          : status === 'OPEN'
            ? store.filter((t) => !t.completed)
            : store;
      return filtered.map(present);
    },
    createTodo: ({ input }: { input: { userId: string; description: string } }) => {
      const todo: TodoRecord = {
        id: `todo-${store.length + 1}`,
        completed: false,
        description: input.description,
        userId: input.userId,
      };
      store.push(todo);
      return present(todo);
    },
    setCompleted: ({ id, completed }: { id: string; completed: boolean }) => {
      const found = store.find((t) => t.id === id);
      if (!found) {
        return null;
      }
      found.completed = completed;
      return present(found);
    },
  };

  return { schema, root, store };
}

/**
 * Sets `extensions.mcp` on a root field of `schema`. graphql-js extension
 * objects are plain objects that are only `Readonly` at the type level, so a
 * cast-and-assign is enough for tests.
 */
export function setMcpExtensions(
  schema: GraphQLSchema,
  root: 'Query' | 'Mutation',
  fieldName: string,
  mcp: McpFieldExtensions,
): void {
  const field = rootField(schema, fieldName, root);
  (field as { extensions: Record<string, unknown> }).extensions = {
    ...field.extensions,
    mcp,
  };
}

function defaultSeed(): TodoRecord[] {
  return [
    { id: 'todo-1', completed: false, description: 'write the wrapper', userId: 'user-1' },
    { id: 'todo-2', completed: true, description: 'read the brief', userId: 'user-1' },
  ];
}

/**
 * Hand-written operations over {@link TODO_SDL}, for the `operations` surface.
 *
 * Deliberately exercises the awkward parts: a two-line leading comment, a
 * per-variable comment (the one kind of prose GraphQL gives an operation no
 * syntax for), an enum default, an operation with no comment at all, a
 * mutation, and a fragment defined in a *separate* source so cross-file
 * resolution is covered by anything that uses this.
 */
export const TODO_OPERATIONS = new Source(
  `# List every todo on the board.
# Pass \`status\` to narrow it.
query listTodos(
  # Only todos in this state.
  $status: TodoStatus = OPEN
) {
  todos(status: $status) { ...TodoFields }
}

query oneTodo($id: String!) {
  todo(id: $id) { ...TodoFields completed }
}

# Create a todo and hand back just its id.
mutation addTodo($input: CreateTodoInput!) {
  createTodo(input: $input) { id }
}
`,
  'todos.graphql',
);

/** The fragment {@link TODO_OPERATIONS} references, in a source of its own. */
export const TODO_FRAGMENTS = new Source(
  `fragment TodoFields on Todo {
  id
  description
}
`,
  'fragments.graphql',
);

/** The tools {@link makeTodoSchema}'s schema generates, sorted by name. */
export const TODO_TOOL_NAMES: readonly string[] = ['create_todo', 'set_completed', 'todo', 'todos'];

/** A tool result as the suites read it: text blocks, and whether it failed. */
export interface TextResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

/**
 * The text of a tool result's first block.
 *
 * @param result - A tool result, as a handler or client returned it.
 * @returns The text, or `''` when the result has no text block.
 */
export function bodyOf(result: unknown): string {
  if (typeof result === 'object' && result !== null && 'content' in result && Array.isArray(result.content)) {
    const first: unknown = result.content[0];
    if (typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string') {
      return first.text;
    }
  }
  return '';
}

/**
 * The JSON body of a tool result, parsed.
 *
 * @param result - A tool result whose first block is JSON.
 * @returns The parsed body.
 */
export function payloadOf(result: unknown) {
  return JSON.parse(bodyOf(result));
}

/**
 * A tool result's `isError` flag, as it was sent.
 *
 * @param result - A tool result, as a handler or client returned it.
 * @returns The flag, or `undefined` when the result does not carry one.
 */
export function isErrorOf(result: unknown): boolean | undefined {
  return typeof result === 'object' && result !== null && 'isError' in result && typeof result.isError === 'boolean'
    ? result.isError
    : undefined;
}

/**
 * Finds one tool by name.
 *
 * @param tools - Tools or descriptors, anything with a `name`.
 * @param name - The tool's name.
 * @returns The tool; throws when no tool has that name.
 */
export function named<T extends { name: string }>(tools: readonly T[], name: string): T {
  const found = tools.find((tool) => tool.name === name);
  if (!found) {
    throw new Error(`fixture: no tool named ${name} in ${tools.map((tool) => tool.name).join(', ')}`);
  }
  return found;
}

/**
 * Finds one root field of a schema.
 *
 * @param schema - The schema.
 * @param name - The field's name.
 * @param root - The root type it is on.
 * @returns The field; throws when the root type or the field is missing.
 */
export function rootField(
  schema: GraphQLSchema,
  name: string,
  root: 'Query' | 'Mutation' = 'Query',
): GraphQLField<unknown, unknown> {
  const type = root === 'Query' ? schema.getQueryType() : schema.getMutationType();
  const field = type?.getFields()[name];
  if (!field) {
    throw new Error(`fixture: no ${root}.${name} field`);
  }
  return field;
}

/**
 * The return type of one `Query` field.
 *
 * @param sdl - The schema, as SDL.
 * @param field - The field's name.
 * @returns The field's type.
 */
export function fieldType(sdl: string, field: string): GraphQLOutputType {
  return rootField(buildSchema(sdl), field).type;
}

/**
 * An input shape rendered as JSON Schema, the way a client sees it in the tool listing.
 *
 * @param shape - The tool's input shape.
 * @returns The rendered JSON Schema, as JSON text.
 */
export function renderedInput(shape: ZodShape): string {
  return JSON.stringify(listedInputSchema(z.object(shape)));
}

/**
 * Serves `listener` on a free port of the loopback interface.
 *
 * @param listener - Answers each request.
 * @returns The server's origin (`http://127.0.0.1:<port>`) and a closer.
 */
export async function listenOn(listener: http.RequestListener): Promise<{ origin: string; close: () => void }> {
  const server = http.createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('fixture: the server is not listening on a port');
  }
  return { origin: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}

/**
 * A real GraphQL endpoint over the todo fixture, on a free port.
 *
 * @returns The endpoint's URL, the headers of each request it received, and a closer.
 */
export async function graphqlUpstream(): Promise<{
  url: string;
  headers: http.IncomingHttpHeaders[];
  close: () => void;
}> {
  const { schema, root } = makeTodoSchema();
  const headers: http.IncomingHttpHeaders[] = [];
  const { origin, close } = await listenOn((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      headers.push(req.headers);
      const { query, variables } = JSON.parse(raw);
      const result = await graphql({ schema, source: query, variableValues: variables, rootValue: root });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    });
  });
  return { url: `${origin}/graphql`, headers, close };
}

/**
 * A fetch target that sends each of the client's requests to a real HTTP server.
 *
 * @param url - Where MCP is served.
 * @returns The target for `@cubicecho/mcp-host/testing`'s connectors.
 */
export function overHttp(url: URL): { fetch(request: Request): Promise<Response> } {
  return {
    fetch: async (request) =>
      fetch(url, {
        method: request.method,
        headers: request.headers,
        body: request.method === 'GET' ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      }),
  };
}

/**
 * A `fetch` that answers every request with one body, recording the requests it was sent.
 *
 * @param body - The response text, sent as is.
 * @param status - The response status; its status text is the standard one.
 * @returns The fake, and the requests it saw.
 */
export function fakeFetch(body: string, status = 200): { fetch: typeof fetch; seen: Request[] } {
  const seen: Request[] = [];
  const fake: typeof fetch = async (input, init) => {
    seen.push(new Request(input, init));
    return new Response(body, {
      status,
      statusText: http.STATUS_CODES[status],
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: fake, seen };
}
