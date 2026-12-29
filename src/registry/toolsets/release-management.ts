/**
 * Release Management (RMG) — orchestration definitions and release execution monitoring.
 * Paths use the hosted `/gateway/rmg/api/...` prefix.
 * Account via Harness-Account header (headerBasedScoping).
 */
import type { BodySchema, ParamsSchema, PreflightContext, ToolsetDefinition } from "../types.js";
import { encodePathSegment } from "../../utils/path.js";
import {
  normalizeReleaseActivityExecutionInput,
  normalizeReleasePhaseExecutionInput,
  normalizeReleaseTaskLimit,
  passthrough,
  releaseActivityExecutionListExtract,
  releaseActivityInputGetExtract,
  releaseActivityOutputGetExtract,
  releaseArtifactServiceGroupListExtract,
  releaseArtifactTrackerEntityExtract,
  releaseArtifactVersionCompact,
  releaseBlueprintAddVersionBody,
  releaseBlueprintConfirmNote,
  releaseBlueprintContentListExtract,
  releaseBlueprintCreateBody,
  releaseBlueprintInputConfirmNote,
  releaseBlueprintInputCreateBody,
  releaseBlueprintInputUpdateBody,
  releaseCatalogBundleBody,
  releaseCatalogBundleConfirmNote,
  releaseCatalogConfirmNote,
  releaseCatalogPageExtract,
  releaseCatalogWriteBody,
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
  releasePendingActionListExtract,
  releasePhaseInputGetExtract,
  releasePhaseListExtract,
  releasePhaseOutputGetExtract,
  releaseProcessExecutionPageExtract,
  releaseProcessListPreflight,
  releaseTaskListExtract,
  validateReleaseBlueprintCreateInput,
  validateReleaseBlueprintInputCreateInput,
  validateReleaseBlueprintVersion,
  validateReleaseCatalogBundleCompare,
  validateReleaseCatalogBundleVersion,
  rmgNextRequestListExtract,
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
const RMG_DEFAULT_CURSOR_LIMIT = 20;
const RMG_MAX_CURSOR_LIMIT = 500;
const RMG_MAX_COMMENT_LENGTH = 1024;

const releaseTaskCommentBodySchema: BodySchema = {
  description: "Task comment text (required, maximum 1024 characters).",
  fields: [
    { name: "comment", type: "string", required: true, description: "Non-empty comment text, up to 1024 characters" },
  ],
};

const releaseTaskStatusBodySchema: BodySchema = {
  description: "Execution task status transition.",
  fields: [
    { name: "status", type: "string", required: true, enum: [...TASK_STATUSES], description: "New execution task status" },
  ],
};

const releaseTaskMetadataBodySchema: BodySchema = {
  description: "Execution task metadata update. At least one of name or description must be non-empty.",
  fields: [
    { name: "name", type: "string", required: false, description: "Updated task name" },
    { name: "description", type: "string", required: false, description: "Updated task description; clear it with an empty string only when also passing a non-empty name" },
  ],
};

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
const PROCESS_EXECUTION_TYPES = ["PROCESS", "RELEASE"] as const;
const PROMOTION_STATUSES = ["RUNNING", "SUCCEEDED", "FAILED"] as const;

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

const releaseBlueprintBodySchema: BodySchema = {
  description: "Process blueprint YAML. Create makes the first immutable version; add_version appends another.",
  fields: [
    {
      name: "yaml",
      type: "yaml",
      required: true,
      description: "Complete processBlueprint YAML; processBlueprint.id must match blueprint_id for add_version",
    },
  ],
};

const releaseBlueprintInputBodySchema: BodySchema = {
  description: "INLINE process input YAML for one immutable blueprint version; Git request fields are not supported.",
  fields: [
    {
      name: "yaml",
      type: "yaml",
      required: true,
      description: "Complete processInput YAML; processInput.id must match input_id for update",
    },
  ],
};

const releaseBlueprintIdentifierParams: ParamsSchema = {
  fields: [
    { name: "blueprint_id", required: true, description: "Process blueprint identifier" },
  ],
};

const releaseBlueprintVersionParams: ParamsSchema = {
  fields: [
    { name: "blueprint_id", required: true, description: "Process blueprint identifier" },
    { name: "version", required: true, description: "Immutable process blueprint version label" },
  ],
};

const releaseBlueprintInputTargetParams: ParamsSchema = {
  fields: [
    { name: "blueprint_id", required: true, description: "Parent process blueprint identifier" },
    { name: "version", required: true, description: "Parent immutable blueprint version label" },
    { name: "input_id", required: true, description: "INLINE process input identifier" },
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
  input: Readonly<Record<string, unknown>>,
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

function releaseTaskCommentBody(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const body = releaseBody(input, ["comment"]);
  const comment = body.comment;
  if (typeof comment !== "string" || comment.trim().length === 0) {
    throw new Error("body.comment is required and must be a non-empty string");
  }
  if (Array.from(comment).length > RMG_MAX_COMMENT_LENGTH) {
    throw new Error(`body.comment must be at most ${RMG_MAX_COMMENT_LENGTH} characters`);
  }
  return { comment };
}

function releaseTaskStatusBody(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const body = releaseBody(input, ["status"]);
  const status = body.status;
  if (typeof status !== "string" || !(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`body.status must be one of: ${TASK_STATUSES.join(", ")}`);
  }
  return { status };
}

function releaseTaskMetadataBody(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const body = releaseBody(input, ["name", "description"]);
  for (const field of ["name", "description"] as const) {
    if (body[field] !== undefined && typeof body[field] !== "string") {
      throw new Error(`body.${field} must be a string`);
    }
  }
  if ((body.name === undefined || body.name === "") && (body.description === undefined || body.description === "")) {
    throw new Error("At least one of body.name or body.description must be a non-empty string");
  }
  return body;
}

async function releaseCursorListPreflight({ input }: PreflightContext): Promise<void> {
  if (input.limit === undefined && input.size !== undefined) input.limit = input.size;
  if (input.limit === undefined) input.limit = RMG_DEFAULT_CURSOR_LIMIT;
  if (typeof input.limit !== "number" || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > RMG_MAX_CURSOR_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${RMG_MAX_CURSOR_LIMIT}`);
  }
}

function releaseExecutionTaskCompactItem({
  identifier,
  name,
  description,
  status,
  required,
  userGroups,
  expectedDuration,
  actualDuration,
  createdAt,
  lastUpdatedAt,
  taskExecutionId,
  failureInfo,
  userReferenceId,
  triggeredBy,
  executionContext,
}: Record<string, unknown>): Record<string, unknown> {
  return {
    identifier,
    name,
    description,
    status,
    required,
    userGroups,
    expectedDuration,
    actualDuration,
    createdAt,
    lastUpdatedAt,
    taskExecutionId,
    failureInfo,
    userReferenceId,
    triggeredBy,
    executionContext,
  };
}

function releaseApprovalCompactItem({
  approvalId,
  name,
  orgIdentifier,
  projectIdentifier,
  pipelineIdentifier,
  pipelineName,
  planExecutionId,
  runSequenceId,
  runSequence,
  status,
  type,
  approvalInfo,
  nodeExecutionId,
  stageIdentifier,
  stepIdentifier,
  deadline,
  createdAt,
  lastModifiedAt,
  approvalMessage,
  errorMessage,
  userGroups,
  triggeredBy,
  executionContext,
}: Record<string, unknown>): Record<string, unknown> {
  return {
    approvalId,
    name,
    orgIdentifier,
    projectIdentifier,
    pipelineIdentifier,
    pipelineName,
    planExecutionId,
    runSequenceId,
    runSequence,
    status,
    type,
    approvalInfo,
    nodeExecutionId,
    stageIdentifier,
    stepIdentifier,
    deadline,
    createdAt,
    lastModifiedAt,
    approvalMessage,
    errorMessage,
    userGroups,
    triggeredBy,
    executionContext,
  };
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

const releaseProcessExecutionCreateParamsSchema: ParamsSchema = {
  fields: [
    { name: "process_id", required: true, description: "Orchestration process identifier to execute" },
  ],
};

const releaseProcessExecutionCreateBodySchema: BodySchema = {
  description: "Direct process execution input. gitBranch is optional; the service uses the default branch when it is omitted.",
  fields: [
    { name: "inputIdentifier", type: "string", required: true, description: "Process input identifier to use for this execution" },
    { name: "inputYaml", type: "yaml", required: true, description: "Input YAML for global and phase inputs" },
    { name: "gitBranch", type: "string", required: false, description: "Remote process/activity branch; omit to use the default branch" },
  ],
};

const releasePromotionTargetParamsSchema: ParamsSchema = {
  fields: [
    { name: "process_execution_id", required: true, description: "Running process execution containing the Promote phase" },
    { name: "phase_identifier", required: true, description: "Promote phase identifier; the phase must be paused in the running execution" },
  ],
};

const releasePromotionPhaseParamsSchema: ParamsSchema = {
  fields: [
    { name: "process_execution_id", required: true, description: "Process execution containing the Promote phase" },
    { name: "phase_identifier", required: true, description: "Promote phase identifier" },
  ],
};

const releasePromotionBodySchema: BodySchema = {
  description: "Catalog bundle to promote. Both fields are required; Git request fields are not accepted.",
  fields: [
    { name: "catalogIdentifier", type: "string", required: true, description: "Catalog identifier accepted by the Promote phase" },
    { name: "bundleNumber", type: "number", required: true, description: "Positive bundle number within the catalog" },
  ],
};

function validateReleasePromotionInput(input: Readonly<Record<string, unknown>>): void {
  for (const field of ["process_execution_id", "phase_identifier"] as const) {
    if (typeof input[field] !== "string" || input[field].trim().length === 0) {
      throw new Error(`${field} is required and must be a non-empty string`);
    }
  }
  const body = releaseBody(input, ["catalogIdentifier", "bundleNumber"]);
  if (typeof body.catalogIdentifier !== "string" || body.catalogIdentifier.trim().length === 0) {
    throw new Error("body.catalogIdentifier is required and must be a non-empty string");
  }
  if (typeof body.bundleNumber !== "number" || !Number.isSafeInteger(body.bundleNumber) || body.bundleNumber < 1) {
    throw new Error("body.bundleNumber is required and must be a positive integer");
  }
}

function releasePromotionBody(input: Record<string, unknown>): Record<string, unknown> {
  return releaseBody(input, ["catalogIdentifier", "bundleNumber"]);
}

function validateReleasePromotionListInput(input: Readonly<Record<string, unknown>>): void {
  if (input.bundle_number === undefined) return;
  if (typeof input.catalog_identifier !== "string" || input.catalog_identifier.trim().length === 0) {
    throw new Error("catalog_identifier is required when bundle_number is set");
  }
  if (typeof input.bundle_number !== "number" || !Number.isSafeInteger(input.bundle_number) || input.bundle_number < 1) {
    throw new Error("bundle_number must be a positive integer");
  }
}

function releasePromotionDetailTarget(input: Record<string, unknown>): void {
  if (input.promotion_id === undefined && typeof input.resource_id === "string") {
    input.promotion_id = input.resource_id;
  }
}

function releasePromotionConfirmNote(input: Record<string, unknown>): string {
  const body = input.body as Record<string, unknown> | undefined;
  const org = input.resource_scope === "account" ? undefined : input.org_id;
  const project = input.resource_scope === "account" || input.resource_scope === "org" ? undefined : input.project_id;
  const location = [
    typeof org === "string" && org ? `org ${JSON.stringify(org)}` : undefined,
    typeof project === "string" && project ? `project ${JSON.stringify(project)}` : undefined,
  ].filter(Boolean).join(", ");
  const scope = location
    ? ` in ${location}`
    : ` at ${typeof input.resource_scope === "string" ? input.resource_scope : "account"} scope`;
  return `Runs Promote phase "${String(input.phase_identifier)}" once in process execution "${String(input.process_execution_id)}"${scope} ` +
    `with catalog "${String(body?.catalogIdentifier)}" bundle ${String(body?.bundleNumber)}. The phase must be paused in a running execution.`;
}

const releaseProcessPhaseActivitiesParamsSchema: ParamsSchema = {
  fields: [
    { name: "phase_identifier", required: true, description: "Phase identifier from release_execution_phase" },
    { name: "phase_execution_id", required: false, description: "Optional phase execution ID" },
    { name: "parent_execution_id", required: false, description: "Parent loop-container activity execution ID" },
    { name: "status", required: false, description: "Optional comma-separated activity statuses" },
  ],
};

type ReleaseExecutionParent =
  | { kind: "release"; id: string }
  | { kind: "process"; id: string };

function requireReleaseExecutionParent(input: Readonly<Record<string, unknown>>): ReleaseExecutionParent {
  const normalize = (value: unknown, field: string): string | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
    return value.trim();
  };
  const releaseId = normalize(input.release_id, "release_id");
  const processExecutionId = normalize(input.process_execution_id, "process_execution_id");
  if ((releaseId !== undefined) === (processExecutionId !== undefined)) {
    throw new Error("Exactly one of release_id or process_execution_id is required");
  }
  return releaseId !== undefined
    ? { kind: "release", id: releaseId }
    : { kind: "process", id: processExecutionId! };
}

function releaseExecutionPhaseListPath(input: Record<string, unknown>): string {
  const parent = requireReleaseExecutionParent(input);
  return parent.kind === "release"
    ? `${RMG}/orchestration/execution/${encodePathSegment(parent.id)}/phases`
    : `${RMG}/orchestration/process/execution/${encodePathSegment(parent.id)}/phases`;
}

function releaseExecutionActivityListPath(input: Record<string, unknown>): string {
  const parent = requireReleaseExecutionParent(input);
  return parent.kind === "release"
    ? `${RMG}/release/${encodePathSegment(parent.id)}/execution/activities`
    : `${RMG}/orchestration/process/execution/${encodePathSegment(parent.id)}/activity/list`;
}

function releaseInputPath(input: Record<string, unknown>): string {
  const parent = requireReleaseExecutionParent(input);
  return parent.kind === "release"
    ? `${RMG}/orchestration/execution/releaseInput/${encodePathSegment(parent.id)}`
    : `${RMG}/orchestration/process/execution/${encodePathSegment(parent.id)}/Input`;
}

function validateReleaseExecutionActivityListInput(input: Readonly<Record<string, unknown>>): void {
  const parent = requireReleaseExecutionParent(input);
  const unsupported = (parent.kind === "process"
    ? ["activity_type", "phase_identifier", "task_user_reference_id", "start_ts", "end_ts"]
    : ["phase_execution_id", "search_term"]
  ).filter((field) => input[field] !== undefined && input[field] !== null && input[field] !== "");
  if (unsupported.length > 0) {
    throw new Error(`${unsupported.join(", ")} not supported with ${parent.kind === "process" ? "process_execution_id" : "release_id"}`);
  }
}

function normalizeReleaseProcessExecutionHistoryInput(input: Record<string, unknown>): void {
  normalizeReleasePhaseExecutionInput(input);
  const timeRange = typeof input.time_range === "string" ? input.time_range.trim() : "";
  if (timeRange) input.time_range = timeRange;
  if (timeRange && timeRange !== "CUSTOM") {
    delete input.start_ts;
    delete input.end_ts;
    return;
  }
  if (timeRange === "CUSTOM" && (
    input.start_ts == null || input.start_ts === "" ||
    input.end_ts == null || input.end_ts === ""
  )) {
    throw new Error("start_ts and end_ts are required when time_range is CUSTOM");
  }
}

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

function releaseExecutionActivityDetailTarget(input: Record<string, unknown>): void {
  if (
    input.release_id === undefined &&
    typeof input.resource_id === "string" &&
    input.process_execution_id === input.resource_id
  ) {
    input.release_id = input.resource_id;
    delete input.process_execution_id;
  }
}

const ARTIFACT_TRACKER_GIT_PROVIDER_TYPES = ["THIRD_PARTY", "HARNESS_CODE"] as const;

const ARTIFACT_TRACKER_SETTINGS_WRITE_FIELDS = [
  "name",
  "defaultGitConnectorRef",
  "defaultGitProviderType",
  "defaultTicketConnectorRef",
  "defaultTicketRegex",
  "defaultK8sConnectorRef",
  "defaultDockerConnectorRef",
  "defaultK8sNamespace",
  "defaultUseSemanticVersion",
] as const;

const ARTIFACT_TRACKER_SERVICE_MAPPING_WRITE_FIELDS = [
  "artifactPath",
  "serviceRef",
  "serviceOrgIdentifier",
  "serviceProjectIdentifier",
  "artifactRegistry",
  "settingsIdentifier",
  "gitConnectorRefOverride",
  "gitProviderTypeOverride",
  "ticketConnectorRefOverride",
  "ticketRegexOverride",
  "k8sConnectorRefOverride",
  "dockerConnectorRefOverride",
  "k8sNamespaceOverride",
  "useSemanticVersionOverride",
] as const;

const artifactTrackerSettingsBodyFields: BodySchema["fields"] = [
  { name: "name", type: "string", required: true, description: "Human-readable settings name" },
  { name: "defaultGitConnectorRef", type: "string", required: false, description: "Default connector for THIRD_PARTY Git; omit for HARNESS_CODE" },
  {
    name: "defaultGitProviderType",
    type: "string",
    required: false,
    enum: [...ARTIFACT_TRACKER_GIT_PROVIDER_TYPES],
    description: "Git provider used by changeset pipelines; defaults to THIRD_PARTY when unset. HARNESS_CODE needs no connector",
  },
  { name: "defaultTicketConnectorRef", type: "string", required: false, description: "Default ticket connector reference" },
  { name: "defaultTicketRegex", type: "string", required: false, description: "Default regular expression for ticket keys in commit messages" },
  { name: "defaultK8sConnectorRef", type: "string", required: false, description: "Default Kubernetes connector reference" },
  { name: "defaultDockerConnectorRef", type: "string", required: false, description: "Default Docker/container registry connector reference" },
  { name: "defaultK8sNamespace", type: "string", required: false, description: "Default Kubernetes namespace" },
  { name: "defaultUseSemanticVersion", type: "boolean", required: false, description: "Default semantic-version-aware previous-artifact resolution for linked mappings" },
];

const artifactTrackerSettingsCreateSchema: BodySchema = {
  description: "Create artifact tracker settings. Git defaults are inherited by linked service mappings.",
  fields: [
    { name: "identifier", type: "string", required: true, description: "Unique settings identifier" },
    ...artifactTrackerSettingsBodyFields,
  ],
};

const artifactTrackerSettingsUpsertSchema: BodySchema = {
  description: "Create or replace settings at resource_id using the PUT upsert endpoint; name is required and identifier is taken from the path.",
  fields: artifactTrackerSettingsBodyFields,
};

const artifactTrackerServiceMappingBodyFields: BodySchema["fields"] = [
  { name: "artifactPath", type: "string", required: false, description: "Artifact path or image name to track" },
  { name: "serviceRef", type: "string", required: false, description: "Referenced CD service identifier" },
  { name: "serviceOrgIdentifier", type: "string", required: false, description: "Organization of a cross-scope CD service; empty means the mapping scope" },
  { name: "serviceProjectIdentifier", type: "string", required: false, description: "Project of the CD service; requires serviceOrgIdentifier" },
  { name: "artifactRegistry", type: "string", required: false, description: "Artifact registry to track" },
  { name: "settingsIdentifier", type: "string", required: true, description: "Linked artifact tracker settings identifier" },
  { name: "gitConnectorRefOverride", type: "string", required: false, description: "THIRD_PARTY Git connector override; otherwise resolved from linked settings. Omit for HARNESS_CODE" },
  {
    name: "gitProviderTypeOverride",
    type: "string",
    required: false,
    enum: [...ARTIFACT_TRACKER_GIT_PROVIDER_TYPES],
    description: "Git provider override; otherwise resolved from linked settings. HARNESS_CODE needs no connector",
  },
  { name: "ticketConnectorRefOverride", type: "string", required: false, description: "Ticket connector override for linked settings" },
  { name: "ticketRegexOverride", type: "string", required: false, description: "Ticket regular-expression override for linked settings" },
  { name: "k8sConnectorRefOverride", type: "string", required: false, description: "Kubernetes connector override for linked settings" },
  { name: "dockerConnectorRefOverride", type: "string", required: false, description: "Docker/container registry connector override for linked settings" },
  { name: "k8sNamespaceOverride", type: "string", required: false, description: "Kubernetes namespace override for linked settings" },
  { name: "useSemanticVersionOverride", type: "boolean", required: false, description: "Semantic-versioning override; false explicitly disables the linked settings default" },
];

const artifactTrackerServiceMappingCreateSchema: BodySchema = {
  description: "Create a service mapping. Connector and provider overrides take precedence over linked settings defaults.",
  fields: [
    { name: "identifier", type: "string", required: false, description: "Optional identifier; auto-generated from service, registry, and path when omitted" },
    { ...artifactTrackerServiceMappingBodyFields[0]!, required: true },
    ...artifactTrackerServiceMappingBodyFields.slice(1),
  ],
};

const artifactTrackerServiceMappingUpdateSchema: BodySchema = {
  description: "Replace a service mapping. settingsIdentifier is required; false boolean overrides are preserved.",
  fields: artifactTrackerServiceMappingBodyFields,
};

const changesetTagsUpdateSchema: BodySchema = {
  description: "Edit the changeset's from/to artifact tags.",
  fields: [
    { name: "fromArtifactTag", type: "string", required: false, description: "Starting artifact tag" },
    { name: "toArtifactTag", type: "string", required: false, description: "Ending artifact tag" },
  ],
};

const artifactTrackerPageParams: ParamsSchema["fields"] = [
  { name: "page", required: false, description: "Zero-based page number" },
  { name: "size", required: false, description: "Page size" },
];

function validateArtifactTrackerUpdateIdentifier(input: Readonly<Record<string, unknown>>): void {
  const body = input.body;
  if (body === null || typeof body !== "object" || Array.isArray(body)) return;
  const identifier = (body as Record<string, unknown>).identifier;
  if (identifier === undefined) return;
  const target = input.settings_id ?? input.mapping_id ?? input.resource_id;
  if (identifier !== target) {
    throw new Error(`body.identifier must match resource_id ${JSON.stringify(target)}; artifact tracker identifiers cannot be changed`);
  }
}

const ARTIFACT_TRACKER_CURRENT_VALUE = "_artifactTrackerCurrentValue";

function artifactTrackerUpdatePrefetch(resourceType: string) {
  return async ({ input, client, registry, signal }: PreflightContext): Promise<void> => {
    delete input[ARTIFACT_TRACKER_CURRENT_VALUE];
    const getInput = { ...input };
    delete getInput.body;
    input[ARTIFACT_TRACKER_CURRENT_VALUE] = await registry.dispatch(client, resourceType, "get", getInput, signal);
  };
}

function artifactTrackerReplacementPreview(input: Record<string, unknown>, fields: readonly string[]): string | undefined {
  const body = input.body;
  const current = input[ARTIFACT_TRACKER_CURRENT_VALUE];
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
  const next = body as Record<string, unknown>;
  const previous = current as Record<string, unknown>;
  const replacing: Record<string, { from: unknown; to: unknown }> = {};
  const clearing: Record<string, unknown> = {};
  for (const field of fields) {
    const before = previous[field];
    const after = next[field];
    if (after === undefined && before !== undefined) clearing[field] = before;
    if (after !== undefined && before !== undefined && JSON.stringify(after) !== JSON.stringify(before)) {
      replacing[field] = { from: before, to: after };
    }
  }
  if (Object.keys(replacing).length === 0 && Object.keys(clearing).length === 0) return undefined;
  return releaseConfirmJson({ replacing, clearing });
}

function artifactTrackerSettingsUpdateConfirmNote(input: Record<string, unknown>): string {
  const preview = artifactTrackerReplacementPreview(input, ARTIFACT_TRACKER_SETTINGS_WRITE_FIELDS);
  return `Create or fully replace settings "${String(input.settings_id ?? input.resource_id)}". ` +
    (preview ? `Stored changes: ${preview}. ` : "No stored-value diff is available. ") +
    "Existing connector, ticket, Kubernetes, Docker, and semantic-versioning defaults omitted from this body are cleared; " +
    "call harness_get first and resupply every value to preserve.";
}

function artifactTrackerMappingUpdateConfirmNote(input: Record<string, unknown>): string {
  const preview = artifactTrackerReplacementPreview(input, ARTIFACT_TRACKER_SERVICE_MAPPING_WRITE_FIELDS);
  return `Fully replace service mapping "${String(input.mapping_id ?? input.resource_id)}". ` +
    (preview ? `Stored changes: ${preview}. ` : "No stored-value diff is available. ") +
    "Existing fields and overrides omitted from this body are cleared; call harness_get first and resupply every value to preserve.";
}

function validateChangesetRetryBody(input: Readonly<Record<string, unknown>>): void {
  const body = input.body;
  if (body !== null && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0) {
    throw new Error("release_changeset.retry does not accept a request body");
  }
}

const releaseCatalogBodySchema: BodySchema = {
  description:
    "Complete catalog YAML. Git blocks under catalog.components[].git are opaque YAML only; Git components are not supported yet and no successful Git activation is advertised.",
  fields: [
    {
      name: "yaml",
      type: "yaml",
      required: true,
      description:
        "Catalog YAML with catalog.id, name, and components. Opaque git.provider/connector/repo/branch/include-paths/exclude-paths values are preserved; use harness_schema(resource_type='release_catalog') for the live schema.",
    },
  ],
};

const releaseCatalogBundleBodySchema: BodySchema = {
  description:
    "One version pick per catalog component, keyed by component identifier. Every catalog component requires exactly one pick.",
  fields: [
    {
      name: "items",
      type: "object",
      required: true,
      description: "Map of component identifier to { versionId }, using IDs from list_component_versions",
    },
  ],
};

const releaseCatalogParams: ParamsSchema = {
  fields: [{ name: "catalog_id", required: true, description: "Catalog identifier" }],
};

const releaseCatalogListParams: ParamsSchema = {
  fields: [
    ...releaseCatalogParams.fields,
    { name: "page", required: false, description: "Zero-based page number" },
    { name: "size", required: false, description: "Page size" },
  ],
};

const releaseCatalogComponentParams: ParamsSchema = {
  fields: [
    { name: "catalog_id", required: true, description: "Catalog identifier" },
    { name: "component_id", required: true, description: "Component identifier within the catalog" },
    { name: "page", required: false, description: "Zero-based page number" },
    { name: "size", required: false, description: "Page size" },
  ],
};

const releaseCatalogBundleParams: ParamsSchema = {
  fields: [
    { name: "catalog_id", required: true, description: "Catalog identifier" },
    { name: "version", required: true, description: "Positive bundle version number within the catalog" },
  ],
};

const releaseCatalogBundleCompareParams: ParamsSchema = {
  fields: [
    ...releaseCatalogBundleParams.fields,
    { name: "environment_id", required: true, description: "Environment identifier whose running component versions are compared" },
  ],
};

const releaseServiceArtifactSourceParams: ParamsSchema = {
  fields: [
    {
      name: "service_ref",
      required: true,
      description: "CD service identifier, optionally scope-qualified as org.<id> or account.<id>",
    },
  ],
};

function releaseCatalogCompactItem({
  id,
  identifier,
  name,
  componentCount,
  componentCountByKind,
  latestBundleVersion,
  lastUpdatedByUserName,
  lastUpdatedByEmail,
  createdAt,
  lastUpdatedAt,
}: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    identifier,
    name,
    componentCount,
    componentCountByKind,
    latestBundleVersion,
    lastUpdatedByUserName,
    lastUpdatedByEmail,
    createdAt,
    lastUpdatedAt,
  };
}

function compactPromotionVersion(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const { id, kind, location, name, key, repoRef, commitSha, discoveredAt } = value as Record<string, unknown>;
  return { id, kind, location, name, key, repoRef, commitSha, discoveredAt };
}

function releaseCatalogBundleCompactItem(item: Record<string, unknown>): Record<string, unknown> {
  const catalog = item.catalog !== null && typeof item.catalog === "object" && !Array.isArray(item.catalog)
    ? {
        identifier: (item.catalog as Record<string, unknown>).identifier,
        name: (item.catalog as Record<string, unknown>).name,
      }
    : item.catalog;
  const items = Array.isArray(item.items)
    ? item.items.map((entry) => {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return entry;
        const bundleItem = entry as Record<string, unknown>;
        return {
          componentIdentifier: bundleItem.componentIdentifier,
          version: compactPromotionVersion(bundleItem.version),
        };
      })
    : item.items;
  return {
    id: item.id,
    version: item.version,
    fingerprint: item.fingerprint,
    automatic: item.automatic,
    createdByUserName: item.createdByUserName,
    createdByEmail: item.createdByEmail,
    items,
    createdAt: item.createdAt,
    catalog,
  };
}

const releasePendingFilterQueryParams = {
  pending_on_me: "pendingOnMe",
  requested_by: "requestedBy",
  pending_on_user_id: "pendingOnUserId",
  pending_on_others: "pendingOnOthers",
};

const releasePendingQueueQueryParams = {
  ...releasePendingFilterQueryParams,
  next_cursor: "nextCursor",
  previous_cursor: "previousCursor",
  sort: "sort",
  size: "size",
};

const releasePendingFilterParams: ParamsSchema["fields"] = [
  { name: "pending_on_me", required: false, description: "When true, include only actions pending on the calling user" },
  { name: "requested_by", required: false, description: "Include only actions for activities triggered by this user identifier" },
  { name: "pending_on_user_id", required: false, description: "Include only actions pending on this specific user identifier" },
  { name: "pending_on_others", required: false, description: "When true, exclude actions pending on pending_on_user_id or the calling user" },
];

const releasePendingQueueParams: ParamsSchema["fields"] = [
  ...releasePendingFilterParams,
  { name: "next_cursor", required: false, description: "Opaque forward cursor from a previous response pagination.next_cursor" },
  { name: "previous_cursor", required: false, description: "Opaque backward cursor from a previous response pagination.previous_cursor" },
  { name: "sort", required: false, description: "Sort criteria FIELD,DIRECTION; approvals allow DEADLINE or CREATED_AT, tasks allow CREATED_AT" },
  { name: "size", required: false, description: "Maximum actions to return per page (API default 20)" },
];

const releaseReportGenerationBodySchema: BodySchema = {
  description: "Report time range in Unix epoch milliseconds.",
  fields: [
    { name: "startTs", type: "number", required: true, description: "Range start in Unix epoch milliseconds" },
    { name: "endTs", type: "number", required: true, description: "Range end in Unix epoch milliseconds" },
  ],
};

function validateReleasePendingFilters(
  input: Readonly<Record<string, unknown>>,
  ownFilter: "my_approvals" | "my_tasks" | "my_actions",
): void {
  for (const field of [ownFilter, "pending_on_me", "pending_on_others"] as const) {
    if (input[field] !== undefined && typeof input[field] !== "boolean") {
      throw new Error(`${field} must be a boolean`);
    }
  }
  for (const field of ["requested_by", "pending_on_user_id"] as const) {
    const value = input[field];
    if (value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
      throw new Error(`${field} must be a non-empty string`);
    }
  }
  if (ownFilter !== "my_actions" && input.size !== undefined && (
    typeof input.size !== "number" || !Number.isSafeInteger(input.size) || input.size < 1
  )) {
    throw new Error("size must be a positive integer");
  }
  if (ownFilter === "my_actions" && input.my_actions === true && input.requested_by !== undefined) {
    throw new Error("my_actions and requested_by are mutually exclusive");
  }
}

function releaseReportGenerationBody(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const body = releaseBody(input, ["startTs", "endTs"]);
  for (const field of ["startTs", "endTs"] as const) {
    if (typeof body[field] !== "number" || !Number.isSafeInteger(body[field])) {
      throw new Error(`body.${field} is required and must be a Unix epoch timestamp in milliseconds`);
    }
  }
  if (Number(body.startTs) > Number(body.endTs)) {
    throw new Error("body.startTs must be less than or equal to body.endTs");
  }
  return body;
}

function validateReleaseReportGenerationInput(input: Readonly<Record<string, unknown>>): void {
  if (typeof input.report_id !== "string" || input.report_id.trim().length === 0) {
    throw new Error("resource_id is required and must identify the release or release group");
  }
  releaseReportGenerationBody(input);
}

function normalizeReleaseReportGenerationInput(input: Record<string, unknown>): void {
  if (typeof input.report_id === "string") input.report_id = input.report_id.trim();
}

export const releaseManagementToolset: ToolsetDefinition = {
  name: "release-management",
  displayName: "Release Management",
  description:
    "Harness Release Management (RMG) — orchestration definitions (process/activity YAML) and release execution " +
    "monitoring and actions (search releases, get release/activity details, retry history, grouped outputs, " +
    "output submission, on-hold retry/ignore, phase resume/restart, and artifact updates). " +
    "Definitions: list/get/create/update/delete. Process blueprints use immutable versions and nested INLINE inputs. " +
    "Execution: harness_list resource_type=release (org/project scoped), harness_get release by id/slug, " +
    "harness_create release_process_execution for direct runs, harness_list release_execution_phase/release_execution_activity " +
    "with exactly one release_id or process_execution_id (release_execution_task requires release_id), " +
    "harness_get release|release_execution_activity by release ID; release_input accepts either parent ID; " +
    "harness_get release_execution_phase_input|release_execution_phase_output|release_execution_activity_output|release_execution_activity_input. " +
    "Task comments/status/metadata and Task events use release_execution_task_comment|release_execution_task|release_execution_event. " +
    "YAML JSON Schema: harness_schema(resource_type='release_process'|'release_activity'|'release_process_input'|'release_catalog') " +
    "or GET /gateway/rmg/api/yamlSchema?entityType=PROCESS|ACTIVITY|PROCESS_INPUT|CATALOG.",
  optIn: false,
  resources: [
    {
      resourceType: "release_artifact_tracker_settings",
      displayName: "Release Artifact Tracker Settings",
      description:
        "Artifact tracker defaults for Git, tickets, Kubernetes, Docker, and semantic versioning. " +
        "Update uses the settings PUT endpoint, which creates or replaces the settings at resource_id.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["settings_id"],
      searchAliases: ["artifact tracker configuration", "artifact tracker defaults", "changeset git settings"],
      compactItem: ({
        identifier,
        name,
        defaultGitConnectorRef,
        defaultGitProviderType,
        defaultTicketConnectorRef,
        defaultTicketRegex,
        defaultK8sConnectorRef,
        defaultDockerConnectorRef,
        builtInDefaultDockerConnectorRef,
        defaultK8sNamespace,
        defaultUseSemanticVersion,
        createdAt,
        lastUpdatedAt,
      }) => ({
        identifier,
        name,
        defaultGitConnectorRef,
        defaultGitProviderType,
        defaultTicketConnectorRef,
        defaultTicketRegex,
        defaultK8sConnectorRef,
        defaultDockerConnectorRef,
        builtInDefaultDockerConnectorRef,
        defaultK8sNamespace,
        defaultUseSemanticVersion,
        createdAt,
        lastUpdatedAt,
      }),
      relatedResources: [
        {
          resourceType: "release_artifact_tracker_service_mapping",
          relationship: "defaults_for",
          description: "Service mappings inherit these defaults unless they define overrides",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/artifact-tracker/settings`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { page: "page", size: "size" },
          responseExtractor: springPageExtract,
          description: "List artifact tracker settings with Spring pagination",
        },
        get: {
          method: "GET",
          path: `${RMG}/v1/artifact-tracker/settings/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { settings_id: "identifier" },
          responseExtractor: releaseArtifactTrackerEntityExtract(["identifier", ...ARTIFACT_TRACKER_SETTINGS_WRITE_FIELDS]),
          description: "Get artifact tracker settings by identifier; returns the writable document used for JSON patches and PUT replacement",
        },
        create: {
          method: "POST",
          path: `${RMG}/v1/artifact-tracker/settings`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => releaseBody(input, ["identifier", ...ARTIFACT_TRACKER_SETTINGS_WRITE_FIELDS]),
          bodySchema: artifactTrackerSettingsCreateSchema,
          responseExtractor: passthrough,
          userFixableStatuses: [409],
          description: "Create artifact tracker settings; HARNESS_CODE Git requires no connector",
        },
        update: {
          method: "PUT",
          path: `${RMG}/v1/artifact-tracker/settings/{identifier}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { settings_id: "identifier" },
          validateInput: validateArtifactTrackerUpdateIdentifier,
          bodyBuilder: (input) => releaseBody(input, ARTIFACT_TRACKER_SETTINGS_WRITE_FIELDS),
          bodySchema: artifactTrackerSettingsUpsertSchema,
          responseExtractor: passthrough,
          confirmNote: artifactTrackerSettingsUpdateConfirmNote,
          confirmPrefetch: artifactTrackerUpdatePrefetch("release_artifact_tracker_settings"),
          description: "Create or replace settings by identifier using the PUT upsert contract",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/v1/artifact-tracker/settings/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { settings_id: "identifier" },
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete artifact tracker settings by identifier",
        },
      },
    },
    {
      resourceType: "release_artifact_tracker_service_mapping",
      displayName: "Release Artifact Tracker Service Mapping",
      description:
        "Maps a CD service and artifact to tracker settings, with optional connector, Git provider, ticket, and versioning overrides. " +
        "Use list_tags to inspect tags and Git provenance for one mapping.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["mapping_id"],
      searchAliases: ["artifact service mapping", "artifact tracker service", "service artifact configuration"],
      listFilterFields: [
        { name: "settings_identifier", description: "Filter mappings by linked settings identifier" },
      ],
      compactItem: ({
        identifier,
        artifactPath,
        serviceRef,
        serviceOrgIdentifier,
        serviceProjectIdentifier,
        artifactRegistry,
        settingsIdentifier,
        gitConnectorRefOverride,
        gitProviderTypeOverride,
        ticketConnectorRefOverride,
        ticketRegexOverride,
        k8sConnectorRefOverride,
        dockerConnectorRefOverride,
        k8sNamespaceOverride,
        useSemanticVersionOverride,
        createdAt,
        lastUpdatedAt,
      }) => ({
        identifier,
        artifactPath,
        serviceRef,
        serviceOrgIdentifier,
        serviceProjectIdentifier,
        artifactRegistry,
        settingsIdentifier,
        gitConnectorRefOverride,
        gitProviderTypeOverride,
        ticketConnectorRefOverride,
        ticketRegexOverride,
        k8sConnectorRefOverride,
        dockerConnectorRefOverride,
        k8sNamespaceOverride,
        useSemanticVersionOverride,
        createdAt,
        lastUpdatedAt,
      }),
      relatedResources: [
        {
          resourceType: "release_artifact_tracker_settings",
          relationship: "inherits_from",
          description: "Linked settings supply defaults for fields without mapping overrides",
        },
        {
          resourceType: "release_artifact",
          relationship: "tracks",
          description: "Artifacts ingested under this mapping",
        },
      ],
      executeHint: "Use list_tags with resource_id set to the mapping identifier; page and size are optional params.",
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/artifact-tracker/service-mappings`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { settings_identifier: "settingsIdentifier", page: "page", size: "size" },
          responseExtractor: springPageExtract,
          description: "List service mappings, optionally filtered by linked settings",
        },
        get: {
          method: "GET",
          path: `${RMG}/v1/artifact-tracker/service-mappings/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { mapping_id: "identifier" },
          responseExtractor: releaseArtifactTrackerEntityExtract(["identifier", ...ARTIFACT_TRACKER_SERVICE_MAPPING_WRITE_FIELDS]),
          description: "Get a service mapping and its overrides by identifier; returns the writable document used for JSON patches and PUT replacement",
        },
        create: {
          method: "POST",
          path: `${RMG}/v1/artifact-tracker/service-mappings`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => releaseBody(input, ["identifier", ...ARTIFACT_TRACKER_SERVICE_MAPPING_WRITE_FIELDS]),
          bodySchema: artifactTrackerServiceMappingCreateSchema,
          responseExtractor: passthrough,
          userFixableStatuses: [409],
          description: "Create a service mapping linked to artifact tracker settings",
        },
        update: {
          method: "PUT",
          path: `${RMG}/v1/artifact-tracker/service-mappings/{identifier}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { mapping_id: "identifier" },
          validateInput: validateArtifactTrackerUpdateIdentifier,
          bodyBuilder: (input) => releaseBody(input, ARTIFACT_TRACKER_SERVICE_MAPPING_WRITE_FIELDS),
          bodySchema: artifactTrackerServiceMappingUpdateSchema,
          responseExtractor: passthrough,
          confirmNote: artifactTrackerMappingUpdateConfirmNote,
          confirmPrefetch: artifactTrackerUpdatePrefetch("release_artifact_tracker_service_mapping"),
          description: "Replace a service mapping and its overrides; false boolean values are preserved",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/v1/artifact-tracker/service-mappings/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { mapping_id: "identifier" },
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete a service mapping by identifier",
        },
      },
      executeActions: {
        list_tags: {
          method: "GET",
          path: `${RMG}/v1/artifact-tracker/service-mappings/{identifier}/tags`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { mapping_id: "identifier" },
          queryParams: { page: "page", size: "size" },
          paramsSchema: {
            fields: [
              { name: "mapping_id", required: true, description: "Service mapping identifier (or use resource_id)" },
              ...artifactTrackerPageParams,
            ],
          },
          responseExtractor: springPageExtract,
          skipDeepLink: true,
          actionDescription: "List distinct artifact tags for a mapping, newest first, including commitSha, repoName, and branch Git provenance",
        },
      },
    },
    {
      resourceType: "release_changeset",
      displayName: "Release Changeset",
      description:
        "A source-change range between two artifact tags, including pipeline status and commit counts. " +
        "List commits or retry its pipeline with execute; release_id enables parent-scope lookup for retry and commits.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["changeset_id"],
      searchAliases: ["artifact changeset", "change tracking", "artifact commit range"],
      listFilterFields: [
        { name: "release_id", description: "Release ID whose changesets should be listed" },
        { name: "artifact_path", description: "Filter by artifact path or image name" },
        { name: "artifact_registry", description: "Filter by artifact registry" },
        { name: "sha", description: "Filter by source commit SHA" },
        { name: "ticket_key", description: "Filter by ticket key" },
        { name: "service", description: "Filter by service" },
        { name: "tag", description: "Filter by artifact tag" },
      ],
      compactItem: ({
        id,
        releaseId,
        artifactPath,
        registry,
        serviceRef,
        fromArtifactTag,
        toArtifactTag,
        commitCount,
        status,
        errorMessage,
        pipelineExecutionId,
        createdAt,
        lastUpdatedAt,
      }) => ({
        id,
        releaseId,
        artifactPath,
        registry,
        serviceRef,
        fromArtifactTag,
        toArtifactTag,
        commitCount,
        status,
        errorMessage,
        pipelineExecutionId,
        createdAt,
        lastUpdatedAt,
      }),
      relatedResources: [
        {
          resourceType: "release_artifact",
          relationship: "compares",
          description: "Artifacts identify the from/to tags for the changeset",
        },
      ],
      executeHint:
        "Use retry or list_commits with resource_id=changeset id. params.release_id allows a release to access changesets recorded at a parent account/org scope.",
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/changesets`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            release_id: "releaseId",
            artifact_path: "artifactPath",
            artifact_registry: "artifactRegistry",
            sha: "sha",
            ticket_key: "ticketKey",
            service: "service",
            tag: "tag",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List changesets with release, artifact, SHA, ticket, service, and tag filters",
        },
        update: {
          method: "PATCH",
          path: `${RMG}/v1/changesets/{changesetId}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { changeset_id: "changesetId" },
          bodyBuilder: (input) => releaseBody(input, ["fromArtifactTag", "toArtifactTag"]),
          bodySchema: changesetTagsUpdateSchema,
          responseExtractor: passthrough,
          userFixableStatuses: [409],
          description: "Edit a changeset's fromArtifactTag and/or toArtifactTag",
        },
      },
      executeActions: {
        retry: {
          method: "POST",
          path: `${RMG}/v1/changesets/{changesetId}/retry`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { changeset_id: "changesetId" },
          queryParams: { release_id: "releaseId" },
          paramsSchema: {
            fields: [
              { name: "changeset_id", required: true, description: "Changeset ID (or use resource_id)" },
              { name: "release_id", required: false, description: "Release ID for parent-scope changeset lookup" },
            ],
          },
          validateInput: validateChangesetRetryBody,
          bodySchema: { description: "No request body; the retry targets the changeset path.", fields: [] },
          responseExtractor: passthrough,
          userFixableStatuses: [409],
          confirmNote: (input) =>
            `Retry the pipeline for changeset "${String(input.changeset_id)}". This queues a new pipeline run; ` +
            "the API returns 202 when accepted and can return 409 when the current changeset state conflicts.",
          skipDeepLink: true,
          actionDescription: "Queue a changeset pipeline retry (202 Accepted); not automatically retried because a conflict or duplicate run is possible",
        },
        list_commits: {
          method: "GET",
          path: `${RMG}/v1/changesets/{changesetId}/commits`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { changeset_id: "changesetId" },
          queryParams: { release_id: "releaseId", page: "page", size: "size" },
          paramsSchema: {
            fields: [
              { name: "changeset_id", required: true, description: "Changeset ID (or use resource_id)" },
              { name: "release_id", required: false, description: "Release ID for parent-scope changeset lookup" },
              ...artifactTrackerPageParams,
            ],
          },
          responseExtractor: springPageExtract,
          skipDeepLink: true,
          actionDescription: "List changeset commits with tickets and Git provenance (sha, repoName, parentShas, and url)",
        },
      },
    },
    {
      resourceType: "release_artifact",
      displayName: "Release Artifact",
      description:
        "An artifact version tracked by Release Management, with source build provenance. " +
        "Use latest_per_service to group mappings with their newest artifact, including mappings that have none.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["artifact_id"],
      searchAliases: ["tracked artifact", "artifact version", "artifact build provenance"],
      listFilterFields: [
        { name: "registry", description: "Filter by artifact registry" },
        { name: "artifact_path", description: "Filter by artifact path or image name" },
        { name: "tag", description: "Filter by artifact tag or version" },
        { name: "service", description: "Filter by linked service" },
        { name: "commit_sha", description: "Filter by source commit SHA" },
        { name: "service_mapping_id", description: "Filter by service mapping ID" },
      ],
      compactItem: releaseArtifactVersionCompact,
      relatedResources: [
        {
          resourceType: "release_artifact_tracker_service_mapping",
          relationship: "produced_under",
          description: "Service mapping under which the artifact was ingested",
        },
        {
          resourceType: "release_changeset",
          relationship: "compared_in",
          description: "Changesets compare ranges between artifact tags",
        },
      ],
      executeHint: "Use latest_per_service with optional service_ref, artifact_registry, artifact_path, and settings_identifier params.",
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/artifacts`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            registry: "registry",
            artifact_path: "artifactPath",
            tag: "tag",
            service: "service",
            commit_sha: "commitSha",
            service_mapping_id: "serviceMappingId",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List artifacts with registry, path, tag, service, commit SHA, and mapping filters",
        },
      },
      executeActions: {
        latest_per_service: {
          method: "GET",
          path: `${RMG}/v1/artifacts/latest-per-service`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            service_ref: "serviceRef",
            artifact_registry: "artifactRegistry",
            artifact_path: "artifactPath",
            settings_identifier: "settingsIdentifier",
            page: "page",
            size: "size",
          },
          paramsSchema: {
            fields: [
              { name: "service_ref", required: false, description: "Filter by bound service reference" },
              { name: "artifact_registry", required: false, description: "Filter by artifact registry" },
              { name: "artifact_path", required: false, description: "Filter by artifact path" },
              { name: "settings_identifier", required: false, description: "Filter by linked settings identifier" },
              ...artifactTrackerPageParams,
            ],
          },
          responseExtractor: releaseArtifactServiceGroupListExtract,
          skipDeepLink: true,
          actionDescription: "List service mappings with their latest artifact; latestArtifact is absent when no artifact has been ingested",
        },
      },
    },
    {
      resourceType: "release_process_blueprint",
      displayName: "Release Process Blueprint",
      description:
        "Versioned orchestration process blueprint. Get and delete target one immutable version; use list_versions and add_version for version history. Blueprint YAML has no full-blueprint update operation.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["blueprint_id"],
      searchAliases: ["orchestration process blueprint", "process template", "blueprint versions"],
      listFilterFields: [
        { name: "search_term", description: "Filter blueprint versions by name or identifier substring" },
        { name: "sort", description: "Sort expression (API sort query param)" },
      ],
      relatedResources: [
        {
          resourceType: "release_process_blueprint_input",
          relationship: "composed_of",
          description: "Each immutable blueprint version can have INLINE input sets",
        },
      ],
      compactItem: ({ identifier, name, description, version, createdAt, lastUpdatedAt, createdBy, lastUpdatedBy }) =>
        ({ identifier, name, description, version, createdAt, lastUpdatedAt, createdBy, lastUpdatedBy }),
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/process-blueprint/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          queryParams: {
            search_term: "searchTerm",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: springPageExtract,
          description: "List process blueprint versions as paginated summary metadata",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/process-blueprint/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier" },
          queryParams: { version: "version" },
          paramsSchema: releaseBlueprintVersionParams,
          responseExtractor: rmgYamlEntityExtract,
          description: "Get one immutable process blueprint version; version is required",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/process-blueprint`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintCreateInput,
          bodyBuilder: releaseBlueprintCreateBody,
          bodySchema: releaseBlueprintBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          confirmNote: releaseBlueprintConfirmNote("create"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          description: "Create a process blueprint identity with its first immutable version",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier", version: "version" },
          paramsSchema: releaseBlueprintVersionParams,
          responseExtractor: rmgYamlEntityDeleteExtract,
          confirmNote: releaseBlueprintConfirmNote("delete"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          description: "Delete one immutable process blueprint version; blueprint_id and version are required",
        },
      },
      executeActions: {
        list_versions: {
          method: "GET",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { blueprint_id: "identifier" },
          paramsSchema: releaseBlueprintIdentifierParams,
          responseExtractor: releaseBlueprintContentListExtract,
          actionDescription: "List immutable versions without their full YAML; use harness_get with version for YAML",
        },
        add_version: {
          method: "POST",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { blueprint_id: "identifier" },
          paramsSchema: releaseBlueprintIdentifierParams,
          bodyBuilder: releaseBlueprintAddVersionBody,
          bodySchema: releaseBlueprintBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          confirmNote: releaseBlueprintConfirmNote("add_version"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          actionDescription: "Append an immutable version from processBlueprint YAML; processBlueprint.id must match blueprint_id",
        },
      },
    },
    {
      resourceType: "release_process_blueprint_input",
      displayName: "Release Process Blueprint Input",
      description:
        "INLINE YAML input set attached to one immutable process blueprint version. Every operation requires blueprint_id and version; get, update, and delete also require input_id.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["blueprint_id", "input_id"],
      searchAliases: ["process blueprint input", "blueprint input set", "immutable version input"],
      listFilterFields: [
        { name: "blueprint_id", required: true, description: "Parent process blueprint identifier" },
        { name: "version", required: true, description: "Parent immutable blueprint version label" },
      ],
      relatedResources: [
        {
          resourceType: "release_process_blueprint",
          relationship: "belongs_to",
          description: "Each INLINE input set belongs to one immutable blueprint version",
        },
      ],
      compactItem: ({ identifier, name, description, status, createdAt, lastUpdatedAt, createdBy, lastUpdatedBy }) =>
        ({ identifier, name, description, status, createdAt, lastUpdatedAt, createdBy, lastUpdatedBy }),
      codeSpec: {
        format: "yaml",
        sourcePaths: ["yaml"],
        writeShape: { field: "yaml", carryFields: [] },
        dynamicExpressions: ["harness_jexl", "v1_expr", "idp_param"],
      },
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}/input`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier", version: "version" },
          paramsSchema: releaseBlueprintVersionParams,
          responseExtractor: releaseBlueprintContentListExtract,
          description: "List INLINE input metadata for one immutable blueprint version (not paginated)",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}/input/{inputIdentifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier", version: "version", input_id: "inputIdentifier" },
          paramsSchema: releaseBlueprintInputTargetParams,
          responseExtractor: rmgYamlEntityExtract,
          description: "Get one INLINE input set by blueprint_id, version, and input_id",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}/input`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintInputCreateInput,
          pathParams: { blueprint_id: "identifier", version: "version" },
          paramsSchema: releaseBlueprintVersionParams,
          bodyBuilder: releaseBlueprintInputCreateBody,
          bodySchema: releaseBlueprintInputBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          confirmNote: releaseBlueprintInputConfirmNote("create"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          description: "Create an INLINE input set from processInput YAML",
        },
        update: {
          method: "PUT",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}/input/{inputIdentifier}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier", version: "version", input_id: "inputIdentifier" },
          paramsSchema: releaseBlueprintInputTargetParams,
          bodyBuilder: releaseBlueprintInputUpdateBody,
          bodySchema: releaseBlueprintInputBodySchema,
          responseExtractor: rmgYamlEntityExtract,
          confirmNote: releaseBlueprintInputConfirmNote("update"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          description: "Replace an INLINE input set; processInput.id must match input_id",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/process-blueprint/{identifier}/versions/{version}/input/{inputIdentifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseBlueprintVersion,
          pathParams: { blueprint_id: "identifier", version: "version", input_id: "inputIdentifier" },
          paramsSchema: releaseBlueprintInputTargetParams,
          responseExtractor: rmgYamlEntityDeleteExtract,
          confirmNote: releaseBlueprintInputConfirmNote("delete"),
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          description: "Delete an INLINE input set by blueprint_id, version, and input_id",
        },
      },
    },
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
      resourceType: "release_process_execution",
      displayName: "Release Process Execution",
      description:
        "Direct or release-based execution of an orchestration process. List history by process_id, get by process_execution_id, " +
        "or create a direct run with body.inputIdentifier and body.inputYaml; optional body.gitBranch selects remote YAML.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["process_execution_id"],
      searchAliases: ["process execution", "direct process execution", "on-the-go process run"],
      listFilterFields: [
        { name: "process_id", required: true, description: "Orchestration process identifier" },
        { name: "execution_type", description: "Execution type", enum: [...PROCESS_EXECUTION_TYPES] },
        { name: "status", description: "Comma-separated execution statuses", enum: [...ACTIVITY_EXECUTION_STATUSES] },
        { name: "time_range", description: "Predefined UTC time range; CUSTOM requires start_ts and end_ts", enum: [...RELEASE_TIME_RANGES] },
        { name: "start_ts", type: "number", description: "Execution creation window start (epoch ms)" },
        { name: "end_ts", type: "number", description: "Execution creation window end (epoch ms)" },
        { name: "git_branch", description: "Git branch on which executions were triggered" },
        { name: "sort", description: "Sort expression (API sort query param)" },
      ],
      relatedResources: [
        {
          resourceType: "release_process",
          relationship: "executes",
          description: "Process definition used by this execution",
        },
        {
          resourceType: "release_execution_phase",
          relationship: "has_phases",
          description: "List phases with filters.process_execution_id",
        },
        {
          resourceType: "release_execution_activity",
          relationship: "has_activity_executions",
          description: "List activities with filters.process_execution_id",
        },
        {
          resourceType: "release_input",
          relationship: "has_execution_input",
          description: "Get input YAML with params.process_execution_id",
        },
      ],
      compactItem: (item) => Object.fromEntries(
        [
          "executionId",
          "processName",
          "processIdentifier",
          "processInputIdentifier",
          "status",
          "executionType",
          "createdAt",
          "updatedAt",
          "startedAt",
          "endedAt",
          "releaseInfo",
        ].filter((field) => item[field] !== undefined).map((field) => [field, item[field]]),
      ),
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/process/{identifier}/executions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_id: "identifier" },
          queryParams: {
            execution_type: "executionType",
            status: "statuses",
            time_range: "timeRange",
            start_ts: "startTs",
            end_ts: "endTs",
            git_branch: "git_branch",
            sort: "sort",
            page: "page",
            size: "size",
          },
          preflight: async ({ input }) => {
            normalizeReleaseProcessExecutionHistoryInput(input);
          },
          responseExtractor: releaseProcessExecutionPageExtract,
          description: "List process execution history with type, status, creation-time, and Git-branch filters",
        },
        get: {
          method: "GET",
          path: `${RMG}/orchestration/process/execution/{executionId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_execution_id: "executionId" },
          responseExtractor: passthrough,
          description: "Get persisted execution metadata and the process YAML snapshot by process_execution_id",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/process/{identifier}/execute`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { process_id: "identifier" },
          paramsSchema: releaseProcessExecutionCreateParamsSchema,
          bodyBuilder: (input) => releaseBody(input, ["inputIdentifier", "inputYaml", "gitBranch"]),
          bodySchema: releaseProcessExecutionCreateBodySchema,
          confirmNote: (input) => `Starts a direct execution of process "${String(input.process_id)}".`,
          responseExtractor: passthrough,
          description: "Start a direct process execution; omitted gitBranch uses the service default branch",
        },
      },
      executeActions: {
        abort: {
          method: "POST",
          path: `${RMG}/orchestration/process/execution/{executionId}/action`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { process_execution_id: "executionId" },
          bodyBuilder: (input) => releaseBody(input, ["action", "message"]),
          bodySchema: releaseActionBodySchema,
          confirmNote: (input) => `Aborts process execution "${String(input.process_execution_id)}".`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Abort a process execution; body.action must be Abort and body.message is required.",
        },
        trigger_subprocess: {
          method: "POST",
          path: `${RMG}/orchestration/process/execution/{executionId}/subprocess/trigger`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { process_execution_id: "executionId" },
          queryParams: { task_id: "task_id" },
          paramsSchema: releaseSubprocessParamsSchema,
          bodyBuilder: (input) => releaseBody(input, ["subprocessInfo"]),
          bodySchema: releaseSubprocessBodySchema,
          confirmNote: (input) =>
            `Triggers a subprocess for process execution "${String(input.process_execution_id)}" from task "${String(input.task_id)}".`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Trigger a subprocess from a manual task in a direct process execution; params.task_id and body.subprocessInfo are required.",
        },
      },
    },
    {
      resourceType: "release_promotion",
      displayName: "Release Promotion",
      description:
        "Promotion history and execution for a catalog bundle. Get uses a promotion ID; create, preview, and candidate " +
        "discovery use process_execution_id, with phase_identifier for phase-specific operations. Creation requires a paused phase in a running execution.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["promotion_id", "process_execution_id"],
      searchAliases: ["release promotion", "promotion history", "bundle promotion", "promotion candidates"],
      listFilterFields: [
        { name: "process_execution_id", description: "Execution ID returned by the process execution APIs" },
        { name: "release_id", description: "Release ID or slug returned by the release APIs" },
        { name: "phase_identifier", description: "Promote phase identifier" },
        { name: "catalog_identifier", description: "Catalog identifier; required with bundle_number" },
        { name: "bundle_number", type: "number", description: "Positive bundle number; requires catalog_identifier" },
        { name: "environment_id", description: "Environment identifier" },
        { name: "status", description: "Promotion status", enum: [...PROMOTION_STATUSES] },
      ],
      relatedResources: [
        {
          resourceType: "release_process_execution",
          relationship: "belongs_to_execution",
          description: "Process execution whose paused Promote phase runs the promotion",
        },
        {
          resourceType: "release_promotion_environment",
          relationship: "promotes_into",
          description: "Environment snapshot of the catalog bundles and component versions it runs",
        },
      ],
      compactItem: ({
        id,
        catalog,
        bundle,
        environment,
        processExecutionId,
        phaseIdentifier,
        phaseExecutionId,
        releaseId,
        status,
        deploymentStatus,
        createdBy,
        createdAt,
        finishedAt,
      }) => ({
        id,
        catalog,
        bundle,
        environment,
        processExecutionId,
        phaseIdentifier,
        phaseExecutionId,
        releaseId,
        status,
        deploymentStatus,
        createdBy,
        createdAt,
        finishedAt,
      }),
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/promotions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            process_execution_id: "processExecutionId",
            release_id: "releaseId",
            phase_identifier: "phaseIdentifier",
            catalog_identifier: "catalogIdentifier",
            bundle_number: "bundleNumber",
            environment_id: "environmentId",
            status: "status",
            page: "page",
            size: "size",
          },
          validateInput: validateReleasePromotionListInput,
          responseExtractor: springPageExtract,
          description: "List promotions newest first with execution, release, phase, catalog/bundle, environment, and status filters",
        },
        get: {
          method: "GET",
          path: `${RMG}/v1/promotions/{id}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { promotion_id: "id" },
          inputNormalizer: releasePromotionDetailTarget,
          responseExtractor: passthrough,
          description: "Get one promotion with its bundle, environment, process, infrastructure, and component snapshots",
        },
        create: {
          method: "POST",
          path: `${RMG}/v1/process-executions/{processExecutionId}/phases/{phaseIdentifier}/promotions`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { process_execution_id: "processExecutionId", phase_identifier: "phaseIdentifier" },
          paramsSchema: releasePromotionTargetParamsSchema,
          bodyBuilder: releasePromotionBody,
          bodySchema: releasePromotionBodySchema,
          validateInput: validateReleasePromotionInput,
          confirmNote: releasePromotionConfirmNote,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          responseExtractor: passthrough,
          description: "Run a paused Promote phase once with the required catalogIdentifier and positive bundleNumber; writes execution state",
        },
      },
      executeActions: {
        preview: {
          method: "POST",
          path: `${RMG}/v1/process-executions/{processExecutionId}/phases/{phaseIdentifier}/promotions/preview`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_execution_id: "processExecutionId", phase_identifier: "phaseIdentifier" },
          paramsSchema: releasePromotionTargetParamsSchema,
          bodyBuilder: releasePromotionBody,
          bodySchema: releasePromotionBodySchema,
          validateInput: validateReleasePromotionInput,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription:
            "Preview a promotion without writes; the phase must be paused in a running execution. allowed=false and problems are a successful preview result, not an API error.",
        },
        process_candidates: {
          method: "GET",
          path: `${RMG}/v1/process-executions/{processExecutionId}/promotion-candidates`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_execution_id: "processExecutionId" },
          paramsSchema: {
            fields: [{ name: "process_execution_id", required: true, description: "Process execution whose own process snapshot defines the Promote phases" }],
          },
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "List each promotable catalog once with its phases and newest bundles; use phase_candidates for current per-phase promotability.",
        },
        phase_candidates: {
          method: "GET",
          path: `${RMG}/v1/process-executions/{processExecutionId}/phases/{phaseIdentifier}/promotion-candidates`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_execution_id: "processExecutionId", phase_identifier: "phaseIdentifier" },
          paramsSchema: releasePromotionPhaseParamsSchema,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Get one Promote phase's catalogs, running and newest bundles, and current allowed/problems state.",
        },
      },
    },
    {
      resourceType: "release_promotion_environment",
      displayName: "Release Promotion Environment",
      description:
        "Read-only snapshot of the catalog bundles and component versions an environment runs, limited to the caller's catalogs. " +
        "Use harness_get with the promotion environment ID.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["environment_id"],
      searchAliases: ["promotion environment", "environment catalog snapshot", "environment component versions"],
      relatedResources: [
        {
          resourceType: "release_promotion",
          relationship: "tracks_promotions",
          description: "Promotion history for catalogs and bundles running in this environment",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/v1/promotion-environments/{id}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { environment_id: "id" },
          responseExtractor: passthrough,
          description: "Get the environment's catalog and component version snapshots, including empty snapshots and zero timestamps",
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
      resourceType: "release_catalog",
      displayName: "Release Catalog",
      description:
        "Promotion catalog YAML and component discovery. Update fully replaces components and requires catalog.id to match catalog_id. " +
        "Git components are not supported yet; Git YAML is opaque and no successful Git activation is advertised.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["catalog_id"],
      searchAliases: ["promotion catalog", "release promotion catalog", "catalog components"],
      compactItem: releaseCatalogCompactItem,
      relatedResources: [
        {
          resourceType: "release_catalog_bundle",
          relationship: "has_bundles",
          description: "Immutable version snapshots created from catalog components",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/catalogs`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          queryParams: { page: "page", size: "size" },
          responseExtractor: releaseCatalogPageExtract,
          description: "List catalog summaries without YAML; use harness_get for the full catalog definition",
        },
        get: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogParams,
          responseExtractor: passthrough,
          description: "Get one catalog with its complete YAML and component counts",
        },
        create: {
          method: "POST",
          path: `${RMG}/v1/catalogs`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          confirmNote: releaseCatalogConfirmNote("create"),
          validateInput: releaseCatalogWriteBody,
          bodyBuilder: releaseCatalogWriteBody,
          bodySchema: releaseCatalogBodySchema,
          responseExtractor: passthrough,
          userFixableStatuses: [409],
          description:
            "Create a catalog from body.yaml. Supported new components start PENDING and activate in the background; " +
            "the response preserves per-component PENDING/FAILED status. Git components are not supported yet.",
        },
        update: {
          method: "PUT",
          path: `${RMG}/v1/catalogs/{identifier}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          validateInput: releaseCatalogWriteBody,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogParams,
          bodyBuilder: releaseCatalogWriteBody,
          bodySchema: releaseCatalogBodySchema,
          confirmNote: releaseCatalogConfirmNote("update"),
          responseExtractor: passthrough,
          description:
            "Fully replace catalog YAML; omitted components are removed, new/moved components start PENDING, and FAILED components are retried. " +
            "catalog.id must match catalog_id. Git components are not supported yet.",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/v1/catalogs/{identifier}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogParams,
          confirmNote: releaseCatalogConfirmNote("delete"),
          responseExtractor: rmgYamlEntityDeleteExtract,
          description: "Delete a catalog together with its components and bundles",
        },
      },
      executeActions: {
        list_components: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}/components`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogListParams,
          queryParams: { page: "page", size: "size" },
          responseExtractor: releaseCatalogPageExtract,
          skipDeepLink: true,
          actionDescription:
            "List components by identifier, including stored PENDING/FAILED activation status and response-only Git data; Git components remain unsupported.",
        },
        list_component_versions: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}/components/{componentIdentifier}/versions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { catalog_id: "identifier", component_id: "componentIdentifier" },
          paramsSchema: releaseCatalogComponentParams,
          queryParams: { page: "page", size: "size" },
          responseExtractor: releaseCatalogPageExtract,
          skipDeepLink: true,
          actionDescription:
            "List source versions newest first for one component; the component selection rule is not applied. Use version.id in bundle picks.",
        },
        list_service_artifact_sources: {
          method: "GET",
          path: `${RMG}/v1/services/{serviceRef}/artifact-sources`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { service_ref: "serviceRef" },
          paramsSchema: releaseServiceArtifactSourceParams,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription:
            "List a CD service's primary artifact sources. Non-discoverable sources are returned with discoverable=false and a reason.",
        },
      },
    },
    {
      resourceType: "release_catalog_bundle",
      displayName: "Release Catalog Bundle",
      description:
        "Immutable snapshot of one version per catalog component. List spans catalogs; create requires catalog_id and body.items. " +
        "Get and compare require a positive numeric version, and compare also requires environment_id.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["catalog_id", "version"],
      searchAliases: ["promotion bundle", "catalog bundle", "pinned component versions"],
      listFilterFields: [
        {
          name: "catalog_id",
          description: "Optional catalog identifier or identifier array; unmatched catalogs return no bundles",
        },
      ],
      compactItem: releaseCatalogBundleCompactItem,
      relatedResources: [
        {
          resourceType: "release_catalog",
          relationship: "belongs_to",
          description: "Catalog whose component versions are pinned by the bundle",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/v1/bundles`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          queryParams: { catalog_id: "catalogIdentifier", page: "page", size: "size" },
          responseExtractor: releaseCatalogPageExtract,
          description: "List bundles across every catalog in scope, newest first, optionally filtered by catalog_id array",
        },
        create: {
          method: "POST",
          path: `${RMG}/v1/catalogs/{identifier}/bundles`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          preflight: releaseDefinitionScopeFromConfig,
          confirmPrefetch: releaseDefinitionScopeFromConfig,
          confirmNote: releaseCatalogBundleConfirmNote,
          validateInput: releaseCatalogBundleBody,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogParams,
          bodyBuilder: releaseCatalogBundleBody,
          bodySchema: releaseCatalogBundleBodySchema,
          responseExtractor: passthrough,
          skipDeepLink: true,
          description:
            "Pin one version per catalog component. HTTP 201 returns created:true; an identical existing bundle returns HTTP 200 with created:false.",
        },
        get: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}/bundles/{version}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseCatalogBundleVersion,
          pathParams: { catalog_id: "identifier", version: "version" },
          paramsSchema: releaseCatalogBundleParams,
          responseExtractor: passthrough,
          description: "Get one immutable bundle by catalog_id and positive version number",
        },
      },
      executeActions: {
        list_for_catalog: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}/bundles`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          pathParams: { catalog_id: "identifier" },
          paramsSchema: releaseCatalogListParams,
          queryParams: { page: "page", size: "size" },
          responseExtractor: releaseCatalogPageExtract,
          skipDeepLink: true,
          actionDescription: "List one catalog's bundles newest first with Spring pagination",
        },
        compare: {
          method: "GET",
          path: `${RMG}/v1/catalogs/{identifier}/bundles/{version}/compare`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          preflight: releaseDefinitionScopeFromConfig,
          validateInput: validateReleaseCatalogBundleCompare,
          pathParams: { catalog_id: "identifier", version: "version" },
          paramsSchema: releaseCatalogBundleCompareParams,
          queryParams: { environment_id: "environmentId" },
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription:
            "Compare one bundle with an environment's running versions, one row per component; environment_id is required.",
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
      resourceType: "release_approval",
      displayName: "Release Approval",
      description:
        "Approval history for one release and the account/org/project pending-approval work queue. " +
        "List requires release_id; use execute action pending for cross-release work queues with exact scope and cursor filters.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id"],
      searchAliases: ["release approval", "pending approval", "approval queue"],
      compactItem: releaseApprovalCompactItem,
      listFilterFields: [
        { name: "release_id", required: true, description: "Release UUID or UI slug whose approval history should be listed" },
        { name: "status", description: "Optional approval status or status array" },
        { name: "sort", description: "Spring sort field and direction" },
      ],
      relatedResources: [
        {
          resourceType: "release",
          relationship: "belongs_to",
          description: "Release whose approval history is listed",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/release/{releaseId}/approvals`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            page: "page",
            size: "size",
            search_term: "searchTerm",
            status: "status",
            sort: "sort",
          },
          responseExtractor: springPageExtract,
          description: "List approval history for a release with Spring pagination and optional status/search/sort filters.",
        },
      },
      executeActions: {
        pending: {
          method: "GET",
          path: `${RMG}/approvals/pending`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            my_approvals: "myApprovals",
            ...releasePendingQueueQueryParams,
          },
          paramsSchema: {
            fields: [
              { name: "my_approvals", required: false, description: "When true, include only approvals for activities triggered by the calling user" },
              ...releasePendingQueueParams,
            ],
          },
          validateInput: (input) => validateReleasePendingFilters(input, "my_approvals"),
          responseExtractor: releasePendingActionListExtract(releaseApprovalCompactItem),
          skipDeepLink: true,
          actionDescription: "List pending approvals in the exact requested scope with requester/assignee filters and forward/backward cursors.",
        },
      },
    },
    {
      resourceType: "release_report",
      displayName: "Release Report Job",
      description:
        "Asynchronous release, release-group, and pending-actions report jobs. Get returns job status; generate actions return reportId for polling. Binary report download is not exposed.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["report_id"],
      searchAliases: ["release report", "report job", "pending actions report"],
      operations: {
        get: {
          method: "GET",
          path: `${RMG}/release/report/{reportId}/status`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { report_id: "reportId" },
          responseExtractor: passthrough,
          description: "Get a report job's PENDING, IN_PROGRESS, COMPLETED, or FAILED status, timestamps, and failure details.",
        },
      },
      executeActions: {
        generate_release: {
          method: "POST",
          path: `${RMG}/release/{releaseId}/report/generate`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { report_id: "releaseId" },
          inputNormalizer: normalizeReleaseReportGenerationInput,
          bodyBuilder: releaseReportGenerationBody,
          bodySchema: releaseReportGenerationBodySchema,
          validateInput: validateReleaseReportGenerationInput,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Generate a release report for body.startTs/body.endTs epoch milliseconds; resource_id is the release ID. Poll with the returned reportId.",
        },
        generate_release_group: {
          method: "POST",
          path: `${RMG}/releaseGroup/{releaseGroupId}/report/generate`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { report_id: "releaseGroupId" },
          inputNormalizer: normalizeReleaseReportGenerationInput,
          bodyBuilder: releaseReportGenerationBody,
          bodySchema: releaseReportGenerationBodySchema,
          validateInput: validateReleaseReportGenerationInput,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Generate a release-group report for body.startTs/body.endTs epoch milliseconds; resource_id is the release-group ID. Poll with the returned reportId.",
        },
        generate_pending_actions: {
          method: "POST",
          path: `${RMG}/report/pending-actions/generate`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          queryParams: {
            my_actions: "myActions",
            ...releasePendingFilterQueryParams,
          },
          paramsSchema: {
            fields: [
              { name: "my_actions", required: false, description: "When true, include only approvals/tasks for activities triggered by the calling user; exclusive with requested_by" },
              ...releasePendingFilterParams,
            ],
          },
          validateInput: (input) => validateReleasePendingFilters(input, "my_actions"),
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Generate a pending-actions workbook in the exact requested scope with optional requester/assignee filters. Poll with the returned reportId.",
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
        "An execution phase within a release or direct process execution (status, activity progress, timestamps). " +
        "Requires exactly one of release_id or process_execution_id. Paste an RMG phases URL to auto-fill release_id.",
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
          description: "Release id or UI slug; exactly one of release_id or process_execution_id is required",
        },
        {
          name: "process_execution_id",
          description: "Direct process execution ID; exactly one of release_id or process_execution_id is required",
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
          pathBuilder: releaseExecutionPhaseListPath,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: { status: "status", parent_execution_id: "parentExecutionId" },
          validateInput: requireReleaseExecutionParent,
          preflight: async ({ input }) => {
            normalizeReleasePhaseExecutionInput(input);
          },
          responseExtractor: releasePhaseListExtract,
          description: "List execution phases for exactly one release_id or process_execution_id",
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
        "Manual execution tasks for a release (TODO, IN_PROGRESS, SUCCEEDED, FAILED, BLOCKED). List by release_id or activity; " +
        "use execute actions update_status and update_metadata with taskExecutionId from the selected task.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id", "task_execution_id"],
      searchAliases: ["release task", "manual task", "execution task"],
      compactItem: releaseExecutionTaskCompactItem,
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
        {
          resourceType: "release_execution_task_comment",
          relationship: "has_comments",
          description: "List or manage collaboration comments using taskExecutionId",
        },
        {
          resourceType: "release_execution_event",
          relationship: "has_events",
          description: "List task audit events with entity_type=Task and entity_id=taskExecutionId",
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
      executeActions: {
        pending: {
          method: "GET",
          path: `${RMG}/tasks/pending`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            my_tasks: "myTasks",
            ...releasePendingQueueQueryParams,
          },
          paramsSchema: {
            fields: [
              { name: "my_tasks", required: false, description: "When true, include only tasks for activities triggered by the calling user" },
              ...releasePendingQueueParams,
            ],
          },
          validateInput: (input) => validateReleasePendingFilters(input, "my_tasks"),
          responseExtractor: releasePendingActionListExtract(releaseExecutionTaskCompactItem),
          skipDeepLink: true,
          actionDescription: "List pending manual tasks in the exact requested scope with requester/assignee filters and forward/backward cursors.",
        },
        list_for_activity: {
          method: "GET",
          path: `${RMG}/orchestration/execution/{releaseId}/phase/{phaseIdentifier}/activity/{activityIdentifier}/tasks`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: {
            release_id: "releaseId",
            phase_identifier: "phaseIdentifier",
            activity_identifier: "activityIdentifier",
          },
          queryParams: { activity_execution_id: "activityExecutionId" },
          paramsSchema: {
            fields: [
              { name: "release_id", required: true, description: "Release ID containing the activity" },
              { name: "phase_identifier", required: true, description: "Phase identifier containing the activity" },
              { name: "activity_identifier", required: true, description: "Activity identifier whose tasks should be listed" },
              { name: "activity_execution_id", required: false, description: "Optional activity execution ID to pin a runtime activity row" },
            ],
          },
          responseExtractor: rmgNextRequestListExtract("tasks", releaseExecutionTaskCompactItem),
          skipDeepLink: true,
          actionDescription: "List execution tasks for a specific release phase activity.",
        },
        update_status: {
          method: "PUT",
          path: `${RMG}/orchestration/execution/task/{taskExecutionId}/status`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { task_execution_id: "taskExecutionId" },
          paramsSchema: {
            fields: [
              { name: "task_execution_id", required: true, description: "taskExecutionId of the execution task to transition" },
            ],
          },
          bodyBuilder: releaseTaskStatusBody,
          bodySchema: releaseTaskStatusBodySchema,
          validateInput: releaseTaskStatusBody,
          confirmNote: (input) =>
            `Transition execution task "${String(input.task_execution_id)}" to ${String((input.body as Record<string, unknown> | undefined)?.status)}. This changes release execution state.`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Transition an execution task to TODO, IN_PROGRESS, SUCCEEDED, FAILED, or BLOCKED.",
        },
        update_metadata: {
          method: "PUT",
          path: `${RMG}/orchestration/execution/task/{taskExecutionId}/metadata`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { task_execution_id: "taskExecutionId" },
          paramsSchema: {
            fields: [
              { name: "task_execution_id", required: true, description: "taskExecutionId of the execution task to update" },
            ],
          },
          bodyBuilder: releaseTaskMetadataBody,
          bodySchema: releaseTaskMetadataBodySchema,
          validateInput: releaseTaskMetadataBody,
          responseExtractor: passthrough,
          skipDeepLink: true,
          actionDescription: "Update an execution task name, description, or both; at least one field must be non-empty.",
        },
      },
    },
    {
      resourceType: "release_execution_task_comment",
      displayName: "Release Execution Task Comment",
      description:
        "Collaboration comments on an execution task. List and create with task_execution_id; update or delete with comment_id " +
        "(or resource_id). Comment text is required and limited to 1024 characters.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["task_execution_id", "comment_id"],
      searchAliases: ["release task comment", "execution task comment", "task collaboration"],
      compactItem: ({ commentId, comment, commentedBy, createdAt, lastUpdatedAt, isEdited }) => ({
        commentId,
        comment,
        commentedBy,
        createdAt,
        lastUpdatedAt,
        isEdited,
      }),
      listFilterFields: [
        { name: "task_execution_id", required: true, description: "taskExecutionId of the execution task" },
        { name: "cursor", description: "Cursor from a previous response pagination.next_cursor" },
        { name: "limit", type: "number", description: `Maximum comments to return (default ${RMG_DEFAULT_CURSOR_LIMIT}, API maximum ${RMG_MAX_CURSOR_LIMIT}; harness_list size also accepted)` },
      ],
      relatedResources: [
        {
          resourceType: "release_execution_task",
          relationship: "belongs_to",
          description: "Execution task identified by task_execution_id",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/execution/task/{taskExecutionId}/comment/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { task_execution_id: "taskExecutionId" },
          queryParams: { cursor: "cursor", limit: "limit" },
          preflight: releaseCursorListPreflight,
          responseExtractor: rmgNextRequestListExtract("comments"),
          description: "List task comments with cursor pagination (requires task_execution_id)",
        },
        create: {
          method: "POST",
          path: `${RMG}/orchestration/execution/task/{taskExecutionId}/comment`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { task_execution_id: "taskExecutionId" },
          paramsSchema: {
            fields: [
              { name: "task_execution_id", required: true, description: "taskExecutionId of the execution task to comment on" },
            ],
          },
          bodyBuilder: releaseTaskCommentBody,
          bodySchema: releaseTaskCommentBodySchema,
          validateInput: releaseTaskCommentBody,
          responseExtractor: passthrough,
          skipDeepLink: true,
          description: "Create a comment on an execution task",
        },
        update: {
          method: "PUT",
          path: `${RMG}/orchestration/execution/task/comment/{commentId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { comment_id: "commentId" },
          paramsSchema: {
            fields: [{ name: "comment_id", required: true, description: "ID of the comment to update" }],
          },
          bodyBuilder: releaseTaskCommentBody,
          bodySchema: releaseTaskCommentBodySchema,
          validateInput: releaseTaskCommentBody,
          responseExtractor: passthrough,
          skipDeepLink: true,
          description: "Replace the text of an existing task comment",
        },
        delete: {
          method: "DELETE",
          path: `${RMG}/orchestration/execution/task/comment/{commentId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { comment_id: "commentId" },
          paramsSchema: {
            fields: [{ name: "comment_id", required: true, description: "ID of the comment to delete" }],
          },
          confirmNote: (input) =>
            `Delete task comment "${String(input.comment_id)}". This is destructive and cannot be undone.`,
          responseExtractor: passthrough,
          skipDeepLink: true,
          description: "Permanently delete a task comment",
        },
      },
    },
    {
      resourceType: "release_execution_event",
      displayName: "Release Execution Event",
      description:
        "Cursor-paginated audit events for a release execution entity. Currently entity_type must be Task and entity_id is the " +
        "taskExecutionId; optional event_type filters values such as Status.",
      toolset: "release-management",
      scope: "project",
      supportedScopes: RMG_SCOPES,
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["entity_id"],
      searchAliases: ["release execution event", "task audit event", "task history"],
      compactItem: ({ entityId, entityType, type, eventMetadata, createdBy, createdAt }) => ({
        entityId,
        entityType,
        type,
        eventMetadata,
        createdBy,
        createdAt,
      }),
      listFilterFields: [
        { name: "entity_type", required: true, enum: ["Task"], description: "Event entity type; currently only Task" },
        { name: "entity_id", required: true, description: "Entity ID; for Task events use taskExecutionId" },
        { name: "event_type", description: "Optional backend event type filter, for example Status" },
        { name: "cursor", description: "Cursor from a previous response pagination.next_cursor" },
        { name: "limit", type: "number", description: `Maximum events to return (default ${RMG_DEFAULT_CURSOR_LIMIT}, API maximum ${RMG_MAX_CURSOR_LIMIT}; harness_list size also accepted)` },
      ],
      relatedResources: [
        {
          resourceType: "release_execution_task",
          relationship: "audits",
          description: "Task execution whose status events are returned",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${RMG}/orchestration/{entityType}/events/{entityId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { entity_type: "entityType", entity_id: "entityId" },
          queryParams: { event_type: "eventType", cursor: "cursor", limit: "limit" },
          preflight: releaseCursorListPreflight,
          responseExtractor: rmgNextRequestListExtract("events"),
          description: "List execution events for an entity, newest first, with optional event_type and cursor filters",
        },
      },
    },
    {
      resourceType: "release_execution_activity",
      displayName: "Release Activity Execution",
      description:
        "Runtime activities within a release or direct process execution. Requires exactly one release_id or process_execution_id. " +
        "Release lists support type, phase, task, and time filters; process lists support search_term and phase_execution_id. " +
        "Both support pagination, status, and sort (default start_ts desc).",
      toolset: "release-management",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeOptional: true,
      headerBasedScoping: true,
      identifierFields: ["release_id", "process_execution_id"],
      searchAliases: ["release activity execution", "execution activity", "activity run", "process execution activity"],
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
          description: "Release id or UI slug; exactly one of release_id or process_execution_id is required",
        },
        {
          name: "process_execution_id",
          description: "Direct process execution ID; exactly one of release_id or process_execution_id is required",
        },
        {
          name: "search_term",
          description: "Process executions only: search activity name or identifier",
        },
        {
          name: "phase_execution_id",
          description: "Process executions only: filter by phase execution ID",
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
          pathBuilder: releaseExecutionActivityListPath,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          queryParams: {
            page: "page",
            size: "size",
            sort: "sort",
            status: "status",
            search_term: "searchTerm",
            phase_execution_id: "phaseExecutionId",
            activity_type: "type",
            phase_identifier: "phaseIdentifier",
            task_user_reference_id: "taskUserReferenceId",
            start_ts: "startTs",
            end_ts: "endTs",
          },
          validateInput: validateReleaseExecutionActivityListInput,
          preflight: async ({ input }) => {
            normalizeReleaseActivityExecutionInput(input);
          },
          responseExtractor: releaseActivityExecutionListExtract,
          description:
            "List paginated activities for exactly one release_id or process_execution_id. Default sort=start_ts desc.",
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
          inputNormalizer: releaseExecutionActivityDetailTarget,
          paramsSchema: releaseExecutionActivityGetParamsSchema,
          responseExtractor: passthrough,
          description:
            "Get detailed activity execution information, including YAML and runtime details. resource_id=release id/slug; " +
            "params.phase_identifier and params.activity_identifier are required. Pin params.activity_execution_id or params.retry_index (zero is the original attempt).",
        },
      },
      executeActions: {
        list_for_process_phase: {
          method: "GET",
          path: `${RMG}/orchestration/process/execution/{executionId}/phase/{phaseIdentifier}/activities`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { process_execution_id: "executionId", phase_identifier: "phaseIdentifier" },
          queryParams: {
            phase_execution_id: "phaseExecutionId",
            parent_execution_id: "parentExecutionId",
            status: "status",
          },
          paramsSchema: releaseProcessPhaseActivitiesParamsSchema,
          preflight: async ({ input }) => {
            normalizeReleasePhaseExecutionInput(input);
          },
          responseExtractor: releaseActivityExecutionListExtract,
          skipDeepLink: true,
          actionDescription: "List graph activities for a direct process execution phase, with optional loop-parent, phase-execution, and status filters.",
        },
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
        "Latest input YAML for a release or direct process execution. Provide exactly one release_id or params.process_execution_id. " +
        "For per-phase runtime inputs use release_execution_phase_input with a release ID and phase_identifier.",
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
          pathBuilder: releaseInputPath,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { release_id: "releaseId" },
          validateInput: requireReleaseExecutionParent,
          responseExtractor: releaseInputGetExtract,
          description:
            "Get latest input YAML for exactly one release_id (or resource_id) or params.process_execution_id.",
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
