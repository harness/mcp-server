/**
 * Release Management (RMG) — orchestration definitions and release execution monitoring.
 * Paths use the hosted `/gateway/rmg/api/...` prefix.
 * Account via Harness-Account header (headerBasedScoping).
 */
import type { BodySchema, ParamsSchema, PreflightContext, ToolsetDefinition } from "../types.js";
import {
  normalizeReleaseActivityExecutionInput,
  normalizeReleasePhaseExecutionInput,
  normalizeReleaseTaskLimit,
  passthrough,
  releaseActivityExecutionListExtract,
  releaseActivityInputGetExtract,
  releaseActivityOutputGetExtract,
  releaseExecutionActivityOutputPath,
  releaseExecutionPhaseInputPath,
  releaseExecutionPhaseOutputPath,
  releaseEnvironmentListExtract,
  releaseExecutionActivityListExtract,
  releaseFillScopeFromConfig,
  releaseFreezeListExtract,
  releaseGetExtract,
  releaseGroupedOutputExtract,
  releaseGroupDeleteExtract,
  releaseInputGetExtract,
  releaseListBody,
  releaseListExtract,
  releaseListPreflight,
  releasePhaseInputGetExtract,
  releasePhaseListExtract,
  releasePhaseOutputGetExtract,
  releaseProcessListPreflight,
  releaseTaskListExtract,
  rmgYamlEntityDeleteExtract,
  rmgYamlEntityExtract,
  RMG_DEFAULT_DAYS_BACK,
  RMG_DAYS_FORWARD,
  RMG_DEFAULT_TASK_LIMIT,
  RMG_MAX_DAYS_BACK,
  RMG_MAX_TASK_LIMIT,
  springPageExtract,
  yamlWriteBody,
} from "../extractors.js";

const RMG = "/gateway/rmg/api";

const RELEASE_STATUSES = ["Running", "Success", "Failed", "Scheduled", "Paused", "Aborted", "InputWaiting"] as const;

const RELEASE_TIME_RANGES = [
  "LAST_7_DAYS",
  "LAST_30_DAYS",
  "NEXT_7_DAYS",
  "NEXT_30_DAYS",
  "CURRENT_MONTH",
  "THIS_MONTH",
  "THIS_YEAR",
  "LAST_MONTH",
  "LAST_YEAR",
  "LAST_3_MONTHS",
  "LAST_6_MONTHS",
  "LAST_12_MONTHS",
  "NEXT_MONTH",
  "NEXT_3_MONTHS",
  "NEXT_6_MONTHS",
  "THIS_QUARTER",
  "LAST_QUARTER",
  "CUSTOM",
] as const;

const RELEASE_GROUP_STATUSES = [...RELEASE_STATUSES];
const RELEASE_GROUP_TYPES = ["Orchestration", "Tracking"];
const CONFLICT_STATUSES = ["Conflict", "Resolved", "None"];
const CONFLICT_RELEASE_TYPES = ["System", "Beta", "Hotfix", "Patch"];
const RMG_SCOPES = ["account", "org", "project"] as const;
const RMG_DEFAULT_FREEZE_LIMIT = 20;
const RMG_MAX_FREEZE_LIMIT = 500;

const TASK_STATUSES = ["TODO", "IN_PROGRESS", "SUCCEEDED", "FAILED", "BLOCKED"] as const;

const ACTIVITY_EXECUTION_STATUSES = [
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "ABORTED",
  "QUEUED",
  "SCHEDULED",
  "ON_HOLD",
  "OUTPUT_WAITING",
  "PIPELINE_WAITING_FOR_USER_ACTION",
  "PAUSED",
  "RETRIED",
  "IGNORED",
  "SKIPPED",
] as const;

const ACTIVITY_EXECUTION_TYPES = ["PIPELINE", "SUBPROCESS", "MANUAL"] as const;

const ACTIVITY_SORT_FIELDS = [
  "start_ts",
  "end_ts",
  "created_at",
  "last_updated_at",
  "name",
  "identifier",
  "status",
  "type",
] as const;

const releaseExecutionPhaseOutputParamsSchema: ParamsSchema = {
  fields: [
    {
      name: "phase_identifier",
      required: true,
      description:
        "Phase identifier from harness_list resource_type=release_execution_phase (each phase has an `identifier` field)",
    },
    {
      name: "phase_execution_id",
      required: false,
      description: "Optional phase execution UUID when multiple phase execution records exist",
    },
  ],
};

const releaseExecutionActivityOutputParamsSchema: ParamsSchema = {
  fields: [
    {
      name: "phase_identifier",
      required: true,
      description: "Phase identifier containing the activity",
    },
    {
      name: "activity_identifier",
      required: true,
      description:
        "Activity identifier from harness_list resource_type=release_execution_activity (each item has an `identifier` field)",
    },
    {
      name: "activity_execution_id",
      required: false,
      description: "Optional activity execution UUID to pin a specific runtime activity row",
    },
  ],
};

const releaseExecutionActivityGetParamsSchema: ParamsSchema = {
  fields: [
    ...releaseExecutionActivityOutputParamsSchema.fields,
    {
      name: "retry_index",
      required: false,
      description: "Retry attempt to read when activity_execution_id is omitted; zero selects the original attempt",
    },
  ],
};

const releaseExecutionActivityPhaseParamsSchema: ParamsSchema = {
  fields: [
    { name: "phase_identifier", required: true, description: "Phase identifier containing the activities" },
    { name: "phase_execution_id", required: false, description: "Optional phase execution UUID to pin a specific runtime phase row" },
    { name: "status", required: false, description: "Optional activity status or comma-separated statuses" },
    { name: "parent_execution_id", required: false, description: "Parent loop-container activity execution ID; returns its child iterations" },
  ],
};

const releaseExecutionPhaseRetryParamsSchema: ParamsSchema = {
  fields: [
    { name: "phase_identifier", required: true, description: "Phase identifier whose retry history should be read" },
    { name: "cursor", required: false, description: "Cursor from a previous retry-history response nextRequest.cursor" },
    { name: "limit", required: false, description: "Maximum retry records to return (API maximum 500)" },
  ],
};

const releaseExecutionActivityRetryParamsSchema: ParamsSchema = {
  fields: [
    ...releaseExecutionActivityOutputParamsSchema.fields,
    { name: "cursor", required: false, description: "Cursor from a previous retry-history response nextRequest.cursor" },
    { name: "limit", required: false, description: "Maximum retry records to return (API maximum 500)" },
    { name: "max_retry_index", required: false, description: "Maximum retry index to include; zero selects only the original attempt" },
  ],
};

const releaseExecutionActivityIdParamsSchema: ParamsSchema = {
  fields: [
    { name: "activity_execution_id", required: true, description: "Runtime activityExecutionId from an activity list or retry-history item" },
  ],
};

const releaseExecutionPhaseIdParamsSchema: ParamsSchema = {
  fields: [
    { name: "phase_execution_id", required: true, description: "Runtime phase_execution_id from a phase list or retry-history item" },
  ],
};

const yamlBodySchema: BodySchema = {
  description:
    "YAML definition for create/update. Pass body.yaml (required). Optional body.git_details for remote/git-backed entities. " +
    "Use harness_schema(resource_type='release_process'|'release_activity') for process/activity JSON Schemas.",
  fields: [
    {
      name: "yaml",
      type: "yaml",
      required: true,
      description: "Full orchestration YAML string for the process, activity, or process input",
    },
    {
      name: "git_details",
      type: "object",
      required: false,
      description:
        "Git metadata when store is remote: store_type, repo, path, connector_ref, branch, commit_msg, is_new_branch, base_branch",
    },
  ],
};

const gitBranchGetParams: ParamsSchema = {
  fields: [
    {
      name: "git_branch",
      required: false,
      description:
        "Optional git branch for remote/git-backed YAML. Pass via params on harness_get or harness_execute.",
    },
  ],
};

const RELEASE_CREATE_FIELDS = [
  "processIdentifier",
  "processInputIdentifier",
  "processGitBranch",
  "name",
  "version",
  "identifier",
  "description",
  "expectedStartTs",
  "expectedEndTs",
  "autoExecuteOnSchedule",
  "color",
  "tags",
] as const;

const RELEASE_UPDATE_FIELDS = [
  "yaml",
  "startTs",
  "duration",
  "processIdentifier",
  "processInputIdentifier",
] as const;

function releaseBody(
  input: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const body = input.body;
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("body is required and must be an object");
  }
  const source = body as Record<string, unknown>;
  return Object.fromEntries(
    fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]),
  );
}

const releaseCreateBodySchema: BodySchema = {
  description:
    "Ad hoc release definition. processGitBranch is create-only and immutable: required for a Git-stored process and omitted for an inline process.",
  fields: [
    { name: "processIdentifier", type: "string", required: true, description: "Orchestration process identifier" },
    { name: "processInputIdentifier", type: "string", required: false, description: "Optional orchestration process input identifier" },
    { name: "processGitBranch", type: "string", required: false, description: "Git branch for a Git-stored process; required for Git storage, omitted for inline, immutable after creation" },
    { name: "name", type: "string", required: true, description: "Release name" },
    { name: "version", type: "string", required: true, description: "Release version" },
    { name: "identifier", type: "string", required: true, description: "Unique release identifier" },
    { name: "description", type: "string", required: false, description: "Optional release description" },
    { name: "expectedStartTs", type: "number", required: true, description: "Expected start timestamp in milliseconds" },
    { name: "expectedEndTs", type: "number", required: true, description: "Expected end timestamp in milliseconds" },
    { name: "autoExecuteOnSchedule", type: "boolean", required: false, description: "Automatically execute at expected start; defaults to true when omitted" },
    { name: "color", type: "string", required: false, description: "Optional hex color code" },
    { name: "tags", type: "object", required: false, description: "Optional key-value string tags" },
  ],
};

const releaseUpdateBodySchema: BodySchema = {
  description:
    "Full release update. processGitBranch is immutable and is not accepted or emitted by this operation.",
  fields: [
    { name: "yaml", type: "yaml", required: true, description: "Complete release YAML" },
    { name: "startTs", type: "number", required: true, description: "Release start timestamp in milliseconds" },
    { name: "duration", type: "string", required: true, description: "Release duration" },
    { name: "processIdentifier", type: "string", required: false, description: "Orchestration process identifier" },
    { name: "processInputIdentifier", type: "string", required: false, description: "Orchestration process input identifier" },
  ],
};

const releaseStartBodySchema: BodySchema = {
  description: "Release execution input.",
  fields: [
    { name: "releaseInputYaml", type: "yaml", required: true, description: "YAML configuration for release input" },
  ],
};

const releaseActionBodySchema: BodySchema = {
  description: "Release lifecycle action.",
  fields: [
    { name: "action", type: "string", required: true, enum: ["Abort"], description: "Action to perform" },
    { name: "message", type: "string", required: true, description: "Reason for the action" },
  ],
};

const releaseSubprocessBodySchema: BodySchema = {
  description: "Subprocess release configuration.",
  fields: [
    {
      name: "subprocessInfo",
      type: "object",
      required: true,
      description: "Subprocess process, input, release YAML, and output mapping",
      fields: [
        { name: "processIdentifier", type: "string", required: true, description: "Subprocess process identifier" },
        { name: "processInputIdentifier", type: "string", required: true, description: "Subprocess process input identifier" },
        { name: "releaseInput", type: "yaml", required: true, description: "Subprocess release input YAML" },
        { name: "output", type: "object", required: true, description: "String output key-value mapping" },
      ],
    },
  ],
};

const releaseActivitiesParamsSchema: ParamsSchema = {
  fields: [
    { name: "start_ts", required: true, description: "Activity window start timestamp in milliseconds" },
    { name: "end_ts", required: true, description: "Activity window end timestamp in milliseconds" },
    { name: "limit", required: false, description: "Maximum activities to return (API maximum 500)" },
    { name: "cursor", required: false, description: "Cursor from a previous response nextRequest.cursor" },
    { name: "status", required: false, description: "Optional activity status or status array" },
  ],
};

const releaseSubprocessParamsSchema: ParamsSchema = {
  fields: [
    { name: "task_id", required: true, description: "user_reference_id of the task that triggers the subprocess" },
  ],
};

const environmentDashboardParamsSchema: ParamsSchema = {
  fields: [
    { name: "search_term", required: false, description: "Optional environment search string" },
    { name: "environment_identifiers", required: false, description: "Optional environment identifier array" },
    { name: "infrastructure_identifiers", required: false, description: "Optional infrastructure identifier array" },
  ],
};

const releaseGroupBodyFields = (update: boolean): BodySchema["fields"] => [
  { name: "yaml", type: "yaml", required: true, description: "Complete release group YAML definition" },
  {
    name: "processIdentifier",
    type: "string",
    required: false,
    description: "Orchestration process identifier used by releases in this group",
  },
  {
    name: "processInputIdentifier",
    type: "string",
    required: false,
    description: "Optional orchestration process input identifier",
  },
  {
    name: "processGitBranch",
    type: "string",
    required: false,
    description: update
      ? "Git branch for the orchestration process; omit to preserve the current branch"
      : "Git branch for the orchestration process; required when that process is stored in Git",
  },
];

const releaseGroupCreateSchema: BodySchema = {
  description: "Create a release group. processGitBranch is required when the selected process is remote/Git-backed.",
  fields: releaseGroupBodyFields(false),
};

const releaseGroupUpdateSchema: BodySchema = {
  description: "Fully replace a release group with PUT. Omit processGitBranch to preserve its current branch.",
  fields: releaseGroupBodyFields(true),
};

const releaseAutoExecuteSchema: BodySchema = {
  description: "Partially configure scheduled execution without replacing the release group.",
  fields: [
    {
      name: "autoExecuteOnSchedule",
      type: "boolean",
      required: true,
      description: "Whether releases execute automatically at their scheduled time; false explicitly disables it",
    },
  ],
};

const releaseConflictUpdateSchema: BodySchema = {
  description: "Associate a release and release type with a conflicting pipeline execution.",
  fields: [
    { name: "releaseId", type: "string", required: true, description: "Release ID to associate with the execution" },
    {
      name: "type",
      type: "string",
      required: true,
      description: "Release type",
      enum: [...CONFLICT_RELEASE_TYPES],
    },
    { name: "comments", type: "string", required: false, description: "Optional conflict-resolution comments" },
  ],
};

function releaseGroupWriteBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown> | undefined;
  const out = yamlWriteBody(input);
  for (const field of ["processIdentifier", "processInputIdentifier", "processGitBranch"] as const) {
    const value = body?.[field];
    if (value !== undefined && typeof value !== "string") {
      throw new Error(`body.${field} must be a string`);
    }
    if (value !== undefined) out[field] = value;
  }
  return out;
}

function releaseAutoExecuteBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown> | undefined;
  if (typeof body?.autoExecuteOnSchedule !== "boolean") {
    throw new Error("body.autoExecuteOnSchedule is required and must be a boolean");
  }
  return { autoExecuteOnSchedule: body.autoExecuteOnSchedule };
}

const releaseActivityOutputBodySchema: BodySchema = {
  description: "Outputs accepted for a manual activity execution waiting for output; an empty array submits no values.",
  fields: [
    {
      name: "outputs",
      type: "array",
      required: true,
      itemType: "{ name, value, type?, items?, description? }; value accepts any JSON value, including false, 0, and empty string",
      description: "Execution output values to submit",
    },
  ],
};

const releaseOnHoldActivityBodySchema: BodySchema = {
  description: "Retry or ignore an on-hold activity. inputs are retry-only; outputs are ignore-only.",
  fields: [
    { name: "action", type: "string", required: true, enum: ["retry", "ignore"], description: "Transition to perform" },
    { name: "retryWith", type: "string", required: false, enum: ["SUBPROCESS"], description: "Retry through a subprocess; requires subprocessInfo" },
    { name: "subprocessInfo", type: "object", required: false, description: "Subprocess process, input, release YAML, and output mapping for retryWith=SUBPROCESS" },
    { name: "inputs", type: "array", required: false, itemType: "ActivityExecutionInputDTO", description: "Optional changed inputs for action=retry" },
    { name: "outputs", type: "array", required: false, itemType: "ExecutionOutputDTO", description: "Optional outputs for action=ignore" },
  ],
};

const releasePhaseActionBodySchema: BodySchema = {
  description: "Resume a paused phase or restart it with optional changed inputs. inputs are restart-only.",
  fields: [
    { name: "action", type: "string", required: true, enum: ["resume", "restart"], description: "Phase transition to perform" },
    { name: "inputs", type: "array", required: false, itemType: "{ name, type, value }; value accepts any JSON value", description: "Optional changed inputs for action=restart" },
  ],
};

function releaseActivityOutputBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBody(input, ["outputs"]);
  if (!Array.isArray(body.outputs)) throw new Error("body.outputs is required and must be an array");
  return body;
}

function releaseOnHoldActivityBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBody(input, ["action", "retryWith", "subprocessInfo", "inputs", "outputs"]);
  if (body.action !== "retry" && body.action !== "ignore") {
    throw new Error("body.action is required and must be retry or ignore");
  }
  if (body.retryWith !== undefined && body.retryWith !== "SUBPROCESS") {
    throw new Error("body.retryWith must be SUBPROCESS");
  }
  if (body.inputs !== undefined && !Array.isArray(body.inputs)) {
    throw new Error("body.inputs must be an array");
  }
  if (body.outputs !== undefined && !Array.isArray(body.outputs)) {
    throw new Error("body.outputs must be an array");
  }
  if (body.action === "retry") {
    if (body.outputs !== undefined) throw new Error("body.outputs is only valid when body.action is ignore");
    if (body.retryWith === "SUBPROCESS" && body.subprocessInfo === undefined) {
      throw new Error("body.subprocessInfo is required when body.retryWith is SUBPROCESS");
    }
    if (body.retryWith === undefined && body.subprocessInfo !== undefined) {
      throw new Error("body.retryWith=SUBPROCESS is required with body.subprocessInfo");
    }
  } else {
    for (const field of ["retryWith", "subprocessInfo", "inputs"]) {
      if (body[field] !== undefined) throw new Error(`body.${field} is only valid when body.action is retry`);
    }
  }
  return body;
}

function releasePhaseActionBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBody(input, ["action", "inputs"]);
  if (body.action !== "resume" && body.action !== "restart") {
    throw new Error("body.action is required and must be resume or restart");
  }
  if (body.inputs !== undefined && !Array.isArray(body.inputs)) {
    throw new Error("body.inputs must be an array");
  }
  if (body.action === "resume" && body.inputs !== undefined) {
    throw new Error("body.inputs is only valid when body.action is restart");
  }
  return body;
}

function releaseConfirmJson(value: unknown): string {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length <= 800 ? text : `${text.slice(0, 800)}… [truncated]`;
}

function releasePhaseActionConfirmNote(input: Record<string, unknown>): string {
  const body = input.body as Record<string, unknown> | undefined;
  const target = `paused phase execution "${String(input.phase_execution_id)}"`;
  if (body?.action === "resume") return `Resumes ${target} with no changed inputs.`;
  if (body?.action === "restart") {
    return `Restarts ${target} with changed inputs ${releaseConfirmJson(body.inputs ?? [])}.`;
  }
  return `Performs ${String(body?.action)} on ${target}.`;
}

function releaseOnHoldActivityConfirmNote(input: Record<string, unknown>): string {
  const body = input.body as Record<string, unknown> | undefined;
  const target = `on-hold activity execution "${String(input.activity_execution_id)}"`;
  if (body?.action === "ignore") {
    return `Ignores ${target} with outputs ${releaseConfirmJson(body.outputs ?? [])}.`;
  }
  if (body?.action === "retry") {
    const subprocess = body.subprocessInfo as Record<string, unknown> | undefined;
    const retryWith = body.retryWith === "SUBPROCESS"
      ? ` via SUBPROCESS (processIdentifier=${JSON.stringify(subprocess?.processIdentifier)}, ` +
        `processInputIdentifier=${JSON.stringify(subprocess?.processInputIdentifier)})`
      : "";
    return `Retries ${target} with changed inputs ${releaseConfirmJson(body.inputs ?? [])}${retryWith}.`;
  }
  return `Performs ${String(body?.action)} on ${target}.`;
}

function releaseConflictUpdateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown> | undefined;
  if (typeof body?.releaseId !== "string" || body.releaseId.length === 0) {
    throw new Error("body.releaseId is required and must be a non-empty string");
  }
  if (typeof body.type !== "string" || !CONFLICT_RELEASE_TYPES.includes(body.type)) {
    throw new Error(`body.type is required and must be one of: ${CONFLICT_RELEASE_TYPES.join(", ")}`);
  }
  const out: Record<string, unknown> = { releaseId: body.releaseId, type: body.type };
  if (body.comments !== undefined && typeof body.comments !== "string") {
    throw new Error("body.comments must be a string");
  }
  if (body.comments !== undefined) out.comments = body.comments;
  return out;
}

function validateAccountOnlyScope(input: Readonly<Record<string, unknown>>): void {
  if (input.resource_scope !== undefined && input.resource_scope !== "account") {
    throw new Error("This operation supports only resource_scope=account");
  }
}

function validateReleaseFreezeRange(input: Readonly<Record<string, unknown>>): void {
  for (const field of ["start_time", "end_time"] as const) {
    if (typeof input[field] !== "number" || !Number.isSafeInteger(input[field])) {
      throw new Error(`${field} is required and must be an epoch timestamp in milliseconds`);
    }
  }
  if (Number(input.start_time) > Number(input.end_time)) {
    throw new Error("start_time must be less than or equal to end_time");
  }
}

const attachedReleaseGroupsParams: ParamsSchema = {
  fields: [
    { name: "search_term", required: false, description: "Filter attached release groups by search text" },
    { name: "sort", required: false, description: "Sort expression (API sort query param)" },
    { name: "page", required: false, description: "Zero-based page number" },
    { name: "size", required: false, description: "Page size" },
  ],
};

async function releaseDefinitionScopeFromConfig({ input, registry }: PreflightContext): Promise<void> {
  if (input.resource_scope !== "org" && input.resource_scope !== "project") return;
  if (!input.org_id && registry.orgId) input.org_id = registry.orgId;
  if (input.resource_scope === "project" && !input.project_id && registry.projectId) {
    input.project_id = registry.projectId;
  }
}

function releaseProcessInputConfirmNote(operation: "create" | "update" | "delete") {
  return (input: Record<string, unknown>): string | undefined => {
    if (typeof input.process_id !== "string" || !input.process_id) return undefined;
    if (operation !== "create" && (typeof input.input_id !== "string" || !input.input_id)) return undefined;
    const org = input.resource_scope === "account" ? undefined : input.org_id;
    const project = input.resource_scope === "account" || input.resource_scope === "org" ? undefined : input.project_id;
    const location = [
      typeof org === "string" && org ? `org ${JSON.stringify(org)}` : undefined,
      typeof project === "string" && project ? `project ${JSON.stringify(project)}` : undefined,
    ].filter(Boolean).join(", ");
    const scope = location
      ? ` in ${location}`
      : ` at ${typeof input.resource_scope === "string" ? input.resource_scope : "account"} scope`;
    if (operation === "create") return `Create input configuration in process ${JSON.stringify(input.process_id)}${scope}.`;
    const target = `input configuration ${JSON.stringify(input.input_id)}`;
    if (operation === "update") return `Replace ${target} in process ${JSON.stringify(input.process_id)}${scope}.`;
    return `Delete ${target} from process ${JSON.stringify(input.process_id)}${scope}. This is destructive and cannot be undone.`;
  };
}

function releaseProcessInputValidateTarget(input: Record<string, unknown>): void {
  if (input.input_id === undefined && typeof input.resource_id === "string") input.input_id = input.resource_id;
}

export const releaseManagementToolset: ToolsetDefinition = {
  name: "release-management",
  displayName: "Release Management",
  description:
    "Harness Release Management (RMG) — orchestration definitions (process/activity YAML) and release execution " +
    "monitoring and actions (search releases, get release/activity details, retry history, grouped outputs, " +
    "output submission, on-hold retry/ignore, phase resume/restart, and artifact updates). " +
    "Definitions: list/get/create/update/delete. " +
    "Execution: harness_list resource_type=release (org/project scoped), harness_get release by id/slug, " +
    "harness_list release_execution_phase/release_execution_task/release_execution_activity (release_id required), " +
    "harness_get release|release_execution_activity|release_input|release_execution_phase_input|release_execution_phase_output|release_execution_activity_output|release_execution_activity_input. " +
    "YAML JSON Schema: harness_schema(resource_type='release_process'|'release_activity'|'release_process_input'|'release_catalog') " +
    "or GET /gateway/rmg/api/yamlSchema?entityType=PROCESS|ACTIVITY|PROCESS_INPUT|CATALOG.",
  optIn: false,
  resources: [
    {
      resourceType: "release_process",
      displayName: "Release Process",
      description:
        "Orchestration process definition (RMG). A process is a multi-phase release plan composed of activities. " +
        "Use harness_list to discover processes, harness_get for YAML, harness_create/update with body.yaml. " +
        "Search aliases: orchestration process, RMG process, release plan.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["process_id"],
      searchAliases: ["orchestration process", "rmg process", "release plan", "process yaml"],
      listFilterFields: [
        { name: "search_term", description: "Filter processes by name or identifier substring" },
        { name: "process_identifiers", description: "Comma-separated process identifiers, with optional account./org. scope prefixes" },
        { name: "sort", description: "Sort expression (API sort query param)" },
      ],
      relatedResources: [
        {
          resourceType: "release_activity",
          relationship: "composed_of",
          description: "Processes reference activities as phase steps",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/process/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseProcessListPreflight,
          queryParams: {
            search_term: "searchTerm",
            process_identifiers: "processIdentifiers",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List orchestration processes (paginated summary metadata)",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/process/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { process_id: "identifier" },
          queryParams: { git_branch: "git_branch" },
          paramsSchema: gitBranchGetParams,
          responseExtractor: rmgYamlEntityExtract,
          description: "Get orchestration process YAML and identifier by process_id",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/process`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Create an orchestration process from YAML",
        },
        update: {
          method: "PUT",
          path: `${RMG}/orchestration/process/{identifier}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { process_id: "identifier" },
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Update an orchestration process YAML (full replacement)",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/process/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { process_id: "identifier" },
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete an orchestration process by process_id",
        },
      },
      executeActions: {
        get_expanded: {
          method: "GET",
          path: `${RMG}/orchestration/process/{identifier}/expanded`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { process_id: "identifier" },
          queryParams: { git_branch: "git_branch" },
          paramsSchema: gitBranchGetParams,
          responseExtractor: rmgYamlEntityExtract,
          actionDescription: "Get executable YAML for a blueprint-backed process with phases and activities expanded; per-activity Git pins are preserved. Non-blueprint processes return HTTP 400; use harness_get release_process instead.",
        },
        list_attached_release_groups: {
          method: "POST",
          path: `${RMG}/orchestration/process/{identifier}/attachedReleaseGroups`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { process_id: "identifier" },
          queryParams: {
            search_term: "searchTerm",
            sort: "sort",
            page: "page",
            size: "size",
          },
          paramsSchema: attachedReleaseGroupsParams,
          bodyBuilder: (input) => input.body ?? {},
          bodySchema: {
            description: "Optional release-group scope filters; resource scope remains in query parameters.",
            fields: [
              { name: "filterOrgIdentifier", type: "string", required: false, description: "Filter attached groups by organization identifier" },
              { name: "filterProjectIdentifier", type: "string", required: false, description: "Filter attached groups by project identifier" },
            ],
          },
          responseExtractor: springPageExtract,
          actionDescription: "List release groups attached to a process, with optional body filters and paginated query parameters.",
        },
      },
    },
    {
      resourceType: "release_process_input",
      displayName: "Release Process Input",
      description:
        "Named YAML input configuration for an orchestration process. Requires process_id plus input_id for get/update/delete/validate; " +
        "create/update accept body.yaml and optional body.git_details.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["process_id", "input_id"],
      searchAliases: ["orchestration process input", "process input", "release input configuration"],
      listFilterFields: [
        { name: "process_id", required: true, description: "Parent orchestration process identifier" },
        { name: "search_term", description: "Filter process inputs by name or identifier substring" },
        { name: "sort", description: "Sort expression (API sort query param)" },
      ],
      relatedResources: [
        {
          resourceType: "release_process",
          relationship: "belongs_to",
          description: "Each input configuration belongs to an orchestration process",
        },
      ],
      compactItem: ({ identifier, name, description, status, createdAt, lastUpdatedAt, lastUpdatedBy, createdBy, git_details }) =>
        ({ identifier, name, description, status, createdAt, lastUpdatedAt, lastUpdatedBy, createdBy, git_details }),
      codeSpec: {
        format: "yaml",
        sourcePaths: ["yaml"],
        writeShape: { field: "yaml", carryFields: ["git_details"] },
        dynamicExpressions: ["harness_jexl", "v1_expr", "idp_param"],
      },
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/process/{processIdentifier}/input/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { process_id: "processIdentifier" },
          queryParams: {
            search_term: "searchTerm",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List input configurations for a process (requires process_id)",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/process/{processIdentifier}/input/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { process_id: "processIdentifier", input_id: "identifier" },
          queryParams: { git_branch: "git_branch" },
          paramsSchema: gitBranchGetParams,
          responseExtractor: rmgYamlEntityExtract,
          description: "Get process input YAML by process_id and input_id",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/process/{identifier}/input`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          confirmNote: releaseProcessInputConfirmNote("create"),
          pathParams: { process_id: "identifier" },
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Create a process input from YAML",
        },
        update: {
          method: "PUT",
          path: `${RMG}/orchestration/process/{processIdentifier}/input/{identifier}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          confirmNote: releaseProcessInputConfirmNote("update"),
          pathParams: { process_id: "processIdentifier", input_id: "identifier" },
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Update a process input YAML (full replacement)",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/process/{processIdentifier}/input/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          confirmNote: releaseProcessInputConfirmNote("delete"),
          pathParams: { process_id: "processIdentifier", input_id: "identifier" },
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete a process input by process_id and input_id",
        },
      },
      executeActions: {
        validate: {
          method: "POST",
          path: `${RMG}/orchestration/process/{processIdentifier}/input/{identifier}/validate`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          inputNormalizer: releaseProcessInputValidateTarget,
          pathParams: { process_id: "processIdentifier", input_id: "identifier" },
          responseExtractor: passthrough,
          actionDescription: "Validate activity input keys and required coverage without modifying state; HTTP 200 reports can contain warnings or errors.",
        },
      },
    },
    {
      resourceType: "release_activity",
      displayName: "Release Activity",
      description:
        "Orchestration activity definition (RMG) — a reusable step (pipeline, subprocess, or manual) " +
        "referenced by release processes. Use harness_list/get/create/update/delete with body.yaml. " +
        "Use harness_schema(resource_type='release_activity') for the full JSON Schema. " +
        "Search aliases: orchestration activity, RMG activity, release step.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["activity_id"],
      searchAliases: ["orchestration activity", "rmg activity", "release step", "activity yaml"],
      listFilterFields: [
        { name: "search_term", description: "Filter activities by name or identifier substring" },
        { name: "sort", description: "Sort expression (API sort query param)" },
      ],
      relatedResources: [
        {
          resourceType: "release_process",
          relationship: "used_by",
          description: "Activities are composed into release processes",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/activity/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseFillScopeFromConfig,
          queryParams: {
            search_term: "searchTerm",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List orchestration activities (paginated summary metadata)",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/activity/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { activity_id: "identifier" },
          queryParams: { git_branch: "git_branch" },
          paramsSchema: gitBranchGetParams,
          responseExtractor: rmgYamlEntityExtract,
          description: "Get orchestration activity YAML and identifier by activity_id",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/activity`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Create an orchestration activity from YAML",
        },
        update: {
          method: "PUT",
          path: `${RMG}/orchestration/activity/{identifier}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { activity_id: "identifier" },
          bodyBuilder: yamlWriteBody,
          bodySchema: yamlBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          description: "Update an orchestration activity YAML (full replacement)",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/activity/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          pathParams: { activity_id: "identifier" },
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete an orchestration activity by activity_id",
        },
      },
      executeActions: {
        get_inputs: {
          method: "GET",
          path: `${RMG}/orchestration/activity/{activityRef}/inputs`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { activity_id: "activityRef" },
          responseExtractor: passthrough,
          actionDescription: "Get an activity's input definitions and values as activityInput YAML.",
        },
        list_for_process: {
          method: "GET",
          path: `${RMG}/orchestration/activity/processIdentifier/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { process_id: "identifier" },
          queryParams: {
            phase_identifier: "phaseIdentifier",
            cursor: "cursor",
            limit: "limit",
          },
          paramsSchema: {
            fields: [
              { name: "process_id", required: true, description: "Parent orchestration process identifier" },
              { name: "phase_identifier", required: false, description: "Optional phase identifier filter" },
              { name: "cursor", required: false, description: "Cursor returned by a previous nextRequest" },
              { name: "limit", required: false, description: "Maximum activities to return (API maximum 500)" },
            ],
          },
          responseExtractor: passthrough,
          actionDescription: "List activity definitions referenced by a process, optionally filtered by phase and paginated by cursor.",
        },
      },
    },
    {
      resourceType: "release_group",
      displayName: "Release Group",
      description:
        "A scheduled group of releases with a cadence, components, and orchestration process. " +
        "Use update for full PUT replacement; set_auto_execute_on_schedule is the partial PATCH for scheduled execution.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_group_id"],
      searchAliases: ["release schedule", "release cadence", "release governance"],
      listFilterFields: [
        { name: "search_term", description: "Filter release groups by name or identifier substring" },
        { name: "status", description: "Release status values to filter by", enum: RELEASE_GROUP_STATUSES },
        { name: "type", description: "Release type filter", enum: RELEASE_GROUP_TYPES },
        { name: "sort", description: "Sort array: [field, direction], where direction is asc or desc" },
      ],
      compactItem: ({
        id,
        identifier,
        name,
        description,
        color,
        tags,
        releaseVersion,
        releaseType,
        cadence,
        processIdentifier,
        processInputIdentifier,
        autoExecuteOnSchedule,
        lastUpdatedAt,
        lastUpdatedBy,
      }) => ({
        id,
        identifier,
        name,
        description,
        color,
        tags,
        releaseVersion,
        releaseType,
        cadence,
        processIdentifier,
        processInputIdentifier,
        autoExecuteOnSchedule,
        lastUpdatedAt,
        lastUpdatedBy,
      }),
      codeSpec: {
        format: "yaml",
        sourcePaths: ["yaml"],
        writeShape: {
          field: "yaml",
          carryFields: ["processIdentifier", "processInputIdentifier"],
        },
        dynamicExpressions: ["harness_jexl"],
      },
      relatedResources: [
        {
          resourceType: "release_conflict",
          relationship: "has_conflicts",
          description: "List pipeline execution conflicts for a release group",
        },
      ],
      executeHint:
        "Use set_auto_execute_on_schedule with resource_id and body.autoExecuteOnSchedule; list_components is account-scoped.",
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/releaseGroup/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "searchTerm",
            status: "status",
            type: "type",
            page: "page",
            size: "size",
            sort: "sort",
          },
          responseExtractor: springPageExtract,
          description: "List release groups with filtering and Spring pagination",
        },
        get: {
          method: "GET",
          path: `${RMG}/releaseGroup/{releaseGroupId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_group_id: "releaseGroupId" },
          responseExtractor: passthrough,
          description: "Get release group YAML, process references, Git branch, and scheduled execution setting",
        },
        create: {
          method: "POST",
          path: `${RMG}/releaseGroup`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          bodyBuilder: releaseGroupWriteBody,
          bodySchema: releaseGroupCreateSchema,
          responseExtractor: passthrough,
          description: "Create a release group; processGitBranch is required for a remote/Git-backed process",
        },
        update: {
          method: "PUT",
          path: `${RMG}/releaseGroup/{releaseGroupId}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { release_group_id: "releaseGroupId" },
          bodyBuilder: releaseGroupWriteBody,
          bodySchema: releaseGroupUpdateSchema,
          responseExtractor: passthrough,
          description: "Fully replace a release group; omit processGitBranch to preserve the current branch",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/releaseGroup/{releaseGroupId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { release_group_id: "releaseGroupId" },
          responseExtractor: releaseGroupDeleteExtract,
          description: "Delete a release group by ID",
        },
      },
      executeActions: {
        set_auto_execute_on_schedule: {
          method: "PATCH",
          path: `${RMG}/releaseGroup/{releaseGroupId}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { release_group_id: "releaseGroupId" },
          confirmNote: (input) => {
            const value = (input.body as Record<string, unknown> | undefined)?.autoExecuteOnSchedule;
            return typeof value === "boolean"
              ? `Sets autoExecuteOnSchedule=${value} for releases in this group.`
              : undefined;
          },
          bodyBuilder: releaseAutoExecuteBody,
          bodySchema: releaseAutoExecuteSchema,
          responseExtractor: passthrough,
          actionDescription: "Partially enable or disable automatic execution at scheduled release times",
          description: "PATCH only autoExecuteOnSchedule; false explicitly disables automatic execution",
        },
        list_components: {
          method: "GET",
          path: `${RMG}/releaseGroup/{releaseGroupId}/components`,
          scope: "account",
          validateInput: validateAccountOnlyScope,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_group_id: "releaseGroupId" },
          responseExtractor: passthrough,
          actionDescription: "List service, pipeline, and environment components attached to a release group",
          description: "List release group components using account-only scope",
        },
      },
    },
    {
      resourceType: "release_conflict",
      displayName: "Release Conflict",
      description:
        "A pipeline execution conflict associated with a release group. List requires release_group_id; " +
        "update associates a release ID and type with the execution. Both endpoints are account-scoped.",
      toolset: "release-management",
      scope: "account",
      supportedScopes: ["account"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["execution_id"],
      searchAliases: ["release group conflict", "pipeline conflict", "deployment conflict"],
      listFilterFields: [
        {
          name: "release_group_id",
          required: true,
          description: "Release group ID whose conflicts should be listed",
        },
        { name: "conflict_status", description: "Conflict status values to filter by", enum: CONFLICT_STATUSES },
        { name: "sort", description: "Sort array: [field, direction], where direction is asc or desc" },
      ],
      compactItem: ({
        planExecutionId,
        status,
        type,
        releaseInfoList,
        createdAt,
        lastUpdatedAt,
        conflictResolvedAt,
        pipelineName,
        pipelineIdentifier,
        runSequenceId,
        orgIdentifier,
        projectIdentifier,
        executionStatus,
        startTs,
        endTs,
        comment,
      }) => ({
        planExecutionId,
        status,
        type,
        releaseInfoList,
        createdAt,
        lastUpdatedAt,
        conflictResolvedAt,
        pipelineName,
        pipelineIdentifier,
        runSequenceId,
        orgIdentifier,
        projectIdentifier,
        executionStatus,
        startTs,
        endTs,
        comment,
      }),
      relatedResources: [
        {
          resourceType: "release_group",
          relationship: "belongs_to",
          description: "Release group whose pipeline execution conflicts are listed",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/releaseGroup/{releaseGroupId}/conflicts`,
          scope: "account",
          validateInput: validateAccountOnlyScope,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_group_id: "releaseGroupId" },
          queryParams: {
            conflict_status: "conflictStatus",
            page: "page",
            size: "size",
            sort: "sort",
          },
          responseExtractor: springPageExtract,
          description: "List release group conflicts with status filtering and Spring pagination; account-only scope",
        },
        update: {
          method: "PUT",
          path: `${RMG}/conflicts/{executionId}`,
          scope: "account",
          validateInput: validateAccountOnlyScope,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { execution_id: "executionId" },
          bodyBuilder: releaseConflictUpdateBody,
          bodySchema: releaseConflictUpdateSchema,
          responseExtractor: passthrough,
          description: "Update the release ID and type for a conflicting execution; account-only scope",
        },
      },
    },
    {
      resourceType: "release_freeze",
      displayName: "Release Freeze",
      description:
        "A release freeze window and its affected entities. List requires start_time and end_time epoch milliseconds " +
        "and supports cursor pagination; get returns the freeze's extracted entity identifiers.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["freeze_identifier"],
      searchAliases: ["release freeze window", "deployment freeze", "release governance freeze"],
      listFilterFields: [
        { name: "start_time", type: "number", required: true, description: "Range start, epoch milliseconds" },
        { name: "end_time", type: "number", required: true, description: "Range end, epoch milliseconds" },
        {
          name: "limit",
          type: "number",
          description: `Maximum items to return (default ${RMG_DEFAULT_FREEZE_LIMIT}, maximum ${RMG_MAX_FREEZE_LIMIT})`,
        },
        { name: "cursor", description: "Cursor from a previous response pagination.next_cursor" },
      ],
      compactItem: ({ identifier, name, expectedStartTs, expectedEndTs, orgIdentifier, projectIdentifier }) => ({
        identifier,
        name,
        expectedStartTs,
        expectedEndTs,
        orgIdentifier,
        projectIdentifier,
      }),
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/freeze/list`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          validateInput: validateReleaseFreezeRange,
          preflight: async (ctx) => {
            const { input } = ctx;
            const value = input.limit ?? input.size;
            if (value === undefined || value === "") {
              input.limit = RMG_DEFAULT_FREEZE_LIMIT;
              return;
            }
            const limit = Number(value);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > RMG_MAX_FREEZE_LIMIT) {
              throw new Error(`limit must be an integer between 1 and ${RMG_MAX_FREEZE_LIMIT}`);
            }
            input.limit = limit;
          },
          queryParams: {
            start_time: "startTime",
            end_time: "endTime",
            cursor: "cursor",
            limit: "limit",
          },
          responseExtractor: releaseFreezeListExtract,
          description: "List active freezes overlapping the required epoch-millisecond range with cursor pagination",
        },
        get: {
          method: "GET",
          path: `${RMG}/freeze/details/{freeze_identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { freeze_identifier: "freeze_identifier" },
          responseExtractor: passthrough,
          description: "Get freeze details and extracted service, environment, project, organization, and pipeline identifiers",
        },
      },
    },
    {
      resourceType: "release",
      displayName: "Release Execution",
      description:
        "A running or completed release instance (orchestration execution). harness_list returns releases in the " +
        `current org/project whose release start falls in the last ${RMG_DEFAULT_DAYS_BACK} days (override with days_back, ` +
        "start_ts/end_ts, or a predefined time_range); narrow further with search and server-side filters. " +
        "The list item `id` field or UI URL slug (e.g. identifier-1.0.0-abc) can be used as release_id. " +
        "Search aliases: active release, release execution, RMG release.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      codeSpec: {
        format: "yaml",
        sourcePaths: ["yaml"],
        writeShape: {
          field: "yaml",
          carryFields: ["startTs", "duration", "processIdentifier", "processInputIdentifier"],
        },
        dynamicExpressions: ["harness_jexl", "v1_expr", "idp_param"],
      },
      searchAliases: ["active release", "release execution", "rmg release", "running release"],
      listFilterFields: [
        {
          name: "search_term",
          description: "Search by release name or identifier (substring match)",
        },
        {
          name: "status",
          description: "Comma-separated release statuses, applied server-side",
          enum: [...RELEASE_STATUSES],
        },
        {
          name: "source",
          description: "Release source",
          enum: ["ADHOC", "RECURRING"],
        },
        {
          name: "release_group_ids",
          description: "Comma-separated release group IDs, applied server-side",
        },
        {
          name: "type",
          description: "Release type",
          enum: ["Orchestration", "Tracking"],
        },
        {
          name: "time_range",
          description: "Predefined UTC time range; CUSTOM requires start_ts and end_ts",
          enum: [...RELEASE_TIME_RANGES],
        },
        {
          name: "days_back",
          type: "number",
          description: `Days of history to search (default ${RMG_DEFAULT_DAYS_BACK}, max ${RMG_MAX_DAYS_BACK}; includes ${RMG_DAYS_FORWARD} days forward). Ignored when start_ts/end_ts are set.`,
        },
        {
          name: "start_ts",
          type: "number",
          description: "Release-start window start (epoch ms); required with CUSTOM and ignored for predefined ranges",
        },
        {
          name: "end_ts",
          type: "number",
          description: "Release-start window end (epoch ms); required with CUSTOM and ignored for predefined ranges",
        },
      ],
      relatedResources: [
        {
          resourceType: "release_execution_phase",
          relationship: "has_phases",
          description:
            "List execution phases via harness_list(resource_type=release_execution_phase, filters={ release_id })",
        },
        {
          resourceType: "release_execution_task",
          relationship: "has_tasks",
          description: "List manual execution tasks via harness_list(resource_type=release_execution_task, filters={ release_id })",
        },
        {
          resourceType: "release_execution_activity",
          relationship: "has_activity_executions",
          description:
            "List activity executions via harness_list(resource_type=release_execution_activity, filters={ release_id })",
        },
        {
          resourceType: "release_execution_phase_input",
          relationship: "has_phase_inputs",
          description: "Get phase inputs via harness_get resource_type=release_execution_phase_input",
        },
        {
          resourceType: "release_execution_phase_output",
          relationship: "has_phase_outputs",
          description: "Get phase outputs via harness_get resource_type=release_execution_phase_output",
        },
        {
          resourceType: "release_execution_activity_output",
          relationship: "has_activity_outputs",
          description: "Get activity outputs via harness_get resource_type=release_execution_activity_output",
        },
        {
          resourceType: "release_input",
          relationship: "has_release_input",
          description: "Get release input YAML via harness_get resource_type=release_input",
        },
        {
          resourceType: "release_process",
          relationship: "defined_by",
          description: "Release processes define the orchestration plan executed as releases",
        },
        {
          resourceType: "release_environment",
          relationship: "uses_environments",
          description: "List environments via harness_list(resource_type=release_environment, filters={ release_id })",
        },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${RMG}/release/list`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            size: "size",
            search_term: "searchTerm",
            time_range: "timeRange",
            start_ts: "startTs",
            end_ts: "endTs",
            status: "status",
            source: "source",
            release_group_ids: "releaseGroupIds",
            type: "type",
          },
          staticQueryParams: { type: "Orchestration" },
          skipScopeBodyInjection: true,
          preflight: releaseListPreflight,
          bodyBuilder: releaseListBody,
          responseExtractor: releaseListExtract,
          description:
            "List releases in a release-start time window with server-side status, source, group, and type filters. " +
            "Predefined time_range values omit timestamps; CUSTOM requires start_ts and end_ts.",
        },
        get: {
          method: "GET",
          path: `${RMG}/release/{releaseId}`,
          scope: "account",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          responseExtractor: releaseGetExtract,
          description:
            "Get release details by release_id (UUID from harness_list, or UI URL slug like identifier-1.0.0-abc); account-only, no org/project query params",
        },
        create: {
          method: "POST",
          path: `${RMG}/release/adhoc`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          preflight: releaseFillScopeFromConfig,
          bodyBuilder: (input) => releaseBody(input, RELEASE_CREATE_FIELDS),
          bodySchema: releaseCreateBodySchema,
          responseExtractor: passthrough,
          description:
            "Create an ad hoc release. body.processGitBranch is required for a Git-stored process, omitted for inline, and immutable after creation.",
        },
        update: {
          method: "PUT",
          path: `${RMG}/release/{releaseId}`,
          scope: "account",
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { release_id: "releaseId" },
          bodyBuilder: (input) => releaseBody(input, RELEASE_UPDATE_FIELDS),
          bodySchema: releaseUpdateBodySchema,
          responseExtractor: passthrough,
          description:
            "Update a release by UUID or slug; account-only. processGitBranch is create-only and is never emitted.",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/release/{releaseId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { release_id: "releaseId" },
          confirmNote: (input) =>
            `Deletes release "${String(input.release_id)}"; ADHOC also deletes its stub release group. This is destructive and cannot be undone.`,
          responseExtractor: rmgYamlEntityDeleteExtract,
          description:
            "Delete a Scheduled or InputWaiting release by UUID or slug. ADHOC also deletes its stub release group; RECURRING deletes only the release. Running or Paused releases cannot be deleted.",
        },
      },
      executeActions: {
        start: {
          method: "POST",
          path: `${RMG}/orchestration/execution/startRelease/{id}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { release_id: "id" },
          bodyBuilder: (input) => releaseBody(input, ["releaseInputYaml"]),
          bodySchema: releaseStartBodySchema,
          confirmNote: (input) => `Starts execution for release "${String(input.release_id)}".`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Start release execution with body.releaseInputYaml.",
        },
        action: {
          method: "POST",
          path: `${RMG}/release/{releaseId}/action`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { release_id: "releaseId" },
          bodyBuilder: (input) => releaseBody(input, ["action", "message"]),
          bodySchema: releaseActionBodySchema,
          confirmNote: (input) => `Aborts release "${String(input.release_id)}".`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Execute a release action. Currently action must be Abort; body.message is required.",
        },
        trigger_subprocess: {
          method: "POST",
          path: `${RMG}/release/{releaseId}/subprocess/trigger`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { release_id: "releaseId" },
          queryParams: { task_id: "task_id" },
          paramsSchema: releaseSubprocessParamsSchema,
          bodyBuilder: (input) => releaseBody(input, ["subprocessInfo"]),
          bodySchema: releaseSubprocessBodySchema,
          confirmNote: (input) =>
            `Triggers a subprocess for release "${String(input.release_id)}" from task "${String(input.task_id)}".`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Trigger a subprocess release from a task. params.task_id and body.subprocessInfo are required.",
        },
        list_activities: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/activities`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            start_ts: "startTs",
            end_ts: "endTs",
            limit: "limit",
            cursor: "cursor",
            status: "status",
          },
          paramsSchema: releaseActivitiesParamsSchema,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "List release activities between required start_ts and end_ts epoch-millisecond bounds, with optional status/limit/cursor.",
        },
        environment_dashboard: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/environmentDashboard`,
          scope: "account",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            search_term: "searchTerm",
            environment_identifiers: "environmentIdentifiers",
            infrastructure_identifiers: "infrastructureIdentifiers",
          },
          paramsSchema: environmentDashboardParamsSchema,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Get the release environment dashboard; account-only, with optional search/environment/infrastructure filters.",
        },
      },
    },
    {
      resourceType: "release_environment",
      displayName: "Release Environment",
      description:
        "Environments used by a release. Requires filters.release_id and supports cursor pagination and prefix search; the endpoint is account-only.",
      toolset: "release-management",
      scope: "account",
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release environment", "environment per release"],
      compactItem: (item) => ({
        identifier: item.identifier,
        ...(item.orgIdentifier !== undefined ? { orgIdentifier: item.orgIdentifier } : {}),
        ...(item.projectIdentifier !== undefined ? { projectIdentifier: item.projectIdentifier } : {}),
      }),
      listFilterFields: [
        { name: "release_id", required: true, description: "Release UUID or UI slug" },
        { name: "cursor", description: "Cursor from a previous response pagination.next_cursor" },
        { name: "limit", type: "number", description: "Maximum environments to return (API maximum 500)" },
        { name: "search_term", description: "Optional environment identifier prefix filter" },
      ],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/environments`,
          scope: "account",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            cursor: "cursor",
            limit: "limit",
            search_term: "searchTerm",
          },
          responseExtractor: releaseEnvironmentListExtract,
          description: "List environments for a release with cursor pagination and optional prefix search; account-only.",
        },
      },
    },
    {
      resourceType: "release_execution_phase",
      displayName: "Release Execution Phase",
      description:
        "An execution phase within a release (status, activity progress, timestamps). Requires release_id " +
        "(from harness_list release `id`, UI URL slug, or filters.release_id). Paste an RMG phases URL to auto-fill.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release phase", "execution phase", "rmg phase"],
      compactItem: ({
        name,
        identifier,
        description,
        status,
        start_ts,
        end_ts,
        phase_execution_id,
        retry_index,
        is_restartable,
        completed_activities,
        total_activities,
        activityCounts,
        failureInfo,
        group_type,
        parent_execution_id,
      }) => ({
        name,
        identifier,
        description,
        status,
        start_ts,
        end_ts,
        phase_execution_id,
        retry_index,
        is_restartable,
        completed_activities,
        total_activities,
        activityCounts,
        failureInfo,
        group_type,
        parent_execution_id,
      }),
      listFilterFields: [
        {
          name: "release_id",
          required: true,
          description: "Release id or UI slug (from harness_list `id` or RMG URL path segment)",
        },
        {
          name: "status",
          description: "Comma-separated phase statuses",
        },
        {
          name: "parent_execution_id",
          description: "Parent loop-container phase execution ID; returns its child iterations",
        },
      ],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
        {
          resourceType: "release_execution_phase_input",
          relationship: "consumes_inputs",
          description: "Get phase inputs via harness_get resource_type=release_execution_phase_input",
        },
        {
          resourceType: "release_execution_phase_output",
          relationship: "produces_outputs",
          description: "Get phase outputs via harness_get resource_type=release_execution_phase_output",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/execution/{releaseId}/phases`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: { status: "status", parent_execution_id: "parentExecutionId" },
          preflight: async ({ input }) => {
            normalizeReleasePhaseExecutionInput(input);
          },
          responseExtractor: releasePhaseListExtract,
          description: "List execution phases for a release (requires release_id)",
        },
      },
      executeActions: {
        retry_history: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/retry-history`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId", phase_identifier: "phaseIdentifier" },
          queryParams: { cursor: "cursor", limit: "limit" },
          paramsSchema: releaseExecutionPhaseRetryParamsSchema,
          responseExtractor: passthrough,
          actionDescription: "List retry attempts for a phase with cursor pagination. resource_id=release id/slug; params.phase_identifier is required.",
        },
        action: {
          method: "POST",
          path: `${RMG}/orchestration/execution/phase/{phaseExecutionId}/action`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { phase_execution_id: "phaseExecutionId" },
          paramsSchema: releaseExecutionPhaseIdParamsSchema,
          bodyBuilder: releasePhaseActionBody,
          bodySchema: releasePhaseActionBodySchema,
          confirmNote: releasePhaseActionConfirmNote,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Resume a paused phase or restart it with optional changed inputs. params.phase_execution_id is required; inputs are valid only for restart.",
        },
        list_artifact_updates: {
          method: "GET",
          path: `${RMG}/orchestration/execution/phase/{phaseExecutionId}/artifact-updates`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { phase_execution_id: "phaseExecutionId" },
          paramsSchema: releaseExecutionPhaseIdParamsSchema,
          responseExtractor: passthrough,
          actionDescription: "List release-artifact inputs with newer tags available for a paused phase. params.phase_execution_id is required.",
        },
      },
    },
    {
      resourceType: "release_execution_task",
      displayName: "Release Execution Task",
      description:
        "Manual execution tasks for a release (TODO, IN_PROGRESS, SUCCEEDED, FAILED, BLOCKED). Requires release_id " +
        "(UUID from harness_list release). Use harness_list with filters.release_id; optional status and limit filters.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release task", "manual task", "execution task"],
      listFilterFields: [
        {
          name: "release_id",
          required: true,
          description: "Release id or UI slug (from harness_list `id` or RMG URL path segment)",
        },
        {
          name: "status",
          description: "Filter tasks by status",
          enum: [...TASK_STATUSES],
        },
        {
          name: "limit",
          type: "number",
          description: `Max tasks to return (default ${RMG_DEFAULT_TASK_LIMIT}, max ${RMG_MAX_TASK_LIMIT}; harness_list size also accepted)`,
        },
        {
          name: "cursor",
          description: "Cursor for the next page (from previous response pagination.next_cursor)",
        },
      ],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/tasks`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            limit: "limit",
            status: "status",
            cursor: "cursor",
          },
          preflight: async ({ input }) => {
            normalizeReleaseTaskLimit(input);
          },
          responseExtractor: releaseTaskListExtract,
          description: "List manual tasks for a release (requires release_id)",
        },
      },
    },
    {
      resourceType: "release_execution_activity",
      displayName: "Release Activity Execution",
      description:
        "Runtime activity executions within a release (pipeline, subprocess, or manual steps). Requires release_id. " +
        "Supports pagination and filters: status (comma-separated OR), activity_type, phase_identifier, task user reference, time range. " +
        "Default sort: start_ts desc. Search aliases: release activity run, execution activity.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release activity execution", "execution activity", "activity run"],
      compactItem: ({
        identifier,
        name,
        description,
        status,
        type,
        phaseIdentifier,
        phaseName,
        rootReleaseId,
        startTs,
        endTs,
        start_ts,
        end_ts,
        processExecutionId,
        phaseExecutionId,
        activityExecutionId,
        activity_execution_id,
        retryIndex,
        retry_index,
        retryId,
        failureInfo,
        triggerInfo,
        pipeline,
        subprocess,
        manual,
        group_type,
        depends_on,
      }) => ({
        identifier,
        name,
        description,
        status,
        type,
        phaseIdentifier,
        phaseName,
        rootReleaseId,
        startTs,
        endTs,
        start_ts,
        end_ts,
        processExecutionId,
        phaseExecutionId,
        activityExecutionId,
        activity_execution_id,
        retryIndex,
        retry_index,
        retryId,
        failureInfo,
        triggerInfo,
        pipeline,
        subprocess,
        manual,
        group_type,
        depends_on,
      }),
      listFilterFields: [
        {
          name: "release_id",
          required: true,
          description: "Release id or UI slug (from harness_list `id` or RMG URL path segment)",
        },
        {
          name: "status",
          description: "Comma-separated statuses (OR logic)",
          enum: [...ACTIVITY_EXECUTION_STATUSES],
        },
        {
          name: "activity_type",
          description: "Comma-separated activity types",
          enum: [...ACTIVITY_EXECUTION_TYPES],
        },
        {
          name: "phase_identifier",
          description: "Filter to activities in a specific phase",
        },
        {
          name: "task_user_reference_id",
          description: "Filter to activities triggered by the task with this user_reference_id",
        },
        {
          name: "sort_field",
          description: "Sort field",
          enum: [...ACTIVITY_SORT_FIELDS],
        },
        {
          name: "sort_direction",
          description: "Sort direction",
          enum: ["asc", "desc"],
        },
        {
          name: "start_ts",
          type: "number",
          description: "Include activities with start_ts >= this value (epoch ms)",
        },
        {
          name: "end_ts",
          type: "number",
          description: "Include activities with start_ts <= this value (epoch ms)",
        },
      ],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
        {
          resourceType: "release_execution_phase",
          relationship: "in_phase",
          description: "Filter by phase_identifier from release_execution_phase list",
        },
        {
          resourceType: "release_execution_activity_output",
          relationship: "produces_outputs",
          description: "Get activity outputs via harness_get resource_type=release_execution_activity_output",
        },
        {
          resourceType: "release_execution_activity_input",
          relationship: "consumes_inputs",
          description:
            "Get activity inputs via harness_get resource_type=release_execution_activity_input " +
            "(requires activityExecutionId from list item, not YAML activity identifier)",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/execution/activities`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            page: "page",
            size: "size",
            sort: "sort",
            status: "status",
            activity_type: "type",
            phase_identifier: "phaseIdentifier",
            task_user_reference_id: "taskUserReferenceId",
            start_ts: "startTs",
            end_ts: "endTs",
          },
          preflight: async ({ input }) => {
            normalizeReleaseActivityExecutionInput(input);
          },
          responseExtractor: releaseActivityExecutionListExtract,
          description:
            "List paginated activity executions for a release. Default page=0, size=20, sort=start_ts desc.",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/release/{releaseId}/phase/{phaseIdentifier}/activity/{activityIdentifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: {
            release_id: "releaseId",
            phase_identifier: "phaseIdentifier",
            activity_identifier: "activityIdentifier",
          },
          queryParams: { activity_execution_id: "activityExecutionId", retry_index: "retryIndex" },
          paramsSchema: releaseExecutionActivityGetParamsSchema,
          responseExtractor: passthrough,
          description:
            "Get detailed activity execution information, including YAML and runtime details. resource_id=release id/slug; " +
            "params.phase_identifier and params.activity_identifier are required. Pin params.activity_execution_id or params.retry_index (zero is the original attempt).",
        },
      },
      executeActions: {
        list_for_phase: {
          method: "GET",
          path: `${RMG}/orchestration/execution/{releaseId}/phase/{phaseIdentifier}/activities`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId", phase_identifier: "phaseIdentifier" },
          queryParams: {
            phase_execution_id: "phaseExecutionId",
            status: "status",
            parent_execution_id: "parentExecutionId",
          },
          paramsSchema: releaseExecutionActivityPhaseParamsSchema,
          preflight: async ({ input }) => {
            normalizeReleasePhaseExecutionInput(input);
          },
          responseExtractor: releaseExecutionActivityListExtract,
          actionDescription: "List activities in one phase without pagination, with optional phaseExecutionId, status, and loop-parent filters.",
        },
        retry_history: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/activity/{activityIdentifier}/retry-history`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: {
            release_id: "releaseId",
            phase_identifier: "phaseIdentifier",
            activity_identifier: "activityIdentifier",
          },
          queryParams: {
            activity_execution_id: "activityExecutionId",
            cursor: "cursor",
            limit: "limit",
            max_retry_index: "maxRetryIndex",
          },
          paramsSchema: releaseExecutionActivityRetryParamsSchema,
          responseExtractor: passthrough,
          actionDescription: "List activity retry attempts with cursor pagination and optional activityExecutionId/maxRetryIndex pins; zero is the original attempt.",
        },
        submit_output: {
          method: "POST",
          path: `${RMG}/orchestration/execution/activity/{activityId}/output`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { activity_execution_id: "activityId" },
          paramsSchema: releaseExecutionActivityIdParamsSchema,
          bodyBuilder: releaseActivityOutputBody,
          bodySchema: releaseActivityOutputBodySchema,
          confirmNote: (input) => {
            const body = input.body as Record<string, unknown> | undefined;
            const outputs = Array.isArray(body?.outputs) ? body.outputs : [];
            return `Submits outputs ${releaseConfirmJson(outputs)} for activity execution ` +
              `"${String(input.activity_execution_id)}" and completes its output-waiting transition` +
              `${outputs.length === 0 ? " with no output values" : ""}.`;
          },
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Submit outputs for a manual activity waiting for output. params.activity_execution_id and body.outputs are required; an empty outputs array is valid.",
        },
        resolve_on_hold: {
          method: "POST",
          path: `${RMG}/orchestration/activity/{activityExecutionId}/onhold/action`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { activity_execution_id: "activityExecutionId" },
          paramsSchema: releaseExecutionActivityIdParamsSchema,
          bodyBuilder: releaseOnHoldActivityBody,
          bodySchema: releaseOnHoldActivityBodySchema,
          confirmNote: releaseOnHoldActivityConfirmNote,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Retry or ignore an on-hold activity. params.activity_execution_id is required; retry accepts inputs/retryWith, ignore accepts outputs.",
        },
      },
    },
    {
      resourceType: "release_execution_phase_output",
      displayName: "Release Execution Phase Output",
      description:
        "Execution outputs (variables, artifacts, runtime data) for a release phase. " +
        "Use harness_get with resource_id=release id/slug and params.phase_identifier.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release phase output", "phase output", "execution variable"],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
        {
          resourceType: "release_execution_phase",
          relationship: "from_phase",
          description: "phase_identifier comes from release_execution_phase list",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/output`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathBuilder: (input) => releaseExecutionPhaseOutputPath(input),
          queryParams: { phase_execution_id: "phaseExecutionId" },
          paramsSchema: releaseExecutionPhaseOutputParamsSchema,
          responseExtractor: releasePhaseOutputGetExtract,
          description:
            "Get execution outputs for a phase. resource_id=release id/slug; params.phase_identifier required. " +
            "Optional params.phase_execution_id disambiguates multiple phase execution records.",
        },
      },
      executeActions: {
        grouped: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/output/v2`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathBuilder: (input) => `${releaseExecutionPhaseOutputPath(input)}/v2`,
          queryParams: { phase_execution_id: "phaseExecutionId" },
          paramsSchema: releaseExecutionPhaseOutputParamsSchema,
          responseExtractor: releaseGroupedOutputExtract,
          actionDescription: "Get grouped phase outputs, one group per webhook signal or execution. Optional params.phase_execution_id pins a runtime phase row.",
        },
      },
    },
    {
      resourceType: "release_execution_phase_input",
      displayName: "Release Execution Phase Input",
      description:
        "Runtime input values for a release phase execution. Use harness_get with resource_id=release id/slug " +
        "and params.phase_identifier (YAML identifier from harness_list release_execution_phase). " +
        "Optional params.phase_execution_id pins a specific phase execution row.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release phase input", "phase input", "execution input"],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
        {
          resourceType: "release_execution_phase",
          relationship: "from_phase",
          description: "phase_identifier comes from release_execution_phase list",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/input`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathBuilder: (input) => releaseExecutionPhaseInputPath(input),
          queryParams: { phase_execution_id: "phaseExecutionId" },
          paramsSchema: releaseExecutionPhaseOutputParamsSchema,
          responseExtractor: releasePhaseInputGetExtract,
          description:
            "Get execution inputs for a phase. resource_id=release id/slug; params.phase_identifier required. " +
            "Optional params.phase_execution_id disambiguates multiple phase execution records.",
        },
      },
    },
    {
      resourceType: "release_execution_activity_output",
      displayName: "Release Execution Activity Output",
      description:
        "Execution outputs for a specific activity within a release phase. " +
        "Use harness_get with resource_id=release id/slug, params.phase_identifier, and params.activity_identifier " +
        "(YAML identifiers from release_execution_activity list).",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release activity output", "activity output", "execution variable"],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
        {
          resourceType: "release_execution_activity",
          relationship: "from_activity",
          description: "activity_identifier comes from release_execution_activity list",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/activity/{activityIdentifier}/output`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathBuilder: (input) => releaseExecutionActivityOutputPath(input),
          queryParams: { activity_execution_id: "activityExecutionId" },
          paramsSchema: releaseExecutionActivityOutputParamsSchema,
          responseExtractor: releaseActivityOutputGetExtract,
          description:
            "Get execution outputs for an activity. resource_id=release id/slug; " +
            "params.phase_identifier and params.activity_identifier required. " +
            "Optional params.activity_execution_id pins a specific runtime activity row.",
        },
      },
      executeActions: {
        grouped: {
          method: "GET",
          path: `${RMG}/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/activity/{activityIdentifier}/output/v2`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathBuilder: (input) => `${releaseExecutionActivityOutputPath(input)}/v2`,
          queryParams: { activity_execution_id: "activityExecutionId" },
          paramsSchema: releaseExecutionActivityOutputParamsSchema,
          responseExtractor: releaseGroupedOutputExtract,
          actionDescription: "Get grouped activity outputs, one group per webhook signal or execution. Optional params.activity_execution_id pins a runtime activity row.",
        },
      },
    },
    {
      resourceType: "release_input",
      displayName: "Release Execution Input",
      description:
        "Latest release input YAML for a release (global inputs). For per-phase runtime inputs use " +
        "harness_get resource_type=release_execution_phase_input with release id/slug and params.phase_identifier.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release input", "release input yaml", "execution input"],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Parent release instance",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/orchestration/execution/releaseInput/{releaseId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          responseExtractor: releaseInputGetExtract,
          description:
            "Get latest release input YAML. resource_id=release id/slug. Returns release_id, process_execution_id, yaml.",
        },
      },
    },
    {
      resourceType: "release_execution_activity_input",
      displayName: "Release Execution Activity Input",
      description:
        "Runtime input values for an activity execution. Requires activityExecutionId (UUID) from " +
        "harness_list release_execution_activity — not the YAML activity identifier.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["activity_execution_id"],
      searchAliases: ["release activity input", "activity input", "execution input"],
      relatedResources: [
        {
          resourceType: "release_execution_activity",
          relationship: "from_activity",
          description: "activityExecutionId comes from release_execution_activity list item",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/orchestration/execution/activity/{activityExecutionId}/input`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { activity_execution_id: "activityExecutionId" },
          responseExtractor: releaseActivityInputGetExtract,
          description:
            "Get activity execution inputs. resource_id=activityExecutionId from list item field activityExecutionId.",
        },
      },
    },
  ],
};
