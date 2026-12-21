import type { ToolsetDefinition, BodySchema } from "../types.js";
import { buildBodyNormalized } from "../../utils/body-normalizer.js";
import { alertGetExtract, offsetListExtract, passthrough, projectAlert } from "../extractors.js";
import { MC_SCOPE } from "./scopes.js";

/**
 * Compact an alert list item. The list response carries the same multi-KB
 * keyEvents array and description as the detail view; the generic key whitelist
 * would also drop the identifying `prettyId` (not an *Id/Identifier suffix) and
 * the `priority`/`impactedServices` fields an agent needs. Full timelines and
 * descriptions remain available via harness_get.
 */
function compactAlert(item: Record<string, unknown>): Record<string, unknown> {
  return projectAlert(item, false);
}

/**
 * Body field names are camelCase to match the Jackson-mapped Java DTO
 * (UpdateAlertRequest) — no @JsonProperty overrides, so the wire format is the
 * field name verbatim.
 */
const alertUpdateSchema: BodySchema = {
  description:
    "Alert fields to update (UpdateAlertRequest — merge-patch, all optional). "
    + "null or an empty value clears a field, except status and required fields. "
    + "To acknowledge, resolve, or dismiss, use harness_execute actions instead. "
    + "PATCH status is for reopening to triggered.",
  fields: [
    { name: "title", type: "string", required: false, description: "Alert title" },
    { name: "description", type: "string", required: false, description: "Alert description" },
    {
      name: "priority",
      type: "string",
      required: false,
      description: "Priority option id or label: p1_critical, p2_error, p3_warning, p4_info",
    },
    {
      name: "status",
      type: "string",
      required: false,
      description: "Alert status. Use harness_execute acknowledge/resolve/dismiss for lifecycle transitions; PATCH status is for reopening to triggered",
    },
    { name: "impactedServices", type: "array", required: false, description: "Harness service identifiers of impacted services (replaces the full list)", itemType: "string" },
    { name: "environments", type: "array", required: false, description: "Environment labels (replaces the full list)", itemType: "string" },
    { name: "monitoringLink", type: "string", required: false, description: "Monitoring link for the alert" },
    { name: "quietMode", type: "boolean", required: false, description: "When true, suppresses user notifications and on-call pages" },
    { name: "assigneeHarnessUserId", type: "string", required: false, description: "Harness user ID of the person to assign the alert to; null unassigns it" },
    { name: "startedAtTimestamp", type: "number", required: false, description: "When the alert started, in epoch milliseconds. Corrects the recorded time; doesn't change the alert's status. null clears it" },
    { name: "responderAssignedAtTimestamp", type: "number", required: false, description: "When the responder acknowledged the page, in epoch milliseconds. Corrects the recorded time; doesn't change the alert's status. null clears it" },
    { name: "acknowledgedAtTimestamp", type: "number", required: false, description: "When the alert was acknowledged, in epoch milliseconds. Corrects the recorded time; doesn't change the alert's status. null clears it. To acknowledge it, use harness_execute(action='acknowledge')" },
    { name: "resolvedAtTimestamp", type: "number", required: false, description: "When the alert was resolved, in epoch milliseconds. Corrects the recorded time; doesn't change the alert's status. null clears it. To resolve it, use harness_execute(action='resolve')" },
    {
      name: "customFields",
      type: "object",
      required: false,
      description:
        "Per-key merge-patch over the alert type's fields without a typed property, keyed by field id (schema: harness_get(resource_type='alert_type') with the alert's template.shortId). Omitted keys are unchanged; null clears a field, except a required one. A select takes an option id or label, a multi-select an array of them, a person a Harness user id, a Slack channel a channel link or id, and an environment field a Harness environment identifier or name (an array of them for a multi-environment field); other types take the value a read returns.",
    },
  ],
};

/**
 * Merge-patch update: null clears a field, so send it. A null on a field that can't be cleared gets a
 * 400 naming it, rather than being dropped and reported as a success.
 */
const ALERT_UPDATE_NULLABLE_FIELDS = [
  "title",
  "description",
  "priority",
  "status",
  "impactedServices",
  "environments",
  "monitoringLink",
  "assigneeHarnessUserId",
  "startedAtTimestamp",
  "responderAssignedAtTimestamp",
  "acknowledgedAtTimestamp",
  "resolvedAtTimestamp",
  "customFields",
] as const;

export const alertsToolset: ToolsetDefinition = {
  name: "alerts",
  displayName: "AI-SRE Alerts",
  description: "Harness AI-SRE alert management — list, inspect, update, and lifecycle actions for alerts",
  resources: [
    {
      resourceType: "alert",
      displayName: "Alert",
      description: "AI-SRE alert entity. Supports list/get/update plus acknowledge, resolve, and dismiss actions. "
        + "Creation is via webhooks and other external writers. This entity carries current state only — the alert's "
        + "history (pages, notes, status changes) is a separate resource: "
        + "harness_list(resource_type='activity_timeline', filters={activity_id: <prettyId>}).",
      toolset: "alerts",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["alert_id"],
      compactItem: compactAlert,
      relatedResources: [
        {
          resourceType: "activity_timeline",
          relationship: "child",
          description: "Chronological event stream for this alert; list it with filters.activity_id = the alert prettyId",
        },
        {
          resourceType: "alert_type",
          relationship: "parent",
          description: "The alert template an alert was created from (the alert's template.shortId); get it for the custom field schema",
        },
      ],
      deepLinkTemplate:
        "/ng/account/{accountId}/module/ir/orgs/{orgId}/projects/{projectId}/alerts/{prettyId}",
      diagnosticHint:
        "Alerts are created by external writers such as webhooks, not harness_create. "
        + "Use harness_list(resource_type='alert', filters={status:['triggered']}) to triage, "
        + "then harness_execute acknowledge/resolve/dismiss for lifecycle transitions rather than PATCH status. "
        + "Impacted service, environment, and template filters are validated against the project registry; "
        + "unrecognized values return an error rather than an empty list.",
      executeHint:
        "Use harness_execute(resource_type='alert', action='acknowledge'|'resolve'|'dismiss', resource_id='ALERT-123') "
        + "for lifecycle transitions. Do not PATCH status for acknowledge/resolve/dismiss.",
      listFilterFields: [
        { name: "status", description: "Filter by alert status (multi-value, OR-combined). Matching is case-insensitive, but responses return status uppercase (e.g. TRIGGERED) — compare case-insensitively when post-filtering results", enum: ["triggered", "acknowledged", "resolved", "dismissed"] },
        { name: "priority", description: "Filter by priority option id (multi-value, OR-combined)", enum: ["p1_critical", "p2_error", "p3_warning", "p4_info"] },
        { name: "impacted_service", description: "Filter by impacted Harness service identifier (multi-value, OR-combined). Validated against the project's registered services — an unrecognized value returns an error, not an empty list" },
        { name: "environment", description: "Filter by environment (multi-value, OR-combined). Validated against the project's registered environments, so it is not free text — an unrecognized value returns an error, not an empty list" },
        { name: "template_short_id", description: "Filter by alert template short id (multi-value, OR-combined). Template ids are per-project — an unrecognized value returns an error, not an empty list" },
        { name: "text", description: "Free-text search across title and description" },
        { name: "created_after", description: "Only alerts created at or after this time (ISO-8601, e.g. 2026-05-01T00:00:00Z)" },
        { name: "created_before", description: "Only alerts created at or before this time (ISO-8601)" },
        { name: "sort_field", description: "Field to sort by", enum: ["CREATED_AT", "PRIORITY", "STATUS"] },
        { name: "sort_direction", description: "Sort direction. Alerts with no priority sort ahead of the priority values in ASC, so filter priority to the four option ids to keep them off the first page", enum: ["ASC", "DESC"] },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/alerts",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            status: "status",
            priority: "priority",
            impacted_service: "impactedService",
            environment: "environment",
            template_short_id: "templateShortId",
            // harness_search and harness_list's top-level search_term both arrive as
            // `search_term`; without this mapping they were silently dropped and the
            // backend returned an unfiltered page that the caller read as matches.
            // Listed before `text` so an explicit text filter wins if both are set.
            search_term: "text",
            text: "text",
            created_after: "createdAfter",
            created_before: "createdBefore",
            sort_field: "sortField",
            sort_direction: "sortDirection",
            page: "page",
            size: "pageSize",
          },
          responseExtractor: offsetListExtract,
          description: "List alerts with filtering by status, priority, service, environment, template, and text",
        },
        get: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/alerts/{alertId}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { alert_id: "alertId" },
          responseExtractor: alertGetExtract,
          description: "Get alert details by ID (e.g. ALERT-123)",
        },
        update: {
          method: "PATCH",
          path: "/gateway/ir/tp/api/v1/mc/alerts/{alertId}",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { alert_id: "alertId" },
          bodyBuilder: buildBodyNormalized({ keepNullFields: ALERT_UPDATE_NULLABLE_FIELDS }),
          responseExtractor: alertGetExtract,
          description: "Update an alert (merge-patch; only provided fields change)",
          bodySchema: alertUpdateSchema,
        },
      },
      executeActions: {
        acknowledge: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/alerts/{alertId}/acknowledge",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { alert_id: "alertId" },
          responseExtractor: alertGetExtract,
          actionDescription: "Acknowledge an alert (transitions status to acknowledged).",
        },
        resolve: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/alerts/{alertId}/resolve",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { alert_id: "alertId" },
          responseExtractor: alertGetExtract,
          actionDescription: "Resolve an alert (transitions status to resolved).",
        },
        dismiss: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/alerts/{alertId}/dismiss",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { alert_id: "alertId" },
          responseExtractor: alertGetExtract,
          actionDescription: "Dismiss an alert (transitions status to dismissed).",
        },
      },
    },
    {
      resourceType: "alert_type",
      displayName: "Alert Type",
      description: "An AI-SRE alert template. An alert's template.shortId names its type. Get a type for its field "
        + "schema (priority options, custom fields with their types, options, and which are required); fields with "
        + "custom: true are the ones an alert's customFields holds.",
      toolset: "alerts",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["alert_type_id"],
      operations: {
        list: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/alert-types",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            size: "pageSize",
          },
          responseExtractor: offsetListExtract,
          description: "List the project's alert types (templates)",
        },
        get: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/alert-types/{shortId}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { alert_type_id: "shortId" },
          responseExtractor: passthrough,
          description: "Get an alert type's field schema by its shortId",
        },
      },
    },
  ],
};
