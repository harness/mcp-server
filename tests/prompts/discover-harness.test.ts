import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { registerDiscoverHarnessPrompt } from "../../src/prompts/discover-harness.js";
import { registerAllPrompts } from "../../src/prompts/index.js";

async function createTestClient(
  register: (server: McpServer) => void = registerDiscoverHarnessPrompt,
): Promise<Client> {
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

describe("discover-harness prompt", () => {
  it("appears in the prompt list as a read-only discovery workflow", async () => {
    const client = await createTestClient();
    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((p) => p.name === "discover-harness");

    expect(prompt).toBeDefined();
    expect(prompt!.description).toMatch(/CI, CD, STO/);
    expect(prompt!.description).toMatch(/does not call the Harness API/i);
  });

  it("is wired into registerAllPrompts", async () => {
    const client = await createTestClient(registerAllPrompts);
    const { prompts } = await client.listPrompts();
    expect(prompts.find((p) => p.name === "discover-harness")).toBeDefined();
  });

  it("requires no arguments and points at the official indexes", async () => {
    const client = await createTestClient();
    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((p) => p.name === "discover-harness")!;
    expect(prompt.arguments?.find((arg) => arg.name === "focus")?.required).toBeFalsy();

    const result = await client.getPrompt({ name: "discover-harness", arguments: {} });
    const text = (result.messages[0].content as { type: string; text: string }).text;
    expect(text).toContain("https://www.harness.io/llms.txt");
    expect(text).toContain("https://developer.harness.io/llms.txt");
    expect(text).toContain("https://developer.harness.io/continuous-integration/new-to-harness-ci/overview.md");
    expect(text).toContain("https://developer.harness.io/continuous-delivery/new-to-continuous-delivery/overview.md");
    expect(text).toContain("https://developer.harness.io/security-testing-orchestration/new-to-sto/overview.md");
    expect(text).toContain("https://apidocs.harness.io/index.html.md");
    expect(text).toContain("https://registry.terraform.io/providers/harness/harness/latest");
    expect(text).toMatch(/Do not call Harness APIs/);
    expect(text).toContain("harness_describe");
  });

  it("keeps the priority order when a focus is provided", async () => {
    const client = await createTestClient();
    const result = await client.getPrompt({
      name: "discover-harness",
      arguments: { focus: "Terraform provider" },
    });
    const text = (result.messages[0].content as { type: string; text: string }).text;
    expect(text).toContain("Terraform provider");
    expect(text).toContain("Keep the CI, CD, STO priority order");
  });
});
