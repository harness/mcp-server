import { describe, expect, it, vi } from "vitest";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { Config } from "../../src/config.js";
import { Registry } from "../../src/registry/index.js";
import { registriesFirewallToolset } from "../../src/registry/toolsets/registries-firewall.js";
import { registriesV3Toolset } from "../../src/registry/toolsets/registries-v3.js";
import { registriesToolset } from "../../src/registry/toolsets/registries.js";
import { templatesToolset } from "../../src/registry/toolsets/templates.js";
import type { FilterFieldSpec } from "../../src/registry/types.js";

const toolsets = [registriesToolset, registriesV3Toolset, registriesFirewallToolset, templatesToolset];

const registry = new Registry({
  HARNESS_API_KEY: "pat.test",
  HARNESS_ACCOUNT_ID: "test-account",
  HARNESS_BASE_URL: "https://app.harness.io",
  HARNESS_ORG: "default",
  HARNESS_PROJECT: "test-project",
  HARNESS_TOOLSETS: toolsets.map((toolset) => toolset.name).join(","),
} as Config);

function sampleValues(field: FilterFieldSpec): unknown[] {
  if (field.enum) return field.enum;
  if (field.type === "boolean") return [true, false];
  return field.type === "number" ? [7] : [`sample-${field.name}`];
}

async function listRequest(resourceType: string, input: Record<string, unknown>): Promise<string> {
  const request = vi.fn().mockResolvedValue({ data: {} });
  const client = { request, account: "test-account" } as unknown as HarnessClient;
  await registry.dispatch(client, resourceType, "list", input);
  const { path, params, body } = request.mock.calls[0]![0] as Record<string, unknown>;
  return JSON.stringify({ path, params, body });
}

// harness_describe shows these names to agents. A filter that is not mapped is
// dropped without an error, and the agent gets the unfiltered list.
const cases = toolsets.flatMap((toolset) =>
  toolset.resources
    .filter((resource) => resource.operations.list)
    .flatMap((resource) => (resource.listFilterFields ?? []).map((field) => ({ id: `${resource.resourceType}.${field.name}`, resource, field }))),
);

describe("advertised list filters reach the request", () => {
  it.each(cases)("$id", async ({ resource, field }) => {
    const input: Record<string, unknown> = Object.fromEntries(resource.identifierFields.map((name) => [name, `id-${name}`]));
    for (const other of resource.listFilterFields ?? []) {
      if (other.required) input[other.name] = `other-${other.name}`;
    }

    const requests = new Set([await listRequest(resource.resourceType, input)]);
    for (const value of sampleValues(field)) {
      requests.add(await listRequest(resource.resourceType, { ...input, [field.name]: value }));
    }

    expect(requests.size).toBeGreaterThan(1);
  });

  it.each([
    ["artifact", { registry_id: "r1", search_term: "my-app" }, { search_term: "my-app" }],
    ["artifact_version", { registry_id: "r1", artifact_id: "a1", search_term: "1.0" }, { search_term: "1.0" }],
    ["template_v1", { template_type: "Stage" }, { entity_types: "Stage" }],
    ["template_v1", { template_type: "Stage", entity_type: "Agent" }, { entity_types: "Agent" }],
  ])("%s list with %o sends %o", async (resourceType, input, expected) => {
    const { params } = JSON.parse(await listRequest(resourceType, input)) as { params: Record<string, unknown> };

    expect(params).toMatchObject(expected);
  });
});
