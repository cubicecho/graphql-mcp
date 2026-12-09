# 0007 — There is no "write your own GraphQL" surface (#31)

Status: Accepted · Date: 2026-12-05 · Decided by: the maintainer

## Context

Two modes are supported: generated tools, or hand-written operation tools beside a chosen set of generated ones. Both give each tool a fixed, reviewed operation and its own annotations.

## Decision

`graphql_execute` stays an opt-in escape hatch and does not grow into a surface of its own: no schema in its description, no read/write split, no document limits and no one-line preset.

## Turned down

| Option | Why not |
| --- | --- |
| An execute-first surface with presets | loses the fixed, reviewed operation per tool |

## Consequences

Revisit only if a consumer cannot be served by generated or hand-written tools.
