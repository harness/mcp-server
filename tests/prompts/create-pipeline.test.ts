import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerCreatePipelinePrompt } from "../../src/prompts/create-pipeline.js";

type CreatePipelineArgs = {
  description: string;
  projectId?: string;
  version?: "v0" | "v1";
};

type PromptResult = {
  messages: Array<{ content: { text: string } }>;
};

function setupPrompt() {
  let handler: ((args: CreatePipelineArgs) => Promise<PromptResult>) | undefined;
  const server = {
    registerPrompt: (_name: string, _definition: unknown, callback: typeof handler) => {
      handler = callback;
    },
  } as unknown as McpServer;

  registerCreatePipelinePrompt(server);
  return handler!;
}

describe("create-pipeline prompt", () => {
  it("defaults to the v0 pipeline workflow", async () => {
    const handler = setupPrompt();

    const result = await handler({ description: "Build and test an application" });
    const text = result.messages[0]!.content.text;

    expect(text).toContain("schema:///pipeline");
    expect(text).toContain('resource_type="pipeline"');
    expect(text).toContain('resource_type="runtime_input_template"');
    expect(text).not.toContain('resource_type="pipeline_v1"');
  });

  it("uses only v1 schema, creation, and runtime-input guidance when requested", async () => {
    const handler = setupPrompt();

    const result = await handler({
      description: "Build and test an application",
      projectId: "project-one",
      version: "v1",
    });
    const text = result.messages[0]!.content.text;

    expect(text).toContain('resource_type="pipeline_v1"');
    expect(text).toContain('resource_type="runtime_input_template_v1"');
    expect(text).toContain('project_id="project-one"');
    expect(text).toContain("pipeline.id");
    expect(text).not.toContain("schema:///pipeline");
    expect(text).not.toContain("BuildAndPushDockerRegistry");
    expect(text).not.toContain('resource_type="input_set"');
  });
});
