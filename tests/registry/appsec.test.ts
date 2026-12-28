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

    it("pins the appsec toolset to read-only resources", () => {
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
      ]);

      for (const resource of appsecToolset.resources) {
        expect(resource.operations.create, resource.resourceType).toBeUndefined();
        expect(resource.operations.update, resource.resourceType).toBeUndefined();
        expect(resource.operations.delete, resource.resourceType).toBeUndefined();
      }
    });

    it("keeps the whole result of HQL aggregate lists, and compact projections on the rest", () => {
      const reg = new Registry(makeConfig());
      const appsecToolset = reg.getAllToolsets().find((t) => t.name === "appsec")!;
      expect(appsecToolset).toBeDefined();

      for (const res of appsecToolset.resources) {
        if (res.operations.list) {
          expect(res.compactItem, `${res.resourceType} missing compactItem`).toBeTypeOf("function");
          const aggregates = [
            "appsec_api",
            "appsec_api_span",
            "appsec_entity",
            "appsec_threat_activity",
            "appsec_security_event",
            "appsec_inventory_trend",
          ].includes(res.resourceType);
          // HQL lists project every requested field; compaction would drop them.
          expect(res.operations.list.skipCompact, res.resourceType).toBe(
            aggregates ? true : undefined,
          );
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

  describe("appsec_ast_scan", () => {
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

  describe("Pagination & Error Extraction", () => {
    it("truncates fractional limit and offset values to integers before sending to GraphQL", async () => {
      const { client, calls } = makeMockClient(() => ({ data: { vulnerabilitiesV3: { total: 0, results: [] } } }));
      const registry = new Registry(makeConfig());
      await registry.dispatch(client, "appsec_vulnerability", "list", { limit: 2.7, offset: 4.9 });

      const { query } = calls[0]!.body as { query: string };
      expect(query).toMatch(/limit: 2\s+offset: 4\s/);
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
