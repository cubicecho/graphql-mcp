# Search benchmark fixtures

Schemas the search benchmark runs against. Each is a copy, so a change in its source project does not move the
numbers. Replace one only on purpose, and say so in the commit.

| File | Source | Copied from | Shape |
| --- | --- | --- | --- |
| `library.graphql` | written for the benchmark | — | small and hand-written: enums, a sort, an input filter, two mutations |
| `symphony.graphql` | [cubicecho/symphony](https://github.com/cubicecho/symphony) `schema.graphql` (MIT) | `9659dd2`, 2026-12-08 | hand-written app API, many custom mutations |
| `telos.graphql` | [cubicecho/telos](https://github.com/cubicecho/telos) `server/__generated__/schema.graphql` (MIT) | `129e6ef`, 2026-12-04 | drizzle-graphql generated: CRUD per entity, `where:` filter inputs |
| `task-server.graphql` | [cubicecho/task_server](https://github.com/cubicecho/task_server) `schema.graphql` (MIT) | `47fc4ce`, 2026-12-08 | drizzle-graphql generated plus hand-written queries, 35 enums |

`--remote` adds two public APIs, introspected at run time and never committed: countries.trevorblades.com and
graphql.anilist.co (`../remote.ts`).
