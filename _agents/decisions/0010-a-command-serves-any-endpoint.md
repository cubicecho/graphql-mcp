# 0010 — The package ships a `graphql-mcp` command that serves any endpoint

Status: Accepted · Date: 2026-12-08 · Decided by: the maintainer

## Context

Serving a remote GraphQL endpoint took about ten lines of glue code, rewritten by every app that wanted it. Of the alternatives compared, Apollo MCP Server cannot load a schema from a live endpoint and does not validate before executing, and blurrah/mcp-graphql sends the whole SDL on every overview.

## Decision

A `graphql-mcp` bin (`src/cli/`) introspects the endpoint (or reads `--schema`), and serves the meta tools by default over stdio or HTTP. It is a thin caller of the public API, and `loadSchema` is exported for apps. The library API still has no stdio export of its own.

## Turned down

| Option | Why not |
| --- | --- |
| Adopting Apollo MCP Server | no live-endpoint schema, no validation, 13–33k-character search answers |
| A separate package | the command is a few hundred lines over this package's own API |

## Consequences

Supersedes [0001](0001-no-stdio-convenience.md) for the command only. Schema re-polling, a federation `_service` fallback and prompts are left for later.
