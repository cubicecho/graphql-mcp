# Migrating to 4.0

4.0 moves to MCP SDK 2 through `@cubicecho/mcp-host`. Every handler now serves 2026-07-28 clients, and 2025-era
clients statelessly, from the same route. Tool generation, results and the options that shape them are unchanged.

## Dependencies

```sh
npm uninstall @modelcontextprotocol/sdk
npm install @cubicecho/mcp-host @modelcontextprotocol/server zod@^4.2
```

| 3.x peer | 4.0 peer |
| --- | --- |
| `@modelcontextprotocol/sdk` `>=1.12` | `@cubicecho/mcp-host` `^1` and `@modelcontextprotocol/server` `^2.4` |
| `zod` `^3.25 \|\| ^4.0` | `zod` `^4.2` |
| `graphql` `>=16 <18` | unchanged |

`@cubicecho/mcp-host` brings `@modelcontextprotocol/node` and `@modelcontextprotocol/client` as its own peers.
Import SDK types such as `McpServer` and `CallToolResult` from `@cubicecho/mcp-host`.

## Removed

| 3.x | 4.0 |
| --- | --- |
| `sessions` option on `createHttpHandler` / `createFetchHandler` | Gone; passing it throws. The 2026-07-28 protocol has no sessions, and every request gets its own server. |
| `SessionStore`, `MemorySessionDirectory`, `SESSION_OWNER_HEADER`, `Session`, `SessionDirectory`, `SessionOptions`, `ClosableTransport` | Gone with sessions. |
| `MemoryEventStore`, `eventStoreFactory`, `EventStore`, `EventId`, `StreamId`, `ReplayOption`, `ReplayOptions` | Gone with sessions. |
| `SESSION_DEFAULTS`, `REPLAY_DEFAULTS`, `LISTING_DEFAULTS` | Gone. Each tool's JSON Schema is now rendered once for every server, so there is no listing cache to size. |
| `connectServer(server, transport)` | `server.connect(transport)`: SDK 2 accepts a call with no `arguments`. For stdio, `serveStdio(createMcpServerFactory(options))` from `@cubicecho/mcp-host/stdio`, which serves both eras. |

## Changed

- **Mount with `app.all`.** A 2026-07-28 client opens `subscriptions/listen` with a `GET`.
- **`maxBodyBytes` defaults to 4 MiB** instead of no cap, and the SDK now reads the body.
- **The handler carries more.** `McpHttpHandler` has `fetch`, `notify` and `close()`; `McpFetchHandler` has
  `notify` and `close()`. `close()` no longer ends sessions, as there are none.
- **A call to an unknown or left-out tool is a protocol error** (`InvalidParams`, "Tool … not found"), not an
  `isError` result. That is SDK 2's answer.
- **The SDK's per-call context is SDK 2's `ServerContext`.** The `context` factory, a custom tool's `extra` and a
  `mapArgs` mapper's second argument now see `extra.http?.authInfo`, `extra.mcpReq.signal` and
  `extra.mcpReq._meta`. SDK 1's `extra.requestInfo`, `extra.sessionId` and `extra._meta` are gone: read headers
  in `contextFromRequest`, and `_meta` from `extra.mcpReq._meta`.
- **A custom tool without `inputSchema` is called as `(args, extra)`,** `args` being `{}`. In 3.x the SDK passed
  `extra` first.
- **A server's `onclose` that throws** is the SDK's to report now, as an unhandled rejection, since the SDK
  closes each server itself.

## Added

- **`extensions`**: `@cubicecho/mcp-host` `McpExtension` values, installed on every server a handler or
  `createMcpServerFactory` builds. Not with `serverFor` (build that server with `@cubicecho/mcp-host`'s
  `createMcpServer`), and `createServerFactory` refuses them.
- **`createMcpServerFactory(options, scopeFor?)`**: a factory for any `@cubicecho/mcp-host` door, with an optional
  per-request scope (`{ context, selection }`) chosen from the SDK's request context.
- **`http`** on both handlers: `legacy: 'reject'` to refuse 2025-era clients, `responseMode`, `keepAliveMs`,
  `maxSubscriptions`. **`onerror`** hears about failures a client sees only as a `500`.

## Unchanged

`contextFromRequest`, `toolsFor` and `serverFor` keep their names and signatures. On Node they still receive
the request your framework passed, `req.ip` included. `createServerFactory`, `createMcpServer`,
`registerGraphqlTools`, the tool options, the result envelope and `BAD_INPUT` / `BAD_TOOL_CONFIG` are as they
were.
