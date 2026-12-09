# 0001 — The library exports no stdio server of its own

Status: Superseded by 0010 · Date: 2026-09-01 · Decided by: the maintainer

## Context

The package runs beside a GraphQL server: mounted on a route in the same app, or as a process forwarding to a remote endpoint. Both are HTTP shapes. A stdio entry point means owning a lifecycle (process signals, stream teardown) the HTTP path never touches.

## Decision

No `createStdioServer()`. A caller who wants stdio passes `createMcpServerFactory` to `@cubicecho/mcp-host`'s `serveStdio` in one line; `_agents/docs/transports.md` shows how.

## Turned down

| Option | Why not |
| --- | --- |
| A `createStdioServer()` export | owns a process lifecycle for a shape that isn't the primary one |

## Consequences

Revisit only if the side-by-side model stops being the primary one. [0010](0010-a-command-serves-any-endpoint.md) added a command that serves stdio; the library API still has no stdio export.
