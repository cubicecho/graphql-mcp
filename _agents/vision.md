# Vision

What `@cubicecho/graphql-mcp` is for. This file lives at `_agents/vision.md`. It is the owner's statement of
purpose: change a goal or a non-goal only with their agreement. What the package is made of is in
[domain-model.md](domain-model.md); where its code is, in [map.md](map.md).

## Purpose

Let an AI agent use any GraphQL API through the Model Context Protocol, with the schema as the only source of
truth: no API needs an MCP server written for it by hand.

## Who uses it

| Who | Uses it to |
| --- | --- |
| A GraphQL server author | Mount an MCP endpoint beside their GraphQL server, so agents can call it as tools, and choose which fields are exposed and to whom |
| The cubicecho apps and services (telos, ethos, notes, task_server, symphony, agent-router, server-kit's `/mcp`) | Serve their GraphQL APIs to agents through one shared, tested projection |
| Someone with only an endpoint URL | Run `npx @cubicecho/graphql-mcp --endpoint <url>` and point an agent at any GraphQL API, with no code |
| An AI agent (the MCP client) | Discover what the API offers, find the field that answers a question, and run a valid document in few calls |

## Goals

- Every `Query` and `Mutation` root field becomes a tool described from the SDL: names, descriptions, argument
  types, defaults and deprecations come from the schema, never from hand-kept copies.
- A schema too large to list stays usable: the meta tools let an agent search, inspect, validate and run
  documents, and search answers with the path, the arguments and a document that validates.
- Nothing reaches the API that the server author didn't allow. Rules limit the generated tools and the
  `execute` meta tool alike, and mutations stay off unless allowed.
- Results are one JSON envelope an agent can parse on every outcome, failures included, and sized to fit a
  model's context.
- It runs beside an existing GraphQL server, in the same process or forwarding to a remote endpoint, on Node and
  fetch runtimes, for both MCP protocol eras.
- Few dependencies: the GraphQL-to-Zod mapping and the rest are written here unless a library is clearly worth
  it.

## Non-goals

What it deliberately does not do, and what does it instead.

- Not a GraphQL server or gateway: execution goes through the schema's own resolvers or an HTTP endpoint. Use
  your GraphQL server, or a gateway, for federation and caching.
- No free-form "write your own GraphQL" surface: generated or hand-written operation tools are the supported
  modes, and `graphql_execute` stays an opt-in escape hatch
  ([0007](decisions/0007-no-write-your-own-graphql-surface.md)).
- No subscriptions: MCP has no streaming tool shape to project them onto
  ([0003](decisions/0003-subscriptions-are-ignored.md)).
- No task support of its own: a host that wants MCP tasks installs the extension
  ([0006](decisions/0006-no-task-support-of-its-own.md)).
- No domain types in the code: the schema says what exists.
- No stdio server in the library API: the `graphql-mcp` command serves stdio, and a library caller passes the
  factory to `@cubicecho/mcp-host` ([0010](decisions/0010-a-command-serves-any-endpoint.md)).

## Stage

In use and published on npm, with semantic-release driving versions from commit messages. Several cubicecho
services depend on it, so a breaking change needs a major version and a migration note (`MIGRATING-5.md` is the
model), and every change keeps both graphql majors (16 and 17) and both protocol eras passing.
