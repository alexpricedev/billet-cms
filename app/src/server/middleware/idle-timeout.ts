type TimeoutSource = { timeout(req: Request, seconds: number): void };

// Like `client-ip.ts`: the server that owns a request's timer doesn't exist
// until `Bun.serve()` returns, so main.ts hands it over right after.
let source: TimeoutSource | null = null;

export const setTimeoutSource = (next: TimeoutSource | null): void => {
  source = next;
};

/** The longest idle time Bun allows a connection, in seconds. */
const LONGEST_IDLE_SECONDS = 255;

/**
 * Let this request's connection sit idle for longer than the server's default.
 *
 * A video that has arrived is then checked and sent to the bucket, and nothing
 * crosses the browser's connection while that happens. The 30 seconds every
 * other route gets would cut a slow bucket off after the work was done. Call it
 * only once the request is known to be from someone signed in.
 */
export const allowSlowResponse = (req: Request): void => {
  source?.timeout(req, LONGEST_IDLE_SECONDS);
};
