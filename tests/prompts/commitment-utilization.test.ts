import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { registerCommitmentUtilizationPrompt } from "../../src/prompts/commitment-utilization.js";
import { registerAllPrompts } from "../../src/prompts/index.js";

async function createTestClient(register = registerCommitmentUtilizationPrompt): Promise<Client> {
  const server = new McpServer(
    { name: "test-server", version: "0.0.1" },
    { capabilities: { prompts: {} } },
  );
  register(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.1" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

async function promptText(client: Client, args: Record<string, string> = {}): Promise<string> {
  const result = await client.getPrompt({ name: "commitment-utilization-review", arguments: args });
  return (result.messages[0].content as { type: string; text: string }).text;
}

describe("commitment-utilization-review prompt", () => {
  afterEach(() => vi.useRealTimers());

  it("exposes optional date arguments through the registered public prompt", async () => {
    const client = await createTestClient(registerAllPrompts);
    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((item) => item.name === "commitment-utilization-review");
    expect(prompt).toBeDefined();
    expect(prompt!.arguments!.map((argument) => argument.name)).toEqual(["projectId", "startDate", "endDate"]);
    for (const argument of prompt!.arguments!) {
      expect(argument.required).toBe(false);
      expect(argument.description).toBeTruthy();
    }
  });

  it("passes an explicit valid window to every commitment call", async () => {
    const client = await createTestClient();
    const text = await promptText(client, {
      projectId: "project-context",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    for (const aspect of ["coverage", "utilisation", "savings", "analysis"]) {
      expect(text).toContain(`params={aspect: "${aspect}", start_date: "2026-10-01", end_date: "2026-10-31"}`);
    }
    expect(text).toContain("Commitment data is account-scoped");
    expect(text).toContain('body: { service: "<service>" } inside params');
    expect(text).not.toContain("project_id=");
  });

  it("defaults to an explicit trailing-30-day UTC window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T12:00:00.000Z"));
    const client = await createTestClient();
    const text = await promptText(client);
    expect(text).toContain("Review window: 2026-12-01 through 2026-12-31");
    expect(text.match(/start_date: "2026-12-01", end_date: "2026-12-31"/g)).toHaveLength(4);
  });

  it.each([
    { startDate: "2026-12-01" },
    { endDate: "2026-12-31" },
    { startDate: "2026-12-31", endDate: "2026-12-01" },
    { startDate: "2026-02-30", endDate: "2026-03-01" },
  ])("rejects invalid prompt dates before rendering: %o", async (args) => {
    const client = await createTestClient();
    await expect(promptText(client, args)).rejects.toThrow();
  });
});
