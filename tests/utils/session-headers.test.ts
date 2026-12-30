import { describe, expect, it, vi, afterEach } from "vitest";
import type { Config } from "../../src/config.js";
import { resolveAppSecApiKey, resolveFmeApiKey } from "../../src/config.js";
import {
  InvalidSessionHeaderError,
  mergeConfigWithSessionHeaders,
  MissingSessionCredentialsError,
  parseAutoApproveRiskHeader,
  parseOrgHeader,
  parsePipelineVersionHeader,
  parseProjectHeader,
  parseRequestScopeHeaders,
} from "../../src/utils/session-headers.js";

function makeConfig(overrides?: Partial<Config>): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_TOOLSETS: undefined,
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOWED_HOSTS: undefined,
    HARNESS_MCP_AUTH_TOKEN: undefined,
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: false,
    HARNESS_FME_API_KEY: undefined,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_LOG_UNSAFE_BODIES: false,
    HARNESS_PIPELINE_VERSION: undefined,
    HARNESS_AUDIT_FILE: undefined,
    HARNESS_AUDIT_WEBHOOK_URL: undefined,
    HARNESS_AUDIT_WEBHOOK_TOKEN: undefined,
    HARNESS_AUDIT_WEBHOOK_BATCH_SIZE: 10,
    HARNESS_AUDIT_WEBHOOK_FLUSH_MS: 5000,
    ...overrides,
  };
}

describe("session header parsing", () => {
  it("parses pipeline version headers", () => {
    expect(parsePipelineVersionHeader({ "x-harness-pipeline-version": "1" })).toBe("1");
    expect(parsePipelineVersionHeader({ "x-harness-pipeline-version": "0" })).toBe("0");
    expect(parsePipelineVersionHeader({ "x-harness-pipeline-version": "2" })).toBeUndefined();
  });

  it("parses auto-approve risk headers case-insensitively", () => {
    expect(parseAutoApproveRiskHeader({ "x-harness-auto-approve-risk": "ALL" })).toBe("all");
    expect(parseAutoApproveRiskHeader({ "x-harness-auto-approve-risk": " medium_write " })).toBe("medium_write");
    expect(parseAutoApproveRiskHeader({ "x-harness-auto-approve-risk": "read" })).toBeUndefined();
  });

  describe("auto-approve risk header warnings", () => {
    // The logger writes through console.error (see src/utils/logger.ts).
    afterEach(() => vi.restoreAllMocks());

    it("warns on an unrecognized value instead of silently defaulting", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(parseAutoApproveRiskHeader({ "x-harness-auto-approve-risk": "read" })).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(1);
      // The offending value is surfaced so a misconfigured client can debug it.
      expect(spy.mock.calls[0]?.[0]).toContain("read");
    });

    it("does not warn on a recognized value", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(parseAutoApproveRiskHeader({ "x-harness-auto-approve-risk": "high_write" })).toBe("high_write");
      expect(spy).not.toHaveBeenCalled();
    });

    it("does not warn when the header is absent", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(parseAutoApproveRiskHeader({})).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    });
  });

  it("merges valid session headers without mutating the base config", () => {
    const base = makeConfig();
    base.HARNESS_AUTO_APPROVE_RISK = "high_write";
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-pipeline-version": "1",
      "x-harness-auto-approve-risk": "medium_write",
    });
    expect(merged).not.toBe(base);
    expect(merged.HARNESS_PIPELINE_VERSION).toBe("1");
    expect(merged.HARNESS_AUTO_APPROVE_RISK).toBe("medium_write");
    expect(base.HARNESS_PIPELINE_VERSION).toBeUndefined();
    expect(base.HARNESS_AUTO_APPROVE_RISK).toBe("high_write");
  });

  it("caps session auto-approve risk at the deployment threshold", () => {
    const base = makeConfig();
    base.HARNESS_AUTO_APPROVE_RISK = "low_write";

    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-auto-approve-risk": "all",
    });

    expect(merged.HARNESS_AUTO_APPROVE_RISK).toBe("low_write");
    expect(base.HARNESS_AUTO_APPROVE_RISK).toBe("low_write");
  });

  it("allows session auto-approve headers to reduce the deployment threshold", () => {
    const base = makeConfig();
    base.HARNESS_AUTO_APPROVE_RISK = "all";

    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-auto-approve-risk": "none",
    });

    expect(merged.HARNESS_AUTO_APPROVE_RISK).toBe("none");
  });
});

describe("multi-user session credentials", () => {
  it("merges x-harness-api-key and x-harness-account-id into session config", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
      "x-harness-account-id": "user1",
    });
    expect(merged.HARNESS_API_KEY).toBe("pat.user1.tok.sec");
    expect(merged.HARNESS_ACCOUNT_ID).toBe("user1");
  });

  it("merges x-harness-org and x-harness-project as session defaults", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
      "x-harness-account-id": "user1",
      "x-harness-org": "user-org",
      "x-harness-project": "user-project",
    });
    expect(merged.HARNESS_ORG).toBe("user-org");
    expect(merged.HARNESS_PROJECT).toBe("user-project");
  });

  it("throws MissingSessionCredentialsError when api key is missing in multi-user mode", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    expect(() =>
      mergeConfigWithSessionHeaders(base, {
        "x-harness-account-id": "user1",
      }),
    ).toThrow(MissingSessionCredentialsError);
  });

  it("derives account ID from a PAT when x-harness-account-id is missing in multi-user mode", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
    });
    expect(merged.HARNESS_ACCOUNT_ID).toBe("user1");
  });

  it("derives account ID from an SAT when x-harness-account-id is missing in multi-user mode", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "sat.user1.tok.sec",
    });
    expect(merged.HARNESS_ACCOUNT_ID).toBe("user1");
  });

  it("throws MissingSessionCredentialsError when account id is missing and token has no account segment", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    expect(() =>
      mergeConfigWithSessionHeaders(base, {
        "x-harness-api-key": "opaque-token",
      }),
    ).toThrow(MissingSessionCredentialsError);
  });

  it("throws when API key account ID does not match x-harness-account-id", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    expect(() =>
      mergeConfigWithSessionHeaders(base, {
        "x-harness-api-key": "sat.accountA.tok.sec",
        "x-harness-account-id": "accountB",
      }),
    ).toThrow(MissingSessionCredentialsError);
  });

  it("allows opaque tokens without account ID validation when x-harness-account-id is provided", () => {
    const base = makeConfig({ HARNESS_MCP_MODE: "multi-user", HARNESS_API_KEY: "", HARNESS_ACCOUNT_ID: "" });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "opaque-token",
      "x-harness-account-id": "any-account",
    });
    expect(merged.HARNESS_ACCOUNT_ID).toBe("any-account");
  });

  it("resolves FME auth from the session key, not a shared server key, in multi-user mode", () => {
    const base = makeConfig({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_API_KEY: "",
      HARNESS_ACCOUNT_ID: "",
      HARNESS_FME_API_KEY: "shared-fme-key",
    });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
    });

    expect(merged.HARNESS_API_KEY).toBe("pat.user1.tok.sec");
    expect(merged.HARNESS_FME_API_KEY).toBe("shared-fme-key");
    expect(resolveFmeApiKey(merged)).toBe("pat.user1.tok.sec");
  });

  it("resolves AppSec auth from x-harness-appsec-api-key in multi-user mode and ignores shared server keys", () => {
    const base = makeConfig({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_API_KEY: "",
      HARNESS_ACCOUNT_ID: "",
      HARNESS_APPSEC_API_KEY: "shared-server-appsec-key",
    });

    // Without x-harness-appsec-api-key, shared server key is ignored and session PAT is not used
    const withoutAppSec = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
    });
    expect(resolveAppSecApiKey(withoutAppSec)).toBeUndefined();

    // With x-harness-appsec-api-key, the session's Traceable token is bound and resolved,
    // and survives object spreads like `{ ...headerConfig, HARNESS_ACCOUNT_ID }` in src/index.ts.
    const withAppSec = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.user1.tok.sec",
      "x-harness-appsec-api-key": "traceable-session-token-user1",
    });
    expect(resolveAppSecApiKey(withAppSec)).toBe("traceable-session-token-user1");
    expect(resolveAppSecApiKey({ ...withAppSec })).toBe("traceable-session-token-user1");

    // OAuth mode: survives `{ ...headerConfig, HARNESS_ACCOUNT_ID: oauthCredential.accountId }` spread
    const oauthBase = makeConfig({
      HARNESS_MCP_MODE: "oauth",
      HARNESS_API_KEY: "",
      HARNESS_ACCOUNT_ID: "",
      HARNESS_APPSEC_API_KEY: "shared-server-appsec-key",
    });
    const oauthHeaderCfg = mergeConfigWithSessionHeaders(oauthBase, {
      "x-harness-appsec-api-key": "traceable-oauth-session-token",
    });
    const oauthSessionCfg = { ...oauthHeaderCfg, HARNESS_ACCOUNT_ID: "oauth-acct" };
    expect(resolveAppSecApiKey(oauthSessionCfg)).toBe("traceable-oauth-session-token");
  });

  it("ignores x-harness-appsec-api-key in single-user mode", () => {
    const base = makeConfig({
      HARNESS_MCP_MODE: "single-user",
      HARNESS_APPSEC_API_KEY: "operator-appsec-key",
    });
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-appsec-api-key": "attacker-appsec-key",
    });
    expect(resolveAppSecApiKey(merged)).toBe("operator-appsec-key");
  });

  it("does not require session credential headers in personal mode", () => {
    const base = makeConfig();
    const merged = mergeConfigWithSessionHeaders(base, {});
    expect(merged).toBe(base);
  });

  it("allows personal mode sessions to override org and project via headers", () => {
    const base = makeConfig();
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-org": "override-org",
      "x-harness-project": "override-project",
    });
    expect(merged.HARNESS_ORG).toBe("override-org");
    expect(merged.HARNESS_PROJECT).toBe("override-project");
    expect(merged.HARNESS_API_KEY).toBe(base.HARNESS_API_KEY);
  });

  it("ignores x-harness-api-key and x-harness-account-id in personal mode", () => {
    const base = makeConfig();
    const merged = mergeConfigWithSessionHeaders(base, {
      "x-harness-api-key": "pat.attacker.tok.sec",
      "x-harness-account-id": "attacker-account",
    });
    expect(merged.HARNESS_API_KEY).toBe(base.HARNESS_API_KEY);
    expect(merged.HARNESS_ACCOUNT_ID).toBe(base.HARNESS_ACCOUNT_ID);
  });
});

describe("request-scoped org and project header validation", () => {
  afterEach(() => vi.restoreAllMocks());

  it("treats absent, empty, and whitespace-only org/project headers as absent and preserves defaults", () => {
    const base = makeConfig({ HARNESS_ORG: "deployment-org", HARNESS_PROJECT: "deployment-project" });

    for (const headers of [
      {},
      { "x-harness-org": "", "x-harness-project": "" },
      { "x-harness-org": "   ", "x-harness-project": "\t  " },
    ]) {
      expect(parseRequestScopeHeaders(headers)).toEqual({
        defaultOrg: undefined,
        defaultProject: undefined,
      });
      const merged = mergeConfigWithSessionHeaders(base, headers);
      expect(merged).toBe(base);
      expect(merged.HARNESS_ORG).toBe("deployment-org");
      expect(merged.HARNESS_PROJECT).toBe("deployment-project");
    }
  });

  it("trims surrounding whitespace and matches mixed-case header names", () => {
    expect(parseOrgHeader({ "X-Harness-Org": "  PROD_01  " })).toBe("PROD_01");
    expect(parseProjectHeader({ "X-Harness-Project": "  payments-core  " })).toBe("payments-core");
  });

  it("deduplicates identical array headers and rejects conflicting duplicate headers", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(parseOrgHeader({ "x-harness-org": ["PROD", " PROD "] })).toBe("PROD");
    expect(spy).not.toHaveBeenCalled();

    let thrown: unknown;
    try {
      parseOrgHeader({ "x-harness-org": ["PROD", "STAGING"] });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InvalidSessionHeaderError);
    expect((thrown as Error).message).toContain("x-harness-org");
    expect((thrown as Error).message).not.toContain("PROD");
    expect((thrown as Error).message).not.toContain("STAGING");
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = String(spy.mock.calls[0]?.[0] ?? "");
    expect(logged).toContain("x-harness-org");
    expect(logged).not.toContain("PROD");
    expect(logged).not.toContain("STAGING");
  });

  it("fails closed on malformed org/project headers without logging or echoing raw values", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const base = makeConfig({ HARNESS_ORG: "safe-org", HARNESS_PROJECT: "safe-project" });
    const malformedValues = [
      "../other-org",
      "org/project",
      "org\\project",
      "org?foo=bar",
      "org#frag",
      "org name",
      "PROD, STAGING",
      "a..b",
      "-leading-dash",
      ".leading-dot",
      "org\r\ninjected",
      "a".repeat(129),
      "pat.acct123.tok456.super-secret-value/bad",
    ];

    for (const bad of malformedValues) {
      spy.mockClear();
      let thrown: unknown;
      try {
        mergeConfigWithSessionHeaders(base, {
          "x-harness-org": bad,
          "x-harness-project": "valid-project",
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(InvalidSessionHeaderError);
      const errMessage = (thrown as Error).message;
      expect(errMessage).toContain("x-harness-org");
      expect(errMessage).not.toContain(bad);
      expect(errMessage).not.toContain("super-secret-value");
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = String(spy.mock.calls[0]?.[0] ?? "");
      expect(logged).toContain("x-harness-org");
      expect(logged).not.toContain(bad);
      expect(logged).not.toContain("super-secret-value");
    }
  });
});
