#!/usr/bin/env node
/**
 * The `graphql-mcp` command: serves a GraphQL endpoint as MCP tools. Run `graphql-mcp --help` for the options.
 */

import { messageOf } from '../core/errors.ts';
import { runCli } from './serve.ts';

// stdout carries the protocol under stdio, so everything for a person goes to stderr.
const io = { log: (text: string) => console.error(text) };

try {
  const running = await runCli(process.argv.slice(2), process.env, io);
  const stop = (): void => {
    void running?.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  console.error(messageOf(error, 'graphql-mcp: failed to start'));
  process.exitCode = 1;
}
