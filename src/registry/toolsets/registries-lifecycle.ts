import type { ToolsetDefinition, BodySchema, FilterFieldSpec } from "../types.js";
import { passthrough, harV3ListExtract } from "../extractors.js";
import { V3_SCOPE_PARAMS, V3_PACKAGE_TYPES, V3_SORT_DESC, V3_PACKAGE_TYPES_DESC } from "./registries-v3.js";
import {
  LIFECYCLE_ACTIONS, lifecycleRuleBody, lifecycleRuleCreateSchema, lifecycleRuleUpdateSchema,
  updatePreflight, enablePreflight, disablePreflight,
} from "./registries-lifecycle-writes.js";

const LIFECYCLE_SCOPES = ["account", "org", "project"] as const;
const LIFECYCLE_EXECUTION_STATUSES = ["PENDING", "INPROGRESS", "SUCCESS", "FAILED"];

const lifecycleScopeFilter: FilterFieldSpec = {
  name: "scope",
  description: "none = current scope only (default), ancestors = plus parent scopes, descendants = plus child scopes",
  enum: ["none", "ancestors", "descendants"],
};
const packageTypesFilter: FilterFieldSpec = { name: "package_types", description: V3_PACKAGE_TYPES_DESC, enum: V3_PACKAGE_TYPES };
const registryIdsFilter: FilterFieldSpec = { name: "registry_ids", description: "Comma-separated registry UUIDs" };

const compactLifecycleRule = (item: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (item.id != null) { out.rule_id = item.id; out.id = item.id; }
  for (const key of [
    "name", "action", "enabled", "packageType", "applyTo", "criteria", "schedule",
    "lastRunAt", "nextRunAt", "hasLocalAssignment", "orgIdentifier", "projectIdentifier", "updatedAt",
  ]) {
    if (item[key] != null) out[key] = item[key];
  }
  return out;
};

const compactLifecycleExecution = (item: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (item.id != null) { out.execution_id = item.id; out.id = item.id; }
  for (const key of [
    "policyId", "policyName", "status", "triggerType", "message", "startedAt", "completedAt", "createdAt",
    "registriesAffected", "packagesAffected", "versionsDeleted", "storageReclaimed", "protected",
    "orgIdentifier", "projectIdentifier",
  ]) {
    if (item[key] != null) out[key] = item[key];
  }
  return out;
};

const dryRunBodySchema: BodySchema = {
  description: "Lifecycle rule to dry-run. Pass rule_id instead of a body if you prefer.",
  fields: [
    { name: "policyId", type: "string", required: true, description: "Lifecycle rule ID (rule_id from lifecycle_rule)" },
  ],
};

const dryRunBody = (input: Record<string, unknown>): Record<string, unknown> => {
  const body = input.body as Record<string, unknown> | undefined;
  const policyId = input.rule_id ?? body?.policyId ?? body?.rule_id;
  if (policyId === undefined || policyId === null || policyId === "") {
    throw new Error("dry_run needs rule_id (the lifecycle rule ID from lifecycle_rule list).");
  }
  if (typeof policyId !== "string" || policyId.trim() === "") {
    throw new Error(`dry_run rule_id must be a non-empty string, got ${typeof policyId}.`);
  }
  return { policyId: policyId.trim() };
};

const enabledPatch = (enabled: boolean) => (): Record<string, unknown> => ({ enabled });
const NO_BODY: BodySchema = { description: "No body. Pass resource_id = rule_id.", fields: [] };

/**
 * Artifact Registry lifecycle (retention / cleanup) toolset.
 *
 * Lifecycle rules have no v1 equivalent, so like `registries-firewall` this is
 * default-enabled rather than gated behind the `registries-v3` opt-in.
 * Rules, executions and stats exist at account, org and project scope.
 *
 * Rule writes go through the checks in `./registries-lifecycle-writes.js`, which keep an agent from
 * scheduling deletions without a dry run. Update is the partial PATCH; the full-replace PUT is not
 * exposed because omitted fields (criteria, schedule, filterConfig) would be cleared. Execution revert
 * is not exposed.
 */
export const registriesLifecycleToolset: ToolsetDefinition = {
  name: "registries-lifecycle",
  displayName: "Artifact Registry Lifecycle",
  description:
    "Harness Artifact Registry lifecycle (retention/cleanup) rules, executions, execution items and stats, " +
    "a dry run that reports which versions a rule would delete without deleting anything, and rule " +
    "create/update/enable/disable/delete.",
  optIn: false,
  resources: [
    {
      resourceType: "lifecycle_rule",
      displayName: "Lifecycle Rule",
      description:
        "Artifact Registry retention rule: DELETE (cleanup) or PROTECT, its criteria (KEEP_LAST_N / AGE_BASED / UNUSED_FOR), " +
        "target registries, package filters and schedule. A DELETE rule deletes only when enabled and scheduled. " +
        "Actions: dry_run previews what a rule would delete, enable / disable turn it on or off, stats gives scope totals.",
      toolset: "registries-lifecycle",
      scope: "project",
      supportedScopes: LIFECYCLE_SCOPES,
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["rule_id"],
      compactItem: compactLifecycleRule,
      searchAliases: ["retention policy", "cleanup policy", "artifact cleanup rule"],
      listFilterFields: [
        { name: "search_term", description: "Filter rules by name" },
        { name: "action", description: "Rule action", enum: LIFECYCLE_ACTIONS },
        packageTypesFilter,
        registryIdsFilter,
        lifecycleScopeFilter,
        { name: "sort", description: V3_SORT_DESC },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/lifecycle/rules",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            action: "action",
            package_types: "package_types",
            registry_ids: "registry_ids",
            scope: "scope",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List lifecycle rules",
        },
        get: {
          method: "GET",
          path: "/har/api/v3/lifecycle/rules/{id}",
          pathParams: { rule_id: "id" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a lifecycle rule by ID",
        },
        create: {
          method: "POST",
          path: "/har/api/v3/lifecycle/rules",
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => lifecycleRuleBody("create", input),
          responseExtractor: passthrough,
          description:
            "Create a lifecycle rule at the requested scope. The backend enables it at once, so a DELETE rule needs " +
            "criteria and no schedule: create it, dry-run it, then add the schedule with harness_update.",
          bodySchema: lifecycleRuleCreateSchema,
        },
        update: {
          method: "PATCH",
          path: "/har/api/v3/lifecycle/rules/{id}",
          pathParams: { rule_id: "id" },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          preflight: updatePreflight,
          bodyBuilder: (input) => lifecycleRuleBody("update", input),
          responseExtractor: passthrough,
          description:
            "Change only the fields passed. Only the rule's owner scope can change fields other than applyTo. " +
            "Scheduling a DELETE rule needs a successful dry run since its last change, within 24 hours, and cannot " +
            "change what it selects in the same call; an enabled, scheduled DELETE rule must be disabled first.",
          bodySchema: lifecycleRuleUpdateSchema,
        },
        delete: {
          method: "DELETE",
          path: "/har/api/v3/lifecycle/rules/{id}",
          pathParams: { rule_id: "id" },
          // DeleteLifecycleRuleV3 takes only account_identifier; the backend finds the owner scope from the rule.
          scope: "account",
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: passthrough,
          confirmNote:
            "This removes the rule from every scope it applies to. If it is a PROTECT rule, the versions it " +
            "protects can be deleted by cleanup rules.",
          description: "Delete a lifecycle rule by ID, needing delete permission at the rule's owner scope.",
        },
      },
      executeActions: {
        enable: {
          method: "PATCH",
          path: "/har/api/v3/lifecycle/rules/{id}",
          pathParams: { rule_id: "id" },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          preflight: enablePreflight,
          bodyBuilder: enabledPatch(true),
          bodySchema: NO_BODY,
          responseExtractor: passthrough,
          confirmNote: "If this is a scheduled DELETE rule, it deletes the versions it selects on each run.",
          actionDescription:
            "Turn a lifecycle rule on, from its owner scope (resource_id = rule_id). A DELETE rule needs a successful " +
            "dry run since its last change, within 24 hours.",
        },
        disable: {
          method: "PATCH",
          path: "/har/api/v3/lifecycle/rules/{id}",
          pathParams: { rule_id: "id" },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          preflight: disablePreflight,
          bodyBuilder: enabledPatch(false),
          bodySchema: NO_BODY,
          responseExtractor: passthrough,
          confirmNote: "If this is a PROTECT rule, the versions it protects can be deleted by cleanup rules.",
          actionDescription:
            "Turn a lifecycle rule off, from its owner scope (resource_id = rule_id). Stops a DELETE rule's scheduled " +
            "runs; a disabled PROTECT rule no longer protects versions.",
        },
        dry_run: {
          method: "POST",
          path: "/har/api/v3/lifecycle/executions",
          // Records a DRY_RUN execution but never deletes anything.
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: dryRunBody,
          responseExtractor: passthrough,
          actionDescription:
            "Start a dry run of a lifecycle rule; nothing is deleted. Requires rule_id. Returns an execution (triggerType DRY_RUN). " +
            "Poll harness_get resource_type=lifecycle_execution until status is SUCCESS or FAILED, then run its items " +
            "action with params.status=WOULD_BE_DELETED to see affected versions.",
          bodySchema: dryRunBodySchema,
        },
        stats: {
          method: "GET",
          path: "/har/api/v3/lifecycle/stats",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            action: "action",
            package_types: "package_types",
            registry_ids: "registry_ids",
            scope: "scope",
          },
          responseExtractor: passthrough,
          actionDescription:
            "Aggregate lifecycle metrics for the scope: storage reclaimed (bytes), versions cleaned and executions in the " +
            "last 30 days. Optional params: action, package_types, registry_ids, scope, search_term.",
        },
      },
    },
    {
      resourceType: "lifecycle_execution",
      displayName: "Lifecycle Execution",
      description:
        "A scheduled or dry-run evaluation of a lifecycle rule, with counts of registries, packages and versions affected, " +
        "versions deleted (would-be-deleted for DRY_RUN), versions protected and storage reclaimed. Action items lists the evaluated versions.",
      toolset: "registries-lifecycle",
      scope: "project",
      supportedScopes: LIFECYCLE_SCOPES,
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["execution_id"],
      compactItem: compactLifecycleExecution,
      listFilterFields: [
        { name: "search_term", description: "Filter executions by rule name" },
        { name: "status", description: "Execution status", enum: LIFECYCLE_EXECUTION_STATUSES },
        packageTypesFilter,
        registryIdsFilter,
        lifecycleScopeFilter,
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/lifecycle/executions",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            status: "status",
            package_types: "package_types",
            registry_ids: "registry_ids",
            scope: "scope",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List lifecycle executions",
        },
        get: {
          method: "GET",
          path: "/har/api/v3/lifecycle/executions/{executionId}",
          pathParams: { execution_id: "executionId" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a lifecycle execution by ID",
        },
      },
      executeActions: {
        items: {
          method: "GET",
          path: "/har/api/v3/lifecycle/executions/{executionId}/items",
          pathParams: { execution_id: "executionId" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            status: "status",
            search_term: "search_term",
            package_types: "package_types",
            registry_ids: "registry_ids",
            scope: "scope",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          actionDescription:
            "Artifact versions this execution evaluated (resource_id = execution_id), each PROTECTED, WOULD_BE_DELETED " +
            "(dry run) or DELETED with the reason. Optional params: status, search_term, package_types, registry_ids, " +
            "scope, page, size.",
        },
      },
    },
  ],
};
