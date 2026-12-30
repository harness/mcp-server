/**
 * Harness reads YAML 1.1, where an unquoted No is false and 12:30 is 750.
 * Strings in a request body must therefore still be strings when the YAML sent to Harness is read that way.
 */
import { describe, it, expect, vi } from "vitest";
import YAML from "yaml";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";

function setup() {
  const request = vi.fn().mockResolvedValue({ data: {} });
  const client = { request, account: "test-account" } as unknown as HarnessClient;
  const registry = new Registry({
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 0,
    LOG_LEVEL: "error",
  } as Config);
  const sentBody = () => (request.mock.calls.at(-1)![0] as { body: unknown }).body;
  return { registry, client, sentBody };
}

/** Parse YAML the way Harness does. */
const readAsHarness = (yaml: unknown) => YAML.parse(yaml as string, { version: "1.1" });

const STRINGS = ["No", "yes", "on", "12:30", "1_000"];
const variables = STRINGS.map((value, i) => ({ name: `v${i}`, type: "String", value }));
const v1Inputs = Object.fromEntries(STRINGS.map((value, i) => [`v${i}`, { type: "string", default: value }]));

describe("strings in JSON bodies stay strings in the YAML sent to Harness", () => {
  it.each(["create", "update"] as const)("trigger %s", async (operation) => {
    const { registry, client, sentBody } = setup();
    await registry.dispatch(client, "trigger", operation, {
      trigger_id: "t",
      body: { name: "t", identifier: "t", pipelineIdentifier: "p", enabled: false, source: { spec: { variables } } },
    });
    const { trigger } = readAsHarness(sentBody());
    expect(trigger.source.spec.variables).toEqual(variables);
    expect(trigger.enabled).toBe(false);
  });

  it.each(["create", "update"] as const)("pipeline_v1 %s", async (operation) => {
    const { registry, client, sentBody } = setup();
    await registry.dispatch(client, "pipeline_v1", operation, {
      pipeline_id: "p",
      body: { identifier: "p", name: "p", pipeline: { id: "p", inputs: v1Inputs } },
    });
    const { pipeline_yaml } = sentBody() as { pipeline_yaml: string };
    expect(readAsHarness(pipeline_yaml).pipeline.inputs).toEqual(v1Inputs);
  });

  it("pipeline_v1 create without a pipeline key", async () => {
    const { registry, client, sentBody } = setup();
    await registry.dispatch(client, "pipeline_v1", "create", { body: { id: "p", name: "p", inputs: v1Inputs } });
    const { pipeline_yaml } = sentBody() as { pipeline_yaml: string };
    expect(readAsHarness(pipeline_yaml).pipeline.inputs).toEqual(v1Inputs);
  });

  it("pipeline_dynamic_execution run", async () => {
    const { registry, client, sentBody } = setup();
    await registry.dispatchExecute(client, "pipeline_dynamic_execution", "run", {
      pipeline_id: "p",
      body: { yaml: { pipeline: { identifier: "p", variables } } },
    });
    const { yaml } = sentBody() as { yaml: string };
    expect(readAsHarness(yaml).pipeline.variables).toEqual(variables);
  });

  it.each([
    ["service", "service", { serviceDefinition: { type: "Kubernetes", spec: { variables } } }],
    ["infrastructure", "infrastructureDefinition", { environmentRef: "e", type: "KubernetesDirect", spec: { variables } }],
  ])("%s create", async (resourceType, rootKey, fields) => {
    const { registry, client, sentBody } = setup();
    await registry.dispatch(client, resourceType, "create", { body: { identifier: "x", name: "x", ...fields } });
    const { yaml } = sentBody() as { yaml: string };
    expect(readAsHarness(yaml)[rootKey]).toMatchObject(fields);
  });
});

describe("trigger YAML string bodies keep the caller's quoting", () => {
  const inner = [
    'name: "No"',
    "identifier: t",
    "enabled: yes",
    "source:",
    "  type: Webhook # from GitHub",
    "  spec:",
    "    payloadConditions:",
    "      - { key: <+trigger.payload.deploy>, operator: Equals, value: 'yes' }",
  ];
  const indented = inner.map((line) => `  ${line}`);

  it.each([
    ["wrapped", ["trigger:", ...indented, "  pipelineIdentifier: 'on'"]],
    ["sibling", ["trigger:", ...indented, "pipelineIdentifier: 'on'"]],
    ["flat", [...inner, "pipelineIdentifier: 'on'"]],
  ])("%s", async (_shape, lines) => {
    const { registry, client, sentBody } = setup();
    await registry.dispatch(client, "trigger", "create", { body: lines.join("\n") });
    expect(readAsHarness(sentBody())).toEqual({
      trigger: {
        name: "No",
        identifier: "t",
        enabled: true,
        pipelineIdentifier: "on",
        source: {
          type: "Webhook",
          spec: { payloadConditions: [{ key: "<+trigger.payload.deploy>", operator: "Equals", value: "yes" }] },
        },
      },
    });
  });

  it.each(['""', "false", "0"])("keeps pipelineIdentifier %s in the trigger, as a JSON body does", async (value) => {
    const yaml = `trigger:\n  identifier: t\n  pipelineIdentifier: ${value}\npipelineIdentifier: other\n`;
    const sent = [];
    for (const body of [yaml, YAML.parse(yaml)]) {
      const { registry, client, sentBody } = setup();
      await registry.dispatch(client, "trigger", "create", { pipeline_id: "p", body });
      sent.push(readAsHarness(sentBody()));
    }
    expect(sent[0]).toEqual({ trigger: { identifier: "t", pipelineIdentifier: YAML.parse(value) } });
    expect(sent[0]).toEqual(sent[1]);
  });
});
