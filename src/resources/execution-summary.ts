import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import type { Config } from "../config.js";
import { createLogger } from "../utils/logger.js";
import { hasRequiredDiscoveryScope } from "./scope-check.js";

const log = createLogger("resource:execution-summary");

export function registerExecutionSummaryResource(server: McpServer, registry: Registry, client: HarnessClient, config: Config): void {
  server.registerResource(
    "execution-summary",
    "executions:///recent",
    {
      title: "Recent Executions",
      description: "Recent pipeline execution summaries (last 10).",
      mimeType: "application/json",
    },
    async (uri) => {
      let executionDef: ReturnType<Registry["getResource"]>;
      try {
        executionDef = registry.getResource("execution");
      } catch (err) {
        log.debug("Skipping execution summary: resource unavailable", {
          error: String(err),
        });
        return {
          contents: [{
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ items: [], total: 0, skipped: "resource unavailable" }, null, 2),
          }],
        };
      }

      const effectiveOrgId = registry.orgId ?? config.HARNESS_ORG;
      const effectiveProjectId = registry.projectId ?? config.HARNESS_PROJECT;
      if (!executionDef.scopeOptional && !hasRequiredDiscoveryScope(executionDef.scope, { ...config, HARNESS_ORG: effectiveOrgId, HARNESS_PROJECT: effectiveProjectId })) {
        log.debug("Skipping execution summary: missing required scope", {
          scope: executionDef.scope,
        });
        return {
          contents: [{
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ items: [], total: 0, skipped: "missing org/project scope" }, null, 2),
          }],
        };
      }

      try {
        log.info("Fetching recent executions");

        const result = await registry.dispatch(client, "execution", "list", {
          org_id: effectiveOrgId,
          project_id: effectiveProjectId ?? "",
          size: 10,
          page: 0,
        }, { tool: "execution_summary_resource" });

        return {
          contents: [{
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          }],
        };
      } catch (err) {
        log.warn("Failed to fetch recent executions", { error: String(err) });
        return {
          contents: [{
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ error: String(err), items: [] }, null, 2),
          }],
        };
      }
    },
  );
}
