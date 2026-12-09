# 0009 — `graphql_search` ranks with MiniSearch (BM25)

Status: Accepted · Date: 2026-12-08 · Decided by: the maintainer

## Context

Substring search found 0 of 42 benchmark questions when the agent typed a phrase, and 36 of 42 at 3.3k median characters over 143 calls when it searched one term at a time. Apollo MCP Server's search found 29 of 42 at 3.6k median and up to 33k characters.

## Decision

A MiniSearch index with field boosts (name, output type, parent, arguments, description) over every schema member; hits are credited to the fields that use them and grouped by entry point, and substring matches stay as a fallback. MiniSearch is a new runtime dependency, approved for this.

## Turned down

| Option | Why not |
| --- | --- |
| A hand-written BM25, as in agent-core's `preselect.ts` | MiniSearch is small and already proven in mcp-skills-manager |
| Substring search only | 0/42 for phrases |
| Embeddings | the remaining misses are vocabulary; an agent's synonyms covered most of them |

## Consequences

60 of 62 questions are found at about 750 characters median (`npm run bench:search -- --remote`). The benchmark is the measure for any later change.
