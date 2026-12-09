# 0008 — The search index is built once per server factory

Status: Accepted · Date: 2026-12-08 · Decided by: the maintainer

## Context

Ranked search needs an index of every type, field, argument, input field and enum value. Building it costs 50–100 ms on the benchmark's generated schemas of about 170 types, against 2–3 ms a search, and a fresh server is built per request.

## Decision

`prepareServer` builds the index once, beside the descriptors, and passes it to `buildMetaTools` as `searchIndex`. It is built from the schema alone and filtered by the rules at search time, so it has neither a cache key nor one caller's view to leak. A direct `buildMetaTools` caller without one gets an index built on the first search.

## Turned down

| Option | Why not |
| --- | --- |
| Building per call | 50–100 ms on every search |
| A lazy memo keyed on the schema | the cache [0002](0002-meta-tools-are-not-memoized.md) turned down |

## Consequences

Every factory with the search meta tool pays the build at startup, also when no agent searches.
