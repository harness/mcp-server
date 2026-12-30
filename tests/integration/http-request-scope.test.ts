/**
 * End-to-end local multi-tenant HTTP integration tests for request-scoped
 * x-harness-org and x-harness-project defaults.
 *
 * Exercises the real production Express runtime (`createHarnessHttpRuntime` from
 * `src/index.ts`) against a local synthetic Harness API server with synthetic
 * accounts, organizations, projects, per-account RBAC enforcement, read-only and
 * mutating operations, audit log scope verification, and deep link verification.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema, type Config } from "../../src/config.js";
import { createHarnessHttpRuntime, type HarnessHttpRuntime } from "../../src/index.js";

interface RecordedApiCall {
  method: string;
  pathname: string;
  query: Record<string, string>;
  accountHeader?: string;
  apiKeyHeader?: string;
}

interface SyntheticHarnessApi {
  baseUrl: string;
  calls: RecordedApiCall[];
  clear: () => void;
  setDelayByOrg: (delays: Record<string, number>) => void;
  close: () => Promise<void>;
}

const TENANT_ALPHA = {
  accountId: "acct-alpha",
  apiKey: "pat.acct-alpha.tokA.secretAlphaValue999",
  allowedOrgs: new Set(["org-alpha", "org-alpha-2"]),
};

const TENANT_BETA = {
  accountId: "acct-beta",
  apiKey: "pat.acct-beta.tokB.secretBetaValue888",
  allowedOrgs: new Set(["org-beta"]),
};

const TENANT_SINGLE = {
  accountId: "acct-single",
  apiKey: "pat.acct-single.tokS.secretSingleValue777",
};

function parseSseOrJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return JSON.parse(trimmed);
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  if (dataLines.length > 0) {
    return JSON.parse(dataLines[dataLines.length - 1]!);
  }
  return trimmed;
}

async function startSyntheticHarnessApi(): Promise<SyntheticHarnessApi> {
  const calls: RecordedApiCall[] = [];
  let delayByOrg: Record<string, number> = {};

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const query = Object.fromEntries(url.searchParams.entries());
    const accountHeader = typeof req.headers["harness-account"] === "string"
      ? req.headers["harness-account"]
      : undefined;
    const apiKeyHeader = typeof req.headers["x-api-key"] === "string"
      ? req.headers["x-api-key"]
      : undefined;

    calls.push({
      method: req.method ?? "GET",
      pathname: url.pathname,
      query,
      accountHeader,
      apiKeyHeader,
    });

    const org = query.orgIdentifier;
    const project = query.projectIdentifier;

    // Optional staggered delay to force overlapping concurrent in-flight requests
    const delayMs = (org && delayByOrg[org]) ?? 0;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    // Synthetic account-to-org RBAC boundary enforcement
    if (accountHeader === TENANT_ALPHA.accountId && org && !TENANT_ALPHA.allowedOrgs.has(org)) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        status: "FAILURE",
        code: "ACCESS_DENIED",
        message: `Account ${accountHeader} is not authorized for org ${org}`,
      }));
      return;
    }
    if (accountHeader === TENANT_BETA.accountId && org && !TENANT_BETA.allowedOrgs.has(org)) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        status: "FAILURE",
        code: "ACCESS_DENIED",
        message: `Account ${accountHeader} is not authorized for org ${org}`,
      }));
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");

    if (req.method === "DELETE" && url.pathname.includes("/pipeline/api/pipelines/")) {
      res.end(JSON.stringify({ status: "SUCCESS", data: true }));
      return;
    }

    if (url.pathname.includes("/pipelines/execution/summary")) {
      res.end(JSON.stringify({
        status: "SUCCESS",
        data: {
          content: [
            {
              planExecutionId: `exec-${accountHeader}-${org}-${project}`,
              pipelineIdentifier: `pipe-${org}-${project}`,
              name: `Deploy ${org}/${project}`,
              status: query.status ?? "Success",
            },
          ],
          totalElements: 1,
        },
      }));
      return;
    }

    if (url.pathname.includes("/pipelines/list")) {
      res.end(JSON.stringify({
        status: "SUCCESS",
        data: {
          content: [
            {
              identifier: `pipe-${accountHeader}-${org ?? "none"}-${project ?? "none"}`,
              name: `Pipeline ${org ?? "none"}/${project ?? "none"}`,
            },
          ],
          totalElements: 1,
        },
      }));
      return;
    }

    if (url.pathname.includes("/pipeline/api/pipelines/")) {
      const id = url.pathname.split("/").pop() ?? "pipe";
      res.end(JSON.stringify({
        status: "SUCCESS",
        data: {
          identifier: id,
          name: `Pipeline ${id}`,
          yamlPipeline: `pipeline:\n  identifier: ${id}\n`,
        },
      }));
      return;
    }

    if (url.pathname.includes("/connectors/listV2")) {
      res.end(JSON.stringify({
        status: "SUCCESS",
        data: {
          content: [
            {
              connector: {
                identifier: `conn-${accountHeader}-${org ?? "account"}-${project ?? "none"}`,
                name: "Synthetic Connector",
                type: "K8sCluster",
              },
            },
          ],
          totalElements: 1,
        },
      }));
      return;
    }

    res.end(JSON.stringify({ status: "SUCCESS", data: { content: [], totalElements: 0 } }));
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve());
    server.once("error", reject);
  });

  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    clear: () => { calls.length = 0; },
    setDelayByOrg: (delays) => { delayByOrg = delays; },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

async function startRuntime(env: Record<string, string | undefined>): Promise<{
  baseUrl: string;
  runtime: HarnessHttpRuntime;
  httpServer: Server;
  close: () => Promise<void>;
}> {
  const config: Config = ConfigSchema.parse({
    HARNESS_ALLOW_HTTP: "true",
    HARNESS_SEARCH_PROVIDER: "none",
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
    HARNESS_TOOLSETS: "pipelines,connectors",
    HARNESS_MCP_SKILLS: "off",
    LOG_LEVEL: "info",
    ...env,
  });

  const runtime = await createHarnessHttpRuntime(config, { host: "127.0.0.1", port: 0 });
  const httpServer = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    httpServer.once("listening", () => resolve());
    httpServer.once("error", reject);
  });
  const { port } = httpServer.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    runtime,
    httpServer,
    close: async () => {
      await runtime.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

async function postMcp(
  baseUrl: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; sessionId: string | null; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  return {
    status: response.status,
    sessionId: response.headers.get("mcp-session-id"),
    body: (parseSseOrJson(raw) ?? {}) as Record<string, unknown>,
  };
}

function init2025(id = 1) {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "integration-test", version: "1.0.0" },
    },
  };
}

function toolCall2025(id: number, name: string, args: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

function toolCall2026(id: number, name: string, args: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "integration-2026", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
}

function parseToolPayload(resp: { body: Record<string, unknown> }): {
  isError: boolean;
  payload: Record<string, unknown>;
} {
  const result = resp.body.result as {
    isError?: boolean;
    content?: Array<{ text?: string }>;
  } | undefined;
  const text = result?.content?.[0]?.text ?? "{}";
  return {
    isError: Boolean(result?.isError),
    payload: JSON.parse(text) as Record<string, unknown>,
  };
}

describe("HTTP request-scoped org and project defaults (multi-tenant integration)", () => {
  let api: SyntheticHarnessApi;

  beforeAll(async () => {
    api = await startSyntheticHarnessApi();
  });

  afterAll(async () => {
    await api.close();
  });

  beforeEach(() => {
    api.clear();
    api.setDelayByOrg({});
  });

  it("supports initialize defaults, post-initialize request headers, per-request overrides without session mutation, explicit precedence, audit/deep-link accuracy, and account-scope isolation", async () => {
    const stderrLines: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      stderrLines.push(args.map(String).join(" "));
    });

    const server = await startRuntime({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_BASE_URL: api.baseUrl,
    });
    try {
      // 1. Backward compatibility: 2025 session with headers on initialize only
      const initCompat = await postMcp(server.baseUrl, {
        "x-harness-api-key": TENANT_ALPHA.apiKey,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-init",
      }, init2025(1));
      expect(initCompat.status).toBe(200);
      expect(initCompat.sessionId).toBeTruthy();

      const statusCompat = await postMcp(server.baseUrl, {
        "mcp-session-id": initCompat.sessionId!,
      }, toolCall2025(2, "harness_status", {}));
      const parsedCompat = parseToolPayload(statusCompat);
      expect(parsedCompat.isError).toBe(false);
      expect(parsedCompat.payload.project).toMatchObject({ org: "org-alpha", project: "proj-init" });

      // 2. Per-request override on existing 2025 session updates API scope, deep link, AND audit events without mutating session defaults
      api.clear();
      stderrLines.length = 0;
      const getPerReq = await postMcp(server.baseUrl, {
        "mcp-session-id": initCompat.sessionId!,
        "x-harness-org": "org-alpha-2",
        "x-harness-project": "proj-req",
      }, toolCall2025(3, "harness_get", { resource_type: "pipeline", resource_id: "deploy_pipe" }));
      const parsedGet = parseToolPayload(getPerReq);
      expect(parsedGet.isError).toBe(false);
      expect(api.calls[0]!.query).toMatchObject({
        orgIdentifier: "org-alpha-2",
        projectIdentifier: "proj-req",
      });
      // Deep link reflects the resolved request scope
      expect(String(parsedGet.payload.openInHarness)).toContain("/orgs/org-alpha-2/projects/proj-req/");
      // Audit log reflects the resolved request scope (not stale initialize scope)
      const auditEvents = stderrLines
        .map((line) => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
        .filter((entry): entry is Record<string, unknown> => entry?.module === "audit");
      expect(auditEvents.some((e) => e.org_id === "org-alpha-2" && e.project_id === "proj-req")).toBe(true);

      // Next request on the same session without headers reverts cleanly to initialize defaults
      api.clear();
      const statusReverted = await postMcp(server.baseUrl, {
        "mcp-session-id": initCompat.sessionId!,
      }, toolCall2025(4, "harness_status", {}));
      const parsedReverted = parseToolPayload(statusReverted);
      expect(parsedReverted.isError).toBe(false);
      expect(parsedReverted.payload.project).toMatchObject({ org: "org-alpha", project: "proj-init" });

      // 3. Session initialized WITHOUT org/project headers honors headers sent on tools/call
      const initNoScope = await postMcp(server.baseUrl, {
        "x-harness-api-key": TENANT_ALPHA.apiKey,
      }, init2025(5));
      expect(initNoScope.status).toBe(200);

      api.clear();
      const statusFromReqHeader = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-call",
      }, toolCall2025(6, "harness_status", {}));
      expect(parseToolPayload(statusFromReqHeader).isError).toBe(false);
      expect(parseToolPayload(statusFromReqHeader).payload.project).toMatchObject({
        org: "org-alpha",
        project: "proj-call",
      });
      expect(String((parseToolPayload(statusFromReqHeader).payload.project as Record<string, unknown>).url))
        .toContain("/orgs/org-alpha/projects/proj-call/");

      // Without headers or explicit args on that session, still fails loudly
      const statusMissing = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
      }, toolCall2025(7, "harness_status", {}));
      expect(parseToolPayload(statusMissing).isError).toBe(true);
      expect(String(parseToolPayload(statusMissing).payload.error)).toContain("org_id is required");

      // 4. Explicit tool argument overrides request-scoped header default
      api.clear();
      const explicitOverride = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-call",
      }, toolCall2025(8, "harness_list", {
        resource_type: "pipeline",
        org_id: "org-alpha-2",
        project_id: "proj-explicit",
      }));
      expect(parseToolPayload(explicitOverride).isError).toBe(false);
      expect(api.calls).toHaveLength(1);
      expect(api.calls[0]!.query).toMatchObject({
        orgIdentifier: "org-alpha-2",
        projectIdentifier: "proj-explicit",
      });

      // 5. Explicit empty/whitespace tool arguments NEVER silently redirect into request header defaults
      api.clear();
      const emptyArgStatus = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-call",
      }, toolCall2025(9, "harness_status", { org_id: "", project_id: "   " }));
      expect(parseToolPayload(emptyArgStatus).isError).toBe(true);
      expect(api.calls).toHaveLength(0);

      api.clear();
      const emptyArgList = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-call",
      }, toolCall2025(10, "harness_list", { resource_type: "pipeline", org_id: "", project_id: "   " }));
      expect(parseToolPayload(emptyArgList).isError).toBe(true);
      expect(api.calls).toHaveLength(0);

      // 6. Explicit resource_scope="account" does NOT leak request-scoped org/project headers
      api.clear();
      const accountScopeList = await postMcp(server.baseUrl, {
        "mcp-session-id": initNoScope.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-call",
      }, toolCall2025(11, "harness_list", {
        resource_type: "connector",
        resource_scope: "account",
      }));
      expect(parseToolPayload(accountScopeList).isError).toBe(false);
      expect(api.calls[0]!.query.orgIdentifier).toBeUndefined();
      expect(api.calls[0]!.query.projectIdentifier).toBeUndefined();
    } finally {
      errorSpy.mockRestore();
      await server.close();
    }
  });

  it("protects mutating tools from malformed or conflicting scope headers and blank explicit args while honoring valid request defaults and overrides", async () => {
    const stderrLines: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      stderrLines.push(args.map(String).join(" "));
    });

    const server = await startRuntime({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_BASE_URL: api.baseUrl,
    });
    try {
      // Session initialized on org-alpha / proj-prod
      const initProd = await postMcp(server.baseUrl, {
        "x-harness-api-key": TENANT_ALPHA.apiKey,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-prod",
      }, init2025(1));
      expect(initProd.status).toBe(200);

      // 1. Malformed x-harness-org header on mutating harness_delete MUST fail closed (HTTP 400),
      //    NEVER silently redirecting deletion into session default org-alpha / proj-prod
      api.clear();
      const malformedDelete = await postMcp(server.baseUrl, {
        "mcp-session-id": initProd.sessionId!,
        "x-harness-org": "../malformed-secret-token-xyz",
        "x-harness-project": "proj-dev",
      }, toolCall2025(2, "harness_delete", {
        resource_type: "pipeline",
        resource_id: "critical_pipe",
        confirm: true,
      }));
      expect(malformedDelete.status).toBe(400);
      expect(malformedDelete.body.error).toMatchObject({ code: -32602 });
      expect(JSON.stringify(malformedDelete.body)).not.toContain("malformed-secret-token-xyz");
      expect(api.calls).toHaveLength(0);

      // 2. Conflicting duplicate x-harness-org header (comma-joined by HTTP) on mutating harness_delete
      //    MUST fail closed (HTTP 400) with zero downstream API calls
      api.clear();
      const conflictingDelete = await postMcp(server.baseUrl, {
        "mcp-session-id": initProd.sessionId!,
        "x-harness-org": "org-alpha, org-alpha-2",
        "x-harness-project": "proj-dev",
      }, toolCall2025(3, "harness_delete", {
        resource_type: "pipeline",
        resource_id: "critical_pipe",
        confirm: true,
      }));
      expect(conflictingDelete.status).toBe(400);
      expect(conflictingDelete.body.error).toMatchObject({ code: -32602 });
      expect(api.calls).toHaveLength(0);

      // 3. Explicit whitespace-only org_id on mutating harness_delete fails loudly with ZERO API calls
      api.clear();
      const blankArgDelete = await postMcp(server.baseUrl, {
        "mcp-session-id": initProd.sessionId!,
        "x-harness-org": "org-alpha",
        "x-harness-project": "proj-prod",
      }, toolCall2025(4, "harness_delete", {
        resource_type: "pipeline",
        resource_id: "critical_pipe",
        org_id: "   ",
        confirm: true,
      }));
      expect(parseToolPayload(blankArgDelete).isError).toBe(true);
      expect(api.calls).toHaveLength(0);

      // 4. Valid per-request header targets org-alpha-2 / proj-dev cleanly, and audit event records that scope
      api.clear();
      stderrLines.length = 0;
      const validHeaderDelete = await postMcp(server.baseUrl, {
        "mcp-session-id": initProd.sessionId!,
        "x-harness-org": "org-alpha-2",
        "x-harness-project": "proj-dev",
      }, toolCall2025(5, "harness_delete", {
        resource_type: "pipeline",
        resource_id: "dev_pipe",
        confirm: true,
      }));
      expect(validHeaderDelete.status).toBe(200);
      expect(parseToolPayload(validHeaderDelete).isError).toBe(false);
      expect(api.calls).toHaveLength(1);
      expect(api.calls[0]!.method).toBe("DELETE");
      expect(api.calls[0]!.query).toMatchObject({
        orgIdentifier: "org-alpha-2",
        projectIdentifier: "proj-dev",
      });
      const deleteAudits = stderrLines
        .map((line) => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
        .filter((entry): entry is Record<string, unknown> => entry?.module === "audit" && entry?.operation === "delete");
      expect(deleteAudits.some((e) => e.org_id === "org-alpha-2" && e.project_id === "proj-dev")).toBe(true);

      // 5. Explicit valid tool argument overrides request header on mutating harness_delete
      api.clear();
      const explicitArgDelete = await postMcp(server.baseUrl, {
        "mcp-session-id": initProd.sessionId!,
        "x-harness-org": "org-alpha-2",
        "x-harness-project": "proj-dev",
      }, toolCall2025(6, "harness_delete", {
        resource_type: "pipeline",
        resource_id: "dev_pipe",
        org_id: "org-alpha",
        project_id: "proj-explicit",
        confirm: true,
      }));
      expect(explicitArgDelete.status).toBe(200);
      expect(parseToolPayload(explicitArgDelete).isError).toBe(false);
      expect(api.calls[0]!.query).toMatchObject({
        orgIdentifier: "org-alpha",
        projectIdentifier: "proj-explicit",
      });

      // Raw malformed header never appeared in stderr logs
      expect(stderrLines.join("\n")).not.toContain("malformed-secret-token-xyz");
    } finally {
      errorSpy.mockRestore();
      await server.close();
    }
  });

  it("isolates simultaneous concurrent multi-tenant requests across 2025 sessions and 2026 stateless calls with zero cross-tenant leakage", async () => {
    const server = await startRuntime({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_BASE_URL: api.baseUrl,
    });
    try {
      // Stagger backend latency by org to guarantee overlapping async execution
      api.setDelayByOrg({
        "org-alpha": 35,
        "org-alpha-2": 10,
        "org-beta": 20,
      });

      const [initAlpha, initBeta] = await Promise.all([
        postMcp(server.baseUrl, {
          "x-harness-api-key": TENANT_ALPHA.apiKey,
          "x-harness-org": "org-alpha",
          "x-harness-project": "proj-alpha-base",
        }, init2025(1)),
        postMcp(server.baseUrl, {
          "x-harness-api-key": TENANT_BETA.apiKey,
          "x-harness-org": "org-beta",
          "x-harness-project": "proj-beta-base",
        }, init2025(2)),
      ]);

      api.clear();

      // Fire overlapping requests: same-session different per-request headers,
      // explicit overrides, cross-session tenants, and 2026-07-28 stateless clients.
      const jobs = [
        {
          expected: { account: TENANT_ALPHA.accountId, apiKey: TENANT_ALPHA.apiKey, org: "org-alpha", project: "proj-alpha-base" },
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initAlpha.sessionId!,
          }, toolCall2025(101, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_ALPHA.accountId, apiKey: TENANT_ALPHA.apiKey, org: "org-alpha-2", project: "proj-alpha-req" },
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initAlpha.sessionId!,
            "x-harness-org": "org-alpha-2",
            "x-harness-project": "proj-alpha-req",
          }, toolCall2025(102, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_ALPHA.accountId, apiKey: TENANT_ALPHA.apiKey, org: "org-alpha", project: "proj-alpha-arg" },
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initAlpha.sessionId!,
            "x-harness-org": "org-alpha-2",
            "x-harness-project": "proj-alpha-req",
          }, toolCall2025(103, "harness_list", {
            resource_type: "pipeline",
            org_id: "org-alpha",
            project_id: "proj-alpha-arg",
          })),
        },
        {
          expected: { account: TENANT_BETA.accountId, apiKey: TENANT_BETA.apiKey, org: "org-beta", project: "proj-beta-base" },
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initBeta.sessionId!,
          }, toolCall2025(104, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_BETA.accountId, apiKey: TENANT_BETA.apiKey, org: "org-beta", project: "proj-beta-req" },
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initBeta.sessionId!,
            "x-harness-project": "proj-beta-req",
          }, toolCall2025(105, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_ALPHA.accountId, apiKey: TENANT_ALPHA.apiKey, org: "org-alpha", project: "proj-alpha-2026" },
          run: () => postMcp(server.baseUrl, {
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "harness_list",
            "x-harness-api-key": TENANT_ALPHA.apiKey,
            "x-harness-org": "org-alpha",
            "x-harness-project": "proj-alpha-2026",
          }, toolCall2026(106, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_BETA.accountId, apiKey: TENANT_BETA.apiKey, org: "org-beta", project: "proj-beta-2026" },
          run: () => postMcp(server.baseUrl, {
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "harness_list",
            "x-harness-api-key": TENANT_BETA.apiKey,
            "x-harness-org": "org-beta",
            "x-harness-project": "proj-beta-2026",
          }, toolCall2026(107, "harness_list", { resource_type: "pipeline" })),
        },
        {
          expected: { account: TENANT_ALPHA.accountId, apiKey: TENANT_ALPHA.apiKey, org: "org-alpha-2", project: "proj-status-a" },
          isStatus: true,
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initAlpha.sessionId!,
            "x-harness-org": "org-alpha-2",
            "x-harness-project": "proj-status-a",
          }, toolCall2025(108, "harness_status", {})),
        },
        {
          expected: { account: TENANT_BETA.accountId, apiKey: TENANT_BETA.apiKey, org: "org-beta", project: "proj-status-b" },
          isStatus: true,
          run: () => postMcp(server.baseUrl, {
            "mcp-session-id": initBeta.sessionId!,
            "x-harness-org": "org-beta",
            "x-harness-project": "proj-status-b",
          }, toolCall2025(109, "harness_status", {})),
        },
      ];

      const results = await Promise.all(jobs.map(async (job) => ({ job, resp: await job.run() })));

      for (const { job, resp } of results) {
        expect(resp.status).toBe(200);
        const { isError, payload } = parseToolPayload(resp);
        expect(isError).toBe(false);
        if (job.isStatus) {
          expect(payload.project).toMatchObject({
            org: job.expected.org,
            project: job.expected.project,
          });
          const recent = payload.recent_activity as Array<{ execution_id: string }>;
          expect(recent[0]?.execution_id).toBe(
            `exec-${job.expected.account}-${job.expected.org}-${job.expected.project}`,
          );
        } else {
          const items = payload.items as Array<{ identifier: string }>;
          expect(items[0]?.identifier).toBe(
            `pipe-${job.expected.account}-${job.expected.org}-${job.expected.project}`,
          );
        }
      }

      // Every recorded downstream call must pair the account with its own API key and authorized org
      for (const call of api.calls) {
        if (call.accountHeader === TENANT_ALPHA.accountId) {
          expect(call.apiKeyHeader).toBe(TENANT_ALPHA.apiKey);
          expect(TENANT_ALPHA.allowedOrgs.has(call.query.orgIdentifier!)).toBe(true);
        } else if (call.accountHeader === TENANT_BETA.accountId) {
          expect(call.apiKeyHeader).toBe(TENANT_BETA.apiKey);
          expect(TENANT_BETA.allowedOrgs.has(call.query.orgIdentifier!)).toBe(true);
        } else {
          throw new Error(`Unexpected account header: ${String(call.accountHeader)}`);
        }
      }
    } finally {
      await server.close();
    }
  });

  it("enforces existing authorization boundaries, preserves defaults on empty headers, fails closed on malformed 2025/2026 headers, and never logs credentials", async () => {
    const stderrLines: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      stderrLines.push(args.map(String).join(" "));
    });

    const multiServer = await startRuntime({
      HARNESS_MCP_MODE: "multi-user",
      HARNESS_BASE_URL: api.baseUrl,
    });
    const singleServer = await startRuntime({
      HARNESS_MCP_MODE: "single-user",
      HARNESS_BASE_URL: api.baseUrl,
      HARNESS_API_KEY: TENANT_SINGLE.apiKey,
      HARNESS_ORG: "default-org",
      HARNESS_PROJECT: "default-proj",
    });

    try {
      // 1. Existing auth boundary: Alpha passing Beta's org header cannot access Beta's org
      const initAlpha = await postMcp(multiServer.baseUrl, {
        "x-harness-api-key": TENANT_ALPHA.apiKey,
      }, init2025(1));
      const crossTenantList = await postMcp(multiServer.baseUrl, {
        "mcp-session-id": initAlpha.sessionId!,
        "x-harness-org": "org-beta",
        "x-harness-project": "proj-beta",
      }, toolCall2025(2, "harness_list", { resource_type: "pipeline" }));
      const crossTenantText = JSON.stringify(crossTenantList.body);
      const crossTenantResult = crossTenantList.body.result as { isError?: boolean } | undefined;
      expect(Boolean(crossTenantList.body.error) || crossTenantResult?.isError === true).toBe(true);
      expect(crossTenantText).toContain("not authorized for org org-beta");
      expect(api.calls.at(-1)?.accountHeader).toBe(TENANT_ALPHA.accountId);
      expect(api.calls.at(-1)?.apiKeyHeader).toBe(TENANT_ALPHA.apiKey);

      // 2. Multi-user rejects x-api-key (without x-harness-api-key)
      const initWrongHeader = await postMcp(multiServer.baseUrl, {
        "x-api-key": TENANT_ALPHA.apiKey,
        "x-harness-org": "org-alpha",
      }, init2025(3));
      expect(initWrongHeader.status).toBe(401);
      expect(initWrongHeader.body.error).toMatchObject({ code: -32001 });

      // 3. Malformed scope headers fail closed on 2025 initialize AND 2026 stateless calls
      const badInit = await postMcp(singleServer.baseUrl, {
        "x-harness-project": "../malformed/secret-leak-token-42",
      }, init2025(4));
      expect(badInit.status).toBe(400);
      expect(badInit.body.error).toMatchObject({ code: -32602 });

      const badStateless = await postMcp(multiServer.baseUrl, {
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "harness_status",
        "x-harness-api-key": TENANT_ALPHA.apiKey,
        "x-harness-org": "orgA, orgB",
      }, toolCall2026(5, "harness_status", {}));
      expect(badStateless.status).toBe(400);
      expect(badStateless.body.error).toMatchObject({ code: -32602 });

      // 4. Single-user mode preserves deployment defaults when headers are empty/absent
      //    and ignores identity override headers
      api.clear();
      const initSingle = await postMcp(singleServer.baseUrl, {
        "x-harness-api-key": TENANT_ALPHA.apiKey,
        "x-harness-account-id": TENANT_ALPHA.accountId,
        "x-harness-org": "",
        "x-harness-project": "",
      }, init2025(6));
      expect(initSingle.status).toBe(200);

      const singleCall = await postMcp(singleServer.baseUrl, {
        "mcp-session-id": initSingle.sessionId!,
        "x-harness-org": "",
      }, toolCall2025(7, "harness_status", {}));
      const parsedSingle = parseToolPayload(singleCall);
      expect(parsedSingle.isError).toBe(false);
      expect(parsedSingle.payload.project).toMatchObject({
        org: "default-org",
        project: "default-proj",
      });
      // Identity remained operator's single-user key, NOT attacker's x-harness-api-key
      expect(api.calls.every((c) => c.accountHeader === TENANT_SINGLE.accountId)).toBe(true);
      expect(api.calls.every((c) => c.apiKeyHeader === TENANT_SINGLE.apiKey)).toBe(true);

      // 5. Verify zero sensitive credentials or malformed raw header values were logged
      const combinedLogs = stderrLines.join("\n");
      expect(combinedLogs).not.toContain(TENANT_ALPHA.apiKey);
      expect(combinedLogs).not.toContain(TENANT_BETA.apiKey);
      expect(combinedLogs).not.toContain(TENANT_SINGLE.apiKey);
      expect(combinedLogs).not.toContain("secret-leak-token-42");
    } finally {
      errorSpy.mockRestore();
      await multiServer.close();
      await singleServer.close();
    }
  });
});
