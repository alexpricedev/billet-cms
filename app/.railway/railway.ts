// Railway Infrastructure as Code: the six build and deploy settings, the Postgres
// link, and the environment contract. Railway's CLI evaluates this file — nothing
// here applies on `git push`:
//
//   railway link                 # once, to point the CLI at your project
//   railway config plan          # read the diff
//   railway config apply         # apply it
//
// Needs Railway CLI >= 5.42.1; the SDK refuses to evaluate under anything older.
import {
  defineRailway,
  postgres,
  preserve,
  project,
  service,
} from "railway/iac";

// Scopes deletion to the resources this file owns. Without it, a project holding
// several unrelated apps and one shared Postgres would read every service it
// *doesn't* find here as a service to delete.
//
// It is also the service's name — `service(partial, ...)` below. The two are
// different ideas (one names a slice of the project, one names a resource) and a
// file owning several services would keep them apart, but this one owns exactly
// one, and tying them makes renaming a single edit that cannot half-apply.
//
// Whatever you call it has to match what Railway calls the service, or an apply
// reads as *create a second one*. It matches by default when
// `railway config apply` is what created the service; it won't if you connected
// a repo first, because Railway names a service after the repo.
export const partial = "cms";

export default defineRailway(() => {
  const db = postgres("Postgres");

  const app = service(partial, {
    // `builder` and the restart policy have no intent-layer shorthand, so they go
    // in the raw `build` / `deploy` buckets. Everything else uses the shorthand.
    build: {
      builder: "RAILPACK",
      buildCommand: "bun install && bun run build",
    },
    // From the repo root: the build needs the whole workspace (the app depends
    // on packages/billet-cms through `workspace:*`), and the root package.json
    // has no `start` of its own.
    start: "bun run --cwd app start",
    healthcheck: "/health",
    healthcheckTimeout: 30,
    // Only the retry cap. `restartPolicyType: "ON_FAILURE"` is Railway's default
    // already, and declaring it anyway produced a plan that never converged:
    // apply reported success, the value read back as null, and the next plan
    // proposed the same change again. The cap applies and stays applied — it is
    // the only part that differs from the default (10).
    deploy: { restartPolicyMaxRetries: 3 },

    // No `source`. A fork's GitHub slug isn't knowable from here, and a service
    // declared without one emits no source at all — so this file never fights the
    // repo connection you made in the dashboard.

    // Every variable the server reads is listed, because a variable this file
    // omits is a variable Railway may remove. The ones you own are `preserve()`:
    // declared here, valued on Railway, never written into source.
    env: {
      // Set by the Postgres plugin above, wired by reference rather than copied.
      DATABASE_URL: db.env.DATABASE_URL,

      // `preserve()`, not `{ generator: "secret(32)" }`. Railway's generators do
      // not do what the name suggests here: unsealed, the literal string
      // "secret(32)" is stored and served as the value — a publicly known pepper
      // protecting every session token. Sealed, it cannot be read back, so every
      // plan proposes it again and `railway config plan` never exits clean. Set
      // it once by hand: `bun run generate:pepper`.
      CRYPTO_PEPPER: preserve(),

      // Railway terminates TLS and rewrites x-forwarded-for itself, which is the
      // one condition under which trusting the header is safe. See
      // src/server/middleware/client-ip.ts.
      TRUST_PROXY: "true",

      // Required — the server exits at boot without these, so they carry starter
      // defaults rather than `preserve()`: an apply should leave a service that
      // boots, not one that crash-loops on a variable nobody mentioned.
      // `${{RAILWAY_PUBLIC_DOMAIN}}` is resolved by Railway at deploy time, which
      // is what breaks the chicken-and-egg — APP_URL needs the domain, and the
      // domain doesn't exist until the service does.
      APP_NAME: "Billet CMS",
      APP_URL: "https://${{RAILWAY_PUBLIC_DOMAIN}}",

      // Optional — each one changes behaviour only when set.
      //
      // SITE_APP_URL is the site's own Billet app, where sign-in happens. It is
      // preserved rather than defaulted because the site's domain isn't
      // knowable from here, but it is required: `validateEnv()` exits at boot
      // without it, so set it before the first deploy.
      SITE_APP_URL: preserve(),
      SITE_URL: preserve(),
      ALLOW_INDEXING: preserve(),
      SECURITY_CONTACT: preserve(),
      SESSION_COOKIE_NAME: preserve(),
      MAINTENANCE_MODE: preserve(),
      MAINTENANCE_RETRY_AFTER: preserve(),

      // OAuth is the production credential. A staging service sets this to true
      // to expose the MCP endpoint; production leaves it unset until the hosted
      // client test passes. MCP_DEV_TOKEN is deliberately absent so an apply
      // cannot carry the local development credential into a deployment.
      MCP_ENABLED: preserve(),

      // Lets editors upload video files. Unset is off.
      VIDEO_UPLOADS_ENABLED: preserve(),

      // The media bucket. Uploads are refused, with a message, until all of the
      // credentials and the public base URL are set; region and endpoint are
      // only for providers that need them. On a Railway bucket these are
      // references to the bucket's own variables, and S3_REGION is "auto".
      S3_BUCKET: preserve(),
      S3_ACCESS_KEY_ID: preserve(),
      S3_SECRET_ACCESS_KEY: preserve(),
      S3_REGION: preserve(),
      S3_ENDPOINT: preserve(),
      MEDIA_PUBLIC_BASE_URL: preserve(),

      // PORT is deliberately absent: Railway sets it on the deployment itself.
    },
  });

  return project("my-app", { resources: [app, db] });
});
