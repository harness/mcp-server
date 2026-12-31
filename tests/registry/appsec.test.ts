import { describe, it, expect, vi } from "vitest";
import { Registry } from "../../src/registry/index.js";
import { ConfigSchema, resolveAppSecApiKey, resolveProductBaseUrl, type Config } from "../../src/config.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { mergeConfigWithSessionHeaders } from "../../src/utils/session-headers.js";
import type { HarnessClientInterface } from "../../src/registry/types.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "pat.testaccount.tok.sec",
    HARNESS_ACCOUNT_ID: "testaccount",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_APPSEC_BASE_URL: "https://api.traceable.ai",
    HARNESS_APPSEC_UI_URL: "https://app.traceable.ai",
    HARNESS_APPSEC_API_KEY: "traceable-token-xyz",
    HARNESS_TOOLSETS: "+appsec",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 0,
    HARNESS_RATE_LIMIT_RPS: 100,
    HARNESS_LOG_UNSAFE_BODIES: false,
    LOG_LEVEL: "error",
    ...overrides,
  } as Config;
}

function makeMockClient(responseImpl: (opts: Record<string, unknown>) => unknown) {
  const calls: Array<Record<string, unknown>> = [];
  const client: HarnessClientInterface = {
    account: "testaccount",
    getCurrentUserId: vi.fn(async () => "user-1"),
    request: vi.fn(async (opts) => {
      calls.push(opts as unknown as Record<string, unknown>);
      return responseImpl(opts as unknown as Record<string, unknown>) as never;
    }),
  };
  return { client, calls };
}

describe("AppSec Toolset & Config", () => {
  describe("Opt-In Exposure & Contract", () => {
    it("is opt-in: excluded from default registry and loaded when HARNESS_TOOLSETS includes +appsec", () => {
      const defaultReg = new Registry(makeConfig({ HARNESS_TOOLSETS: undefined }));
      expect(defaultReg.getAllResourceTypes()).not.toContain("appsec_api");
      expect(defaultReg.getAllResourceTypes()).not.toContain("appsec_vulnerability");

      const optInReg = new Registry(makeConfig({ HARNESS_TOOLSETS: "+appsec" }));
      expect(optInReg.getAllResourceTypes()).toContain("appsec_api");
      expect(optInReg.getAllResourceTypes()).toContain("appsec_vulnerability");
      expect(optInReg.getAllResourceTypes()).not.toContain("appsec_query");
    });

    it("pins the appsec toolset resources and allows writes only on appsec_ast_red_agent", () => {
      const reg = new Registry(makeConfig());
      const appsecToolset = reg.getAllToolsets().find((t) => t.name === "appsec")!;

      expect(appsecToolset.resources.map((resource) => resource.resourceType)).toEqual([
        "appsec_api",
        "appsec_api_spec",
        "appsec_api_span",
        "appsec_entity",
        "appsec_vulnerability",
        "appsec_threat_activity",
        "appsec_security_event",
        "appsec_ast_scan",
        "appsec_inventory_trend",
        "appsec_datatype",
        "appsec_ast_auth_hook",
        "appsec_ast_plugin",
        "appsec_ast_red_agent",
      ]);

      for (const resource of appsecToolset.resources) {
        if (resource.resourceType === "appsec_ast_red_agent") continue;
        expect(resource.operations.create, resource.resourceType).toBeUndefined();
        expect(resource.operations.update, resource.resourceType).toBeUndefined();
        expect(resource.operations.delete, resource.resourceType).toBeUndefined();
      }

      const redAgent = appsecToolset.resources.find((r) => r.resourceType === "appsec_ast_red_agent")!;
      expect(Object.keys(redAgent.operations).sort()).toEqual(["create", "delete", "update"]);
      expect(redAgent.operations.create!.operationPolicy).toEqual({ risk: "medium_write", retryPolicy: "do_not_retry" });
      expect(redAgent.operations.update!.operationPolicy).toEqual({ risk: "medium_write", retryPolicy: "do_not_retry" });
      expect(redAgent.operations.delete!.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    });

    it("blocks appsec_ast_red_agent writes in HARNESS_READ_ONLY mode before any request", async () => {
      const { client, calls } = makeMockClient(() => ({ data: {} }));
      const registry = new Registry(makeConfig({ HARNESS_READ_ONLY: true }));
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", { body: { name: "a", goal: "g" } }),
      ).rejects.toThrow(/Read-only mode is enabled/);
      expect(calls).toHaveLength(0);
    });

    it("defines compactItem on every AppSec list resource and never sets skipCompact", () => {
      const reg = new Registry(makeConfig());
      const appsecToolset = reg.getAllToolsets().find((t) => t.name === "appsec")!;
      expect(appsecToolset).toBeDefined();

      for (const res of appsecToolset.resources) {
        if (res.operations.list) {
          expect(res.compactItem, `${res.resourceType} missing compactItem`).toBeTypeOf("function");
          expect(res.operations.list.skipCompact, `${res.resourceType}.list should not set skipCompact`).toBeUndefined();
        }
      }
    });
  });

  describe("Config & Product Auth Isolation (No Harness Credential Egress)", () => {
    it("strips trailing /graphql from HARNESS_APPSEC_BASE_URL in resolveProductBaseUrl", () => {
      const cfg = makeConfig({ HARNESS_APPSEC_BASE_URL: "https://api-dev.traceable.ai/graphql" });
      expect(resolveProductBaseUrl(cfg, "appsec")).toBe("https://api-dev.traceable.ai");
    });

    it("rejects HARNESS_APPSEC_API_KEY in multi-user and oauth modes", () => {
      expect(() =>
        ConfigSchema.parse({
          HARNESS_MCP_MODE: "multi-user",
          HARNESS_APPSEC_API_KEY: "secret",
        }),
      ).toThrow(/HARNESS_APPSEC_API_KEY must not be set in multi-user mode/);

      expect(() =>
        ConfigSchema.parse({
          HARNESS_MCP_MODE: "oauth",
          HARNESS_APPSEC_API_KEY: "secret",
        }),
      ).toThrow(/HARNESS_APPSEC_API_KEY must not be set in oauth mode/);
    });

    it("resolves only explicit HARNESS_APPSEC_API_KEY in single-user mode and never falls back to HARNESS_API_KEY", () => {
      expect(
        resolveAppSecApiKey({
          HARNESS_MCP_MODE: "single-user",
          HARNESS_APPSEC_API_KEY: "traceable-explicit",
        }),
      ).toBe("traceable-explicit");

      expect(
        resolveAppSecApiKey({
          HARNESS_MCP_MODE: "single-user",
          HARNESS_APPSEC_API_KEY: undefined,
        }),
      ).toBeUndefined();

      expect(
        resolveAppSecApiKey({
          HARNESS_MCP_MODE: "multi-user",
          HARNESS_APPSEC_API_KEY: "traceable-explicit",
        }),
      ).toBeUndefined();
    });

    it("sends Authorization header without Harness-Account or accountIdentifier query param when HARNESS_APPSEC_API_KEY is set", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { dataTypes: { results: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

      try {
        const cfg = makeConfig({
          HARNESS_APPSEC_BASE_URL: "https://api-dev.traceable.ai/graphql",
          HARNESS_APPSEC_API_KEY: "traceable-secret-token",
        });
        const client = new HarnessClient(cfg);
        const registry = new Registry(cfg);

        await registry.dispatch(client, "appsec_datatype", "list", {});

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
        expect(calledUrl).toBe("https://api-dev.traceable.ai/graphql");
        const headers = calledInit?.headers as Record<string, string>;
        expect(headers["Authorization"]).toBe("traceable-secret-token");
        expect(headers["Harness-Account"]).toBeUndefined();
        expect(headers["x-api-key"]).toBeUndefined();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("fails closed in single-user mode when HARNESS_APPSEC_API_KEY is unset (never sends HARNESS_API_KEY)", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      try {
        const cfg = makeConfig({ HARNESS_APPSEC_API_KEY: undefined });
        const client = new HarnessClient(cfg);
        const registry = new Registry(cfg);

        await expect(registry.dispatch(client, "appsec_datatype", "list", {})).rejects.toThrow(
          /HARNESS_API_KEY is never forwarded to Traceable/,
        );
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("fails closed in multi-user mode when x-harness-appsec-api-key is absent (never sends session x-api-key to Traceable)", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      try {
        const cfg = makeConfig({
          HARNESS_MCP_MODE: "multi-user",
          HARNESS_API_KEY: "",
          HARNESS_APPSEC_API_KEY: undefined,
        });
        const sessionCfg = mergeConfigWithSessionHeaders(cfg, {
          "x-harness-api-key": "pat.sessionuser.tok.sec",
        });
        const client = new HarnessClient(sessionCfg);

        await expect(
          client.request({
            method: "POST",
            path: "/graphql",
            product: "appsec",
            headers: { "x-api-key": "pat.sessionuser.tok.sec" },
            body: { query: "{ __typename }" },
          }),
        ).rejects.toThrow(/x-harness-appsec-api-key/);
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("authenticates multi-user sessions when x-harness-appsec-api-key is supplied on session headers", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { dataTypes: { results: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      try {
        const baseCfg = makeConfig({
          HARNESS_MCP_MODE: "multi-user",
          HARNESS_API_KEY: "",
          HARNESS_ACCOUNT_ID: "",
          HARNESS_APPSEC_API_KEY: undefined,
        });
        const sessionCfg = mergeConfigWithSessionHeaders(baseCfg, {
          "x-harness-api-key": "pat.sessionuser.tok.sec",
          "x-harness-appsec-api-key": "traceable-per-session-token",
        });
        const client = new HarnessClient(sessionCfg);
        const registry = new Registry(sessionCfg);

        await registry.dispatch(client, "appsec_datatype", "list", {});

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [, calledInit] = fetchSpy.mock.calls[0]!;
        const headers = calledInit?.headers as Record<string, string>;
        expect(headers["Authorization"]).toBe("traceable-per-session-token");
        expect(headers["x-api-key"]).toBeUndefined();
        expect(headers["x-harness-appsec-api-key"]).toBeUndefined();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("fails closed in oauth mode when x-harness-appsec-api-key is absent (never forwards HarnessID Bearer token to Traceable)", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      try {
        const cfg = makeConfig({
          HARNESS_MCP_MODE: "oauth",
          HARNESS_API_KEY: "",
          HARNESS_APPSEC_API_KEY: undefined,
        });
        const client = new HarnessClient(cfg);
        client.setBearerTokenResolver(() => "harnessid-oauth-jwt-token");
        const registry = new Registry(cfg);

        await expect(registry.dispatch(client, "appsec_datatype", "list", {})).rejects.toThrow(
          /x-harness-appsec-api-key/,
        );
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("authenticates oauth sessions when x-harness-appsec-api-key is supplied and survives index.ts sessionConfig spread", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { dataTypes: { results: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      try {
        const baseCfg = makeConfig({
          HARNESS_MCP_MODE: "oauth",
          HARNESS_API_KEY: "",
          HARNESS_ACCOUNT_ID: "",
          HARNESS_APPSEC_API_KEY: undefined,
        });
        const headerConfig = mergeConfigWithSessionHeaders(baseCfg, {
          "x-harness-appsec-api-key": "traceable-oauth-session-token",
        });
        // Mirrors src/index.ts: const sessionConfig = { ...headerConfig, HARNESS_ACCOUNT_ID: oauthCredential.accountId }
        const sessionConfig = { ...headerConfig, HARNESS_ACCOUNT_ID: "oauth-account-123" };
        const client = new HarnessClient(sessionConfig);
        client.setAccountIdResolver(() => "oauth-account-123");
        client.setBearerTokenResolver(() => "harnessid-oauth-jwt-token");
        const registry = new Registry(sessionConfig);

        await registry.dispatch(client, "appsec_datatype", "list", {});

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
        expect(calledUrl).toBe("https://api.traceable.ai/graphql");
        const headers = calledInit?.headers as Record<string, string>;
        expect(headers["Authorization"]).toBe("traceable-oauth-session-token");
        expect(headers["Harness-Account"]).toBeUndefined();
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe("appsec_api", () => {
    it("injects isLearnt=true and apiDiscoveryState defaults, flattens metrics, builds deep links, and does not mutate input", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          entities: {
            total: 1,
            results: [
              {
                entityId: "api-123",
                name: "POST /v1/payments",
                serviceName: "checkout-svc",
                environment: "prod",
                riskScore: 85,
                riskScoreCategory: "HIGH",
                numCalls: { sum: { value: 4200 } },
                errorCount: { sum: { value: 12 } },
              },
            ],
          },
        },
      }));

      const registry = new Registry(makeConfig());
      const input: Record<string, unknown> = {
        name_regex: ".*payments.*",
        has_pii: true,
        environment: "prod",
      };
      const res = (await registry.dispatch(client, "appsec_api", "list", input)) as {
        items: Array<Record<string, unknown>>;
        total: number;
        filter_url: string;
      };

      // Ensure no _-prefixed keys were written onto input
      expect(Object.keys(input).filter((k) => k.startsWith("_"))).toEqual([]);

      expect(calls).toHaveLength(1);
      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.variables.scope).toBe("API");
      const filterBy = body.variables.filterBy as Array<Record<string, unknown>>;
      expect(filterBy).toEqual(
        expect.arrayContaining([
          { keyExpression: { key: "isLearnt" }, operator: "EQUALS", value: true, type: "ATTRIBUTE" },
          {
            keyExpression: { key: "apiDiscoveryState" },
            operator: "IN",
            value: ["DISCOVERED", "UNDER_DISCOVERY"],
            type: "ATTRIBUTE",
          },
          { keyExpression: { key: "name" }, operator: "LIKE", value: ".*payments.*", type: "ATTRIBUTE" },
          { keyExpression: { key: "hasPii" }, operator: "EQUALS", value: true, type: "ATTRIBUTE" },
        ]),
      );

      expect(res.total).toBe(1);
      expect(res.items[0]).toMatchObject({
        id: "api-123",
        name: "POST /v1/payments",
        numCalls: 4200,
        errorCount: 12,
        url: "https://app.traceable.ai/inventory/endpoint/api-123",
      });
      expect(res.filter_url).toContain("https://app.traceable.ai/inventory/api-endpoints?");
    });
  });

  describe("appsec_api_spec & appsec_api_span (with Redaction & Bounding)", () => {
    it("extracts OpenAPI YAML specification in appsec_api_spec.get", async () => {
      const { client } = makeMockClient(() => ({
        data: {
          apiInsightByApiId: {
            apiDefinition: {
              definition: "openapi: 3.0.0\ninfo:\n  title: Payments API\n",
            },
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_api_spec", "get", {
        api_id: "api-123",
      })) as Record<string, unknown>;

      expect(res.api_id).toBe("api-123");
      expect(res.definition).toContain("openapi: 3.0.0");
      expect(res.url).toBe("https://app.traceable.ai/inventory/endpoint/api-123");
    });

    it("redacts Authorization/Cookie/Set-Cookie headers, redacts all cookie values, and bounds large bodies in appsec_api_span.list", async () => {
      const hugeText = "x".repeat(3000);
      const signedUrl = "https://storage.example/span.zip?X-Amz-Signature=signed-secret&X-Amz-Expires=300";
      const { client } = makeMockClient(() => ({
        data: {
          submitAnalyticsQueryBatch: {
            batchId: "b1",
            state: "COMPLETED",
            query_list: {
              results: [
                {
                  id: { value: "span-1" },
                  traceId: { value: "trace-1" },
                  apiId: { value: "api-123" },
                  apiName: { value: "POST /v1/payments" },
                  statusCode: { value: "200" },
                  sessionId: { value: "raw-session-token-123" },
                  spanRequestHeaders: {
                    value: JSON.stringify({
                      "content-type": "application/json",
                      Authorization: "Bearer super-secret-jwt",
                      Cookie: "sid=secret-cookie",
                      "x-api-key": "secret-api-key",
                    }),
                  },
                  spanRequestCookies: {
                    value: JSON.stringify({
                      session_id: "cookie-secret-val",
                      theme: "dark",
                    }),
                  },
                  spanRequestBody: {
                    value: JSON.stringify({ amount: 100, key: "customer_id", value: "user-123", signed_url: signedUrl, password: "my-secret-password" }),
                  },
                  spanResponseHeaders: {
                    value: JSON.stringify({
                      "Set-Cookie": "sid=new-secret",
                      "x-request-id": "req-1",
                    }),
                  },
                  spanResponseCookies: {
                    value: JSON.stringify({ sid: "new-secret" }),
                  },
                  spanResponseBody: { value: hugeText },
                },
              ],
            },
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_api_span", "list", {
        api_id: "api-123",
      })) as { items: Array<Record<string, unknown>>; total: number };

      expect(res.total).toBe(1);
      const span = res.items[0]!;
      expect(span.session_id).toBe("[REDACTED]");
      expect(span.request_headers).toEqual({
        "content-type": "application/json",
        Authorization: "[REDACTED]",
        Cookie: "[REDACTED]",
        "x-api-key": "[REDACTED]",
      });
      expect(span.request_cookies).toEqual({
        session_id: "[REDACTED]",
        theme: "[REDACTED]",
      });
      expect(span.response_headers).toEqual({
        "Set-Cookie": "[REDACTED]",
        "x-request-id": "req-1",
      });
      expect(span.response_cookies).toEqual({
        sid: "[REDACTED]",
      });
      expect(span.request_body).toEqual({
        amount: 100,
        key: "customer_id",
        value: "user-123",
        signed_url: signedUrl,
        password: "[REDACTED]",
      });
      expect(typeof span.response_body).toBe("string");
      expect((span.response_body as string).length).toBeLessThan(2100);
      expect(span.response_body as string).toMatch(/\.\.\.\[truncated\]$/);
    });
  });

  describe("appsec_entity", () => {
    it("automatically injects isAiAsset=true and isLearnt=true for MCP assetType queries", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: { entities: { total: 1, results: [{ entityId: "mcp-1", name: "github-mcp" }] } },
      }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_entity", "list", {
        scope: "APPLICATION_ASSET",
        asset_type: "MCP_TOOL",
      });

      const body = calls[0]!.body as { variables: { filterBy: Array<Record<string, unknown>> } };
      expect(body.variables.filterBy).toEqual(
        expect.arrayContaining([
          { keyExpression: { key: "isLearnt" }, operator: "EQUALS", value: true, type: "ATTRIBUTE" },
          { keyExpression: { key: "isAiAsset" }, operator: "EQUALS", value: true, type: "ATTRIBUTE" },
          { keyExpression: { key: "assetType" }, operator: "IN", value: ["MCP_TOOL"], type: "ATTRIBUTE" },
        ]),
      );
    });

    it("uses type: ID and idScope for MCP_TOOL get and builds base64 sidesheet URLs for ACTOR list", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          entities: {
            total: 1,
            results: [{ entityId: "actor@example.com", actorId: "actor@example.com", status: "THREAT_ACTOR" }],
          },
        },
      }));
      const registry = new Registry(makeConfig());

      const actorList = (await registry.dispatch(client, "appsec_entity", "list", {
        scope: "ACTOR",
        actor_status: "THREAT_ACTOR",
      })) as { items: Array<Record<string, unknown>> };

      const expectedB64 = Buffer.from("actor@example.com", "utf8").toString("base64");
      expect(actorList.items[0]!.url).toContain(`sheet=threat-actors-v1-sidesheet~${expectedB64}`);

      await registry.dispatch(client, "appsec_entity", "get", {
        entity_id: "tool-uuid-1",
        scope: "MCP_TOOL",
      });
      const getVars = (calls[1]!.body as { variables: { filterBy: unknown[] } }).variables;
      expect(getVars.filterBy).toEqual([
        { operator: "EQUALS", value: "tool-uuid-1", type: "ID", idScope: "MCP_TOOL" },
      ]);
    });
  });

  describe("appsec_vulnerability", () => {
    it("normalizes shorthand severities and includes mandatory SOURCES, STATUS, and results selection", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          vulnerabilitiesV3: {
            total: 2,
            results: [
              {
                VULNERABILITY_ID: { value: "vuln-1", type: "STRING" },
                DISPLAY_NAME: { value: "BOLA in Payments", type: "STRING" },
                SEVERITY: { value: "VULNERABILITY_SEVERITY_CRITICAL", type: "STRING" },
              },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_vulnerability", "list", {
        severity: "CRITICAL,HIGH",
        environment_id: "prod",
      })) as { items: Array<Record<string, unknown>>; total: number };

      const query = (calls[0]!.body as { query: string }).query;
      expect(query).toContain("VULNERABILITY_SOURCE_TYPE_RUNTIME_PROTECTION");
      expect(query).toContain("VULNERABILITY_STATUS_OPEN");
      expect(query).toContain("VULNERABILITY_SEVERITY_CRITICAL");
      expect(query).toContain("VULNERABILITY_SEVERITY_HIGH");
      expect(query).toContain("key: ENVIRONMENT_ID");
      expect(res.items[0]).toMatchObject({
        id: "vuln-1",
        VULNERABILITY_ID: "vuln-1",
        DISPLAY_NAME: "BOLA in Payments",
        SEVERITY: "VULNERABILITY_SEVERITY_CRITICAL",
      });
    });

    it("fetches distinct enum values via execute action enum_values", async () => {
      const { client } = makeMockClient(() => ({
        data: {
          STATUS: {
            results: [
              { STATUS: { value: "VULNERABILITY_STATUS_OPEN" }, count: { value: 10 } },
              { STATUS: { value: "VULNERABILITY_STATUS_FIXED" }, count: { value: 5 } },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatchExecute(
        client as never,
        "appsec_vulnerability",
        "enum_values",
        {
          body: { filter_enum_keys: ["STATUS"] },
        },
      )) as { supported_values: Record<string, { values: string[] }> };

      expect(res.supported_values.STATUS?.values).toEqual([
        "VULNERABILITY_STATUS_OPEN",
        "VULNERABILITY_STATUS_FIXED",
      ]);
    });
  });

  describe("appsec_threat_activity", () => {
    it("expands start/end time into 4 mandatory ±7-day filters and excludes Internal/Tagged/Excluded", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          threatActivity: {
            total: 1,
            results: [
              {
                ID: { value: "ta-99", type: "STRING" },
                BEHAVIOUR: { value: "SQL Injection", type: "STRING" },
                EVENT_CATEGORY: { value: "API Protection", type: "STRING" },
              },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const startMs = 1_700_000_000_000;
      const endMs = 1_700_086_400_000;
      const oneWeekMs = 604_800_000;

      const res = (await registry.dispatch(client, "appsec_threat_activity", "list", {
        start_time: startMs,
        end_time: endMs,
        event_category: "API Protection",
      })) as { items: Array<Record<string, unknown>> };

      const query = (calls[0]!.body as { query: string }).query;
      expect(query).toContain(`{ key: START_TIME_MILLIS, operator: LESS_THAN, value: ${endMs} }`);
      expect(query).toContain(`{ key: START_TIME_MILLIS, operator: GREATER_THAN, value: ${startMs - oneWeekMs} }`);
      expect(query).toContain(`{ key: LAST_SEEN_MILLIS, operator: LESS_THAN, value: ${endMs + oneWeekMs} }`);
      expect(query).toContain(`{ key: LAST_SEEN_MILLIS, operator: GREATER_THAN, value: ${startMs} }`);
      expect(query).toContain(`{ key: ACTIVITY_STATUS, operator: NOT_IN, value: ["Internal", "Tagged", "Excluded"] }`);
      expect(res.items[0]!.id).toBe("ta-99");
      expect(res.items[0]!.url).toContain("threat-activity-v2-detail~");
    });
  });

  describe("appsec_security_event & appsec_ast_scan", () => {
    it("enforces explore groupBy <-> selection symmetry and apis_under_threat filter_url", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          explore: {
            total: 1,
            results: [
              {
                apiId: { value: "api-1" },
                apiName: { value: "GET /users" },
                count_id: { value: 55 },
              },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_security_event", "list", {
        mode: "apis_under_threat",
        group_by: "apiId,apiName",
      })) as { items: Array<Record<string, unknown>>; filter_url: string };

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain(`apiId: selection(expression: { key: "apiId" }) { value type }`);
      expect(body.query).toContain(`apiName: selection(expression: { key: "apiName" }) { value type }`);
      expect(body.query).toContain(`count_id: selection(expression: { key: "id" }, aggregation: COUNT) { value type }`);
      expect(res.items[0]).toEqual({ apiId: "api-1", apiName: "GET /users", count_id: 55 });
      expect(res.filter_url).toContain("https://app.traceable.ai/apis-under-threat");
    });

    it("applies IS_METADATA=false when suite_id is provided on appsec_ast_scan", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: {
          searchAst: {
            total: 1,
            results: [
              {
                SCAN_STATUS: { value: "COMPLETED" },
                SCAN_SUITE_ID: { value: "suite-1" },
                SCAN_RUN_NUMBER: { value: 12 },
              },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_scan", "list", {
        suite_id: "suite-1",
      })) as { items: Array<Record<string, unknown>>; filter_url: string };

      const query = (calls[0]!.body as { query: string }).query;
      expect(query).toContain("{ key: IS_METADATA, operator: EQUALS, value: false }");
      expect(query).toContain("SCAN_STATUS: selection(key: SCAN_STATUS)");
      expect(res.items[0]!.SCAN_RUN_NUMBER).toBe(12);
      expect(res.filter_url).toContain("api-testing-scans-v2/scan-v2/suite-1/scan-runs");
    });
  });

  describe("appsec_inventory_trend", () => {
    it("runs preflight for current count and calculates backward daily trend and N-days-ago count without mutating input", async () => {
      const now = new Date();
      const todayKey = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
        .toISOString()
        .slice(0, 10);
      const yesterdayKey = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86_400_000,
      )
        .toISOString()
        .slice(0, 10);

      let callIndex = 0;
      const { client, calls } = makeMockClient(() => {
        callIndex++;
        if (callIndex === 1) {
          return { data: { entities: { total: 100, results: [] } } };
        }
        return {
          data: {
            submitAnalyticsQueryBatch: {
              batchId: "batch-1",
              state: "COMPLETED",
              opened_events: {
                results: [
                  { intervalStart: `${todayKey}T00:00:00Z`, count: { value: 5 } },
                  { intervalStart: `${yesterdayKey}T00:00:00Z`, count: { value: 10 } },
                ],
              },
              closed_events: {
                results: [
                  { intervalStart: `${todayKey}T00:00:00Z`, count: { value: 2 } },
                  { intervalStart: `${yesterdayKey}T00:00:00Z`, count: { value: 3 } },
                ],
              },
            },
          },
        };
      });

      const registry = new Registry(makeConfig());
      const input: Record<string, unknown> = {
        trend_type: "apis",
        period_days: 3,
      };
      const res = (await registry.dispatch(client, "appsec_inventory_trend", "list", input)) as {
        current_count: number;
        count_n_days_ago: number;
        items: Array<{ date: string; count: number }>;
      };

      expect(Object.keys(input)).toEqual(["trend_type", "period_days"]);
      expect(calls).toHaveLength(2);
      expect(res.current_count).toBe(100);
      expect(res.count_n_days_ago).toBe(90);
      expect(res.items[0]).toMatchObject({ date: todayKey, count: 100 });
      expect(res.items[1]).toMatchObject({ date: yesterdayKey, count: 90 });
    });
  });

  describe("appsec_datatype", () => {
    it("expands category names ('Financial Information') and matches individual datatype names", async () => {
      const { client } = makeMockClient(() => ({
        data: {
          dataTypes: {
            results: [
              { id: "dt-1", name: "VISA Credit Card", sensitivity: "HIGH", dataSuppression: true },
              { id: "dt-2", name: "SSN", sensitivity: "HIGH", dataSuppression: true },
              { id: "dt-3", name: "hostname", sensitivity: "LOW", dataSuppression: false },
            ],
          },
        },
      }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_datatype", "list", {
        names: "Financial Information",
      })) as { items: Array<Record<string, unknown>>; total: number };

      expect(res.total).toBe(1);
      expect(res.items[0]).toMatchObject({
        id: "dt-1",
        dataTypeId: "dt-1",
        name: "VISA Credit Card",
      });
    });
  });

  describe("appsec_ast_auth_hook", () => {
    const hooksResponse = {
      data: {
        allAstHooksV2: {
          count: 3,
          total: 3,
          results: [
            {
              createdBy: "alice",
              astHookTestStatus: "PASSED",
              astHookV2: {
                id: "hook-1",
                name: "Prod Login",
                description: "JWT login for prod",
                role: "ADMIN",
                hookMode: "NORMAL",
                authMechanismV2: "JWT",
                isDraft: false,
                scope: { environmentScope: { environmentIds: ["prod"] } },
                __typename: "AstHookV2",
              },
            },
            {
              createdBy: "bob",
              astHookTestStatus: null,
              astHookV2: {
                id: "hook-2",
                name: "Staging Basic",
                hookMode: "NORMAL",
                authMechanismV2: "BASIC_AUTH",
                isDraft: true,
                scope: null,
              },
            },
            {
              createdBy: "carol",
              astHookTestStatus: "FAILED",
              astHookV2: { id: "hook-3", name: "Script Hook", hookMode: "ADVANCED", authMechanismV2: "CUSTOM", isDraft: false },
            },
          ],
        },
      },
    };

    it("lists hooks with lightweight fields only and never selects the hook script or credentials", async () => {
      const { client, calls } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", {})) as {
        items: Array<Record<string, unknown>>;
        total: number;
      };

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(calls[0]!.path).toBe("/graphql");
      expect(body.query).toContain("allAstHooksV2");
      expect(body.query).not.toContain("filterBy");
      expect(body.query).not.toMatch(/advancedMode|hookScript|hookConfig/);
      expect(res.total).toBe(3);
      expect(res.items[0]).toEqual({
        id: "hook-1",
        name: "Prod Login",
        description: "JWT login for prod",
        role: "ADMIN",
        hookMode: "NORMAL",
        authMechanism: "JWT",
        isDraft: false,
        environmentIds: ["prod"],
        lastTestStatus: "PASSED",
        createdBy: "alice",
      });
      expect(res.items[1]).toMatchObject({ id: "hook-2", environmentIds: [], lastTestStatus: null });
    });

    it("passes environment_ids as a GraphQL variable inside filterBy", async () => {
      const { client, calls } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_ast_auth_hook", "list", { environment_ids: "prod, staging" });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("allAstHooksV2(filterBy: { environmentIds: $environmentIds })");
      expect(body.variables).toEqual({ environmentIds: ["prod", "staging"] });
    });

    type HookListResult = {
      items: Array<Record<string, unknown>>;
      total: number;
      unmatched_names?: string[];
      ambiguous_names?: Array<{ name: string; candidates: Array<{ id: unknown; name: unknown }> }>;
    };

    it("resolves partial hook names by case-insensitive substring so users need not type the exact name", async () => {
      const { client } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", {
        names: "LOGIN,script",
      })) as HookListResult;

      expect(res.items.map((i) => i.id)).toEqual(["hook-1", "hook-3"]);
      expect(res.total).toBe(2);
      expect(res.unmatched_names).toBeUndefined();
      expect(res.ambiguous_names).toBeUndefined();
    });

    it("prefers an exact name over substring hits so a full name never comes back ambiguous", async () => {
      const withBackup = structuredClone(hooksResponse);
      withBackup.data.allAstHooksV2.results.push({
        createdBy: "dave",
        astHookTestStatus: "PASSED",
        astHookV2: { id: "hook-4", name: "Prod Login Backup", hookMode: "NORMAL", authMechanismV2: "JWT", isDraft: false },
      });
      const { client } = makeMockClient(() => withBackup);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", {
        names: ["prod login"],
      })) as HookListResult;

      expect(res.items.map((i) => i.id)).toEqual(["hook-1"]);
      expect(res.ambiguous_names).toBeUndefined();
    });

    it("reports a term that hits several hooks as ambiguous, with its candidates, so the agent asks the user", async () => {
      const { client } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", {
        names: "in,script",
      })) as HookListResult;

      expect(res.items.map((i) => i.id)).toEqual(["hook-1", "hook-2", "hook-3"]);
      expect(res.ambiguous_names).toEqual([
        {
          name: "in",
          candidates: [
            { id: "hook-1", name: "Prod Login" },
            { id: "hook-2", name: "Staging Basic" },
          ],
        },
      ]);
    });

    it("lists names that match no hook in unmatched_names", async () => {
      const { client } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", {
        names: "script,missing",
      })) as HookListResult;

      expect(res.items.map((i) => i.id)).toEqual(["hook-3"]);
      expect(res.unmatched_names).toEqual(["missing"]);
    });

    it("pages hooks client-side with limit/offset while reporting the full total", async () => {
      const { client } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_auth_hook", "list", { limit: 1, offset: 1 })) as {
        items: Array<Record<string, unknown>>;
        total: number;
      };
      expect(res.items.map((i) => i.id)).toEqual(["hook-2"]);
      expect(res.total).toBe(3);
    });

    it("gets one hook by hook_id and 404s on an unknown id", async () => {
      const { client } = makeMockClient(() => hooksResponse);
      const registry = new Registry(makeConfig());
      const hook = (await registry.dispatch(client, "appsec_ast_auth_hook", "get", { hook_id: "hook-3" })) as Record<string, unknown>;
      expect(hook).toMatchObject({ id: "hook-3", name: "Script Hook", hookMode: "ADVANCED" });

      await expect(registry.dispatch(client, "appsec_ast_auth_hook", "get", { hook_id: "nope" })).rejects.toThrow(
        /AppSec auth hook "nope" not found/,
      );
    });
  });

  describe("appsec_ast_plugin", () => {
    const pluginsResponse = {
      data: {
        pluginOptions: {
          plugins: [
            {
              name: "bola",
              displayName: "Broken Object Level Authorization",
              categoryName: "authorization",
              categoryDisplayName: "Authorization",
              description: "Tests BOLA",
              tag: "OWASP-API1",
              detectionType: "ACTIVE",
              readinessStatus: "STABLE",
              sourceType: "SYSTEM",
              id: null,
              potentialGeneratedVulnerabilityTypes: ["BOLA"],
              pluginScope: null,
            },
            {
              name: "sqli",
              displayName: "SQL Injection",
              categoryName: "injection",
              categoryDisplayName: "Injection",
              description: "Tests SQLi",
              tag: "OWASP-API8",
              detectionType: "ACTIVE",
              readinessStatus: "HIGH_CONFIDENCE",
              sourceType: "SYSTEM",
              id: null,
              potentialGeneratedVulnerabilityTypes: ["SQLI"],
              pluginScope: null,
            },
            {
              name: "my-custom",
              displayName: "My Custom",
              categoryName: "custom",
              categoryDisplayName: "Custom",
              description: "Team plugin",
              tag: "custom",
              detectionType: "PASSIVE",
              readinessStatus: "STABLE",
              sourceType: "CUSTOM",
              id: "cp-1",
              potentialGeneratedVulnerabilityTypes: [],
              pluginScope: { environmentScope: { environmentIds: ["prod"] } },
            },
          ],
        },
      },
    };

    it("lists plugins without arguments and drops the bulky pluginDetails field", async () => {
      const { client, calls } = makeMockClient(() => pluginsResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_plugin", "list", {})) as {
        items: Array<Record<string, unknown>>;
        total: number;
      };

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("pluginOptions(pluginNames: $pluginNames, environmentIds: $environmentIds)");
      expect(body.query).not.toContain("pluginDetails");
      expect(body.variables).toEqual({ pluginNames: null, environmentIds: null });
      expect(res.total).toBe(3);
      expect(res.items[0]).toEqual({
        name: "bola",
        displayName: "Broken Object Level Authorization",
        category: "Authorization",
        description: "Tests BOLA",
        tag: "OWASP-API1",
        detectionType: "ACTIVE",
        readinessStatus: "STABLE",
        sourceType: "SYSTEM",
        vulnerabilityTypes: ["BOLA"],
      });
      expect(res.items[2]).toMatchObject({ id: "cp-1", environmentIds: ["prod"] });
    });

    it("forwards names and environment_ids, and filters source_type/category client-side", async () => {
      const { client, calls } = makeMockClient(() => pluginsResponse);
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_plugin", "list", {
        names: "bola,sqli,my-custom",
        environment_ids: ["prod"],
        source_type: "system",
        category: "inject",
      })) as { items: Array<Record<string, unknown>>; total: number };

      const body = calls[0]!.body as { variables: Record<string, unknown> };
      expect(body.variables).toEqual({ pluginNames: ["bola", "sqli", "my-custom"], environmentIds: ["prod"] });
      expect(res.items.map((i) => i.name)).toEqual(["sqli"]);
      expect(res.total).toBe(1);
    });

    it("defaults to 20 plugins per page so 'show me a few plugins' stays small", async () => {
      const many = Array.from({ length: 30 }, (_, i) => ({ ...pluginsResponse.data.pluginOptions.plugins[0], name: `p${i}` }));
      const { client } = makeMockClient(() => ({ data: { pluginOptions: { plugins: many } } }));
      const registry = new Registry(makeConfig());
      const res = (await registry.dispatch(client, "appsec_ast_plugin", "list", {})) as {
        items: Array<Record<string, unknown>>;
        total: number;
      };
      expect(res.items).toHaveLength(20);
      expect(res.total).toBe(30);
    });

    it("gets one plugin by plugin_name with pluginDetails and 404s on an unknown name", async () => {
      const { client, calls } = makeMockClient(() => pluginsResponse);
      const registry = new Registry(makeConfig());
      const plugin = (await registry.dispatch(client, "appsec_ast_plugin", "get", { plugin_name: "sqli" })) as Record<string, unknown>;

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("pluginDetails");
      expect(body.variables).toEqual({ pluginNames: ["sqli"], environmentIds: null });
      expect(plugin).toMatchObject({ name: "sqli", displayName: "SQL Injection" });

      await expect(registry.dispatch(client, "appsec_ast_plugin", "get", { plugin_name: "nope" })).rejects.toThrow(
        /AppSec plugin "nope" not found/,
      );
    });
  });

  describe("appsec_ast_red_agent", () => {
    it("creates a red agent with user text sent only as GraphQL variables", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { createRedAgent: { id: "ra-1", name: "orders" } } }));
      const registry = new Registry(makeConfig());
      const goal = 'Find BOLA in /orders" } }) { id } mutation { x';
      const res = await registry.dispatch(client, "appsec_ast_red_agent", "create", {
        body: { name: "orders", environmentId: "prod", goal, authHookIds: ["hook-1"], cronExpression: "0 0 2 * * ?" },
      });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(calls[0]!.method).toBe("POST");
      expect(calls[0]!.path).toBe("/graphql");
      expect(body.query).toContain("mutation CreateRedAgent(");
      expect(body.query).toContain(
        "createRedAgent(create: { name: $name, environmentId: $environmentId, configuration: { goal: $goal, authHookIds: $authHookIds, skipAuthHook: $skipAuthHook, cronExpression: $cronExpression } })",
      );
      expect(body.query).not.toContain("Find BOLA");
      expect(body.query).toContain("$environmentId: String!");
      expect(body.variables).toEqual({
        name: "orders",
        environmentId: "prod",
        goal,
        authHookIds: ["hook-1"],
        skipAuthHook: null,
        cronExpression: "0 0 2 * * ?",
      });
      expect(res).toEqual({ id: "ra-1", name: "orders" });
    });

    it("accepts snake_case aliases and splits comma-separated hook ids", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { createRedAgent: { id: "ra-2", name: "n" } } }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_ast_red_agent", "create", {
        body: { name: "n", environmentId: " staging ", goal: "g", auth_hook_ids: "hook-1, hook-2", skip_auth_hook: false },
      });
      const vars = (calls[0]!.body as { variables: Record<string, unknown> }).variables;
      expect(vars).toMatchObject({ environmentId: "staging", goal: "g", authHookIds: ["hook-1", "hook-2"], skipAuthHook: false, cronExpression: null });
    });

    it("rejects create without name, goal or environmentId before sending a request", async () => {
      const { client, calls } = makeMockClient(() => ({ data: {} }));
      const registry = new Registry(makeConfig());
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", { body: { name: "n", environmentId: "prod" } }),
      ).rejects.toThrow(/goal/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", { body: { goal: "g", environmentId: "prod" } }),
      ).rejects.toThrow(/name/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", { body: { name: "n", goal: "g", environmentId: "  " } }),
      ).rejects.toThrow(/environmentId/);
      expect(calls).toHaveLength(0);
    });

    it("rejects create with skipAuthHook=true together with authHookIds", async () => {
      const { client, calls } = makeMockClient(() => ({ data: {} }));
      const registry = new Registry(makeConfig());
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", {
          body: { name: "n", goal: "g", environmentId: "prod", authHookIds: ["hook-1"], skipAuthHook: true },
        }),
      ).rejects.toThrow(/skipAuthHook=true cannot be combined with authHookIds/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "create", {
          body: { name: "n", goal: "g", environmentId: "prod" },
        }),
      ).rejects.toThrow(/authHookIds, or set skipAuthHook=true/);
      expect(calls).toHaveLength(0);
    });

    it("requires environmentId on create and leaves it out of the update schema", () => {
      const registry = new Registry(makeConfig());
      const ops = registry.getResource("appsec_ast_red_agent").operations;
      expect(ops.create!.bodySchema?.fields.find((f) => f.name === "environmentId")?.required).toBe(true);
      expect(ops.update!.bodySchema?.fields.map((f) => f.name)).not.toContain("environmentId");
    });

    it("updates only the schedule when only cronExpression is given, leaving name, goal and hooks untouched", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      const res = await registry.dispatch(client, "appsec_ast_red_agent", "update", {
        red_agent_id: "ra-1",
        body: { cronExpression: "0 0 3 * * ?" },
      });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("mutation UpdateRedAgent($id: String!, $cronExpression: String)");
      expect(body.query).toContain("updateRedAgent(update: { id: $id, configuration: { cronExpression: $cronExpression } })");
      expect(body.query).not.toMatch(/\$name|\$goal|\$authHookIds|\$skipAuthHook/);
      expect(body.variables).toEqual({ id: "ra-1", cronExpression: "0 0 3 * * ?" });
      expect(res).toEqual({ id: "ra-1", success: true });
    });

    it("updates only the name without sending a configuration block", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { name: " orders v2 " } });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("updateRedAgent(update: { id: $id, name: $name })");
      expect(body.query).not.toContain("configuration");
      expect(body.variables).toEqual({ id: "ra-1", name: "orders v2" });
    });

    it("sends several given fields together, accepting snake_case aliases", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_ast_red_agent", "update", {
        red_agent_id: "ra-1",
        body: { goal: "new goal", auth_hook_ids: "hook-1, hook-3", skip_auth_hook: false },
      });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain(
        "configuration: { goal: $goal, authHookIds: $authHookIds, skipAuthHook: $skipAuthHook }",
      );
      expect(body.variables).toEqual({ id: "ra-1", goal: "new goal", authHookIds: ["hook-1", "hook-3"], skipAuthHook: false });
    });

    it("clears the auth hooks with skipAuthHook=true", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_ast_red_agent", "update", {
        red_agent_id: "ra-1",
        body: { skipAuthHook: true },
      });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("configuration: { skipAuthHook: $skipAuthHook }");
      expect(body.variables).toEqual({ id: "ra-1", skipAuthHook: true });
    });

    it("rejects updates the backend would silently ignore or refuse, before sending a request", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { cronExpression: " " } }),
      ).rejects.toThrow(/cannot remove a red agent's schedule/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { authHookIds: [] } }),
      ).rejects.toThrow(/skipAuthHook=true to clear/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", {
          red_agent_id: "ra-1",
          body: { authHookIds: ["hook-1"], skipAuthHook: true },
        }),
      ).rejects.toThrow(/skipAuthHook=true cannot be combined with authHookIds/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", {
          red_agent_id: "ra-1",
          body: { environmentId: "prod" },
        }),
      ).rejects.toThrow(/environment cannot be changed/);
      expect(calls).toHaveLength(0);
    });

    it("rejects an update with no fields, or a blank name or goal, before sending a request", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { updateRedAgent: { success: true } } }));
      const registry = new Registry(makeConfig());
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: {} }),
      ).rejects.toThrow(/at least one of/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { goal: "  " } }),
      ).rejects.toThrow(/"goal" cannot be blank/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { name: "" } }),
      ).rejects.toThrow(/"name" cannot be blank/);
      expect(calls).toHaveLength(0);
    });

    it("surfaces updateRedAgent success=false as an error", async () => {
      const { client } = makeMockClient(() => ({ data: { updateRedAgent: { success: false } } }));
      const registry = new Registry(makeConfig());
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { red_agent_id: "ra-1", body: { goal: "g" } }),
      ).rejects.toThrow(/updateRedAgent reported success=false/);
    });

    it("marks every update body field optional so a single field can be changed", () => {
      const registry = new Registry(makeConfig());
      const update = registry.getResource("appsec_ast_red_agent").operations.update!;
      expect(update.bodySchema?.fields.filter((f) => f.required)).toEqual([]);
      expect(update.confirmNote).toBeUndefined();
    });

    it("deletes a red agent by red_agent_id via deleteRedAgents", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { deleteRedAgents: { success: true } } }));
      const registry = new Registry(makeConfig());
      const res = await registry.dispatch(client, "appsec_ast_red_agent", "delete", { red_agent_id: "ra-9" });

      const body = calls[0]!.body as { query: string; variables: Record<string, unknown> };
      expect(body.query).toContain("deleteRedAgents(redAgentIdList: $ids)");
      expect(body.variables).toEqual({ ids: ["ra-9"] });
      expect(res).toEqual({ id: "ra-9", deleted: true });
    });

    it("rejects update and delete without red_agent_id", async () => {
      const { client, calls } = makeMockClient(() => ({ data: {} }));
      const registry = new Registry(makeConfig());
      await expect(registry.dispatch(client, "appsec_ast_red_agent", "delete", {})).rejects.toThrow(/red_agent_id/);
      await expect(
        registry.dispatch(client, "appsec_ast_red_agent", "update", { body: { goal: "g" } }),
      ).rejects.toThrow(/red_agent_id/);
      expect(calls).toHaveLength(0);
    });
  });

  describe("Pagination & Error Extraction", () => {
    it("truncates fractional limit and offset values to integers before sending to GraphQL", async () => {
      const { client, calls } = makeMockClient(() => ({
        data: { entities: { total: 0, results: [] } },
      }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_api", "list", { limit: 2.7, offset: 4.9 });

      const vars = (calls[0]!.body as { variables: { limit: number; offset: number } }).variables;
      expect(vars.limit).toBe(2);
      expect(vars.offset).toBe(4);
    });

    it("surfaces GraphQL errors[] in HTTP 200 responses as HarnessApiError", async () => {
      const { client } = makeMockClient(() => ({
        errors: [{ message: "Field 'invalidField' doesn't exist on type 'Query'" }],
      }));
      const registry = new Registry(makeConfig());

      await expect(registry.dispatch(client, "appsec_datatype", "list", {})).rejects.toThrow(
        /Field 'invalidField' doesn't exist/,
      );
    });
  });
});
