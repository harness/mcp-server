import { describe, it, expect } from "vitest";
import {
  ConfigSchema,
  extractAccountIdFromToken,
  isPlaceholderCredential,
  loadConfig,
  resolveFmeApiKey,
} from "../src/config.js";

describe("extractAccountIdFromToken", () => {
  it("extracts account ID from a valid PAT", () => {
    expect(extractAccountIdFromToken("pat.acct123.tokenId.secret")).toBe("acct123");
  });

  it("extracts account ID from a PAT with extra dots in secret", () => {
    expect(extractAccountIdFromToken("pat.acct123.tokenId.secret.extra")).toBe("acct123");
  });

  it("extracts account ID from a valid SAT", () => {
    expect(extractAccountIdFromToken("sat.acct123.tokenId.secret")).toBe("acct123");
  });

  it("extracts account ID from token prefixes case-insensitively", () => {
    expect(extractAccountIdFromToken("SAT.acct123.tokenId.secret")).toBe("acct123");
  });

  it("returns undefined for unsupported token prefixes", () => {
    expect(extractAccountIdFromToken("api.acct123.tokenId.secret")).toBeUndefined();
  });

  it("returns undefined for tokens with too few segments", () => {
    expect(extractAccountIdFromToken("pat.acct123")).toBeUndefined();
  });

  it("returns undefined for empty account ID segment", () => {
    expect(extractAccountIdFromToken("pat..tokenId.secret")).toBeUndefined();
  });

  it("returns undefined for empty string", () => {
    expect(extractAccountIdFromToken("")).toBeUndefined();
  });
});

describe("ConfigSchema", () => {
  const validConfig = {
    HARNESS_API_KEY: "pat.acct123.tokenId.secret",
    HARNESS_ACCOUNT_ID: "acct123",
  };

  const oauthConfig = {
    HARNESS_MCP_MODE: "oauth",
    HARNESS_MCP_OAUTH_ISSUER: "https://harnessid.qa.example.com",
    HARNESS_MCP_OAUTH_RESOURCE: "https://mcp.qa.example.com/mcp",
  };

  it("parses valid full config", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_BASE_URL: "https://custom.harness.io",
      HARNESS_ORG: "myorg",
      HARNESS_PROJECT: "myproject",
      HARNESS_API_TIMEOUT_MS: "5000",
      HARNESS_MAX_RETRIES: "5",
      LOG_LEVEL: "debug",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_BASE_URL).toBe("https://custom.harness.io");
      expect(result.data.HARNESS_ORG).toBe("myorg");
      expect(result.data.HARNESS_PROJECT).toBe("myproject");
      expect(result.data.HARNESS_API_TIMEOUT_MS).toBe(5000);
      expect(result.data.HARNESS_MAX_RETRIES).toBe(5);
      expect(result.data.LOG_LEVEL).toBe("debug");
    }
  });

  it("fails when HARNESS_API_KEY is missing", () => {
    expect(() =>
      ConfigSchema.parse({ HARNESS_ACCOUNT_ID: "acct123" }),
    ).toThrow("HARNESS_API_KEY is required in single-user mode");
  });

  it("HARNESS_ACCOUNT_ID is optional in schema", () => {
    const result = ConfigSchema.safeParse({ HARNESS_API_KEY: "pat.acct123.tok.sec" });
    expect(result.success).toBe(true);
  });

  it("extracts HARNESS_ACCOUNT_ID from service account API keys", () => {
    const result = ConfigSchema.safeParse({
      HARNESS_API_KEY: "sat.acct123.tokenId.secret",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_ACCOUNT_ID).toBe("acct123");
    }
  });

  it("fails when HARNESS_API_KEY is empty", () => {
    expect(() =>
      ConfigSchema.parse({ HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "acct" }),
    ).toThrow("HARNESS_API_KEY is required in single-user mode");
  });

  it("applies default HARNESS_BASE_URL", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_BASE_URL).toBe("https://app.harness.io");
    }
  });

  it("defaults HARNESS_ORG to undefined when not provided", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_ORG).toBeUndefined();
    }
  });

  it("applies default LOG_LEVEL", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.LOG_LEVEL).toBe("info");
    }
  });

  it("defaults HARNESS_SEARCH_PROVIDER to local", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_SEARCH_PROVIDER).toBe("local");
    }
  });

  it("accepts HARNESS_SEARCH_PROVIDER=remote with a valid service URL", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_SEARCH_PROVIDER: "remote",
      HARNESS_SEARCH_SERVICE_URL: "http://search-svc:8080",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_SEARCH_PROVIDER).toBe("remote");
      expect(result.data.HARNESS_SEARCH_SERVICE_URL).toBe("http://search-svc:8080");
    }
  });

  it("rejects malformed HARNESS_SEARCH_SERVICE_URL values", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_SEARCH_PROVIDER: "remote",
      HARNESS_SEARCH_SERVICE_URL: "not-a-url",
    });
    expect(result.success).toBe(false);
  });

  it("treats empty HARNESS_SEARCH_SERVICE_URL as unset", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_SEARCH_PROVIDER: "remote",
      HARNESS_SEARCH_SERVICE_URL: "",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_SEARCH_SERVICE_URL).toBeUndefined();
    }
  });

  it("treats empty LOG_LEVEL as unset and defaults to info", () => {
    const result = ConfigSchema.safeParse({ ...validConfig, LOG_LEVEL: "" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.LOG_LEVEL).toBe("info");
    }
  });

  it("treats empty optional MCPB user config values as unset", () => {
    const result = ConfigSchema.safeParse({
      HARNESS_API_KEY: "pat.acct123.tokenId.secret",
      HARNESS_ACCOUNT_ID: "",
      HARNESS_ORG: "",
      HARNESS_PROJECT: "",
      HARNESS_BASE_URL: "",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_ACCOUNT_ID).toBe("acct123");
      expect(result.data.HARNESS_ORG).toBeUndefined();
      expect(result.data.HARNESS_PROJECT).toBeUndefined();
      expect(result.data.HARNESS_BASE_URL).toBe("https://app.harness.io");
    }
  });

  it("applies default timeout and retries", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_API_TIMEOUT_MS).toBe(30000);
      expect(result.data.HARNESS_MAX_RETRIES).toBe(3);
    }
  });

  it("defaults MCP_SESSION_TTL_MS to thirty minutes", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.MCP_SESSION_TTL_MS).toBe(30 * 60_000);
    }
  });

  it("coerces MCP_SESSION_TTL_MS from string env values", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      MCP_SESSION_TTL_MS: "120000",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.MCP_SESSION_TTL_MS).toBe(120_000);
    }
  });

  it("rejects MCP_SESSION_TTL_MS below one millisecond", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      MCP_SESSION_TTL_MS: "0",
    });
    expect(result.success).toBe(false);
  });

  it("defaults HARNESS_MCP_TRUST_PROXY to 0 and coerces from env", () => {
    const withDefault = ConfigSchema.safeParse(validConfig);
    expect(withDefault.success).toBe(true);
    if (withDefault.success) {
      expect(withDefault.data.HARNESS_MCP_TRUST_PROXY).toBe(0);
    }

    const coerced = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_MCP_TRUST_PROXY: "2",
    });
    expect(coerced.success).toBe(true);
    if (coerced.success) {
      expect(coerced.data.HARNESS_MCP_TRUST_PROXY).toBe(2);
    }
  });

  it("rejects negative HARNESS_MCP_TRUST_PROXY", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_MCP_TRUST_PROXY: "-1",
    });
    expect(result.success).toBe(false);
  });

  it("coerces string numbers for timeout and retries", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_API_TIMEOUT_MS: "10000",
      HARNESS_MAX_RETRIES: "2",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_API_TIMEOUT_MS).toBe(10000);
      expect(result.data.HARNESS_MAX_RETRIES).toBe(2);
    }
  });

  it("HARNESS_PROJECT is optional", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_PROJECT).toBeUndefined();
    }
  });

  it("HARNESS_TOOLSETS is optional", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_TOOLSETS).toBeUndefined();
    }
  });

  it("normalizes configured MCP allowed hosts during config validation", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_MCP_ALLOWED_HOSTS: "https://mcp.example.com, mcp.example.com:443, localhost",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_MCP_ALLOWED_HOSTS).toBe("mcp.example.com,localhost");
    }
  });

  it("defaults HARNESS_MCP_MODE to single-user", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_MCP_MODE).toBe("single-user");
    }
  });

  it("accepts multi-user mode without HARNESS_API_KEY", () => {
    const result = ConfigSchema.safeParse({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_ACCOUNT_ID: "acct123",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_MCP_MODE).toBe("multi-user");
      expect(result.data.HARNESS_API_KEY).toBe("");
    }
  });

  it("rejects multi-user mode when HARNESS_API_KEY is set", () => {
    expect(() =>
      ConfigSchema.parse({
        ...validConfig,
        HARNESS_MCP_MODE: "multi-user",
      }),
    ).toThrow("HARNESS_API_KEY must not be set in multi-user mode");
  });

  it("rejects multi-user mode when HARNESS_FME_API_KEY is set", () => {
    expect(() =>
      ConfigSchema.parse({
        HARNESS_MCP_MODE: "multi-user",
        HARNESS_ACCOUNT_ID: "acct123",
        HARNESS_FME_API_KEY: "shared-fme-key",
      }),
    ).toThrow("HARNESS_FME_API_KEY must not be set in multi-user mode");
  });

  it("rejects multi-user mode when TYPESAFE_API_KEY is set", () => {
    expect(() =>
      ConfigSchema.parse({
        HARNESS_MCP_MODE: "multi-user",
        HARNESS_ACCOUNT_ID: "acct123",
        TYPESAFE_API_KEY: "shared-typesafe-key",
      }),
    ).toThrow("TYPESAFE_API_KEY must not be set in multi-user mode");
  });

  it("requires HARNESS_API_KEY in single-user mode", () => {
    expect(() =>
      ConfigSchema.parse({
        HARNESS_MCP_MODE: "single-user",
        HARNESS_ACCOUNT_ID: "acct123",
      }),
    ).toThrow("HARNESS_API_KEY is required in single-user mode");
  });

  it("accepts OAuth mode with HarnessID resource-server configuration", () => {
    const result = ConfigSchema.safeParse({
      HARNESS_MCP_MODE: "oauth",
      HARNESS_MCP_OAUTH_ISSUER:
        "https://id.harness-test.com/idp/realms/HarnessIDP/",
      HARNESS_MCP_OAUTH_RESOURCE: "https://mcp.harness-test.com/mcp",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_API_KEY).toBe("");
      expect(result.data.HARNESS_ACCOUNT_ID).toBe("");
      expect(result.data.HARNESS_MCP_OAUTH_CLIENT_ID).toBe("mcp-client");
      expect(result.data.HARNESS_MCP_OAUTH_ACCOUNT_CLAIM).toBe("account_id");
      expect(result.data.HARNESS_MCP_OAUTH_JWKS_URI).toBe(
        "https://id.harness-test.com/idp/realms/HarnessIDP/protocol/openid-connect/certs",
      );
      expect(result.data.HARNESS_MCP_OAUTH_SCOPES).toBe(
        "openid profile email organization",
      );
    }
  });

  it("uses production HarnessID and MCP defaults in OAuth mode", () => {
    const result = ConfigSchema.parse({ HARNESS_MCP_MODE: "oauth" });

    expect(result.HARNESS_BASE_URL).toBe("https://mcp.harness.io/cli");
    expect(result.HARNESS_MCP_OAUTH_ISSUER).toBe(
      "https://id.harness.io/idp/realms/HarnessIDP",
    );
    expect(result.HARNESS_MCP_OAUTH_RESOURCE).toBe(
      "https://mcp.harness.io/mcp",
    );
    expect(result.HARNESS_MCP_OAUTH_JWKS_URI).toBe(
      "https://id.harness.io/idp/realms/HarnessIDP/protocol/openid-connect/certs",
    );
    expect(result.HARNESS_API_KEY).toBe("");
    expect(result.HARNESS_ACCOUNT_ID).toBe("");
  });

  it("rejects a static HTTP auth token in OAuth mode", () => {
    expect(() =>
      ConfigSchema.parse({
        ...oauthConfig,
        HARNESS_MCP_AUTH_TOKEN: "ambiguous-shared-secret",
      }),
    ).toThrow("HARNESS_MCP_AUTH_TOKEN must not be set in oauth mode");
  });

  it("rejects shared Harness credentials in OAuth mode", () => {
    expect(() =>
      ConfigSchema.parse({
        ...oauthConfig,
        HARNESS_API_KEY: "pat.acct123.tokenId.secret",
      }),
    ).toThrow("HARNESS_API_KEY must not be set in oauth mode");

    expect(() =>
      ConfigSchema.parse({
        ...oauthConfig,
        HARNESS_FME_API_KEY: "shared-fme-key",
      }),
    ).toThrow("HARNESS_FME_API_KEY must not be set in oauth mode");
  });

  it("rejects shared TypeSafe credentials in OAuth mode", () => {
    expect(() =>
      ConfigSchema.parse({
        ...oauthConfig,
        TYPESAFE_API_KEY: "shared-typesafe-key",
      }),
    ).toThrow("TYPESAFE_API_KEY must not be set in oauth mode");
  });

  it("requires HTTPS for OAuth URLs unless local HTTP is explicitly allowed", () => {
    const httpOAuthConfig = {
      ...oauthConfig,
      HARNESS_MCP_OAUTH_ISSUER: "http://127.0.0.1:8081",
      HARNESS_MCP_OAUTH_RESOURCE: "http://127.0.0.1:3000/mcp",
    };

    expect(() => ConfigSchema.parse(httpOAuthConfig)).toThrow(
      "HarnessID OAuth issuer, resource, and JWKS URLs must use HTTPS",
    );
    expect(ConfigSchema.safeParse({
      ...httpOAuthConfig,
      HARNESS_ALLOW_HTTP: "true",
    }).success).toBe(true);
  });

  it("parses HTTP MCP auth token and unauthenticated opt-out config", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_MCP_AUTH_TOKEN: "shared-secret",
      HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_MCP_AUTH_TOKEN).toBe("shared-secret");
      expect(result.data.HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP).toBe(true);
    }
  });

  it("treats an empty HTTP MCP auth token as unset", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_MCP_AUTH_TOKEN: "",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_MCP_AUTH_TOKEN).toBeUndefined();
      expect(result.data.HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP).toBe(false);
    }
  });

  it("rejects malformed MCP allowed host entries during config validation", () => {
    expect(() =>
      ConfigSchema.parse({
        ...validConfig,
        HARNESS_MCP_ALLOWED_HOSTS: "mcp.example.com, http://",
      }),
    ).toThrow('Invalid HARNESS_MCP_ALLOWED_HOSTS entries: "http://"');
  });
});

describe("ConfigSchema — boolean env var coercion", () => {
  const validConfig = {
    HARNESS_API_KEY: "pat.acct123.tokenId.secret",
    HARNESS_ACCOUNT_ID: "acct123",
  };

  it.each(["true", "1", "yes", "YES", "True"])("HARNESS_SKIP_ELICITATION=%s → true", (val) => {
    const result = ConfigSchema.safeParse({ ...validConfig, HARNESS_SKIP_ELICITATION: val });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_SKIP_ELICITATION).toBe(true);
  });

  it.each(["false", "0", "no", "NO", "False", ""])("HARNESS_SKIP_ELICITATION=%s → false", (val) => {
    const result = ConfigSchema.safeParse({ ...validConfig, HARNESS_SKIP_ELICITATION: val });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_SKIP_ELICITATION).toBe(false);
  });

  it("HARNESS_SKIP_ELICITATION defaults to false when unset", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_SKIP_ELICITATION).toBe(false);
  });

  it("HARNESS_READ_ONLY=false is actually false", () => {
    const result = ConfigSchema.safeParse({ ...validConfig, HARNESS_READ_ONLY: "false" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_READ_ONLY).toBe(false);
  });

  it("HARNESS_READ_ONLY=true is true", () => {
    const result = ConfigSchema.safeParse({ ...validConfig, HARNESS_READ_ONLY: "true" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_READ_ONLY).toBe(true);
  });

  it("HARNESS_SCHEMA_MODE defaults to compact when unset or empty", () => {
    for (const extra of [{}, { HARNESS_SCHEMA_MODE: "" }]) {
      const result = ConfigSchema.safeParse({ ...validConfig, ...extra });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.HARNESS_SCHEMA_MODE).toBe("compact");
    }
  });

  it("HARNESS_SCHEMA_MODE=full keeps the inlined resource-type schemas", () => {
    const result = ConfigSchema.safeParse({ ...validConfig, HARNESS_SCHEMA_MODE: "full" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.HARNESS_SCHEMA_MODE).toBe("full");
  });

  it("HARNESS_MCP_APPS defaults to off when unset or empty, and accepts auto", () => {
    for (const [extra, expected] of [[{}, "off"], [{ HARNESS_MCP_APPS: "" }, "off"], [{ HARNESS_MCP_APPS: "auto" }, "auto"]] as const) {
      const result = ConfigSchema.safeParse({ ...validConfig, ...extra });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.HARNESS_MCP_APPS).toBe(expected);
    }
  });

  it("HARNESS_MCP_APPS rejects unknown values", () => {
    expect(ConfigSchema.safeParse({ ...validConfig, HARNESS_MCP_APPS: "on" }).success).toBe(false);
  });

  it("HARNESS_MCP_SKILLS defaults to auto when unset or empty, and accepts off", () => {
    for (const [extra, expected] of [
      [{}, "auto"],
      [{ HARNESS_MCP_SKILLS: "" }, "auto"],
      [{ HARNESS_MCP_SKILLS: "off" }, "off"],
    ] as const) {
      const result = ConfigSchema.safeParse({ ...validConfig, ...extra });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.HARNESS_MCP_SKILLS).toBe(expected);
    }
  });

  it("HARNESS_MCP_SKILLS rejects unknown values", () => {
    expect(ConfigSchema.safeParse({ ...validConfig, HARNESS_MCP_SKILLS: "on" }).success).toBe(false);
  });
});

describe("ConfigSchema — HTTPS enforcement", () => {
  const validConfig = {
    HARNESS_API_KEY: "pat.acct123.tokenId.secret",
    HARNESS_ACCOUNT_ID: "acct123",
  };

  it("rejects http:// base URL by default", () => {
    expect(() =>
      ConfigSchema.parse({
        ...validConfig,
        HARNESS_BASE_URL: "http://localhost:8080",
      }),
    ).toThrow("HARNESS_BASE_URL must use HTTPS");
  });

  it("accepts http:// base URL when HARNESS_ALLOW_HTTP=true", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_BASE_URL: "http://localhost:8080",
      HARNESS_ALLOW_HTTP: "true",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_BASE_URL).toBe("http://localhost:8080");
    }
  });

  it("always accepts https:// base URL", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_BASE_URL: "https://custom.harness.io",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_BASE_URL).toBe("https://custom.harness.io");
    }
  });

  it("rejects http:// FME base URL by default", () => {
    expect(() =>
      ConfigSchema.parse({
        ...validConfig,
        HARNESS_FME_BASE_URL: "http://localhost:9090",
      }),
    ).toThrow("HARNESS_FME_BASE_URL must use HTTPS");
  });

  it("accepts http:// FME base URL when HARNESS_ALLOW_HTTP=true", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_FME_BASE_URL: "http://localhost:9090",
      HARNESS_ALLOW_HTTP: "true",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_FME_BASE_URL).toBe("http://localhost:9090");
    }
  });

  it("always accepts https:// FME base URL", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_FME_BASE_URL: "https://custom.split.io",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_FME_BASE_URL).toBe("https://custom.split.io");
    }
  });

  it("parses explicit FME API key config", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_FME_API_KEY: "fme-admin-key",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_FME_API_KEY).toBe("fme-admin-key");
    }
  });

  it("treats empty FME API key config as unset", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      HARNESS_FME_API_KEY: "",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_FME_API_KEY).toBeUndefined();
    }
  });

  it("parses explicit TYPESAFE_API_KEY config", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      TYPESAFE_API_KEY: "ts-admin-key",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TYPESAFE_API_KEY).toBe("ts-admin-key");
    }
  });

  it("treats empty TYPESAFE_API_KEY config as unset", () => {
    const result = ConfigSchema.safeParse({
      ...validConfig,
      TYPESAFE_API_KEY: "",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TYPESAFE_API_KEY).toBeUndefined();
    }
  });

  it("defaults TYPESAFE_BASE_URL to https://api.typesafe.ai and validates HTTPS", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TYPESAFE_BASE_URL).toBe("https://api.typesafe.ai");
    }

    expect(() =>
      ConfigSchema.parse({
        ...validConfig,
        TYPESAFE_BASE_URL: "http://localhost:9090",
      }),
    ).toThrow("TYPESAFE_BASE_URL must use HTTPS");

    const allowed = ConfigSchema.safeParse({
      ...validConfig,
      TYPESAFE_BASE_URL: "http://localhost:9090",
      HARNESS_ALLOW_HTTP: "true",
    });
    expect(allowed.success).toBe(true);
    if (allowed.success) {
      expect(allowed.data.TYPESAFE_BASE_URL).toBe("http://localhost:9090");
    }
  });

  it("defaults the diagnose triage knobs (spec 010)", () => {
    const result = ConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HARNESS_DIAGNOSE_TRIAGE).toBe(true);
      expect(result.data.HARNESS_DIAGNOSE_TRIAGE_MIN_CONFIDENCE).toBe(0.6);
      expect(result.data.HARNESS_DIAGNOSE_TRIAGE_TIMEOUT_MS).toBe(400);
    }
  });

  it("resolves FME auth from explicit key before Harness API key", () => {
    expect(resolveFmeApiKey({
      HARNESS_MCP_MODE: "single-user",
      HARNESS_FME_API_KEY: "fme-admin-key",
      HARNESS_API_KEY: "pat.acct123.tokenId.secret",
    })).toBe("fme-admin-key");
  });

  it("falls back to non-placeholder Harness API key for FME auth", () => {
    expect(resolveFmeApiKey({
      HARNESS_MCP_MODE: "single-user",
      HARNESS_FME_API_KEY: undefined,
      HARNESS_API_KEY: "pat.acct123.tokenId.secret",
    })).toBe("pat.acct123.tokenId.secret");
  });

  it("does not resolve hosted placeholder credentials for FME auth", () => {
    expect(isPlaceholderCredential("dummy")).toBe(true);
    expect(isPlaceholderCredential("pat.internal.internal.dummy")).toBe(true);
    expect(resolveFmeApiKey({
      HARNESS_MCP_MODE: "single-user",
      HARNESS_FME_API_KEY: undefined,
      HARNESS_API_KEY: "dummy",
    })).toBeUndefined();
  });

  it("does not prefer a deployment-level FME key in multi-user mode", () => {
    expect(resolveFmeApiKey({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_FME_API_KEY: "shared-fme-key",
      HARNESS_API_KEY: "pat.session-account.token.secret",
    })).toBe("pat.session-account.token.secret");
  });

  it("does not resolve deployment credentials for FME auth in oauth mode", () => {
    expect(resolveFmeApiKey({
      HARNESS_MCP_MODE: "oauth",
      HARNESS_FME_API_KEY: "shared-fme-key",
      HARNESS_API_KEY: "",
    })).toBeUndefined();
  });
});

describe("loadConfig — account ID extraction", () => {
  const originalEnv = process.env;

  function withEnv(env: Record<string, string>, fn: () => void) {
    const prev = { ...process.env };
    // Clear all env vars and set only what's provided
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, env);
    try {
      fn();
    } finally {
      for (const key of Object.keys(process.env)) {
        delete process.env[key];
      }
      Object.assign(process.env, prev);
    }
  }

  it("uses explicit HARNESS_ACCOUNT_ID when provided", () => {
    withEnv(
      { HARNESS_API_KEY: "pat.fromtoken.tok.sec", HARNESS_ACCOUNT_ID: "explicit" },
      () => {
        const config = loadConfig();
        expect(config.HARNESS_ACCOUNT_ID).toBe("explicit");
      },
    );
  });

  it("extracts account ID from PAT when HARNESS_ACCOUNT_ID is not set", () => {
    withEnv({ HARNESS_API_KEY: "pat.extracted123.tok.sec" }, () => {
      const config = loadConfig();
      expect(config.HARNESS_ACCOUNT_ID).toBe("extracted123");
    });
  });

  it("extracts account ID from SAT when HARNESS_ACCOUNT_ID is not set", () => {
    withEnv({ HARNESS_API_KEY: "sat.extracted123.tok.sec" }, () => {
      const config = loadConfig();
      expect(config.HARNESS_ACCOUNT_ID).toBe("extracted123");
    });
  });

  it("throws when HARNESS_ACCOUNT_ID missing and API key has no account segment", () => {
    withEnv({ HARNESS_API_KEY: "opaque-token" }, () => {
      expect(() => loadConfig()).toThrow(
        "HARNESS_ACCOUNT_ID is required when the API key does not include an account ID segment",
      );
    });
  });

  it("defaults HARNESS_HF_CACHE_DIR to /tmp/hf-cache", () => {
    withEnv({ HARNESS_API_KEY: "pat.acct123.tok.sec" }, () => {
      const config = loadConfig();
      expect(config.HARNESS_HF_CACHE_DIR).toBe("/tmp/hf-cache");
    });
  });

  it("accepts a custom HARNESS_HF_CACHE_DIR", () => {
    withEnv(
      { HARNESS_API_KEY: "pat.acct123.tok.sec", HARNESS_HF_CACHE_DIR: "/data/hf-cache" },
      () => {
        const config = loadConfig();
        expect(config.HARNESS_HF_CACHE_DIR).toBe("/data/hf-cache");
      },
    );
  });
});
