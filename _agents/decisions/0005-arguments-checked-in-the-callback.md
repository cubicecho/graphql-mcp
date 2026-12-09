# 0005 — Arguments are checked in the tool's callback, not by the SDK

Status: Accepted · Date: 2026-12-04 · Decided by: the maintainer

## Context

The SDK answers a bad call with bare text before the callback runs, and every other outcome here is the JSON envelope. It also renders every tool's JSON Schema afresh on each `tools/list`.

## Decision

The SDK is handed a Standard Schema that lists the Zod schema and passes every value through (`input/gated-input.ts`), and `checkArguments` applies the Zod schema in the callback. The same gate renders each tool's JSON Schema once for every server.

## Turned down

| Option | Why not |
| --- | --- |
| Plain Zod schemas registered with the SDK | bare-text failures, and 36 ms against 8.7 ms for an in-process `tools/list` on a 150-tool schema |

## Consequences

Every outcome is the same envelope, and stateless HTTP stays cheap without touching the SDK's private handler table.
