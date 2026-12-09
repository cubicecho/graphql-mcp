# 0006 — graphql-mcp has no task support of its own

Status: Accepted · Date: 2026-12-05 · Decided by: the maintainer

## Context

Nearly every GraphQL field answers in one round trip, and a mutation that starts a long job already returns a handle the schema defines, so a generated tool has nothing a task id would add.

## Decision

A host that wants tasks (`io.modelcontextprotocol/tasks`) installs the extension through `extensions`. `wrapTool` sees every generated tool's call, so the host owns the task's lifecycle.

## Turned down

| Option | Why not |
| --- | --- |
| A per-field `taskSupport` option | the schema's own handles already cover long jobs |

## Consequences

Revisit if a schema's own fields need to run as tasks and an extension cannot tell which ones from the tool descriptor.
