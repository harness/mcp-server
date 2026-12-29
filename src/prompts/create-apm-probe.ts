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
                "Create a Harness Chaos APM probe. Use harness_describe with resource_type=chaos_probe and operation=execute for the action schemas.",
                "Find observability connectors using harness_list with resource_type=connector and filters.include_all_connectors_available_at_scope=true. Show the available connectors and let the user choose one.",
                "Use harness_execute with resource_type=chaos_probe and action=recommend_apm for a natural-language check, or action=list_apm_queries to browse. Let the user choose a query, or use their exact vendor expression if supplied.",
                "Preview the create_apm payload, including the chosen connector, query, probe name, and comparator choice. Wait for explicit user approval before invoking create_apm. Report the returned probe ID and comparator.",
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
