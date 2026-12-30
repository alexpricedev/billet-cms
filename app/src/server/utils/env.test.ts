import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  databaseTlsProblem,
  PEPPER_MIN_LENGTH,
  pepperProblem,
  urlProblem,
  validateEnv,
} from "./env";

const NODE_ENV = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = NODE_ENV;
});

describe("urlProblem", () => {
  test("accepts an absolute https URL", () => {
    expect(urlProblem("APP_URL", "https://example.com")).toBeNull();
  });

  test("accepts http outside production, where localhost has no TLS", () => {
    expect(urlProblem("APP_URL", "http://localhost:3000")).toBeNull();
  });

  test("rejects a value with no scheme", () => {
    expect(urlProblem("APP_URL", "example.com")).toBe(
      'APP_URL must be an absolute URL including the scheme (got "example.com")',
    );
  });

  // new URL() parses this happily and reports an origin of the literal string
  // "null", which would ship canonicals reading "null/cms".
  test("rejects a URL that parses but isn't http(s)", () => {
    expect(urlProblem("SITE_URL", "mailto:hi@example.com")).toBe(
      'SITE_URL must use http:// or https:// (got "mailto:hi@example.com")',
    );
  });

  test("rejects http in production", () => {
    process.env.NODE_ENV = "production";

    expect(urlProblem("APP_URL", "http://example.com")).toBe(
      'APP_URL must use https:// in production (got "http://example.com")',
    );
  });

  test("names the key it was given, so the message points at the fix", () => {
    expect(urlProblem("SITE_URL", "nope")).toContain("SITE_URL");
  });
});

describe("pepperProblem", () => {
  test("accepts a generated pepper", () => {
    expect(pepperProblem("a".repeat(64))).toBeNull();
  });

  test("accepts exactly the minimum length", () => {
    expect(pepperProblem("a".repeat(PEPPER_MIN_LENGTH))).toBeNull();
  });

  test("rejects a short value and says how to fix it", () => {
    const problem = pepperProblem("short");

    expect(problem).toContain(`at least ${PEPPER_MIN_LENGTH} characters`);
    expect(problem).toContain("generate:pepper");
  });

  test("rejects the .env.example placeholder by name", () => {
    expect(pepperProblem("something-random")).toContain("placeholder");
  });
});

describe("databaseTlsProblem", () => {
  test("is silent for loopback, where nothing leaves the machine", () => {
    expect(databaseTlsProblem("postgres://u:p@localhost:5432/app")).toBeNull();
    expect(databaseTlsProblem("postgres://u:p@127.0.0.1/app")).toBeNull();
    expect(databaseTlsProblem("postgres://u:p@[::1]/app")).toBeNull();
  });

  test("is silent for a unix socket, which has no host", () => {
    expect(databaseTlsProblem("postgres:///app")).toBeNull();
  });

  test("is silent once sslmode is stated, whatever the value", () => {
    expect(
      databaseTlsProblem("postgres://u:p@db.internal/app?sslmode=verify-full"),
    ).toBeNull();
    // An explicit disable is a decision, not an oversight.
    expect(
      databaseTlsProblem("postgres://u:p@db.internal/app?sslmode=disable"),
    ).toBeNull();
  });

  test("names the host when a remote URL has no sslmode", () => {
    const problem = databaseTlsProblem("postgresql://u:p@db.internal:5432/app");

    expect(problem).toContain("db.internal");
    expect(problem).toContain("sslmode=verify-full");
  });

  test("leaves a malformed URL to the driver", () => {
    expect(databaseTlsProblem("not a url")).toBeNull();
  });
});

// validateEnv() reads process.env and answers a bad value with exit(1). The
// preload pins a valid environment, so each case mutates one variable and the
// afterEach restores it. A recorded `exit` stands in for process.exit.
const ENV_KEYS = [
  "DATABASE_URL",
  "CRYPTO_PEPPER",
  "PORT",
  "APP_NAME",
  "APP_URL",
  "SITE_APP_URL",
  "SITE_URL",
  "TRUST_PROXY",
  "MCP_ENABLED",
  "MCP_DEV_TOKEN",
  "VIDEO_UPLOADS_ENABLED",
] as const;

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  }
});

/** Run validateEnv with a recorded exit, capturing the error log lines. */
const runValidateEnv = (): { code: number | null; errors: string[] } => {
  let code: number | null = null;
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    validateEnv((exitCode) => {
      code = exitCode;
    });
  } finally {
    console.error = original;
  }
  return { code, errors };
};

describe("validateEnv", () => {
  test("boots when the environment is complete", () => {
    const { code } = runValidateEnv();

    expect(code).toBeNull();
  });

  // The CMS has no sign-in of its own, so without the site's URL it can sign
  // nobody in. Null, empty and whitespace-only all count as missing.
  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("refuses to boot when SITE_APP_URL is %s", (_label, value) => {
    if (value === undefined) {
      delete process.env.SITE_APP_URL;
    } else {
      process.env.SITE_APP_URL = value;
    }

    const { code, errors } = runValidateEnv();

    expect(code).toBe(1);
    expect(errors.some((line) => line.includes("SITE_APP_URL"))).toBe(true);
  });

  test("refuses to boot when SITE_APP_URL is not a valid URL", () => {
    process.env.SITE_APP_URL = "example.com";

    const { code, errors } = runValidateEnv();

    expect(code).toBe(1);
    expect(
      errors.some(
        (line) =>
          line.includes("SITE_APP_URL") &&
          line.includes("absolute URL including the scheme"),
      ),
    ).toBe(true);
  });
});

describe("a weak CRYPTO_PEPPER", () => {
  beforeEach(() => {
    process.env.CRYPTO_PEPPER = "short";
  });

  test("refuses to boot in production", () => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "https://cms.example.com";
    process.env.SITE_APP_URL = "https://example.com";
    delete process.env.SITE_URL;

    const { code, errors } = runValidateEnv();

    expect(code).toBe(1);
    expect(errors.some((line) => line.includes("CRYPTO_PEPPER"))).toBe(true);
  });

  test("still boots outside it", () => {
    expect(runValidateEnv().code).toBeNull();
  });
});

describe("the MCP environment", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "production";
    process.env.APP_URL = "https://cms.example.com";
    process.env.SITE_APP_URL = "https://example.com";
    process.env.MCP_ENABLED = "true";
    delete process.env.MCP_DEV_TOKEN;
  });

  test("allows MCP in production now that OAuth issues the tokens", () => {
    expect(runValidateEnv().code).toBeNull();
  });

  test("allows a dev token to be present in production and ignores it", () => {
    process.env.MCP_DEV_TOKEN = "a".repeat(32);
    expect(runValidateEnv().code).toBeNull();
  });

  test("refuses a short dev token outside production", () => {
    process.env.NODE_ENV = "development";
    process.env.APP_URL = "http://localhost:3000";
    process.env.SITE_APP_URL = "http://localhost:4000";
    process.env.MCP_DEV_TOKEN = "short";

    expect(runValidateEnv().code).toBe(1);
  });

  test("refuses an unknown flag", () => {
    process.env.MCP_ENABLED = "yes";
    expect(runValidateEnv().code).toBe(1);
  });
});

describe("the video uploads switch", () => {
  test("takes true or false, or nothing", () => {
    for (const value of ["true", "false"]) {
      process.env.VIDEO_UPLOADS_ENABLED = value;
      expect(runValidateEnv().code).toBeNull();
    }
    delete process.env.VIDEO_UPLOADS_ENABLED;
    expect(runValidateEnv().code).toBeNull();
  });

  test("refuses anything else", () => {
    process.env.VIDEO_UPLOADS_ENABLED = "1";
    expect(runValidateEnv().code).toBe(1);
  });
});
