/**
 * MCP `2026-07-28` conformance tests (`G-wire`) for Skills over MCP
 * (`io.modelcontextprotocol/skills`, SEP-2640).
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  createMcpHandler,
} from "@modelcontextprotocol/server";
import { SKILLS_EXTENSION_ID } from "@modelcontextprotocol/server/ext/skills";
import { createHarnessServer } from "../../src/index.js";
import type { Config } from "../../src/config.js";
import { attachHarnessSkills } from "../../src/skills/index.js";
import { buildLoadedSkillCatalog } from "../../src/skills/loader.js";
import { Registry } from "../../src/registry/index.js";
import { McpServer } from "@modelcontextprotocol/server";
import { makeConfig } from "../tools/diagnose/helpers.js";

const VERSION = "2026-07-28";

function envelope() {
  return {
    [PROTOCOL_VERSION_META_KEY]: VERSION,
    [CLIENT_INFO_META_KEY]: { name: "skills-conformance", version: "1.0.0" },
    [CLIENT_CAPABILITIES_META_KEY]: {
      extensions: { [SKILLS_EXTENSION_ID]: {} },
    },
  };
}

function rpc(id: number, method: string, params: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { ...params, _meta: envelope() },
  };
}

function protocolHeaders(method: string, name?: string): Record<string, string> {
  return {
    "MCP-Protocol-Version": VERSION,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
}

function buildHandler(overrides: Partial<Config> = {}) {
  const config = makeConfig({
    HARNESS_MCP_REQUEST_STATE_KEY: "conformance-request-state-key-32b",
    ...overrides,
  });
  return createMcpHandler(() => createHarnessServer(config).server, { legacy: "reject" });
}

async function post(
  mcp: ReturnType<typeof buildHandler>,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await mcp.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  const jsonText = text.startsWith("data:")
    ? text.split("\n").filter((line) => line.startsWith("data:")).at(-1)?.slice(5).trim() ?? "{}"
    : text;
  return { status: response.status, body: JSON.parse(jsonText) as Record<string, unknown> };
}

describe("Skills over MCP (io.modelcontextprotocol/skills) — 2026-07-28 wire conformance", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("advertises io.modelcontextprotocol/skills on server/discover and round-trips skills/list -> skills/get -> resources/read with verified SHA-256 digests", async () => {
    const mcp = buildHandler({ HARNESS_TOOLSETS: "pipelines" });

    const discovered = await post(mcp, rpc(1, "server/discover"), protocolHeaders("server/discover"));
    expect(discovered.status).toBe(200);
    const discoverResult = discovered.body.result as {
      capabilities?: { resources?: unknown; extensions?: Record<string, unknown> };
    };
    expect(discoverResult.capabilities?.resources).toBeDefined();
    expect(discoverResult.capabilities?.extensions?.[SKILLS_EXTENSION_ID]).toEqual({
      directoryRead: true,
    });

    const listed = await post(mcp, rpc(2, "skills/list"), protocolHeaders("skills/list"));
    expect(listed.status).toBe(200);
    const listResult = listed.body.result as {
      resultType?: string;
      cacheScope?: string;
      ttlMs?: number;
      skills?: Array<{
        uri: string;
        frontmatter: { name: string; description: string };
        resources: Array<{ uri: string; digest: string; size: number }>;
      }>;
    };
    expect(listResult.resultType).toBe("complete");
    expect(listResult.cacheScope).toBe("private");
    expect(listResult.ttlMs).toBe(60_000);
    expect(Array.isArray(listResult.skills)).toBe(true);

    const conventions = listResult.skills?.find((s) => s.frontmatter.name === "harness-platform-conventions");
    expect(conventions).toBeDefined();
    expect(conventions!.uri).toBe("skill://harness-platform-conventions/SKILL.md");
    expect(conventions!.resources.length).toBeGreaterThanOrEqual(3);

    const got = await post(
      mcp,
      rpc(3, "skills/get", { uri: conventions!.uri }),
      protocolHeaders("skills/get"),
    );
    expect(got.status).toBe(200);
    const gotResult = got.body.result as { resultType?: string; skill?: typeof conventions };
    expect(gotResult.resultType).toBe("complete");
    expect(gotResult.skill).toEqual(conventions);

    // Verify every file in the manifest via resources/read (exact SHA-256 and byte length)
    for (const [idx, manifestFile] of conventions!.resources.entries()) {
      const readRes = await post(
        mcp,
        rpc(10 + idx, "resources/read", { uri: manifestFile.uri }),
        protocolHeaders("resources/read", manifestFile.uri),
      );
      expect(readRes.status).toBe(200);
      const contents = (
        readRes.body.result as { contents?: Array<{ uri: string; mimeType?: string; text?: string }> }
      ).contents;
      expect(contents).toHaveLength(1);
      const text = contents![0]!.text ?? "";
      const bytes = Buffer.from(text, "utf8");
      const sha = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      expect(bytes.byteLength).toBe(manifestFile.size);
      expect(sha).toBe(manifestFile.digest);
    }

    // Skill files must NOT clutter general @ resources/list
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      status: "SUCCESS",
      data: { content: [{ identifier: "example", name: "Example" }], totalElements: 1 },
    })));
    const resList = await post(mcp, rpc(99, "resources/list"), protocolHeaders("resources/list"));
    const listedResources = (resList.body.result as { resources?: Array<{ uri: string }> }).resources ?? [];
    expect(listedResources).toContainEqual(expect.objectContaining({ uri: "pipeline:///example" }));
    expect(listedResources.some((r) => r.uri.startsWith("skill://"))).toBe(false);

    // resources/directory/read lists skill root and nested references/ directory
    const rootDir = await post(
      mcp,
      rpc(100, "resources/directory/read", { uri: "skill://harness-platform-conventions" }),
      protocolHeaders("resources/directory/read", "skill://harness-platform-conventions"),
    );
    expect(rootDir.status).toBe(200);
    const rootChildren = (
      rootDir.body.result as { resources?: Array<{ uri: string; name: string; mimeType?: string }> }
    ).resources ?? [];
    expect(rootChildren).toContainEqual(
      expect.objectContaining({ uri: "skill://harness-platform-conventions/SKILL.md", name: "SKILL.md" }),
    );
    expect(rootChildren).toContainEqual({
      uri: "skill://harness-platform-conventions/references",
      name: "references",
      mimeType: "inode/directory",
    });

    const refsDir = await post(
      mcp,
      rpc(101, "resources/directory/read", { uri: "skill://harness-platform-conventions/references" }),
      protocolHeaders("resources/directory/read", "skill://harness-platform-conventions/references"),
    );
    expect(refsDir.status).toBe(200);
    const refUris = (
      (refsDir.body.result as { resources?: Array<{ uri: string }> }).resources ?? []
    ).map((r) => r.uri);
    expect(refUris).toContain("skill://harness-platform-conventions/references/scope-resolution.md");

    const fileAsDir = await post(
      mcp,
      rpc(102, "resources/directory/read", { uri: "skill://harness-platform-conventions/SKILL.md" }),
      protocolHeaders("resources/directory/read", "skill://harness-platform-conventions/SKILL.md"),
    );
    expect((fileAsDir.body.error as { code?: number } | undefined)?.code).toBe(-32602);
  });

  it("filters skills by active HARNESS_TOOLSETS and rejects skills/get with -32602 when toolset is inactive", async () => {
    const mcp = buildHandler({ HARNESS_TOOLSETS: "sei" });

    const listed = await post(mcp, rpc(1, "skills/list"), protocolHeaders("skills/list"));
    const skills = (listed.body.result as { skills?: Array<{ uri: string }> }).skills ?? [];
    expect(skills.some((s) => s.uri.includes("harness-platform-conventions"))).toBe(false);

    const got = await post(
      mcp,
      rpc(2, "skills/get", { uri: "skill://harness-platform-conventions/SKILL.md" }),
      protocolHeaders("skills/get"),
    );
    expect((got.body.error as { code?: number } | undefined)?.code).toBe(-32602);
  });

  it.each([
    ["pipelines", "harness-pipelines", "v1.md"],
    ["feature-flags", "harness-fme", "flags.md"],
  ])("serves %s modules only in eligible sessions", async (toolset, name, file) => {
    const skillUri = `skill://${name}/SKILL.md`;
    const uri = `skill://${name}/modules/${file}`;
    for (const readOnly of [false, true]) {
      const mcp = buildHandler({ HARNESS_TOOLSETS: toolset, HARNESS_READ_ONLY: readOnly });
      const listed = await post(mcp, rpc(1, "skills/list"), protocolHeaders("skills/list"));
      const listResult = listed.body.result as { cacheScope?: string; skills: Array<{ uri: string }> };
      expect(listResult.cacheScope).toBe("private");
      const skills = listResult.skills;
      const got = await post(mcp, rpc(2, "skills/get", { uri: skillUri }), protocolHeaders("skills/get"));
      const dir = await post(mcp, rpc(3, "resources/directory/read", { uri: `skill://${name}` }), protocolHeaders("resources/directory/read", `skill://${name}`));
      const read = await post(mcp, rpc(4, "resources/read", { uri }), protocolHeaders("resources/read", uri));
      if (readOnly) {
        expect(skills).toEqual([]);
        expect((got.body.error as { code?: number } | undefined)?.code).toBe(-32602);
        expect((dir.body.error as { code?: number } | undefined)?.code).toBe(-32602);
        expect(read.body.error).toBeDefined();
      } else {
        expect(skills.map((s) => s.uri)).toContain(skillUri);
        expect(got.body.result).toMatchObject({ resultType: "complete" });
        expect(dir.body.result).toMatchObject({ resources: expect.any(Array) });
        expect(read.body.result).toMatchObject({ contents: [{ uri, text: expect.any(String) }] });
      }
    }
  });

  it.each([
    { mode: "auto", readOnly: false },
    { mode: "off", readOnly: false },
    { mode: "auto", readOnly: true },
    { mode: "off", readOnly: true },
  ] as const)("supports direct APM actions with skills=$mode and readOnly=$readOnly", async ({ mode, readOnly }) => {
    const query = { id: "up", expression: "avg(up)" };
    const recommendation = { rank: 1, expression: query.expression, direction: "lower", query };
    const evidence = { probeId: "checkout", comparator: { type: "float", criteria: "<=", value: "0" }, source: "baseline" };
    const backend = vi.fn(async (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      expect(init.method).toBe("POST");
      expect(searchParams.get("organizationIdentifier")).toBe("org");
      expect(searchParams.get("projectIdentifier")).toBe("project");
      const body = JSON.parse(String(init.body));
      if (pathname === "/chaos/manager/api/v3/probes/apm/recommendations") {
        expect(body).toEqual({ connectorRef: "account.prom", prompt: "checkout stays available" });
        return Response.json({ succeeded: 1, failed: 0, results: [{ status: 200, recommendations: [recommendation] }] });
      }
      if (pathname.endsWith("/apm/queries")) {
        expect(body).toEqual({ connectorRef: "account.prom" });
        return Response.json({ succeeded: 1, failed: 0, results: [{
          status: 200, totalQueries: 2, queries: [query, { id: "requests_total" }],
        }] });
      }
      if (pathname === "/chaos/manager/api/v3/probes/apm/comparator") {
        expect(body).toEqual({ probeId: "checkout", lookback: "6h" });
        return Response.json(evidence);
      }
      expect(pathname).toBe("/chaos/manager/api/v3/probes/apm/create");
      expect(body).toEqual([{ connectorRef: "account.prom", query: query.expression, name: "checkout" }]);
      return Response.json({ created: 1, failed: 0, results: [{
        status: 201, probe: { probe: { probeId: "checkout", name: "checkout" } },
      }] }, { status: 201 });
    });
    vi.stubGlobal("fetch", backend);
    const mcp = buildHandler({ HARNESS_TOOLSETS: "chaos", HARNESS_READ_ONLY: readOnly, HARNESS_MCP_SKILLS: mode });
    if (mode === "auto") {
      const listed = await post(mcp, rpc(1, "skills/list"), protocolHeaders("skills/list"));
      expect(listed.body.result).toMatchObject({ skills: [] });
    }
    const uri = "skill://harness-chaos/modules/apm-probes.md";
    const read = await post(mcp, rpc(2, "resources/read", { uri }), protocolHeaders("resources/read", uri));
    expect(read.body.error).toBeDefined();
    async function execute(id: number, action: string, body: Record<string, unknown>) {
      const res = await post(mcp, rpc(id, "tools/call", {
        name: "harness_execute",
        arguments: { resource_type: "chaos_probe", org_id: "org", project_id: "project", action, body },
      }), protocolHeaders("tools/call", "harness_execute"));
      expect(res.body.result).toMatchObject({ resultType: "complete" });
      return res.body.result;
    }
    expect(await execute(3, "recommend_apm", { connector_ref: "account.prom", prompt: "checkout stays available" }))
      .toMatchObject({ structuredContent: { results: [{ recommendations: [recommendation] }] } });
    expect(await execute(4, "list_apm_queries", { connector_ref: "account.prom", limit: 1 }))
      .toMatchObject({ structuredContent: { results: [{ totalQueries: 2, queries: [query], nextOffset: 1 }] } });
    expect(await execute(5, "recommend_apm_comparator", { probeId: "checkout", lookback: "6h" }))
      .toMatchObject({ structuredContent: evidence });
    const created = await execute(6, "create_apm", { connector_ref: "account.prom", query: query.expression, name: "checkout" });
    if (readOnly) {
      expect(created).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Read-only mode") }] });
      expect(backend).toHaveBeenCalledTimes(3);
    } else {
      expect(created).toMatchObject({ structuredContent: { created: 1, results: [{ probeId: "checkout" }] } });
      expect(backend).toHaveBeenCalledTimes(4);
    }
  });

  it("exposes authoritative FME read-interpretation semantics via harness_describe in HARNESS_READ_ONLY=true sessions", async () => {
    const mcp = buildHandler({ HARNESS_TOOLSETS: "feature-flags", HARNESS_READ_ONLY: true });
    const describeType = async (id: number, resourceType: string) => {
      const res = await post(
        mcp,
        rpc(id, "tools/call", { name: "harness_describe", arguments: { resource_type: resourceType } }),
        protocolHeaders("tools/call", "harness_describe"),
      );
      expect(res.status).toBe(200);
      return JSON.stringify(res.body.result);
    };

    const flagDef = await describeType(1, "fme_feature_flag_definition");
    expect(flagDef).toContain("defaultTreatment");
    expect(flagDef).toContain("control");

    const expResult = await describeType(2, "fme_experiment_result");
    expect(expResult).toContain("metricResultState");
    expect(expResult).toContain("IMBALANCED");
    expect(expResult).toContain("calculatedAt");

    const flag = await describeType(3, "fme_feature_flag");
    expect(flag).toContain("ACTIVE fme_experiment");
  });

  it.each(["auto", "off"] as const)("retrieves complete FME experiment evidence with skills=%s", async (mode) => {
    const calculatedAt = "2026-01-01T12:00:00Z";
    const metric = { metricId: { id: "m1" }, category: "KEY", comparison: "on", metricResultState: "SUCCESS", pvalue: 0.01 };
    const summary = { calculatedAt, sampleCounts: [{ treatment: "on", srmState: "BALANCED", count: 900 }] };
    const fixtures = {
      "/experiments/e1": { keyMetrics: ["m1"], comparisonTreatments: ["on"], summary },
      "/experiments/e1/settings": { source: "ORGANIZATION_DEFAULT", reviewPeriod: 14 },
      "/experiments/e1/metric-results": { data: [metric], calculatedAt },
    };
    const backend = vi.fn(async (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      expect(init.method).toBe("GET");
      expect(searchParams.get("organization_identifier")).toBe("org");
      expect(searchParams.get("project_identifier")).toBe("project");
      const fixture = Object.entries(fixtures).find(([path]) => pathname.endsWith(path));
      expect(fixture).toBeDefined();
      return Response.json(fixture![1]);
    });
    vi.stubGlobal("fetch", backend);
    const mcp = buildHandler({ HARNESS_TOOLSETS: "feature-flags", HARNESS_MCP_SKILLS: mode, HARNESS_READ_ONLY: true });
    async function call(id: number, name: string, args: Record<string, unknown>) {
      const res = await post(mcp, rpc(id, "tools/call", {
        name, arguments: { org_id: "org", project_id: "project", ...args },
      }), protocolHeaders("tools/call", name));
      expect(res.body.result).toMatchObject({ resultType: "complete" });
      return (res.body.result as { structuredContent: unknown }).structuredContent;
    }
    expect(await call(1, "harness_get", { resource_type: "fme_experiment", resource_id: "e1" }))
      .toMatchObject(fixtures["/experiments/e1"]);
    expect(await call(2, "harness_get", { resource_type: "fme_experiment_settings", resource_id: "e1" }))
      .toMatchObject(fixtures["/experiments/e1/settings"]);
    expect(await call(3, "harness_list", { resource_type: "fme_experiment_result", filters: { experiment_id: "e1" } }))
      .toMatchObject({ calculatedAt, items: [metric], total: 1 });
    expect(await call(4, "harness_execute", { resource_type: "fme_experiment_result", action: "summary", params: { experiment_id: "e1" } }))
      .toEqual(summary);
    expect(backend).toHaveBeenCalledTimes(4);
  });

  it("disables io.modelcontextprotocol/skills completely when HARNESS_MCP_SKILLS=off", async () => {
    const mcp = buildHandler({ HARNESS_TOOLSETS: "pipelines", HARNESS_MCP_SKILLS: "off" });

    const discovered = await post(mcp, rpc(1, "server/discover"), protocolHeaders("server/discover"));
    const discoverResult = discovered.body.result as {
      capabilities?: { extensions?: Record<string, unknown> };
    };
    expect(discoverResult.capabilities?.extensions?.[SKILLS_EXTENSION_ID]).toBeUndefined();
  });

  it("rejects malformed pagination cursors on skills/list and resources/directory/read with -32602", async () => {
    const mcp = buildHandler({ HARNESS_TOOLSETS: "pipelines" });

    const badList = await post(
      mcp,
      rpc(1, "skills/list", { cursor: "not-a-valid-cursor" }),
      protocolHeaders("skills/list"),
    );
    expect((badList.body.error as { code?: number } | undefined)?.code).toBe(-32602);

    const badDir = await post(
      mcp,
      rpc(2, "resources/directory/read", {
        uri: "skill://harness-platform-conventions",
        cursor: "not-a-valid-cursor",
      }),
      protocolHeaders("resources/directory/read", "skill://harness-platform-conventions"),
    );
    expect((badDir.body.error as { code?: number } | undefined)?.code).toBe(-32602);
  });

  it("loads, lists, and reads supporting skill files with percent-encoded path segments", async () => {
    const catalogPromise = buildLoadedSkillCatalog({
      "space-demo/SKILL.md": [
        "---",
        "name: space-demo",
        "description: Demo skill verifying percent-encoded supporting file paths.",
        "license: Apache-2.0",
        "compatibility: MCP 2026-07-28+",
        "metadata:",
        '  author: "Harness"',
        '  version: "1.0.0"',
        '  mcp-server: "harness-mcp-server"',
        '  summary: "Demo percent-encoded path verification"',
        '  toolsets: "pipelines"',
        '  requires-write: "false"',
        "---",
        "See `references/Sub Dir/My Guide.md`.",
        "",
      ].join("\n"),
      "space-demo/references/Sub Dir/My Guide.md": "# Guide\nPercent-encoded segment content.\n",
    });

    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines" });
    const mcp = createMcpHandler(() => {
      const server = new McpServer({ name: "harness-test", version: "1.0.0" });
      const registry = new Registry(config);
      attachHarnessSkills(server, registry, config, () => catalogPromise);
      return server;
    }, { legacy: "reject" });

    const subDir = await post(
      mcp,
      rpc(1, "resources/directory/read", { uri: "skill://space-demo/references" }),
      protocolHeaders("resources/directory/read", "skill://space-demo/references"),
    );
    expect((subDir.body.result as { resources?: unknown[] }).resources).toEqual([
      {
        uri: "skill://space-demo/references/Sub%20Dir",
        name: "Sub Dir",
        mimeType: "inode/directory",
      },
    ]);

    const leafDir = await post(
      mcp,
      rpc(2, "resources/directory/read", { uri: "skill://space-demo/references/Sub%20Dir" }),
      protocolHeaders("resources/directory/read", "skill://space-demo/references/Sub%20Dir"),
    );
    expect((leafDir.body.result as { resources?: unknown[] }).resources).toEqual([
      expect.objectContaining({
        uri: "skill://space-demo/references/Sub%20Dir/My%20Guide.md",
        name: "My Guide.md",
      }),
    ]);

    const readRes = await post(
      mcp,
      rpc(3, "resources/read", { uri: "skill://space-demo/references/Sub%20Dir/My%20Guide.md" }),
      protocolHeaders("resources/read", "skill://space-demo/references/Sub%20Dir/My%20Guide.md"),
    );
    const contents = (readRes.body.result as { contents?: Array<{ text?: string }> }).contents;
    expect(contents?.[0]?.text).toBe("# Guide\nPercent-encoded segment content.\n");
  });

  it.each(["auto", "off"] as const)(
    "enforces partial-page totals, missing-field negative controls, and pipeline dialect guardrails over public MCP with skills=%s",
    async (mode) => {
      const flags = [
        { id: "f-0", name: "flag_0", trafficType: { id: "tt-user", name: "user" } },
        { id: "f-1", name: "flag_1", trafficType: { id: "tt-user", name: "user" } },
        { id: "f-2", name: "flag_2", trafficType: { id: "tt-user", name: "user" } },
      ];
      const backend = vi.fn(async (url: string, init: RequestInit) => {
        const u = new URL(url);
        if (u.pathname.endsWith("/fme/api/v4/feature-flags")) {
          const offset = Number(u.searchParams.get("offset") ?? "0");
          const limit = Number(u.searchParams.get("limit") ?? "20");
          return Response.json({
            data: flags.slice(offset, offset + limit),
            totalCount: flags.length,
            offset,
            limit,
          });
        }
        if (u.pathname.endsWith("/fme/api/v4/feature-flag-definitions")) {
          expect(u.searchParams.get("feature_flag_name")).toBe("flag_2");
          return Response.json({
            data: [{ id: "def-2", environment: { id: "env-qa", name: "QA" }, isKilled: false, defaultTreatment: "off" }],
            totalCount: 1,
            offset: 0,
            limit: 100,
          });
        }
        if (u.pathname.startsWith("/v1/orgs/org/projects/project/pipelines") && init.method === "POST") {
          return Response.json({ id: "ci_smoke" });
        }
        throw new Error(`Unexpected backend call: ${init.method ?? "GET"} ${u.pathname}`);
      });
      vi.stubGlobal("fetch", backend);

      const mcp = buildHandler({
        HARNESS_TOOLSETS: "pipelines,feature-flags",
        HARNESS_MCP_SKILLS: mode,
      });

      const callTool = async (id: number, name: string, args: Record<string, unknown>, extraParams: Record<string, unknown> = {}) => {
        const res = await post(
          mcp,
          rpc(id, "tools/call", {
            name,
            arguments: { org_id: "org", project_id: "project", ...args },
            ...extraParams,
          }),
          protocolHeaders("tools/call", name),
        );
        expect(res.status).toBe(200);
        return res.body.result as {
          resultType?: string;
          isError?: boolean;
          content?: Array<{ text: string }>;
          structuredContent?: Record<string, unknown>;
          requestState?: unknown;
        };
      };

      const missingSegType = await callTool(1, "harness_list", { resource_type: "fme_segment" });
      expect(missingSegType.isError).toBe(true);
      expect(missingSegType.content?.[0]?.text).toContain("segment_type");

      const missingParentType = await callTool(2, "harness_list", { resource_type: "fme_experiment" });
      expect(missingParentType.isError).toBe(true);
      expect(missingParentType.content?.[0]?.text).toContain("parent_type");

      const page1 = await callTool(3, "harness_list", {
        resource_type: "fme_feature_flag",
        size: 2,
        filters: { offset: 0 },
      });
      expect(page1.structuredContent).toMatchObject({ total: 3, items: [expect.objectContaining({ id: "f-0" }), expect.objectContaining({ id: "f-1" })] });

      const partialPage2 = await callTool(4, "harness_list", {
        resource_type: "fme_feature_flag",
        size: 2,
        filters: { offset: 2 },
      });
      expect(partialPage2.structuredContent).toMatchObject({ total: 3, items: [expect.objectContaining({ id: "f-2" })] });

      const emptyPage3 = await callTool(5, "harness_list", {
        resource_type: "fme_feature_flag",
        size: 2,
        filters: { offset: 3 },
      });
      expect(emptyPage3.structuredContent).toEqual({ total: 3, items: [] });

      const defs = await callTool(6, "harness_list", {
        resource_type: "fme_feature_flag_definition",
        filters: { feature_flag_name: "flag_2" },
        compact: false,
      });
      expect(defs.isError).toBeUndefined();

      const wrongDialect = await callTool(7, "harness_create", {
        resource_type: "pipeline",
        body: "pipeline:\n  id: ci_smoke\n  name: CI Smoke\n  stages:\n    - id: test\n      steps:\n        - id: unit\n          run:\n            script: echo ok\n",
      });
      expect(wrongDialect.resultType).toBe("complete");
      expect(wrongDialect.isError).toBe(true);
      expect(wrongDialect.content?.[0]?.text).toContain("pipeline_v1");

      const schemaHint = await callTool(8, "harness_schema", { resource_type: "pipeline_v1" });
      expect(schemaHint.isError).toBeUndefined();
      expect(schemaHint.content?.[0]?.text).toContain("service: { items:");

      const created = await callTool(9, "harness_create", {
        resource_type: "pipeline_v1",
        body: {
          identifier: "ci_smoke",
          name: "CI Smoke",
          pipeline_yaml:
            "pipeline:\n  id: ci_smoke\n  name: CI Smoke\n  stages:\n    - id: test\n      steps:\n        - id: unit\n          run:\n            script: echo ok\n",
        },
      });
      expect(created.isError).toBeUndefined();
    },
  );

  it("keeps mechanical CI free of paid model calls and raw eval transcripts out of git", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname, "../..");

    const ciYaml = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    expect(ciYaml).toContain("pnpm standards:check");
    expect(ciYaml).toContain("pnpm skills:baseline");
    expect(ciYaml).toContain("name: skills-disabled");
    expect(ciYaml).not.toContain("ANTHROPIC_API_KEY");
    expect(ciYaml).not.toMatch(/run_eval\.py/);

    const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
    expect(gitignore).toContain("evals/schema-profile/results/");
    expect(gitignore).toContain("evals/pipeline-authoring/results/");

    const authoringEval = readFileSync(join(root, "evals/pipeline-authoring/run_eval.py"), "utf8");
    expect(authoringEval).toContain('"schema_sha256"');
    expect(authoringEval).toContain('"model"');
  });
});
