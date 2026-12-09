# 0011 — Tool results are compact JSON

Status: Accepted · Date: 2026-12-08 · Decided by: the maintainer

## Context

Results were pretty-printed with two-space indentation, which about doubled their size in an agent's context for no gain to a model reading them.

## Decision

`output/result.ts` writes `JSON.stringify(payload)` with no indentation. Released as a `feat`, since every tool's output changed.

## Turned down

| Option | Why not |
| --- | --- |
| Pretty-printed JSON | about twice the characters for the same data |

## Consequences

A person reading a raw result sees one line; clients that display results can format them.
