import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";

export function registerCreateApmProbePrompt(server: McpServer): void {
  server.registerPrompt(
    "create-apm-probe",
    {
      description:
        "Create a Chaos APM probe from a Harness observability connector: pick the connector, recommend or list queries, then create the probe",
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
      const projectFilter = projectId ? ` and project_id="${projectId}"` : "";
      const checkLine = check
        ? `The user wants to verify: "${check}". Use that as recommend_apm prompt after they pick a connector.`
        : "Ask the user what the probe should verify (the recommend_apm prompt) after they pick a connector.";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Create a Harness Chaos APM probe from a managed observability connector.

${checkLine}

Follow this order. Pause and wait for an explicit user pick after every step. Do not invent queries or connector IDs.

1. **Pick a connector.** harness_list resource_type="connector"${projectFilter} with include_all_connectors_available_at_scope=true and type in Prometheus, Dynatrace, AppDynamics, SignalFX, NewRelic, Datadog, Splunk (or category=MONITORING). Show name, identifier, type, and scope. Ask the user to pick ONE. Scoped connector_ref is account.{id}, org.{id}, or the project-level identifier. GCP Cloud Monitoring has no connector — collect gcp.service_account_key_ref (and optional project_id) instead. If they only have a Prometheus URL, stop and use promProbe via harness_create chaos_probe instead.

2. **Choose a query.** Ask whether they want (a) recommendations, (b) the connector's query catalogue, or (c) to supply the query themselves.
   - (a) harness_execute resource_type="chaos_probe" action="recommend_apm"${projectFilter} with connector_ref (or gcp) and prompt. Show rank, expression, reason, direction (plus aggregation / result_field / application_name when present). Ask them to pick ONE recommendation.
   - (b) harness_execute resource_type="chaos_probe" action="list_apm_queries"${projectFilter} with connector_ref. Show id, name, expression. If truncated is true, continue with offset=nextOffset until all pages are read. Ask them to pick ONE query.
   - (c) Use their query string. For AppDynamics also collect application_name; for New Relic / Splunk Enterprise collect result_field; for Dynatrace optional aggregation (mean|max|min|last).

3. **Identity.** Ask for name (slug [a-z0-9-]+). Optional: description, tags, infrastructure_type (default Kubernetes), comparator (omit to let the server compute it), direction (send the recommendation's direction).

4. **Create.** Preview connector_ref, query, name, and vendor fields. After explicit confirmation, harness_execute resource_type="chaos_probe" action="create_apm"${projectFilter} with those fields. Do not call harness_create for this path.

If the user asks to calculate a comparator for an existing connector-backed APM probe, use harness_execute resource_type="chaos_probe" action="recommend_apm_comparator"${projectFilter} with body.probeId and optional body.lookback (e.g. "1h"). Show the threshold and reasoning or explain why <+input> was returned. This is read-only; do not recreate or change the probe.

A 405 means APM recommendations are disabled for the account — tell the user rather than retrying.`,
            },
          },
        ],
      };
    },
  );
}
