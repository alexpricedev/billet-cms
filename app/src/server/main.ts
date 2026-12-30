import { ensureIdentitiesView } from "./database/identity-view";
import { runMigrations } from "./database/migrate";
import { setIpSource } from "./middleware/client-ip";
import { setTimeoutSource } from "./middleware/idle-timeout";
import { apiRoutes } from "./routes/api";
import { appRoutes, videoUploadRoutes } from "./routes/app";
import { mcpRoutes } from "./routes/mcp";
import { initAssets, warnOnMissingDevBundles } from "./services/assets";
import { closeDatabase } from "./services/database";
import { startJobs } from "./services/jobs";
import { linksSupported, log, prettyLogs } from "./services/logger";
import { limitBodies, refuseLargeBody } from "./utils/body-limit";
import { validateEnv } from "./utils/env";
import { render500 } from "./utils/errors";
import { handleFallback } from "./utils/fallback";
import { MAX_SERVER_BODY_BYTES } from "./utils/request-body";
import {
  handleGuarded,
  secureRoutes,
  withSecurityHeaders,
} from "./utils/security-headers";
import { registerShutdown } from "./utils/shutdown";
import { startupLines } from "./utils/startup";

validateEnv();
await runMigrations();
// After migrations, before serving. Sign-in reads users through this view
// (`services/auth.ts`), so it is created at boot so a site's deploy finds it
// waiting — and skipped while the CMS is deployed before its site, because a
// view over a `users` table that doesn't exist yet is an error.
await ensureIdentitiesView();
await initAssets();
await warnOnMissingDevBundles();

// Not awaited: the boot runs (the cleanup sweep) go alongside the first
// requests rather than delaying the listen.
const stopJobs = startJobs();

const server = Bun.serve({
  port: Number(process.env.PORT),
  idleTimeout: 30,
  // Sized for a video, which only `videoUploadRoutes` may send. Everything else
  // is held to `MAX_REQUEST_BODY_BYTES` by `limitBodies`, so an oversized body
  // is still refused with a 413 before it is buffered.
  maxRequestBodySize: MAX_SERVER_BODY_BYTES,
  routes: {
    // The MCP endpoint and its OAuth discovery surface are machine-facing and
    // live outside `secureRoutes`: they answer JSON-RPC errors, not the CMS's
    // HTML 500, and nothing may buffer their streams. The consent pages inside
    // it opt back in to `handleGuarded`. See `routes/mcp.ts`.
    ...limitBodies({
      ...mcpRoutes,
      ...secureRoutes({
        ...appRoutes,
        ...apiRoutes,
      }),
    }),
    // The one place a larger body is accepted: they check who is asking before
    // they read it, and never hold it in memory.
    ...secureRoutes(videoUploadRoutes),
  },
  async fetch(req) {
    return (
      (await refuseLargeBody(req)) ?? (await handleGuarded(req, handleFallback))
    );
  },
  // Last-resort backstop for anything the guarded pipeline doesn't catch (e.g.
  // an error thrown in routing itself). Overriding Bun's default also stops its
  // dev error page — which can leak a stack trace — from ever being served. No
  // request is available here, so headers are stamped without compression.
  error() {
    try {
      return withSecurityHeaders(render500());
    } catch {
      return new Response("Internal Server Error", {
        status: 500,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  },
});

// The rate limiter can't key on the socket address until it can reach
// requestIP, which only exists on the server instance.
setIpSource(server);
setTimeoutSource(server);

registerShutdown({ stopJobs, server, db: { close: closeDatabase } });

// Number(PORT) only when Bun reports no port, which it does for a unix socket.
const pretty = prettyLogs();
for (const line of startupLines({
  port: server.port ?? Number(process.env.PORT),
  pretty,
  links: linksSupported(),
})) {
  if (pretty) {
    log.line(line);
  } else {
    log.info("server", line);
  }
}
