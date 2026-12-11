/**
 * Unit tests for governance toolset — P3-10 SCS/SBOM enforcement enhancements.
 *
 * Verifies:
 *   - policy + policy_set have SCS-specific searchAliases
 *   - policy + policy_set descriptions mention SCS/SBOM enforcement
 *   - policy + policy_set have relatedResources cross-referencing SCS compliance
 *   - Structural integrity of governance CRUD operations
 *   - policy + policy_set support account/org/project via resource_scope
 */
import { describe, it, expect, vi } from "vitest";
import { governanceToolset, POLICY_SET_TYPE_ACTIONS } from "../../src/registry/toolsets/governance.js";
import { Registry } from "../../src/registry/index.js";
import type { ResourceDefinition, EndpointSpec } from "../../src/registry/types.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";

/** Helper: find a resource definition by resourceType */
function findResource(type: string): ResourceDefinition {
  const res = governanceToolset.resources.find((r) => r.resourceType === type);
  if (!res) throw new Error(`Resource type "${type}" not found in governanceToolset`);
  return res;
}

/** Helper: get an operation's EndpointSpec */
function getOp(type: string, op: string): EndpointSpec {
  const res = findResource(type);
  const spec = (res.operations as Record<string, EndpointSpec>)[op];
  if (!spec) throw new Error(`Operation "${op}" not found on "${type}"`);
  return spec;
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    LOG_LEVEL: "info",
    ...overrides,
  };
}

function makeClient(requestFn?: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({ data: [] }),
    account: "test-account",
  } as unknown as HarnessClient;
}

// ─── P3-10: policy resource — SCS/SBOM enforcement enhancements ─────────────

describe("P3-10: policy resource SCS enhancements", () => {
  it("exists in governanceToolset", () => {
    expect(() => findResource("policy")).not.toThrow();
  });

  it("description mentions SCS/SBOM enforcement", () => {
    const res = findResource("policy");
    expect(res.description).toContain("SCS");
    expect(res.description).toContain("SBOM");
    expect(res.description).toContain("deny-list");
    expect(res.description).toContain("allow-list");
  });

  it("description mentions Rego and enforcement evaluation", () => {
    const res = findResource("policy");
    expect(res.description).toContain("Rego");
    expect(res.description).toContain("enforcement");
  });

  // SSCA-6347 — policies use type='sbom_enforcement' (asymmetric with policy_set's 'sbom').
  it("description documents the sbom_enforcement type filter for SBOM/SSCA policies", () => {
    const res = findResource("policy");
    expect(res.description).toContain("type='sbom_enforcement'");
  });

  it("list operation exposes the 'type' query param (required for SBOM-enforcement filtering)", () => {
    const spec = getOp("policy", "list");
    // Without this param wired, the agent cannot round-trip type='sbom_enforcement' to /pm/api/v1/policies.
    expect(spec.queryParams).toBeDefined();
    expect(spec.queryParams!.type).toBe("type");
  });

  it("list filter includes 'type' with sbom_enforcement guidance", () => {
    const res = findResource("policy");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter).toBeDefined();
    expect(typeFilter!.description).toContain("sbom_enforcement");
  });

  it("has searchAliases including SCS-specific terms", () => {
    const res = findResource("policy");
    expect(res.searchAliases).toBeDefined();
    const aliases = res.searchAliases!.map((a) => a.toLowerCase());
    expect(aliases).toContain("opa policy");
    expect(aliases).toContain("deny list");
    expect(aliases).toContain("allow list");
    expect(aliases).toContain("sbom policy");
    expect(aliases).toContain("supply chain policy");
  });

  it("has relatedResources cross-referencing SCS compliance", () => {
    const res = findResource("policy");
    expect(res.relatedResources).toBeDefined();
    const scsComplianceRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "scs_compliance_result",
    );
    expect(scsComplianceRef).toBeDefined();
    expect(scsComplianceRef!.relationship).toBe("sibling");
    expect(scsComplianceRef!.description.length).toBeGreaterThan(0);
  });

  it("has relatedResources referencing policy_set as parent", () => {
    const res = findResource("policy");
    const policySetRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "policy_set",
    );
    expect(policySetRef).toBeDefined();
    expect(policySetRef!.relationship).toBe("parent");
  });

  it("has relatedResources referencing policy_evaluation as child", () => {
    const res = findResource("policy");
    const evalRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "policy_evaluation",
    );
    expect(evalRef).toBeDefined();
    expect(evalRef!.relationship).toBe("child");
  });

  it("has full CRUD operations", () => {
    expect(() => getOp("policy", "list")).not.toThrow();
    expect(() => getOp("policy", "get")).not.toThrow();
    expect(() => getOp("policy", "create")).not.toThrow();
    expect(() => getOp("policy", "update")).not.toThrow();
    expect(() => getOp("policy", "delete")).not.toThrow();
  });

  it("list operation uses correct OPA service path", () => {
    const spec = getOp("policy", "list");
    expect(spec.method).toBe("GET");
    expect(spec.path).toBe("/pm/api/v1/policies");
  });

  it("create operation uses POST", () => {
    const spec = getOp("policy", "create");
    expect(spec.method).toBe("POST");
    expect(spec.path).toBe("/pm/api/v1/policies");
  });

  it("update operation uses PATCH", () => {
    const spec = getOp("policy", "update");
    expect(spec.method).toBe("PATCH");
    expect(spec.path).toContain("/policies/");
  });

  it("delete operation uses DELETE", () => {
    const spec = getOp("policy", "delete");
    expect(spec.method).toBe("DELETE");
    expect(spec.path).toContain("/policies/");
  });
});

// ─── P3-10: policy_set resource — SCS/SBOM enforcement enhancements ─────────

describe("P3-10: policy_set resource SCS enhancements", () => {
  it("exists in governanceToolset", () => {
    expect(() => findResource("policy_set")).not.toThrow();
  });

  // SSCA-6347 regression — this test previously asserted the buggy value 'ssca_enforcement'
  // which baked the routing bug into the contract. Now we assert the corrected guidance:
  // policy sets for SBOM enforcement are filterable by type='sbom', and the description must
  // actively warn against the wrong values the agent used to pass.
  it("description mentions SCS/SBOM enforcement with the correct type='sbom' and warns against 'ssca_enforcement'/'sbom_enforcement'", () => {
    const res = findResource("policy_set");
    expect(res.description).toContain("SCS");
    expect(res.description).toContain("SBOM");
    expect(res.description).toContain("type='sbom'");
    // Explicit warning against the two wrong values AIDA kept using.
    expect(res.description).toContain("ssca_enforcement");
    expect(res.description).toContain("sbom_enforcement");
    expect(res.description).toMatch(/Do NOT pass type='sbom_enforcement' or type='ssca_enforcement'/);
  });

  it("description documents the policy-vs-policy_set type asymmetry", () => {
    const res = findResource("policy_set");
    // The asymmetry is the thing that bit us: sets use 'sbom', policies use 'sbom_enforcement'.
    // If someone flattens these back to a single value, the SSCA-6347 bug returns.
    expect(res.description).toMatch(/IMPORTANT TYPE ASYMMETRY/i);
  });

  it("description explains policy set enforcement purpose", () => {
    const res = findResource("policy_set");
    expect(res.description).toContain("enforcement action");
    expect(res.description).toContain("deny-list");
    expect(res.description).toContain("allow-list");
  });

  it("has searchAliases including SCS enforcement terms", () => {
    const res = findResource("policy_set");
    expect(res.searchAliases).toBeDefined();
    const aliases = res.searchAliases!.map((a) => a.toLowerCase());
    expect(aliases).toContain("policy set");
    expect(aliases).toContain("sbom enforcement");
    expect(aliases).toContain("supply chain enforcement");
    expect(aliases).toContain("enforcement rules");
  });

  it("has relatedResources cross-referencing SCS compliance", () => {
    const res = findResource("policy_set");
    expect(res.relatedResources).toBeDefined();
    const scsComplianceRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "scs_compliance_result",
    );
    expect(scsComplianceRef).toBeDefined();
    expect(scsComplianceRef!.relationship).toBe("sibling");
  });

  it("has relatedResources referencing policy as child", () => {
    const res = findResource("policy_set");
    const policyRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "policy",
    );
    expect(policyRef).toBeDefined();
    expect(policyRef!.relationship).toBe("child");
  });

  it("has relatedResources referencing policy_evaluation as child", () => {
    const res = findResource("policy_set");
    const evalRef = res.relatedResources!.find(
      (rel) => rel.resourceType === "policy_evaluation",
    );
    expect(evalRef).toBeDefined();
    expect(evalRef!.relationship).toBe("child");
  });

  it("has full CRUD operations", () => {
    expect(() => getOp("policy_set", "list")).not.toThrow();
    expect(() => getOp("policy_set", "get")).not.toThrow();
    expect(() => getOp("policy_set", "create")).not.toThrow();
    expect(() => getOp("policy_set", "update")).not.toThrow();
    expect(() => getOp("policy_set", "delete")).not.toThrow();
  });

  it("list operation supports type and action filters", () => {
    const res = findResource("policy_set");
    const filterNames = res.listFilterFields!.map((f) => f.name);
    expect(filterNames).toContain("type");
    expect(filterNames).toContain("action");
  });

  it("list filter 'type' documents the correct SBOM value and the two wrong ones", () => {
    const res = findResource("policy_set");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter).toBeDefined();
    // Filter description must surface the correct value so LLM auto-completion points it at 'sbom'.
    expect(typeFilter!.description).toContain("'sbom'");
    expect(typeFilter!.description).toContain("NOT 'sbom_enforcement' or 'ssca_enforcement'");
  });

  it("list filter 'action' names the SBOM enforcement action", () => {
    const res = findResource("policy_set");
    const actionFilter = res.listFilterFields!.find((f) => f.name === "action");
    expect(actionFilter).toBeDefined();
    // The SBOM enforcement step binds with action='onstep' — same value demo-plan.md uses.
    expect(actionFilter!.description).toContain("onstep");
  });

  it("relatedResources includes scs_bom_violation sibling so the violation → policy_set → policy chain is discoverable", () => {
    const res = findResource("policy_set");
    const bomRef = res.relatedResources!.find((rel) => rel.resourceType === "scs_bom_violation");
    expect(bomRef).toBeDefined();
    expect(bomRef!.relationship).toBe("sibling");
    expect(bomRef!.description.length).toBeGreaterThan(0);
  });

  it("list operation uses correct OPA service path", () => {
    const spec = getOp("policy_set", "list");
    expect(spec.method).toBe("GET");
    expect(spec.path).toBe("/pm/api/v1/policysets");
  });
});

// ─── P3-10: policy_evaluation resource — structural integrity ───────────────

describe("P3-10: policy_evaluation resource structural integrity", () => {
  it("exists in governanceToolset", () => {
    expect(() => findResource("policy_evaluation")).not.toThrow();
  });

  it("has list and get operations (read-only)", () => {
    expect(() => getOp("policy_evaluation", "list")).not.toThrow();
    expect(() => getOp("policy_evaluation", "get")).not.toThrow();
  });

  it("list operation uses correct evaluations path", () => {
    const spec = getOp("policy_evaluation", "list");
    expect(spec.method).toBe("GET");
    expect(spec.path).toContain("/evaluations");
  });

  // SSCA-6347 review feedback — same asymmetry used to leak into evaluation
  // filters. The 'type' filter here matches the evaluated policy_set's type,
  // so SBOM/SSCA enforcement must be discoverable as 'sbom'.
  it("list filter 'type' documents 'sbom' for SBOM/SSCA enforcement (not 'sbom_enforcement')", () => {
    const res = findResource("policy_evaluation");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter).toBeDefined();
    expect(typeFilter!.description).toContain("'sbom'");
    expect(typeFilter!.description).toContain("NOT 'sbom_enforcement'");
  });

  it("list filter 'action' names the SBOM enforcement action ('onstep')", () => {
    const res = findResource("policy_evaluation");
    const actionFilter = res.listFilterFields!.find((f) => f.name === "action");
    expect(actionFilter).toBeDefined();
    expect(actionFilter!.description).toContain("onstep");
  });
});

// ─── SSCA-6347 review feedback: machine-readable enums on type/action ────────

describe("SSCA-6347 review: filter enums make asymmetry structural", () => {
  it("policy.type filter declares an enum including 'sbom_enforcement'", () => {
    const res = findResource("policy");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter?.enum).toBeDefined();
    expect(typeFilter!.enum).toContain("sbom_enforcement");
    // The wrong value for policies must not be advertised.
    expect(typeFilter!.enum).not.toContain("sbom");
  });

  it("policy_set.type filter declares an enum including 'sbom' but not 'sbom_enforcement'", () => {
    const res = findResource("policy_set");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter?.enum).toBeDefined();
    expect(typeFilter!.enum).toContain("sbom");
    // The two wrong values the agent used to pass must never be in the enum.
    expect(typeFilter!.enum).not.toContain("sbom_enforcement");
    expect(typeFilter!.enum).not.toContain("ssca_enforcement");
  });

  it("policy_set.action filter declares an enum including 'onstep'", () => {
    const res = findResource("policy_set");
    const actionFilter = res.listFilterFields!.find((f) => f.name === "action");
    expect(actionFilter?.enum).toBeDefined();
    expect(actionFilter!.enum).toEqual(
      expect.arrayContaining(["onrun", "onsave", "onstep", "onstepstart", "onEvaluation"]),
    );
  });

  it("policy_evaluation.type filter declares an enum including 'sbom' but not 'sbom_enforcement'", () => {
    const res = findResource("policy_evaluation");
    const typeFilter = res.listFilterFields!.find((f) => f.name === "type");
    expect(typeFilter?.enum).toBeDefined();
    expect(typeFilter!.enum).toContain("sbom");
    expect(typeFilter!.enum).not.toContain("sbom_enforcement");
  });

  it("policy_evaluation.action filter declares an enum including 'onstep'", () => {
    const res = findResource("policy_evaluation");
    const actionFilter = res.listFilterFields!.find((f) => f.name === "action");
    expect(actionFilter?.enum).toBeDefined();
    expect(actionFilter!.enum).toContain("onstep");
  });
});

// ─── SSCA-6347 review feedback: body-schema type fields document 'sbom' ──────

describe("SSCA-6347 review: policy_set body schemas document SBOM type", () => {
  it("policy_set create schema's 'type' field mentions 'sbom' for SBOM enforcement", () => {
    const spec = getOp("policy_set", "create");
    const typeField = spec.bodySchema!.fields.find((f) => f.name === "type");
    expect(typeField).toBeDefined();
    expect(typeField!.description).toContain("'sbom'");
    // Surface the asymmetry at the create surface too — a caller authoring a
    // policy set from bodySchema alone must know policies use a different value.
    expect(typeField!.description).toContain("sbom_enforcement");
  });

  it("policy_set update schema's 'type' field mentions 'sbom' for SBOM enforcement", () => {
    const spec = getOp("policy_set", "update");
    const typeField = spec.bodySchema!.fields.find((f) => f.name === "type");
    expect(typeField).toBeDefined();
    expect(typeField!.description).toContain("'sbom'");
    expect(typeField!.description).toContain("sbom_enforcement");
  });

  it("policy_set create schema's 'type' field pairs each type with its allowed actions", () => {
    const spec = getOp("policy_set", "create");
    const typeField = spec.bodySchema!.fields.find((f) => f.name === "type");
    expect(typeField).toBeDefined();
    expect(typeField!.description).toContain("sbom: onstep");
    expect(typeField!.description).toContain("upstreamProxy: onEvaluation");
    expect(typeField!.description).toContain("Dependency Firewall / Upstream Firewall = upstreamProxy");
    expect(typeField!.enum).toEqual(Object.keys(POLICY_SET_TYPE_ACTIONS));
  });

  it("policy_set create schema's 'action' enum has no action outside the type map", () => {
    const spec = getOp("policy_set", "create");
    const actionField = spec.bodySchema!.fields.find((f) => f.name === "action");
    expect(actionField).toBeDefined();
    expect(actionField!.enum).not.toContain("onpush");
    expect(new Set(actionField!.enum)).toEqual(new Set(Object.values(POLICY_SET_TYPE_ACTIONS).flat()));
  });
});

// ─── Multi-scope: account / org / project via resource_scope ────────────────

describe("policy and policy_set multi-scope support", () => {
  it.each(["policy", "policy_set"] as const)(
    "%s declares supportedScopes account/org/project without scopeOptional",
    (resourceType) => {
      const res = findResource(resourceType);
      expect(res.scope).toBe("project");
      expect(res.supportedScopes).toEqual(["account", "org", "project"]);
      expect(res.scopeOptional).toBeFalsy();
    },
  );

  it.each(["policy", "policy_set"] as const)(
    "%s description documents resource_scope for account/org/project",
    (resourceType) => {
      const res = findResource(resourceType);
      expect(res.description).toContain("resource_scope='account'|'org'|'project'");
      expect(res.description).toMatch(/Default is project/i);
    },
  );

  it.each(["policy", "policy_set"] as const)(
    "%s list omits org/project for resource_scope=account",
    async (resourceType) => {
      const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
      const mockRequest = vi.fn().mockResolvedValue({ data: [] });
      const client = makeClient(mockRequest);

      await registry.dispatch(client, resourceType, "list", {
        resource_scope: "account",
      });

      const call = mockRequest.mock.calls[0][0] as { params: Record<string, unknown> };
      expect(call.params.orgIdentifier).toBeUndefined();
      expect(call.params.projectIdentifier).toBeUndefined();
    },
  );

  it.each(["policy", "policy_set"] as const)(
    "%s list injects only org for resource_scope=org",
    async (resourceType) => {
      const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
      const mockRequest = vi.fn().mockResolvedValue({ data: [] });
      const client = makeClient(mockRequest);

      await registry.dispatch(client, resourceType, "list", {
        resource_scope: "org",
        org_id: "platform",
      });

      const call = mockRequest.mock.calls[0][0] as { params: Record<string, unknown> };
      expect(call.params.orgIdentifier).toBe("platform");
      expect(call.params.projectIdentifier).toBeUndefined();
    },
  );

  it.each(["policy", "policy_set"] as const)(
    "%s list keeps project default when resource_scope is omitted",
    async (resourceType) => {
      const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
      const mockRequest = vi.fn().mockResolvedValue({ data: [] });
      const client = makeClient(mockRequest);

      await registry.dispatch(client, resourceType, "list", {});

      const call = mockRequest.mock.calls[0][0] as { params: Record<string, unknown> };
      expect(call.params.orgIdentifier).toBe("default");
      expect(call.params.projectIdentifier).toBe("test-project");
    },
  );

  it.each(["policy", "policy_set"] as const)(
    "%s throws when resource_scope=org lacks org_id and HARNESS_ORG",
    async (resourceType) => {
      const registry = new Registry(makeConfig({
        HARNESS_TOOLSETS: "governance",
        HARNESS_ORG: undefined,
        HARNESS_PROJECT: undefined,
      }));
      const mockRequest = vi.fn().mockResolvedValue({ data: [] });
      const client = makeClient(mockRequest);

      await expect(
        registry.dispatch(client, resourceType, "list", {
          resource_scope: "org",
        }),
      ).rejects.toThrow(/resource_scope "org" requires org_id or HARNESS_ORG/);
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );
});

// ─── Rego v1: rego_version on create/update, dry_run action ─────────────────

describe("policy rego_version", () => {
  it.each(["create", "update"] as const)("%s body schema declares an optional v0/v1 rego_version", (op) => {
    const field = getOp("policy", op).bodySchema!.fields.find((f) => f.name === "rego_version");
    expect(field).toMatchObject({ type: "string", required: false, enum: ["v0", "v1"] });
    expect(field!.description).toContain("import rego.v1");
    expect(field!.description).toContain("not enabled");
  });

  it("get description says rego_version is returned", () => {
    expect(getOp("policy", "get").description).toContain("rego_version");
  });

  it("code-edit writes carry rego_version so patching a v1 policy keeps its version", () => {
    expect(findResource("policy").codeSpec?.writeShape).toMatchObject({
      carryFields: expect.arrayContaining(["rego_version"]),
    });
  });

  it.each([
    ["create", { identifier: "p1", name: "P1", rego: "package x\nimport rego.v1", rego_version: "v1" }],
    ["update", { rego: "package x\nimport rego.v1", rego_version: "v1" }],
  ] as const)("%s forwards rego_version in the request body", async (op, body) => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const mockRequest = vi.fn().mockResolvedValue({});

    await registry.dispatch(makeClient(mockRequest), "policy", op, { policy_id: "p1", body });

    const call = mockRequest.mock.calls[0][0] as { body: Record<string, unknown> };
    expect(call.body).toMatchObject(body);
  });
});

describe("policy dry_run execute action", () => {
  const dryRunInput = {
    body: {
      rego: "package x\nimport rego.v1\ndeny contains msg if { msg := \"no\" }",
      type: "pipeline",
      action: "onrun",
      entityOrgIdentifier: "default",
      rego_version: "v1",
    },
  };

  it("is a read-risk, safe-retry POST to the dry-run endpoint", () => {
    const spec = findResource("policy").executeActions!.dry_run;
    expect(spec.method).toBe("POST");
    expect(spec.path).toBe("/pm/api/v1/policies/dry-run");
    expect(spec.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });

  it("body schema requires rego and type and lists the optional fields", () => {
    const fields = findResource("policy").executeActions!.dry_run.bodySchema!.fields;
    expect(fields.filter((f) => f.required).map((f) => f.name)).toEqual(["rego", "type"]);
    expect(fields.map((f) => f.name)).toEqual(
      expect.arrayContaining(["identifier", "entityOrgIdentifier", "entityProjectIdentifier", "action", "rego_version"]),
    );
  });

  it("sends the body unchanged with scope in query params only", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const mockRequest = vi.fn().mockResolvedValue({ summary: { total: 0, passed: 0, failed: 0, errors: 0 }, results: [] });

    const result = await registry.dispatchExecute(makeClient(mockRequest), "policy", "dry_run", dryRunInput);

    const call = mockRequest.mock.calls[0][0] as { method: string; path: string; params: Record<string, unknown>; body: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/pm/api/v1/policies/dry-run");
    expect(call.params).toMatchObject({ orgIdentifier: "default", projectIdentifier: "test-project" });
    expect(call.body).toEqual(dryRunInput.body);
    expect(result).toEqual({ summary: { total: 0, passed: 0, failed: 0, errors: 0 }, results: [] });
  });

  it("respects resource_scope=account (no org/project query params)", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const mockRequest = vi.fn().mockResolvedValue({});

    await registry.dispatchExecute(makeClient(mockRequest), "policy", "dry_run", { ...dryRunInput, resource_scope: "account" });

    const call = mockRequest.mock.calls[0][0] as { params: Record<string, unknown> };
    expect(call.params.orgIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("uses resource_id (policy_id) as the identifier for edit mode, but explicit identifier wins", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "policy", "dry_run", { ...dryRunInput, policy_id: "existing" });
    await registry.dispatchExecute(client, "policy", "dry_run", {
      body: { ...dryRunInput.body, identifier: "explicit" },
      policy_id: "existing",
    });

    const bodies = mockRequest.mock.calls.map((c) => (c[0] as { body: Record<string, unknown> }).body);
    expect(bodies[0].identifier).toBe("existing");
    expect(bodies[1].identifier).toBe("explicit");
  });

  it("does not mutate the caller's body", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const input = { body: { rego: "package x", type: "pipeline" }, policy_id: "existing" };

    await registry.dispatchExecute(makeClient(), "policy", "dry_run", input);

    expect(input.body).toEqual({ rego: "package x", type: "pipeline" });
  });

  it("rejects a body missing rego or type before calling the API", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    const mockRequest = vi.fn();

    await expect(
      registry.dispatchExecute(makeClient(mockRequest), "policy", "dry_run", { body: { rego: "package x" } }),
    ).rejects.toThrow(/Missing required fields for policy: type/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("is allowed when HARNESS_READ_ONLY=true while policy writes stay blocked", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance", HARNESS_READ_ONLY: true }));
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(registry.dispatchExecute(client, "policy", "dry_run", dryRunInput)).resolves.toBeDefined();
    await expect(
      registry.dispatch(client, "policy", "create", { body: { identifier: "p", name: "p", rego: "package x" } }),
    ).rejects.toThrow(/Read-only mode/);
  });

  it("is listed with its body fields by describe()", () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
    expect(registry.getResource("policy").executeActions).toHaveProperty("dry_run");
    expect(JSON.stringify(registry.describe())).toContain("dry_run");
  });
});
