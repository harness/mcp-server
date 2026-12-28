import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  DEPRECATED_RESOURCE_TYPE_ALIASES,
  PREFERRED_RESOURCE_TYPE_NAMES,
  TOOLSET_ALIASES,
  TOOLSET_GROUP_ALIASES,
  type Registry,
} from "../registry/index.js";
import type { InputExpansionRule } from "../registry/types.js";
import { jsonResult } from "../utils/response-formatter.js";
import { getExamplesForResource } from "../data/examples/index.js";
import { resolveEffectiveCodeSpec } from "../code-engine/auto-spec.js";
import { CODEC_CAPABILITIES } from "../code-engine/capabilities.js";
import { describeOutputSchema, compactOutputSchema } from "./output-schemas.js";
import { describeScopeHint, resourceTypeSchema } from "./input-schemas.js";

export function registerDescribeTool(server: McpServer, registry: Registry): void {
  const allTypes = registry.getAllResourceTypes() as [string, ...string[]];
  const enabledToolsetNames = new Set(registry.getAllToolsets().map((t) => t.name));
  const allToolsets = Array.from(
    new Set([
      ...enabledToolsetNames,
      ...Object.entries(TOOLSET_ALIASES)
        .filter(([, target]) => enabledToolsetNames.has(target))
        .map(([alias]) => alias),
      ...Object.entries(TOOLSET_GROUP_ALIASES)
        .filter(([, targets]) => targets.some((t) => enabledToolsetNames.has(t)))
        .map(([alias]) => alias),
    ]),
  ) as [string, ...string[]];

  server.registerTool(
    "harness_describe",
    {
      description: "Describe available Harness resource types, their supported operations, and fields. No API call — returns local metadata only. Use this to discover what resource_types you can use with other harness_ tools. Pass operation to return only types that support list, get, create, update, delete, or execute.",
      inputSchema: z.object({
              resource_type: resourceTypeSchema(allTypes, registry.compactSchemas).optional().describe("Get details for a specific resource type"),
              operation: z.enum(["list", "get", "create", "update", "delete", "execute"]).optional().describe("Return only resource types that support this operation. execute includes each type's action names. Combine with search_term or toolset. Omit for the full catalog."),
              toolset: (registry.compactSchemas ? z.string() : z.enum(allToolsets)).optional().describe("Filter to a specific toolset"),
              search_term: z.string().optional().describe("Search for resource types by keyword (matches type name, display name, toolset, description)"),
            }),
      outputSchema: compactOutputSchema(describeOutputSchema, registry.compactSchemas),
      annotations: {
        title: "Describe Harness Resources",
        readOnlyHint: true,
        destructiveHint: false,
        // Local registry metadata only — no external API call
        openWorldHint: false,
      },
    },
    async (args) => {
      if (args.resource_type) {
        try {
          const def = registry.getResource(args.resource_type);
          const resourceScopes = registry.getSupportedScopes(args.resource_type);
          const supportedScopes = resourceScopes.length > 1 ? resourceScopes : undefined;
          const preferredName = PREFERRED_RESOURCE_TYPE_NAMES[def.resourceType];
          const requestedNorm = args.resource_type.trim().toLowerCase().replace(/[\s-]+/g, "_");
          const deprecatedV3Target = DEPRECATED_RESOURCE_TYPE_ALIASES[requestedNorm];
          return jsonResult({
            resource_type: def.resourceType,
            ...(preferredName
              ? {
                  preferred_alias: preferredName,
                  deprecation_note:
                    requestedNorm === def.resourceType
                      ? `Module-prefixed resource_type '${def.resourceType}' is deprecated and will become an alias in v4.0.0; prefer '${preferredName}' (supported now).`
                      : undefined,
                }
              : {}),
            ...(deprecatedV3Target
              ? {
                  deprecated_alias: requestedNorm,
                  deprecation_note: `Resource type '${requestedNorm}' is deprecated and will be removed in v4.0.0; use '${deprecatedV3Target}' instead.`,
                }
              : {}),
            displayName: def.displayName,
            description: def.description,
            toolset: def.toolset,
            scope: def.scope,
            supportedScopes,
            scopeHint: supportedScopes && supportedScopes.length > 1
              ? describeScopeHint({
                  scopeOptional: def.scopeOptional,
                  hasOrgDefault: Boolean(registry.orgId?.trim()),
                  hasProjectDefault: Boolean(registry.projectId?.trim()),
                })
              : undefined,
            identifierFields: def.identifierFields,
            listFilterFields: def.listFilterFields,
            operations: Object.entries(def.operations).map(([op, spec]) => ({
              operation: op,
              method: spec.method,
              description: spec.description,
              paramsSchema: spec.paramsSchema ?? undefined,
              bodySchema: spec.bodySchema ?? undefined,
            })),
            executeActions: def.executeActions
              ? Object.entries(def.executeActions).map(([action, spec]) => ({
                  action,
                  method: spec.method,
                  description: spec.actionDescription,
                  paramsSchema: spec.paramsSchema ?? undefined,
                  bodySchema: spec.bodySchema ?? undefined,
                  ...(spec.inputExpansions?.length
                    ? { inputShorthands: buildShorthands(spec.inputExpansions) }
                    : {}),
                }))
              : undefined,
            diagnosticHint: def.diagnosticHint ?? undefined,
            relatedResources: def.relatedResources ?? undefined,
            executeHint: def.executeHint ?? undefined,
            // Only resources that opt in declare this; consumed by the chat approval card.
            ...(def.reviewCard ? { reviewCard: def.reviewCard } : {}),
            ...(() => {
              if (!def.operations.get) return {};
              const effCode = resolveEffectiveCodeSpec(def);
              return {
                codeEditing: {
                  format: effCode.format,
                  supportsInspect: true,
                  supportsPatch: Boolean(
                    def.operations.update &&
                    def.operations.update.supportsCodePatch !== false &&
                    CODEC_CAPABILITIES[effCode.format].supportsWrite
                  ),
                  ...(effCode.collections?.length
                    ? { collections: effCode.collections.map((c) => ({ segment: c.segment, path: c.path, keyFields: c.keyFields })) }
                    : {}),
                  ...(effCode.dynamicExpressions?.length ? { dynamicExpressions: effCode.dynamicExpressions } : {}),
                  ...(effCode.treeGrammar ? { hierarchicalSelectors: true } : {}),
                },
              };
            })(),
            ...(() => {
              const examples = getExamplesForResource(def.resourceType);
              return examples.length > 0
                ? {
                    examples_available: examples.map((e) => ({ name: e.name, description: e.description })),
                    examples_hint: `Use harness_schema(resource_type='${def.resourceType}', example='<name>') to fetch full YAML.`,
                  }
                : {};
            })(),
          });
        } catch (err) {
          // Resource type not found — return the compact summary with an error hint
          const summary = registry.describeSummary();
          return jsonResult({
            error: err instanceof Error ? err.message : String(err),
            ...summary,
          });
        }
      }

      if (args.operation) {
        return jsonResult(registry.describeByOperation({
          operation: args.operation,
          toolset: args.toolset,
          searchTerm: args.search_term,
        }));
      }

      // Search by keyword
      if (args.search_term) {
        const results = registry.searchResources(args.search_term);
        return jsonResult({
          search_term: args.search_term,
          total_results: results.length,
          resource_types: results,
          hint: results.length > 0
            ? "Call harness_describe with resource_type='<type>' for full details on a specific match."
            : "No matches found. Try a broader term, or call harness_describe with no arguments to see all resource types.",
        });
      }

      // Filter by toolset if specified
      if (args.toolset) {
        return jsonResult(registry.describeToolset(args.toolset, registry.compactSchemas));
      }

      // No-args: return compact summary (~30 tokens per resource type)
      return jsonResult(registry.describeSummary());
    },
  );
}

/** Generate human-readable shorthand descriptions from expansion rules. */
function buildShorthands(rules: InputExpansionRule[]): Array<{ shorthand: string; expands_to: string }> {
  return rules.map((rule) => ({
    shorthand: rule.triggerKey,
    expands_to: summarizeExpansion(rule.expand),
  }));
}

/** Flatten an expand template into a readable dot-path summary. */
function summarizeExpansion(obj: Record<string, unknown>, prefix = ""): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value === "$value") {
      parts.push(path);
    } else if (typeof value === "string") {
      parts.push(`${path}=${value}`);
    } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      parts.push(summarizeExpansion(value as Record<string, unknown>, path));
    }
  }
  return parts.join(", ");
}
