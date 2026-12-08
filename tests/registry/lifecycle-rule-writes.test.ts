/**
 * lifecycle_rule writes: create (POST), update (PATCH), delete and the enable / disable actions.
 * Covers body validation, scope symmetry with list/get, owner-scope checks, the dry-run requirement
 * before a DELETE rule deletes on a schedule, risk gating, and the public tool handlers.
 */
import { describe, it, expect, vi } from "vitest";
import * as z from "zod/v4";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";
import { DRY_RUN_MAX_AGE_MS } from "../../src/registry/toolsets/registries-lifecycle-writes.js";
import { re2SubsetError } from "../../src/utils/re2-subset.js";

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
    ...overrides,
  };
}

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const RULES_PATH = "/har/api/v3/lifecycle/rules";
const EXECUTIONS_PATH = "/har/api/v3/lifecycle/executions";

const APPLY_TO = { mode: "EXPLICIT", registries: ["maven-snapshots"] };
const CRITERIA = { match: "ALL", rules: [{ type: "KEEP_LAST_N", config: { value: 5 } }] };
const SCHEDULE = { expression: "0 3 * * *", timezone: "UTC" };

/** An enabled, unscheduled DELETE rule owned by the configured project, as the backend creates it. */
function makeRule(overrides: Json = {}): Json {
  return {
    id: "rule-1",
    name: "cleanup-snapshots",
    action: "DELETE",
    enabled: true,
    applyTo: APPLY_TO,
    criteria: CRITERIA,
    orgIdentifier: "PROD",
    projectIdentifier: "Harness_Commons",
    updatedAt: NOW - 2 * HOUR,
    ...overrides,
  };
}

function makeDryRun(overrides: Json = {}): Json {
  return {
    id: "exec-1",
    policyId: "rule-1",
    policyName: "cleanup-snapshots",
    triggerType: "DRY_RUN",
    status: "SUCCESS",
    createdAt: NOW - HOUR,
    completedAt: NOW - HOUR + 1000,
    ...overrides,
  };
}

/**
 * Behaves like the backend for one rule: GET returns its current state, PATCH merges the body into it
 * and returns the result (`onPatch` can change the state first, to simulate a concurrent write),
 * execution lists return `executions` (one page, or one array per page), other writes `{ ok: true }`.
 */
function routedClient(
  rule: Json = makeRule(),
  executions: Json[] | Json[][] = [],
  onPatch?: (state: Json, body: Json, n: number) => Json | Error | void,
) {
  const pages = (executions.length > 0 && Array.isArray(executions[0]) ? executions : [executions]) as Json[][];
  let state: Json = { ...rule };
  let patches = 0;
  const request = vi.fn(async (req: Req) => {
    if (req.method === "GET" && req.path.startsWith(`${RULES_PATH}/`)) return state;
    if (req.method === "GET" && req.path === EXECUTIONS_PATH) {
      const page = Number(req.params?.page ?? 0);
      return { items: pages[page] ?? [], page, size: 100, hasMore: page < pages.length - 1 };
    }
    if (req.method === "PATCH") {
      const body = req.body as Json;
      const changed = onPatch?.(state, body, patches++);
      if (changed instanceof Error) throw changed;
      if (changed) state = changed;
      state = { ...state, ...body, updatedAt: Date.now() };
      return state;
    }
    return { ok: true };
  });
  const client = { request } as unknown as HarnessClient;
  const calls = () => request.mock.calls.map(([req]) => req);
  return {
    client,
    calls,
    writes: () => calls().filter((r) => r.method !== "GET"),
    ruleReads: () => calls().filter((r) => r.method === "GET" && r.path.startsWith(`${RULES_PATH}/`)),
    executionReads: () => calls().filter((r) => r.method === "GET" && r.path === EXECUTIONS_PATH),
  };
}

const scopeOf = (req: Req) => ({
  account: req.params?.account_identifier,
  org: req.params?.org_identifier,
  project: req.params?.project_identifier,
});

const PROJECT_SCOPE = { account: "acct123", org: "PROD", project: "Harness_Commons" };

describe("lifecycle_rule create", () => {
  const registry = new Registry(makeConfig());
  const deleteRule = { name: "cleanup-snapshots", action: "DELETE", applyTo: APPLY_TO, criteria: CRITERIA };

  it("POSTs the validated body at the default project scope without injecting scope fields", async () => {
    const c = routedClient();
    await registry.dispatch(c.client, "lifecycle_rule", "create", { body: { ...deleteRule, description: "keep 5" } });
    const [req] = c.calls();
    expect(req.method).toBe("POST");
    expect(req.path).toBe(RULES_PATH);
    expect(scopeOf(req)).toEqual(PROJECT_SCOPE);
    expect(req.body).toEqual({ ...deleteRule, description: "keep 5" });
  });

  it.each([
    ["org", { account: "acct123", org: "PROD", project: undefined }],
    ["account", { account: "acct123", org: undefined, project: undefined }],
  ])("honours resource_scope=%s like list and get", async (scope, expected) => {
    const c = routedClient();
    await registry.dispatch(c.client, "lifecycle_rule", "create", { body: deleteRule, resource_scope: scope });
    await registry.dispatch(c.client, "lifecycle_rule", "list", { resource_scope: scope });
    const [create, list] = c.calls();
    expect(scopeOf(create)).toEqual(expected);
    expect(scopeOf(list)).toEqual(expected);
  });

  it("allows a scheduled PROTECT rule and a DELETE rule whose schedule expression is empty", async () => {
    const c = routedClient();
    await registry.dispatch(c.client, "lifecycle_rule", "create", {
      body: { name: "keep-releases", action: "PROTECT", applyTo: { mode: "ALL_IN_SCOPE" }, schedule: SCHEDULE },
    });
    await registry.dispatch(c.client, "lifecycle_rule", "create", {
      body: { ...deleteRule, schedule: { expression: "", timezone: "UTC" } },
    });
    expect(c.writes()).toHaveLength(2);
  });

  it("accepts RE2 filter patterns, including RE2-only named groups and inline flags", async () => {
    const c = routedClient();
    const filterConfig = {
      packageType: "MAVEN",
      versionNameAllowedPattern: ["-SNAPSHOT$", "(?i)^rc-\\d+$", "(?P<major>\\d+)\\.x", "(?s:a.b)"],
    };
    await registry.dispatch(c.client, "lifecycle_rule", "create", { body: { ...deleteRule, filterConfig } });
    expect(c.writes()[0].body).toMatchObject({ filterConfig });
  });

  const invalid: Array<[string, Json, RegExp]> = [
    ["no body", {}, /body must be an object/],
    ["missing name", { action: "DELETE", applyTo: APPLY_TO, criteria: CRITERIA }, /name is required/],
    ["missing applyTo", { name: "r", action: "DELETE", criteria: CRITERIA }, /applyTo is required/],
    ["enabled field", { ...deleteRule, enabled: false }, /unknown field\(s\) enabled.*enable or disable action/],
    ["unknown field", { ...deleteRule, priority: 1 }, /unknown field\(s\) priority/],
    ["blank name", { ...deleteRule, name: "  " }, /name must be a non-empty string/],
    ["long name", { ...deleteRule, name: "x".repeat(257) }, /at most 256 characters/],
    ["bad action", { ...deleteRule, action: "ARCHIVE" }, /action must be one of DELETE, PROTECT/],
    ["DELETE without criteria", { name: "r", action: "DELETE", applyTo: APPLY_TO }, /needs criteria/],
    ["DELETE with schedule", { ...deleteRule, schedule: SCHEDULE }, /without a schedule.*dry_run/],
    ["PROTECT with criteria", { name: "r", action: "PROTECT", applyTo: APPLY_TO, criteria: CRITERIA }, /PROTECT rules do not use criteria/],
    ["EXPLICIT without registries", { ...deleteRule, applyTo: { mode: "EXPLICIT" } }, /at least one registry/],
    ["EXPLICIT with empty registries", { ...deleteRule, applyTo: { mode: "EXPLICIT", registries: [] } }, /at least one registry/],
    ["ALL_IN_SCOPE with registries", { ...deleteRule, applyTo: { mode: "ALL_IN_SCOPE", registries: ["r"] } }, /must be empty/],
    ["bad applyTo mode", { ...deleteRule, applyTo: { mode: "SOME" } }, /applyTo.mode must be one of/],
    ["non-string registry", { ...deleteRule, applyTo: { mode: "EXPLICIT", registries: [1] } }, /non-empty strings/],
    ["match ANY", { ...deleteRule, criteria: { match: "ANY", rules: CRITERIA.rules } }, /match must be "ALL"/],
    ["no criteria rules", { ...deleteRule, criteria: { match: "ALL", rules: [] } }, /at least one/],
    ["bad criteria type", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "OLDEST", config: { value: 1 } }] } }, /type must be one of/],
    ["zero value", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "KEEP_LAST_N", config: { value: 0 } }] } }, /positive integer/],
    ["string value", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "KEEP_LAST_N", config: { value: "5" } }] } }, /positive integer/],
    ["fractional value", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "KEEP_LAST_N", config: { value: 1.5 } }] } }, /positive integer/],
    ["AGE_BASED without unit", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "AGE_BASED", config: { value: 30 } }] } }, /unit is required for AGE_BASED/],
    ["UNUSED_FOR bad unit", { ...deleteRule, criteria: { match: "ALL", rules: [{ type: "UNUSED_FOR", config: { value: 3, unit: "WEEKS" } }] } }, /unit is required for UNUSED_FOR/],
    ["filterConfig typo", { ...deleteRule, filterConfig: { packageType: "MAVEN", versionNamePattern: ["*"] } }, /filterConfig has unknown field\(s\) versionNamePattern/],
    ["filterConfig without packageType", { ...deleteRule, filterConfig: { versionNameAllowedPattern: ["*"] } }, /filterConfig.packageType is required/],
    ["filterConfig pattern not array", { ...deleteRule, filterConfig: { packageType: "MAVEN", versionNameAllowedPattern: "*" } }, /array of non-empty strings/],
    ["filterConfig glob that is not a regex", { ...deleteRule, filterConfig: { packageType: "MAVEN", versionNameAllowedPattern: ["*-SNAPSHOT"] } }, /"\*-SNAPSHOT" is not accepted \(nothing to repeat/],
    ["filterConfig unclosed group", { ...deleteRule, filterConfig: { packageType: "DOCKER", tagNameAllowedPattern: ["(v1"] } }, /not accepted \(missing "\)"/],
    ["filterConfig lookahead", { ...deleteRule, filterConfig: { packageType: "DOCKER", packageNameAllowedPattern: ["^(?!prod)"] } }, /not accepted \(unsupported group syntax/],
    ["filterConfig backreference", { ...deleteRule, filterConfig: { packageType: "DOCKER", packageNameAllowedPattern: ["(a)\\1"] } }, /not accepted \(unsupported escape \\1/],
    ["filterConfig semverOnly string", { ...deleteRule, filterConfig: { packageType: "MAVEN", semverOnly: "yes" } }, /semverOnly must be a boolean/],
    ["schedule without timezone", { name: "r", action: "PROTECT", applyTo: APPLY_TO, schedule: { expression: "0 3 * * *" } }, /timezone/],
    ["schedule unknown key", { name: "r", action: "PROTECT", applyTo: APPLY_TO, schedule: { ...SCHEDULE, cron: "x" } }, /schedule has unknown field/],
  ];

  it.each(invalid)("rejects %s without calling the API", async (_label, body, message) => {
    const c = routedClient();
    const input = _label === "no body" ? {} : { body };
    await expect(registry.dispatch(c.client, "lifecycle_rule", "create", input)).rejects.toThrow(message);
    expect(c.calls()).toHaveLength(0);
  });
});

describe("lifecycle_rule update", () => {
  const registry = new Registry(makeConfig());
  const update = (c: ReturnType<typeof routedClient>, input: Json) =>
    registry.dispatch(c.client, "lifecycle_rule", "update", { rule_id: "rule-1", ...input });

  it("reads the rule, then PATCHes only the passed fields at the same scope", async () => {
    const c = routedClient();
    await update(c, { body: { name: "renamed", description: "d" } });
    const [read, write] = c.calls();
    expect(read).toMatchObject({ method: "GET", path: `${RULES_PATH}/rule-1` });
    expect(write).toMatchObject({ method: "PATCH", path: `${RULES_PATH}/rule-1`, body: { name: "renamed", description: "d" } });
    expect(scopeOf(read)).toEqual(PROJECT_SCOPE);
    expect(scopeOf(write)).toEqual(PROJECT_SCOPE);
    expect(c.executionReads()).toHaveLength(0);
  });

  it("works at org scope for an org-owned rule", async () => {
    const c = routedClient(makeRule({ projectIdentifier: "" }));
    await update(c, { body: { name: "renamed" }, resource_scope: "org" });
    for (const req of c.calls()) expect(scopeOf(req)).toEqual({ account: "acct123", org: "PROD", project: undefined });
    expect(c.writes()).toHaveLength(1);
  });

  it("encodes the rule id in the path", async () => {
    const c = routedClient(makeRule({ id: "a/b" }));
    await update(c, { rule_id: "a/b", body: { name: "renamed" } });
    for (const req of c.calls()) expect(req.path).toBe(`${RULES_PATH}/a%2Fb`);
  });

  it.each([
    ["no fields", {}, /pass at least one field/],
    ["enabled in body", { enabled: true }, /enable or disable action/],
    ["invalid criteria", { criteria: { match: "ANY", rules: [] } }, /match must be "ALL"/],
  ])("rejects %s before reading the rule", async (_label, body, message) => {
    const c = routedClient();
    await expect(update(c, { body })).rejects.toThrow(message);
    expect(c.calls()).toHaveLength(0);
  });

  it("rejects a missing rule_id", async () => {
    const c = routedClient();
    await expect(registry.dispatch(c.client, "lifecycle_rule", "update", { body: { name: "x" } })).rejects.toThrow(/rule_id/);
    expect(c.writes()).toHaveLength(0);
  });

  describe("owner scope", () => {
    it.each([
      [{ orgIdentifier: "PROD", projectIdentifier: "Other" }, /org_id="PROD", project_id="Other"/],
      [{ orgIdentifier: "PROD", projectIdentifier: "" }, /resource_scope="org", org_id="PROD"/],
      [{ orgIdentifier: "", projectIdentifier: "" }, /resource_scope="account"/],
    ])("rejects owner-only fields from a non-owner scope (owner %o)", async (owner, hint) => {
      const c = routedClient(makeRule(owner));
      await expect(update(c, { body: { name: "renamed" } })).rejects.toThrow(hint);
      expect(c.writes()).toHaveLength(0);
    });

    it("compares against the configured project when the call names none", async () => {
      const c = routedClient(makeRule({ projectIdentifier: "Other" }));
      await expect(update(c, { org_id: "PROD", body: { name: "renamed" } })).rejects.toThrow(/owned by another scope/);
      const ok = routedClient(makeRule({ projectIdentifier: "Other" }));
      await update(ok, { project_id: "Other", body: { name: "renamed" } });
      expect(ok.writes()).toHaveLength(1);
    });

    it.each([
      ["a PROTECT rule", makeRule({ projectIdentifier: "", action: "PROTECT", criteria: undefined })],
      ["a disabled DELETE rule", makeRule({ projectIdentifier: "", enabled: false })],
    ])("refuses applyTo from a child scope on %s, since it would not bump updatedAt", async (_label, rule) => {
      const c = routedClient(rule);
      await expect(update(c, { body: { applyTo: APPLY_TO } })).rejects.toThrow(/only its owner scope can change it.*resource_scope="org"/);
      expect(c.writes()).toHaveLength(0);
    });

    it("treats a rule without owner identifiers as owned by the request scope", async () => {
      const rule = makeRule();
      delete rule.orgIdentifier;
      delete rule.projectIdentifier;
      const c = routedClient(rule);
      await update(c, { body: { name: "renamed" } });
      expect(c.writes()).toHaveLength(1);
    });
  });

  describe("scheduling a DELETE rule", () => {
    it("needs a dry run, looked up at the same scope", async () => {
      const c = routedClient();
      await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(
        /needs a successful dry run.*action="dry_run", resource_id="rule-1", org_id="PROD", project_id="Harness_Commons"\)/,
      );
      expect(c.writes()).toHaveLength(0);
      const [lookup] = c.executionReads();
      expect(scopeOf(lookup)).toEqual(PROJECT_SCOPE);
      expect(lookup.params).toMatchObject({ search_term: "cleanup-snapshots", status: "SUCCESS", page: 0, size: 100 });
    });

    it("goes ahead with a successful dry run since the last change", async () => {
      const c = routedClient(makeRule(), [makeDryRun()]);
      await update(c, { body: { schedule: SCHEDULE } });
      expect(c.writes()[0]).toMatchObject({ method: "PATCH", body: { schedule: SCHEDULE } });
    });

    it.each([
      ["started before the last change", { createdAt: NOW - 3 * HOUR }],
      ["completed over 24 hours ago", { completedAt: NOW - DRY_RUN_MAX_AGE_MS - HOUR }],
      ["for another rule with the same name", { policyId: "rule-2" }],
      ["a scheduled run, not a dry run", { triggerType: "SCHEDULED" }],
      ["failed", { status: "FAILED" }],
      ["not finished", { completedAt: undefined }],
    ])("does not count a dry run %s", async (_label, overrides) => {
      const c = routedClient(makeRule(), [makeDryRun(overrides)]);
      await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(/needs a successful dry run/);
      expect(c.writes()).toHaveLength(0);
    });

    it.each([undefined, 0, "1700000000000"])("refuses when the rule's updatedAt is %o", async (updatedAt) => {
      const c = routedClient(makeRule({ updatedAt }), [makeDryRun()]);
      await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(/no updatedAt/);
      expect(c.executionReads()).toHaveLength(0);
      expect(c.writes()).toHaveLength(0);
    });

    it("names the request scope in the dry_run hint at org scope", async () => {
      const c = routedClient(makeRule({ projectIdentifier: "" }));
      await expect(update(c, { resource_scope: "org", body: { schedule: SCHEDULE } })).rejects.toThrow(
        /resource_id="rule-1", resource_scope="org", org_id="PROD"\)/,
      );
    });

    describe("finding the dry run", () => {
      const other = (i: number, createdAt = NOW - HOUR + i): Json =>
        makeDryRun({ id: `other-${i}`, policyId: "rule-2", createdAt });
      const page = (from: number, createdAt?: number) =>
        Array.from({ length: 100 }, (_, i) => other(from + i, createdAt));

      it("pages past executions of other rules with the same name", async () => {
        const c = routedClient(makeRule(), [page(0), page(100), [makeDryRun()]]);
        await update(c, { body: { schedule: SCHEDULE } });
        expect(c.executionReads().map((r) => r.params?.page)).toEqual([0, 1, 2]);
        expect(c.writes()).toHaveLength(1);
      });

      it("stops paging once executions are older than the rule's last change", async () => {
        const c = routedClient(makeRule(), [page(0, NOW - 3 * HOUR), [makeDryRun()]]);
        await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(/needs a successful dry run/);
        expect(c.executionReads()).toHaveLength(1);
      });

      it("gives up after 10 pages", async () => {
        const c = routedClient(makeRule(), Array.from({ length: 12 }, (_, p) => page(p * 100)));
        await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(/needs a successful dry run/);
        expect(c.executionReads()).toHaveLength(10);
      });
    });

    it("rejects changing what the rule selects in the same call", async () => {
      const c = routedClient(makeRule(), [makeDryRun()]);
      await expect(update(c, { body: { schedule: SCHEDULE, criteria: CRITERIA } })).rejects.toThrow(/same call.*separate call/);
      expect(c.executionReads()).toHaveLength(0);
      expect(c.writes()).toHaveLength(0);
    });

    it("rejects switching a scheduled PROTECT rule to DELETE in one call", async () => {
      const c = routedClient(makeRule({ action: "PROTECT", criteria: undefined, schedule: SCHEDULE }), [makeDryRun()]);
      await expect(update(c, { body: { action: "DELETE", criteria: CRITERIA } })).rejects.toThrow(/same call/);
      expect(c.writes()).toHaveLength(0);
    });

    it("needs a dry run to schedule a disabled DELETE rule too", async () => {
      const c = routedClient(makeRule({ enabled: false }));
      await expect(update(c, { body: { schedule: SCHEDULE } })).rejects.toThrow(/needs a successful dry run/);
      expect(c.writes()).toHaveLength(0);
    });

    it("rejects changing what a disabled rule selects in the call that schedules it", async () => {
      const c = routedClient(makeRule({ enabled: false }), [makeDryRun()]);
      await expect(update(c, { body: { schedule: SCHEDULE, criteria: CRITERIA } })).rejects.toThrow(/same call/);
      expect(c.writes()).toHaveLength(0);
    });

    it.each([
      ["criteria on a disabled, unscheduled rule", makeRule({ enabled: false }), { criteria: CRITERIA }],
      ["criteria on an enabled, unscheduled rule", makeRule(), { criteria: CRITERIA }],
      ["removing the schedule of a disabled rule", makeRule({ enabled: false, schedule: SCHEDULE }), { schedule: { expression: "", timezone: "UTC" } }],
      ["switching a disabled, unscheduled PROTECT rule to DELETE", makeRule({ action: "PROTECT", enabled: false }), { action: "DELETE" }],
    ])("needs no dry run for %s", async (_label, rule, body) => {
      const c = routedClient(rule);
      await update(c, { body });
      expect(c.executionReads()).toHaveLength(0);
      expect(c.writes()).toHaveLength(1);
    });
  });

  it("an enable and a schedule that read the same disabled, unscheduled rule both need the dry run", async () => {
    const rule = makeRule({ enabled: false });
    const c = routedClient(rule);
    const results = await Promise.allSettled([
      registry.dispatchExecute(c.client, "lifecycle_rule", "enable", { rule_id: "rule-1" }),
      update(c, { body: { schedule: SCHEDULE } }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(c.writes()).toHaveLength(0);
  });

  describe("an enabled, scheduled DELETE rule", () => {
    const active = () => makeRule({ schedule: SCHEDULE });

    it.each([
      ["criteria", { criteria: CRITERIA }],
      ["applyTo", { applyTo: APPLY_TO }],
      ["filterConfig", { filterConfig: { packageType: "MAVEN", versionNameAllowedPattern: ["-SNAPSHOT$"] } }],
      ["packageType", { packageType: "MAVEN" }],
    ])("must be disabled before %s changes", async (_label, body) => {
      const c = routedClient(active());
      await expect(update(c, { body })).rejects.toThrow(/Disable it first, make the change, dry-run it/);
      expect(c.writes()).toHaveLength(0);
    });

    it.each([
      ["a rename", { name: "renamed" }],
      ["a new schedule", { schedule: { expression: "0 4 * * *", timezone: "UTC" } }],
      ["removing the schedule", { schedule: { expression: "", timezone: "UTC" } }],
      ["switching to PROTECT", { action: "PROTECT" }],
    ])("allows %s without another dry run", async (_label, body) => {
      const c = routedClient(active());
      await update(c, { body });
      expect(c.executionReads()).toHaveLength(0);
      expect(c.writes()).toHaveLength(1);
    });
  });

  it("rejects criteria on a PROTECT rule", async () => {
    const c = routedClient(makeRule({ action: "PROTECT", criteria: undefined }));
    await expect(update(c, { body: { criteria: CRITERIA } })).rejects.toThrow(/PROTECT rules do not use criteria/);
    expect(c.writes()).toHaveLength(0);
  });

  it("rejects switching a PROTECT rule without criteria to DELETE", async () => {
    const c = routedClient(makeRule({ action: "PROTECT", criteria: undefined }));
    await expect(update(c, { body: { action: "DELETE" } })).rejects.toThrow(/needs criteria/);
    expect(c.writes()).toHaveLength(0);
  });
});

describe("lifecycle_rule writes that race another write", () => {
  const registry = new Registry(makeConfig());
  const update = (c: ReturnType<typeof routedClient>, body: Json) =>
    registry.dispatch(c.client, "lifecycle_rule", "update", { rule_id: "rule-1", body });
  const enable = (c: ReturnType<typeof routedClient>) =>
    registry.dispatchExecute(c.client, "lifecycle_rule", "enable", { rule_id: "rule-1" });
  const NEW_CRITERIA = { match: "ALL", rules: [{ type: "KEEP_LAST_N", config: { value: 1 } }] };
  const disarmed = /changed while this call was applied.*It has been disabled\. Review the rule, dry-run it/;

  it("disables the rule when a selection change lands just before a dry-run-checked enable", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()], (state, _body, n) =>
      n === 0 ? { ...state, criteria: NEW_CRITERIA } : undefined);
    await expect(enable(c)).rejects.toThrow(disarmed);
    expect(c.writes().map((w) => w.body)).toEqual([{ enabled: true }, { enabled: false }]);
    expect(scopeOf(c.writes()[1])).toEqual(PROJECT_SCOPE);
  });

  it("disables the rule when a filterConfig the dry run never saw is added concurrently", async () => {
    const filterConfig = { packageType: "MAVEN", versionNameAllowedPattern: ["-SNAPSHOT$"] };
    const c = routedClient(makeRule(), [makeDryRun()], (state, _body, n) =>
      n === 0 ? { ...state, filterConfig } : undefined);
    await expect(update(c, { schedule: SCHEDULE })).rejects.toThrow(disarmed);
    expect(c.writes().at(-1)?.body).toEqual({ enabled: false });
  });

  it("disables the rule when an enable lands just before a selection change on a disabled, scheduled rule", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [], (state, _body, n) =>
      n === 0 ? { ...state, enabled: true } : undefined);
    await expect(update(c, { criteria: NEW_CRITERIA })).rejects.toThrow(disarmed);
    expect(c.writes().map((w) => w.body)).toEqual([{ criteria: NEW_CRITERIA }, { enabled: false }]);
  });

  it("says to disable the rule now when the disabling PATCH fails", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()], (state, _body, n) =>
      n === 0 ? { ...state, criteria: NEW_CRITERIA } : new Error("503 Service Unavailable"));
    await expect(enable(c)).rejects.toThrow(
      /Disabling it failed \(503 Service Unavailable\); disable it now with harness_execute\(resource_type="lifecycle_rule", action="disable", resource_id="rule-1", org_id="PROD", project_id="Harness_Commons"\)/,
    );
  });

  it("says to disable the rule now when the disabling PATCH does not take effect", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()], (state, _body, n) =>
      n === 0 ? { ...state, criteria: NEW_CRITERIA } : { ...state, enabled: true, ignored: true });
    const request = c.client.request as ReturnType<typeof vi.fn>;
    const inner = request.getMockImplementation()!;
    request.mockImplementation(async (req: Req) => {
      const res = await inner(req);
      return req.method === "PATCH" && (req.body as Json).enabled === false ? { ...res, enabled: true } : res;
    });
    await expect(enable(c)).rejects.toThrow(/Disabling it did not take effect; disable it now with/);
  });

  it("re-reads the rule when the PATCH response does not include it", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()], (state, _body, n) =>
      n === 0 ? { ...state, criteria: NEW_CRITERIA } : undefined);
    const request = c.client.request as ReturnType<typeof vi.fn>;
    const inner = request.getMockImplementation()!;
    request.mockImplementation(async (req: Req) => {
      const res = await inner(req);
      return req.method === "PATCH" ? {} : res;
    });
    await expect(enable(c)).rejects.toThrow(disarmed);
    expect(c.ruleReads()).toHaveLength(2);
  });

  it.each([
    ["an enable after a dry run", makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()], (c: ReturnType<typeof routedClient>) => enable(c)],
    ["a rename of an armed rule", makeRule({ schedule: SCHEDULE }), [], (c: ReturnType<typeof routedClient>) => update(c, { name: "renamed" })],
    ["a schedule change of an armed rule", makeRule({ schedule: SCHEDULE }), [], (c: ReturnType<typeof routedClient>) => update(c, { schedule: { expression: "0 4 * * *", timezone: "UTC" } })],
    ["registries in a different order", makeRule({ enabled: false, schedule: SCHEDULE, applyTo: { mode: "EXPLICIT", registries: ["a", "b"] } }), [makeDryRun()], (c: ReturnType<typeof routedClient>) => enable(c)],
  ])("leaves the rule alone after %s with no concurrent change", async (label, rule, executions, act) => {
    const c = routedClient(rule, executions, label.startsWith("registries")
      ? (state, _body, n) => (n === 0 ? { ...state, applyTo: { registries: ["b", "a"], mode: "EXPLICIT" } } : undefined)
      : undefined);
    await act(c);
    expect(c.writes()).toHaveLength(1);
  });
});

describe("lifecycle_rule enable and disable", () => {
  const registry = new Registry(makeConfig());
  const run = (c: ReturnType<typeof routedClient>, action: string, input: Json = {}) =>
    registry.dispatchExecute(c.client, "lifecycle_rule", action, { rule_id: "rule-1", ...input });

  it("enable PATCHes enabled=true on a scheduled DELETE rule that has a dry run", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }), [makeDryRun()]);
    await run(c, "enable");
    expect(c.writes()).toEqual([expect.objectContaining({ method: "PATCH", path: `${RULES_PATH}/rule-1`, body: { enabled: true } })]);
    expect(scopeOf(c.writes()[0])).toEqual(PROJECT_SCOPE);
  });

  it("enable refuses a scheduled DELETE rule without a dry run", async () => {
    const c = routedClient(makeRule({ enabled: false, schedule: SCHEDULE }));
    await expect(run(c, "enable")).rejects.toThrow(/lifecycle_rule enable: .*needs a successful dry run/);
    expect(c.writes()).toHaveLength(0);
  });

  it("enable refuses an unscheduled DELETE rule without a dry run, and allows it with one", async () => {
    const c = routedClient(makeRule({ enabled: false }));
    await expect(run(c, "enable")).rejects.toThrow(/needs a successful dry run/);
    const ok = routedClient(makeRule({ enabled: false }), [makeDryRun()]);
    await run(ok, "enable");
    expect(ok.writes()).toHaveLength(1);
  });

  it.each([
    ["a PROTECT rule", makeRule({ action: "PROTECT", enabled: false, schedule: SCHEDULE })],
    ["a DELETE rule that is already enabled", makeRule()],
  ])("enable needs no dry run for %s", async (_label, rule) => {
    const c = routedClient(rule);
    await run(c, "enable");
    expect(c.executionReads()).toHaveLength(0);
    expect(c.writes()).toHaveLength(1);
  });

  it.each([
    ["an active DELETE rule", makeRule({ schedule: SCHEDULE })],
    ["a DELETE rule without criteria", makeRule({ criteria: undefined, schedule: SCHEDULE })],
    ["a PROTECT rule", makeRule({ action: "PROTECT", criteria: undefined })],
  ])("disable always goes through for %s", async (_label, rule) => {
    const c = routedClient(rule);
    await run(c, "disable");
    expect(c.executionReads()).toHaveLength(0);
    expect(c.writes()).toEqual([expect.objectContaining({ method: "PATCH", body: { enabled: false } })]);
  });

  it.each(["enable", "disable"])("%s is rejected from a non-owner scope", async (action) => {
    const c = routedClient(makeRule({ projectIdentifier: "" }));
    await expect(run(c, action)).rejects.toThrow(/owned by another scope, and only its owner scope can change it/);
    expect(c.writes()).toHaveLength(0);
  });

  it.each(["enable", "disable"])("%s needs rule_id", async (action) => {
    const c = routedClient();
    await expect(registry.dispatchExecute(c.client, "lifecycle_rule", action, {})).rejects.toThrow(/rule_id/);
    expect(c.writes()).toHaveLength(0);
  });
});

describe("lifecycle_rule delete", () => {
  const registry = new Registry(makeConfig());

  it("sends only account_identifier, whatever scope the call names", async () => {
    for (const input of [{}, { resource_scope: "project", org_id: "o", project_id: "p" }, { org_id: "o" }]) {
      const c = routedClient();
      await registry.dispatch(c.client, "lifecycle_rule", "delete", { rule_id: "rule-1", ...input });
      const [req] = c.calls();
      expect(req).toMatchObject({ method: "DELETE", path: `${RULES_PATH}/rule-1` });
      expect(scopeOf(req)).toEqual({ account: "acct123", org: undefined, project: undefined });
    }
  });
});

describe("lifecycle_rule filterConfig description", () => {
  const def = new Registry(makeConfig()).getResource("lifecycle_rule");
  const fields = (op: "create" | "update") =>
    (def.operations[op]?.bodySchema?.fields ?? []) as Array<{ name: string; description?: string }>;

  it.each(["create", "update"] as const)("on %s advertises the pattern syntax the check enforces", (op) => {
    const text = fields(op).find((f) => f.name === "filterConfig")?.description ?? "";
    for (const pattern of ["(?P<major>\\d+)", "(?i)^rc-\\d+$", "^my-app$", "-SNAPSHOT$", "a{1,3}\\.b|[x-z]+"]) {
      expect(re2SubsetError(pattern), pattern).toBeUndefined();
    }
    for (const pattern of ["\\p{L}", "\\x{41}", "\\012", "\\Q.\\E", "[[:alpha:]]", "(?<name>a)"]) {
      expect(re2SubsetError(pattern), pattern).toBeDefined();
    }
    expect(text).toContain("Not supported: \\p{...}, \\x{...}, octal, \\Q...\\E, [[:alpha:]] and (?<name>...)");
    expect(text).toContain("(?P<name>...)");
  });
});

describe("lifecycle_rule write gating", () => {
  it("sets the risk and retry policy for every write", () => {
    const def = new Registry(makeConfig()).getResource("lifecycle_rule");
    const policy = (spec?: { operationPolicy?: unknown }) => spec?.operationPolicy;
    const highWrite = { risk: "high_write", retryPolicy: "do_not_retry" };
    expect(policy(def.operations.create)).toEqual(highWrite);
    expect(policy(def.operations.update)).toEqual(highWrite);
    expect(policy(def.executeActions?.enable)).toEqual(highWrite);
    expect(policy(def.executeActions?.disable)).toEqual(highWrite);
    expect(policy(def.operations.delete)).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(def.operations.delete?.confirmNote).toMatch(/every scope/);
  });

  it("read-only mode blocks every write before any request", async () => {
    const registry = new Registry(makeConfig({ HARNESS_READ_ONLY: true }));
    const c = routedClient(makeRule(), [makeDryRun()]);
    await expect(registry.dispatch(c.client, "lifecycle_rule", "create", {
      body: { name: "r", action: "PROTECT", applyTo: APPLY_TO },
    })).rejects.toThrow();
    await expect(registry.dispatch(c.client, "lifecycle_rule", "update", { rule_id: "rule-1", body: { name: "x" } })).rejects.toThrow();
    await expect(registry.dispatch(c.client, "lifecycle_rule", "delete", { rule_id: "rule-1" })).rejects.toThrow();
    await expect(registry.dispatchExecute(c.client, "lifecycle_rule", "enable", { rule_id: "rule-1" })).rejects.toThrow();
    await expect(registry.dispatchExecute(c.client, "lifecycle_rule", "disable", { rule_id: "rule-1" })).rejects.toThrow();
    expect(c.calls()).toHaveLength(0);
  });
});

describe("lifecycle_rule writes through the public tools", () => {
  type Tool = { schema: { inputSchema: z.ZodType }; handler: (...a: unknown[]) => Promise<ToolResult> };

  async function setup(rule: Json = makeRule(), executions: Json[] = []) {
    const tools = new Map<string, Tool>();
    const server = {
      server: { getClientCapabilities: () => ({ elicitation: { form: {} } }) },
      registerTool: vi.fn((name: string, schema: Tool["schema"], handler: Tool["handler"]) => {
        tools.set(name, { schema, handler });
      }),
    };
    const config = makeConfig();
    const registry = new Registry(config);
    const c = routedClient(rule, executions);
    const [{ registerCreateTool }, { registerUpdateTool }, { registerDeleteTool }, { registerExecuteTool }] = await Promise.all([
      import("../../src/tools/harness-create.js"),
      import("../../src/tools/harness-update.js"),
      import("../../src/tools/harness-delete.js"),
      import("../../src/tools/harness-execute.js"),
    ]);
    for (const register of [registerCreateTool, registerUpdateTool, registerDeleteTool, registerExecuteTool]) {
      register(server as never, registry, c.client, config);
    }
    const call = (tool: string, args: Json) =>
      tools.get(tool)!.handler(args, toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION));
    return { ...c, tools, call };
  }

  const text = (result: ToolResult) => result.content.map((p) => ("text" in p ? p.text : "")).join("");

  it("harness_create posts the rule at the requested scope", async () => {
    const t = await setup();
    const result = await t.call("harness_create", {
      resource_type: "lifecycle_rule",
      resource_scope: "org",
      body: { name: "keep-releases", action: "PROTECT", applyTo: { mode: "ALL_IN_SCOPE" } },
    });
    expect(result.isError).toBeUndefined();
    const [req] = t.writes();
    expect(req).toMatchObject({ method: "POST", path: RULES_PATH });
    expect(scopeOf(req)).toEqual({ account: "acct123", org: "PROD", project: undefined });
  });

  it("harness_create returns the validation error as a tool error", async () => {
    const t = await setup();
    const result = await t.call("harness_create", {
      resource_type: "lifecycle_rule",
      body: { name: "r", action: "DELETE", applyTo: APPLY_TO, criteria: CRITERIA, schedule: SCHEDULE },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/without a schedule/);
    expect(t.calls()).toHaveLength(0);
  });

  it("harness_update maps resource_id to rule_id and runs the guard", async () => {
    const t = await setup(makeRule(), [makeDryRun()]);
    const result = await t.call("harness_update", { resource_type: "lifecycle_rule", resource_id: "rule-1", body: { schedule: SCHEDULE } });
    expect(result.isError).toBeUndefined();
    expect(t.ruleReads()[0].path).toBe(`${RULES_PATH}/rule-1`);
    expect(t.executionReads()).toHaveLength(1);
    expect(t.writes()[0]).toMatchObject({ method: "PATCH", path: `${RULES_PATH}/rule-1`, body: { schedule: SCHEDULE } });
  });

  it("harness_update returns the dry-run requirement as a tool error", async () => {
    const t = await setup();
    const result = await t.call("harness_update", { resource_type: "lifecycle_rule", resource_id: "rule-1", body: { schedule: SCHEDULE } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/needs a successful dry run/);
    expect(t.writes()).toHaveLength(0);
  });

  it("harness_execute enable maps resource_id and honours an explicit resource_scope", async () => {
    const t = await setup(makeRule({ projectIdentifier: "", enabled: false, action: "PROTECT", criteria: undefined }));
    const result = await t.call("harness_execute", { resource_type: "lifecycle_rule", action: "enable", resource_id: "rule-1", resource_scope: "org" });
    expect(result.isError).toBeUndefined();
    for (const req of t.calls()) {
      expect(req.path).toBe(`${RULES_PATH}/rule-1`);
      expect(scopeOf(req)).toEqual({ account: "acct123", org: "PROD", project: undefined });
    }
    expect(t.writes()[0].body).toEqual({ enabled: true });
  });

  it("harness_execute disable takes org and project from a Harness URL", async () => {
    const t = await setup(makeRule({ orgIdentifier: "urlOrg", projectIdentifier: "urlProject" }));
    const result = await t.call("harness_execute", {
      url: "https://app.harness.io/ng/account/acct123/module/har/orgs/urlOrg/projects/urlProject/registries",
      resource_type: "lifecycle_rule",
      action: "disable",
      params: { rule_id: "rule-1" },
    });
    expect(result.isError).toBeUndefined();
    for (const req of t.calls()) expect(scopeOf(req)).toEqual({ account: "acct123", org: "urlOrg", project: "urlProject" });
    expect(t.writes()[0].body).toEqual({ enabled: false });
  });

  it("harness_delete maps resource_id and stays account-scoped", async () => {
    const t = await setup();
    const result = await t.call("harness_delete", { resource_type: "lifecycle_rule", resource_id: "rule-1", resource_scope: "project" });
    expect(result.isError).toBeUndefined();
    const [req] = t.writes();
    expect(req).toMatchObject({ method: "DELETE", path: `${RULES_PATH}/rule-1` });
    expect(scopeOf(req)).toEqual({ account: "acct123", org: undefined, project: undefined });
  });

  it("the registered harness_execute schema has the resource_id and resource_scope these calls use", async () => {
    const t = await setup();
    const props = (z.toJSONSchema(t.tools.get("harness_execute")!.schema.inputSchema) as { properties: Json }).properties;
    expect(props.resource_id).toBeDefined();
    expect(props.resource_scope).toBeDefined();
  });
});
