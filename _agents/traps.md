# Traps

Things in `@cubicecho/graphql-mcp` that have already caught someone. This file lives at `_agents/traps.md`.
Read the entries for the area you are about to change. When the code is fixed so a trap can no longer happen,
remove its entry.

## graphql 17 keeps an introspected default in `default`, not `defaultValue`

- **Symptom:** passes on graphql 16 and loses argument defaults on graphql 17, only for a schema built with
  `buildClientSchema` (what `loadSchema` and the command do). A field with an `Int! = 3` argument is left out
  of the selection, and descriptions drop the default.
- **Cause:** graphql 17 stores an argument's default as `arg.default = { literal }` or `{ value }`, leaves the
  deprecated `defaultValue` unset, and an introspected schema has no `astNode`.
- **Avoid it by:** reading a default only through `declaredDefault` or `isRequiredArgument`
  (`core/declared-default.ts`), never `defaultValue` or `default` directly. `declared-default.test.ts` runs on a
  client schema, so the graphql 17 CI leg covers it.
- **Where:** fixed in #58; `defaultJsonOf`, `defaultOf`, the selection and search examples all read through it.

## graphql 16 and 17 print differently

- **Symptom:** a test that asserts on printed GraphQL passes locally and fails on CI's graphql 17 leg.
- **Cause:** `print` spaces an object literal `{tag: "x"}` on 16 and `{ tag: "x" }` on 17, and prints an empty
  object as `{}` on 16 and `{  }` on 17. `defaultOf` puts that straight into a tool description.
- **Avoid it by:** asserting with a pattern that accepts either (`\{ *\}`), and running
  `npm install --no-save graphql@^17 && npm test` before pushing; the lockfile pins 16.
- **Where:** tool descriptions (`catalog/tools.ts`), the introspect overview (`runtime/meta.ts`).
