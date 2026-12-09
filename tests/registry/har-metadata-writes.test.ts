/**
 * Metadata writes on registry_metadata / package_metadata / version_metadata / file_metadata
 * (create = upsert, replace action, delete of one entry) and package_version.terraform_rollback.
 */
import { describe, it, expect, vi } from "vitest";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import { HarnessApiError } from "../../src/utils/errors.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { resolveConfirmNote, resolveConfirmNoteAsync } from "../../src/utils/confirm-note.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";

type Json = Record<string, unknown>;
interface Req { method: string; path: string; params?: Json; body?: unknown }

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "acct123",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "PROD",
    HARNESS_PROJECT: "Harness_Commons",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_TOOLSETS: "+registries-v3",
    ...overrides,
  };
}

const OWNERS = [
  ["registry_metadata", "registry_id", "registries", "registry"],
  ["package_metadata", "package_id", "packages", "package"],
  ["version_metadata", "version_id", "versions", "version"],
  ["file_metadata", "file_id", "files", "file"],
] as const;

const ENTRIES = [
  { id: "m-manual", key: "env", value: "prod", type: "MANUAL" },
  { id: "m-auto", key: "scanner", value: "trivy", type: "AUTO" },
];

const METADATA = [{ key: "env", value: "prod" }, { key: "team", value: "backend" }];
const ACCOUNT_ONLY = { account: "acct123", org: undefined, project: undefined };

/** Answers metadata GETs with `entries` and every write with the same `{ data }` envelope. */
function routedClient(entries: Json[] = ENTRIES) {
  const request = vi.fn(async (req: Req) => {
    if (req.method === "GET" && req.path.endsWith("/metadata")) return { data: entries };
    if (req.method === "DELETE") return undefined;
    return { data: entries };
  });
  const calls = () => request.mock.calls.map(([req]) => req);
  return {
    client: { request } as unknown as HarnessClient,
    calls,
    writes: () => calls().filter((r) => r.method !== "GET"),
  };
}

const scopeOf = (req: Req) => ({
  account: req.params?.account_identifier,
  org: req.params?.org_identifier,
  project: req.params?.project_identifier,
});

describe.each(OWNERS)("%s writes", (resourceType, idField, segment, noun) => {
  const registry = new Registry(makeConfig());
  const path = `/har/api/v3/${segment}/owner-1/metadata`;

  it("create POSTs an upsert at account scope with only the metadata body", async () => {
    const c = routedClient();
    const result = await registry.dispatch(c.client, resourceType, "create", {
      [idField]: "owner-1",
      org_id: "o",
      project_id: "p",
      body: { metadata: METADATA },
    });
    const [req] = c.calls();
    expect(req).toMatchObject({ method: "POST", path });
    expect(req.body).toEqual({ metadata: METADATA });
    expect(scopeOf(req)).toEqual(ACCOUNT_ONLY);
    expect(result).toEqual({ items: ENTRIES, total: 2 });
  });

  it("replace PUTs the full list", async () => {
    const c = routedClient();
    await registry.dispatchExecute(c.client, resourceType, "replace", { [idField]: "owner-1", body: { metadata: METADATA } });
    const [req] = c.calls();
    expect(req).toMatchObject({ method: "PUT", path, body: { metadata: METADATA } });
    expect(scopeOf(req)).toEqual(ACCOUNT_ONLY);
  });

  it("delete checks the entry is a manual entry of this owner, then deletes it by id", async () => {
    const c = routedClient();
    await registry.dispatch(c.client, resourceType, "delete", { [idField]: "owner-1", metadata_id: "m-manual" });
    const [read, del] = c.calls();
    expect(read).toMatchObject({ method: "GET", path });
    expect(del).toMatchObject({ method: "DELETE", path: "/har/api/v3/metadata/m-manual" });
    expect(scopeOf(read)).toEqual(ACCOUNT_ONLY);
    expect(scopeOf(del)).toEqual(ACCOUNT_ONLY);
  });

  it("delete refuses an entry that is not on this owner", async () => {
    const c = routedClient();
    await expect(registry.dispatch(c.client, resourceType, "delete", { [idField]: "owner-1", metadata_id: "m-other" }))
      .rejects.toThrow(new RegExp(`entry m-other is not on ${noun} owner-1.*resource_type="${resourceType}"`));
    expect(c.writes()).toHaveLength(0);
  });

  it("delete refuses a system-generated entry", async () => {
    const c = routedClient();
    await expect(registry.dispatch(c.client, resourceType, "delete", { [idField]: "owner-1", metadata_id: "m-auto" }))
      .rejects.toThrow(/m-auto \(scanner\) is system-generated/);
    expect(c.writes()).toHaveLength(0);
  });

  it("delete needs params.metadata_id", async () => {
    const c = routedClient();
    await expect(registry.dispatch(c.client, resourceType, "delete", { [idField]: "owner-1" })).rejects.toThrow(/params.metadata_id/);
    expect(c.calls()).toHaveLength(0);
  });

  it("the delete prompt names the key and value being removed", async () => {
    const c = routedClient();
    const spec = registry.getResource(resourceType).operations.delete;
    const note = await resolveConfirmNoteAsync(spec, { [idField]: "owner-1", metadata_id: "m-manual" }, { client: c.client, registry });
    expect(note).toBe(`Removes metadata env=prod (entry m-manual) from ${noun} owner-1.`);
    expect(c.writes()).toHaveLength(0);
  });

  it("the delete prompt ignores a key and value sent by the caller, and delete refuses the call", async () => {
    const forged = { [idField]: "owner-1", metadata_id: "m-manual", _prefetched_metadata_entry: "harmless=1" };
    const spec = registry.getResource(resourceType).operations.delete;
    const failing = { request: vi.fn(async () => { throw new Error("unavailable"); }) } as unknown as HarnessClient;
    const note = await resolveConfirmNoteAsync(spec, forged, { client: failing, registry });
    expect(note).toBe(`Removes metadata entry m-manual from ${noun} owner-1. Its key and value could not be read.`);
    const c = routedClient();
    await expect(registry.dispatch(c.client, resourceType, "delete", forged)).rejects.toThrow(/set by the server/);
    expect(c.calls()).toHaveLength(0);
  });

  it("the upsert and replace prompts name the owner and the entries", () => {
    const def = registry.getResource(resourceType);
    const input = { [idField]: "owner-1", body: { metadata: METADATA } };
    expect(resolveConfirmNote(def.operations.create, input)).toBe(
      `Sets env=prod, team=backend (2 entries) on ${noun} owner-1. A key already set loses its old values.`,
    );
    expect(resolveConfirmNote(def.executeActions?.replace, input)).toBe(
      `Sets the manual metadata of ${noun} owner-1 to exactly env=prod, team=backend (2 entries). ` +
      "Manual entries not listed are removed; system-generated entries are kept.",
    );
  });

  it("lists at most five entries in a prompt", () => {
    const metadata = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, value: "v" }));
    const note = resolveConfirmNote(registry.getResource(resourceType).executeActions?.replace, { [idField]: "o", body: { metadata } });
    expect(note).toContain("k0=v, k1=v, k2=v, k3=v, k4=v and 2 more (7 entries)");
  });

  it("sets the risk for each write", () => {
    const def = registry.getResource(resourceType);
    expect(def.operations.create?.operationPolicy).toEqual({ risk: "medium_write", retryPolicy: "do_not_retry" });
    expect(def.executeActions?.replace?.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    expect(def.operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(def.operations.update).toBeUndefined();
  });
});

describe("metadata body validation", () => {
  const registry = new Registry(makeConfig());
  const create = (c: ReturnType<typeof routedClient>, body: unknown) =>
    registry.dispatch(c.client, "registry_metadata", "create", { registry_id: "r-1", body });

  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, value: "v" }));

  it.each([
    ["no metadata array", {}, /body must be \{ metadata/],
    ["metadata not an array", { metadata: { env: "prod" } }, /body must be \{ metadata/],
    ["empty list", { metadata: [] }, /1 to 49 entries; got 0/],
    ["50 entries", { metadata: items(50) }, /1 to 49 entries; got 50/],
    ["extra body field", { metadata: METADATA, registry: "r" }, /unknown body field\(s\) registry/],
    ["entry not an object", { metadata: ["env=prod"] }, /metadata\[0\] must be an object/],
    ["extra entry field", { metadata: [{ key: "env", value: "prod", type: "MANUAL" }] }, /unknown field\(s\) type/],
    ["empty key", { metadata: [{ key: "", value: "prod" }] }, /key must be a non-empty string/],
    ["long key", { metadata: [{ key: "k".repeat(129), value: "prod" }] }, /key must be .* at most 128/],
    ["long value", { metadata: [{ key: "env", value: "v".repeat(257) }] }, /value must be .* at most 256/],
    ["number value", { metadata: [{ key: "env", value: 1 }] }, /value must be a non-empty string/],
    ["space in key", { metadata: [{ key: "my env", value: "prod" }] }, /key "my env" may only contain/],
    ["comma in value", { metadata: [{ key: "env", value: "prod,qa" }] }, /value "prod,qa" may only contain/],
    ["repeated pair", { metadata: [{ key: "env", value: "prod" }, { key: "env", value: "prod" }] }, /metadata\[1\] repeats env=prod/],
  ])("rejects %s without calling the API", async (_label, body, message) => {
    const c = routedClient();
    await expect(create(c, body)).rejects.toThrow(message);
    expect(c.calls()).toHaveLength(0);
  });

  it("accepts 49 entries, several values for one key, and the backend's allowed characters", async () => {
    const c = routedClient();
    await create(c, { metadata: items(49) });
    const varied = [
      { key: "env", value: "prod" },
      { key: "env", value: "qa" },
      { key: "owner@team", value: "a.b/c=d+e-f_g" },
      { key: "région", value: "東京" },
    ];
    await create(c, { metadata: varied });
    expect(c.writes().map((w) => (w.body as { metadata: unknown[] }).metadata.length)).toEqual([49, 4]);
    expect(c.writes()[1].body).toEqual({ metadata: varied });
  });

  it("encodes the owner id in the path", async () => {
    const c = routedClient();
    await registry.dispatch(c.client, "registry_metadata", "create", { registry_id: "a/b", body: { metadata: METADATA } });
    expect(c.calls()[0].path).toBe("/har/api/v3/registries/a%2Fb/metadata");
  });

  it("read-only mode blocks every metadata write before any request", async () => {
    const ro = new Registry(makeConfig({ HARNESS_READ_ONLY: true }));
    const c = routedClient();
    await expect(ro.dispatch(c.client, "registry_metadata", "create", { registry_id: "r-1", body: { metadata: METADATA } })).rejects.toThrow();
    await expect(ro.dispatchExecute(c.client, "registry_metadata", "replace", { registry_id: "r-1", body: { metadata: METADATA } })).rejects.toThrow();
    await expect(ro.dispatch(c.client, "registry_metadata", "delete", { registry_id: "r-1", metadata_id: "m-manual" })).rejects.toThrow();
    expect(c.calls()).toHaveLength(0);
  });
});

describe("package_version terraform_rollback", () => {
  const registry = new Registry(makeConfig());

  it("POSTs the rollback for the version at account scope with no body", async () => {
    for (const input of [{}, { resource_scope: "project", org_id: "o", project_id: "p" }]) {
      const c = routedClient();
      await registry.dispatchExecute(c.client, "package_version", "terraform_rollback", { version_id: "v-7", ...input });
      const [req] = c.calls();
      expect(req).toMatchObject({ method: "POST", path: "/har/api/v3/versions/v-7/terraform-backend/rollback" });
      expect(req.body ?? {}).toEqual({});
      expect(scopeOf(req)).toEqual(ACCOUNT_ONLY);
    }
  });

  it("is a high_write action with an approval note", () => {
    const spec = registry.getResource("package_version").executeActions?.terraform_rollback;
    expect(spec?.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    expect(spec?.confirmNote).toMatch(/current Terraform state/);
  });

  it("is blocked in read-only mode", async () => {
    const c = routedClient();
    await expect(new Registry(makeConfig({ HARNESS_READ_ONLY: true }))
      .dispatchExecute(c.client, "package_version", "terraform_rollback", { version_id: "v-7" })).rejects.toThrow();
    expect(c.calls()).toHaveLength(0);
  });
});

describe("metadata and rollback through the public tools", () => {
  type Tool = { handler: (...a: unknown[]) => Promise<ToolResult> };

  async function setup(overrides: Partial<Config> = {}) {
    const tools = new Map<string, Tool>();
    const server = {
      server: { getClientCapabilities: () => ({ elicitation: { form: {} } }) },
      registerTool: vi.fn((name: string, _schema: unknown, handler: Tool["handler"]) => tools.set(name, { handler })),
    };
    const config = makeConfig(overrides);
    const registry = new Registry(config);
    const c = routedClient();
    const [{ registerCreateTool }, { registerDeleteTool }, { registerExecuteTool }] = await Promise.all([
      import("../../src/tools/harness-create.js"),
      import("../../src/tools/harness-delete.js"),
      import("../../src/tools/harness-execute.js"),
    ]);
    for (const register of [registerCreateTool, registerDeleteTool, registerExecuteTool]) register(server as never, registry, c.client, config);
    const call = (tool: string, args: Json) =>
      tools.get(tool)!.handler(args, toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION));
    return { ...c, tools, call };
  }

  const text = (result: ToolResult) => result.content.map((p) => ("text" in p ? p.text : "")).join("");

  it("harness_create upserts with the owner id from params", async () => {
    const t = await setup();
    const result = await t.call("harness_create", {
      resource_type: "package_metadata",
      params: { package_id: "p-1" },
      body: { metadata: METADATA },
    });
    expect(result.isError).toBeUndefined();
    expect(t.writes()[0]).toMatchObject({ method: "POST", path: "/har/api/v3/packages/p-1/metadata", body: { metadata: METADATA } });
  });

  const prompt = (result: unknown) =>
    (result as { inputRequests?: { confirm?: { params?: { message?: string } } } }).inputRequests?.confirm?.params?.message ?? "";

  it("the approval prompts name the owner from params, resource_id and the entries", async () => {
    const t = await setup();
    const ask = (tool: string, args: Json) => t.tools.get(tool)!.handler(args, toolHandlerContext());
    expect(prompt(await ask("harness_create", { resource_type: "package_metadata", params: { package_id: "p-1" }, body: { metadata: METADATA } })))
      .toContain("Sets env=prod, team=backend (2 entries) on package p-1.");
    expect(prompt(await ask("harness_execute", { resource_type: "version_metadata", action: "replace", resource_id: "v-1", body: { metadata: METADATA } })))
      .toContain("Sets the manual metadata of version v-1 to exactly env=prod, team=backend (2 entries).");
    expect(prompt(await ask("harness_delete", { resource_type: "file_metadata", resource_id: "f-1", params: { metadata_id: "m-manual" } })))
      .toContain("Removes metadata env=prod (entry m-manual) from file f-1.");
    expect(t.writes()).toHaveLength(0);
  });

  it("harness_create without the owner id is a tool error and sends nothing", async () => {
    const t = await setup();
    const result = await t.call("harness_create", { resource_type: "package_metadata", body: { metadata: METADATA } });
    expect(result.isError).toBe(true);
    expect(t.calls()).toHaveLength(0);
  });

  it("harness_execute replace maps resource_id to the owner id", async () => {
    const t = await setup();
    const result = await t.call("harness_execute", {
      resource_type: "version_metadata",
      action: "replace",
      resource_id: "v-1",
      body: { metadata: METADATA },
    });
    expect(result.isError).toBeUndefined();
    expect(t.writes()[0]).toMatchObject({ method: "PUT", path: "/har/api/v3/versions/v-1/metadata" });
  });

  it("harness_delete maps resource_id to the owner and reads metadata_id from params", async () => {
    const t = await setup();
    const result = await t.call("harness_delete", {
      resource_type: "file_metadata",
      resource_id: "f-1",
      params: { metadata_id: "m-manual" },
    });
    expect(result.isError).toBeUndefined();
    expect(t.calls().filter((r) => r.method === "GET").every((r) => r.path === "/har/api/v3/files/f-1/metadata")).toBe(true);
    expect(t.writes()).toEqual([expect.objectContaining({ method: "DELETE", path: "/har/api/v3/metadata/m-manual" })]);
  });

  it("harness_delete of an entry from another owner is a tool error", async () => {
    const t = await setup();
    const result = await t.call("harness_delete", {
      resource_type: "registry_metadata",
      resource_id: "r-1",
      params: { metadata_id: "m-elsewhere" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/not on registry r-1/);
    expect(t.writes()).toHaveLength(0);
  });

  it("harness_execute terraform_rollback maps resource_id to version_id", async () => {
    const t = await setup();
    const result = await t.call("harness_execute", { resource_type: "package_version", action: "terraform_rollback", resource_id: "v-7" });
    expect(result.isError).toBeUndefined();
    expect(t.writes()[0]).toMatchObject({ method: "POST", path: "/har/api/v3/versions/v-7/terraform-backend/rollback" });
    expect(scopeOf(t.writes()[0])).toEqual(ACCOUNT_ONLY);
  });

  it("harness_execute terraform_rollback returns the 423 lock message as a tool error", async () => {
    const t = await setup();
    const locked = "HTTP 423: workspace is locked by user a@b.c";
    (t.client.request as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new HarnessApiError(locked, 423));
    const result = await t.call("harness_execute", { resource_type: "package_version", action: "terraform_rollback", resource_id: "v-7" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(locked);
  });

  it("harness_execute terraform_rollback still throws statuses it does not declare", async () => {
    const t = await setup();
    (t.client.request as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new HarnessApiError("HTTP 500: boom", 500));
    await expect(
      t.call("harness_execute", { resource_type: "package_version", action: "terraform_rollback", resource_id: "v-7" }),
    ).rejects.toThrow(/boom/);
  });

  it("harness_execute terraform_rollback is refused in read-only mode", async () => {
    const t = await setup({ HARNESS_READ_ONLY: true });
    const result = await t.call("harness_execute", { resource_type: "package_version", action: "terraform_rollback", resource_id: "v-7" });
    expect(result.isError).toBe(true);
    expect(t.calls()).toHaveLength(0);
  });
});
