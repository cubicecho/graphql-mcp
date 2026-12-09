#!/usr/bin/env node
/**
 * The `graphql-mcp` command: serves a GraphQL endpoint as MCP tools. Run `graphql-mcp --help` for the options.
 */

import { ERROR_PREFIX, messageOf } from '../core/errors.ts';
import { ExitCode, runCli, stopWithin } from './serve.ts';

// stdout carries the protocol under stdio, so everything for a person goes to stderr.
const io = { log: (text: string) => console.error(text) };

try {
  const running = await runCli(process.argv.slice(2), process.env, io);
  let isStopping = false;
  const stop = (): void => {
    // A second signal while stopping means the person won't wait.
    if (isStopping) {
      process.exit(ExitCode.Failed);
    }
    isStopping = true;
    if (running) {
      void stopWithin(running, io.log).then((code) => process.exit(code));
    }
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  console.error(messageOf(error, `${ERROR_PREFIX}failed to start`));
  process.exitCode = ExitCode.Failed;
}
