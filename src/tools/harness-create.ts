import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import type { Config } from "../config.js";
import { jsonResult, errorResult } from "../utils/response-formatter.js";
import { isUserError, isUserFixableApiError, toMcpError } from "../utils/errors.js";
import { confirmationArgsHash, confirmViaElicitation, describeElicitationFailure, describeBlockedAudit, isConfirmationPrompt } from "../utils/elicitation.js";
import { resolveConfirmNoteAsync, withConfirmNoteFirst } from "../utils/confirm-note.js";
import { applyUrlDefaults } from "../utils/url-parser.js";
import { coerceRecord } from "../utils/type-guards.js";
import { formatBodyPreview } from "../utils/body-preview.js";
import { orgIdField, projectIdField, resourceScopeField, resourceTypeSchema } from "./input-schemas.js";
import { fieldCopy } from "./field-copy.js";
import { createOutputSchema, compactOutputSchema } from "./output-schemas.js";
import { canonicalizeResourceTypes } from "../utils/canonical-resource-type.js";
import { resolveOperationRisk } from "../registry/types.js";

export function registerCreateTool(server: McpServer, registry: Registry, client: HarnessClient, config: Config): void {
  const creatableTypes = registry.getTypesForOperation("create");

  server.registerTool(
    "harness_create",
    {
      description: "Create a Harness resource. For pipelines/input sets: pass body as a YAML string directly (recommended for complex definitions), or use body.yamlPipeline (YAML string), or body.pipeline (JSON object). For remote pipelines, pass git details in params: external Git (store_type='REMOTE', connector_ref, repo_name, branch, file_path) or Harness Code (store_type='REMOTE', is_harness_code_repo=true, repo_name, branch, file_path). For others: call harness_describe for the body format.",
      inputSchema: z.object({
              resource_type: resourceTypeSchema(creatableTypes, registry.compactSchemas).describe("The type of resource to create"),
              body: z.union([
                z.record(z.string(), z.unknown()),
                z.string(),
              ]).describe("The resource definition body. For pipelines: pass a YAML string directly, or an object with yamlPipeline (YAML string) or pipeline (JSON object). For other resources: pass a JSON object"),
              url: z.string().optional().describe("A Harness UI URL — org, project, and supported resource_scope are extracted automatically"),
              resource_scope: resourceScopeField(registry.compactSchemas),
              org_id: orgIdField(registry.orgId, registry.compactSchemas),
              project_id: projectIdField(registry.projectId, registry.compactSchemas),
              environment_id: z.string().optional().describe(registry.compactSchemas ? "Env ID." : "Environment identifier required by environment-scoped resources such as FME SDK API keys."),
              confirm: z.boolean().optional().describe(fieldCopy("confirm.create", registry.schemaProfile)),
              params: z.record(z.string(), z.unknown()).optional().describe(fieldCopy("create.params", registry.schemaProfile)),
            }),
      outputSchema: compactOutputSchema(createOutputSchema, registry.compactSchemas),
      annotations: {
        title: "Create Harness Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (rawArgs, ctx) => {
      const args = canonicalizeResourceTypes(registry, rawArgs);
      try {
        const { params, body, confirm: _confirm, ...rest } = args;
        const coercedBody = typeof body === "string" ? (coerceRecord(body) ?? body) : body;
        const coercedParams = coerceRecord(params);
        // Merge params in before URL defaults so explicit identifiers (e.g. FME's
        // workspace_id, passed via params) are visible to applyUrlDefaults's
        // legacy-vs-URL-scope precedence check, not just top-level named args.
        const argsForUrlDefaults = { ...rest, ...coercedParams, body: coercedBody };
        const input = applyUrlDefaults(argsForUrlDefaults as Record<string, unknown>, args.url, { includeResourceScope: true });
        if (coercedParams) Object.assign(input, coercedParams);

        // Validate resource_type and operation before asking user to confirm
        const def = registry.getResource(args.resource_type);
        if (!def.operations.create) {
          return errorResult(`Resource "${args.resource_type}" does not support "create". Supported: ${Object.keys(def.operations).join(", ")}`);
        }

        // Fail fast on HARNESS_READ_ONLY before elicitation. The registry
        // re-checks at dispatch time and is the source of truth, but we
        // mirror the gate here so users aren't asked to approve a write
        // that can never run, AND so the rejection is captured as a
        // pre-dispatch "blocked" audit row. `create` is never in
        // READ_OPERATIONS, so any read-only deployment blocks.
        if (config.HARNESS_READ_ONLY) {
          const reason = `Read-only mode is enabled (HARNESS_READ_ONLY=true). "create" operations are not allowed.`;
          registry.auditBlockedAttempt(
            args.resource_type,
            "create",
            input,
            { tool: "harness_create", confirmation: "blocked" },
            reason,
          );
          return errorResult(reason);
        }
        def.operations.create.validateInput?.(input);
        const risk = resolveOperationRisk(def.operations.create.operationPolicy, input);
        const bodyPreview = formatBodyPreview(args.body);
        const elicit = await confirmViaElicitation({
          server,
          ctx,
          toolName: "harness_create",
          message: withConfirmNoteFirst(`Create ${args.resource_type}?`, bodyPreview, await resolveConfirmNoteAsync(def.operations.create, input, { client, registry, accountId: registry.getAccountId() })),
          risk,
          autoApproveRisk: config.HARNESS_AUTO_APPROVE_RISK,
          callerConfirmed: args.confirm === true,
          argsHash: confirmationArgsHash(rawArgs),
        });
        if (isConfirmationPrompt(elicit)) return elicit.needsInput;
        if (!elicit.proceed) {
          registry.auditBlockedAttempt(
            args.resource_type,
            "create",
            input,
            { tool: "harness_create", confirmation: elicit.method },
            describeBlockedAudit(elicit),
          );
          return errorResult(describeElicitationFailure(elicit));
        }

        const result = await registry.dispatch(client, args.resource_type, "create", input, { tool: "harness_create", confirmation: elicit.method });
        return jsonResult(result);
      } catch (err) {
        if (isUserError(err)) return errorResult(err.message);
        if (isUserFixableApiError(err)) return errorResult(err.message);
        throw toMcpError(err);
      }
    },
  );
}
