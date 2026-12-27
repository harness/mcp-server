import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HarnessClient } from "../../src/client/harness-client.js";
import { runWithHarnessRequestCredentials } from "../../src/client/request-credentials.js";
import { RateLimiter } from "../../src/utils/rate-limiter.js";
import { HarnessApiError } from "../../src/utils/errors.js";
import type { Config } from "../../src/config.js";
import { getVersion } from "../../src/utils/cli.js";
import { setLogLevel } from "../../src/utils/logger.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "pat.test-account.token.secret",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 5000,
    HARNESS_MAX_RETRIES: 2,
    LOG_LEVEL: "error",
    HARNESS_RATE_LIMIT_RPS: 1000, // high limit so rate limiter doesn't interfere
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_FME_API_KEY: undefined,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    ...overrides,
  };
}

describe("HarnessClient", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    setLogLevel("info");
    vi.restoreAllMocks();
    vi.useRealTimers();
    setLogLevel("info");
  });

  describe("constructor and account getter", () => {
    it("exposes account ID", () => {
      const client = new HarnessClient(makeConfig());
      expect(client.account).toBe("test-account");
    });

    it("shares one rate limiter across clients", async () => {
      fetchSpy.mockImplementation(async () => new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
      const limiter = new RateLimiter(1);
      const first = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }), limiter);
      const second = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }), limiter);
      await first.request({ path: "/ng/api/projects" });
      const started = Date.now();
      await second.request({ path: "/ng/api/projects" });
      expect(Date.now() - started).toBeGreaterThan(200);
    });

    it("uses resolved account ID when resolver is set", () => {
      const client = new HarnessClient(makeConfig());
      client.setAccountIdResolver(() => "resolved-account");
      expect(client.account).toBe("resolved-account");
    });

    it("reads account and API key from the active request on one client", async () => {
      fetchSpy.mockImplementation(async () => new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
      await runWithHarnessRequestCredentials(
        { apiKey: "pat.other-account.token.secret", accountId: "other-account" },
        () => client.request({ path: "/ng/api/projects" }),
      );
      const init = fetchSpy.mock.calls[0]?.[1] as { headers?: Record<string, string> } | undefined;
      expect(init?.headers?.["x-api-key"]).toBe("pat.other-account.token.secret");
      expect(init?.headers?.["Harness-Account"]).toBe("other-account");
      expect(client.account).toBe("test-account");
    });

    it("keeps overlapping requests on their own account and API key", async () => {
      let release: () => void = () => {};
      const bothEntered = new Promise<void>((resolve) => {
        let entered = 0;
        release = () => {
          entered += 1;
          if (entered === 2) resolve();
        };
      });
      fetchSpy.mockImplementation(async () => {
        release();
        await bothEntered;
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0, HARNESS_RATE_LIMIT_RPS: 1000 }));
      await Promise.all([
        runWithHarnessRequestCredentials(
          { apiKey: "pat.alpha.token.secret", accountId: "alpha" },
          () => client.request({ path: "/ng/api/projects" }),
        ),
        runWithHarnessRequestCredentials(
          { apiKey: "pat.beta.token.secret", accountId: "beta" },
          () => client.request({ path: "/ng/api/projects" }),
        ),
      ]);
      const seen = fetchSpy.mock.calls.map((call) => {
        const init = call[1] as { headers?: Record<string, string> };
        return `${init.headers?.["Harness-Account"]}:${init.headers?.["x-api-key"]}`;
      });
      expect(seen).toEqual(expect.arrayContaining([
        "alpha:pat.alpha.token.secret",
        "beta:pat.beta.token.secret",
      ]));
      expect(client.account).toBe("test-account");
    });
  });

  describe("response debug logging", () => {
    it("redacts nested SDK-key credentials without changing the returned create response", async () => {
      setLogLevel("debug");
      const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = { entity: { name: "checkout", key: "created-key-value", foreign_key: "env-1" } };
      fetchSpy.mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      const result = await client.request<typeof response>({
        path: "/fme/api/v4/sdk-api-keys",
        method: "POST",
        body: { name: "checkout", type: "CLIENT_SIDE" },
      });

      expect(result).toEqual(response);
      const entries = stderr.mock.calls.map(([line]) => JSON.parse(String(line)) as { msg?: string; body?: string });
      const responseLog = entries.find((entry) => entry.msg === "Response body");
      expect(responseLog).toBeDefined();
      expect(JSON.parse(responseLog!.body!)).toEqual({
        entity: { name: "checkout", key: "[REDACTED]", foreign_key: "env-1" },
      });
    });
  });

  describe("request — URL building", () => {
    describe.each(["request", "requestStream"] as const)("%s path boundary", (method) => {
      it.each([
        "/ng/api/projects?accountIdentifier=OTHER&routingId=OTHER",
        "/ng/api/projects#fragment", "/ng/api/../user/currentUser",
        "/ng/api/./projects", "/ng/api/%2e%2E/projects", "/ng/api/.%2e/projects",
        "/ng/api/%2E/projects", "/ng/api/..\\user/currentUser",
        "/ng/api/proj\nect", "//other.example/path", "https://other.example/path",
      ])("rejects ambiguous route %j before fetch", async (path) => {
        const client = new HarnessClient(makeConfig());
        await expect(client[method]({ path })).rejects.toThrow(/Invalid request path/);
        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it.each(["accountIdentifier", "routingId", "accountID", "accountId", "account_id", "account_identifier"])("rejects replacement of %s", async (key) => {
        const client = new HarnessClient(makeConfig());
        for (const value of ["OTHER", ["test-account", "OTHER"]]) {
          await expect(client[method]({ path: "/ng/api/projects", params: { [key]: value } }))
            .rejects.toThrow(/Cannot override account/);
        }
        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it("uses the request-scoped identity for scope validation", async () => {
        const client = new HarnessClient(makeConfig({ HARNESS_MCP_MODE: "oauth", HARNESS_API_KEY: undefined }));
        client.setAccountIdResolver(() => "session-account");
        client.setBearerTokenResolver(() => "session-token");
        await expect(client[method]({ path: "/ng/api/projects", params: { routingId: "test-account" } }))
          .rejects.toThrow(/Cannot override account/);
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockResolvedValue(new Response("{}", { status: 200 }));
        await client[method]({ path: "/ng/api/projects", params: { routingId: "session-account" } });
        const url = new URL(String(fetchSpy.mock.calls[0][0]));
        expect(url.searchParams.getAll("routingId")).toEqual(["session-account"]);
        expect(url.searchParams.getAll("accountIdentifier")).toEqual(["session-account"]);
        expect(fetchSpy.mock.calls[0][1]?.headers).toMatchObject({
          "Harness-Account": "session-account", Authorization: "Bearer session-token",
        });
      });
    });

    it.each([
      ["PUT", "/template/api/templates/template", "accountIdentifier"],
      ["GET", "/ng/api/projects", "accountIdentifier"],
      ["GET", "/template/api/templates/template/extra", "accountIdentifier"],
      ["GET", "/template/api/templates/template", "routingId"],
      ["GET", "/template/api/templates/template", "accountId"],
    ] as const)("does not extend global catalog exception to %s %s %s", async (method, path, key) => {
      const client = new HarnessClient(makeConfig());
      await expect(client.request({ method, path, params: { [key]: "__GLOBAL_TEMPLATES_ACCOUNT_ID__" } }))
        .rejects.toThrow(/Cannot override account/);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("builds URL with accountIdentifier and custom params", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "GET", path: "/ng/api/projects", params: { orgIdentifier: "myorg" } });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.origin).toBe("https://app.harness.io");
      expect(url.pathname).toBe("/ng/api/projects");
      expect(url.searchParams.get("accountIdentifier")).toBe("test-account");
      expect(url.searchParams.get("routingId")).toBe("test-account");
      expect(url.searchParams.get("orgIdentifier")).toBe("myorg");
    });

    it("adds accountID param for log-service paths", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/gateway/log-service/blob/download" });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.get("accountID")).toBe("test-account");
      expect(url.searchParams.get("accountIdentifier")).toBe("test-account");
      expect(url.searchParams.get("routingId")).toBe("test-account");
    });

    it("serializes streaming query params separately from the path", async () => {
      fetchSpy.mockResolvedValue(new Response("ok", { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_BASE_URL: "https://myhost.harness.io/gateway" }));

      await client.requestStream({
        method: "GET",
        path: "/gateway/log-service/some/blob/path",
        params: { token: "abc" },
      });

      const urlString = fetchSpy.mock.calls[0][0] as string;
      const url = new URL(urlString);
      expect(url.pathname).toBe("/gateway/log-service/some/blob/path");
      expect(url.searchParams.get("token")).toBe("abc");
      expect(url.searchParams.get("accountIdentifier")).toBe("test-account");
      expect(url.searchParams.get("routingId")).toBe("test-account");
      expect(url.searchParams.get("accountID")).toBe("test-account");
      expect(urlString.split("?")).toHaveLength(2);
    });

    it("posts FormData without forcing JSON Content-Type", async () => {
      fetchSpy.mockResolvedValue(
        new Response(JSON.stringify({ status: "SUCCESS", data: {} }), { status: 200 }),
      );
      const client = new HarnessClient(makeConfig());
      const fd = new FormData();
      fd.append("name", "f");
      fd.append("type", "FOLDER");
      await client.request({ method: "POST", path: "/ng/api/file-store", body: fd });
      const init = fetchSpy.mock.calls[0][1] as { body: unknown; headers: Record<string, string> };
      expect(init.body).toBe(fd);
      expect(init.headers["Content-Type"]).toBeUndefined();
    });

    it("posts FormData via requestStream without forcing JSON Content-Type", async () => {
      fetchSpy.mockResolvedValue(new Response("ok", { status: 200 }));
      const client = new HarnessClient(makeConfig());
      const fd = new FormData();
      fd.append("name", "f");
      fd.append("type", "FOLDER");
      await client.requestStream({ method: "POST", path: "/ng/api/file-store", body: fd });
      const init = fetchSpy.mock.calls[0][1] as { body: unknown; headers: Record<string, string> };
      expect(init.body).toBe(fd);
      expect(init.headers["Content-Type"]).toBeUndefined();
    });

    it("encodes query param for multi-word params", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/gateway/ccm/perspectives", params: { search_term: "Cost Explorer" }  });
      const urlString = fetchSpy.mock.calls[0][0] as string
      const url = new URL(urlString);
      expect(url.searchParams.get("search_term")).toBe("Cost Explorer");
      expect(urlString).toContain("search_term=Cost%20Explorer");
    });

    it("strips trailing slash from base URL", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_BASE_URL: "https://app.harness.io/" }));

      await client.request({ path: "/ng/api/test" });

      const url = fetchSpy.mock.calls[0][0] as string;
      expect(url).toContain("https://app.harness.io/ng/api/test?");
    });

    it("deduplicates /gateway when base URL ends with /gateway", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_BASE_URL: "https://myhost.harness.io/gateway" }));

      await client.request({ path: "/gateway/log-service/blob/download", params: { prefix: "test" } });

      const url = fetchSpy.mock.calls[0][0] as string;
      // Should NOT have double /gateway
      expect(url).toContain("https://myhost.harness.io/gateway/log-service/blob/download?");
      expect(url).not.toContain("/gateway/gateway/");
    });

    it("deduplicates a matching version prefix from baseUrl overrides", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/v1/entities",
        baseUrl: "https://registry-api.qa.harness.io/v1",
      });

      const url = fetchSpy.mock.calls[0][0] as string;
      expect(url).toContain("https://registry-api.qa.harness.io/v1/entities?");
      expect(url).not.toContain("/v1/v1/");
    });

    it("keeps /gateway path when base URL does not end with /gateway", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_BASE_URL: "https://app.harness.io" }));

      await client.request({ path: "/gateway/log-service/blob/download" });

      const url = fetchSpy.mock.calls[0][0] as string;
      expect(url).toContain("https://app.harness.io/gateway/log-service/blob/download?");
    });

    it("uses baseUrl override when provided (e.g. FME/Split.io)", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_BASE_URL: "https://app.harness.io" }));

      await client.request({
        path: "/internal/api/v2/splits/ws/ws-123",
        baseUrl: "https://api.split.io",
      });

      const url = fetchSpy.mock.calls[0][0] as string;
      expect(url).toMatch(/^https:\/\/api\.split\.io\/internal\/api\/v2\/splits\/ws\/ws-123/);
      expect(url).not.toContain("app.harness.io");
    });

    it("omits undefined and empty params", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/test", params: { a: "1", b: undefined, c: "" } });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.get("a")).toBe("1");
      expect(url.searchParams.has("b")).toBe(false);
      expect(url.searchParams.has("c")).toBe(false);
    });

    it("serializes string[] params as repeated query keys (grpc-gateway arrays)", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/pipeline/api/pipeline/execute/p1",
        params: { inputSetIdentifiers: ["set-a", "set-b"], orgIdentifier: "o" },
      });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.getAll("inputSetIdentifiers")).toEqual(["set-a", "set-b"]);
      expect(url.searchParams.get("orgIdentifier")).toBe("o");
    });

    it("omits routingId when headerBasedScoping is true", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/sei/api/v1/users", headerBasedScoping: true });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.has("accountIdentifier")).toBe(false);
      expect(url.searchParams.has("routingId")).toBe(false);
    });

    it("omits routingId for FME product requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/internal/api/v2/splits", product: "fme" });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.has("accountIdentifier")).toBe(false);
      expect(url.searchParams.has("routingId")).toBe(false);
    });

    it("uses bearer auth from a non-placeholder HARNESS_API_KEY for FME requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/internal/api/v2/workspaces", product: "fme" });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("Bearer pat.test-account.token.secret");
      expect(headers.has("x-api-key")).toBe(false);
      expect(headers.has("Harness-Account")).toBe(false);
    });

    it("prefers HARNESS_FME_API_KEY over HARNESS_API_KEY for FME requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_API_KEY: "pat.internal.internal.dummy",
        HARNESS_FME_API_KEY: "fme-admin-key",
      }));

      await client.request({ path: "/internal/api/v2/workspaces", product: "fme" });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("Bearer fme-admin-key");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("preserves host-provided Authorization for FME requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_API_KEY: "pat.internal.internal.dummy",
        HARNESS_FME_API_KEY: undefined,
      }));

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        headers: { Authorization: "PlatformService service-jwt" },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("PlatformService service-jwt");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("drops x-api-key when preserving caller-provided Authorization for FME requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_API_KEY: "pat.internal.internal.dummy",
        HARNESS_FME_API_KEY: undefined,
      }));

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        headers: {
          Authorization: "PlatformService service-jwt",
          "x-api-key": "pat.internal.internal.dummy",
        },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("PlatformService service-jwt");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("preserves caller-provided FME auth regardless of header casing", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_API_KEY: "pat.internal.internal.dummy",
        HARNESS_FME_API_KEY: undefined,
      }));

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        headers: {
          authorization: "PlatformService service-jwt",
          "X-Api-Key": "pat.internal.internal.dummy",
        },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("PlatformService service-jwt");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("fails before sending placeholder credentials to Split.io", async () => {
      const client = new HarnessClient(makeConfig({
        HARNESS_API_KEY: "pat.internal.internal.dummy",
        HARNESS_FME_API_KEY: undefined,
      }));

      await expect(
        client.request({ path: "/internal/api/v2/workspaces", product: "fme" }),
      ).rejects.toThrow("Placeholder credentials");

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("uses resolved account ID for routingId", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());
      client.setAccountIdResolver(() => "resolved-account-123");

      await client.request({ path: "/ng/api/projects" });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.get("accountIdentifier")).toBe("resolved-account-123");
      expect(url.searchParams.get("routingId")).toBe("resolved-account-123");
    });
  });

  describe("request — headers", () => {
    it("sets x-api-key and Harness-Account headers", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/test" });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["x-api-key"]).toBe("pat.test-account.token.secret");
      expect(headers["Harness-Account"]).toBe("test-account");
    });

    it("forwards the current OAuth token as Bearer auth", async () => {
      fetchSpy.mockImplementation(async () =>
        new Response(JSON.stringify({}), { status: 200 })
      );
      const client = new HarnessClient(makeConfig({
        HARNESS_MCP_MODE: "oauth",
        HARNESS_API_KEY: "",
      }));
      let token = "keycloak-access-token-1";
      client.setBearerTokenResolver(() => token);

      await client.request({ path: "/ng/api/projects" });
      token = "keycloak-access-token-2";
      await client.request({ path: "/ng/api/projects" });

      const firstHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers);
      const secondHeaders = new Headers(fetchSpy.mock.calls[1][1]?.headers);
      expect(firstHeaders.get("Authorization")).toBe(
        "Bearer keycloak-access-token-1",
      );
      expect(secondHeaders.get("Authorization")).toBe(
        "Bearer keycloak-access-token-2",
      );
      expect(firstHeaders.has("x-api-key")).toBe(false);
      expect(secondHeaders.has("x-api-key")).toBe(false);
    });

    it("forwards only the internally exchanged HarnessID token in oauth-proxy mode", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_MCP_MODE: "oauth-proxy",
        HARNESS_API_KEY: "",
      }));
      client.setBearerTokenResolver(() => "internal-harnessid-token");

      await client.request({ path: "/ng/api/projects" });

      const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
      expect(headers.get("Authorization")).toBe("Bearer internal-harnessid-token");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("keeps the base URL path prefix on OAuth-mode requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({
        HARNESS_MCP_MODE: "oauth",
        HARNESS_API_KEY: "",
        HARNESS_BASE_URL: "https://mcp.harness-test.com/cli",
      }));
      client.setAccountIdResolver(() => "account-from-token");
      client.setBearerTokenResolver(() => "keycloak-access-token");

      await client.request({ path: "/ng/api/organizations" });

      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.origin + url.pathname).toBe(
        "https://mcp.harness-test.com/cli/ng/api/organizations",
      );
      expect(url.searchParams.get("accountIdentifier")).toBe("account-from-token");
    });

    it("does not forward a HarnessID token to the legacy Split API", async () => {
      const client = new HarnessClient(makeConfig({
        HARNESS_MCP_MODE: "oauth",
        HARNESS_API_KEY: "",
      }));
      client.setBearerTokenResolver(() => "keycloak-access-token");

      await expect(client.request({
        path: "/internal/api/v2/splits/ws/workspace-1",
        product: "fme",
      })).rejects.toMatchObject({
        statusCode: 401,
        harnessCode: "FME_AUTH_MISSING",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("preserves caller-provided non-FME auth regardless of header casing", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/ng/api/projects",
        headers: { authorization: "Bearer session-token" },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe("Bearer session-token");
      expect(headers.has("x-api-key")).toBe(false);
    });

    it("does not inject x-api-key when caller already provided it with alternate casing", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/ng/api/projects",
        headers: { "X-Api-Key": "caller-provided-key" },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("x-api-key")).toBe("caller-provided-key");
    });

    it("preserves explicit FME bearer auth instead of injecting configured placeholder token", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_API_KEY: "dummy" }));

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        baseUrl: "https://api.split.io",
        headers: { Authorization: "Bearer fme-admin-key" },
      });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer fme-admin-key");
      expect(headers["x-api-key"]).toBeUndefined();
      expect(headers["Harness-Account"]).toBeUndefined();
    });

    it("uses resolved account ID for Harness-Account header", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());
      client.setAccountIdResolver(() => "resolved-account");

      await client.request({ path: "/test" });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["Harness-Account"]).toBe("resolved-account");
    });

    it("sets User-Agent header for FME requests", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        baseUrl: "https://api.split.io",
      });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe(`harness-mcp-server/${getVersion()}`);
    });

    it("sets User-Agent header for non-FME Harness requests too", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/test" });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe(`harness-mcp-server/${getVersion()}`);
    });

    it("sets User-Agent header for native v4 FME routes (product: harness)", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/fme/api/v4/environments",
        product: "harness",
      });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe(`harness-mcp-server/${getVersion()}`);
      expect(headers["Harness-Account"]).toBeDefined();
    });

    it("lets caller-provided User-Agent override the default", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        path: "/internal/api/v2/workspaces",
        product: "fme",
        baseUrl: "https://api.split.io",
        headers: { "User-Agent": "caller-provided-agent" },
      });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe("caller-provided-agent");
    });

    it.each([
      "/query-service/grpc/io.harness.platform.query.service.api.v1.QueryServiceGrpc/getGrammar",
      "/schema-service/grpc/io.harness.platform.schema.service.api.v1.SchemaServiceGrpc/getType",
      "/config-service/grpc/io.harness.platform.config.service.api.v1.ConfigServiceGrpc/getConfig",
    ])("sets x-tenant-id for gRPC proxy paths via request(): %s", async (path) => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "POST", path });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["x-tenant-id"]).toBe("test-account");
      expect(headers["Harness-Account"]).toBe("test-account");
    });

    it.each([
      "/query-service/grpc/io.harness.platform.query.service.api.v1.QueryServiceGrpc/executeQuery",
      "/schema-service/grpc/io.harness.platform.schema.service.api.v1.SchemaServiceGrpc/getType",
      "/config-service/grpc/io.harness.platform.config.service.api.v1.ConfigServiceGrpc/getConfig",
    ])("sets x-tenant-id for gRPC proxy paths via requestStream(): %s", async (path) => {
      fetchSpy.mockResolvedValue(new Response("ok", { status: 200 }));
      const client = new HarnessClient(makeConfig());
      client.setAccountIdResolver(() => "resolved-tenant");

      await client.requestStream({ method: "POST", path });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["x-tenant-id"]).toBe("resolved-tenant");
    });

    it("omits x-tenant-id for non-gRPC-proxy paths", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ path: "/ng/api/projects" });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["x-tenant-id"]).toBeUndefined();
    });

    it("sets Content-Type to application/json for object body", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "POST", path: "/test", body: { key: "value" } });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
    });

    it("sets Content-Type to application/yaml for string body", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "PUT", path: "/test", body: "pipeline:\n  name: test" });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/yaml");
    });

    it("allows Content-Type override via options.headers", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "POST", path: "/test", body: "data", headers: { "Content-Type": "text/plain" } });

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("text/plain");
    });
  });

  describe("request — success", () => {
    it("returns parsed JSON on 200", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: { id: "p1" } }), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      const result = await client.request<{ data: { id: string } }>({ path: "/test" });
      expect(result.data.id).toBe("p1");
    });
  });

  describe("request — bounded SSE transport", () => {
    const sseLimits = { maxEvents: 1, durationMs: 1000, maxBytes: 1024 };

    it("uses the caller's event limit for a non-Vibe endpoint", async () => {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {"n":1}\n\ndata: {"n":2}\n\n')); }, cancel });
      fetchSpy.mockResolvedValue(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
      const client = new HarnessClient(makeConfig());
      await expect(client.request({ path: "/other/events", responseType: "sse", sseLimits })).resolves.toEqual({ events: [{ n: 1 }], stop_reason: "event_limit" });
      expect(cancel).toHaveBeenCalledOnce();
    });

    it("uses the caller's duration limit and clears the longer HTTP deadline", async () => {
      vi.useFakeTimers();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      fetchSpy.mockResolvedValue(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
      const client = new HarnessClient(makeConfig({ HARNESS_API_TIMEOUT_MS: 100 }));
      const result = client.request({ path: "/other/events", responseType: "sse", sseLimits: { ...sseLimits, durationMs: 15 } });
      await vi.advanceTimersByTimeAsync(15);
      await expect(result).resolves.toEqual({ events: [], stop_reason: "duration_limit" });
      expect(cancel).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("uses the caller's byte limit", async () => {
      fetchSpy.mockResolvedValue(new Response(': too many bytes\n', { headers: { "Content-Type": "text/event-stream" } }));
      const client = new HarnessClient(makeConfig());
      await expect(client.request({ path: "/other/events", responseType: "sse", sseLimits: { ...sseLimits, maxBytes: 4 } })).rejects.toThrow("4 byte batch size limit");
    });

    it.each([{ timeoutMs: undefined, deadline: 100 }, { timeoutMs: 50, deadline: 50 }])("keeps the HTTP deadline through SSE consumption ($deadline ms)", async ({ timeoutMs, deadline }) => {
      vi.useFakeTimers();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      // Connection time counts against the same deadline as body consumption.
      fetchSpy.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } })), 20)));
      const client = new HarnessClient(makeConfig({ HARNESS_API_TIMEOUT_MS: 100 }));
      const failure = expect(client.request({ path: "/other/events", responseType: "sse", sseLimits, timeoutMs })).rejects.toMatchObject({ statusCode: 408, message: "Request timed out" });
      await vi.advanceTimersByTimeAsync(deadline);
      await failure;
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("distinguishes client cancellation from an HTTP timeout", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const cancel = vi.fn();
      fetchSpy.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ cancel }), { headers: { "Content-Type": "text/event-stream" } }));
      const client = new HarnessClient(makeConfig());
      const failure = expect(client.request({ path: "/other/events", responseType: "sse", sseLimits, signal: controller.signal })).rejects.toMatchObject({ statusCode: 499 });
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await failure;
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      { limits: undefined },
      { limits: { ...sseLimits, maxEvents: 0 } },
      { limits: { ...sseLimits, maxBytes: Infinity } },
      { limits: { ...sseLimits, durationMs: 2 ** 31 } },
    ])("rejects missing or unbounded SSE policy before HTTP", async ({ limits }) => {
      const client = new HarnessClient(makeConfig());
      await expect(client.request({ path: "/other/events", responseType: "sse", sseLimits: limits })).rejects.toThrow("SSE requires explicit");
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it.each(["request", "requestStream"] as const)("%s redacts signed queries from logged request URLs only", async method => {
    fetchSpy.mockImplementation(async () => new Response("{}", { headers: { "Content-Type": "application/json" } }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    setLogLevel("debug");
    const client = new HarnessClient(makeConfig());
    await client[method]({ path: "/signed", params: { "X-Goog-Signature": "dummy-signature" } });
    await client[method]({ path: "/ordinary", params: { view: "full" } });
    const logged = consoleError.mock.calls.map(call => String(call[0])).join("\n");
    expect(logged).toContain("/signed?[REDACTED]");
    expect(logged).not.toContain("X-Goog-Signature");
    expect(logged).not.toContain("dummy-signature");
    expect(logged).toContain("view=full");
    expect(String(fetchSpy.mock.calls[0]![0])).toContain("X-Goog-Signature=dummy-signature");
  });

  it.each([false, true])("returns signed log links while redacting debug response bodies before truncation (unsafe bodies: %s)", async logUnsafeBodies => {
    const link = "https://storage.example/logs.zip?X-Goog-Signature=signed-secret&X-Goog-Expires=300";
    const body = { padding: "x".repeat(900), status: "ready", link };
    fetchSpy.mockResolvedValue(new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    setLogLevel("debug");
    const client = new HarnessClient(makeConfig({ HARNESS_LOG_UNSAFE_BODIES: logUnsafeBodies }));
    await expect(client.request({ path: "/vibe-mode/v2/vibe-spaces/space/apps/app/deployments/run/logs/download" })).resolves.toEqual(body);
    const logged = consoleError.mock.calls.map(call => String(call[0])).join("\n");
    expect(logged).toContain("Response body");
    expect(logged).toContain("https://storage.example/logs.zip?[REDACTED]");
    expect(logged).not.toContain("signed-secret");
    expect(logged).not.toContain("X-Goog-Signature");
  });

  describe("request — error handling", () => {
    it.each(["request", "requestStream"] as const)("preserves NG numeric codes and correlation IDs through %s", async method => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "Service unavailable", code: 503, correlationId: "ng-corr", error: { message: "Not an NG envelope", details: { field: "ignore" } } }), { status: 503 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
      await expect(client[method]({ path: "/ng/api/connectors" })).rejects.toMatchObject({
        message: "Service unavailable", harnessCode: 503, correlationId: "ng-corr", statusCode: 503,
      });
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it.each(["request", "requestStream"] as const)("includes nested Vibe validation details through %s", async method => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: { code: "INVALID_IMPORT", message: "Invalid import", details: { field: "mode" } }, correlationId: "bff-corr" }), { status: 422 }));
      const client = new HarnessClient(makeConfig());
      await expect(client[method]({ path: "/vibe/v1/projects/import" })).rejects.toMatchObject({
        message: 'Invalid import — {"field":"mode"}', harnessCode: "INVALID_IMPORT", correlationId: "bff-corr", statusCode: 422,
      });
    });

    it("redacts credentials and bounds nested Vibe error details", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: { code: "INVALID_IMPORT", message: "Invalid import", details: { token: "private-token", field: "x".repeat(1000) } } }), { status: 422 }));
      const client = new HarnessClient(makeConfig());
      const error = await client.request({ path: "/vibe/v1/projects/import" }).then(() => { throw new Error("Expected failure"); }, err => err as HarnessApiError);
      expect(error.message).toContain('"token":"[REDACTED]"');
      expect(error.message).not.toContain("private-token");
      expect(error.message.length).toBe("Invalid import — ".length + 401);
    });

    it("throws HarnessApiError with parsed message on 400", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({ message: "Invalid input", code: "INVALID", correlationId: "corr-1" }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const e = err as HarnessApiError;
        expect(e.message).toBe("Invalid input");
        expect(e.statusCode).toBe(400);
        expect(e.harnessCode).toBe("INVALID");
        expect(e.correlationId).toBe("corr-1");
      }
    });

    it.each([
      {
        path: "/chaos/manager/api/rest/v2/experiment",
        description: "Probe identifier already exists in this chaos hub",
      },
      {
        path: "/loadTest/manager/api/v1/load-tests",
        description: "Load test name must be unique within the project",
      },
    ])("appends API description to error message for $path", async ({ path, description }) => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({ message: "Request failed", description }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path })).rejects.toMatchObject({
        message: `Request failed — ${description}`,
        statusCode: 400,
      });
    });

    it("does not append description field for non-chaos/loadTest paths", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({ message: "Request failed", description: "ignored detail" }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/ng/api/projects" })).rejects.toMatchObject({
        message: "Request failed",
        statusCode: 400,
      });
    });

    it("surfaces `details` when NG collapses the cause into the JSON-processing error", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({
          code: 400,
          message: "Unable to process JSON",
          details: "No spec should be provided with the inherit from delegate type",
        }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/ng/api/connectors" })).rejects.toMatchObject({
        message:
          "Unable to process JSON — No spec should be provided with the inherit from delegate type",
        statusCode: 400,
      });
    });

    it("leaves the message alone when responseMessages only repeat it", async () => {
      const message =
        "Invalid request: Delegate Selector cannot be null for inherit from delegate credential type";
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({
          status: "ERROR",
          code: "INVALID_REQUEST",
          message,
          correlationId: "df70c78c-0d47-422a-bd96-faeb9825bc3c",
          detailedMessage: null,
          responseMessages: [
            {
              code: "INVALID_REQUEST",
              level: "ERROR",
              message,
              exception: null,
              failureTypes: [],
              failureSubTypes: [],
              additionalInfo: {},
            },
          ],
          metadata: null,
        }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/ng/api/connectors" })).rejects.toMatchObject({
        message,
        harnessCode: "INVALID_REQUEST",
        correlationId: "df70c78c-0d47-422a-bd96-faeb9825bc3c",
      });
    });

    it("surfaces detailedMessage and responseMessages that add new information", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({
          message: "Invalid request",
          detailedMessage: "Field 'spec.credential' is required",
          responseMessages: [
            { message: "Invalid request" },
            { message: "Connector type K8sCluster requires a credential block" },
          ],
        }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/ng/api/connectors" })).rejects.toMatchObject({
        message:
          "Invalid request — Field 'spec.credential' is required; " +
          "Connector type K8sCluster requires a credential block",
      });
    });

    it("truncates oversized upstream detail", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({ message: "Unable to process JSON", details: "x".repeat(900) }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/ng/api/connectors" });
        expect.fail("should have thrown");
      } catch (err) {
        const { message } = err as HarnessApiError;
        expect(message).toBe(`Unable to process JSON — ${"x".repeat(400)}…`);
      }
    });

    it.each([400, 402, 409])("surfaces clean FME v4 problem+json detail for SDK-key %i errors", async status => {
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
      for (const method of ["request", "requestStream"] as const) {
        fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
          type: "https://developer.harness.io/docs/api-reference/errors#sdk-api-key",
          status,
          title: "SDK key request failed",
          errorType: "sdkApiKeyError",
          detail: `SDK-key backend detail for ${status}`,
        }), {
          status,
          headers: { "content-type": "application/problem+json" },
        }));

        await expect(client[method]({
          path: "/fme/api/v4/sdk-api-keys",
          method: "POST",
          body: { name: "checkout", type: "SERVER_SIDE" },
        })).rejects.toMatchObject({
          message: `HTTP ${status} sdkApiKeyError: SDK-key backend detail for ${status}`,
          statusCode: status,
        });
      }
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("keeps raw generic 400 handling on a non-SDK-key path", async () => {
      const body = { status: 400, title: "Bad Request", detail: "Backend detail" };
      fetchSpy.mockResolvedValue(new Response(JSON.stringify(body), { status: 400 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/fme/api/v4/feature-flags", method: "POST", body: {} }))
        .rejects.toMatchObject({ message: `HTTP 400: ${JSON.stringify(body)}`, statusCode: 400 });
    });

    it("preserves HTTP 403 guidance on the SDK-key path", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({
        status: 403,
        title: "Upstream title",
        detail: "Upstream detail must not replace the guidance",
      }), { status: 403 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      const error = await client.request({ path: "/fme/api/v4/sdk-api-keys" })
        .then(() => { throw new Error("Expected failure"); }, err => err as HarnessApiError);
      expect(error.message).toContain("HTTP 403 Forbidden");
      expect(error.message).not.toContain("Upstream detail");
      expect(error.message).not.toContain("Upstream title");
    });

    it.each([401, 403, 404])("preserves non-FME HTTP %i guidance", async status => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({
        status,
        title: "Upstream title",
        detail: "Upstream detail must not replace the guidance",
      }), { status }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      const error = await client.request({ path: "/ng/api/connectors" })
        .then(() => { throw new Error("Expected failure"); }, err => err as HarnessApiError);
      expect(error.message).toContain(`HTTP ${status}`);
      expect(error.message).not.toContain("Upstream detail");
      expect(error.message).not.toContain("Upstream title");
    });

    describe("FME 422 problem+json errors (error-parsers.ts)", () => {
      const reject = async (body: unknown, status = 422, init: { path?: string; errorPath?: string; stream?: boolean } = {}) => {
        fetchSpy.mockResolvedValue(new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/problem+json" },
        }));
        const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
        const path = init.path ?? "/fme/api/v4/feature-flags";
        try {
          if (init.stream) await client.requestStream({ path, errorPath: init.errorPath, method: "POST", body: {} });
          else await client.request({ path, errorPath: init.errorPath, method: "POST", body: {} });
          expect.fail("should have thrown");
        } catch (err) {
          return err as HarnessApiError;
        }
        throw new Error("unreachable");
      };

      const governance = (errors: unknown) => ({
        type: "https://developer.harness.io/docs/api-reference/errors#governance-error",
        status: 422,
        title: "Governance Policy Violation",
        errorType: "governanceError",
        detail: "Governance error",
        errors,
      });

      it("surfaces governance policy title and deny message from errors[]", async () => {
        const err = await reject(governance([
          { errorType: "governancePolicy", title: "FME Flag 2 owners min", detail: "Feature flags must have at least 2 owners. Current user owner count: 0" },
        ]));
        expect(err.message).toBe(
          "Governance error — FME Flag 2 owners min: Feature flags must have at least 2 owners. Current user owner count: 0",
        );
        expect(err.statusCode).toBe(422);
      });

      it("lists every policy violation when several are returned", async () => {
        const err = await reject(governance([
          { title: "Policy A", detail: "deny A" },
          { title: "Policy B", detail: "deny B" },
        ]));
        expect(err.message).toBe("Governance error — Policy A: deny A; Policy B: deny B");
      });

      it("uses only the title when an entry has no detail", async () => {
        const err = await reject(governance([{ title: "Only title" }]));
        expect(err.message).toBe("Governance error — Only title");
      });

      it("uses only the detail when an entry has no title", async () => {
        const err = await reject(governance([{ detail: "Only detail" }]));
        expect(err.message).toBe("Governance error — Only detail");
      });

      it("does not repeat text when entry title equals detail", async () => {
        const err = await reject(governance([{ title: "Same", detail: "Same" }]));
        expect(err.message).toBe("Governance error — Same");
      });

      it("falls back to entry.message and accepts plain string entries", async () => {
        const err = await reject(governance([{ message: "from message" }, "plain string"]));
        expect(err.message).toBe("Governance error — from message; plain string");
      });

      it("ignores empty, blank, and non-object entries", async () => {
        const err = await reject(governance([{}, { title: "  ", detail: "" }, "  ", null, 42]));
        expect(err.message).toBe("Governance error");
      });

      it("ignores errors when it is not an array", async () => {
        const err = await reject(governance({ title: "nope" }));
        expect(err.message).toBe("Governance error");
      });

      it("handles an empty errors array", async () => {
        const err = await reject(governance([]));
        expect(err.message).toBe("Governance error");
      });

      it.each([
        [403, "forbidden", "Only a listed approver can approve change request cr1"],
        [404, "notFound", "Change request cr1 not found"],
        [409, "invalidState", "Change request cr1 is PUBLISHED; only a REQUESTED change request can be approved"],
      ])("change request %i keeps the API's errorType and detail", async (status, errorType, detail) => {
        const err = await reject(
          { title: "t", status, errorType, detail },
          status,
          { path: "/fme/api/v4/change-requests/cr1/approve" },
        );
        expect(err.statusCode).toBe(status);
        expect(err.message).toBe(`HTTP ${status} ${errorType}: ${detail}`);
      });

      it("falls back to title when detail is missing", async () => {
        const err = await reject({ title: "Governance Policy Violation", status: 422 });
        expect(err.message).toBe("Governance Policy Violation");
      });

      it("falls back to title when detail is blank", async () => {
        const err = await reject({ title: "Unprocessable", detail: "   ", status: 422 });
        expect(err.message).toBe("Unprocessable");
      });

      it("prefers an explicit message over detail and title", async () => {
        const err = await reject({ message: "explicit", detail: "d", title: "t" });
        expect(err.message).toBe("explicit");
      });

      it("no longer dumps raw JSON when only detail/title are present", async () => {
        const err = await reject(governance([{ title: "P", detail: "D" }]));
        expect(err.message).not.toContain("{");
        expect(err.message).not.toContain("https://developer.harness.io");
      });

      it("still applies generic `details` after the parsed policy errors", async () => {
        const err = await reject({
          ...governance([{ title: "P", detail: "D" }]),
          details: "x".repeat(900),
        });
        expect(err.message).toBe(`Governance error — P: D; ${"x".repeat(400)}…`);
      });

      it("still applies responseMessages after the parsed policy errors", async () => {
        const err = await reject({
          ...governance([{ title: "P", detail: "D" }]),
          responseMessages: [{ message: "extra context" }],
        });
        expect(err.message).toBe("Governance error — P: D; extra context");
      });

      it("keeps a usable body.message instead of detail", async () => {
        const err = await reject({ ...governance([{ title: "P", detail: "D" }]), message: "Explicit message" });
        expect(err.message).toBe("Explicit message — P: D");
      });

      it("replaces a junk (HTML) body.message with detail", async () => {
        const err = await reject({ ...governance([{ title: "P", detail: "D" }]), message: "<html><body>Blocked</body></html>" });
        expect(err.message).toBe("Governance error — P: D");
      });

      it("caps a very large detail message", async () => {
        const err = await reject({ title: "t", detail: "m".repeat(5000), errors: [] });
        expect(err.message.length).toBe(401);
        expect(err.message.endsWith("…")).toBe(true);
      });

      it("truncates very large errors[] output with its own larger cap", async () => {
        const err = await reject(governance([{ title: "P", detail: "y".repeat(5000) }]));
        const tail = err.message.replace("Governance error — ", "");
        expect(tail.length).toBe(2001);
        expect(tail.endsWith("…")).toBe(true);
      });

      it("keeps the first policies intact when later ones push past the cap", async () => {
        const entries = Array.from({ length: 100 }, (_, i) => ({ title: `Policy ${i}`, detail: "deny ".repeat(10) }));
        const err = await reject(governance(entries));
        expect(err.message).toContain("Policy 0: deny");
        expect(err.message.endsWith("…")).toBe(true);
      });

      it("surfaces errors[] on requestStream errors too", async () => {
        const err = await reject(governance([{ title: "Stream policy", detail: "denied" }]), 422, { stream: true });
        expect(err.message).toBe("Governance error — Stream policy: denied");
      });

      it("does not apply to other statuses on FME paths", async () => {
        const err = await reject(governance([{ title: "P", detail: "D" }]), 400);
        expect(err.message).not.toContain("P: D");
      });

      const denied = [{ title: "P", detail: "D" }];

      it("parses when a wrapper rewrote the path but passed the original as errorPath", async () => {
        const err = await reject(governance(denied), 422, { path: "/api/v4/feature-flags", errorPath: "/fme/api/v4/feature-flags" });
        expect(err.message).toContain("P: D");
      });

      it("parses on requestStream when errorPath is set", async () => {
        const err = await reject(governance(denied), 422, { path: "/api/v4/feature-flags", errorPath: "/fme/api/v4/feature-flags", stream: true });
        expect(err.message).toContain("P: D");
      });

      it("does not parse a rewritten path without errorPath", async () => {
        const err = await reject(governance(denied), 422, { path: "/api/v4/feature-flags" });
        expect(err.message).not.toContain("P: D");
      });

      it("does not parse other statuses even when errorPath is set", async () => {
        const err = await reject(governance(denied), 400, { path: "/api/v4/feature-flags", errorPath: "/fme/api/v4/feature-flags" });
        expect(err.message).not.toContain("P: D");
      });

      it("does not apply to non-FME paths", async () => {
        const err = await reject(governance([{ title: "P", detail: "D" }]), 422, { path: "/ng/api/connectors" });
        expect(err.message).not.toContain("P: D");
      });

      it("returns just the message when there are no errors[] entries", async () => {
        const err = await reject({ detail: "Same text", details: "Same text", status: 422 });
        expect(err.message).toBe("Same text");
      });
    });

    it("leaves standard `message` bodies on non-FME paths untouched by errors[]", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({ message: "Invalid request", errors: [{ title: "field", detail: "required" }] }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
      await expect(client.request({ path: "/ng/api/connectors" })).rejects.toMatchObject({
        message: "Invalid request",
      });
    });

    it("surfaces `details` on requestStream errors", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({
          code: 400,
          message: "Unable to process JSON",
          details: "No spec should be provided with the inherit from delegate type",
        }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(
        client.requestStream({ method: "POST", path: "/ng/api/connectors" }),
      ).rejects.toMatchObject({
        message:
          "Unable to process JSON — No spec should be provided with the inherit from delegate type",
      });
    });

    it("appends chaos description on requestStream errors", async () => {
      fetchSpy.mockResolvedValue(new Response(
        JSON.stringify({
          message: "Experiment validation failed",
          description: "Target namespace is required",
        }),
        { status: 400 },
      ));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(
        client.requestStream({ method: "POST", path: "/chaos/manager/api/rest/v2/experiment" }),
      ).rejects.toMatchObject({
        message: "Experiment validation failed — Target namespace is required",
        statusCode: 400,
      });
    });

    it("throws HarnessApiError with raw body on non-JSON error", async () => {
      fetchSpy.mockResolvedValue(new Response("Bad Gateway", { status: 502 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/test" })).rejects.toThrow(/HTTP 502: Bad Gateway/);
    });

    it("returns actionable message for HTML 403 (proxy/WAF block)", async () => {
      const html = '<!doctype html><meta charset="utf-8"><meta name=viewport content="width=device-width, initial-scale=1"><title>403</title>403 Forbidden';
      fetchSpy.mockResolvedValue(new Response(html, { status: 403 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const e = err as HarnessApiError;
        expect(e.statusCode).toBe(403);
        expect(e.message).toContain("HTTP 403 Forbidden");
        expect(e.message).toContain("HARNESS_ACCOUNT_ID");
        // Should NOT contain raw HTML tags
        expect(e.message).not.toContain("<");
      }
    });

    it("returns actionable message for HTML 401", async () => {
      const html = "<html><body>Unauthorized</body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 401 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const e = err as HarnessApiError;
        expect(e.statusCode).toBe(401);
        expect(e.message).toContain("HARNESS_API_KEY");
        expect(e.message).not.toContain("<");
      }
    });

    it("reports HTML 404s without exposing intermediary details", async () => {
      const html = "<html><head><title>404 Not Found</title></head><body>Not Found</body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 404 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/test" })).rejects.toMatchObject({
        statusCode: 404,
        message: expect.stringContaining("HTML error page"),
      });
    });

    it("reports HTML 404s for streaming requests too", async () => {
      const html = "<html><body>Not Found</body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 404 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.requestStream({ method: "GET", path: "/test" })).rejects.toMatchObject({
        statusCode: 404,
        message: expect.stringContaining("HTML error page"),
      });
    });

    it("reports HTML gateway timeouts as unavailable without exposing intermediaries", async () => {
      const html = "<html><head><title>504 Gateway Time-out</title></head><body>Timed out</body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 504 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      const err = await client.request({ path: "/test" }).catch((e: unknown) => e);
      expect(err).toMatchObject({ statusCode: 504 });
      expect((err as HarnessApiError).message).toContain("requested service is unavailable");
      expect((err as HarnessApiError).message).not.toContain("Gateway Time-out");
    });

    it("keeps the credential hint for HTML 401 pages", async () => {
      const html = "<html><head><title>401 Authorization Required</title></head><body>Unauthorized</body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 401 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      await expect(client.request({ path: "/test" })).rejects.toMatchObject({
        statusCode: 401,
        message: expect.stringContaining("HARNESS_API_KEY"),
      });
    });

    it("strips JS redirect page from 401 error message", async () => {
      const redirectHtml = `<html><head><script>
        function redirectPage() {
          const signInPath = "auth/#/signin";
          const returnUrl = encodeURIComponent(window.location.href);
          window.location.href = signInPath + "?returnUrl=" + returnUrl;
        }
        redirectPage();
      </script></head><body></body></html>`;
      fetchSpy.mockResolvedValue(new Response(redirectHtml, { status: 401 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const e = err as HarnessApiError;
        expect(e.statusCode).toBe(401);
        expect(e.message).toContain("HARNESS_API_KEY");
        expect(e.message).not.toContain("redirectPage");
        expect(e.message).not.toContain("signInPath");
        expect(e.message).not.toContain("function");
        expect(e.message).not.toContain("<script");
      }
    });

    it("strips garbage JSON message containing redirect JS", async () => {
      const body = JSON.stringify({
        message: 'Harness Redirect function redirectPage() { const signInPath = "auth/#/signin"; const returnUrl = encodeURIComponent(window.location.href) }',
      });
      fetchSpy.mockResolvedValue(new Response(body, { status: 401 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const e = err as HarnessApiError;
        expect(e.statusCode).toBe(401);
        expect(e.message).toContain("HARNESS_API_KEY");
        expect(e.message).not.toContain("redirectPage");
        expect(e.message).not.toContain("signInPath");
      }
    });

    it("does not retry on 400", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "bad" }), { status: 400 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ path: "/test" })).rejects.toThrow(HarnessApiError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("does not retry on 401", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ path: "/test" })).rejects.toThrow(HarnessApiError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("request — retry logic", () => {
    it("retries on 500 and succeeds", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: "fail" }), { status: 500 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      const result = await client.request<{ data: string }>({ path: "/test" });
      expect(result.data).toBe("ok");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries on 429 and succeeds", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: "rate limited" }), { status: 429 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      const result = await client.request<{ data: string }>({ path: "/test" });
      expect(result.data).toBe("ok");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("throws after exhausting retries on 503", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "unavailable" }), { status: 503 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 1 }));

      await expect(client.request({ path: "/test" })).rejects.toThrow(HarnessApiError);
      // initial + 1 retry = 2 calls
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("does not retry on 500 when retryPolicy is 'do_not_retry'", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "fail" }), { status: 500 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ path: "/test", retryPolicy: "do_not_retry" })).rejects.toThrow(HarnessApiError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("does not retry a retryable HTTP response for an unsafe write", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "unavailable" }), { status: 503 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ method: "POST", path: "/test", body: {} })).rejects.toThrow(HarnessApiError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("does not retry a retryable HTTP response for an unsafe streaming write", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "unavailable" }), { status: 503 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.requestStream({ method: "POST", path: "/test", body: {} })).rejects.toThrow(HarnessApiError);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("retries on 500 when retryPolicy is 'safe'", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: "fail" }), { status: 500 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      const result = await client.request<{ data: string }>({ path: "/test", retryPolicy: "safe" });
      expect(result.data).toBe("ok");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries when retryPolicy is undefined (default behavior)", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ message: "fail" }), { status: 502 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      const result = await client.request<{ data: string }>({ path: "/test" });
      expect(result.data).toBe("ok");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("request — timeout", () => {
    it("throws HarnessApiError with 408 on timeout", async () => {
      fetchSpy.mockImplementation(() => new Promise((_, reject) => {
        setTimeout(() => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        }, 10);
      }));
      const client = new HarnessClient(makeConfig({ HARNESS_API_TIMEOUT_MS: 1, HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(408);
        expect((err as HarnessApiError).message).toContain("timed out");
      }
    });

    it("does not retry a timed-out write without a safe retry policy", async () => {
      const abortErr = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
      fetchSpy.mockRejectedValue(abortErr);
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ method: "POST", path: "/test", body: {} })).rejects.toMatchObject({
        statusCode: 408,
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("request — network errors", () => {
    it("reports DNS failures without inventing an HTTP response", async () => {
      fetchSpy.mockRejectedValue(
        Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }),
      );
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(503);
        expect((err as HarnessApiError).harnessCode).toBe("ENOTFOUND");
        expect((err as HarnessApiError).message).toContain("Cannot resolve the Harness API host");
        expect((err as HarnessApiError).message).toContain("HARNESS_BASE_URL");
      }
    });

    it("retries a transient network failure for a safe GET", async () => {
      vi.useFakeTimers();
      fetchSpy
        .mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 1 }));

      const result = client.request<{ data: string }>({ method: "GET", path: "/test", retryPolicy: "safe" });
      await vi.runAllTimersAsync();

      await expect(result).resolves.toEqual({ data: "ok" });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries a transient network failure for a safe streaming GET", async () => {
      vi.useFakeTimers();
      fetchSpy
        .mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }))
        .mockResolvedValueOnce(new Response("streamed", { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 1 }));

      const response = client.requestStream({ method: "GET", path: "/test", retryPolicy: "safe" });
      await vi.runAllTimersAsync();

      await expect(response).resolves.toMatchObject({ status: 200 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("does not retry a transient network failure for an unsafe write", async () => {
      fetchSpy.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 2 }));

      await expect(client.request({ method: "POST", path: "/test" })).rejects.toMatchObject({
        harnessCode: "ECONNRESET",
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("request — abort signal", () => {
    it("throws 499 immediately when signal is already aborted", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));
      const controller = new AbortController();
      controller.abort();

      try {
        await client.request({ path: "/test", signal: controller.signal });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(499);
        expect((err as HarnessApiError).message).toContain("cancelled");
      }
      // fetch should NOT have been called
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("throws 499 when signal aborts during request (no retry)", async () => {
      const controller = new AbortController();
      fetchSpy.mockImplementation(() => {
        // Abort mid-request
        controller.abort();
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        return Promise.reject(err);
      });
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 3 }));

      try {
        await client.request({ path: "/test", signal: controller.signal });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(499);
        expect((err as HarnessApiError).message).toContain("cancelled");
      }
      // Should NOT retry — only 1 call
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("passes signal through to fetch", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig());
      const controller = new AbortController();

      await client.request({ path: "/test", signal: controller.signal });

      // The signal passed to fetch should be a combined signal (AbortSignal.any)
      const fetchOptions = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(fetchOptions.signal).toBeDefined();
    });
  });

  describe("request — non-JSON responses", () => {
    it("does not return HTML from a successful proxy response as API JSON", async () => {
      const html = "<html><body><h1>502 Bad Gateway</h1></body></html>";
      fetchSpy.mockResolvedValue(new Response(html, { status: 200, headers: { "Content-Type": "text/html" } }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      try {
        await client.request({ path: "/test" });
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(502);
        expect((err as HarnessApiError).message).toContain("HTML page instead of API JSON");
        expect((err as HarnessApiError).message).not.toContain("<");
      }
    });

    it("treats empty 2xx body as success (204 / IaCM provider version 201)", async () => {
      fetchSpy.mockResolvedValue(new Response("", { status: 201 }));
      const client = new HarnessClient(makeConfig({ HARNESS_MAX_RETRIES: 0 }));

      const result = await client.request({ path: "/test" });
      expect(result).toEqual({ status: "SUCCESS", message: "No content" });
    });

    it("parses valid JSON response normally", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: "ok" }), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      const result = await client.request<{ data: string }>({ path: "/test" });
      expect(result.data).toBe("ok");
    });
  });

  describe("request — body serialization", () => {
    it("sends JSON-stringified body for objects", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "POST", path: "/test", body: { key: "val" } });

      const body = fetchSpy.mock.calls[0][1]?.body as string;
      expect(JSON.parse(body)).toEqual({ key: "val" });
    });

    it("sends raw string body as-is", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({ method: "PUT", path: "/test", body: "raw yaml content" });

      const body = fetchSpy.mock.calls[0][1]?.body as string;
      expect(body).toBe("raw yaml content");
    });

    it("sends empty string body (pipeline execute uses YAML + inputSetIdentifiers query)", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ status: "SUCCESS" }), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await client.request({
        method: "POST",
        path: "/pipeline/api/pipeline/execute/MyPipeline",
        headers: { "Content-Type": "application/yaml" },
        body: "",
        params: {
          orgIdentifier: "default",
          projectIdentifier: "PM_Signoff",
          inputSetIdentifiers: "mcp_default_runtime_inputs",
        },
      });

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.body).toBe("");
      const headers = init.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/yaml");
      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.get("inputSetIdentifiers")).toBe("mcp_default_runtime_inputs");
    });
  });

  describe("getCurrentUserId", () => {
    it("resolves UUID from /ng/api/user/currentUser", async () => {
      fetchSpy.mockResolvedValue(
        new Response(JSON.stringify({ data: { uuid: "user-uuid-123" } }), { status: 200 }),
      );
      const client = new HarnessClient(makeConfig());

      const uuid = await client.getCurrentUserId();

      expect(uuid).toBe("user-uuid-123");
      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.pathname).toBe("/ng/api/user/currentUser");
    });

    it("caches UUID for subsequent calls", async () => {
      fetchSpy.mockResolvedValue(
        new Response(JSON.stringify({ data: { uuid: "cached-uuid" } }), { status: 200 }),
      );
      const client = new HarnessClient(makeConfig());

      await client.getCurrentUserId();
      await client.getCurrentUserId();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("dedupes concurrent getCurrentUserId calls", async () => {
      let resolveFetch: (value: Response) => void = () => {};
      const fetchPromise = new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
      fetchSpy.mockImplementation(() => fetchPromise);
      const client = new HarnessClient(makeConfig());

      const p1 = client.getCurrentUserId();
      const p2 = client.getCurrentUserId();
      resolveFetch(new Response(JSON.stringify({ data: { uuid: "deduped-uuid" } }), { status: 200 }));

      const [uuid1, uuid2] = await Promise.all([p1, p2]);

      expect(uuid1).toBe("deduped-uuid");
      expect(uuid2).toBe("deduped-uuid");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("throws HarnessApiError when currentUser response has no uuid", async () => {
      fetchSpy.mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }));
      const client = new HarnessClient(makeConfig());

      await expect(client.getCurrentUserId()).rejects.toThrow("Could not resolve current user UUID");
    });

    it("clears inflight promise on failure so a retry can succeed", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: { uuid: "retry-uuid" } }), { status: 200 }),
        );
      const client = new HarnessClient(makeConfig());

      await expect(client.getCurrentUserId()).rejects.toThrow(HarnessApiError);
      const uuid = await client.getCurrentUserId();

      expect(uuid).toBe("retry-uuid");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("request — buffer maxResponseBytes", () => {
    it("rejects before buffering when Content-Length exceeds the cap", async () => {
      const cancel = vi.fn().mockResolvedValue(undefined);
      const headers = new Headers({ "content-length": String(5 * 1024 * 1024) });
      fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        headers,
        body: { cancel, getReader: () => ({ read: async () => ({ done: true }), cancel }) },
        arrayBuffer: async () => {
          throw new Error("arrayBuffer should not be called when Content-Length exceeds cap");
        },
        text: async () => "",
      } as unknown as Response);

      const client = new HarnessClient(makeConfig());
      await expect(
        client.request({
          path: "/gateway/log-service/blob",
          responseType: "buffer",
          maxResponseBytes: 2 * 1024 * 1024,
        }),
      ).rejects.toMatchObject({
        name: "HarnessApiError",
        statusCode: 413,
        message: expect.stringMatching(/too large/i),
      });
      expect(cancel).toHaveBeenCalled();
    });

    it("streams and aborts when body exceeds the cap without Content-Length", async () => {
      const chunk = new Uint8Array(1024).fill(1);
      let reads = 0;
      const cancel = vi.fn().mockResolvedValue(undefined);
      const reader = {
        read: async () => {
          reads += 1;
          if (reads <= 3) return { done: false as const, value: chunk };
          return { done: true as const };
        },
        cancel,
      };
      fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: { getReader: () => reader, cancel },
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => "",
      } as unknown as Response);

      const client = new HarnessClient(makeConfig());
      await expect(
        client.request({
          path: "/gateway/log-service/blob",
          responseType: "buffer",
          maxResponseBytes: 2048,
        }),
      ).rejects.toMatchObject({
        name: "HarnessApiError",
        statusCode: 413,
        message: expect.stringMatching(/too large/i),
      });
      expect(cancel).toHaveBeenCalled();
    });

    it("returns the buffer when under the cap", async () => {
      const payload = new Uint8Array([1, 2, 3, 4]);
      fetchSpy.mockResolvedValue(
        new Response(payload, {
          status: 200,
          headers: { "Content-Length": "4" },
        }),
      );

      const client = new HarnessClient(makeConfig());
      const buf = await client.request<ArrayBuffer>({
        path: "/gateway/log-service/blob",
        responseType: "buffer",
        maxResponseBytes: 1024,
      });
      expect(new Uint8Array(buf)).toEqual(payload);
    });
  });

  describe("getCurrentUserId — credential-scoped caching", () => {
    it("re-resolves currentUser when accountIdResolver or bearerTokenResolver changes", async () => {
      let currentAccount = "acct-1";
      let currentToken = "token-1";

      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: { uuid: "user-uuid-1" } }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: { uuid: "user-uuid-2" } }), { status: 200 }));

      const client = new HarnessClient(makeConfig({ HARNESS_MCP_MODE: "oauth" }));
      client.setAccountIdResolver(() => currentAccount);
      client.setBearerTokenResolver(() => currentToken);

      expect(await client.getCurrentUserId()).toBe("user-uuid-1");
      // Second call with same account + token hits cache
      expect(await client.getCurrentUserId()).toBe("user-uuid-1");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Token rotation invalidates cache and fetches new user UUID
      currentToken = "token-2";
      currentAccount = "acct-2";
      expect(await client.getCurrentUserId()).toBe("user-uuid-2");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });
});
