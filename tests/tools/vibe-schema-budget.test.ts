import { describe, expect, it } from "vitest";
import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Config } from "../../src/config.js";
import { Registry } from "../../src/registry/index.js";
import { registerDescribeTool } from "../../src/tools/harness-describe.js";
import { toolHandlerContext } from "../helpers/request-context.js";

function setup() {
  const config = {
    HARNESS_MCP_MODE: "single-user", HARNESS_API_KEY: "pat.account.id.secret", HARNESS_ACCOUNT_ID: "account",
    HARNESS_BASE_URL: "https://app.harness.io", HARNESS_TOOLSETS: "vibe", HARNESS_READ_ONLY: false,
    HARNESS_AUTO_APPROVE_RISK: "all", LOG_LEVEL: "error",
  } as Config;
  type Handler = (args: Record<string, unknown>, extra: { signal: AbortSignal; sendNotification: () => Promise<void>; _meta: object }) => Promise<{ content: Array<{ type: string; text: string }> }>;
  const registrations = new Map<string, { schema: { inputSchema: z.ZodRawShape }; handler: Handler }>();
  const stub = { server: { getClientCapabilities: () => ({}) }, registerTool: (name: string, schema: { inputSchema: z.ZodRawShape }, handler: Handler) => { registrations.set(name, { schema, handler }); } };
  registerDescribeTool(stub as unknown as McpServer, new Registry(config));
  return async (resourceType: string) => {
    const tool = registrations.get("harness_describe")!;
    const schema = tool.schema.inputSchema as z.ZodRawShape | z.ZodType;
    const args = ("~standard" in schema ? schema as z.ZodType : z.object(schema)).parse({ resource_type: resourceType });
    const result = await tool.handler(args, toolHandlerContext(new AbortController().signal));
    return Buffer.byteLength(result.content[0]!.text, "utf8");
  };
}

describe("Vibe describe context budget", () => {
  it("measures the revised public payloads", async () => {
    const measure = setup();
    const sizes = {
      vibe_app_config: await measure("vibe_app_config"),
      vibe_deployment: await measure("vibe_deployment"),
    };
    if (process.env.VIBE_MEASURE_DESCRIBE === "1") process.stdout.write(`${JSON.stringify(sizes)}\n`);
    expect(sizes).toEqual({ vibe_app_config: 2192, vibe_deployment: 4935 });
  });
});
