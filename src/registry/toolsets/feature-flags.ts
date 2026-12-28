import { encodePathSegment } from "../../utils/path.js";
import type { ToolsetDefinition, BodySchema, BodyFieldSpec, ParamsSchema, PathBuilderConfig, PreflightContext } from "../types.js";
import { passthrough, fmeListExtract, fmeGetExtract, fmeV4PaginatedListExtract, fmeV4EntityExtract, fmeExperimentResultExtract, fmeExperimentSummaryExtract, fmeRawDataListExtract, fmeActionExtract } from "../extractors.js";
import { isFmeHarnessNativeSelected, logFmeDeprecation, requireFmeIdentifier, requireHarnessNativeSegmentScope, resolveFmeDualMode } from "../scope-utils.js";

// The confirmed Harness-native FME v4 API (/fme/api/v4/...) does not use the
// standard NG orgIdentifier/projectIdentifier query param convention — it expects
// account_id/organization_identifier/project_identifier instead (confirmed live
// against qa.harness.io). Applied per-route (never resource-level) on dual-mode
// resources so the legacy Split.io branch's wire format stays untouched.
const FME_HARNESS_NATIVE_SCOPE_PARAMS = {
  account: "account_id",
  org: "organization_identifier",
  project: "project_identifier",
};

// Harness-native v4 create bodies accept tags (and fme_metric categories) as
// [{name: string}]; callers commonly pass bare strings instead, so normalize the same
// way update already does.
function normalizeFmeTags(tags: unknown): unknown {
  return Array.isArray(tags) ? tags.map((t) => (typeof t === "string" ? { name: t } : t)) : tags;
}

// fme_metric baseEventTypes/filterEventType entries omit propertyFilters/propertyForValue
// when callers copy an eventTypeId alone — the backend rejects the whole create/update
// body with the same generic "Invalid JSON request body" rather than defaulting them.
function normalizeFmeBaseEvent(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
  return { propertyFilters: [], propertyForValue: null, ...(entry as Record<string, unknown>) };
}

function normalizeFmeBaseEventTypes(entries: unknown): unknown {
  return Array.isArray(entries) ? entries.map(normalizeFmeBaseEvent) : entries;
}

function normalizeFmeFilterEventType(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
  return { propertyFilters: [], ...(entry as Record<string, unknown>) };
}

const FME_SEGMENT_KINDS = ["STANDARD", "LARGE", "RULE_BASED"] as const;
type FmeSegmentKind = (typeof FME_SEGMENT_KINDS)[number];

function canonicalizeFmeSegmentKind(raw: unknown): FmeSegmentKind | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return FME_SEGMENT_KINDS.find((kind) => kind.toLowerCase() === trimmed.toLowerCase());
}

const FME_SEGMENT_TYPE_QUERY_PARAMS = { segment_type: "segment_type" } as const;
const fmeSegmentTypeParamsSchema = {
  fields: [
    {
      name: "segment_type",
      required: true,
      description: "Required. STANDARD | LARGE | RULE_BASED.",
    },
  ],
};

const FME_SEGMENT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
type FmeSegmentStatus = (typeof FME_SEGMENT_STATUSES)[number];

function canonicalizeFmeSegmentStatus(raw: unknown): FmeSegmentStatus | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return FME_SEGMENT_STATUSES.find((status) => status.toLowerCase() === trimmed.toLowerCase());
}

function applyFmeSegmentTypeQuery(input: Record<string, unknown>, operation: string): void {
  const raw = input.segment_type;
  if (raw === undefined || raw === null || raw === "") {
    throw new Error(
      `fme_segment.${operation}: segment_type is required (${FME_SEGMENT_KINDS.join(" | ")}).`,
    );
  }
  const kind = canonicalizeFmeSegmentKind(raw);
  if (kind === undefined) {
    throw new Error(
      `fme_segment.${operation}: invalid segment_type '${String(raw)}'. Must be one of: ${FME_SEGMENT_KINDS.join(", ")}.`,
    );
  }
  input.segment_type = kind;
}

function applyFmeOptionalStatusQuery(input: Record<string, unknown>, resource: string, operation: string): void {
  const raw = input.status;
  if (raw === undefined || raw === null || raw === "") return;
  const status = canonicalizeFmeSegmentStatus(raw);
  if (status === undefined) {
    throw new Error(
      `${resource}.${operation}: invalid status '${String(raw)}'. Must be one of: ${FME_SEGMENT_STATUSES.join(", ")}.`,
    );
  }
  input.status = status;
}

const FME_EXPERIMENT_PARENT_TYPES = ["FEATURE_FLAG", "AI_CONFIG", "CONFIG"] as const;
type FmeExperimentParentType = (typeof FME_EXPERIMENT_PARENT_TYPES)[number];

function canonicalizeFmeExperimentParentType(raw: unknown): FmeExperimentParentType | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return FME_EXPERIMENT_PARENT_TYPES.find((type) => type.toLowerCase() === trimmed.toLowerCase());
}

function applyFmeExperimentParentTypeQuery(input: Record<string, unknown>, operation: string): void {
  const raw = input.parent_type;
  if (raw === undefined || raw === null || raw === "") {
    throw new Error(
      `fme_experiment.${operation}: parent_type is required (${FME_EXPERIMENT_PARENT_TYPES.join(" | ")}).`,
    );
  }
  const parentType = canonicalizeFmeExperimentParentType(raw);
  if (parentType === undefined) {
    throw new Error(
      `fme_experiment.${operation}: invalid parent_type '${String(raw)}'. Must be one of: ${FME_EXPERIMENT_PARENT_TYPES.join(", ")}.`,
    );
  }
  input.parent_type = parentType;
}

// Shared by the fme_* .update operations — each sends a JSON Merge Patch (RFC 7396) body
// built from the same whitelist-and-copy shape.
function buildFmeMergePatch(
  body: Record<string, unknown> | undefined,
  patchableFields: readonly string[],
  transform?: (field: string, value: unknown) => unknown,
): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const patch: Record<string, unknown> = {};
  for (const field of patchableFields) {
    if (!(field in body)) continue;
    const value = body[field];
    patch[field] = transform ? transform(field, value) : value;
  }
  return patch;
}

// Targeting-rule label sent on create when the caller omits rule.
const FME_EXPERIMENT_DEFAULT_RULE = "default";

// fme_experiment list items: the generic compactItems() whitelist keeps id/name/description/status/
// *At timestamps but drops parent, environmentId, and the treatment/ownership fields an agent needs
// to pick an experiment (see fmeExperimentCreateSchema/fmeExperimentUpdateSchema for the full shape).
function compactFmeExperiment(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "id",
    "name",
    "description",
    "status",
    "parent",
    "environmentId",
    "startAt",
    "endAt",
    "baselineTreatment",
    "comparisonTreatments",
    "owners",
    "tags",
    "rule",
    "createdAt",
    "updatedAt",
    "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function compactFmeFeatureFlagDefinition(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "id",
    "featureFlag",
    "environment",
    "defaultTreatment",
    "baselineTreatment",
    "trafficAllocation",
    "isKilled",
    "killed",
    "prerequisites",
    "flagSets",
    "createdAt",
    "updatedAt",
    "modifiedAt",
    "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function compactFmeSegment(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "id",
    "name",
    "description",
    "segmentType",
    "trafficType",
    "status",
    "tags",
    "owners",
    "createdAt",
    "updatedAt",
    "modifiedAt",
    "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function compactFmeSegmentDefinition(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "id",
    "segment",
    "environment",
    "segmentType",
    "trafficType",
    "description",
    "status",
    "createdAt",
    "updatedAt",
    "modifiedAt",
    "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

const FME_CHANGE_REQUEST_STATUSES = ["REQUESTED", "SCHEDULED", "PROCESSING", "PUBLISHED", "REJECTED", "WITHDRAWN", "FAILED"] as const;
const FME_CHANGE_REQUEST_FILTERS = ["ALL", "APPROVALS", "SUBMISSIONS"] as const;
const FME_CHANGE_REQUEST_RESOURCE_TYPES = ["FEATURE_FLAG", "SEGMENT"] as const;

// status and environment_id are repeatable query params (status=A&status=B). Accept an array or a
// comma-separated string and normalize to a string[] so each value becomes its own query param.
function toFmeQueryList(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const parts = (Array.isArray(raw) ? raw : String(raw).split(","))
    .map((v) => (typeof v === "string" ? v.trim() : String(v)))
    .filter((v) => v.length > 0);
  return parts.length > 0 ? parts : undefined;
}

function requireFmeChangeRequestProjectScope(input: Record<string, unknown>, config: PathBuilderConfig): void {
  requireHarnessNativeSegmentScope(
    { ...input, org_id: input.org_id || config.HARNESS_ORG, project_id: input.project_id || config.HARNESS_PROJECT },
    "fme_change_request",
  );
}

/** Rejects missing, blank and non-string ids, and trims an accepted one in place so the request carries the trimmed value. */
function requireFmeChangeRequestId(input: Record<string, unknown>, field: string): string {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`fme_change_request: "${field}" is required and must be a non-empty string.`);
  }
  input[field] = value.trim();
  return value.trim();
}

function resolveFmeChangeRequestRoute(input: Record<string, unknown>, config: PathBuilderConfig, suffix = ""): { path: string } {
  requireFmeChangeRequestProjectScope(input, config);
  const id = encodePathSegment(requireFmeChangeRequestId(input, "change_request_id"));
  return { path: `/fme/api/v4/change-requests/${id}${suffix}` };
}

const FME_CHANGE_REQUEST_OPERATION_TYPES = ["CREATE", "UPDATE", "DELETE", "KILL", "RESTORE"] as const;
const FME_CHANGE_REQUEST_OPERATIONS_WITH_CHANGE: readonly string[] = ["CREATE", "UPDATE"];

function resolveFmeChangeRequestCreateRoute(input: Record<string, unknown>, config: PathBuilderConfig): { path: string } {
  requireFmeChangeRequestProjectScope(input, config);
  requireFmeChangeRequestId(input, "environment_id");
  return { path: "/fme/api/v4/change-requests" };
}

function fmeChangeRequestCreateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = (input.body as Record<string, unknown> | undefined) ?? {};
  const operationType = body.operationType;
  if (typeof operationType !== "string" || !(FME_CHANGE_REQUEST_OPERATION_TYPES as readonly string[]).includes(operationType)) {
    throw new Error(`fme_change_request.create: body.operationType is required (${FME_CHANGE_REQUEST_OPERATION_TYPES.join(" | ")}).`);
  }
  const resourceType = body.resourceType ?? "FEATURE_FLAG";
  if (resourceType !== "FEATURE_FLAG") {
    throw new Error("fme_change_request.create: only resourceType FEATURE_FLAG is supported.");
  }
  if (typeof body.resourceName !== "string" || body.resourceName.length === 0) {
    throw new Error("fme_change_request.create: body.resourceName (the flag name) is required.");
  }
  const hasChange = body.change !== undefined && body.change !== null;
  if (FME_CHANGE_REQUEST_OPERATIONS_WITH_CHANGE.includes(operationType) && !hasChange) {
    throw new Error(`fme_change_request.create: body.change is required for operationType ${operationType}.`);
  }
  if (!FME_CHANGE_REQUEST_OPERATIONS_WITH_CHANGE.includes(operationType) && hasChange) {
    throw new Error(`fme_change_request.create: body.change must not be sent for operationType ${operationType}.`);
  }
  if (hasChange) {
    if (typeof body.change !== "object" || Array.isArray(body.change)) {
      throw new Error(`fme_change_request.create: body.change must be an object for operationType ${operationType}.`);
    }
    const change = body.change as Record<string, unknown>;
    if ("title" in change || "comment" in change) {
      throw new Error("fme_change_request.create: put title/comment on body, not inside body.change.");
    }
    if (operationType === "UPDATE" && Object.keys(change).length === 0) {
      throw new Error("fme_change_request.create: body.change must have at least one property for operationType UPDATE.");
    }
  }
  if (body.approvers !== undefined && body.approvers !== null && !Array.isArray(body.approvers)) {
    throw new Error("fme_change_request.create: body.approvers must be an array.");
  }
  return {
    resourceType,
    operationType,
    resourceName: body.resourceName,
    ...(hasChange ? { change: body.change } : {}),
    ...(body.approvers != null ? { approvers: body.approvers } : {}),
    ...(typeof body.title === "string" ? { title: body.title } : {}),
    ...(typeof body.comment === "string" ? { comment: body.comment } : {}),
  };
}

const fmeChangeRequestCreateSchema: BodySchema = {
  description:
    "Submit a change to a feature flag definition in one environment. Pass environment_id as a param. The environment's " +
    "approval settings decide whether it is applied at once (PUBLISHED) or waits (REQUESTED).",
  fields: [
    { name: "operationType", type: "string", required: true, description: "CREATE | UPDATE | DELETE | KILL | RESTORE" },
    { name: "resourceName", type: "string", required: true, description: "Feature flag name (not an id)" },
    { name: "resourceType", type: "string", required: false, description: "FEATURE_FLAG (default; the only supported value)" },
    {
      name: "change",
      type: "object",
      required: false,
      description:
        "CREATE: the full definition, as in fme_feature_flag_definition create. UPDATE: a JSON Merge Patch, as in " +
        "fme_feature_flag_definition update. Must be omitted for DELETE, KILL and RESTORE. No title/comment inside.",
    },
    {
      name: "approvers",
      type: "array",
      required: false,
      description:
        "USER ({type:'USER', email|id}) or GROUP ({type:'GROUP', identifier}) approvers. Required when the environment " +
        "requires approval; ignored when no gate applies; not allowed (422) under a pipeline gate.",
      itemType: "object",
    },
    { name: "title", type: "string", required: false, description: "Optional short title" },
    { name: "comment", type: "string", required: false, description: "Optional comment" },
  ],
};

function fmeChangeRequestCreateNote(input: Record<string, unknown>): string | undefined {
  const body = input.body as Record<string, unknown> | undefined;
  const environmentId = typeof input.environment_id === "string" ? input.environment_id.trim() : "";
  if (!body || typeof body.operationType !== "string" || typeof body.resourceName !== "string" || !environmentId) return undefined;
  return (
    `Submits a ${body.operationType} change request for feature flag "${body.resourceName}" in environment ` +
    `${environmentId}. Where the environment has no approval gate it is applied at once (a DELETE removes the flag).`
  );
}

function fmeChangeRequestApproveNote(input: Record<string, unknown>): string {
  const id = typeof input.change_request_id === "string" ? input.change_request_id.trim() : "";
  return (
    `Approving change request${id ? ` "${id}"` : ""} applies it to its environment, including a flag DELETE, KILL or ` +
    "RESTORE. Check the request with harness_get first."
  );
}

function fmeChangeRequestActionBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = (input.body as Record<string, unknown> | undefined) ?? {};
  return typeof body.comment === "string" ? { comment: body.comment } : {};
}

const fmeChangeRequestActionSchema: BodySchema = {
  description: "Optional comment recorded with the action.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the action (max 480 chars)" },
  ],
};

function applyFmeChangeRequestListQuery(input: Record<string, unknown>): void {
  if (input.workspace_id) {
    throw new Error("fme_change_request: Harness-native (org_id/project_id) only - pass org_id+project_id instead of workspace_id.");
  }

  const statuses = toFmeQueryList(input.status);
  if (statuses) input.status = statuses;
  else delete input.status;
  const environmentIds = toFmeQueryList(input.environment_id);
  if (environmentIds) input.environment_id = environmentIds;
  else delete input.environment_id;
  // The API pages by offset; harness_list sends page (0-indexed) and size.
  // `limit` and `size` both map to the limit query param and `limit` wins, so it sets the page size.
  // The registry omits empty query values, so an empty limit must not shadow size.
  if (input.limit === "" || input.limit === null) delete input.limit;
  const page = Number(input.page);
  if (input.offset === undefined && Number.isInteger(page) && page > 0) {
    const pageSize = Number(input.limit ?? input.size);
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      throw new Error("fme_change_request.list: pass size (or limit) together with page, or pass offset directly.");
    }
    input.offset = page * pageSize;
  }
  if (input.limit !== undefined) delete input.size;
  // include_diff defaults to false server-side; send it only when true.
  if (input.include_diff === true || input.include_diff === "true") input.include_diff = true;
  else delete input.include_diff;

  if (input.entity_type === "SEGMENT" && !input.segment_type) {
    throw new Error(
      `fme_change_request.list: segment_type is required when entity_type is SEGMENT (${FME_SEGMENT_KINDS.join(" | ")}).`,
    );
  }
  if (input.segment_type && input.entity_type !== "SEGMENT") {
    throw new Error("fme_change_request.list: segment_type is only allowed together with entity_type=SEGMENT.");
  }
}

function resolveFmeCreateSegmentType(body: Record<string, unknown> | undefined): FmeSegmentKind {
  const primary = body?.segmentType;
  if (primary === undefined || primary === null || primary === "") {
    throw new Error(
      "fme_segment.create: segmentType is required (STANDARD | LARGE | RULE_BASED).",
    );
  }
  const kind = canonicalizeFmeSegmentKind(primary);
  if (kind === undefined) {
    throw new Error(
      `fme_segment.create: invalid segmentType '${String(primary)}'. Must be one of: ${FME_SEGMENT_KINDS.join(", ")}.`,
    );
  }
  return kind;
}

const fmeFeatureFlagUpdateSchema: BodySchema = {
  description: "Partial update for an FME feature flag's metadata. Provide the fields you want to change. Legacy mode (workspace_id): converted to JSON Patch (RFC 6902) automatically — description/tags/rolloutStatus only. Harness-native mode (org_id+project_id): sent as JSON Merge Patch (RFC 7396) — description/tags/owners/rolloutStatus; set description/tags/owners to null (or [] for tags/owners) to clear them, omit a field to leave it unchanged.",
  fields: [
    { name: "description", type: "string", required: false, description: "Updated description" },
    { name: "tags", type: "array", required: false, description: "Updated tags — provide as [{name: 'tag1'}] or ['tag1', 'tag2'] (strings are auto-wrapped)", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Harness-native mode only. Updated owners — each entry is {type: \"USER\", id or email} or {type: \"GROUP\", identifier}", itemType: "object" },
    { name: "rolloutStatus", type: "object", required: false, description: "Rollout status — provide as {id: '<uuid>'} (use fme_rollout_status to discover valid IDs)" },
    { name: "comment", type: "string", required: false, description: "Harness-native mode only. Optional comment recorded with the change" },
    { name: "title", type: "string", required: false, description: "Harness-native mode only. Optional short title for the change" },
  ],
};

const fmeFeatureFlagCreateSchema: BodySchema = {
  description: "Create a new feature flag. Legacy mode (workspace_id + traffic_type_id): name required, description optional — tags/owners not supported on create (the Split API has no create-time support; use harness_update after creation). Harness-native mode (org_id+project_id): name and trafficType required, description/tags/owners optional.",
  fields: [
    { name: "name", type: "string", required: true, description: "Feature flag name (must be unique within the workspace/project)" },
    { name: "description", type: "string", required: false, description: "Optional description of the feature flag" },
    { name: "trafficType", type: "string", required: false, description: "Traffic type name. Required in Harness-native (org_id+project_id) mode; also accepted as top-level traffic_type_id or traffic_type. Ignored in legacy mode (pass traffic_type_id as a path param there instead)" },
    { name: "tags", type: "array", required: false, description: "Harness-native mode only. Each entry is {name: string}; bare strings are accepted and auto-wrapped", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Harness-native mode only. Each entry is {type: \"USER\", id or email} or {type: \"GROUP\", identifier}", itemType: "object" },
  ],
};

const fmeFeatureFlagKillRestoreReallocateSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the action. Both fields are accepted in legacy (workspace_id) and Harness-native (org_id+project_id) mode.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeFeatureFlagArchiveSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the action.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeFeatureFlagDeleteSchema: BodySchema = {
  description: "Harness-native only. Optional comment and/or title recorded with the delete, passed as params.body.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeFeatureFlagDefinitionDeleteSchema: BodySchema = {
  description: "Comment and/or title recorded with the delete, passed as params.body. Both are optional in the schema, but the API rejects the delete if the project enforces them and they are missing.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Comment explaining the change; send it if the project enforces comments" },
    { name: "title", type: "string", required: false, description: "Short title for the change; send it if the project enforces titles" },
  ],
};

const fmeSegmentDeleteSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the delete, passed as params.body.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeSegmentDefinitionDeleteSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the delete, passed as params.body.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeEnvironmentDeleteSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the delete, passed as params.body.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeEnvironmentCreateSchema: BodySchema = {
  description:
    "Create an FME environment (Harness-native org_id+project_id only). name is required (max 15 characters). isProduction is optional (default false). production is accepted as an alias for isProduction.",
  fields: [
    { name: "name", type: "string", required: true, description: "Environment name (unique in the project; max 15 characters)" },
    { name: "isProduction", type: "boolean", required: false, description: "Whether this is a production environment. Optional; defaults to false on the backend if omitted." },
    { name: "production", type: "boolean", required: false, description: "Alias for isProduction." },
  ],
};

const fmeEnvironmentUpdateSchema: BodySchema = {
  description:
    "Partial environment update via JSON Merge Patch (RFC 7396), Harness-native only. name and isProduction are not clearable — omit to leave unchanged. production is accepted as an alias for isProduction.",
  fields: [
    { name: "name", type: "string", required: false, description: "Updated name; omit to leave unchanged. Blank names are rejected. Not clearable." },
    { name: "isProduction", type: "boolean", required: false, description: "Updated production flag. Omit to leave unchanged; not clearable." },
    { name: "production", type: "boolean", required: false, description: "Alias for isProduction." },
  ],
};

function fmeEnvironmentProduction(body: Record<string, unknown> | undefined): boolean | undefined {
  if (!body) return undefined;
  if (body.isProduction !== undefined && body.isProduction !== null) return Boolean(body.isProduction);
  if (body.production !== undefined && body.production !== null) return Boolean(body.production);
  return undefined;
}

/** MCP never had workspace_id get/create/update/delete for environments (#806 list-only). */
function resolveNativeOnlyEnvironmentRoute(
  input: Record<string, unknown>,
  operation: string,
  opts: { collection?: boolean; mergePatch?: boolean } = {},
) {
  const mode = resolveFmeDualMode(input, "fme_environment");
  if (mode.mode === "legacy") {
    throw new Error(
      `fme_environment.${operation}: Harness-native (org_id/project_id) only — MCP never supported workspace_id for this operation (list remains dual-mode).`,
    );
  }
  if (opts.collection) {
    return {
      path: "/fme/api/v4/environments",
      product: "harness" as const,
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
    };
  }
  const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_environment"));
  return {
    path: `/fme/api/v4/environments/${environmentId}`,
    product: "harness" as const,
    scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
    ...(opts.mergePatch ? { headers: { "Content-Type": "application/merge-patch+json" } } : {}),
  };
}

const fmeTrafficTypeCreateSchema: BodySchema = {
  description: "Create an FME traffic type in a project (org_id+project_id). name is the only field.",
  fields: [
    { name: "name", type: "string", required: true, description: "Traffic type name, unique in the project. Max 50 characters; must match ^[a-z][a-z0-9\\-_]*$ (starts with a lowercase letter; lowercase letters, digits, hyphens, underscores). Reserved names are rejected." },
  ],
};

const fmeSdkApiKeyWriteParamsSchema: ParamsSchema = {
  fields: [{ name: "environment_id", required: true, description: "Environment for the SDK API key. Pass environment_id in params." }],
};

const fmeSdkApiKeyCreateSchema: BodySchema = {
  description: "Create a server-side or client-side SDK API key in one environment. Pass environment_id in params, not in the body. The generated key is returned only by this create operation.",
  fields: [
    { name: "name", type: "string", required: true, description: "Non-blank key name. The backend rejects names containing %, /, \\, control characters, or exactly . or .." },
    { name: "type", type: "string", required: true, description: "Required. SERVER_SIDE or CLIENT_SIDE." },
    { name: "title", type: "string", required: false, description: "Optional title recorded with the change (max 120 characters)" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change (max 480 characters)" },
  ],
};

const fmeSdkApiKeyDeleteSchema: BodySchema = {
  description: "Optional title and comment for the delete, passed as params.body. Pass environment_id in params, not in params.body.",
  fields: [
    { name: "title", type: "string", required: false, description: "Optional title recorded with the change (max 120 characters)" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change (max 480 characters)" },
  ],
};

function compactFmeSdkApiKey(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of ["name", "type", "environmentId", "createdAt"]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function applyFmeSdkApiKeyListPaging(input: Record<string, unknown>): void {
  if (input.offset !== undefined || input.page === undefined) return;
  const page = Number(input.page);
  const limit = Number(input.limit ?? input.size ?? 20);
  if (!Number.isInteger(page) || page < 0 || !Number.isInteger(limit) || limit < 1) {
    throw new Error("fme_sdk_api_key.list: page must be a non-negative integer and size/limit must be a positive integer.");
  }
  input.offset = page * limit;
}

function fmeSdkApiKeyDeleteNote(input: Record<string, unknown>): string | undefined {
  const keyName = typeof input.sdk_api_key_name === "string" && input.sdk_api_key_name.trim() ? input.sdk_api_key_name : "";
  const environment = typeof input.environment_id === "string" && input.environment_id.trim() ? input.environment_id : "";
  if (!keyName || !environment) return undefined;
  const parts = [`environment ${JSON.stringify(environment)}`];
  if (typeof input.project_id === "string" && input.project_id) parts.unshift(`project ${JSON.stringify(input.project_id)}`);
  if (typeof input.org_id === "string" && input.org_id) parts.unshift(`org ${JSON.stringify(input.org_id)}`);
  return `Delete SDK API key ${JSON.stringify(keyName)} in ${parts.join(", ")}. This is destructive and cannot be undone.`;
}

async function fmeSdkApiKeyDeleteScopePrefetch(ctx: PreflightContext): Promise<void> {
  if (ctx.input.resource_scope !== "project") return;
  if (!ctx.input.org_id) ctx.input.org_id = ctx.registry.orgId;
  if (!ctx.input.project_id) ctx.input.project_id = ctx.registry.projectId;
}

function resolveNativeOnlySdkApiKeyRoute(
  input: Record<string, unknown>,
  config: PathBuilderConfig,
  opts: { collection?: boolean; environmentRequired?: boolean } = {},
) {
  const scopedInput = input.resource_scope === "project"
    ? { ...input, org_id: input.org_id || config.HARNESS_ORG, project_id: input.project_id || config.HARNESS_PROJECT }
    : input;
  requireHarnessNativeSegmentScope(scopedInput, "fme_sdk_api_key");
  if (opts.environmentRequired !== false) {
    requireFmeIdentifier(input, "environment_id", "fme_sdk_api_key");
  }
  const path = opts.collection
    ? "/fme/api/v4/sdk-api-keys"
    : `/fme/api/v4/sdk-api-keys/${encodePathSegment(requireFmeIdentifier(input, "sdk_api_key_name", "fme_sdk_api_key"))}`;
  return { path, product: "harness" as const, scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
}

function resolveNativeOnlyTrafficTypeRoute(input: Record<string, unknown>, operation: string, opts: { collection?: boolean } = {}) {
  const mode = resolveFmeDualMode(input, "fme_traffic_type");
  if (mode.mode === "legacy") {
    throw new Error(
      `fme_traffic_type.${operation}: requires org_id and project_id.`,
    );
  }
  const path = opts.collection
    ? "/fme/api/v4/traffic-types"
    : `/fme/api/v4/traffic-types/${encodePathSegment(requireFmeIdentifier(input, "traffic_type_id", "fme_traffic_type"))}`;
  return { path, product: "harness" as const, scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
}

const FME_ATTRIBUTE_DATA_TYPES = ["STRING", "NUMBER", "DATETIME", "BOOLEAN", "SET", "SEMVER"] as const;
const FME_ATTRIBUTE_CREATE_OPTIONAL_FIELDS = ["displayName", "description", "dataType", "isSearchable", "suggestedValues", "title", "comment"] as const;
const FME_ATTRIBUTE_TRAFFIC_TYPE_QUERY_PARAMS = { traffic_type: "traffic_type" } as const;

const fmeAttributeParamsSchema: ParamsSchema = {
  fields: [{ name: "traffic_type", required: true, description: "Required. Traffic type name or ID that owns the attribute (discover with fme_traffic_type)." }],
};

const fmeAttributeCreateSchema: BodySchema = {
  description:
    "Create an attribute on a traffic type. id and trafficType are required; omitted fields get backend defaults (displayName=id, description=\"\", dataType=null, suggestedValues=[], isSearchable true only for id \"name\").",
  fields: [
    { name: "id", type: "string", required: true, description: "Attribute ID, unique per traffic type. Must match ^[A-Za-z][-_A-Za-z0-9]*$, max 200 characters; reserved words are rejected." },
    { name: "trafficType", type: "string", required: true, description: "Traffic type name or ID (body field, not a query param)." },
    { name: "displayName", type: "string", required: false, description: "Display name; defaults to id." },
    { name: "description", type: "string", required: false, description: "Description; defaults to empty." },
    { name: "dataType", type: "string", required: false, description: "STRING | NUMBER | DATETIME | BOOLEAN | SET | SEMVER, or null for untyped.", enum: [...FME_ATTRIBUTE_DATA_TYPES] },
    { name: "isSearchable", type: "boolean", required: false, description: "Whether the attribute is searchable; false is kept as false." },
    { name: "suggestedValues", type: "array", required: false, description: "At most 100 non-null values, each at most 50 characters; all must be valid semver when dataType is SEMVER.", itemType: "string" },
    { name: "title", type: "string", required: false, description: "Optional title recorded with the change (max 120 characters when enforced)" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change (max 480 characters when enforced)" },
  ],
};

const fmeAttributeUpdateSchema: BodySchema = {
  description:
    "JSON Merge Patch (RFC 7396) sent unchanged. Omit a field to keep it; null resets displayName to the ID, clears description to \"\", dataType to null, and suggestedValues to []. isSearchable cannot be null. suggestedValues replaces the whole list. id, trafficType, and unknown fields are passed through and rejected by the backend with 400. A non-merge-patch content type returns 415.",
  fields: [
    { name: "displayName", type: "string", required: false, description: "New display name; null resets it to the attribute ID." },
    { name: "description", type: "string", required: false, description: "New description; null clears it to \"\"." },
    { name: "dataType", type: "string", required: false, description: "STRING | NUMBER | DATETIME | BOOLEAN | SET | SEMVER; null clears it. SEMVER is validated against the effective suggestedValues.", enum: [...FME_ATTRIBUTE_DATA_TYPES] },
    { name: "isSearchable", type: "boolean", required: false, description: "New searchable flag; null is rejected (400)." },
    { name: "suggestedValues", type: "array", required: false, description: "Replaces the whole list (never appends); null clears it to [].", itemType: "string" },
    { name: "title", type: "string", required: false, description: "Optional title recorded with the change (max 120 characters when enforced)" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change (max 480 characters when enforced)" },
  ],
};

const fmeAttributeDeleteSchema: BodySchema = {
  description: "Optional comment and/or title recorded with the delete, passed as params.body.",
  fields: [
    { name: "comment", type: "string", required: false, description: "Optional comment explaining the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

// Default list items drop suggestedValues (up to 100 entries); get, writes, and compact=false keep them.
function compactFmeAttribute(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of ["id", "trafficType", "displayName", "description", "dataType", "isSearchable", "modifiedAt", "openInHarness"]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function applyFmeAttributeListPaging(input: Record<string, unknown>): void {
  const offset = input.offset;
  if (offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)) {
    throw new Error("fme_attribute.list: offset must be a non-negative integer.");
  }

  const limit = input.limit ?? input.size ?? 20;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("fme_attribute.list: size/limit must be an integer from 1 through 100.");
  }

  if (offset !== undefined || input.page === undefined) return;
  const page = input.page;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0) {
    throw new Error("fme_attribute.list: page must be a non-negative integer.");
  }
  const computedOffset = page * limit;
  if (!Number.isSafeInteger(computedOffset)) {
    throw new Error("fme_attribute.list: offset must be a non-negative integer.");
  }
  input.offset = computedOffset;
}

function fmeAttributeDeleteNote(input: Record<string, unknown>): string | undefined {
  const attributeId = typeof input.attribute_id === "string" && input.attribute_id.trim() ? input.attribute_id : "";
  const trafficType = typeof input.traffic_type === "string" && input.traffic_type.trim() ? input.traffic_type : "";
  if (!attributeId || !trafficType) return undefined;
  return `Delete attribute ${JSON.stringify(attributeId)} for traffic type ${JSON.stringify(trafficType)}. This permanently deletes the attribute and asynchronously removes its stored identity values; targeting rules are unchanged. This is destructive and cannot be undone.`;
}

function fmeAttributeEntityIndexQualifier(item: Record<string, unknown>, input: Record<string, unknown>): string | undefined {
  const trafficType = item.trafficType;
  if (typeof trafficType === "object" && trafficType !== null && !Array.isArray(trafficType)) {
    const id = (trafficType as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) return id;
  }
  return typeof input.traffic_type === "string" && input.traffic_type.trim() ? input.traffic_type : undefined;
}

function requireFmeAttributeTrafficType(input: Record<string, unknown>, operation: string): void {
  const raw = input.traffic_type;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(
      `fme_attribute.${operation}: traffic_type is required (traffic type name or ID; pass it in params, discover with fme_traffic_type).`,
    );
  }
}

function resolveFmeAttributeRoute(
  input: Record<string, unknown>,
  config: PathBuilderConfig,
  operation: string,
  opts: { collection?: boolean } = {},
) {
  const scopedInput = input.resource_scope === "project"
    ? { ...input, org_id: input.org_id || config.HARNESS_ORG, project_id: input.project_id || config.HARNESS_PROJECT }
    : input;
  requireHarnessNativeSegmentScope(scopedInput, "fme_attribute");
  if (operation !== "create") requireFmeAttributeTrafficType(input, operation);
  if (opts.collection) return { path: "/fme/api/v4/attributes" };
  const attributeId = encodePathSegment(requireFmeIdentifier(input, "attribute_id", "fme_attribute"));
  return { path: `/fme/api/v4/attributes/${attributeId}` };
}

// Nested prerequisites shape shared by definition create and update.
const fmePrerequisiteFeatureFlagsField: BodyFieldSpec = {
  name: "featureFlags",
  type: "array",
  required: true,
  itemType: "object",
  description:
    "Parent flags, each {flagName: string, acceptedTreatments: string[]}. flagName is an existing flag in the same project and traffic type with a definition in this environment; acceptedTreatments lists one or more of that parent's treatment names. [] means no prerequisites.",
};

const fmeFeatureFlagDefinitionCreateSchema: BodySchema = {
  description: "Create a feature flag definition in a specific environment (initial treatments, rules, and default rule required; optional prerequisites in Harness-native mode)",
  fields: [
    { name: "treatments", type: "array", required: true, description: "Array of treatment objects with name (string) and optional configurations (JSON string). Required.", itemType: "object" },
    { name: "defaultTreatment", type: "string", required: true, description: "The treatment to serve when no rules match or the flag is killed. Must match a treatment name. Required." },
    { name: "defaultRule", type: "array", required: true, description: "Default rule buckets (treatment/size pairs) applied when no targeting rules match. Required.", itemType: "object" },
    { name: "rules", type: "array", required: false, description: "Targeting rules array — each rule has buckets (treatment/size pairs) and a condition (combiner + matchers)", itemType: "object" },
    { name: "baselineTreatment", type: "string", required: false, description: "The baseline (control) treatment for experimentation" },
    { name: "trafficAllocation", type: "number", required: false, description: "Percentage of traffic to include (0–100)" },
    { name: "comment", type: "string", required: false, description: "Comment describing the change" },
    { name: "title", type: "string", required: false, description: "Harness-native mode only. Optional definition title." },
    {
      name: "prerequisites",
      type: "object",
      required: false,
      description:
        "Harness-native mode only. Parent flags that must each serve one of their accepted treatments before this flag evaluates its rules; otherwise this flag serves its defaultTreatment. Not a targeting-rule dependency matcher. Shape: {featureFlags: [{flagName, acceptedTreatments}]}. Omit for none. The API rejects null, {}, unknown parents or treatments, self-references, cycles and over-limit count or depth. SDKs without prerequisite support ignore it.",
      fields: [fmePrerequisiteFeatureFlagsField],
    },
  ],
};

const fmeFeatureFlagDefinitionUpdateSchema: BodySchema = {
  description: "Update a feature flag definition in a specific environment (treatments, rules, targeting, traffic allocation, prerequisites)",
  fields: [
    { name: "treatments", type: "array", required: false, description: "Array of treatment objects with name (string) and optional configurations (JSON string)", itemType: "object" },
    { name: "defaultTreatment", type: "string", required: false, description: "The treatment to serve when no rules match or the flag is killed" },
    { name: "baselineTreatment", type: "string", required: false, description: "The baseline (control) treatment for experimentation" },
    { name: "rules", type: "array", required: false, description: "Targeting rules array — each rule has buckets (treatment/size pairs) and a condition (combiner + matchers)", itemType: "object" },
    { name: "defaultRule", type: "array", required: false, description: "Default rule buckets (treatment/size pairs) applied when no targeting rules match", itemType: "object" },
    { name: "trafficAllocation", type: "number", required: false, description: "Percentage of traffic to include (0–100)" },
    { name: "comment", type: "string", required: false, description: "Comment describing the change" },
    { name: "title", type: "string", required: false, description: "Harness-native mode only. Optional definition title." },
    {
      name: "prerequisites",
      type: "object",
      required: false,
      description:
        "Harness-native mode only. Replaces the whole prerequisite list. Omit to keep the current prerequisites; send {featureFlags: []} to remove all; to remove one, send the remaining entries. null and {} are rejected (not a clear). Same shape and validation as create.",
      fields: [fmePrerequisiteFeatureFlagsField],
    },
  ],
};

const fmeRbsCreateSchema: BodySchema = {
  description: "Create a new rule-based segment in a workspace",
  fields: [
    { name: "name", type: "string", required: true, description: "Segment name" },
    { name: "description", type: "string", required: false, description: "Optional segment description" },
  ],
};

const fmeSegmentCreateSchema: BodySchema = {
  description: "Create a new segment. name, trafficType, and segmentType are required; description/tags/owners are optional.",
  fields: [
    { name: "name", type: "string", required: true, description: "Segment name (must be unique within the project)" },
    { name: "segmentType", type: "string", required: true, description: "Required. STANDARD | LARGE | RULE_BASED." },
    { name: "description", type: "string", required: false, description: "Optional description of the segment" },
    { name: "trafficType", type: "string", required: true, description: "Traffic type name" },
    { name: "tags", type: "array", required: false, description: "Each entry is {name: string}; bare strings are accepted and auto-wrapped", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Each entry is {type: \"USER\", id or email} or {type: \"GROUP\", identifier}", itemType: "object" },
  ],
};

const fmeSegmentUpdateSchema: BodySchema = {
  description: "Partial segment update. Omit a field to leave it unchanged; set description/tags/owners to null (or [] for tags/owners) to clear.",
  fields: [
    { name: "description", type: "string", required: false, description: "Updated description; null clears it" },
    { name: "tags", type: "array", required: false, description: "Updated tags — [{name: 'tag1'}] or ['tag1']; null or [] clears", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Updated owners — {type: \"USER\", id or email} or {type: \"GROUP\", identifier}; null or [] clears", itemType: "object" },
  ],
};

const segmentKeyParams = [
  { name: "segment_name", required: true, description: "Name of the STANDARD segment" },
  { name: "environment_id", required: true, description: "Environment containing the definition" },
];

const fmeSegmentDefinitionKeysAddSchema: BodySchema = {
  description: "Add or replace membership keys on a segment definition. Body.keys is required (empty allowed only with replace=true). Optional comment/title.",
  fields: [
    { name: "keys", type: "array", required: true, description: "Identity keys to add (or the full set when replace=true). Max 10000.", itemType: "string" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeSegmentDefinitionKeysRemoveSchema: BodySchema = {
  description: "Remove membership keys from a segment definition. Body.keys must contain at least one key. Optional comment/title.",
  fields: [
    { name: "keys", type: "array", required: true, description: "Identity keys to remove (min 1, max 10000)", itemType: "string" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

/** The optional title/comment of an FME v4 write body. Only fields the caller set are copied, so "" is kept. */
function pickTitleComment(body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as Record<string, unknown>;
  return {
    ...(b.comment !== undefined ? { comment: b.comment } : {}),
    ...(b.title !== undefined ? { title: b.title } : {}),
  };
}

function validateSegmentKeys(input: Readonly<Record<string, unknown>>, action: "add_keys" | "remove_keys"): void {
  const { replace } = input;
  if (action === "add_keys" && replace !== undefined && typeof replace !== "boolean" && replace !== "true" && replace !== "false") {
    throw new Error("fme_segment_definition.add_keys: params.replace must be true or false.");
  }
  const keys = (input.body as Record<string, unknown> | undefined)?.keys;
  const canClear = action === "add_keys" && (replace === true || replace === "true");
  if (!Array.isArray(keys) || (!canClear && keys.length === 0)) {
    throw new Error(action === "remove_keys"
      ? "fme_segment_definition.remove_keys requires body.keys with at least one key."
      : "fme_segment_definition.add_keys requires body.keys (array; empty only when replace=true).");
  }
  if (keys.length > 10_000 || keys.some((key) => typeof key !== "string")) {
    throw new Error(`fme_segment_definition.${action}: body.keys must contain at most 10000 strings.`);
  }
}

function fmeSegmentDefinitionKeysBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown>;
  return { keys: body.keys, ...pickTitleComment(body) };
}

const fmeSegmentDefinitionCreateSchema: BodySchema = {
  description: "Create a segment definition in an environment. Omit the body (or send {}) to create an empty/default shell.",
  fields: [
    { name: "description", type: "string", required: false, description: "Optional description for the definition" },
    { name: "comment", type: "string", required: false, description: "Optional comment recorded with the change" },
    { name: "title", type: "string", required: false, description: "Optional short title for the change" },
  ],
};

const fmeSegmentDefinitionUpdateSchema: BodySchema = {
  description: "Update a segment definition. description is the only mutable field: omit it to leave unchanged, pass null to clear it, or a string to set it.",
  fields: [{ name: "description", type: "string", required: false, description: "Omit to keep the current value, null to clear it, or a string to set it" }],
};

const fmeMetricCreateSchema: BodySchema = {
  description:
    "Create a new metric definition. name/trafficType/format/aggregation/isPositive/baseEventTypes are required by the backend. owners is optional, but the backend currently rejects an empty/missing owners list with a 400 (owners is being deprecated behind a feature flag not yet enabled in prod) — pass at least one owner until that ships. The backend also rejects creation with a 409 'Duplicate Definition' when another metric already has the same (trafficType, aggregation, spread, baseEventTypes, filterEventType) combination — this check is independent of name, so a differently-named metric with an identical shape still collides; use fme_metric list/get to check for an existing equivalent metric before retrying with a different base/filter event type.",
  fields: [
    { name: "name", type: "string", required: true, description: "Unique metric name within the project (must start with a letter; letters, digits, '-', '_' only; max 100 chars). Immutable after creation." },
    { name: "description", type: "string", required: false, description: "Optional human-readable description" },
    { name: "trafficType", type: "string", required: true, description: "Traffic type name (get from fme_traffic_type). Immutable after creation." },
    { name: "format", type: "string", required: true, description: "Display format. One of: NUMBER, DOLLAR, PERCENTAGE, SECONDS, MILLISECONDS, BYTES." },
    { name: "aggregation", type: "string", required: true, description: "How individual event values are aggregated per unit. One of: TOTAL, COUNT, RATE, AVERAGE. Matches the webconsole 'Measure as' dropdown: COUNT = 'Count of events per <traffic type>' (baseEventTypes only, no propertyForValue); TOTAL = 'Sum of event values per <traffic type>' (baseEventTypes with propertyForValue set to the event property to sum, or omitted to sum the raw event value); AVERAGE = 'Average of event values per <traffic type>' (same shape as TOTAL); RATE = 'Percent of unique <traffic type>s' (baseEventTypes only, no propertyForValue). There is no RATIO value: 'Ratio of two events per <traffic type>' is built as aggregation COUNT with baseEventTypes set to the numerator event and filterEventType set to the denominator event with filterAggregation 'COUNT' — see filterEventType." },
    { name: "isPositive", type: "boolean", required: true, description: "true when an increase in this metric is a good outcome" },
    { name: "baseEventTypes", type: "array", required: true, description: "The base event type(s) this metric measures (at least one; the numerator event for a ratio metric). Each entry: {eventTypeId, propertyFilters?, propertyForValue?} — propertyFilters/propertyForValue default to []/null when omitted. propertyForValue is only meaningful for aggregation TOTAL/AVERAGE (the event property to sum/average); leave it unset for COUNT/RATE and for ratio metrics. Get event type IDs from fme_event_type.", itemType: "object" },
    { name: "filterEventType", type: "object", required: false, description: "Optional filter event that scopes which units are counted: {eventTypeId, filterAggregation?, propertyFilters?} — propertyFilters defaults to [] when omitted. Dual purpose: (1) 'has done' filtering for COUNT/TOTAL/AVERAGE/RATE metrics, or (2) the denominator event of a ratio metric — set aggregation: 'COUNT', baseEventTypes to the numerator event, and filterEventType to {eventTypeId: <denominator>, filterAggregation: 'COUNT'} to build the webconsole's 'Ratio of two events per <traffic type>' type." },
    { name: "triggerEventType", type: "object", required: false, description: "Optional trigger event (HAS_DONE_BEFORE): the unit must have done this event before the base event to be counted. Shape: {eventTypeId}." },
    { name: "tags", type: "array", required: false, description: "Initial tags. Each entry is {name: string}; bare strings are accepted and auto-wrapped", itemType: "object" },
    { name: "categories", type: "array", required: false, description: "Category names as {name} or bare strings, case-insensitive. Valid: \"Guardrail metrics\" or a category that exists in the project.", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Each entry is {type: \"USER\", id or email} or {type: \"GROUP\", identifier}. For now the backend rejects an empty or missing list with 400 \"Owners cannot be empty\" (owners is being deprecated behind a feature flag not yet enabled in prod) — pass at least one until it ships.", itemType: "object" },
    { name: "cap", type: "object", required: false, description: "Optional outlier/cap configuration: baseEventCountCap/baseEventSumCap/baseEventValueCap/filterEventCountCap/filterEventSumCap/filterEventValueCap/metricValueCap (all default 0 = no cap), plus granularity (MINUTES|HOURS|DAYS|WEEKS, default DAYS)" },
  ],
};

const fmeMetricUpdateSchema: BodySchema = {
  description:
    "Partially update a metric via JSON Merge Patch (RFC 7396). Omit a field to leave it unchanged. name and trafficType are immutable and not accepted here. format/aggregation/isPositive/spread cannot be cleared with null (rejected with 400). baseEventTypes/filterEventType/triggerEventType/tags/categories/owners/cap are full replacements when provided; null (or [] for arrays) clears filterEventType/triggerEventType/tags/categories/owners/cap.",
  fields: [
    { name: "description", type: "string", required: false, description: "Updated description; null clears it" },
    { name: "format", type: "string", required: false, description: "Updated format (NUMBER, DOLLAR, PERCENTAGE, SECONDS, MILLISECONDS, BYTES); cannot be cleared with null" },
    { name: "aggregation", type: "string", required: false, description: "Updated aggregation (TOTAL, COUNT, RATE, AVERAGE); cannot be cleared with null." },
    { name: "isPositive", type: "boolean", required: false, description: "Updated direction; cannot be cleared with null" },
    { name: "spread", type: "string", required: false, description: "Updated spread (PER or ACROSS); cannot be cleared with null" },
    { name: "baseEventTypes", type: "array", required: false, description: "Replacement base-event list (full replacement, at least one entry required when provided). Each entry's propertyFilters/propertyForValue default to []/null when omitted.", itemType: "object" },
    { name: "filterEventType", type: "object", required: false, description: "Replacement filter event, or null to clear it. propertyFilters defaults to [] when omitted." },
    { name: "triggerEventType", type: "object", required: false, description: "Replacement trigger event (HAS_DONE_BEFORE), or null to clear it. Shape: {eventTypeId}." },
    { name: "tags", type: "array", required: false, description: "Replacement tag list; null or [] clears all tags", itemType: "object" },
    { name: "categories", type: "array", required: false, description: "Full replacement; null or [] clears. Same entries and valid names as create.", itemType: "object" },
    { name: "owners", type: "array", required: false, description: "Replacement owner list; null or [] clears all owners", itemType: "object" },
    { name: "cap", type: "object", required: false, description: "Replacement cap configuration, or null to clear it" },
  ],
};

const fmeExperimentCreateSchema: BodySchema = {
  description:
    "Create an Experiment. parent/name/startAt/endAt/baselineTreatment/comparisonTreatments are required by the backend. Requires environment_id as a param (the experiment is assigned in that environment). Do not send assignmentSource — the backend infers/creates the cloud assignment source (400 if present).",
  fields: [
    { name: "parent", type: "object", required: true, description: "{type: FEATURE_FLAG|AI_CONFIG|CONFIG, id?, name?} — at least one of id/name is required. CONFIG returns 404 in v1." },
    { name: "name", type: "string", required: true, description: "Unique experiment name within the project (must start with a letter; letters, digits, '-', '_' only; 2-250 chars)." },
    { name: "description", type: "string", required: false, description: "Optional human-readable description (max 250 chars)" },
    { name: "hypothesis", type: "string", required: false, description: "Optional hypothesis this experiment is testing (max 500 chars)" },
    { name: "startAt", type: "string", required: true, description: "ISO-8601 timestamp when the experiment starts" },
    { name: "endAt", type: "string", required: true, description: "ISO-8601 timestamp when the experiment ends" },
    { name: "baselineTreatment", type: "string", required: true, description: "Baseline treatment name" },
    { name: "comparisonTreatments", type: "array", required: true, description: "Comparison treatment names, not including baselineTreatment (at least one)", itemType: "string" },
    { name: "keyMetrics", type: "array", required: false, description: "Metric ids to set as key metrics. Omit for none.", itemType: "string" },
    { name: "supportingMetrics", type: "array", required: false, description: "Metric ids to set as supporting metrics. Omit for none.", itemType: "string" },
    { name: "owners", type: "array", required: false, description: "Each entry is {type: \"USER\", id or email} or {type: \"GROUP\", identifier}. Omit for none.", itemType: "object" },
    { name: "rule", type: "string", required: false, description: "Targeting-rule label to scope results to: \"default\" or a specific targeting rule name on the parent flag. Defaults to \"default\" when omitted." },
    { name: "tags", type: "array", required: false, description: "Initial tags. Each entry is {name: string}. Omit for none.", itemType: "object" },
  ],
};

const fmeExperimentUpdateSchema: BodySchema = {
  description:
    "Partially update an Experiment via JSON Merge Patch (RFC 7396). Omit a field to leave it unchanged. name/startAt/endAt/baselineTreatment/comparisonTreatments/status cannot be cleared with null (comparisonTreatments also rejects []) — 400 if attempted. description/hypothesis/rule/keyMetrics/supportingMetrics/tags clear with null (or [] for the arrays). parent and environment cannot be changed.",
  fields: [
    { name: "name", type: "string", required: false, description: "Updated name; null not allowed" },
    { name: "description", type: "string", required: false, description: "Updated description; null clears it" },
    { name: "hypothesis", type: "string", required: false, description: "Updated hypothesis; null clears it" },
    { name: "startAt", type: "string", required: false, description: "Updated start time (ISO-8601); null not allowed" },
    { name: "endAt", type: "string", required: false, description: "Updated end time (ISO-8601); null not allowed" },
    { name: "baselineTreatment", type: "string", required: false, description: "Updated baseline treatment; null not allowed" },
    { name: "comparisonTreatments", type: "array", required: false, description: "Replacement comparison treatments (full replacement, at least one); null or [] returns 400", itemType: "string" },
    { name: "keyMetrics", type: "array", required: false, description: "Replacement key metric ids; null or [] clears the list", itemType: "string" },
    { name: "supportingMetrics", type: "array", required: false, description: "Replacement supporting metric ids; null or [] clears the list", itemType: "string" },
    { name: "owners", type: "array", required: false, description: "Replacement owner list — {type: \"USER\", id or email} or {type: \"GROUP\", identifier}; null or [] clears", itemType: "object" },
    { name: "rule", type: "string", required: false, description: "Updated targeting-rule label (\"default\" or a targeting rule name on the parent flag); null clears it, reverting to the default rule scope" },
    { name: "tags", type: "array", required: false, description: "Replacement tag list — each entry {name: string}; null or [] clears all tags", itemType: "object" },
    { name: "status", type: "string", required: false, description: "Updated lifecycle status (ACTIVE, PAUSED, ARCHIVED, COMPLETED); null not allowed. ARCHIVED is a status here, not a substitute for delete." },
  ],
};

const fmeExperimentSettingsUpdateSchema: BodySchema = {
  description:
    "Partially update an Experiment's statistical & monitoring settings via JSON Merge Patch (RFC 7396). Omit a field to leave it unchanged. Applying any patch implicitly creates/updates the experiment-level override (source becomes EXPERIMENT_OVERRIDE). statisticalTestType/significanceThreshold/multipleComparisonCorrection/minimumSampleSize/reviewPeriod cannot be cleared with null (400 if attempted). varianceReduction can be cleared with null (resets to method NONE).",
  fields: [
    { name: "statisticalTestType", type: "string", required: false, description: "FIXED_HORIZON or SEQUENTIAL; null not allowed" },
    { name: "significanceThreshold", type: "number", required: false, description: "Between 0 and 1 inclusive; null not allowed" },
    { name: "multipleComparisonCorrection", type: "string", required: false, description: "NONE or GROUPWISE_HOCHBERG; null not allowed" },
    { name: "minimumSampleSize", type: "number", required: false, description: "Minimum per-treatment sample size; null not allowed" },
    { name: "reviewPeriod", type: "string", required: false, description: "ISO-8601 duration (e.g. \"PT336H\"); null not allowed" },
    { name: "varianceReduction", type: "object", required: false, description: "{method: NONE|CUPED}, or null to clear (resets to method NONE)" },
  ],
};

const fmeExperimentAlertingUpdateSchema: BodySchema = {
  description:
    "Set whether an Experiment is subscribed to significance-regression alerting via JSON Merge Patch (RFC 7396). isEnabled is required and cannot be null (400 if omitted or null).",
  fields: [
    { name: "isEnabled", type: "boolean", required: true, description: "true to subscribe the experiment to alert evaluation, false to unsubscribe" },
  ],
};

const fmeRbsUpdateDefinitionSchema: BodySchema = {
  description: "Update a rule-based segment definition in an environment. Rules use: {condition: {combiner: 'AND', matchers: [{type, attribute, ...}]}}. Matcher types: IN_LIST_STRING (strings:[]), GREATER_THAN_OR_EQUAL_NUMBER (number:N), LESS_THAN_OR_EQUAL_NUMBER (number:N), BETWEEN_NUMBER (between:{from,to}), BOOLEAN (bool:true/false), ON_DATE (date:ms), IN_SPLIT (depends:{splitName,treatment}). Combiner values: AND, OR.",
  fields: [
    { name: "title", type: "string", required: false, description: "Segment title" },
    { name: "comment", type: "string", required: false, description: "Comment about the change" },
    { name: "rules", type: "array", required: false, description: "Targeting rules. Each: {condition: {combiner: 'AND'|'OR', matchers: [{type: 'IN_LIST_STRING', attribute: 'field', strings: [...]}]}}", itemType: "object" },
    { name: "excludedKeys", type: "array", required: false, description: "User keys to exclude from the segment", itemType: "string" },
    { name: "excludedSegments", type: "array", required: false, description: "Segments to exclude. Each: {name: 'segment_name', type: 'standard_segment'|'rule_based_segment'}", itemType: "object" },
  ],
};

const fmeIdentityUpdateSchema: BodySchema = {
  description: "Update identity attributes. Body: {values: {attr: value}}. The 'values' object is a flat map of attribute names to values (e.g. {name: 'Display Name', plan: 'enterprise'}). Only provided attributes are updated; others are preserved.",
  fields: [
    { name: "values", type: "object", required: true, description: "Flat map of attribute names to values. Use 'name' key for display name. Only provided keys are updated." },
  ],
};

const fmeSegmentKeysUpdateSchema: BodySchema = {
  description: "Add keys to a standard segment. The Split Admin API only supports adding keys; removal requires the UI or a different API version.",
  fields: [
    { name: "add", type: "array", required: true, description: "Keys to add to the segment (string array of identity keys)", itemType: "string" },
    { name: "comment", type: "string", required: false, description: "Comment describing the change (metadata only, not sent to API)" },
  ],
};

const fmeRbsChangeRequestSchema: BodySchema = {
  description: "Create a change request for a rule-based segment definition",
  fields: [
    { name: "title", type: "string", required: true, description: "Change request title" },
    { name: "operationType", type: "string", required: true, description: "Change operation type (e.g. UPDATE)" },
    { name: "comment", type: "string", required: false, description: "Optional comment for the change request" },
    { name: "approvers", type: "array", required: false, description: "Email(s) of approver(s)", itemType: "string" },
    {
      name: "ruleBasedSegment", type: "object", required: true, description: "The segment definition to apply",
      fields: [
        { name: "title", type: "string", required: false, description: "Segment title" },
        { name: "rules", type: "array", required: false, description: "Targeting rules", itemType: "object" },
        { name: "excludedKeys", type: "array", required: false, description: "Keys to exclude", itemType: "string" },
        { name: "excludedSegments", type: "array", required: false, description: "Segments to exclude", itemType: "object" },
        { name: "comment", type: "string", required: false, description: "Segment comment" },
      ],
    },
  ],
};

function resolveNativeOnlyDefinitionRoute(
  input: Record<string, unknown>,
  operation: string,
  opts: { collection?: boolean; suffix?: string } = {},
) {
  const mode = resolveFmeDualMode(input, "fme_feature_flag_definition");
  if (mode.mode === "legacy") {
    throw new Error(
      `fme_feature_flag_definition.${operation}: Harness-native (org_id/project_id) only — pass org_id+project_id instead of workspace_id.`,
    );
  }

  if (opts.collection) {
    requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag_definition");
    return {
      path: "/fme/api/v4/feature-flag-definitions",
      product: "harness" as const,
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
    };
  }

  const flagName = encodePathSegment(
    requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag_definition"),
  );
  requireFmeIdentifier(input, "environment_id", "fme_feature_flag_definition");
  return {
    path: `/fme/api/v4/feature-flag-definitions/${flagName}${opts.suffix ?? ""}`,
    product: "harness" as const,
    scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
  };
}

// The legacy Split.io definition API (SplitExternal) is @JsonIgnoreProperties(ignoreUnknown = true),
// so prerequisites sent in workspace_id mode would be silently dropped with a 200 instead of
// rejected. Fail fast before any request is sent.
function fmeFeatureFlagDefinitionBody(input: Record<string, unknown>, operation: "create" | "update"): unknown {
  const prerequisites = (input.body as Record<string, unknown> | null | undefined)?.prerequisites;
  if (prerequisites !== undefined && !isFmeHarnessNativeSelected(input, "fme_feature_flag_definition")) {
    throw new Error(
      `fme_feature_flag_definition.${operation}: prerequisites requires org_id+project_id (not supported with deprecated workspace_id).`,
    );
  }
  return input.body;
}

export const featureFlagsToolset: ToolsetDefinition = {
  name: "feature-flags",
  displayName: "Feature Management & Experimentation",
  description:
    "Harness FME — feature flags, segments, environments, and rollout statuses. " +
    "Two mutually exclusive scoping modes: legacy workspace_id (Split.io API) or " +
    "Harness-native org_id+project_id. If you already have org_id and project_id, use " +
    "them directly and skip fme_workspace entirely — org/project fully identify scope " +
    "on their own; there is no need to look up a workspace first.",
  resources: [
    // ── FME Resources (Split.io API at https://api.split.io) ───────────
    // These use account scope to avoid injecting orgIdentifier/projectIdentifier
    // which Split.io does not use. Auth is via Bearer token (HARNESS_FME_API_KEY,
    // or a non-placeholder HARNESS_API_KEY fallback for self-hosted sessions).
    {
      resourceType: "fme_workspace",
      displayName: "FME Workspace",
      description:
        "Feature Management workspace — legacy Split.io concept only, used solely to discover a " +
        "workspace_id for other fme_* resources' deprecated legacy calls. Not used by Harness-native " +
        "calls at all: if you already have org_id and project_id, skip this resource entirely and " +
        "pass them directly to the fme_* resource you actually want. Supports list with pagination " +
        "(offset/size, default 20, max 1000).",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id"],
      product: "fme",
      listFilterFields: [
        { name: "offset", description: "Pagination offset for feature flag workspaces", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/internal/api/v2/workspaces",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_workspace.list")) {
              throw new Error(
                "fme_workspace: this resource has no Harness-native equivalent — it exists only to discover workspace_id values for the deprecated legacy contract.",
              );
            }
            logFmeDeprecation(
              "[DEPRECATION] fme_workspace: this resource and the workspace_id contract it supports are deprecated.",
            );
            return { path: "/internal/api/v2/workspaces" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            offset: "offset",
            size: "limit",
          },
          responseExtractor: passthrough,
          description: "List FME workspaces with pagination (offset and size params, max 1000)",
        },
      },
    },
    {
      resourceType: "fme_environment",
      displayName: "FME Environment",
      description:
        "Feature Management environment. Dual-mode list (workspace_id or org_id+project_id). get/create/update/delete are Harness-native only. Native create/update use isProduction (production accepted as an alias). Native PATCH is JSON Merge Patch; name and isProduction are not clearable. Name max 15 characters. Delete returns 400 hasDependents while SDK API keys (always created with a new env), flags, or segments remain.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "environment_id"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from harness_list resource_type=fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping." },
        { name: "offset", description: "Harness-native pagination offset (default 0)", type: "number" },
        { name: "limit", description: "Harness-native page size (default 100, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_environment");
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/environments/ws/${encodePathSegment(mode.workspaceId)}` };
            }
            return { path: "/fme/api/v4/environments", product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description: "List FME environments for a workspace (legacy) or org_id+project_id project (Harness-native). Native envelope {data, limit, offset, totalCount} is promoted to items/total; harness_list size maps to limit.",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => resolveNativeOnlyEnvironmentRoute(input, "get"),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description:
            "Get a single environment by environment_id (UUID from list). Harness-native only (org_id+project_id). MCP never supported workspace_id get.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => resolveNativeOnlyEnvironmentRoute(input, "create", { collection: true }),
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            const production = fmeEnvironmentProduction(body);
            return {
              name: body?.name,
              ...(production !== undefined ? { isProduction: production } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeEnvironmentCreateSchema,
          description:
            "Create an environment (Harness-native only). Body requires name (max 15 characters). Optional isProduction (CreateEnvironmentRequest). NG scope is not injected into the JSON.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => resolveNativeOnlyEnvironmentRoute(input, "update", { mergePatch: true }),
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            if (!body) return {};
            const production = fmeEnvironmentProduction(body);
            return {
              ...(typeof body.name === "string" ? { name: body.name } : {}),
              ...(production !== undefined ? { isProduction: production } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeEnvironmentUpdateSchema,
          description:
            "Update an environment by environment_id (Harness-native only). JSON Merge Patch on name and isProduction (not clearable).",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => resolveNativeOnlyEnvironmentRoute(input, "delete"),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeEnvironmentDeleteSchema,
          description:
            "Delete (archive) an environment by environment_id (Harness-native only). Returns 400 hasDependents while SDK API keys, flags, or segments still target it. Create via EnvironmentStarterKit always provisions client/server API keys, so a brand-new environment cannot be deleted until those keys are removed.",
        },
      },
    },
    {
      resourceType: "fme_feature_flag",
      displayName: "FME Feature Flag",
      description:
        "Feature flag. Dual-mode scoping: pass org_id+project_id (Harness-native, preferred — no " +
        "workspace lookup needed) or the deprecated workspace_id (Split.io API). Both modes support " +
        "list/get/create/delete/update/kill/restore/reallocate/archive/unarchive. List supports " +
        "filtering (name, tags, rollout_status_id) and pagination (offset/size, default 20, max 50).",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "feature_flag_name"],
      product: "fme",
      deepLinkTemplate: "/ng/account/{accountId}/module/fme/orgs/{org}/projects/{project}/feature-flags/{id}",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from harness_list resource_type=fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping." },
        { name: "offset", description: "Pagination offset for FME feature flags", type: "number" },
        { name: "rollout_status_id", description: "Filter by rollout status UUID (use fme_rollout_status to discover valid IDs)", type: "string" },
        { name: "name", description: "Filter flags by name (partial match)", type: "string" },
        { name: "tags", description: "Filter flags by tag", type: "string" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}` };
            }
            return { path: "/fme/api/v4/feature-flags", product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            offset: "offset",
            size: "limit",
            rollout_status_id: "rolloutStatus",
            name: "name",
            tags: "tag",
          },
          responseExtractor: fmeListExtract,
          description:
            "List feature flags by workspace_id (legacy, deprecated) or org_id+project_id (Harness-native), with filtering and pagination (offset and size params, max 50).",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}` };
            }
            return { path: `/fme/api/v4/feature-flags/${flagName}`, product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: fmeGetExtract,
          description: "Get a specific feature flag's metadata without requiring an environment (legacy: workspace_id; Harness-native: org_id+project_id).",
        },
        create: {
          method: "POST",
          path: "/internal/api/v2/splits/ws/{wsId}/trafficTypes/{trafficTypeId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            if (mode.mode === "harness_native") {
              return { path: "/fme/api/v4/feature-flags", product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/trafficTypes/${encodePathSegment(requireFmeIdentifier(input, "traffic_type_id", "fme_feature_flag"))}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { workspace_id: "wsId", traffic_type_id: "trafficTypeId" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            if (isFmeHarnessNativeSelected(input, "fme_feature_flag")) {
              const trafficType = (body?.trafficType ?? input.traffic_type_id ?? input.traffic_type ?? body?.traffic_type) as string | undefined;
              if (!trafficType) {
                throw new Error(
                  'fme_feature_flag.create: "trafficType" is required in Harness-native mode — pass body.trafficType, traffic_type_id, or traffic_type.',
                );
              }
              const name = body?.name ?? input.name;
              if (!name) {
                throw new Error(
                  'fme_feature_flag.create: "name" is required in Harness-native mode — pass body.name.',
                );
              }
              return {
                name,
                trafficType,
                ...(body?.description !== undefined ? { description: body.description } : {}),
                ...(body?.tags !== undefined ? { tags: normalizeFmeTags(body.tags) } : {}),
                ...(body?.owners !== undefined ? { owners: body.owners } : {}),
              };
            }
            return {
              name: body?.name ?? input.name,
              ...(body?.description || input.description ? { description: body?.description ?? input.description } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeFeatureFlagCreateSchema,
          description: "Create a feature flag. Legacy mode (workspace_id): requires workspace_id + traffic_type_id (get from fme_traffic_type); body: name, optional description (no tags/owners — use harness_update after creation). Harness-native mode (org_id+project_id): body requires name + trafficType (or pass traffic_type_id / traffic_type at top level), optional description/tags/owners.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}` };
            }
            return { path: `/fme/api/v4/feature-flags/${flagName}`, product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            if (!isFmeHarnessNativeSelected(input, "fme_feature_flag")) return undefined;
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeFeatureFlagDeleteSchema,
          description:
            "Delete a feature flag from a workspace (legacy) or org_id+project_id-scoped project (Harness-native). Blocked while active definitions or ACTIVE fme_experiment runs remain.",
        },
        update: {
          method: "PATCH",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flags/${flagName}`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
                headers: { "Content-Type": "application/merge-patch+json" },
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { workspace_id: "wsId", feature_flag_name: "featureFlagName" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            if (isFmeHarnessNativeSelected(input, "fme_feature_flag")) {
              // JSON Merge Patch (RFC 7396): omit a field to leave it unchanged, set it to update,
              // or (for description/tags/owners) set it to null/[] to clear it. rolloutStatus is
              // set-only — the backend rejects an explicit null for it.
              if (!body) return {};
              return {
                ...(body.description !== undefined ? { description: body.description } : {}),
                ...(body.tags !== undefined ? { tags: body.tags === null ? null : normalizeFmeTags(body.tags) } : {}),
                ...(body.owners !== undefined ? { owners: body.owners } : {}),
                ...(body.rolloutStatus !== undefined ? { rolloutStatus: body.rolloutStatus } : {}),
                ...pickTitleComment(body),
              };
            }
            if (!body) return [];
            const ops: Array<{ op: string; path: string; value: unknown }> = [];
            if (body.description !== undefined) {
              ops.push({ op: "replace", path: "/description", value: body.description });
            }
            if (body.tags !== undefined) {
              const rawTags = body.tags as unknown[];
              const tags = Array.isArray(rawTags)
                ? rawTags.map((t) => (typeof t === "string" ? { name: t } : t))
                : rawTags;
              ops.push({ op: "replace", path: "/tags", value: tags });
            }
            if (body.rolloutStatus !== undefined) {
              const rs = body.rolloutStatus as Record<string, unknown>;
              if (rs && rs.id) {
                ops.push({ op: "replace", path: "/rolloutStatus/id", value: rs.id });
              }
            }
            return ops;
          },
          responseExtractor: passthrough,
          description: "Update a feature flag's metadata. Legacy mode (workspace_id): description/tags/rolloutStatus via JSON Patch (RFC 6902) — provide fields directly, they're converted to patch ops automatically. Harness-native mode (org_id+project_id): description/tags/owners/rolloutStatus via JSON Merge Patch (RFC 7396) — omit a field to leave it unchanged, set it to update, or set description/tags/owners to null (or [] for tags/owners) to clear it; rolloutStatus is set-only (no null).",
          bodySchema: fmeFeatureFlagUpdateSchema,
        },
      },
      executeActions: {
        kill: {
          method: "PUT",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}/kill",
          methodBuilder: (input) => (isFmeHarnessNativeSelected(input, "fme_feature_flag") ? "POST" : "PUT"),
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flag-definitions/${flagName}/kill`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}/kill` };
          },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Kill (turn off) a feature flag in a specific environment. Requires feature_flag_name and environment_id, plus workspace_id (legacy) or org_id+project_id (Harness-native). Optional comment/title recorded with the change.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
        restore: {
          method: "PUT",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}/restore",
          methodBuilder: (input) => (isFmeHarnessNativeSelected(input, "fme_feature_flag") ? "POST" : "PUT"),
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flag-definitions/${flagName}/restore`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}/restore` };
          },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Restore (re-enable) a killed feature flag in a specific environment. Requires feature_flag_name and environment_id, plus workspace_id (legacy) or org_id+project_id (Harness-native). Optional comment/title recorded with the change.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
        reallocate: {
          method: "POST",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}/reallocate",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flag-definitions/${flagName}/reallocate`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}/reallocate` };
          },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Reallocate traffic across treatments for a feature flag in a specific environment, without a full targeting-rules update. Requires feature_flag_name and environment_id, plus workspace_id (legacy) or org_id+project_id (Harness-native). Optional comment/title recorded with the change.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
        archive: {
          method: "POST",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/archive",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flags/${flagName}/archive`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/archive` };
          },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { workspace_id: "wsId", feature_flag_name: "featureFlagName" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Archive a feature flag. Requires feature_flag_name, plus workspace_id (legacy) or org_id+project_id (Harness-native). Blocked by ACTIVE fme_experiment runs (parent_type='FEATURE_FLAG') and subject to OPA policy checks (409 on failure). Optional comment/title recorded with the change.",
          bodySchema: fmeFeatureFlagArchiveSchema,
        },
        unarchive: {
          method: "POST",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/unarchive",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flags/${flagName}/unarchive`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/unarchive` };
          },
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { workspace_id: "wsId", feature_flag_name: "featureFlagName" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Unarchive a previously archived feature flag. Requires feature_flag_name, plus workspace_id (legacy) or org_id+project_id (Harness-native). Returns 409 if the flag has dependent objects. Optional comment/title recorded with the change.",
          bodySchema: fmeFeatureFlagArchiveSchema,
        },
      },
    },
    {
      resourceType: "fme_feature_flag_definition",
      displayName: "FME Feature Flag Definition",
      description:
        "Detailed definition of a feature flag in a specific environment: treatments, rules, targeting, and traffic allocation. Create requires treatments, defaultTreatment, and defaultRule. Get/create/update: pass org_id+project_id (preferred) or the deprecated workspace_id. List/delete/kill/restore/reallocate: org_id+project_id only. Native list requires feature_flag_name and uses offset/limit (max 100); it does not take environment_id. Other ops require environment_id. Kill/restore/reallocate are the same actions as on fme_feature_flag; either resource works.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "environment_id", "feature_flag_name"],
      product: "fme",
      compactItem: compactFmeFeatureFlagDefinition,
      listFilterFields: [
        { name: "feature_flag_name", description: "Feature flag name whose definitions to list. Required.", required: true },
        { name: "offset", description: "Pagination offset (default 0)", type: "number" },
        { name: "limit", description: "Page size (default 100, max 100; overrides harness_list size)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => resolveNativeOnlyDefinitionRoute(input, "list", { collection: true }),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { feature_flag_name: "feature_flag_name", offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List feature flag definitions for a flag across environments (org_id+project_id only). Requires feature_flag_name. Pagination uses offset and limit (harness_list size maps to limit; pass compact=false to inspect rules and treatments). Killed definitions (isKilled: true) serve defaultTreatment rather than defaultRule; environments without a definition return 'control'. Do not pass environment_id.",
        },
        get: {
          method: "GET",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag_definition");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag_definition"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag_definition"));
            if (mode.mode === "harness_native") {
              return { path: `/fme/api/v4/feature-flag-definitions/${flagName}`, product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          responseExtractor: passthrough,
          description:
            "Get a feature flag definition in a specific environment (treatments, rules, default rule, traffic allocation). Native responses include prerequisites ({featureFlags: []} when none). Killed definitions (isKilled: true) serve defaultTreatment rather than defaultRule; environments without a definition return 404 and evaluate to 'control'. Requires feature_flag_name and environment_id. Pass org_id+project_id (preferred) or deprecated workspace_id.",
        },
        create: {
          method: "POST",
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag_definition");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag_definition"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag_definition"));
            if (mode.mode === "harness_native") {
              return { path: `/fme/api/v4/feature-flag-definitions/${flagName}`, product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => fmeFeatureFlagDefinitionBody(input, "create"),
          responseExtractor: passthrough,
          bodySchema: fmeFeatureFlagDefinitionCreateSchema,
          description:
            "Create a feature flag definition in a specific environment. Requires treatments (array of treatment objects), defaultTreatment (string matching a treatment name), and defaultRule (array of bucket objects). Optional: rules, baselineTreatment, trafficAllocation, comment; title and prerequisites are Harness-native only. Requires feature_flag_name and environment_id. Pass org_id+project_id (preferred) or deprecated workspace_id.",
        },
        update: {
          method: "PUT",
          methodBuilder: (input) => (isFmeHarnessNativeSelected(input, "fme_feature_flag_definition") ? "PATCH" : "PUT"),
          path: "/internal/api/v2/splits/ws/{wsId}/{featureFlagName}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_feature_flag_definition");
            const flagName = encodePathSegment(requireFmeIdentifier(input, "feature_flag_name", "fme_feature_flag_definition"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_feature_flag_definition"));
            if (mode.mode === "harness_native") {
              return {
                path: `/fme/api/v4/feature-flag-definitions/${flagName}`,
                product: "harness",
                scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
                headers: { "Content-Type": "application/merge-patch+json" },
              };
            }
            return { path: `/internal/api/v2/splits/ws/${encodePathSegment(mode.workspaceId)}/${flagName}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: {
            workspace_id: "wsId",
            feature_flag_name: "featureFlagName",
            environment_id: "environmentId",
          },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => fmeFeatureFlagDefinitionBody(input, "update"),
          responseExtractor: passthrough,
          bodySchema: fmeFeatureFlagDefinitionUpdateSchema,
          description:
            "Update a feature flag definition in a specific environment (treatments, rules, default rule, traffic allocation, baseline treatment). Requires feature_flag_name and environment_id. Pass org_id+project_id (preferred) or deprecated workspace_id. Native update is JSON Merge Patch: omit a field to leave it unchanged; treatments/rules/defaultRule are omit-to-keep but reject explicit null (not clearable). prerequisites: omit to keep, {featureFlags: []} to clear, full list to replace. Legacy update is a full replace.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => resolveNativeOnlyDefinitionRoute(input, "delete"),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeFeatureFlagDefinitionDeleteSchema,
          description:
            "Delete a feature flag definition in an environment (org_id+project_id only). Requires feature_flag_name and environment_id.",
        },
      },
      executeActions: {
        kill: {
          method: "POST",
          path: "",
          routeResolver: (input) => resolveNativeOnlyDefinitionRoute(input, "kill", { suffix: "/kill" }),
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Kill (turn off) a feature flag definition in an environment (org_id+project_id only). Requires feature_flag_name and environment_id. Optional body comment/title. Same action as fme_feature_flag kill.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
        restore: {
          method: "POST",
          path: "",
          routeResolver: (input) => resolveNativeOnlyDefinitionRoute(input, "restore", { suffix: "/restore" }),
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Restore a killed feature flag definition in an environment (org_id+project_id only). Requires feature_flag_name and environment_id. Optional body comment/title. Same action as fme_feature_flag restore.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
        reallocate: {
          method: "POST",
          path: "",
          routeResolver: (input) => resolveNativeOnlyDefinitionRoute(input, "reallocate", { suffix: "/reallocate" }),
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = (input.body as Record<string, unknown> | undefined) ?? {};
            return {
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
            };
          },
          responseExtractor: fmeActionExtract,
          actionDescription:
            "Reallocate traffic across treatments for a feature flag definition in an environment (org_id+project_id only). Requires feature_flag_name and environment_id. Optional body comment/title. Same action as fme_feature_flag reallocate.",
          bodySchema: fmeFeatureFlagKillRestoreReallocateSchema,
        },
      },
    },
    {
      resourceType: "fme_rollout_status",
      displayName: "FME Rollout Status",
      description:
        "Rollout status definitions (e.g. Killed, Permanent, Ramping). Dual-mode: pass org_id+project_id (preferred) or the deprecated workspace_id. Use harness_list to discover rollout_status_id UUIDs for filtering fme_feature_flag lists. Pagination uses offset/limit (max 100; harness_list size maps to limit).",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping." },
        { name: "offset", description: "Harness-native pagination offset (default 0)", type: "number" },
        { name: "limit", description: "Harness-native page size (default 100, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rollout_status");
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/rolloutStatuses/ws/${encodePathSegment(mode.workspaceId)}` };
            }
            return { path: "/fme/api/v4/rollout-statuses", product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List rollout statuses. Pass org_id+project_id (preferred) or deprecated workspace_id. Optional offset/limit (harness_list size maps to limit).",
        },
      },
    },
    // ── FME Rule-Based Segments ───────────────────────────────────────────
    {
      resourceType: "fme_rule_based_segment",
      displayName: "(Deprecated) FME Rule-Based Segment",
      description:
        "Deprecated — use fme_segment instead for new integrations. Rule-based segment in a workspace. Supports list, get, create (requires traffic_type_id), and delete via the legacy workspace_id contract only — org_id+project_id (Harness-native) is rejected on every operation here in favor of fme_segment. Create requires traffic_type_id passed via params.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "segment_name"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from fme_workspace). This resource only supports the legacy workspace_id contract; use fme_segment for Harness-native org_id+project_id scoping." },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment.list: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "List all rule-based segments in a workspace",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment.get: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_rule_based_segment"));
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}/${segmentName}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a rule-based segment by name (workspace-level metadata)",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment.create: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}/trafficTypes/${encodePathSegment(requireFmeIdentifier(input, "traffic_type_id", "fme_rule_based_segment"))}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              name: body?.name ?? input.name,
              ...(body?.description || input.description ? { description: body?.description ?? input.description } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeRbsCreateSchema,
          description: "Create a rule-based segment. Pass traffic_type_id via params. Body requires name, optional description.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment.delete: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_rule_based_segment"));
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}/${segmentName}` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: passthrough,
          description: "Delete a rule-based segment from a workspace. Environment-level configs must be removed separately.",
        },
      },
    },
    {
      resourceType: "fme_rule_based_segment_definition",
      displayName: "(Deprecated) FME Rule-Based Segment Definition",
      description:
        "Deprecated — use fme_segment_definition instead for new integrations. Environment-specific definition of a rule-based segment, including targeting rules, exclusions, and matchers. Supports list (by environment), update, and enable/disable/change_request execute actions.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "environment_id", "segment_name"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping." },
        { name: "environment_id", description: "FME environment ID (get from fme_environment)", required: true },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/internal/api/v2/rule-based-segments/ws/{wsId}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment_definition");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment_definition.list: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment_definition instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_rule_based_segment_definition"));
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { workspace_id: "wsId", environment_id: "environmentId" },
          responseExtractor: passthrough,
          description: "List rule-based segment definitions in a specific environment",
        },
        update: {
          method: "PUT",
          path: "/internal/api/v2/rule-based-segments/ws/{wsId}/{rbSegmentName}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment_definition");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment_definition.update: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment_definition instead.",
              );
            }
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_rule_based_segment_definition"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_rule_based_segment_definition"));
            return { path: `/internal/api/v2/rule-based-segments/ws/${encodePathSegment(mode.workspaceId)}/${segmentName}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { workspace_id: "wsId", segment_name: "rbSegmentName", environment_id: "environmentId" },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          bodySchema: fmeRbsUpdateDefinitionSchema,
          description: "Update a rule-based segment definition in an environment (rules, exclusions, matchers)",
        },
      },
      executeActions: {
        enable: {
          method: "POST",
          path: "/internal/api/v2/rule-based-segments/{environmentId}/{rbSegmentName}",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_rule_based_segment_definition.enable")) {
              throw new Error(
                "fme_rule_based_segment_definition.enable: Harness-native (org_id/project_id) mode is not supported on this deprecated resource, and fme_segment_definition has no enable equivalent either — pass environment_id/segment_name (legacy contract) instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_rule_based_segment_definition"));
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_rule_based_segment_definition"));
            return { path: `/internal/api/v2/rule-based-segments/${environmentId}/${segmentName}` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { environment_id: "environmentId", segment_name: "rbSegmentName" },
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          bodySchema: { description: "No body fields required — sends an empty object to activate the segment", fields: [] },
          actionDescription: "Enable (activate) a rule-based segment in a specific environment. Creates an empty definition that can then be configured via update.",
        },
        disable: {
          method: "DELETE",
          path: "/internal/api/v2/rule-based-segments/{environmentId}/{rbSegmentName}",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_rule_based_segment_definition.disable")) {
              throw new Error(
                "fme_rule_based_segment_definition.disable: Harness-native (org_id/project_id) mode is not supported on this deprecated resource, and fme_segment_definition has no disable equivalent either — pass environment_id/segment_name (legacy contract) instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_rule_based_segment_definition"));
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_rule_based_segment_definition"));
            return { path: `/internal/api/v2/rule-based-segments/${environmentId}/${segmentName}` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { environment_id: "environmentId", segment_name: "rbSegmentName" },
          responseExtractor: passthrough,
          actionDescription: "Disable (remove) a rule-based segment from a specific environment. Workspace-level metadata is preserved.",
          bodySchema: {
            description: "No body required for this action.",
            fields: [],
          },
        },
        change_request: {
          method: "POST",
          path: "/internal/api/v2/changeRequests/ws/{wsId}/environments/{environmentId}",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_rule_based_segment_definition");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_rule_based_segment_definition.change_request: Harness-native (org_id/project_id) mode is not supported on this deprecated resource, and fme_segment_definition has no change_request equivalent either — pass workspace_id (deprecated) instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_rule_based_segment_definition"));
            return { path: `/internal/api/v2/changeRequests/ws/${encodePathSegment(mode.workspaceId)}/environments/${environmentId}` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { workspace_id: "wsId", environment_id: "environmentId" },
          bodyBuilder: (input) => ({
            ruleBasedSegment: input.ruleBasedSegment ?? input.rule_based_segment,
            operationType: input.operationType ?? input.operation_type,
            title: input.title,
            ...(input.comment ? { comment: input.comment } : {}),
            ...(input.approvers ? { approvers: input.approvers } : {}),
          }),
          responseExtractor: passthrough,
          bodySchema: fmeRbsChangeRequestSchema,
          actionDescription: "Submit a change request for a rule-based segment definition. Requires title, operationType, and ruleBasedSegment. Supports approvers for approval flow. Subject to governance rules (OPA policies).",
        },
      },
    },
    // ── FME SDK API Keys ──────────────────────────────────────────────────
    {
      resourceType: "fme_sdk_api_key",
      displayName: "FME SDK API Key",
      description:
        "Server-side or client-side SDK credential in one environment, using Harness-native org_id+project_id scope. Create and delete require params.environment_id; list and delete never return the credential, and create returns it once.",
      toolset: "feature-flags",
      scope: "project",
      scopeOptional: true,
      identifierFields: ["environment_id", "sdk_api_key_name"],
      compactItem: compactFmeSdkApiKey,
      listFilterFields: [
        { name: "environment_id", description: "Filter to one environment. Pass in params; required for create and delete." },
        { name: "type", description: "Optional key-type filter: SERVER_SIDE | CLIENT_SIDE. Omit to return both.", enum: ["SERVER_SIDE", "CLIENT_SIDE"] },
        { name: "offset", description: "Pagination offset (default 0). If omitted, harness_list page maps to page × limit.", type: "number" },
        { name: "limit", description: "Page size (default 20, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input, config) => resolveNativeOnlySdkApiKeyRoute(input, config, { collection: true, environmentRequired: false }),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          inputNormalizer: applyFmeSdkApiKeyListPaging,
          queryParams: { environment_id: "environment_id", type: "type", offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description: "List server-side and client-side SDK API keys with non-sensitive metadata. Optional environment_id, type, offset, and limit. Without environment_id, view permission is required on every environment in the project (else 403); pass environment_id to avoid that requirement.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input, config) => resolveNativeOnlySdkApiKeyRoute(input, config, { collection: true }),
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          paramsSchema: fmeSdkApiKeyWriteParamsSchema,
          queryParams: { environment_id: "environment_id" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              name: body?.name,
              type: body?.type,
              ...(body?.title !== undefined ? { title: body.title } : {}),
              ...(body?.comment !== undefined ? { comment: body.comment } : {}),
            };
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeSdkApiKeyCreateSchema,
          description: "Create an SDK API key with environment_id in params. Body requires name and type (SERVER_SIDE or CLIENT_SIDE). Optional title is limited to 120 characters and comment to 480. Returns the generated credential only once. Returns 402 when the account is in read-only mode. Can return 404 when the SDK-key write gate is off. Names are unique across the account, so 409 can come from another project.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input, config) => resolveNativeOnlySdkApiKeyRoute(input, config),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          confirmNote: fmeSdkApiKeyDeleteNote,
          confirmPrefetch: fmeSdkApiKeyDeleteScopePrefetch,
          paramsSchema: fmeSdkApiKeyWriteParamsSchema,
          queryParams: { environment_id: "environment_id" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              ...(body?.title !== undefined ? { title: body.title } : {}),
              ...(body?.comment !== undefined ? { comment: body.comment } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeSdkApiKeyDeleteSchema,
          description: "Delete an SDK API key by sdk_api_key_name with environment_id in params. Ambiguous duplicate names in that environment return 400 without mutation. Can return 404 when the SDK-key write gate is off.",
        },
      },
    },
    // ── FME Traffic Types ─────────────────────────────────────────────────
    {
      resourceType: "fme_traffic_type",
      displayName: "FME Traffic Type",
      description:
        "Traffic type (e.g. 'user', 'account'). Dual-mode: pass org_id+project_id (preferred) or the deprecated workspace_id. create/delete require org_id+project_id. Use harness_list to discover traffic_type_id / name values for flag and segment create. Pagination uses offset/limit (max 100; harness_list size maps to limit).",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "traffic_type_id"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "FME workspace ID (get from fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping." },
        { name: "offset", description: "Harness-native pagination offset (default 0)", type: "number" },
        { name: "limit", description: "Harness-native page size (default 100, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_traffic_type");
            if (mode.mode === "legacy") {
              return { path: `/internal/api/v2/trafficTypes/ws/${encodePathSegment(mode.workspaceId)}` };
            }
            return { path: "/fme/api/v4/traffic-types", product: "harness", scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List traffic types. Pass org_id+project_id (preferred) or deprecated workspace_id. Optional offset/limit (harness_list size maps to limit).",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => resolveNativeOnlyTrafficTypeRoute(input, "create", { collection: true }),
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return { name: body?.name };
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeTrafficTypeCreateSchema,
          description:
            "Create a traffic type in a project (org_id+project_id). Body requires name (max 50, ^[a-z][a-z0-9\\-_]*$). Returns {id, name, governance}. " +
            "400 for an invalid or reserved name, or when the project already has its limit of traffic types (10 by default); " +
            "402 when the limit is enforced by the account plan; 409 when the name already exists in the project.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => resolveNativeOnlyTrafficTypeRoute(input, "delete"),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: fmeV4EntityExtract,
          description:
            "Delete a traffic type by traffic_type_id (org_id+project_id). 404 when it does not exist in the project or was already deleted; " +
            "409 hasDependents while feature flags, segments, large segments, rule-based segments, or metrics still use it.",
        },
      },
    },
    // ── FME Attributes (Harness-native) ───────────────────────────────────
    {
      resourceType: "fme_attribute",
      displayName: "FME Attribute",
      description:
        "Traffic-type attribute schema (ID, display name, data type, searchability, suggested values), Harness-native only (org_id+project_id, no workspace_id). Supports list, get, create, update (JSON Merge Patch), and delete; list/get/update/delete require traffic_type (name or ID) and create takes body.trafficType.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["attribute_id"],
      entityIndexQualifier: fmeAttributeEntityIndexQualifier,
      compactItem: compactFmeAttribute,
      listFilterFields: [
        { name: "traffic_type", description: "Required. Traffic type name or ID (discover with fme_traffic_type).", required: true },
        { name: "name", description: "Optional case-insensitive prefix on attribute ID (max 200 characters)." },
        { name: "offset", description: "Pagination offset (default 0). If omitted, harness_list page maps to page × limit; explicit offset wins.", type: "number" },
        { name: "limit", description: "Page size (default 20, max 100; harness_list size maps here and explicit limit wins)", type: "number" },
      ],
      diagnosticHint:
        "Pass org_id+project_id (workspace_id is rejected), resource_id as the attribute ID, and traffic_type (name or ID from fme_traffic_type) in filters for list or params for get/update/delete; create takes body.trafficType. " +
        "A 404 can mean the attribute does not exist, or the traffic type does not exist or is archived, in this project, the caller lacks VIEW on the traffic type (get/update/delete hide it as 404, while list/create return 403), " +
        "the FME public v4 API is not enabled for the account, or the route is not deployed on this cluster; no MCP setting changes this. 402 on a write means the account is in read-only mode.",
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input, config) => resolveFmeAttributeRoute(input, config, "list", { collection: true }),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          inputNormalizer: applyFmeAttributeListPaging,
          queryParams: { traffic_type: "traffic_type", search_term: "name", name: "name", offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List attributes of one traffic type in ID order with an exact total. Requires filters.traffic_type. Optional filters.name (or search_term) is a case-insensitive prefix on attribute ID; offset and limit paginate (harness_list page maps to offset = page × limit and size maps to limit; explicit offset and limit win). Compact items omit suggestedValues; use compact=false or get.",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input, config) => resolveFmeAttributeRoute(input, config, "get"),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { ...FME_ATTRIBUTE_TRAFFIC_TYPE_QUERY_PARAMS },
          paramsSchema: fmeAttributeParamsSchema,
          responseExtractor: passthrough,
          description: "Get one attribute by ID, including suggestedValues. Requires params.traffic_type (name or ID).",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input, config) => resolveFmeAttributeRoute(input, config, "create", { collection: true }),
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          userFixableStatuses: [409],
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            const out: Record<string, unknown> = { id: body?.id, trafficType: body?.trafficType };
            for (const field of FME_ATTRIBUTE_CREATE_OPTIONAL_FIELDS) {
              if (body?.[field] !== undefined) out[field] = body[field];
            }
            return out;
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeAttributeCreateSchema,
          description:
            "Create an attribute. Body requires id and trafficType (name or ID); optional displayName, description, dataType, isSearchable, suggestedValues, title, comment. Returns the attribute with governance. 409 resourceAlreadyExists when the ID already exists on that traffic type (nothing is overwritten); 402 when the account is read-only.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input, config) => ({
            ...resolveFmeAttributeRoute(input, config, "update"),
            headers: { "Content-Type": "application/merge-patch+json" },
          }),
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          supportsCodePatch: false,
          queryParams: { ...FME_ATTRIBUTE_TRAFFIC_TYPE_QUERY_PARAMS },
          paramsSchema: fmeAttributeParamsSchema,
          bodyBuilder: (input) => input.body ?? {},
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeAttributeUpdateSchema,
          description:
            "Update an attribute with a JSON Merge Patch body sent unchanged. Requires params.traffic_type. Omitted fields are kept; {} or an identical patch returns the attribute unchanged. dataType changes do not convert values already stored on identities.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input, config) => resolveFmeAttributeRoute(input, config, "delete"),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          confirmNote: fmeAttributeDeleteNote,
          queryParams: { ...FME_ATTRIBUTE_TRAFFIC_TYPE_QUERY_PARAMS },
          paramsSchema: fmeAttributeParamsSchema,
          bodyBuilder: (input) => {
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeAttributeDeleteSchema,
          description:
            "Delete an attribute by ID. Requires params.traffic_type; optional title/comment go in params.body. Stored identity values are removed asynchronously and targeting rules are not changed. Returns governance only; a repeat delete returns 404.",
        },
      },
    },
    // ── FME Identities / Targets ──────────────────────────────────────────
    {
      resourceType: "fme_identity",
      displayName: "FME Identity",
      description:
        "Identity (target) in an environment. Create or update identities to manage display name aliases and custom attributes. Requires traffic_type_id and environment_id. Note: the Split Admin API does not support listing or getting individual identities — use create (batch upsert) and update (PATCH single key).",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["traffic_type_id", "environment_id", "key"],
      product: "fme",
      operations: {
        create: {
          method: "POST",
          path: "/internal/api/v2/trafficTypes/{trafficTypeId}/environments/{environmentId}/identities",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_identity.create")) {
              throw new Error(
                "fme_identity.create: Harness-native (org_id/project_id) mode not yet implemented for this operation — pass traffic_type_id/environment_id (current contract) instead.",
              );
            }
            const trafficTypeId = encodePathSegment(requireFmeIdentifier(input, "traffic_type_id", "fme_identity"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_identity"));
            return { path: `/internal/api/v2/trafficTypes/${trafficTypeId}/environments/${environmentId}/identities` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { traffic_type_id: "trafficTypeId", environment_id: "environmentId" },
          paramsSchema: {
            fields: [
              { name: "org_id", required: false, description: "Optional — pass together with project_id to select the (not yet implemented) Harness-native mode instead of the current contract." },
              { name: "project_id", required: false, description: "Optional — pass together with org_id to select the (not yet implemented) Harness-native mode instead of the current contract." },
            ],
          },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body;
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              throw new Error("fme_identity create requires body.items with at least one identity.");
            }
            const items = (body as Record<string, unknown>).items;
            if (!Array.isArray(items) || items.length === 0) {
              throw new Error("fme_identity create requires body.items with at least one identity.");
            }
            return items;
          },
          responseExtractor: passthrough,
          bodySchema: {
            description: "Batch create/upsert identities. Provide {items: [{key, values}]} where each item has a 'key' (string identifier) and 'values' (object of attribute name-value pairs, e.g. {name: 'Display Name', company: 'Acme'}).",
            fields: [
              { name: "items", type: "array", required: true, description: "Array of identity objects. Each must have 'key' (string) and 'values' (object mapping attribute names to values, e.g. {name: 'Display Name', company: 'Acme'})", itemType: "object" },
            ],
          },
          description: "Create or upsert identities in batch. Body: {items: [{key, values}]}. Returns created/updated objects and any failures.",
        },
        update: {
          method: "PATCH",
          path: "/internal/api/v2/trafficTypes/{trafficTypeId}/environments/{environmentId}/identities/{key}",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_identity.update")) {
              throw new Error(
                "fme_identity.update: Harness-native (org_id/project_id) mode not yet implemented for this operation — pass traffic_type_id/environment_id (current contract) instead.",
              );
            }
            const trafficTypeId = encodePathSegment(requireFmeIdentifier(input, "traffic_type_id", "fme_identity"));
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_identity"));
            const key = encodePathSegment(requireFmeIdentifier(input, "key", "fme_identity"));
            return { path: `/internal/api/v2/trafficTypes/${trafficTypeId}/environments/${environmentId}/identities/${key}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { traffic_type_id: "trafficTypeId", environment_id: "environmentId", key: "key" },
          paramsSchema: {
            fields: [
              { name: "org_id", required: false, description: "Optional — pass together with project_id to select the (not yet implemented) Harness-native mode instead of the current contract." },
              { name: "project_id", required: false, description: "Optional — pass together with org_id to select the (not yet implemented) Harness-native mode instead of the current contract." },
            ],
          },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          bodySchema: fmeIdentityUpdateSchema,
          description: "Update an identity's display name alias and/or custom attributes. Uses PATCH — only provided fields are changed.",
        },
      },
    },
    // ── FME Standard Segments ─────────────────────────────────────────────
    {
      resourceType: "fme_standard_segment",
      displayName: "(Deprecated) FME Standard Segment",
      description:
        "Deprecated — use fme_segment instead for new integrations. Standard (static list) segment in a workspace. List all segments to see names, descriptions, and member counts, via the legacy workspace_id contract only — org_id+project_id (Harness-native) is rejected on every operation here in favor of fme_segment. For member management, use fme_segment_keys.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["workspace_id", "segment_name"],
      product: "fme",
      listFilterFields: [
        { name: "workspace_id", description: "Workspace ID (get from fme_workspace). This resource only supports the legacy workspace_id contract; use fme_segment for Harness-native org_id+project_id scoping." },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_standard_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_standard_segment.list: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            return { path: `/internal/api/v2/segments/ws/${encodePathSegment(mode.workspaceId)}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "List all standard segments in a workspace. Returns segment name, description, and creation metadata.",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            const mode = resolveFmeDualMode(input, "fme_standard_segment");
            if (mode.mode === "harness_native") {
              throw new Error(
                "fme_standard_segment.get: Harness-native (org_id/project_id) mode is not supported on this deprecated resource — use fme_segment instead.",
              );
            }
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_standard_segment"));
            return { path: `/internal/api/v2/segments/ws/${encodePathSegment(mode.workspaceId)}/${segmentName}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a standard segment's metadata by name.",
        },
      },
    },
    {
      resourceType: "fme_segment",
      displayName: "FME Segment",
      description:
        "FME segment (STANDARD, LARGE, or RULE_BASED). Harness-native only (org_id+project_id). Supports list, get, create, update, and delete. list/get/update/delete require segment_type (one kind per call). Create requires name, trafficType, and segmentType. Update changes description, tags, and owners. Delete enforces 400 hasDependents server-side; FME v4 has no reverse-dependency query endpoint for membership edits.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["segment_name"],
      compactItem: compactFmeSegment,
      listFilterFields: [
        { name: "segment_type", description: "Required. One kind per list call: STANDARD | LARGE | RULE_BASED.", enum: [...FME_SEGMENT_KINDS], required: true },
        { name: "status", description: "Optional list filter: ACTIVE | ARCHIVED. Omit for the default.", enum: [...FME_SEGMENT_STATUSES] },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "limit", description: "Page size (max 100, default 100; overrides harness_list size)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment");
            applyFmeSegmentTypeQuery(input, "list");
            applyFmeOptionalStatusQuery(input, "fme_segment", "list");
            return { path: "/fme/api/v4/segments" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { segment_type: "segment_type", status: "status", offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description: "List segments of one kind. Requires filters.segment_type (STANDARD | LARGE | RULE_BASED). Optional filters.status (ACTIVE | ARCHIVED), offset, and limit (harness_list size maps to limit).",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment");
            applyFmeSegmentTypeQuery(input, "get");
            const segmentName = encodePathSegment(
              requireFmeIdentifier(input, "segment_name", "fme_segment"),
            );
            return { path: `/fme/api/v4/segments/${segmentName}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { ...FME_SEGMENT_TYPE_QUERY_PARAMS },
          paramsSchema: fmeSegmentTypeParamsSchema,
          responseExtractor: passthrough,
          description: "Get a segment by name. Requires params.segment_type (STANDARD | LARGE | RULE_BASED).",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment");
            applyFmeSegmentTypeQuery(input, "delete");
            const segmentName = encodePathSegment(
              requireFmeIdentifier(input, "segment_name", "fme_segment"),
            );
            return { path: `/fme/api/v4/segments/${segmentName}` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          queryParams: { ...FME_SEGMENT_TYPE_QUERY_PARAMS },
          paramsSchema: fmeSegmentTypeParamsSchema,
          bodyBuilder: (input) => {
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDeleteSchema,
          description:
            "Delete a segment by name. Requires params.segment_type (STANDARD | LARGE | RULE_BASED). Returns 400 hasDependents if any environment definition or flag still references it — delete definitions (after clearing keys) first.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment");
            return { path: "/fme/api/v4/segments" };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            const trafficType = body?.trafficType as string | undefined;
            const segmentType = resolveFmeCreateSegmentType(body);
            return {
              name: body?.name,
              trafficType,
              segmentType,
              ...(body?.description !== undefined ? { description: body.description } : {}),
              ...(body?.tags !== undefined ? { tags: normalizeFmeTags(body.tags) } : {}),
              ...(body?.owners !== undefined ? { owners: body.owners } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentCreateSchema,
          description: "Create a new segment. Body requires name + trafficType + segmentType (STANDARD | LARGE | RULE_BASED). Optional description, tags, owners.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment");
            applyFmeSegmentTypeQuery(input, "update");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment"));
            return {
              path: `/fme/api/v4/segments/${segmentName}`,
              headers: { "Content-Type": "application/merge-patch+json" },
            };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          queryParams: { ...FME_SEGMENT_TYPE_QUERY_PARAMS },
          paramsSchema: fmeSegmentTypeParamsSchema,
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            if (!body) return {};
            return {
              ...(body.description !== undefined ? { description: body.description } : {}),
              ...(body.tags !== undefined ? { tags: body.tags === null ? null : normalizeFmeTags(body.tags) } : {}),
              ...(body.owners !== undefined ? { owners: body.owners } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentUpdateSchema,
          description:
            "Update a segment's description, tags, and/or owners. Requires params.segment_type (STANDARD | LARGE | RULE_BASED). Omit a field to leave it unchanged; set description/tags/owners to null (or [] for tags/owners) to clear.",
        },
      },
    },
    // ── FME Segment Definition (Harness-native) ──
    {
      resourceType: "fme_segment_definition",
      displayName: "FME Segment Definition",
      description:
        "Environment-specific segment definition. Harness-native only (org_id+project_id). list, get, create, update (description), delete, and execute list_keys/add_keys/remove_keys (STANDARD keys only; RULE_BASED matcher bodies are not exposed on v4). Delete fails with hasDependents while keys remain.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["segment_name", "environment_id"],
      compactItem: compactFmeSegmentDefinition,
      listFilterFields: [
        { name: "environment_id", description: "FME environment ID (get from fme_environment)", required: true },
        { name: "status", description: "Optional list filter: ACTIVE | ARCHIVED.", enum: [...FME_SEGMENT_STATUSES] },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "limit", description: "Page size (max 100, default 100; overrides harness_list size)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            applyFmeOptionalStatusQuery(input, "fme_segment_definition", "list");
            return { path: "/fme/api/v4/segment-definitions" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { environment_id: "environment_id", status: "status", offset: "offset", size: "limit", limit: "limit" },
          responseExtractor: fmeV4PaginatedListExtract,
          description: "List segment definitions in an environment, with pagination (offset/limit, max 100; harness_list size maps to limit) and an optional status filter.",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            return { path: `/fme/api/v4/segment-definitions/${segmentName}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { environment_id: "environment_id" },
          responseExtractor: passthrough,
          description: "Get a single segment definition by name in an environment.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            return { path: `/fme/api/v4/segment-definitions/${segmentName}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              ...(body?.description !== undefined ? { description: body.description } : {}),
              ...pickTitleComment(body),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDefinitionCreateSchema,
          description: "Create a segment definition in an environment. Omit the description (or send an empty body) to create an empty/default shell.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            return { path: `/fme/api/v4/segment-definitions/${segmentName}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          queryParams: { environment_id: "environment_id" },
          headers: { "Content-Type": "application/merge-patch+json" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            if (!body || !("description" in body)) return {};
            return { description: body.description };
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDefinitionUpdateSchema,
          description: "Update a segment definition's description — the only mutable field. Omit description to leave it unchanged, pass null to clear it, or a string to set it.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            return { path: `/fme/api/v4/segment-definitions/${segmentName}` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const picked = pickTitleComment(input.body);
            return Object.keys(picked).length > 0 ? picked : undefined;
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDefinitionDeleteSchema,
          description:
            "Delete a segment definition from an environment. Returns 400 hasDependents while membership keys remain — remove_keys (or add_keys with replace=true and empty keys) first.",
        },
      },
      executeActions: {
        list_keys: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            requireFmeIdentifier(input, "environment_id", "fme_segment_definition");
            return { path: `/fme/api/v4/segment-definitions/${segmentName}/keys` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          paramsSchema: { fields: segmentKeyParams },
          queryParams: { environment_id: "environment_id", offset: "offset", limit: "limit" },
          responseExtractor: passthrough,
          actionDescription:
            "List membership keys for a segment definition in an environment. Requires org_id, project_id, segment_name, and environment_id. Pagination: offset and limit (default 100, max 100).",
        },
        add_keys: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            requireFmeIdentifier(input, "environment_id", "fme_segment_definition");
            return { path: `/fme/api/v4/segment-definitions/${segmentName}/keys` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry", destructiveWhen: "replace" },
          validateInput: (input) => validateSegmentKeys(input, "add_keys"),
          confirmNote: (input) => input.replace === true || input.replace === "true"
            ? "Replace the entire segment membership. Any key not in the new set will be removed."
            : undefined,
          skipScopeBodyInjection: true,
          paramsSchema: {
            fields: [
              ...segmentKeyParams,
              { name: "replace", required: false, description: "Boolean. True replaces all membership; false (default) appends." },
            ],
          },
          queryParams: { environment_id: "environment_id", replace: "replace" },
          bodyBuilder: fmeSegmentDefinitionKeysBody,
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDefinitionKeysAddSchema,
          actionDescription:
            "Add membership keys to a segment definition. Requires org_id, project_id, segment_name, environment_id, and body.keys. Pass replace=true for destructive full replacement (empty keys clear all members). Optional body comment/title.",
        },
        remove_keys: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_segment_definition");
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_definition"));
            requireFmeIdentifier(input, "environment_id", "fme_segment_definition");
            return { path: `/fme/api/v4/segment-definitions/${segmentName}/keys/remove` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { environment_id: "environment_id" },
          paramsSchema: { fields: segmentKeyParams },
          validateInput: (input) => validateSegmentKeys(input, "remove_keys"),
          bodyBuilder: fmeSegmentDefinitionKeysBody,
          responseExtractor: passthrough,
          bodySchema: fmeSegmentDefinitionKeysRemoveSchema,
          actionDescription:
            "Remove membership keys from a segment definition. Requires org_id, project_id, segment_name, environment_id, and body.keys with at least one key. Optional body comment/title.",
        },
      },
    },
    {
      resourceType: "fme_metric",
      displayName: "FME Metric",
      description:
        "An FME metric definition — name, traffic type, aggregation, format, spread, base event " +
        "types, filters, cap, tags and owners. Harness-native only (org_id + project_id; no legacy " +
        "workspace_id support). Supports list, get, create, update, and delete.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["metric_id"],
      listFilterFields: [
        { name: "name", description: "Filter by name (substring, case-insensitive)" },
        { name: "traffic_type_id", description: "Filter by traffic type ID (get from fme_traffic_type)" },
        { name: "event_type_ids", description: "Filter by base event type IDs" },
        { name: "tags", description: "Filter by tag names" },
        { name: "ids", description: "Filter to specific metric IDs" },
        { name: "categories", description: "Category names, case-insensitive; matches metrics in any of them." },
        { name: "sort_order", description: "Sort direction by name", enum: ["ASCENDING", "DESCENDING"] },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "limit", description: "Page size (max 100, default 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_metric");
            return { path: "/fme/api/v4/metrics" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            name: "name",
            traffic_type_id: "traffic_type_id",
            event_type_ids: "event_type_ids",
            tags: "tags",
            ids: "ids",
            categories: "categories",
            sort_order: "sort_order",
            offset: "offset",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List metric definitions in a project, with pagination and filters (harness_list size maps to limit; " +
            "pass offset directly via filters — harness_list's page is not honored here, same as the other FME " +
            "v4 list resources).",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_metric");
            const id = encodePathSegment(requireFmeIdentifier(input, "metric_id", "fme_metric"));
            return { path: `/fme/api/v4/metrics/${id}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a single metric definition by ID.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_metric");
            return { path: "/fme/api/v4/metrics" };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              name: body?.name,
              trafficType: body?.trafficType,
              format: body?.format,
              aggregation: body?.aggregation,
              isPositive: body?.isPositive,
              baseEventTypes: normalizeFmeBaseEventTypes(body?.baseEventTypes),
              ...(body?.description !== undefined ? { description: body.description } : {}),
              ...(body?.owners !== undefined ? { owners: body.owners } : {}),
              ...(body?.filterEventType !== undefined ? { filterEventType: normalizeFmeFilterEventType(body.filterEventType) } : {}),
              ...(body?.triggerEventType !== undefined ? { triggerEventType: body.triggerEventType } : {}),
              ...(body?.tags !== undefined ? { tags: normalizeFmeTags(body.tags) } : {}),
              ...(body?.categories !== undefined ? { categories: normalizeFmeTags(body.categories) } : {}),
              ...(body?.cap !== undefined ? { cap: body.cap } : {}),
            };
          },
          responseExtractor: passthrough,
          bodySchema: fmeMetricCreateSchema,
          description:
            "Create a metric definition. name/trafficType/format/aggregation/isPositive/baseEventTypes are required. Every new metric is PER-unit (spread=ACROSS is a deprecated, non-testable legacy value with no UI or MCP create path — see fme_metric.update if you need to inspect/patch an existing ACROSS metric). Get event type IDs from fme_event_type first.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_metric");
            const id = encodePathSegment(requireFmeIdentifier(input, "metric_id", "fme_metric"));
            return { path: `/fme/api/v4/metrics/${id}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          headers: { "Content-Type": "application/merge-patch+json" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return buildFmeMergePatch(
              body,
              [
                "description",
                "format",
                "aggregation",
                "isPositive",
                "spread",
                "baseEventTypes",
                "filterEventType",
                "triggerEventType",
                "tags",
                "categories",
                "owners",
                "cap",
              ],
              (field, value) => {
                switch (field) {
                  case "tags":
                  case "categories":
                    return normalizeFmeTags(value);
                  case "baseEventTypes":
                    return value === null ? null : normalizeFmeBaseEventTypes(value);
                  case "filterEventType":
                    return value === null ? null : normalizeFmeFilterEventType(value);
                  default:
                    return value;
                }
              },
            );
          },
          responseExtractor: passthrough,
          bodySchema: fmeMetricUpdateSchema,
          description:
            "Partially update a metric via JSON Merge Patch (RFC 7396). Omit a field to leave it unchanged; format/aggregation/isPositive/spread cannot be cleared with null. baseEventTypes/filterEventType/triggerEventType/tags/categories/owners/cap are full replacements when provided. name and trafficType are immutable and not accepted here.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_metric");
            const id = encodePathSegment(requireFmeIdentifier(input, "metric_id", "fme_metric"));
            return { path: `/fme/api/v4/metrics/${id}` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: passthrough,
          description: "Delete a metric definition by ID. Hard delete — permanent, no archive/restore.",
        },
      },
    },
    {
      resourceType: "fme_experiment",
      displayName: "FME Experiment",
      description:
        "A workspace-scoped Experiment (A/B test) running on a Feature Flag, AI Config, or Config. Harness-native only " +
        "(org_id + project_id; no legacy workspace_id support). Supports list, get, create, update, and delete. " +
        "list requires parent_type; create requires environment_id (the experiment is assigned in one environment).",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["experiment_id"],
      compactItem: compactFmeExperiment,
      listFilterFields: [
        { name: "parent_type", description: "Parent kind to list. Required. FEATURE_FLAG and AI_CONFIG are implemented; CONFIG returns 404.", enum: ["FEATURE_FLAG", "AI_CONFIG", "CONFIG"], required: true },
        { name: "environment_id", description: "Filter to experiments assigned in this environment (get from fme_environment). Optional." },
        { name: "parent_name", description: "Filter to this parent name (Feature Flag/AI Config/Config name matching parent_type). Unknown or mismatched name returns 404." },
        { name: "name", description: "Filter by experiment title (used with match_type)." },
        { name: "match_type", description: "How name is matched. Ignored when name is omitted.", enum: ["starts_with", "contains", "exact"] },
        { name: "status", description: "Filter by lifecycle status. Defaults to [ACTIVE].", enum: ["ACTIVE", "PAUSED", "ARCHIVED", "COMPLETED"] },
        { name: "tags", description: "Filter to experiments that have any of these tags, by tag name (array of names)." },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "limit", description: "Page size (max 100, default 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment");
            applyFmeExperimentParentTypeQuery(input, "list");
            return { path: "/fme/api/v4/experiments" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            parent_type: "parent_type",
            environment_id: "environment_id",
            parent_name: "parent_name",
            name: "name",
            match_type: "match_type",
            status: "status",
            tags: "tags",
            offset: "offset",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List experiments in a project, with pagination and filters (harness_list size maps to limit; pass offset directly " +
            "via filters). parent_type is required. Defaults to ACTIVE experiments unless status is passed. " +
            "Each item includes its tags and rule.",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment"));
            return { path: `/fme/api/v4/experiments/${id}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a single experiment by ID, regardless of lifecycle status. CONFIG and warehouse-native experiments return 404.",
        },
        create: {
          method: "POST",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment");
            requireFmeIdentifier(input, "environment_id", "fme_experiment");
            return { path: "/fme/api/v4/experiments" };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return {
              parent: body?.parent,
              name: body?.name,
              startAt: body?.startAt,
              endAt: body?.endAt,
              baselineTreatment: body?.baselineTreatment,
              comparisonTreatments: body?.comparisonTreatments,
              ...(body?.description !== undefined ? { description: body.description } : {}),
              ...(body?.hypothesis !== undefined ? { hypothesis: body.hypothesis } : {}),
              ...(body?.keyMetrics !== undefined ? { keyMetrics: body.keyMetrics } : {}),
              ...(body?.supportingMetrics !== undefined ? { supportingMetrics: body.supportingMetrics } : {}),
              ...(body?.owners !== undefined ? { owners: body.owners } : {}),
              rule: body?.rule !== undefined && body.rule !== null ? body.rule : FME_EXPERIMENT_DEFAULT_RULE,
              ...(body?.tags !== undefined ? { tags: body.tags } : {}),
            };
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeExperimentCreateSchema,
          description:
            "Create an experiment. Requires environment_id (param, the environment it's assigned in) plus " +
            "parent/name/startAt/endAt/baselineTreatment/comparisonTreatments in the body. The parent must exist in " +
            "that environment (404 if missing). Duplicate name returns 409. Optional rule scopes results to a targeting " +
            "rule (defaults to \"default\") and tags attaches tags by name.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment"));
            return { path: `/fme/api/v4/experiments/${id}` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          headers: { "Content-Type": "application/merge-patch+json" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return buildFmeMergePatch(body, [
              "name",
              "description",
              "hypothesis",
              "startAt",
              "endAt",
              "baselineTreatment",
              "comparisonTreatments",
              "keyMetrics",
              "supportingMetrics",
              "status",
              "owners",
              "rule",
              "tags",
            ]);
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeExperimentUpdateSchema,
          description:
            "Partially update an experiment via JSON Merge Patch (RFC 7396). Omit a field to leave it unchanged. " +
            "rule: null clears it; tags: null or [] clears all tags, otherwise the list replaces existing tags. " +
            "Parent and environment cannot be changed. Renaming to a name already used in the project returns 409.",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment"));
            return { path: `/fme/api/v4/experiments/${id}` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: fmeV4EntityExtract,
          description:
            "Delete an experiment by ID. Hard delete — permanent, no archive/restore (does not set status: ARCHIVED). " +
            "The parent Feature Flag/AI Config/Config is not deleted.",
        },
      },
    },
    {
      resourceType: "fme_experiment_settings",
      displayName: "FME Experiment Settings",
      description:
        "Statistical & monitoring settings for a single Experiment (test type, significance threshold, multiple comparison " +
        "correction, minimum sample size, review period, variance reduction). Harness-native only (org_id + project_id). " +
        "An experiment either has its own override, or inherits organization defaults — GET always returns the applied " +
        "settings and never 404s except when the experiment itself doesn't exist. Supports get, update, and delete only " +
        "(no list — settings are 1:1 with the experiment).",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["experiment_id"],
      operations: {
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_settings");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_settings"));
            return { path: `/fme/api/v4/experiments/${id}/settings` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description:
            "Get the applied settings for an experiment — its own override if one exists, otherwise organization " +
            "defaults. source distinguishes ORGANIZATION_DEFAULT from EXPERIMENT_OVERRIDE. Never 404s for missing " +
            "settings; only 404s when the experiment itself doesn't exist.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_settings");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_settings"));
            return { path: `/fme/api/v4/experiments/${id}/settings` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          headers: { "Content-Type": "application/merge-patch+json" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return buildFmeMergePatch(body, [
              "statisticalTestType",
              "significanceThreshold",
              "multipleComparisonCorrection",
              "minimumSampleSize",
              "reviewPeriod",
              "varianceReduction",
            ]);
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeExperimentSettingsUpdateSchema,
          description:
            "Partially update an experiment's settings via JSON Merge Patch (RFC 7396). Implicitly creates the " +
            "experiment-level override if one doesn't already exist (source becomes EXPERIMENT_OVERRIDE).",
        },
        delete: {
          method: "DELETE",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_settings");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_settings"));
            return { path: `/fme/api/v4/experiments/${id}/settings` };
          },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          responseExtractor: fmeV4EntityExtract,
          description:
            "Revert an experiment's settings to organization defaults by removing the experiment-level override " +
            "(source becomes ORGANIZATION_DEFAULT) — the override's values are lost. Idempotent — safe to call when " +
            "no override exists (no-op, same response).",
        },
      },
    },
    {
      resourceType: "fme_experiment_alerting",
      displayName: "FME Experiment Alerting",
      description:
        "Whether a single Experiment is subscribed to significance-regression alerting. An alert fires when a calculation " +
        "run completes and an evaluated metric result is statistically significant (per the experiment's applied " +
        "fme_experiment_settings) with an undesired direction past the degradation threshold. Harness-native only " +
        "(org_id + project_id). Supports get and update only.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["experiment_id"],
      operations: {
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_alerting");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_alerting"));
            return { path: `/fme/api/v4/experiments/${id}/alerting` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description:
            "Get whether the experiment is subscribed to alerting ({id, isEnabled}). Returns isEnabled: false when no " +
            "alert policy has ever been configured; only 404s when the experiment itself doesn't exist.",
        },
        update: {
          method: "PATCH",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_alerting");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_alerting"));
            return { path: `/fme/api/v4/experiments/${id}/alerting` };
          },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          headers: { "Content-Type": "application/merge-patch+json" },
          bodyBuilder: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            return buildFmeMergePatch(body, ["isEnabled"]);
          },
          responseExtractor: fmeV4EntityExtract,
          bodySchema: fmeExperimentAlertingUpdateSchema,
          description:
            "Subscribe or unsubscribe the experiment from alerting. Body must contain isEnabled (boolean, required; " +
            "400 if omitted or null). 404 if the experiment doesn't exist; 403 if the caller lacks edit permission. " +
            "Only the subscription is editable here — the degradation threshold is not configurable through this resource.",
        },
      },
    },
    {
      resourceType: "fme_experiment_result",
      displayName: "FME Experiment Result",
      description:
        "Evaluated (post-statistics) per-metric results for an Experiment's latest calculation run; Harness-native " +
        "only (org_id + project_id), read-only. list returns one row per (metric, comparison treatment) pair across " +
        "KEY, SUPPORTING, GUARDRAIL and ALERT metrics (no get, no environment_id filter); the summary action returns " +
        "per-treatment sample counts and SRM state.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["experiment_id"],
      listFilterFields: [
        { name: "experiment_id", description: "Experiment ID (get from fme_experiment). Required.", required: true },
        { name: "metric_ids", description: "Optional display filter to a subset of metrics. Never affects multiple comparison correction, which is always computed from the metric's real category membership. Unrecognized ids are silently dropped (200, not 400/404)." },
        { name: "comparisons", description: "Optional filter to a subset of the experiment's comparison treatments. Defaults to all of the experiment's comparisonTreatments. The baseline treatment is always excluded." },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_result");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_result"));
            return { path: `/fme/api/v4/experiments/${id}/metric-results` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { metric_ids: "metric_ids", comparisons: "comparisons" },
          responseExtractor: fmeExperimentResultExtract,
          // Every field on a MetricResult row is the answer this resource exists to return (value,
          // pvalue, impactLower/Upper, sample sizes, varianceReduction) — none of it fits the generic
          // compact whitelist, so skip compaction rather than gutting the row to {metricId, category}.
          skipCompact: true,
          description:
            "List latest metric results ({items, total, calculatedAt}), one row per (metric, comparison treatment). " +
            "metricResultState holds the multiple-comparison-adjusted decision (SUCCESS, FAILURE, INSUFFICIENT_SAMPLE, WAITING_NORMALITY, NO_DATA_*, FAILED_METRIC; do not recompute p-values). " +
            "Match non-null calculatedAt with summary before interpreting direction. Never-calculated or unknown filtered metric IDs return 200 partial/empty. No environment_id filter (see fme_experiment.environment).",
        },
      },
      executeActions: {
        summary: {
          method: "GET",
          path: "",
          paramsSchema: { fields: [{ name: "experiment_id", required: true, description: "Experiment ID" }] },
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_experiment_result");
            const id = encodePathSegment(requireFmeIdentifier(input, "experiment_id", "fme_experiment_result"));
            return { path: `/fme/api/v4/experiments/${id}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: fmeExperimentSummaryExtract,
          actionDescription:
            "Get the experiment's overall summary: {sampleCounts: [{treatment, count, srmState}], calculatedAt}. Needs " +
            "Experiment VIEW only, not metric VIEW. Requires org_id, project_id, experiment_id. srmState is null for the baseline, BALANCED when valid, " +
            "IMBALANCED on sample ratio mismatch (invalidates directional comparisons), or INSUFFICIENT_DATA. If never " +
            "calculated, returns 200 with zero counts, srmState INSUFFICIENT_DATA per comparison treatment, and calculatedAt null.",
        },
      },
    },
    // ── FME Change Request (Harness-native only) ──
    {
      resourceType: "fme_change_request",
      displayName: "FME Change Request",
      description:
        "Change requests (approval workflow items) for feature flag and segment changes. Harness-native only. list defaults " +
        "to pending (REQUESTED) and is project-scoped (resource_scope='account' lists the account). create submits a flag " +
        "change; get/approve/reject/withdraw take change_request_id. All but list need org_id + project_id. The API checks " +
        "permission (403) and status (409).",
      toolset: "feature-flags",
      scope: "project",
      supportedScopes: ["account", "project"],
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["change_request_id"],
      searchAliases: ["approval", "approvals", "change proposal", "pending approval"],
      listFilterFields: [
        {
          name: "status",
          description:
            "Filter by one or more lifecycle statuses (array or comma-separated). Defaults to [REQUESTED] (pending approval); explicit values replace the default.",
          enum: [...FME_CHANGE_REQUEST_STATUSES],
        },
        {
          name: "filter",
          description:
            "APPROVALS = change requests where the caller is an approver (excludes the caller's own submissions); SUBMISSIONS = submitted by the caller; ALL (default) = both.",
          enum: [...FME_CHANGE_REQUEST_FILTERS],
        },
        {
          name: "environment_id",
          description:
            "Filter to one or more environment IDs (array or comma-separated; get from fme_environment). Each must belong to the project.",
        },
        {
          name: "entity_type",
          description: "Filter to one changed-entity kind. SEGMENT requires segment_type.",
          enum: [...FME_CHANGE_REQUEST_RESOURCE_TYPES],
        },
        {
          name: "segment_type",
          description: "Segment kind. Required when entity_type=SEGMENT; not allowed otherwise.",
          enum: [...FME_SEGMENT_KINDS],
        },
        {
          name: "include_diff",
          description:
            "true adds diff {after, changes} to each item. Off by default: for flags diff.after is a full definition, so items can be as large as a flag definition.",
          type: "boolean",
        },
        { name: "offset", description: "Pagination offset (default 0)", type: "number" },
        { name: "limit", description: "Page size (1-100, default 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            applyFmeChangeRequestListQuery(input);
            return { path: "/fme/api/v4/change-requests" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            status: "status",
            filter: "filter",
            environment_id: "environment_id",
            entity_type: "resource_type",
            segment_type: "segment_type",
            include_diff: "include_diff",
            offset: "offset",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeV4PaginatedListExtract,
          // resourceName, resourceType, environment, createdBy and approvalConfig identify what a change
          // request is about and who must act on it; the generic compact whitelist would drop all of them.
          skipCompact: true,
          description:
            "List change requests (harness_list size maps to limit; pass offset directly via filters). Defaults to pending " +
            "(REQUESTED) only. Each item has id, status, resourceType, resourceName, resourceId, segmentType (segments " +
            "only), operationType, environment {id, name}, approvalConfig {approvers[] with per-approver status, " +
            "reviewedBy, reviewedAt, comment}, title, comment, createdBy, createdAt, modifiedAt, publishedAt, " +
            "publishedMetadata; fields may be null. diff only with include_diff=true. Use environment_id values " +
            "from fme_environment.",
        },
        create: {
          method: "POST",
          path: "",
          scope: "project",
          routeResolver: (input, config) => resolveFmeChangeRequestCreateRoute(input, config),
          // A DELETE submitted where no approval gate applies removes the flag at once, like fme_feature_flag_definition delete.
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          confirmNote: fmeChangeRequestCreateNote,
          userFixableStatuses: [403, 409, 422],
          queryParams: { environment_id: "environment_id" },
          bodyBuilder: fmeChangeRequestCreateBody,
          bodySchema: fmeChangeRequestCreateSchema,
          responseExtractor: passthrough,
          description:
            "Submit a change request for a feature flag definition (org_id + project_id + environment_id required). " +
            "Returns 201 with status REQUESTED (waits for approval or a pipeline) or PUBLISHED (no gate applied, or a " +
            "KILL in an environment that allows direct kills: applied at once, and an open request on that flag is " +
            "auto-rejected), plus diff and governance. Under human approval pass body.approvers; under a pipeline gate " +
            "do not (422 approversNotAllowed). 409 pendingChangeConflict: an open request exists (its id is in the " +
            "error). 422 governanceError: a policy blocked it. After a 500, check list/get before resubmitting.",
        },
        get: {
          method: "GET",
          path: "",
          scope: "project",
          routeResolver: (input, config) => resolveFmeChangeRequestRoute(input, config),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description:
            "Get one change request by change_request_id (org_id + project_id required), including each approver's " +
            "status in approvalConfig.approvers, publishedMetadata once applied, and diff {after, changes} (the " +
            "proposed state and its differences from the base). Use it to poll the final status after approve " +
            "returns SCHEDULED or PROCESSING.",
        },
      },
      executeActions: {
        approve: {
          method: "POST",
          path: "",
          scope: "project",
          routeResolver: (input, config) => resolveFmeChangeRequestRoute(input, config, "/approve"),
          // Approving can apply a pending flag DELETE.
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          confirmNote: fmeChangeRequestApproveNote,
          userFixableStatuses: [403, 409, 422],
          bodyBuilder: fmeChangeRequestActionBody,
          responseExtractor: passthrough,
          actionDescription:
            "Approve a REQUESTED change request; the change is then applied. Requires org_id, project_id, " +
            "change_request_id. Optional body comment. Returns the change request (status PUBLISHED, or SCHEDULED/" +
            "PROCESSING while the apply is pending; poll get). 403: the caller is not a listed approver or is the " +
            "submitter. 409 invalidState: not REQUESTED; 409 staleDefinition/hasDependents or 422: the apply failed (FAILED).",
          bodySchema: fmeChangeRequestActionSchema,
        },
        reject: {
          method: "POST",
          path: "",
          scope: "project",
          routeResolver: (input, config) => resolveFmeChangeRequestRoute(input, config, "/reject"),
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          userFixableStatuses: [403, 409, 422],
          bodyBuilder: fmeChangeRequestActionBody,
          responseExtractor: passthrough,
          actionDescription:
            "Reject a REQUESTED change request (status REJECTED). Requires org_id, project_id, change_request_id. " +
            "Optional body comment. 403: the caller is not a listed approver or is the submitter. 409 invalidState: " +
            "the change request is not REQUESTED.",
          bodySchema: fmeChangeRequestActionSchema,
        },
        withdraw: {
          method: "POST",
          path: "",
          scope: "project",
          routeResolver: (input, config) => resolveFmeChangeRequestRoute(input, config, "/withdraw"),
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          userFixableStatuses: [403, 409, 422],
          bodyBuilder: fmeChangeRequestActionBody,
          responseExtractor: passthrough,
          actionDescription:
            "Withdraw a REQUESTED or SCHEDULED change request (status WITHDRAWN). Requires org_id, project_id, " +
            "change_request_id. Optional body comment. Allowed for the submitter and the environment's withdraw-allowed " +
            "group (else 403). 409 invalidState: the change request is in any other status.",
          bodySchema: fmeChangeRequestActionSchema,
        },
      },
    },
    // ── FME Event Type (Harness-native only; read-only — no create/update/delete) ──
    // Discovery endpoint for fme_metric: use list/get here to resolve real event type IDs
    // before referencing one in a metric's baseEventTypes/filterEventType/triggerEventType or
    // the event_type_ids list filter, instead of guessing an ID.
    {
      resourceType: "fme_event_type",
      displayName: "FME Event Type",
      description:
        "An FME event type — id (the event name) and the traffic types it's associated with. " +
        "Harness-native only (org_id + project_id; no legacy workspace_id support). Read-only: " +
        "supports list and get. Only event types with events received in the last 30 days are " +
        "visible; get returns 404 for an event type with no traffic type in the requesting " +
        "workspace's scope, or idle longer than 30 days. Use to discover event type IDs before " +
        "referencing one in fme_metric's baseEventTypes/filterEventType/triggerEventType or " +
        "event_type_ids filter. " +
        "Backed by /fme/api/v4/event-types.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: ["event_type_id"],
      listFilterFields: [
        { name: "name", description: "Filter by name (substring, case-insensitive)" },
        { name: "traffic_type", description: "Filter by traffic type, as an ID or name (get from fme_traffic_type)" },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "limit", description: "Page size (max 100, default 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_event_type");
            return { path: "/fme/api/v4/event-types" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            name: "name",
            traffic_type: "traffic_type",
            offset: "offset",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeV4PaginatedListExtract,
          description:
            "List event types in a project, with pagination and filters (harness_list size maps to limit; " +
            "pass offset directly via filters — harness_list's page is not honored here, same as the other FME " +
            "v4 list resources).",
        },
        get: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_event_type");
            const id = encodePathSegment(requireFmeIdentifier(input, "event_type_id", "fme_event_type"));
            return { path: `/fme/api/v4/event-types/${id}` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          description: "Get a single event type by ID.",
        },
      },
    },
    // ── FME raw impressions and events (Harness-native only; read-only, list only) ──
    // Spot checks over recent raw SDK data, not bulk export: one time window of at most 24h within
    // the last 7 days, at most 500 rows, newest first, no pagination (hasMore says to narrow down).
    {
      resourceType: "fme_impression",
      displayName: "FME Impression",
      description:
        "Recent raw impressions of one feature flag in one environment: who was evaluated, which treatment " +
        "and rule they got, and when. Harness-native only (org_id + project_id). Read-only, list only. " +
        "Use it to confirm a flag is being evaluated and each treatment is served. Window: default last " +
        "hour, max 24h, within the last 7 days; at most 500 rows, newest first. Backed by /fme/api/v4/impressions.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: [],
      listFilterFields: [
        { name: "feature_flag_name", description: "Feature flag name (get from fme_feature_flag)", required: true },
        { name: "environment_id", description: "Environment ID (get from fme_environment)", required: true },
        { name: "start_time", description: "Inclusive window start, ISO-8601 (default: end_time minus 1 hour, not older than 7 days)" },
        { name: "end_time", description: "Exclusive window end, ISO-8601 (default: now). Must be within the last 7 days; the window is at most 24 hours" },
        { name: "treatment", description: "Only these treatments (array, up to 20)" },
        { name: "key", description: "Only this matching key" },
        { name: "limit", description: "Max rows, 1-500. Overrides harness_list size (default 20, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_impression");
            return { path: "/fme/api/v4/impressions" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            feature_flag_name: "feature_flag_name",
            environment_id: "environment_id",
            start_time: "start_time",
            end_time: "end_time",
            treatment: "treatment",
            key: "key",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeRawDataListExtract,
          // Rows are small and every field (key, treatment, label, timestamps) is the answer; the
          // generic compact whitelist would drop most of them.
          skipCompact: true,
          description:
            "List recent impressions, newest first. Returns {items, total, hasMore, limit, startAt, endAt}; startAt/endAt " +
            "are the effective window. When hasMore is true, narrow the window or add treatment/key filters. Rate " +
            "limit: 60 requests per minute per account, shared with fme_event.",
        },
      },
    },
    {
      resourceType: "fme_event",
      displayName: "FME Event",
      description:
        "Recent raw events of one event type in one environment, as tracked by the SDKs: key, traffic type, " +
        "value, properties and timestamps. Harness-native only (org_id + project_id). Read-only, list only. " +
        "Use it to confirm events arrive with the expected values and properties. Window: default last hour, " +
        "max 24h, within the last 7 days; at most 500 rows, newest first. Backed by /fme/api/v4/events.",
      toolset: "feature-flags",
      scope: "project",
      scopeParams: FME_HARNESS_NATIVE_SCOPE_PARAMS,
      identifierFields: [],
      listFilterFields: [
        { name: "event_type_id", description: "Event type ID (get from fme_event_type)", required: true },
        { name: "environment_id", description: "Environment ID (get from fme_environment)", required: true },
        { name: "start_time", description: "Inclusive window start, ISO-8601 (default: end_time minus 1 hour, not older than 7 days)" },
        { name: "end_time", description: "Exclusive window end, ISO-8601 (default: now). Must be within the last 7 days; the window is at most 24 hours" },
        { name: "traffic_type", description: "Only this traffic type name (get from fme_traffic_type)" },
        { name: "key", description: "Only this key" },
        { name: "limit", description: "Max rows, 1-500. Overrides harness_list size (default 20, max 100)", type: "number" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          routeResolver: (input) => {
            requireHarnessNativeSegmentScope(input, "fme_event");
            return { path: "/fme/api/v4/events" };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            event_type_id: "event_type_id",
            environment_id: "environment_id",
            start_time: "start_time",
            end_time: "end_time",
            traffic_type: "traffic_type",
            key: "key",
            size: "limit",
            limit: "limit",
          },
          responseExtractor: fmeRawDataListExtract,
          // Rows are small and every field (key, value, properties, timestamps) is the answer; the
          // generic compact whitelist would drop most of them.
          skipCompact: true,
          description:
            "List recent events, newest first. Returns {items, total, hasMore, limit, startAt, endAt}; startAt/endAt " +
            "are the effective window. When hasMore is true, narrow the window or add traffic_type/key filters. Rate " +
            "limit: 60 requests per minute per account, shared with fme_impression.",
        },
      },
    },
    {
      resourceType: "fme_segment_keys",
      displayName: "FME Segment Keys",
      description:
        "Membership keys (members) of a standard segment. List keys with pagination, or update to add members. Removal is not supported by this endpoint. Limit: 10,000 keys per request, 100,000 per segment total.",
      toolset: "feature-flags",
      scope: "account",
      scopeOptional: true,
      identifierFields: ["environment_id", "segment_name"],
      product: "fme",
      listFilterFields: [
        { name: "environment_id", description: "Environment ID (get from fme_environment)", required: true },
        { name: "segment_name", description: "Segment name", required: true },
        { name: "offset", description: "Pagination offset", type: "number" },
        { name: "org_id", description: "Optional — not supported; use fme_segment_definition execute actions for Harness-native segment key operations." },
        { name: "project_id", description: "Optional — not supported; use fme_segment_definition execute actions for Harness-native segment key operations." },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/internal/api/v2/segments/{environmentId}/{segmentName}/keys",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_segment_keys.list")) {
              throw new Error(
                "fme_segment_keys.list: Harness-native (org_id/project_id) mode not supported — use fme_segment_definition execute list_keys instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_segment_keys"));
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_keys"));
            return { path: `/internal/api/v2/segments/${environmentId}/${segmentName}/keys` };
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { environment_id: "environmentId", segment_name: "segmentName" },
          queryParams: {
            offset: "offset",
            size: "limit",
          },
          responseExtractor: passthrough,
          description: "List keys (members) of a standard segment with pagination. Returns an array of key strings.",
        },
        update: {
          method: "PUT",
          path: "/internal/api/v2/segments/{environmentId}/{segmentName}/upload",
          routeResolver: (input) => {
            if (isFmeHarnessNativeSelected(input, "fme_segment_keys.update")) {
              throw new Error(
                "fme_segment_keys.update: Harness-native (org_id/project_id) mode not supported — use fme_segment_definition execute add_keys/remove_keys instead.",
              );
            }
            const environmentId = encodePathSegment(requireFmeIdentifier(input, "environment_id", "fme_segment_keys"));
            const segmentName = encodePathSegment(requireFmeIdentifier(input, "segment_name", "fme_segment_keys"));
            return { path: `/internal/api/v2/segments/${environmentId}/${segmentName}/upload` };
          },
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { environment_id: "environmentId", segment_name: "segmentName" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const body = input.body;
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              throw new Error("fme_segment_keys update requires body.add with at least one key.");
            }
            const record = body as Record<string, unknown>;
            const keys = record.add;
            if (!Array.isArray(keys) || keys.length === 0) {
              throw new Error("fme_segment_keys update requires body.add with at least one key.");
            }
            return keys;
          },
          responseExtractor: passthrough,
          bodySchema: fmeSegmentKeysUpdateSchema,
          description: "Add keys to a standard segment. Provide 'add' array of key strings. Note: the Split Admin API only supports adding keys via this endpoint; removal requires the UI. Limit: 10,000 keys per request.",
        },
      },
    },
  ],
};
