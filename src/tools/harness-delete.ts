import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import { resolveOperationRisk } from "../registry/types.js";
import type { Config } from "../config.js";
import { jsonResult, errorResult } from "../utils/response-formatter.js";
import { isUserError, isUserFixableApiError, toMcpError } from "../utils/errors.js";
import { confirmationArgsHash, confirmViaElicitation, describeElicitationFailure, describeBlockedAudit, isConfirmationPrompt } from "../utils/elicitation.js";
import { resolveConfirmNoteAsync, withConfirmNote } from "../utils/confirm-note.js";
import { applyUrlDefaults } from "../utils/url-parser.js";
import { coerceRecord, asString } from "../utils/type-guards.js";
import { orgIdField, projectIdField, resourceScopeField, resourceTypeSchema } from "./input-schemas.js";
import { fieldCopy } from "./field-copy.js";
import { deleteOutputSchema, compactOutputSchema } from "./output-schemas.js";
import { canonicalizeResourceTypes } from "../utils/canonical-resource-type.js";

function deleteScopeSuffix(input: Record<string, unknown>, config: Config, scopeOptional: boolean): string {
  const environment = asString(input.environment_id);
  if (!environment) return "";
  const requestedScope = asString(input.resource_scope);
  if (requestedScope === "account") {
    return ` in account scope, environment ${JSON.stringify(environment)}`;
  }
  const parts = [`environment ${JSON.stringify(environment)}`];
  const useConfigDefaults = !scopeOptional || requestedScope !== undefined;
  const project = requestedScope === "org"
    ? undefined
    : asString(input.project_id) ?? (useConfigDefaults ? config.HARNESS_PROJECT : undefined);
  const org = asString(input.org_id) ?? (useConfigDefaults ? config.HARNESS_ORG : undefined);
  if (project) parts.unshift(`project ${JSON.stringify(project)}`);
  if (org) parts.unshift(`org ${JSON.stringify(org)}`);
  return ` in ${parts.join(", ")}`;
}

export function registerDeleteTool(server: McpServer, registry: Registry, client: HarnessClient, config: Config): void {
  const deletableTypes = registry.getTypesForOperation("delete");

  server.registerTool(
    "harness_delete",
    {
      description: "Delete a Harness resource. You can pass a Harness URL to auto-extract identifiers. This is destructive and cannot be undone.",
      inputSchema: z.object({
              resource_type: resourceTypeSchema(deletableTypes, registry.compactSchemas).describe("The type of resource to delete"),
              resource_id: z.string().optional().describe("The identifier of the resource to delete. Optional when url contains the resource ID."),
              url: z.string().optional().describe("A Harness UI URL — org, project, resource type, ID, and supported resource_scope are extracted automatically"),
              resource_scope: resourceScopeField(registry.compactSchemas),
              org_id: orgIdField(registry.orgId, registry.compactSchemas),
              project_id: projectIdField(registry.projectId, registry.compactSchemas),
              environment_id: z.string().optional().describe(registry.compactSchemas ? "Env ID." : "Environment identifier required by environment-scoped resources such as FME SDK API keys."),
              confirm: z.boolean().optional().describe(fieldCopy("confirm.delete", registry.schemaProfile)),
              params: z.record(z.string(), z.unknown()).optional().describe("Additional identifiers for nested resources (e.g. pipeline_id for triggers/input sets, environment_id for infrastructure)."),
            }),
      outputSchema: compactOutputSchema(deleteOutputSchema, registry.compactSchemas),
      annotations: {
        title: "Delete Harness Resource",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (rawArgs, ctx) => {
      const args = canonicalizeResourceTypes(registry, rawArgs);
      try {
        // Validate resource_type and operation before asking user to confirm
        const def = registry.getResource(args.resource_type);
        if (!def.operations.delete) {
          return errorResult(`Resource "${args.resource_type}" does not support "delete". Supported: ${Object.keys(def.operations).join(", ")}`);
        }

        const { params, confirm: _confirm, ...rest } = args;
        const coercedParams = coerceRecord(params);
        // Merge params in before URL defaults so explicit identifiers (e.g. FME's
        // workspace_id, passed via params) are visible to applyUrlDefaults's
        // legacy-vs-URL-scope precedence check, not just top-level named args.
        const argsForUrlDefaults = coercedParams ? { ...rest, ...coercedParams } : rest;
        const input = applyUrlDefaults(argsForUrlDefaults as Record<string, unknown>, args.url, { includeResourceScope: true });
        if (coercedParams) Object.assign(input, coercedParams);
        const identFields = def.identifierFields;
        const primaryField = identFields.length > 1
          ? identFields[identFields.length - 1]!
          : identFields[0];
        const fromResourceId = asString(input.resource_id);
        const fromPrimaryField = primaryField ? asString(input[primaryField]) : undefined;
        if (fromResourceId && fromPrimaryField && fromResourceId !== fromPrimaryField) {
          return errorResult(
            `Conflicting identifiers: resource_id/url gives "${fromResourceId}" but params.${primaryField} gives "${fromPrimaryField}". Provide one or ensure they match.`,
          );
        }
        const resolvedResourceId = fromResourceId ?? fromPrimaryField;
        if (!resolvedResourceId) {
          return errorResult("resource_id is required for harness_delete unless url contains the resource ID or params includes the resource-specific ID field.");
        }
        // Populate the primary identifier on the input map BEFORE any
        // pre-dispatch audit emission so pathBuilder-backed deletes (e.g.
        // template.delete reading input.template_id) resolve a stable
        // http_path on blocked-attempt audit rows instead of throwing or
        // recording a path with empty placeholders.
        if (primaryField) {
          input[primaryField] = resolvedResourceId;
        }

        // Fail fast on HARNESS_READ_ONLY before elicitation — see
        // harness_create.ts for the rationale. Mirrors registry.dispatch().
        if (config.HARNESS_READ_ONLY) {
          const reason = `Read-only mode is enabled (HARNESS_READ_ONLY=true). "delete" operations are not allowed.`;
          registry.auditBlockedAttempt(
            args.resource_type,
            "delete",
            input,
            { tool: "harness_delete", confirmation: "blocked", resource_id: resolvedResourceId },
            reason,
          );
          return errorResult(reason);
        }
        def.operations.delete.validateInput?.(input);
        const risk = resolveOperationRisk(def.operations.delete.operationPolicy, input);
        const deleteNote = await resolveConfirmNoteAsync(def.operations.delete, input, { client, registry, accountId: registry.getAccountId() });
        // Same layout as create/update/execute: the note is the line under the title. It replaces the
        // generic warning because it already says what the delete does (e.g. archives, not erases).
        const deleteTitle = `Delete ${args.resource_type} "${resolvedResourceId}"${deleteScopeSuffix(input, config, def.scopeOptional === true)}?`;
        const elicit = await confirmViaElicitation({
          server,
          ctx,
          toolName: "harness_delete",
          message: deleteNote
            ? withConfirmNote(deleteTitle, deleteNote)
            : `${deleteTitle}\n\nThis is destructive and cannot be undone.`,
          risk,
          autoApproveRisk: config.HARNESS_AUTO_APPROVE_RISK,
          callerConfirmed: args.confirm === true,
          argsHash: confirmationArgsHash(rawArgs),
        });
        if (isConfirmationPrompt(elicit)) return elicit.needsInput;
        if (!elicit.proceed) {
          registry.auditBlockedAttempt(
            args.resource_type,
            "delete",
            input,
            { tool: "harness_delete", confirmation: elicit.method, resource_id: resolvedResourceId },
            describeBlockedAudit(elicit),
          );
          return errorResult(describeElicitationFailure(elicit));
        }

        const result = await registry.dispatch(client, args.resource_type, "delete", input, { tool: "harness_delete", confirmation: elicit.method, resource_id: resolvedResourceId });

        const payload: Record<string, unknown> = {
          deleted: true,
          resource_type: args.resource_type,
          resource_id: resolvedResourceId,
        };
        const versionLabel = asString(input.version_label);
        if (versionLabel) payload.version_label = versionLabel;
        if (typeof result === "object" && result !== null && !Array.isArray(result) && Object.keys(result).length > 0) {
          payload.details = result;
        }
        return jsonResult(payload);
      } catch (err) {
        if (isUserError(err)) return errorResult(err.message);
        if (isUserFixableApiError(err)) return errorResult(err.message);
        throw toMcpError(err);
      }
    },
  );
}
