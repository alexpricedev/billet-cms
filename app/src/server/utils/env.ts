import { log } from "../services/logger";

const REQUIRED = [
  "DATABASE_URL",
  "CRYPTO_PEPPER",
  "PORT",
  "APP_NAME",
  "APP_URL",
  "SITE_APP_URL",
];

// APP_URL, SITE_URL and SITE_APP_URL are all parsed with `new URL()` at request
// time, so a malformed value is a throw on every page render rather than a
// warning. The protocol check is not pedantry: `new URL("mailto:x")` parses
// happily and its `.origin` is the literal string "null", which would ship
// canonicals reading "null/cms". In production `http:` is rejected too — a
// plaintext canonical is a duplicate-content and mixed-content signal, and the
// same origin is what the CSRF check validates the request `Origin` against.
// Dev and test stay on http://localhost.
export const urlProblem = (key: string, value: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return `${key} must be an absolute URL including the scheme (got "${value}")`;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `${key} must use http:// or https:// (got "${value}")`;
  }

  if (parsed.protocol === "http:" && process.env.NODE_ENV === "production") {
    return `${key} must use https:// in production (got "${value}")`;
  }

  return null;
};

// CRYPTO_PEPPER keys every HMAC in the app — session id hashes, CSRF secrets,
// handoff and preview tokens, MCP credentials. Presence used to be the only
// check, so a one-character value or the .env.example placeholder booted
// and keyed all of that off a guessable string. 32 characters is the floor
// (`bun run generate:pepper` emits 64); the placeholder is refused by name so
// it can't slip through by being long enough.
export const PEPPER_MIN_LENGTH = 32;
const PEPPER_PLACEHOLDER = "something-random";

export const pepperProblem = (value: string): string | null => {
  if (value === PEPPER_PLACEHOLDER) {
    return "CRYPTO_PEPPER is still the .env.example placeholder — run `bun run generate:pepper`";
  }
  if (value.length < PEPPER_MIN_LENGTH) {
    return `CRYPTO_PEPPER must be at least ${PEPPER_MIN_LENGTH} characters (got ${value.length}) — run \`bun run generate:pepper\``;
  }
  return null;
};

// A database on another host is reached over a network, and without `sslmode`
// in the URL the driver connects in plaintext: every session hash and
// email address crosses that network readable. A warning rather than a refusal,
// because a database alone with the app on a private network is a legitimate
// choice — and `sslmode=disable` written into the URL says it was one, which is
// the difference between a decision and an oversight. Local sockets and
// loopback never leave the machine and are exempt.
const LOCAL_DATABASE_HOSTS = new Set(["", "localhost", "127.0.0.1", "[::1]"]);

export const databaseTlsProblem = (url: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // The driver reports a malformed URL in its own words at connect time.
    return null;
  }
  if (LOCAL_DATABASE_HOSTS.has(parsed.hostname)) {
    return null;
  }
  if (parsed.searchParams.has("sslmode")) {
    return null;
  }
  return `DATABASE_URL connects to ${parsed.hostname} without sslmode — traffic to the database is unencrypted. Add ?sslmode=verify-full, or sslmode=disable to record that plaintext on this network is deliberate`;
};

/**
 * Refuse to boot on a missing or malformed environment.
 *
 * `exit` defaults to `process.exit` (the process really stops in production);
 * tests inject a recorder so they can assert the refusal without taking the
 * runner down, the same seam `registerShutdown` uses.
 */
export function validateEnv(exit: (code: number) => void = process.exit): void {
  const isProduction = process.env.NODE_ENV === "production";
  const missing: string[] = [];

  for (const key of REQUIRED) {
    if (!process.env[key]) {
      missing.push(key);
    }
  }

  if (missing.length > 0) {
    log.error("env", `Missing required variables: ${missing.join(", ")}`);
    log.error(
      "env",
      "Set these in your .env file or environment before starting the server",
    );
    exit(1);
  }

  // A weak pepper is fatal where it matters and loud everywhere else: a dev
  // checkout with a short value keeps booting, but says so on every start.
  const pepperIssue = pepperProblem(process.env.CRYPTO_PEPPER ?? "");
  if (pepperIssue) {
    if (isProduction) {
      log.error("env", pepperIssue);
      exit(1);
    }
    log.warn("env", pepperIssue);
  }

  if (isProduction) {
    const tlsIssue = databaseTlsProblem(process.env.DATABASE_URL ?? "");
    if (tlsIssue) {
      log.warn("env", tlsIssue);
    }
  }

  // APP_URL is the origin CSRF validation compares against and — via siteUrl()
  // in services/seo.ts — the canonical origin for canonicals, Open Graph tags,
  // the sitemap and JSON-LD. One bad value now breaks all of them, so it is
  // fatal at boot rather than at first render.
  const appUrlProblem = urlProblem("APP_URL", process.env.APP_URL as string);
  if (appUrlProblem) {
    log.error("env", appUrlProblem);
    exit(1);
  }

  // SITE_URL is optional: absent means the canonical origin follows APP_URL,
  // which is right unless the marketing domain and the app domain differ. Set,
  // it is held to the same rule. Blank counts as absent, matching siteUrl() —
  // an empty value is what a copied-out `SITE_URL=` line or a variable cleared
  // on a host that keeps the key leaves behind, and refusing to boot over it
  // would contradict the fallback the rest of the code already applies.
  const configuredSiteUrl = process.env.SITE_URL?.trim();
  if (configuredSiteUrl) {
    const siteUrlProblem = urlProblem("SITE_URL", configuredSiteUrl);
    if (siteUrlProblem) {
      log.error("env", siteUrlProblem);
      exit(1);
    }
  }

  // SITE_APP_URL is the site's own Billet app, where CMS sign-in happens, and it
  // is required: the CMS has no sign-in of its own, so with no site URL it can
  // sign nobody in at all. A missing or blank value is named here rather than
  // left to a service that boots cleanly and then dead-ends every signed-out
  // visit. It is held to the same URL rule as APP_URL, so a bare host or a
  // non-http(s) scheme is fatal too.
  const configuredSiteAppUrl = process.env.SITE_APP_URL?.trim();
  if (!configuredSiteAppUrl) {
    log.error(
      "env",
      "SITE_APP_URL is required — set it to the site's Billet app origin (for example https://example.com)",
    );
    exit(1);
  } else {
    const siteAppUrlProblem = urlProblem("SITE_APP_URL", configuredSiteAppUrl);
    if (siteAppUrlProblem) {
      log.error("env", siteAppUrlProblem);
      exit(1);
    }
  }

  // AUTH_MODE has no place here: the CMS has no sign-in of its own. Signing in
  // always goes through the site — its login, then a single-use handoff token
  // the CMS spends — so whichever mode the site runs is the site's business.

  // TRUST_PROXY decides whose word the rate limiter takes for the client
  // address (see middleware/client-ip.ts). A typo is worth refusing to boot
  // over for the same reason any boolean flag is: "ture" silently means "off",
  // and off behind a proxy collapses every client into one rate-limit bucket.
  if (
    process.env.TRUST_PROXY !== undefined &&
    !["true", "false"].includes(process.env.TRUST_PROXY)
  ) {
    log.error(
      "env",
      `TRUST_PROXY must be one of: true, false (got "${process.env.TRUST_PROXY}")`,
    );
    exit(1);
  }

  if (process.env.TRUST_PROXY === "true") {
    log.info(
      "env",
      "Trusting x-forwarded-for from the proxy for rate limiting",
    );
  }

  // A typo here would hide the Videos screen without saying why.
  const videoUploads = process.env.VIDEO_UPLOADS_ENABLED;
  if (videoUploads !== undefined && !["true", "false"].includes(videoUploads)) {
    log.error(
      "env",
      `VIDEO_UPLOADS_ENABLED must be one of: true, false (got "${videoUploads}")`,
    );
    exit(1);
  }

  // The MCP endpoint is OAuth-first now. In production the only credential is
  // an OAuth access token; the development token is a local seam and is ignored
  // by `mcp/auth.ts` when NODE_ENV is production. Non-production may use either,
  // and the token is optional there because OAuth works without it.
  const mcpEnabled = process.env.MCP_ENABLED;
  if (mcpEnabled !== undefined && !["true", "false"].includes(mcpEnabled)) {
    log.error(
      "env",
      `MCP_ENABLED must be one of: true, false (got "${mcpEnabled}")`,
    );
    exit(1);
  }
  if (mcpEnabled === "true") {
    const token = process.env.MCP_DEV_TOKEN?.trim() ?? "";
    if (isProduction) {
      if (token !== "") {
        log.warn(
          "env",
          "MCP_DEV_TOKEN is set in production and will be ignored; only OAuth access tokens authenticate there.",
        );
      }
      log.info("env", "MCP enabled at /mcp (OAuth)");
    } else {
      if (token !== "" && token.length < 24) {
        log.error(
          "env",
          "MCP_DEV_TOKEN must be at least 24 characters when set. Generate one with `openssl rand -base64 32`.",
        );
        exit(1);
      }
      log.info(
        "env",
        token
          ? "MCP enabled at /mcp (OAuth and the development token)"
          : "MCP enabled at /mcp (OAuth)",
      );
    }
  }

  log.detail("env", "Environment variables validated");
}
