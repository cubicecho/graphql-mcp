# Serve any endpoint from the command line

Serve a GraphQL API you don't run as MCP tools with the `graphql-mcp` command, with no code: point it at the endpoint, add headers, and pick the tools and the transport.

- [Run it](#run-it)
- [Options](#options)
- [Headers and secrets](#headers-and-secrets)
- [Over HTTP](#over-http)

## Run it

```sh
npx @cubicecho/graphql-mcp --endpoint https://countries.trevorblades.com/
```

It introspects the endpoint at startup, then serves over stdio. Add it to an MCP client the same way, for example in Claude Code:

```sh
claude mcp add countries -- npx @cubicecho/graphql-mcp --endpoint https://countries.trevorblades.com/
```

Every operation is sent to the endpoint with [`createHttpExecutor`](executors-and-context.md#over-http). What it prints for a person goes to stderr, since stdout carries the protocol.

## Options

| Option | Does |
| --- | --- |
| `--endpoint <url>` | The GraphQL endpoint. Required |
| `--schema <file>` | Reads the schema from SDL, or from introspection JSON when the name ends `.json`, instead of introspecting the endpoint. For an endpoint that refuses introspection |
| `--header <name=value>` | A header on every request, introspection included. Repeat it; `name: value` works too |
| `--allow-mutations` | Lets tools run mutations. Without it `graphql_execute` refuses them and no mutation tool is listed |
| `--structured-content` | Generated tools list a typed output schema and answer with `structuredContent` ([results](results.md#structured-content)). Off by default. The meta tools list none, so on `--surface meta` it only prints a warning |
| `--surface <surface>` | `meta`, the default: the four [schema-exploration tools](meta-tools.md), which suit a schema of any size. `generated`: [one tool per root field](tools-from-fields.md). `both` |
| `--transport <name>` | `stdio`, the default, or `http` |
| `--port`, `--host` | Where `http` listens: port 3000 on 127.0.0.1 unless given |

## Headers and secrets

Headers come from three places, merged with later ones winning:

1. `GRAPHQL_MCP_HEADERS_FILE`, the path of a file of header lines, for a secret mounted as a file.
2. `GRAPHQL_MCP_HEADERS`, header lines in the environment.
3. `--header` flags.

A header line is `name=value` or `name: value`, one per line. Names are case-insensitive, so `Authorization` and `authorization` are one header.

```sh
GRAPHQL_MCP_HEADERS='authorization=Bearer abc123' npx @cubicecho/graphql-mcp --endpoint https://api.example.com/graphql
```

## Over HTTP

```sh
npx @cubicecho/graphql-mcp --endpoint https://api.example.com/graphql --transport http --port 4000
```

- MCP is served at `/mcp`, on both protocol eras, like [`createHttpHandler`](transports.md#node). Any other path is a `404`.
- A caller's own `Authorization` header is sent to the endpoint in place of a configured one, so each caller acts as itself. The other configured headers still go.
- It listens on 127.0.0.1 unless `--host` says otherwise. Anyone who can reach the port can use the configured headers.

To do the same in code, with other options, use [`loadSchema`](executors-and-context.md#a-schema-from-the-endpoint) and `createHttpHandler`.
