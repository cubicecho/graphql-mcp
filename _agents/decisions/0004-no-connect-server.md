# 0004 — There is no `connectServer` in 4.0

Status: Accepted · Date: 2026-12-04 · Decided by: the maintainer

## Context

`connectServer` existed to fill in a missing `arguments` on `tools/call` and `prompts/get`, which SDK 1 rejected. SDK 2 accepts the call.

## Decision

A server you connect yourself uses `server.connect(transport)`; stdio and HTTP go through `@cubicecho/mcp-host`.

## Turned down

| Option | Why not |
| --- | --- |
| Keeping `connectServer` | it rewrote requests the SDK now accepts, through private SDK fields |

## Consequences

Revisit only if a client again needs a rewrite the SDK will not do.
