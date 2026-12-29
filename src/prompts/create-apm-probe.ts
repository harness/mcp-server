import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";

export function registerCreateApmProbePrompt(server: McpServer): void {
  server.registerPrompt(
    "create-apm-probe",
    {
      description: "Start the Harness Chaos APM probe authoring workflow",
      argsSchema: z.object({
        check: z
          .string()
          .optional()
          .describe(
            "What the probe should verify, in natural language (e.g. checkout error rate stays under 1% for five minutes)",
          ),
        projectId: z.string().optional().describe("Project identifier"),
      }),
    },
    async ({ check, projectId }) => {
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                "Create a Harness Chaos APM probe. Use the harness-chaos skill and its APM probes module.",
                "If skills are unavailable, use harness_describe for chaos_probe and confirm the chosen connector, query, and payload before create_apm.",
                ...(check ? [`Check: ${check}`] : []),
                ...(projectId ? [`Project identifier: ${projectId}`] : []),
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
}
