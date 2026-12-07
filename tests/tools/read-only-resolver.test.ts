/**
 * Per-call read-only (Registry `readOnlyResolver`) at the tool-handler level.
 *
 * The resolver lets an embedder decide per request whether writes are allowed,
 * without changing what `tools/list` advertises. These tests pin the contract
 * an agent sees: a write tool returns a tool-level error (`isError: true`)
 * whose body carries the stable `READ_ONLY_MODE` code, nothing is sent to
 * Harness, no confirmation prompt is shown, and the same server accepts writes
 * again as soon as the resolver flips back.
 */
import { describe, it, expect, vi } from "vitest";
import * as z from "zod/v4";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { Registry } from "../../src/registry/index.js";
import { registerAllTools } from "../../src/tools/index.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../src/tools/harness-update.js";
import { registerDeleteTool } from "../../src/tools/harness-delete.js";
import { registerExecuteTool } from "../../src/tools/harness-execute.js";
import { AuditManager } from "../../src/audit/manager.js";
import type { AuditEvent } from "../../src/audit/types.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_SCHEMA_MODE: "full",
    ...overrides,
  } as Config;
}

function makeClient(requestFn: ReturnType<typeof vi.fn>): HarnessClient {
  return { request: requestFn, account: "test-account" } as unknown as HarnessClient;
}

/** Minimal McpServer stub that captures registered tools and counts elicitations. */
function makeMcpServer() {
  const tools = new Map<string, (...args: unknown[]) => Promise<ToolResult>>();
  const elicitInput = vi.fn().mockResolvedValue({ action: "accept", content: { confirm: true } });
  return {
    server: { getClientCapabilities: () => ({ elicitation: { form: {} } }), elicitInput },
    registerTool: vi.fn((name: string, _schema: unknown, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, handler);
    }),
    elicitInput,
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const handler = tools.get(name);
      if (!handler) throw new Error(`Tool "${name}" not registered`);
      return handler(args, toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION)) as Promise<ToolResult>;
    },
  } as any;
}

function parse(result: ToolResult): { error?: string; code?: string } {
  return JSON.parse(result.content[0]!.text);
}

function expectReadOnlyRejection(result: ToolResult): void {
  expect(result.isError).toBe(true);
  const body = parse(result);
  expect(body.code).toBe("READ_ONLY_MODE");
  expect(body.error).toMatch(/^Read-only mode is enabled/);
  expect(body.error).toContain("do not retry");
}

const PIPELINE_YAML = { yamlPipeline: "pipeline:\n  name: Test\n  identifier: test" };

describe("readOnlyResolver at the tool-handler level", () => {
  function setup(readOnly: () => boolean, audit?: AuditManager) {
    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines" });
    const registry = new Registry(config, { readOnlyResolver: readOnly, auditManager: audit });
    const request = vi.fn().mockResolvedValue({ data: { identifier: "p1" } });
    const server = makeMcpServer();
    const client = makeClient(request);
    registerCreateTool(server, registry, client, config);
    registerUpdateTool(server, registry, client, config);
    registerDeleteTool(server, registry, client, config);
    registerExecuteTool(server, registry, client, config);
    return { server, request };
  }

  it.each([
    ["harness_create", { resource_type: "pipeline", body: PIPELINE_YAML }],
    ["harness_update", { resource_type: "pipeline", resource_id: "p1", body: PIPELINE_YAML }],
    ["harness_delete", { resource_type: "pipeline", resource_id: "p1" }],
    ["harness_execute", { resource_type: "pipeline_dynamic_execution", action: "run", resource_id: "p1", body: { yaml: "pipeline: {}\n" } }],
  ])("%s returns READ_ONLY_MODE, sends nothing and does not prompt", async (tool, args) => {
    const { server, request } = setup(() => true);

    expectReadOnlyRejection(await server.call(tool, args));

    expect(request).not.toHaveBeenCalled();
    expect(server.elicitInput).not.toHaveBeenCalled();
  });

  it("a resolver that throws blocks the write (fail closed) with the same code", async () => {
    const { server, request } = setup(() => {
      throw new Error("no request context");
    });

    expectReadOnlyRejection(await server.call("harness_create", { resource_type: "pipeline", body: PIPELINE_YAML }));
    expect(request).not.toHaveBeenCalled();
  });

  it("allows writes again as soon as the resolver flips back, on the same server", async () => {
    let readOnly = true;
    const { server, request } = setup(() => readOnly);
    const args = { resource_type: "pipeline", body: PIPELINE_YAML };

    expectReadOnlyRejection(await server.call("harness_create", args));
    expect(request).not.toHaveBeenCalled();

    readOnly = false;
    const allowed = await server.call("harness_create", args);
    expect(allowed.isError).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();

    readOnly = true;
    expectReadOnlyRejection(await server.call("harness_create", args));
    expect(request).toHaveBeenCalledOnce();
  });

  it("emits a blocked audit row for a resolver-driven block", async () => {
    const events: AuditEvent[] = [];
    const audit = new AuditManager();
    audit.addSink({ name: "test", emit: (e) => void events.push(e) });
    const { server } = setup(() => true, audit);

    expectReadOnlyRejection(await server.call("harness_delete", { resource_type: "pipeline", resource_id: "p1" }));

    expect(events).toHaveLength(1);
    expect(events[0]!.tool).toBe("harness_delete");
    expect(events[0]!.outcome).toBe("blocked");
    expect(events[0]!.confirmation).toBe("blocked");
    expect(events[0]!.error).toContain("Read-only mode");
  });

  it("keeps read-risk actions working: batch HQL validate fans out while read-only", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "knowledge-graph" });
    const registry = new Registry(config, { readOnlyResolver: () => true });
    const request = vi.fn().mockResolvedValue({ is_valid: true, errors: [] });
    const server = makeMcpServer();
    registerExecuteTool(server, registry, makeClient(request), config);

    const result = await server.call("harness_execute", {
      resource_type: "hql_query",
      action: "validate",
      queries: [{ query_string: 'find view "x"' }],
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("the unchanged HARNESS_READ_ONLY env path now carries the code too", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines", HARNESS_READ_ONLY: true });
    const registry = new Registry(config);
    const request = vi.fn();
    const server = makeMcpServer();
    registerCreateTool(server, registry, makeClient(request), config);

    expectReadOnlyRejection(await server.call("harness_create", { resource_type: "pipeline", body: PIPELINE_YAML }));
    expect(request).not.toHaveBeenCalled();
  });
});

describe("tools/list is independent of the resolver", () => {
  function advertised(readOnly: boolean): string {
    const config = makeConfig({ HARNESS_SCHEMA_MODE: "compact" });
    const tools = new Map<string, unknown>();
    const server = {
      registerTool: vi.fn((name: string, def: { description?: string; inputSchema: unknown; outputSchema?: unknown; annotations?: unknown }) => {
        const input = def.inputSchema as z.ZodType;
        tools.set(name, {
          description: def.description,
          annotations: def.annotations,
          input: z.toJSONSchema(input),
          output: def.outputSchema ? z.toJSONSchema(def.outputSchema as z.ZodType) : undefined,
        });
      }),
    };
    const registry = new Registry(config, { readOnlyResolver: () => readOnly });
    registerAllTools(server as never, registry, makeClient(vi.fn()), config);
    return JSON.stringify([...tools.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }

  it("advertises byte-identical tools whether or not the resolver says read-only", () => {
    expect(advertised(true)).toBe(advertised(false));
  });
});
