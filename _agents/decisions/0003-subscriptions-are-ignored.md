# 0003 — Subscriptions are not projected into tools

Status: Accepted · Date: 2026-09-01 · Decided by: the maintainer

## Context

MCP has no streaming-subscription tool shape, so there is nothing to project a `Subscription` field onto. A tool that can only ever return one event misrepresents the field.

## Decision

Subscription fields are dropped from tool generation, and the `execute` meta tool refuses them explicitly, which is the honest failure.

## Turned down

| Option | Why not |
| --- | --- |
| A tool that returns the first event | misrepresents what the field does |

## Consequences

Revisit if MCP grows a streaming result shape.
