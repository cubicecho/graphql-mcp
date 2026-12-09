# 0002 — The meta tools recompute from the schema on every call

Status: Accepted · Date: 2026-09-01 · Decided by: the maintainer

## Context

`graphql_introspect` and `graphql_search` look like an obvious cache. On a 2,000-type schema the overview costs 2.6 ms and a full-miss search 3.2 ms; at 5,000 types, 5.7 ms and 8.6 ms. Minting a server and registering its tools costs 32.7 ms per request at 2,000 root fields.

## Decision

No cache. A cache would shave about 3 ms off a 33 ms path, and would have to key on the rule matcher (a closure) as well as the schema, or serve one caller's filtered view to another.

## Turned down

| Option | Why not |
| --- | --- |
| A per-schema cache of answers | complexity and a stale-result bug surface for no measurable gain |

## Consequences

If this is revisited, the per-request server minting is the number to attack; issue #16 did that and found the cost was the SDK's per-request `tools/list` rendering, now shared by `handlers.ts`. The search index is the exception that fits this reasoning: [0008](0008-search-index-built-once-per-factory.md).
