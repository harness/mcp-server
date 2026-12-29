import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { registerCreateApmProbePrompt } from "../../src/prompts/create-apm-probe.js";
import { registerAllPrompts } from "../../src/prompts/index.js";

async function createTestClient(register = registerCreateApmProbePrompt): Promise<Client> {
  const server = new McpServer(
    { name: "test-server", version: "0.0.1" },
    { capabilities: { prompts: {} } },
  );
  register(server);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.1" });

  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);

  return client;
}

describe("create-apm-probe prompt", () => {
  it("appears in the prompt list", async () => {
    const client = await createTestClient();
    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((p) => p.name === "create-apm-probe");
    expect(prompt).toBeDefined();
    expect(prompt!.description).toContain("APM probe");
  });

  it("exposes descriptions on every argument (zod .optional().describe() order)", async () => {
    const client = await createTestClient();
    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((p) => p.name === "create-apm-probe")!;

    expect(prompt.arguments).toHaveLength(2);
    for (const arg of prompt.arguments!) {
      expect(arg.description, `arg "${arg.name}" must have a description`).toBeTruthy();
      expect(arg.required).toBe(false);
    }
  });

  it("is wired into registerAllPrompts", async () => {
    const client = await createTestClient(registerAllPrompts);
    const { prompts } = await client.listPrompts();
    expect(prompts.some((p) => p.name === "create-apm-probe")).toBe(true);
  });

  it("guides direct APM tool calls and passes the supplied check and project", async () => {
    const client = await createTestClient();
    const result = await client.getPrompt({
      name: "create-apm-probe",
      arguments: { check: "checkout error rate stays under 1%", projectId: "chaos-proj" },
    });
    const text = (result.messages[0].content as { type: string; text: string }).text;
    expect(text).toContain("Project identifier: chaos-proj");
    expect(text).toContain("Check: checkout error rate stays under 1%");
    expect(text).toContain("harness_describe with resource_type=chaos_probe and operation=execute");
    expect(text).toContain("harness_list with resource_type=connector and filters.include_all_connectors_available_at_scope=true");
    expect(text).toContain("harness_execute with resource_type=chaos_probe and action=recommend_apm");
    expect(text).toContain("action=list_apm_queries");
    expect(text).toContain("Wait for explicit user approval before invoking create_apm");
    expect(text).not.toContain("harness-chaos");
  });

  it("guides authoring without optional arguments", async () => {
    const client = await createTestClient();
    const result = await client.getPrompt({ name: "create-apm-probe" });
    const text = (result.messages[0].content as { type: string; text: string }).text;
    expect(text).toContain("Preview the create_apm payload");
    expect(text).not.toMatch(/Check:|Project identifier:/);
  });
});
