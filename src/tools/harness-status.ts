import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import type { Config } from "../config.js";
import { jsonResult, errorResult } from "../utils/response-formatter.js";
import { buildDeepLink } from "../utils/deep-links.js";
import { isUserError, isUserFixableApiError, toMcpError } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";
import { sendProgress } from "../utils/progress.js";
import { applyUrlDefaults } from "../utils/url-parser.js";
import { resolveScopeValue } from "../registry/scope-utils.js";
import { orgIdField, projectIdField } from "./input-schemas.js";
import { statusOutputSchema, compactOutputSchema } from "./output-schemas.js";
import { createAppViewContext } from "../apps/mcp-apps.js";
import type { StatusTone } from "../apps/view-types.js";

const log = createLogger("status");

interface ExecutionItem {
  pipelineIdentifier?: string;
  planExecutionId?: string;
  name?: string;
  status?: string;
  startTs?: number;
  endTs?: number;
}

const HEALTH_LABELS = { healthy: "Healthy", degraded: "Degraded", failing: "Failing" } as const;
const HEALTH_TONES: Record<keyof typeof HEALTH_LABELS, StatusTone> = { healthy: "success", degraded: "warning", failing: "danger" };

interface ListResult {
  items?: ExecutionItem[];
  total?: number;
}

function summarizeExecution(
  exec: ExecutionItem,
  baseUrl: string,
  accountId: string,
  orgId: string,
  projectId: string,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    execution_id: exec.planExecutionId,
    pipeline: exec.pipelineIdentifier,
    name: exec.name,
    status: exec.status,
    started_at: exec.startTs ? new Date(exec.startTs).toISOString() : undefined,
    ended_at: exec.endTs ? new Date(exec.endTs).toISOString() : undefined,
  };

  if (exec.planExecutionId && exec.pipelineIdentifier) {
    try {
      summary.openInHarness = buildDeepLink(baseUrl, accountId,
        "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/pipelines/{pipelineIdentifier}/deployments/{planExecutionId}/pipeline",
        {
          orgIdentifier: orgId,
          projectIdentifier: projectId,
          pipelineIdentifier: exec.pipelineIdentifier,
          planExecutionId: exec.planExecutionId,
        },
      );
    } catch {
      // non-critical
    }
  }

  return summary;
}

export function registerStatusTool(
  server: McpServer,
  registry: Registry,
  client: HarnessClient,
  config: Config,
): void {
  const appView = createAppViewContext(server, registry.mcpAppsEnabled);
  server.registerTool(
    "harness_status",
    {
      description: "Get a live project health overview: recent failed executions, currently running executions, and recent deployment activity. You can pass a Harness URL to auto-extract org and project. Ideal first question: 'what's happening in my project right now?'",
      inputSchema: z.object({
              org_id: orgIdField(registry.orgId, registry.compactSchemas),
              project_id: projectIdField(registry.projectId, registry.compactSchemas),
              url: z.string().optional().describe("A Harness UI URL — org and project are extracted automatically"),
              limit: z.number().default(5).optional().describe("Max items per section (default 5, max 20)"),
            }),
      outputSchema: compactOutputSchema(statusOutputSchema, registry.compactSchemas),
      ...appView.toolMeta,
      annotations: {
        title: "Project Health Status",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      try {
        const signal = ctx.mcpReq.signal;
        const merged = applyUrlDefaults(args as Record<string, unknown>, args.url);
        const orgId = resolveScopeValue(merged.org_id, registry.orgId ?? config.HARNESS_ORG);
        const projectId = resolveScopeValue(merged.project_id, registry.projectId ?? config.HARNESS_PROJECT);
        const limit = Math.min(args.limit ?? 5, 20);

        if (!orgId) {
          return errorResult("org_id is required. Pass org_id or set HARNESS_ORG.");
        }
        if (!projectId) {
          return errorResult("project_id is required. Pass project_id or set HARNESS_PROJECT.");
        }

        const baseInput: Record<string, unknown> = {
          org_id: orgId,
          project_id: projectId,
          size: limit,
          page: 0,
        };

        log.info("Fetching project status", { orgId, projectId, limit });
        await sendProgress(ctx, 0, 2, "Fetching failed, running, and recent executions...");

        // 3 parallel dispatches: failed, running, recent activity
        const [failedResult, runningResult, recentResult] = await Promise.allSettled([
          registry.dispatch(client, "execution", "list", {
            ...baseInput,
            status: "Failed",
          }, { tool: "harness_status" }, signal),
          registry.dispatch(client, "execution", "list", {
            ...baseInput,
            status: "Running",
          }, { tool: "harness_status" }, signal),
          registry.dispatch(client, "execution", "list", {
            ...baseInput,
            size: Math.min(limit * 2, 20),
          }, { tool: "harness_status" }, signal),
        ]);

        // Extract results with graceful degradation
        const failed = failedResult.status === "fulfilled"
          ? (failedResult.value as ListResult)
          : null;
        const running = runningResult.status === "fulfilled"
          ? (runningResult.value as ListResult)
          : null;
        const recent = recentResult.status === "fulfilled"
          ? (recentResult.value as ListResult)
          : null;

        if (failedResult.status === "rejected") {
          log.warn("Failed to fetch failed executions", { error: String(failedResult.reason) });
        }
        if (runningResult.status === "rejected") {
          log.warn("Failed to fetch running executions", { error: String(runningResult.reason) });
        }
        if (recentResult.status === "rejected") {
          log.warn("Failed to fetch recent executions", { error: String(recentResult.reason) });
        }

        await sendProgress(ctx, 1, 2, "Building status summary...");

        const accountId = registry.getAccountId();
        const failedItems = (failed?.items ?? []).map((e) =>
          summarizeExecution(e, config.HARNESS_BASE_URL, accountId, orgId, projectId),
        );
        const runningItems = (running?.items ?? []).map((e) =>
          summarizeExecution(e, config.HARNESS_BASE_URL, accountId, orgId, projectId),
        );
        const recentItems = (recent?.items ?? []).map((e) =>
          summarizeExecution(e, config.HARNESS_BASE_URL, accountId, orgId, projectId),
        );

        // Compute health
        const totalFailed = failed?.total ?? failedItems.length;
        const totalRunning = running?.total ?? runningItems.length;
        const totalRecent = recent?.total ?? recentItems.length;

        let health: "healthy" | "degraded" | "failing";
        if (totalFailed === 0) {
          health = "healthy";
        } else if (totalRecent > 0 && totalFailed < totalRecent) {
          health = "degraded";
        } else {
          health = "failing";
        }

        // Build project-level deployments deep link
        let deploymentsLink: string | undefined;
        try {
          deploymentsLink = buildDeepLink(
            config.HARNESS_BASE_URL,
            accountId,
            "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/deployments",
            { orgIdentifier: orgId, projectIdentifier: projectId },
          );
        } catch {
          // non-critical
        }

        // Collect errors from rejected promises
        const errors: Record<string, string> = {};
        if (failedResult.status === "rejected") errors.failed = String(failedResult.reason);
        if (runningResult.status === "rejected") errors.running = String(runningResult.reason);
        if (recentResult.status === "rejected") errors.recent = String(recentResult.reason);

        await sendProgress(ctx, 2, 2, "Status complete");

        const status: Record<string, unknown> = {
          project: {
            org: orgId,
            project: projectId,
            url: deploymentsLink,
          },
          failed_executions: failedItems,
          running_executions: runningItems,
          recent_activity: recentItems,
          summary: {
            total_failed: totalFailed,
            total_running: totalRunning,
            total_recent: totalRecent,
            health,
          },
          openInHarness: deploymentsLink,
        };

        if (Object.keys(errors).length > 0) {
          status._errors = errors;
        }

        return appView.attach(jsonResult(status), () => ({
          kind: "result",
          title: "Project health",
          subtitle: `${orgId} / ${projectId} · ${totalFailed} failed · ${totalRunning} running`,
          status: { label: HEALTH_LABELS[health], tone: HEALTH_TONES[health] },
          ...(deploymentsLink ? { open_in_harness: deploymentsLink } : {}),
          refresh: { tool: "harness_status", arguments: args as Record<string, unknown> },
        }), ctx);
      } catch (err) {
        if (isUserError(err)) return errorResult(err.message);
        if (isUserFixableApiError(err)) return errorResult(err.message);
        throw toMcpError(err);
      }
    },
  );
}
