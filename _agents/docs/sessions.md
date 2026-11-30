# Sessions

Keep a server alive per client with `sessions`, for progress notifications and server-sent streams, with resuming, and what running more than one instance takes.

- [Turn them on](#turn-them-on)
- [Context in a session](#context-in-a-session)
- [Resume a dropped stream](#resume-a-dropped-stream)
- [More than one instance](#more-than-one-instance)
- [A session directory](#a-session-directory)

Both handlers are stateless by default, so any instance answers any call. Stay stateless unless the server has to send something unprompted.

## Turn them on

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import express from 'express';
import { schema } from './schema.js';

const handler = createHttpHandler({
  schema,
  sessions: {
    idleTimeoutMs: 5 * 60 * 1000, // the default
    maxSessions: 1000, // the default. At the cap, the least recently used is closed
    enableJsonResponse: false, // the default is SSE. Set true behind a buffering proxy
  },
});

const app = express();
app.use(express.json());
app.all('/mcp', handler); // all: GET opens the stream and DELETE ends the session
app.listen(4000);

process.on('SIGTERM', () => {
  void handler.close(); // ends every session and its streams
});
```

`sessions: true` takes every default. The client initializes once, gets an `Mcp-Session-Id`, and later requests reach the same server. An unknown or expired id is answered `404`, which tells a client to initialize again. Expired sessions are swept on the next lookup, not on a timer. `handler.close()` does nothing when stateless.

## Context in a session

`contextFromRequest` is given the request that started the session, for every call in it, and with `toolsFor` its value is kept for the session. A later request with another token runs with the first one's context. To check each call, use the `context` factory:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  sessions: true,
  context: (extra: unknown) => {
    const { requestInfo } = extra as RequestHandlerExtra<ServerRequest, ServerNotification>;
    return { authorization: requestInfo?.headers.authorization };
  },
});
```

## Resume a dropped stream

A client that loses its stream reconnects with `Last-Event-ID`, and is sent what came after. Each session buffers its events in memory for that:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  sessions: { replay: { maxEventsPerStream: 64, maxStreams: 4 } }, // the defaults
});
```

- A client that missed more than `maxEventsPerStream` is answered `400`, never a stream with a gap.
- The most held in memory is `maxSessions × maxStreams × maxEventsPerStream` messages.
- `replay: false` turns resuming off.
- A function returns a store per session, for one that outlives the process. `EventStore` is its interface. Give each session its own, since a shared one lets a client replay another's events.

## More than one instance

A session is a live connection and cannot move between processes.

| Deployment | Do |
| --- | --- |
| Stateless | Nothing. Scale it |
| Sessions, one process | Nothing |
| Sessions behind a load balancer | Route on `Mcp-Session-Id`: put the instance in the id with `generateSessionId`, or look it up in a shared directory |
| Cloudflare Workers | One Durable Object per session, or stay stateless |

## A session directory

It records which instance holds a session, never the session. It makes a misrouted request explain itself. Instead of a bare `404`, the answer names the holder:

```http
HTTP/1.1 404 Not Found
Mcp-Session-Owner: web-2

{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found on this instance; it is held by 'web-2'"},"id":null}
```

```ts
import { createHttpHandler, type SessionDirectory } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

interface Redis {
  set(key: string, value: string, options: { EX: number }): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

export function makeHandler(redis: Redis) {
  const directory: SessionDirectory = {
    // Called when a session starts and on each use, so it refreshes the expiry.
    claim: async (id, owner) => {
      await redis.set(`mcp:${id}`, owner, { EX: 600 });
    },
    // Must not throw: that rejects the request.
    owner: async (id) => {
      const owner = await redis.get(`mcp:${id}`).catch(() => null);
      return owner ?? undefined;
    },
    release: async (id) => {
      await redis.del(`mcp:${id}`);
    },
  };
  return createHttpHandler({ schema, sessions: { directory, instanceId: process.env.HOSTNAME } });
}
```

`instanceId` defaults to a random UUID. Set it to something you can route on and are willing to disclose, since a misrouted client is told it. Give claims an expiry longer than `idleTimeoutMs`, so that an instance that died does not own its sessions forever. `MemorySessionDirectory` is for tests: instances do not share memory.
