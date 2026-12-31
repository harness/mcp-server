import { encodePathSegment } from "../utils/path.js";
/**
 * Shared response extractors for Harness API responses.
 * Used across all toolset definitions — eliminates per-file duplication.
 */
import YAML from "yaml";
import { asRecord, coerceRecord, isRecord } from "../utils/type-guards.js";
import { apmQueryPage } from "./apm-query-page.js";
import { decodeBase64ToUtf8 } from "../utils/base64.js";
import { parseZipCsv } from "../utils/zip-csv.js";
import {
  extractVariableInputMetadata,
  buildStageMetadataMap,
} from "../utils/runtime-input-metadata.js";
import type { PreflightContext } from "./types.js";
import { HarnessApiError } from "../utils/errors.js";
import { toUtcDateString, parseCustomWindow } from "../utils/ccm-time.js";
import { redactSensitiveFields } from "../utils/redact.js";
import { buildRunStatus, buildLiveMetrics } from "./loadtest-live.js";
import { detectPipelineYamlDialect } from "../utils/pipeline-dialect.js";
import { formatBodyPreview } from "../utils/body-preview.js";

/** Vibe returns unwrapped, mixed-case DTOs. Keep contract fields without forwarding internal metadata. */
function pickVibeFields(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new HarnessApiError("Unexpected Vibe response: expected an object", 502);
  return Object.fromEntries(fields.filter((field) => value[field] !== undefined).map((field) => [field, value[field]]));
}

function vibeInputContext(input?: Record<string, unknown>): Record<string, unknown> {
  return pickVibeFields(input ?? {}, ["space_id", "app_id", "onboarding_id", "deployment_id", "workflow_id", "source_id", "source_version_id"]);
}

function vibePage(
  raw: unknown,
  input: Record<string, unknown> | undefined,
  projectItem: (item: unknown) => Record<string, unknown>,
): Record<string, unknown> {
  const page = pickVibeFields(raw, ["content", "page", "size", "totalElements", "totalPages"]);
  if (!Array.isArray(page.content)) throw new HarnessApiError("Unexpected Vibe page response: content must be an array", 502);
  const result: Record<string, unknown> = {
    ...vibeInputContext(input),
    items: page.content.map(projectItem),
    total: typeof page.totalElements === "number" ? page.totalElements : page.content.length,
  };
  for (const field of ["page", "size"] as const) if (page[field] !== undefined) result[field] = page[field];
  if (page.totalPages !== undefined) result.total_pages = page.totalPages;
  return result;
}

function projectVibeLatestProgress(value: unknown): unknown {
  if (value === null) return null;
  return pickVibeFields(value, ["type", "id", "status", "createdAt", "updatedAt"]);
}

function projectVibeApp(value: unknown, detail: boolean): Record<string, unknown> {
  const fields = detail
    ? ["id", "identifier", "name", "description", "status", "expiresAt", "previewUrl", "productionUrl", "repositoryUrl", "source", "subdomain", "createdBy", "createdAt", "updatedBy", "updatedAt"]
    : ["id", "identifier", "name", "description", "status", "size", "expiresAt", "previewUrl", "productionUrl", "recentDeployments", "latestProgress", "createdBy", "createdAt", "updatedBy", "updatedAt"];
  const app = pickVibeFields(value, fields);
  if (app.latestProgress !== undefined) app.latestProgress = projectVibeLatestProgress(app.latestProgress);
  app.app_id = app.id;
  return app;
}

export function vibeSpaceCompactItem(item: Record<string, unknown>): Record<string, unknown> {
  return pickVibeFields(item, ["id", "scope", "account", "organization", "project", "status"]);
}

export function vibeSpaceListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, (space) => pickVibeFields(space, ["id", "scope", "account", "organization", "project", "status", "createdBy", "createdAt", "updatedBy", "updatedAt", "harnessObjects"]));
}

export function vibeSpaceGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...pickVibeFields(raw, ["id", "scope", "account", "organization", "project", "status", "createdBy", "createdAt", "updatedBy", "updatedAt", "harnessObjects"]), ...vibeInputContext(input) };
}

export function vibeAppListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, (app) => projectVibeApp(app, false));
}

export function vibeAppGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...projectVibeApp(raw, true), ...vibeInputContext(input) };
}

export function vibeAppDeleteExtract(_raw: unknown, input?: Record<string, unknown>): unknown {
  return vibeInputContext(input);
}

function projectVibeUpload(value: unknown): Record<string, unknown> {
  return pickVibeFields(value, ["method", "url", "contentType", "expiresAt"]);
}

function projectVibeSourceVersion(value: unknown): Record<string, unknown> {
  return pickVibeFields(value, ["id", "sourceId", "versionNumber", "status", "failureCode", "failureMessage", "upload"]);
}

export function vibeAppCreateExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const app = pickVibeFields(raw, ["id", "identifier", "name", "description", "status", "source"]);
  const source = pickVibeFields(app.source, ["id", "versions"]);
  if (!Array.isArray(source.versions) || source.versions.length === 0) {
    throw new HarnessApiError("Unexpected Vibe create response: source.versions must contain the initial version", 502);
  }
  const version = projectVibeSourceVersion(source.versions[0]);
  return {
    ...vibeInputContext(input),
    ...pickVibeFields(app, ["id", "identifier", "name", "description", "status"]),
    app_id: app.id,
    source_id: source.id,
    version_id: version.id,
    upload: projectVibeUpload(version.upload),
  };
}

export function vibePrepareUploadExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const version = projectVibeSourceVersion(raw);
  return {
    ...vibeInputContext(input),
    source_id: input?.source_id ?? version.sourceId,
    version_id: version.id,
    versionNumber: version.versionNumber,
    status: version.status,
    upload: projectVibeUpload(version.upload),
  };
}

export function vibeResumeUploadExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const version = isRecord(input?._vibe_version) ? projectVibeSourceVersion(input._vibe_version) : {};
  return {
    ...vibeInputContext(input),
    version_id: input?.source_version_id,
    versionNumber: version.versionNumber,
    status: version.status,
    upload: projectVibeUpload(raw),
  };
}

export function vibeCompleteUploadExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const version = projectVibeSourceVersion(raw);
  if (version.status === "FAILED") {
    const code = typeof version.failureCode === "string" && version.failureCode ? version.failureCode : "upload_failed";
    const message = typeof version.failureMessage === "string" && version.failureMessage
      ? version.failureMessage
      : "The uploaded zip was rejected.";
    throw new Error(`Source upload failed (${code}): ${message}`);
  }
  if (version.status !== "READY") {
    throw new Error(`Source version ${String(version.id)} has status ${String(version.status)} after complete_upload; expected READY or FAILED.`);
  }
  return {
    ...vibeInputContext(input),
    source_id: input?.source_id ?? version.sourceId,
    version_id: version.id,
    versionNumber: version.versionNumber,
    status: version.status,
  };
}

export function vibeFrameworkDetectExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const summary = pickVibeFields(raw, ["status", "framework", "db", "error"]);
  const result: Record<string, unknown> = { ...vibeInputContext(input), status: summary.status };
  if (summary.status === "PENDING") {
    result.next = "Framework detection is pending; poll framework_status.";
    return result;
  }
  if (summary.status === "FAILED") {
    if (summary.error !== undefined) result.error = summary.error;
    result.next = "Omit framework when creating onboarding to use backend detection.";
    return result;
  }
  if (summary.status !== "READY") {
    throw new HarnessApiError(`Unexpected Vibe framework detection status: ${String(summary.status)}`, 502);
  }
  if (!Array.isArray(summary.framework)) {
    throw new HarnessApiError("Unexpected Vibe framework detection response: framework must be an array", 502);
  }
  if (Array.isArray(summary.db)) result.db = summary.db.map(option => pickVibeFields(option, ["type", "supported"]));
  const detected = summary.framework
    .map(option => pickVibeFields(option, ["id", "name", "detected"]))
    .filter(option => option.detected === true);
  if (detected.length === 1 && typeof detected[0]!.id === "string" && detected[0]!.id !== "") {
    result.framework = detected[0]!.id;
    if (detected[0]!.name !== undefined) result.framework_name = detected[0]!.name;
  } else {
    result.next = `Expected one detected framework, found ${detected.length}; omit framework when creating onboarding to use backend detection.`;
  }
  return result;
}

export function vibeAppSummaryExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...pickVibeFields(raw, ["status"]), ...vibeInputContext(input) };
}

const VIBE_APP_VERSION_FIELDS = ["id", "versionNumber", "status", "versionTag", "live", "preview", "commitSha", "commitMessage", "createdBy", "deploymentId", "deploymentAuthor", "onboardingId", "createdAt"];

function projectVibeAppVersion(value: unknown): Record<string, unknown> {
  return pickVibeFields(value, VIBE_APP_VERSION_FIELDS);
}

export function vibeAppVersionsExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, projectVibeAppVersion);
}

export function vibeAppConfigExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const config = pickVibeFields(raw, ["env", "appConfigs", "runtimeConfigs", "runtimeSecrets", "revision", "updatedAt", "updatedBy"]);
  const env = config.env ?? input?.env;
  if (typeof env !== "string" || !["default", "preview", "production"].includes(env)) {
    throw new HarnessApiError("Unexpected Vibe config response: invalid environment", 502);
  }
  if (typeof config.revision !== "number" || !Number.isSafeInteger(config.revision) || config.revision < 0) {
    throw new HarnessApiError("Unexpected Vibe config response: revision must be a non-negative safe integer", 502);
  }
  return {
    ...pickVibeFields(input ?? {}, ["space_id", "app_id", "workload_id"]),
    env,
    revision: config.revision,
    appConfigs: isRecord(config.appConfigs) ? config.appConfigs : {},
    runtimeConfigs: isRecord(config.runtimeConfigs) ? config.runtimeConfigs : {},
    runtimeSecrets: isRecord(config.runtimeSecrets) ? config.runtimeSecrets : {},
    ...(config.updatedAt !== undefined ? { updatedAt: config.updatedAt } : {}),
    ...(config.updatedBy !== undefined ? { updatedBy: config.updatedBy } : {}),
  };
}

export function vibeAppDeployExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const outcome = pickVibeFields(raw, ["started", "deploymentId", "version"]);
  const version = projectVibeAppVersion(outcome.version);
  const deploymentId = outcome.deploymentId;
  const onboardingId = version.onboardingId;
  if (outcome.started === true && typeof deploymentId !== "string") {
    throw new HarnessApiError("Unexpected Vibe deploy response: a started run must include deploymentId", 502);
  }
  if (outcome.started === false && typeof deploymentId !== "string" && typeof onboardingId !== "string") {
    throw new HarnessApiError("Unexpected Vibe deploy response: an unchanged version must include deploymentId or version.onboardingId", 502);
  }
  return {
    ...vibeInputContext(input),
    started: outcome.started,
    deploymentId,
    onboardingId,
    version,
    next: typeof deploymentId === "string"
      ? "Poll vibe_deployment status with deploymentId; do not submit deploy again."
      : "Poll vibe_onboarding status with onboardingId; do not submit deploy again.",
  };
}

function vibeAppWorkflowExtract(raw: unknown, input: Record<string, unknown> | undefined, fields: readonly string[]): unknown {
  const run = pickVibeFields(raw, ["id", ...fields]);
  if (typeof run.id !== "string" || run.id.trim() === "") {
    throw new HarnessApiError("Unexpected Vibe app workflow response: id must be a non-empty string", 502);
  }
  const result: Record<string, unknown> = { ...vibeInputContext(input), workflow_id: run.id };
  for (const field of fields) if (run[field] !== undefined) result[field] = run[field];
  result.next = "Poll vibe_app workflow_status with workflow_id.";
  return result;
}

export function vibeAppPauseExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibeAppWorkflowExtract(raw, input, ["state"]);
}

export function vibeAppScaleExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibeAppWorkflowExtract(raw, input, ["size"]);
}

export function vibeAppSubdomainExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibeAppWorkflowExtract(raw, input, ["status"]);
}

export function vibeAppEnvironmentsExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, (environment) => pickVibeFields(environment, ["id", "appId", "kind", "host", "expiresAt"]));
}

export function vibeWorkflowStatusExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const result = pickVibeFields(raw, ["id", "workflowName", "workflowType", "status", "triggeredBy", "createdAt", "stages"]);
  if (result.stages !== undefined) {
    if (!Array.isArray(result.stages)) throw new HarnessApiError("Unexpected Vibe workflow response: stages must be an array", 502);
    result.stages = result.stages.map((stage) => pickVibeFields(stage, ["key", "state"]));
  }
  return { ...result, ...vibeInputContext(input) };
}

function projectVibeV2Failure(value: unknown): unknown {
  if (value === null) return null;
  const failure = pickVibeFields(value, ["shortSummary", "primaryError", "suggestedFix", "fixPrompt"]);
  if (failure.primaryError !== undefined && failure.primaryError !== null) {
    failure.primaryError = pickVibeFields(failure.primaryError, ["ref", "message"]);
  }
  return failure;
}

function projectVibeStageMessage(value: unknown): unknown {
  if (value === null) return null;
  return pickVibeFields(value, ["type", "content"]);
}

function projectVibeRunStage(value: unknown): Record<string, unknown> {
  const stage = pickVibeFields(value, ["key", "label", "status", "failure", "steps", "details", "message"]);
  if (stage.failure !== undefined) stage.failure = projectVibeV2Failure(stage.failure);
  if (stage.steps !== undefined) {
    if (!Array.isArray(stage.steps)) throw new HarnessApiError("Unexpected Vibe run response: steps must be an array", 502);
    stage.steps = stage.steps.map((step) => pickVibeFields(step, ["key", "label", "status"]));
  }
  if (stage.message !== undefined) stage.message = projectVibeStageMessage(stage.message);
  return stage;
}

function vibeWaitingGate(stages: Record<string, unknown>[]): "publish" | "security" | null {
  for (const stage of stages) {
    if (stage.status !== "WAITING") continue;
    if (stage.key === "PUBLISH_GATE") return "publish";
    if (stage.key === "SECURITY" && isRecord(stage.details) && stage.details.awaitingApproval === true) return "security";
  }
  return null;
}

function projectVibeRepository(value: unknown): unknown {
  if (value === null) return null;
  return pickVibeFields(value, ["sourceType", "provider", "repositoryUrl", "ref", "branchName"]);
}

const VIBE_ONBOARDING_FIELDS = ["id", "appId", "sourceId", "sourceVersionId", "repository", "status", "workloads", "previewReady", "stages", "execution", "failure", "createdBy", "createdAt", "updatedBy", "updatedAt"];
const VIBE_DEPLOYMENT_FIELDS = ["id", "appId", "workloadVersionId", "versionTag", "versionNumber", "kind", "status", "awaitingDecision", "createdBy", "createdAt", "failure"];
const VIBE_ONBOARDING_STATUS_FIELDS = ["status", "previewReady", "stages", "execution", "repository"];
const VIBE_DEPLOYMENT_STATUS_FIELDS = ["status", "previewReady", "workloadVersionId", "versionTag", "versionNumber", "stages", "execution", "repository"];

function projectVibeRun(value: unknown, fields: readonly string[]): Record<string, unknown> {
  const run = pickVibeFields(value, fields);
  if (run.repository !== undefined) run.repository = projectVibeRepository(run.repository);
  if (run.stages !== undefined) {
    if (!Array.isArray(run.stages)) throw new HarnessApiError("Unexpected Vibe run response: stages must be an array", 502);
    run.stages = run.stages.map(projectVibeRunStage);
    run.waiting_gate = vibeWaitingGate(run.stages as Record<string, unknown>[]);
  }
  if (run.failure !== undefined) run.failure = projectVibeV2Failure(run.failure);
  return run;
}

export function vibeOnboardingListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, (run) => projectVibeRun(run, VIBE_ONBOARDING_FIELDS));
}

export function vibeOnboardingGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...projectVibeRun(raw, VIBE_ONBOARDING_FIELDS), ...vibeInputContext(input) };
}

export function vibeOnboardingCreateExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const result = projectVibeRun(raw, VIBE_ONBOARDING_FIELDS);
  if (result.status === "PENDING_UPLOAD") {
    result.next = "not started, call create again with the same source_version_id";
  }
  return { ...result, ...vibeInputContext(input) };
}

export function vibeDeploymentGateDecisionExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return {
    ...projectVibeRun(raw, VIBE_DEPLOYMENT_FIELDS),
    ...vibeInputContext(input),
    gate: input?.gate,
    next: "Poll deployment status for the result; the approval response can be stale.",
  };
}

export function vibeGateDecisionExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return {
    ...projectVibeRun(raw, VIBE_ONBOARDING_FIELDS),
    ...vibeInputContext(input),
    gate: input?.gate,
    next: "Poll onboarding status for the result; the approval response can be stale.",
  };
}

export function vibeDeploymentListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return vibePage(raw, input, (run) => projectVibeRun(run, VIBE_DEPLOYMENT_FIELDS));
}

export function vibeDeploymentGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...projectVibeRun(raw, VIBE_DEPLOYMENT_FIELDS), ...vibeInputContext(input) };
}

function projectVibeRunStatus(raw: unknown, input: Record<string, unknown> | undefined, fields: readonly string[]): unknown {
  const status = pickVibeFields(raw, fields);
  const stages = status.stages === undefined ? [] : status.stages;
  if (!Array.isArray(stages)) throw new HarnessApiError("Unexpected Vibe status response: stages must be an array", 502);
  status.stages = stages.map(projectVibeRunStage);
  status.waiting_gate = vibeWaitingGate(status.stages as Record<string, unknown>[]);
  if (status.repository !== undefined) status.repository = projectVibeRepository(status.repository);
  if (status.execution !== undefined && status.execution !== null) {
    status.execution = pickVibeFields(status.execution, ["executionId", "pipelineIdentifier", "url"]);
  }
  return { ...status, ...vibeInputContext(input) };
}

export function vibeOnboardingStatusExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return projectVibeRunStatus(raw, input, VIBE_ONBOARDING_STATUS_FIELDS);
}

export function vibeDeploymentStatusExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return projectVibeRunStatus(raw, input, VIBE_DEPLOYMENT_STATUS_FIELDS);
}

const VIBE_LOG_LINE_LIMIT = 200;

export function vibeStageLogsExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const logs = pickVibeFields(raw, ["status", "lines"]);
  if (!Array.isArray(logs.lines) || logs.lines.some((line) => typeof line !== "string")) {
    throw new HarnessApiError("Unexpected Vibe logs response: lines must be a string array", 502);
  }
  return {
    ...vibeInputContext(input),
    stage_key: input?.stage_key,
    status: logs.status,
    lines: logs.lines.slice(-VIBE_LOG_LINE_LIMIT),
    total_lines: logs.lines.length,
    truncated: logs.lines.length > VIBE_LOG_LINE_LIMIT,
    note: "Use download_logs for the whole-pipeline archive (production-publish logs are not included), or set stage_key for a stage-specific archive including PUBLISH.",
  };
}

export function vibeLogsDownloadExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return { ...vibeInputContext(input), ...pickVibeFields(raw, ["status", "expires", "link"]) };
}

function compactVibeFields(item: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(fields.filter((field) => item[field] !== undefined).map((field) => [field, item[field]]));
}

export function compactVibeApp(item: Record<string, unknown>): Record<string, unknown> {
  return compactVibeFields(item, ["id", "identifier", "name", "status", "previewUrl", "productionUrl", "createdBy", "updatedAt", "openInHarness"]);
}

export function compactVibeOnboarding(item: Record<string, unknown>): Record<string, unknown> {
  return compactVibeFields(item, ["id", "status", "previewReady", "createdAt"]);
}

export function compactVibeDeployment(item: Record<string, unknown>): Record<string, unknown> {
  return compactVibeFields(item, ["id", "kind", "status", "versionTag", "awaitingDecision", "createdAt"]);
}

/** Extract `data` from standard NG API responses: `{ status, data, ... }` */
export const ngExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined) return raw;
  const r = raw as { data?: unknown };
  return r.data ?? raw;
};

/**
 * Add the pipeline YAML dialect when the legacy GET API omits it. Put a derived
 * version first so serialized response previews retain it.
 * An authoritative API version is never overwritten.
 */
export const pipelineGetExtract = (raw: unknown): unknown => {
  const result = ngExtract(raw);
  if (!isRecord(result)) return result;

  const apiVersion = result.version;
  if (apiVersion !== undefined && apiVersion !== null && String(apiVersion).trim() !== "") {
    return result;
  }

  const dialect = detectPipelineYamlDialect(result.yamlPipeline);
  if (!dialect) return result;

  const withoutVersion = { ...result };
  delete withoutVersion.version;
  return { version: dialect, ...withoutVersion };
};

/**
 * Some Harness APIs wrap the payload as `{ resource }`; others use `{ data }`.
 * Unwrap whichever is present so callers see the inner value.
 */
export const restResourceUnwrap = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  if (raw.resource !== undefined) return raw.resource;
  if (raw.data !== undefined) return raw.data;
  return raw;
};

/** List extract for `{ resource: T[] }` or `{ data: T[] }` envelopes. */
export const restResourceListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const inner = restResourceUnwrap(raw);
  const items = Array.isArray(inner) ? inner : inner == null ? [] : [inner];
  return { items, total: items.length };
};

/** First item from a `{ resource: T[] }` / `{ data: T[] }` list envelope. */
export const restResourceFirstExtract = (raw: unknown): unknown => {
  const { items } = restResourceListExtract(raw);
  if (items.length === 0) {
    throw new HarnessApiError("No matching resource returned", 404);
  }
  return items[0];
};

/**
 * Extractor for CCM budget/budget-group writes (create, update, clone). These
 * endpoints return the new/affected entity ID as a BARE STRING under `data`:
 * `{ status: "SUCCESS", data: "<budgetId>" }`. The write tools (harness_create
 * etc.) declare an object outputSchema, so a bare string fails structured-content
 * validation. Wrap the id into `{ id, status }` so callers get a usable object.
 * Falls back to ngExtract behavior for object payloads (e.g. DELETE returning
 * `{ data: true }` or a full entity).
 */
export const ccmBudgetWriteExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined) return raw;
  const r = raw as { data?: unknown; status?: unknown };
  if (typeof r.data === "string") {
    // create/clone return the new entity id (no spaces); delete returns a
    // human-readable confirmation message (e.g. "Successfully deleted the budget").
    const key = /\s/.test(r.data) ? "message" : "id";
    return { [key]: r.data, status: r.status ?? "SUCCESS" };
  }
  if (typeof r.data === "boolean" || typeof r.data === "number") {
    return { result: r.data, status: r.status ?? "SUCCESS" };
  }
  return r.data ?? raw;
};

/** Lightwing envelope `{ success, response }` — unwrap inner payload for MCP tools. */
export const lwResponseExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined) return raw;
  if (isRecord(raw) && "response" in raw) {
    return raw.response;
  }
  return raw;
};

/**
 * Lightwing envelope for `harness_execute` actions: MCP structured content must be an object,
 * so a bare array becomes `{ items, total }` and a missing or scalar payload becomes `{ result }`.
 */
export const lwActionExtract = (raw: unknown): Record<string, unknown> => {
  const inner = lwResponseExtract(raw);
  if (Array.isArray(inner)) return { items: inner, total: inner.length };
  if (isRecord(inner)) return inner;
  return { result: inner ?? null };
};

/** Lightwing paginated list inside LWResponse or at root (`items`, `total`). */
export const lwPaginatedExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const inner = lwResponseExtract(raw);
  if (isRecord(inner) && Array.isArray(inner.items)) {
    return {
      items: inner.items,
      total: typeof inner.total === "number" ? inner.total : inner.items.length,
    };
  }
  return { items: [], total: 0 };
};

/** Caller AI budget rows from ListMyBudgets (`budgets`, optional `warnings`). */
export const aiBudgetConsumptionExtract = (raw: unknown): unknown => {
  const inner = lwResponseExtract(raw);
  if (!isRecord(inner)) return inner;
  const budgets = Array.isArray(inner.budgets) ? inner.budgets : [];
  return {
    items: budgets,
    total: budgets.length,
    subjectId: inner.subjectId,
    warnings: inner.warnings,
  };
};

/** Admin override inbox (`requests`/`history`) or paginated `{ items, total }`. */
export const aiBudgetOverrideRequestListExtract = (raw: unknown): unknown => {
  const inner = lwResponseExtract(raw);
  if (!isRecord(inner)) return inner;
  if (Array.isArray(inner.requests)) {
    return {
      items: inner.requests,
      total: typeof inner.total === "number" ? inner.total : inner.requests.length,
      pages: inner.pages,
      history: inner.history,
    };
  }
  return lwPaginatedExtract(raw);
};

/** Extract paginated content from NG API responses: `{ data: { content, totalElements|totalItems } }` */
export const pageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: { content?: unknown[]; totalElements?: number; totalItems?: number } };
  return {
    items: r.data?.content ?? [],
    total: r.data?.totalElements ?? r.data?.totalItems ?? 0,
  };
};

function scalarString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * User list/get wrap identity under `user: { uuid, email, name, ... }`.
 * Flatten so list/get expose `identifier`/`uuid` at the top level — compact mode
 * otherwise drops the nested `user` object and follow-up gets fail.
 */

export function flattenUserAggregate(item: unknown): unknown {
  if (!isRecord(item)) return item;
  const nested = isRecord(item.user) ? item.user : undefined;
  const uuid = scalarString(nested?.uuid ?? item.uuid ?? item.identifier);
  const email = scalarString(nested?.email ?? item.email);
  const name = scalarString(nested?.name ?? item.name);
  const out: Record<string, unknown> = { ...item };
  if (uuid) {
    out.identifier = uuid;
    out.uuid = uuid;
  }
  if (email) out.email = email;
  if (name) out.name = name;
  if (nested) {
    for (const key of ["locked", "disabled", "externallyManaged", "twoFactorAuthenticationEnabled"] as const) {
      if (out[key] === undefined && nested[key] !== undefined) out[key] = nested[key];
    }
  }
  return out;
}

export const userAggregateExtract = (raw: unknown): unknown => flattenUserAggregate(ngExtract(raw));

export const userAggregatePageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const paged = pageExtract(raw);
  return { items: paged.items.map(flattenUserAggregate), total: paged.total };
};

const SERVICE_ACCOUNT_FIELDS = [
  "identifier",
  "name",
  "email",
  "description",
  "tags",
  "accountIdentifier",
  "orgIdentifier",
  "projectIdentifier",
] as const;

const SERVICE_ACCOUNT_AGGREGATE_META = ["createdAt", "lastModifiedAt", "tokensCount"] as const;

/**
 * Aggregate list items nest the account under `serviceAccount`. Flatten identity
 * fields so compact mode and follow-up gets see identifier/email. Plain DTOs
 * (non-aggregate list) pass through with the same fields.
 */
export function flattenServiceAccountAggregate(item: unknown): unknown {
  if (!isRecord(item)) return item;
  const nested = isRecord(item.serviceAccount) ? item.serviceAccount : undefined;
  const source = nested ?? item;
  const out: Record<string, unknown> = {};
  for (const key of SERVICE_ACCOUNT_FIELDS) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  if (nested) {
    for (const key of SERVICE_ACCOUNT_AGGREGATE_META) {
      if (item[key] !== undefined) out[key] = item[key];
    }
  }
  return out;
}

/**
 * Service account list is paginated on `/serviceaccount/aggregate` (`data.content`)
 * and a raw array on `/serviceaccount` (`data: []`). Accept both so account-scope
 * lists are not dropped by the page extractor.
 */
export const serviceAccountListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  if (isRecord(raw) && Array.isArray(raw.data)) {
    return {
      items: raw.data.map(flattenServiceAccountAggregate),
      total: raw.data.length,
    };
  }
  const paged = pageExtract(raw);
  return { items: paged.items.map(flattenServiceAccountAggregate), total: paged.total };
};

/**
 * Spring Data page at the response root (no NG `{ data }` envelope):
 * `{ content, totalElements }`. Used by Release Management (RMG) list APIs.
 */
export const springPageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { content?: unknown[]; totalElements?: number };
  return {
    items: Array.isArray(r.content) ? r.content : [],
    total: typeof r.totalElements === "number" ? r.totalElements : 0,
  };
};

/** Project an RMG entity to the identifier and fields accepted by its JSON write contract. */
export const releaseArtifactTrackerEntityExtract = (fields: readonly string[]) => (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (raw[field] !== undefined) out[field] = raw[field];
  }
  return out;
};

function releaseArtifactBuildPipelineCompact(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { commitSha, repoName, branch, pipelineIdentifier, orgId, projectId, buildPlanExecutionId } = value;
  return { commitSha, repoName, branch, pipelineIdentifier, orgId, projectId, buildPlanExecutionId };
}

/** Compact an artifact version while retaining source provenance and dropping bulky relationship arrays. */
export function releaseArtifactVersionCompact(item: Record<string, unknown>): Record<string, unknown> {
  const { id, registry, artifactPath, tag, serviceRef, serviceMappingId, createdAt, buildPipeline } = item;
  return {
    id,
    registry,
    artifactPath,
    tag,
    serviceRef,
    serviceMappingId,
    createdAt,
    buildPipeline: releaseArtifactBuildPipelineCompact(buildPipeline),
  };
}

/** Apply the artifact-version projection to latest-per-service without inventing latestArtifact when absent. */
export function releaseArtifactServiceGroupListExtract(raw: unknown): { items: unknown[]; total: number } {
  const page = springPageExtract(raw);
  return {
    ...page,
    items: page.items.map((item) => {
      if (!isRecord(item) || item.latestArtifact === undefined) return item;
      return {
        ...item,
        latestArtifact: isRecord(item.latestArtifact)
          ? releaseArtifactVersionCompact(item.latestArtifact)
          : item.latestArtifact,
      };
    }),
  };
}

const RELEASE_BLUEPRINT_CONTENT_FIELDS = [
  "identifier",
  "name",
  "description",
  "version",
  "status",
  "createdAt",
  "lastUpdatedAt",
  "createdBy",
  "lastUpdatedBy",
] as const;

/** Non-paginated RMG blueprint version/input lists contain metadata, not page fields or list YAML. */
export function releaseBlueprintContentListExtract(raw: unknown): { items: unknown[]; total: number } {
  const content = isRecord(raw) && Array.isArray(raw.content) ? raw.content : [];
  const items = content.map((item) => {
    if (!isRecord(item)) return item;
    const out: Record<string, unknown> = {};
    for (const field of RELEASE_BLUEPRINT_CONTENT_FIELDS) {
      if (item[field] !== undefined) out[field] = item[field];
    }
    return out;
  });
  return { items, total: items.length };
}

/** Extract `data` from NG API and wrap primitive values in an object for structuredContent compatibility. */
export const countExtract = (raw: unknown): { count: number; _error?: string } => {
  const r = raw as { data?: unknown };
  const value = r.data ?? raw;
  if (typeof value === "number") {
    return { count: value };
  }
  return { count: 0, _error: "Unexpected response shape — data is not a number" };
};

/** Pass-through extractor — returns raw response unchanged. Used for APIs that don't wrap in `data`. */
export const passthrough = (raw: unknown): unknown => raw;

/**
 * Agent APIs return `id` (the UID), not `identifier`. Alias so deep links can
 * resolve `{agentIdentifier}`. Handles:
 * - create/get entity `{ id }`
 * - NG/gateway envelope `{ data: { id } }`
 * - list as a raw array or `{ data: [...] }` (normalized to `{ items, total }`)
 */
export const agentExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined) return raw;
  const unwrapped = unwrapAgentPayload(raw);
  if (Array.isArray(unwrapped)) {
    const items = unwrapped.map(aliasAgentItem);
    return { items, total: items.length };
  }
  if (!isRecord(unwrapped)) return unwrapped;
  aliasAgentRecord(unwrapped);
  return unwrapped;
};

function unwrapAgentPayload(raw: unknown): unknown {
  if (!isRecord(raw) || !("data" in raw)) return raw;
  const data = raw.data;
  if (Array.isArray(data)) return data;
  if (isRecord(data) && looksLikeAgent(data)) return data;
  return raw;
}

function looksLikeAgent(record: Record<string, unknown>): boolean {
  return isScalarId(record.id) || isScalarId(record.uid) || isScalarId(record.identifier) || typeof record.name === "string";
}

function isScalarId(value: unknown): value is string | number {
  return (typeof value === "string" && value !== "") || typeof value === "number";
}

/** Alias id/uid onto identifier. Walk nested data/items/content objects, not only arrays. */
function aliasAgentRecord(record: Record<string, unknown>): void {
  aliasAgentIdentifier(record);
  for (const key of ["items", "data", "content"] as const) {
    const val = record[key];
    if (Array.isArray(val)) {
      record[key] = val.map(aliasAgentItem);
    } else if (isRecord(val)) {
      aliasAgentRecord(val);
    }
  }
}

function aliasAgentIdentifier(record: Record<string, unknown>): void {
  if (typeof record.identifier === "string" && record.identifier !== "") return;
  const id = record.id ?? record.uid;
  if (isScalarId(id)) {
    record.identifier = String(id);
  }
}

function aliasAgentItem(item: unknown): unknown {
  if (isRecord(item)) aliasAgentIdentifier(item);
  return item;
}

/** Offset-paginated list (OffsetPaginatedResult): { entities, totalCount } */
export const offsetListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { entities?: unknown[]; totalCount?: number };
  return {
    items: r.entities ?? [],
    total: r.totalCount ?? 0,
  };
};

/**
 * STO Global Exemptions extractor.
 * API response: `{ exemptions: [...], pagination: { page, pageSize, totalPages, totalItems }, counts: {...} }`
 * Projects each exemption to a clean, display-friendly shape (issue title, severity, requester name,
 * target name, etc.) so the LLM picks the right columns and skips the opaque IDs. Normalized to the
 * standard `{ items, total, page, pageSize, totalPages, counts }` shape used by all other paginated
 * resources, with an explicit `_nextPageHint` so pagination can't be misinterpreted.
 */
export const stoExemptionsExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  type Exemption = {
    id?: string;
    status?: string;
    reason?: string;
    type?: string;
    scope?: string;
    expiration?: number;
    created?: number;
    targetName?: string;
    requesterName?: string;
    requesterEmail?: string;
    approverName?: string;
    approverEmail?: string;
    numOccurrences?: number;
    totalOccurrences?: number;
    issueSummary?: { title?: string; severity?: number; severityCode?: string; lastDetected?: number };
  };
  const r = raw as {
    exemptions?: Exemption[];
    pagination?: { page?: number; pageSize?: number; totalPages?: number; totalItems?: number };
    counts?: unknown;
  };
  const page = r.pagination?.page ?? 0;
  const pageSize = r.pagination?.pageSize ?? 5;
  const totalPages = r.pagination?.totalPages ?? 0;
  const total = r.pagination?.totalItems ?? (r.exemptions?.length ?? 0);
  const hasMore = page + 1 < totalPages;
  const exemptions = r.exemptions ?? [];
  const items = exemptions.map((e) => ({
    issue_title: e.issueSummary?.title,
    severity: e.issueSummary?.severityCode,
    type: e.type,
    status: e.status,
    requested_by: e.requesterName,
    target: e.targetName || undefined,
    scope: e.scope,
    reason: e.reason || undefined,
    approved_by: e.approverName || undefined,
    created_at: e.created,
    expires_at: e.expiration,
    occurrences: e.numOccurrences,
  }));
  // Keep IDs OUT of the items so the LLM can't accidentally render them as a column.
  // Provide them in a separate lookup keyed by row index (1-based) for approve/reject actions.
  const _action_id_by_row: Record<number, string> = {};
  exemptions.forEach((e, idx) => { if (e.id) _action_id_by_row[idx + 1] = e.id; });

  // Reconstruct the active filter set from the actual request input so the
  // next-page hint paginates the SAME query. Dropping any of these would
  // switch the underlying dataset on the next call (Cursor review feedback).
  const filterKeys = ["status", "search"] as const;
  const activeFilters: Record<string, unknown> = {};
  if (input) {
    for (const key of filterKeys) {
      const v = input[key];
      if (v !== undefined && v !== "" && v !== null) activeFilters[key] = v;
    }
  }
  const filterJson = JSON.stringify({ ...activeFilters, page: page + 1, size: pageSize });

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
    counts: r.counts,
    _action_id_by_row,
    _display_hint: "Render a compact table with columns: # | Issue Title | Severity | Type | Requested by | Target | Status. NEVER add an 'ID' column — the items contain no ID field by design. If the user asks to approve/reject row N, look up the ID in _action_id_by_row[N].",
    _nextPageHint: hasMore
      ? `For the next page, call harness_list with resource_type='security_exemption' and filters=${filterJson}. You MUST keep size=${pageSize} and ALL other filters identical — the backend computes offset = page × size, so changing size or dropping filters silently shifts the dataset. Pages remaining: ${totalPages - page - 1}.`
      : "No more pages — all exemptions have been returned.",
  };
};

/**
 * STO Remediation DiffOccurrences
 * (`GET /sto/api/v2/remediation-agent/diff-occurrences`).
 *
 * API shape:
 *   { validationScanId, existingOccurrences: [...], newOccurrences: [...],
 *     existingCount, newCount, matchedCount }
 *
 * Flatten existing+new into `items[]` tagged with `_partition` so agents can
 * tell still-present vs newly introduced occurrences without two list calls.
 * Fingerprint is not on the wire (Diff matching is server-side only).
 */
export const stoRemediationDiffExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined || typeof raw !== "object") return raw;
  const r = raw as {
    validationScanId?: string;
    existingOccurrences?: unknown[];
    newOccurrences?: unknown[];
    // Legacy keys (pre rename) — keep reading briefly for mixed deploys.
    existing?: unknown[];
    new?: unknown[];
    existingCount?: number;
    newCount?: number;
    matchedCount?: number;
  };
  const existingItems = Array.isArray(r.existingOccurrences)
    ? r.existingOccurrences
    : Array.isArray(r.existing)
      ? r.existing
      : [];
  const newItems = Array.isArray(r.newOccurrences)
    ? r.newOccurrences
    : Array.isArray(r.new)
      ? r.new
      : [];
  const tagged = [
    ...existingItems.map((it) =>
      typeof it === "object" && it !== null ? { ...it, _partition: "existing" } : it,
    ),
    ...newItems.map((it) =>
      typeof it === "object" && it !== null ? { ...it, _partition: "new" } : it,
    ),
  ];
  const existingCount =
    typeof r.existingCount === "number" ? r.existingCount : existingItems.length;
  const newCount = typeof r.newCount === "number" ? r.newCount : newItems.length;
  const matchedCount =
    typeof r.matchedCount === "number" ? r.matchedCount : existingCount + newCount;
  return {
    items: tagged,
    total: matchedCount,
    existing_total: existingCount,
    new_total: newCount,
    matched_count: matchedCount,
    validation_scan_id: r.validationScanId,
  };
};

/**
 * AI Evals control plane — paginated list: `{ data, page, limit, total_elements }`.
 */
export const aiEvalsListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[]; total_elements?: number };
  return {
    items: r.data ?? [],
    total: r.total_elements ?? 0,
  };
};

/**
 * AI Evals paginated list whose rows carry their primary key under a resource-specific
 * field (e.g. `uuid`, `run_id`). Mirrors it into `id` so list results feed the next get call.
 * Rows can also hold foreign keys (`suite_run_id` on runs, `suite_id` on suite runs), so the
 * key must be declared per resource rather than guessed.
 */
export const aiEvalsListExtractWithId = (idField: string) =>
  (raw: unknown): { items: unknown[]; total: number } => {
    const { items, total } = aiEvalsListExtract(raw);
    return {
      items: items.map((item) => {
        if (!isRecord(item) || item.id !== undefined) return item;
        const id = item[idField];
        return typeof id === "string" ? { ...item, id } : item;
      }),
      total,
    };
  };

/**
 * AI Evals — bare array response (e.g. suite evaluations, metric set entries list).
 */
export const aiEvalsArrayExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const arr = Array.isArray(raw) ? raw : [];
  return { items: arr, total: arr.length };
};

/**
 * AI Evals array wrapper without pagination metadata (for example, prompt tags).
 */
export const aiEvalsDataArrayExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const data = (raw as { data?: unknown[] }).data;
  const items = Array.isArray(data) ? data : [];
  return { items, total: items.length };
};

const TRACE_RESPONSE_MAX_STRING_LENGTH = 4_000;
const TRACE_RESPONSE_MAX_COLLECTION_SIZE = 100;
const TRACE_RESPONSE_TRUNCATION_MARKER = "… [TRUNCATED]";

function boundTraceResponse(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > TRACE_RESPONSE_MAX_STRING_LENGTH
      ? `${value.slice(0, TRACE_RESPONSE_MAX_STRING_LENGTH - TRACE_RESPONSE_TRUNCATION_MARKER.length)}${TRACE_RESPONSE_TRUNCATION_MARKER}`
      : value;
  }
  if (value === null || typeof value !== "object" || depth > 10) return value;
  if (Array.isArray(value)) {
    const bounded = value.slice(0, TRACE_RESPONSE_MAX_COLLECTION_SIZE)
      .map((item) => boundTraceResponse(item, depth + 1));
    return value.length > TRACE_RESPONSE_MAX_COLLECTION_SIZE
      ? [...bounded, { mcp_truncated: true, mcp_original_count: value.length }]
      : bounded;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const bounded = Object.fromEntries(
    entries
      .slice(0, TRACE_RESPONSE_MAX_COLLECTION_SIZE)
      .map(([key, item]) => [key, boundTraceResponse(item, depth + 1)]),
  );
  return entries.length > TRACE_RESPONSE_MAX_COLLECTION_SIZE
    ? { ...bounded, mcp_truncated: true, mcp_original_count: entries.length }
    : bounded;
}

/** AI Evals responses with credential-shaped fields redacted. */
export const aiEvalsRedactedExtract = (raw: unknown): unknown => redactSensitiveFields(raw);

export const aiEvalsRegistryListExtract = (raw: unknown): unknown => aiEvalsRedactedExtract(aiEvalsListExtract(raw));

export const aiEvalsAiConfigListExtract = (raw: unknown): unknown => {
  const { items, total } = aiEvalsDataArrayExtract(raw);
  return aiEvalsRedactedExtract({ items, total, fme_reachable: (raw as { fme_reachable?: boolean }).fme_reachable });
};

export const aiEvalsDatasetJsonlExtract = (raw: unknown): { format: string; content: string } => {
  if (!(raw instanceof ArrayBuffer)) throw new Error("Expected an AI Evals JSONL export.");
  const content = new TextDecoder().decode(raw);
  if (content.trim() && !content.trimStart().startsWith("{")) throw new Error("Expected an AI Evals JSONL export.");
  return { format: "jsonl", content };
};

export const aiEvalsOnlineRunExtract = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const { message: _workerMessage, ...run } = raw;
  return aiEvalsRedactedExtract(run);
};

export const aiEvalsOnlineRunListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const { items, total } = aiEvalsListExtractWithId("run_id")(raw);
  return { items: items.map(aiEvalsOnlineRunExtract), total };
};

/** AI Evals trace responses with credential-shaped fields redacted and large values bounded. */
export const aiEvalsTraceExtract = (raw: unknown): unknown => boundTraceResponse(redactSensitiveFields(raw));

/** AI Evals trace list response with the same redaction and bounds as trace detail responses. */
export const aiEvalsTraceListExtract = (raw: unknown): unknown => aiEvalsTraceExtract(aiEvalsListExtract(raw));

/**
 * SCS-specific extractor — strips null, undefined, empty string, empty array,
 * and empty object fields recursively from API responses. SCS payloads contain
 * ~40% empty/null fields; removing them yields significant token savings.
 */
export const scsCleanExtract = (raw: unknown): unknown => {
  return stripEmptyFields(raw);
};

/**
 * Factory: SCS list extractor that strips empty fields AND selects only specified
 * fields from each item. Builds on scsCleanExtract to further reduce token usage
 * for list responses by keeping only actionable fields (IDs, names, counts, scores).
 *
 * @param fields - field names to retain from each list item
 */
export const scsListExtract = (fields: string[]) => (raw: unknown): unknown => {
  const cleaned = stripEmptyFields(raw);
  if (!Array.isArray(cleaned)) return cleaned;
  return cleaned.map(item => {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      return pickFields(item as Record<string, unknown>, fields);
    }
    return item;
  });
};

function pickFields(obj: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in obj && obj[field] !== undefined) {
      result[field] = obj[field];
    }
  }
  return result;
}

function stripEmptyFields(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripEmptyFields);
  if (obj !== null && typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (value === null || value === undefined) continue;
      if (value === "") continue;
      if (Array.isArray(value) && value.length === 0) continue;
      const cleaned = stripEmptyFields(value);
      if (typeof cleaned === "object" && cleaned !== null && !Array.isArray(cleaned)
        && Object.keys(cleaned as Record<string, unknown>).length === 0) continue;
      result[key] = cleaned;
    }
    return result;
  }
  return obj;
}

/**
 * Factory for HAR (Artifact Registry) list responses.
 * HAR wraps lists as `{ data: { <arrayKey>: [...], itemCount, pageIndex, ... }, status }`.
 * Normalizes to `{ items, total, pageIndex, pageSize, pageCount }` so the deep link
 * code can find the list via `LIST_ARRAY_KEYS`.
 */
export const harListExtract = (arrayKey: string) => (raw: unknown): unknown => {
  const r = raw as { data?: Record<string, unknown> };
  const data = r.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    return {
      items: (d[arrayKey] as unknown[]) ?? [],
      total: (d.itemCount as number) ?? 0,
      pageIndex: d.pageIndex,
      pageSize: d.pageSize,
      pageCount: d.pageCount,
    };
  }
  return raw;
};

/**
 * Factory for HAR v3 list responses. Shape: `{ page, size, hasMore, items[], meta? }`.
 * Unlike v1, responses are not wrapped in a `data` envelope.
 */
export const harV3ListExtract = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  // Some v3 list endpoints (notably /scans) still return the v1 envelope
  // { data, itemCount, pageIndex, pageSize, pageCount }. Normalize to the v3
  // shape so downstream consumers can rely on `items`.
  if (Array.isArray(raw.data) && !("items" in raw)) {
    return {
      items: raw.data,
      total: typeof raw.itemCount === "number" ? raw.itemCount : raw.data.length,
      page: raw.pageIndex,
      size: raw.pageSize,
      hasMore: typeof raw.pageIndex === "number" && typeof raw.pageCount === "number"
        ? raw.pageIndex + 1 < raw.pageCount
        : undefined,
    };
  }
  const items = (raw.items as unknown[]) ?? [];
  const meta = raw.meta as Record<string, unknown> | undefined;
  const total = typeof meta?.totalCount === "number"
    ? meta.totalCount
    : typeof meta?.total === "number"
      ? meta.total
      : items.length;
  // Project the meta counts agents care about instead of forwarding the raw
  // backend `meta` envelope (which may gain new keys over time).
  const activeCount = typeof meta?.activeCount === "number" ? meta.activeCount : undefined;
  const deletedCount = typeof meta?.deletedCount === "number" ? meta.deletedCount : undefined;
  const prodEnvCount = typeof meta?.prodEnvCount === "number" ? meta.prodEnvCount : undefined;
  const nonProdEnvCount = typeof meta?.nonProdEnvCount === "number" ? meta.nonProdEnvCount : undefined;
  return {
    items,
    total,
    page: raw.page,
    size: raw.size,
    hasMore: raw.hasMore,
    ...(activeCount !== undefined ? { activeCount } : {}),
    ...(deletedCount !== undefined ? { deletedCount } : {}),
    ...(prodEnvCount !== undefined ? { prodEnvCount } : {}),
    ...(nonProdEnvCount !== undefined ? { nonProdEnvCount } : {}),
  };
};

/**
 * v3 metadata GETs (GetRegistryMetadataV3 / GetPackageMetadataV3 /
 * GetVersionMetadataV3 / GetFileMetadataV3) return `{ data: [{ id, key, type,
 * value }] }`. Project the array under `items` so it looks like every other
 * v3 list, instead of leaking the backend `data` envelope.
 */
export const harV3DataArrayUnwrap = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const data = raw.data;
  if (Array.isArray(data)) {
    return { items: data, total: data.length };
  }
  return raw;
};

/**
 * v3 GetArtifactScanDetailsV3 returns `{ data: { packageName, scanStatus, ...
 * } }`. Unwrap to the inner object so the scan detail is the top-level payload.
 */
export const harV3DataObjectUnwrap = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  if (isRecord(raw.data)) return raw.data;
  return raw;
};

/**
 * HAR v3 background jobs that answer 202 with no body and no job id. The client reports an empty
 * 2xx as `{ status: "SUCCESS", message: "No content" }`, which reads as finished; say it was queued.
 */
export const harV3Queued = (job: string) => (raw: unknown): unknown =>
  isRecord(raw) && raw.status === "SUCCESS" && raw.message === "No content"
    ? { status: "QUEUED", message: `${job} was queued and runs in the background. There is no job id to poll.` }
    : raw;

/**
 * BulkEvaluateArtifactsV3 (`POST /scans/bulk-evaluate-sync`) returns `{ data: [ArtifactScanDetailsV3] }`,
 * one entry per requested artifact. Project to `{ items, total }`; a missing or null `data` means nothing
 * was evaluated, so return an empty list rather than the raw envelope.
 */
export const harV3ScanEvaluationExtract = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const items = Array.isArray(raw.data) ? raw.data : [];
  return { items, total: items.length };
};

/** Scans per page of a bulk evaluation poll. */
export const BULK_SCAN_EVALUATION_PAGE_SIZE = 100;

/** Reads `params.scan_status`; omitted or empty means the default (every non-ALLOWED scan). */
const bulkScanEvaluationStatusFilter = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new Error(`bulk_scan_evaluation: params.scan_status must be a string, got ${JSON.stringify(value)}.`);
  }
  return value.toUpperCase();
};

/**
 * Reads `params.page` (0-based). Omitted means page 0. Anything else that is not a non-negative integer (or its
 * decimal string) throws, so a malformed continuation request fails instead of repeating page 0.
 */
const bulkScanEvaluationPage = (value: unknown): number => {
  if (value === undefined || value === null) return 0;
  const isDigits = typeof value === "string" && /^\d+$/.test(value);
  const page = typeof value === "number" ? value : isDigits ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(page) || page < 0) {
    throw new Error(
      `bulk_scan_evaluation: params.page must be a non-negative integer, got ${JSON.stringify(value)}.`,
    );
  }
  return page;
};

/**
 * GetBulkScanEvaluationStatusV3 returns `{ data: { evaluationId, status, error, scans: [{ packageName, version,
 * scanId, scanStatus }] } }`, and an evaluation can hold up to 10000 scans. Keep the agent's context small:
 * report `scanStatusCounts` for every scan, and page through the selected scans BULK_SCAN_EVALUATION_PAGE_SIZE at
 * a time. By default the selection is every non-ALLOWED scan (the ones an agent acts on); `input.scan_status`
 * selects one status instead (including ALLOWED). `input.page` (0-based) picks the page, so every scan of any
 * status stays reachable from this one call.
 */
export const bulkScanEvaluationExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  const unwrapped = harV3DataObjectUnwrap(raw);
  if (!isRecord(unwrapped)) return unwrapped;
  const { scans: rawScans, ...rest } = unwrapped;
  const scans = Array.isArray(rawScans) ? rawScans : [];
  const statusFilter = bulkScanEvaluationStatusFilter(input?.scan_status);
  const page = bulkScanEvaluationPage(input?.page);
  const scanStatusCounts: Record<string, number> = {};
  const selected: unknown[] = [];
  for (const scan of scans) {
    const status = isRecord(scan) && typeof scan.scanStatus === "string" ? scan.scanStatus : "UNKNOWN";
    scanStatusCounts[status] = (scanStatusCounts[status] ?? 0) + 1;
    if (statusFilter ? status === statusFilter : status !== "ALLOWED") selected.push(scan);
  }
  const offset = page * BULK_SCAN_EVALUATION_PAGE_SIZE;
  const hasMore = offset + BULK_SCAN_EVALUATION_PAGE_SIZE < selected.length;
  return {
    ...rest,
    totalScans: scans.length,
    scanStatusCounts,
    selectedScans: selected.length,
    page,
    hasMore,
    scans: selected.slice(offset, offset + BULK_SCAN_EVALUATION_PAGE_SIZE),
    ...(hasMore ? { hint: `More scans: repeat this harness_get with params.page=${page + 1}.` } : {}),
  };
};

const FIREWALL_EXCEPTION_STATUS_COUNT_KEYS: Record<string, string> = {
  PENDING: "pendingCount",
  APPROVED: "approvedCount",
  REJECTED: "rejectedCount",
  EXPIRED: "expiredCount",
};

/**
 * ListFirewallExceptionsV3 returns `{ items, page, hasMore, meta: { totalCount, pendingCount, approvedCount,
 * rejectedCount, expiredCount } }`. The backend computes these counts without the status filter (they feed the
 * UI tabs), so `meta.totalCount` is the count across every status. Surface the per-status `counts` and, when a
 * status filter is set, report `total` as that status's count so it matches the filtered items.
 */
export const firewallExceptionListExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  const base = harV3ListExtract(raw);
  if (!isRecord(raw) || !isRecord(base) || !isRecord(raw.meta)) return base;
  const meta = raw.meta;
  const counts: Record<string, number> = {};
  for (const [status, key] of Object.entries(FIREWALL_EXCEPTION_STATUS_COUNT_KEYS)) {
    const value = meta[key];
    if (typeof value === "number") counts[status.toLowerCase()] = value;
  }
  const status = typeof input?.status === "string" ? input.status.toUpperCase() : undefined;
  const statusKey = status ? FIREWALL_EXCEPTION_STATUS_COUNT_KEYS[status] : undefined;
  const statusTotal = statusKey ? meta[statusKey] : undefined;
  return {
    ...base,
    ...(typeof statusTotal === "number" ? { total: statusTotal } : {}),
    ...(Object.keys(counts).length > 0 ? { counts } : {}),
  };
};

/**
 * Factory for v1 list responses (bare arrays).
 * If `wrapperKey` is provided, each item is unwrapped: `{ project: {...} }` → `{...}`.
 * Total is derived from array length since response headers aren't accessible.
 */
export const v1ListExtract = (wrapperKey?: string) => (raw: unknown): { items: unknown[]; total: number } => {
  const arr = Array.isArray(raw) ? raw : [];
  const items = wrapperKey
    ? arr.map(item => (isRecord(item) && wrapperKey in item ? item[wrapperKey] : item))
    : arr;
  return { items, total: items.length };
};

/**
 * IDP tech-docs semantic search: normalize to `{ items, total }` (bare array or
 * `{ items | documents | results | data: [...] }`), keeping every document field.
 * Always returns an object so the `skipCompact` marker can be attached; the generic
 * compact whitelist would otherwise drop `content`, the field agents need.
 */
export const idpTechDocListExtract = (raw: unknown): unknown => {
  if (Array.isArray(raw)) return { items: raw, total: raw.length };
  if (isRecord(raw)) {
    for (const key of ["items", "documents", "results", "data"] as const) {
      const arr = raw[key];
      if (Array.isArray(arr)) {
        return { ...raw, items: arr, total: typeof raw.total === "number" ? raw.total : arr.length };
      }
    }
  }
  return raw;
};

/** Factory for v1 single-item responses that may be wrapped: `{ org: {...} }` → `{...}`. */
export const v1Unwrap = (wrapperKey: string) => (raw: unknown): unknown => {
  if (isRecord(raw) && wrapperKey in raw) {
    return raw[wrapperKey];
  }
  return raw;
};

/**
 * Organization GET/POST/PUT responses: unwrap standard NG `{ status, data: { organization } }`
 * and prefer `organization` over legacy `org` when both could appear.
 */
export const unwrapOrgResponse = (raw: unknown): unknown => {
  const inner = ngExtract(raw);
  if (isRecord(inner)) {
    if ("organization" in inner && inner.organization !== null && typeof inner.organization === "object") {
      return inner.organization;
    }
    if ("org" in inner && inner.org !== null && typeof inner.org === "object") {
      return inner.org;
    }
  }
  return inner;
};

/**
 * Project GET/POST/PUT responses: unwrap NG `{ status, data: { project } }` → project entity.
 */
export const unwrapProjectResponse = (raw: unknown): unknown => {
  const inner = ngExtract(raw);
  if (isRecord(inner) && "project" in inner && inner.project !== null && typeof inner.project === "object") {
    return inner.project;
  }
  return inner;
};

/**
 * Project LIST responses: unwrap NG `{ data: { content: [{ project: {...} }, ...] } }`.
 * Each item in `content` is wrapped in a `{ project: {...} }` envelope — unwrap to
 * expose `identifier`, `name`, `orgIdentifier` directly on each item.
 */
export const projectListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: { content?: unknown[]; totalElements?: number; totalItems?: number } };
  const rawItems = r.data?.content ?? [];
  const items = rawItems.map(item => {
    if (isRecord(item) && "project" in item && item.project !== null && typeof item.project === "object") {
      return item.project;
    }
    return item;
  });
  return {
    items,
    total: r.data?.totalElements ?? r.data?.totalItems ?? 0,
  };
};

/** Factory for GraphQL field extraction (used by CCM). */
export const gqlExtract = (field: string) => (raw: unknown): unknown => {
  const r = raw as { data?: Record<string, unknown> };
  return r.data?.[field] ?? raw;
};

/** Keeps only the fields an agent needs to pick a runbook; steps and scripts are never included. */
export function runbookListExtract(raw: unknown): unknown {
  const { items, total } = offsetListExtract(raw);
  return {
    items: items.map((r) => {
      const { runbookId, displayName, description } = r as Record<string, unknown>;
      return { runbookId, displayName, description };
    }),
    total,
  };
}

export function runbookGetExtract(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { runbookId, inputs, ...rest } = raw;
  return {
    runbookId,
    ...rest,
    inputs: Array.isArray(inputs)
      ? inputs.map((i) => {
        const { defaultValue, ...input } = i as Record<string, unknown>;
        return defaultValue === undefined || defaultValue === null ? input : { ...input, default: defaultValue };
      })
      : inputs,
  };
}

export function runbookRunExtract(raw: unknown): unknown {
  if (!isRecord(raw) || typeof raw.runbookExecutionId !== "string") {
    throw new Error("Runbook execution did not return a runbookExecutionId");
  }
  return { runbookExecutionId: raw.runbookExecutionId, status: raw.status ?? "PENDING" };
}

export function runbookExecutionListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  if (!isRecord(raw)) return raw;
  const items = Array.isArray(raw.results) ? raw.results : [];
  return {
    items,
    total: items.length,
    pagination: cursorPagination(raw, input),
  };
}

export function runbookExecutionGetExtract(raw: unknown): unknown {
  return raw;
}

function pipelineDefinitionGetParams(input: Record<string, unknown>, registry: PreflightContext["registry"]): Record<string, string> {
  const params: Record<string, string> = {};
  const orgId = input.org_id ?? registry.orgId;
  const projectId = input.project_id ?? registry.projectId;
  if (orgId) params.orgIdentifier = String(orgId);
  if (projectId) params.projectIdentifier = String(projectId);
  if (input.branch) params.branch = String(input.branch);
  if (input.store_type) params.storeType = String(input.store_type);
  if (input.connector_ref) params.connectorRef = String(input.connector_ref);
  if (input.repo_name) params.repoName = String(input.repo_name);
  return params;
}

/**
 * Fetch saved pipeline definition YAML so runtime_input_template can recover
 * `.default()` / `.selectOneFrom()` metadata stripped from the template API.
 * Fail-open: enrichment is best-effort; the template POST still succeeds without it.
 */
export async function runtimeInputTemplatePreflight({
  client,
  input,
  registry,
  signal,
}: PreflightContext): Promise<void> {
  const pipelineId = String(input.pipeline_id ?? input.resource_id ?? "").trim();
  if (!pipelineId) return;

  try {
    const raw = await client.request<unknown>({
      method: "GET",
      path: `/pipeline/api/pipelines/${encodePathSegment(pipelineId)}`,
      params: pipelineDefinitionGetParams(input, registry),
      signal,
    });
    const yamlPipeline = (raw as { data?: { yamlPipeline?: string } })?.data?.yamlPipeline;
    if (typeof yamlPipeline === "string" && yamlPipeline.trim()) {
      input._pipelineDefinitionYaml = yamlPipeline;
    }
  } catch {
    // Fail-open: template POST still works without definition enrichment.
  }
}

/**
 * Extracts the runtime input template from the Harness pipeline template endpoint.
 * Unwraps `data.inputSetTemplateYaml`, `data.hasInputSets`, `data.modules`, and adds
 * a `_hint` field describing whether inputs are required.
 *
 * When preflight attached `_pipelineDefinitionYaml`, returns `variableInputMetadata`
 * for release-activity authoring. `inputSetTemplateYaml` is returned verbatim from the API.
 */
export const runtimeInputExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  const r = raw as { data?: { inputSetTemplateYaml?: string; hasInputSets?: boolean; modules?: string[] } };
  const templateYaml = r.data?.inputSetTemplateYaml ?? null;
  const pipelineDefinitionYaml =
    typeof input?._pipelineDefinitionYaml === "string" ? input._pipelineDefinitionYaml : undefined;
  const variableInputMetadata = extractVariableInputMetadata(pipelineDefinitionYaml);

  const executeHint = templateYaml
    ? "This YAML template shows all runtime inputs needed. Fields with '<+input>' are required — pass key-value pairs via harness_execute(resource_type='pipeline', action='run', inputs={...}) or use input_set_ids for complex inputs."
    : "This pipeline has no runtime inputs. You can execute it without providing any inputs.";
  const activityHint =
    "variableInputMetadata covers pipeline-level variables only (not stage/service/env inputs) — copy default onto matching primitive activity inputs when authoring release activities.";

  return {
    inputSetTemplateYaml: templateYaml,
    hasInputSets: r.data?.hasInputSets ?? false,
    modules: r.data?.modules ?? [],
    variableInputMetadata,
    _hint: templateYaml && Object.keys(variableInputMetadata).length > 0
      ? `${executeHint} ${activityHint}`
      : executeHint,
  };
};

/**
 * Extracts resolved pipeline YAML (templates expanded) for activity input mapping.
 * Mirrors genai-service GET /pipeline/api/pipelines/{id}?getTemplatesResolvedPipeline=true.
 */
export const pipelineResolvedYamlExtract = (raw: unknown): unknown => {
  const r = raw as { data?: { resolvedTemplatesPipelineYaml?: string } };
  const resolvedTemplatesPipelineYaml = r.data?.resolvedTemplatesPipelineYaml ?? null;
  const stageMetadataMap = buildStageMetadataMap(resolvedTemplatesPipelineYaml);

  return {
    resolvedTemplatesPipelineYaml,
    stageMetadataMap,
    _hint: resolvedTemplatesPipelineYaml
      ? "Use stageMetadataMap to patch deploymentType and environmentRef on entity-type activity inputs during release-activity authoring."
      : "No resolved pipeline YAML returned. Entity input metadata may be incomplete.",
  };
};

/**
 * Extracts the declared inputs returned by the Harness pipeline v1 inputs API.
 * V1 values are supplied as one YAML document rooted at `inputs:`.
 * The API may return its public shape directly or inside the standard `data` envelope.
 */
export const runtimeInputV1Extract = (raw: unknown): unknown => {
  const outer = asRecord(raw);
  const r = (asRecord(outer?.data) ?? outer) as {
    inputs?: Record<string, unknown>;
    template_yaml?: string;
    resolved_yaml?: string;
    has_input_sets?: boolean;
    replaced_expressions?: string[];
    replaced_expressions_per_stage?: Record<string, string[]>;
    modules?: string[];
  };
  return {
    inputs: r.inputs ?? {},
    template_yaml: r.template_yaml ?? null,
    resolved_yaml: r.resolved_yaml ?? null,
    has_input_sets: r.has_input_sets ?? false,
    replaced_expressions: r.replaced_expressions ?? [],
    replaced_expressions_per_stage: r.replaced_expressions_per_stage ?? {},
    modules: r.modules ?? [],
    _hint: r.template_yaml
      ? "This v1 template shows the available ${{ inputs.* }} values. Pass matching key-value pairs through harness_execute(resource_type='pipeline_v1', action='run', inputs={...}); they are sent as one inputs: YAML document."
      : "This v1 pipeline has no runtime inputs. You can execute it without providing inputs.",
  };
};

/**
 * Extracts the dynamic-execution response for
 * POST /v1/orgs/{org}/projects/{project}/pipelines/{pipeline}/execute/dynamic.
 *
 * The upstream returns `{ execution_details: { execution_id, status } }`.
 * Project to a flat, stable public shape — `{ execution_id, status }` — and
 * preserve any other top-level fields the API may add (without leaking the
 * original `execution_details` envelope). Returning a flat shape mirrors
 * how `pipeline.run` surfaces the planExecutionId so chained tools
 * (`harness_get(resource_type='execution', ...)`) work without re-mapping.
 */
export const dynamicExecutionExtract = (raw: unknown): unknown => {
  if (raw === null || raw === undefined) return raw;
  const r = raw as { execution_details?: { execution_id?: string; status?: string } };
  const details = r.execution_details ?? {};
  return {
    execution_id: details.execution_id ?? null,
    status: details.status ?? null,
  };
};

/**
 * Extracts merged input set data for a pipeline execution from
 * GET /pipeline/api/pipelines/execution/{planExecutionId}/inputsetV2.
 *
 * Projects to a stable shape: { inputSetYaml, inputSetTemplateYaml, resolvedYaml,
 * inputSetDetails, inputSetBranchName, executionId } so the public tool boundary
 * never leaks the NG response envelope or unrelated debug fields. `inputSetDetails`
 * is normalized to `[{identifier, name}]` even when the upstream returns a richer
 * object — agents only need those two fields per the spec.
 */
export const executionInputsExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  const r = raw as {
    data?: {
      inputSetYaml?: string;
      inputSetTemplateYaml?: string;
      resolvedYaml?: string;
      inputSetDetails?: Array<{ identifier?: string; name?: string }>;
      inputSetBranchName?: string;
    };
  };
  const data = r?.data ?? {};
  const details = Array.isArray(data.inputSetDetails)
    ? data.inputSetDetails.map((d) => ({
      identifier: d?.identifier ?? null,
      name: d?.name ?? null,
    }))
    : [];
  const executionId = (input?.execution_id as string | undefined) ?? null;
  return {
    executionId,
    inputSetYaml: data.inputSetYaml ?? null,
    inputSetTemplateYaml: data.inputSetTemplateYaml ?? null,
    resolvedYaml: data.resolvedYaml ?? null,
    inputSetDetails: details,
    inputSetBranchName: data.inputSetBranchName ?? null,
  };
};

/**
 * Extracts CCM list responses with views/totalCount structure.
 * Maps `data.views` → `items` and `data.totalCount` → `total`.
 * Used by multiple CCM APIs that return this response pattern.
 */
export const ccmViewsExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: { views?: unknown[]; totalCount?: number } };
  return {
    items: r.data?.views ?? [],
    total: r.data?.totalCount ?? 0,
  };
};

/**
 * CCM budget list (POST /ccm/api/budgets/v2/list) — keep the essential budget
 * health fields and drop noise. Strips alertThresholds (contains emails),
 * budgetMonthlyBreakdown (mostly zeros), and internal UUIDs.
 *
 * Response shape: `{ status, data: { summaries: [...], totalCount: N } }`.
 * Falls back to the standard paged shape if `summaries` is absent.
 */
export const ccmBudgetListCompactExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: { summaries?: unknown[]; totalCount?: number } };
  let items: unknown[] = r.data?.summaries ?? [];
  let total = typeof r.data?.totalCount === "number" ? r.data.totalCount : items.length;

  if (items.length === 0) {
    const paged = pageExtract(raw);
    items = paged.items;
    total = paged.total;
  }

  const compact = items.map((item) => {
    if (!isRecord(item)) return item;
    return {
      id: item.uuid ?? item.id,
      name: item.name,
      perspectiveId: item.perspectiveId,
      perspectiveName: item.perspectiveName,
      budgetAmount: item.budgetAmount,
      actualCost: item.actualCost,
      forecastCost: item.forecastCost,
      timeLeft: item.timeLeft,
      timeUnit: item.timeUnit,
      period: item.period,
      type: item.type,
      growthRate: item.growthRate,
      actualCostAlerts: item.actualCostAlerts,
      forecastCostAlerts: item.forecastCostAlerts,
      budgetGroup: item.budgetGroup,
      folderId: item.folderId,
    };
  });

  return { items: compact, total };
};

/**
 * CCM budget variance detail — per-period actual-vs-budgeted time-series.
 *
 * Sourced from the REST budget detail (`GET /ccm/api/budgets/{id}`), which
 * returns a populated `budgetHistory` map keyed by period-start epoch-ms. The
 * GraphQL `FetchBudgetsGridData` grid resolver returns empty `costData` even
 * for budgets with history, so we derive the series from budgetHistory instead.
 *
 * Each history entry: `{ time, endTime, actualCost, forecastCost, budgeted,
 * budgetVariance, budgetVariancePercentage }`. We sort ascending by `time` so
 * the last row is the current (partial) period. Also handles budget GROUPS,
 * whose detail carries the same shape under `budgetGroupHistory`.
 *
 * Response shape: `{ data: { budgetHistory: {ts: {...}}, forecastCost, period,
 * name, budgetAmount, ... } }` (NG-wrapped).
 */
export const ccmBudgetDetailExtract = (raw: unknown): unknown => {
  const r = raw as {
    data?: Record<string, unknown>;
    // GraphQL fallback shape (kept for safety if the resolver ever returns data)
    errors?: unknown;
  };
  const d = isRecord(r?.data) ? r.data : isRecord(raw) ? (raw as Record<string, unknown>) : undefined;
  if (!d) return raw;

  const history = (d.budgetHistory ?? d.budgetGroupHistory) as
    | Record<string, unknown>
    | undefined;

  let costData: unknown[] = [];
  if (isRecord(history)) {
    costData = Object.values(history)
      .filter(isRecord)
      .map((e) => ({
        time: e.time,
        endTime: e.endTime,
        actualCost: e.actualCost,
        forecastCost: e.forecastCost,
        budgeted: e.budgeted,
        budgetVariance: e.budgetVariance,
        budgetVariancePercentage: e.budgetVariancePercentage,
      }))
      .sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));
  }

  return {
    budgetId: d.uuid ?? d.id,
    name: d.name,
    period: d.period,
    budgetAmount: d.budgetAmount ?? d.budgetGroupAmount,
    forecastCost: d.forecastCost,
    actualCost: d.actualCost,
    costData,
  };
};

/** Extract anomaly list: returns { items, total } so skipCompact marker survives normalization. */
export const anomalyListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[] };
  const items = Array.isArray(r?.data) ? r.data : [];
  return { items, total: items.length };
};

/**
 * Extracts CCM cost breakdown data from GraphQL perspectiveGrid response.
 * Maps `data.perspectiveGrid.data` → `items` and `data.perspectiveTotalCount` → `total`.
 */
export const ccmBreakdownExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as {
    data?: {
      perspectiveGrid?: { data?: unknown[] };
      perspectiveTotalCount?: number;
    };
  };
  return {
    items: r.data?.perspectiveGrid?.data ?? [],
    total: r.data?.perspectiveTotalCount ?? 0,
  };
};

/**
 * Extracts CCM cost time series stats from GraphQL perspectiveTimeSeriesStats response.
 * Returns the `stats` array from `data.perspectiveTimeSeriesStats.stats`.
 */
export const ccmTimeseriesExtract = (raw: unknown): unknown => {
  const r = raw as {
    data?: { perspectiveTimeSeriesStats?: { stats?: unknown[] } };
  };
  const stats = r.data?.perspectiveTimeSeriesStats?.stats ?? [];
  // Add a UTC calendar `date` next to each epoch-ms `time` so callers never
  // have to convert epochs themselves (LLMs mis-convert by a day).
  return stats.map((stat) => {
    const s = stat as Record<string, unknown> | null;
    if (s && typeof s === "object" && typeof s.time === "number") {
      return { ...s, date: toUtcDateString(s.time) };
    }
    return stat;
  });
};

/**
 * Time series with a UTC `date` per item, plus `date_range` (first/last date
 * actually returned, inferred from the data) so the model can verify the API
 * covered the days it asked about. For explicit start_time/end_time requests the
 * requested window is echoed too, to compare against `date_range`.
 */
export const ccmTimeseriesWithWindowExtract = (raw: unknown, input?: Record<string, unknown>): unknown => {
  const items = ccmTimeseriesExtract(raw) as Array<Record<string, unknown>>;
  const dates = items
    .map((i) => i?.date)
    .filter((d): d is string => typeof d === "string")
    .sort();
  const out: Record<string, unknown> = {
    items,
    total: items.length,
    date_range: dates.length ? { first: dates[0], last: dates[dates.length - 1] } : null,
  };
  if (input) {
    const { startMs, endMs } = parseCustomWindow(input);
    if (startMs != null && endMs != null) {
      out.requested_window = { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
    }
  }
  return out;
};

/**
 * Extracts CCM cost summary from a dual-mode GraphQL response.
 * When `data.ccmMetaData` is present (metadata query), returns it directly.
 * Otherwise returns `{ trendStats, forecastCost }` for a perspective summary query.
 */
export const ccmSummaryExtract = (raw: unknown): unknown => {
  const r = raw as { data?: Record<string, unknown> };
  if (!r.data) return raw;
  if (r.data.ccmMetaData) return r.data.ccmMetaData;
  return {
    trendStats: r.data.perspectiveTrendStats,
    forecastCost: r.data.perspectiveForecastCost,
  };
};

/**
 * Extracts CCM perspective-scoped recommendations from GraphQL response.
 * Returns `{ items, stats }` from `data.recommendationsV2` and `data.recommendationStatsV2`.
 */
export const ccmRecommendationsExtract = (raw: unknown): { items: unknown[]; stats: unknown } => {
  const r = raw as {
    data?: {
      recommendationsV2?: { items?: unknown[] };
      recommendationStatsV2?: unknown;
    };
  };
  return {
    items: r.data?.recommendationsV2?.items ?? [],
    stats: r.data?.recommendationStatsV2,
  };
};

/** Extract dashboard list response: `{ items, pages, resource }` */
export const dashboardListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: number; pages?: number; resource?: unknown[] };
  return {
    items: r.resource ?? [],
    total: r.items ?? 0,
  };
};

/**
 * Extracts dashboard data from a ZIP ArrayBuffer containing CSVs.
 * Matches v1 `get_dashboard_data` behavior: ZIP → CSV → structured JSON tables.
 */
export const dashboardDataExtract = (raw: unknown): unknown => {
  if (raw instanceof ArrayBuffer) {
    return parseZipCsv(raw);
  }
  return raw;
};

// ---------------------------------------------------------------------------
// Chaos Engineering extractors
// ---------------------------------------------------------------------------

/**
 * Extract chaos paginated list response: { data: [...], pagination: { totalItems } }
 * Used by chaos experiments and templates.
 */
export const chaosPageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[]; pagination?: { totalItems?: number } };
  return {
    items: r.data ?? [],
    total: r.pagination?.totalItems ?? (Array.isArray(r.data) ? r.data.length : 0),
  };
};

/**
 * Extract chaos risk-scan heatmap response:
 * { summary, riskRules, rows, pagination: { totalItems } }
 *
 * Unlike most chaos list endpoints (which use `data`), heatmap returns
 * service rows under `rows` plus column metadata in `riskRules`. Preserve
 * the full matrix shape so callers can render the heatmap.
 */
export const chaosHeatmapExtract = (
  raw: unknown,
): {
  summary?: unknown;
  riskRules?: unknown[];
  items: unknown[];
  total: number;
} => {
  const r = raw as {
    summary?: unknown;
    riskRules?: unknown[];
    rows?: unknown[];
    pagination?: { totalItems?: number };
  };
  const items = Array.isArray(r.rows) ? r.rows : [];
  return {
    summary: r.summary,
    riskRules: Array.isArray(r.riskRules) ? r.riskRules : [],
    items,
    total: r.pagination?.totalItems ?? items.length,
  };
};

/**
 * Extract chaos scanned-risk get response: { scannedRisk: ScannedRisk }.
 *
 * Unlike sibling chaos_risk_rule.get and chaos_risk_scan.get (which return the
 * entity at the root), the v3 scanned-risks get handler wraps the entity in a
 * `scannedRisk` envelope. Unwrap so the tool contract matches every other
 * *.get op in the registry and identifier-field resolution / deep links work.
 */
export const chaosScannedRiskGetExtract = (raw: unknown): unknown => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const r = raw as { scannedRisk?: unknown };
    if (r.scannedRisk && typeof r.scannedRisk === "object") {
      return r.scannedRisk;
    }
  }
  return raw;
};

/**
 * Chaos v2 experiment list items expose their id as `experimentID` (capital ID),
 * but the deep-link resolver and the get-op path param use `experimentId`. Mirror
 * the value so per-item `openInHarness` links use the UUID instead of falling back
 * to the experiment name. Wraps chaosPageExtract; all other fields are preserved.
 */
export const chaosExperimentListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const page = chaosPageExtract(raw);
  const items = page.items.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.experimentID === "string" && rec.experimentId === undefined) {
        return { ...rec, experimentId: rec.experimentID };
      }
    }
    return item;
  });
  return { items, total: page.total };
};

/**
 * The create-action handler echoes back the request `actions.Action` (clean,
 * no backend envelope). Project a stable, documented shape so no raw
 * passthrough crosses the tool boundary and future server-added fields stay
 * out of the public contract.
 */
export const chaosActionExtract = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const a = raw as Record<string, unknown>;
  return {
    identity: a.identity,
    name: a.name,
    description: a.description,
    tags: a.tags,
    type: a.type,
    infrastructureType: a.infrastructureType,
    hubRef: a.hubRef,
    actionsTemplateRef: a.actionsTemplateRef,
    actionProperties: a.actionProperties,
    runProperties: a.runProperties,
    variables: a.variables,
    inputs: a.inputs,
  };
};

/**
 * Input-set list items belong to a single parent experiment (the required
 * experiment_id filter), but don't carry it in the row. Inject experimentId from
 * the request input so each item's deep link resolves to the parent experiment's
 * inputsets page instead of the per-item resolver clobbering it with the row's name.
 */
export const chaosInputSetListExtract = (
  raw: unknown,
  input?: Record<string, unknown>,
): { items: unknown[]; total: number } => {
  const page = chaosPageExtract(raw);
  const experimentId = input?.experiment_id;
  if (typeof experimentId !== "string" || experimentId === "") return page;
  const items = page.items.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (rec.experimentId === undefined) return { ...rec, experimentId };
    }
    return item;
  });
  return { items, total: page.total };
};

/**
 * Trigger list items do not carry the parent pipeline id in the row, but deep links
 * need {pipeline_id}. Inject from item.pipelineIdentifier or the required list filter
 * so the shared resolver does not fall back to item.identifier (the trigger id).
 */
export const triggerListExtract = (
  raw: unknown,
  input?: Record<string, unknown>,
): { items: unknown[]; total: number } => {
  const page = pageExtract(raw);
  const fromInput = input?.pipeline_id;
  const inputPipelineId = typeof fromInput === "string" && fromInput !== "" ? fromInput : undefined;
  const items = page.items.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (rec.pipeline_id !== undefined && typeof rec.pipeline_id !== "object") {
        return item;
      }
      const fromItem =
        typeof rec.pipelineIdentifier === "string" && rec.pipelineIdentifier !== ""
          ? rec.pipelineIdentifier
          : inputPipelineId;
      if (fromItem !== undefined) {
        return { ...rec, pipeline_id: fromItem };
      }
    }
    return item;
  });
  return { items, total: page.total };
};

/**
 * Normalize chaos experiment variables response (RunTimeInputs shape):
 * { experiment: [...] | null, tasks: { taskName: [...] } | null }
 * → { items: [{ task, variables }], total }
 * Groups variables by task name. Handles null/undefined gracefully.
 */
export const chaosRunTimeInputsExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const envelope = raw as { data?: { experiment?: unknown[] | null; tasks?: Record<string, unknown[]> | null }; experiment?: unknown[] | null; tasks?: Record<string, unknown[]> | null } | null | undefined;
  if (!envelope) return { items: [], total: 0 };
  const nested = envelope.data;
  const r = nested && typeof nested === "object" && !Array.isArray(nested) && (nested.experiment !== undefined || nested.tasks !== undefined)
    ? nested
    : envelope;
  const items: unknown[] = [];
  const expVars = r.experiment;
  if (Array.isArray(expVars) && expVars.length > 0) {
    items.push({ task: "experiment", variables: expVars });
  }
  const tasks = r.tasks;
  if (tasks && typeof tasks === "object") {
    for (const [taskName, vars] of Object.entries(tasks)) {
      if (Array.isArray(vars) && vars.length > 0) {
        items.push({ task: taskName, variables: vars });
      }
    }
  }
  return { items, total: items.length };
};

/**
 * Extract chaos application-map (a.k.a. network map) list response:
 * { data: [...], page: { index, limit, totalPages, totalItems } }
 *
 * Note: the JSON key is "page" (not "pagination" like other chaos
 * resources), per ListTargetNetworkMapResponse in hce-saas
 * pkg/networkmap/types.go. We don't widen chaosPageExtract because
 * "page" also means a query param, and silently accepting both shapes
 * could mask bugs in unrelated endpoints.
 */
export const chaosAppMapPageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[]; page?: { totalItems?: number } };
  return {
    items: r.data ?? [],
    total: r.page?.totalItems ?? (Array.isArray(r.data) ? r.data.length : 0),
  };
};

/**
 * Extract chaos probe list response: { totalNoOfProbes, data: [...] }
 */
export const chaosProbeListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[]; totalNoOfProbes?: number };
  return {
    items: r.data ?? [],
    total: r.totalNoOfProbes ?? (Array.isArray(r.data) ? r.data.length : 0),
  };
};

const APM_QUERY_KEEP = ["id", "name", "kind", "unit", "applicationName", "resultField", "expression"] as const;

function compactApmQuery(query: unknown): Record<string, unknown> {
  if (!isRecord(query)) return {};
  const out: Record<string, unknown> = {};
  for (const key of APM_QUERY_KEEP) {
    const value = query[key];
    if (value != null && value !== "") out[key] = value;
  }
  return out;
}

function compactApmConnector(connector: unknown): unknown {
  if (!isRecord(connector)) return connector;
  const out: Record<string, unknown> = {};
  for (const key of ["ref", "name", "type", "probeType", "url"] as const) {
    if (connector[key] != null && connector[key] !== "") out[key] = connector[key];
  }
  return out;
}

/**
 * Slim APM probe recommendations: keep the fields the agent shows and sends
 * back on create_apm. Drops nested apmProbe fragments and label catalogues.
 */
export function chaosApmRecommendationsExtract(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const results = Array.isArray(raw.results)
    ? raw.results.map((item) => {
        if (!isRecord(item)) return item;
        const recs = Array.isArray(item.recommendations)
          ? item.recommendations.map((rec) => {
              if (!isRecord(rec)) return rec;
              const query = compactApmQuery(rec.query);
              return {
                rank: rec.rank,
                expression: rec.expression,
                ...(rec.aggregation ? { aggregation: rec.aggregation } : {}),
                ...(rec.resultField ? { resultField: rec.resultField } : {}),
                ...(rec.direction ? { direction: rec.direction } : {}),
                ...(rec.score != null ? { score: rec.score } : {}),
                ...(rec.reason ? { reason: rec.reason } : {}),
                ...(rec.source ? { source: rec.source } : {}),
                ...(Object.keys(query).length > 0 ? { query } : {}),
              };
            })
          : [];
        return {
          index: item.index,
          ...(item.connectorRef ? { connectorRef: item.connectorRef } : {}),
          ...(item.gcp != null ? { gcp: item.gcp } : {}),
          status: item.status,
          ...(item.error ? { error: item.error } : {}),
          ...(item.connector != null ? { connector: compactApmConnector(item.connector) } : {}),
          ...(item.probeType ? { probeType: item.probeType } : {}),
          ...(item.totalQueries != null ? { totalQueries: item.totalQueries } : {}),
          ...(item.rankedQueries != null ? { rankedQueries: item.rankedQueries } : {}),
          recommendations: recs,
        };
      })
    : [];
  return {
    prompt: raw.prompt,
    succeeded: raw.succeeded,
    failed: raw.failed,
    results,
  };
}

/**
 * Pages the bounded catalogue returned by the provider.
 */
export function chaosApmQueriesExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  if (!isRecord(raw)) return raw;
  const body = coerceRecord(input?.body) ?? input ?? {};
  const { limit, offset } = apmQueryPage(body);
  const results = Array.isArray(raw.results)
    ? raw.results.map((item) => {
        if (!isRecord(item)) return item;
        const all = Array.isArray(item.queries) ? item.queries : [];
        const queries = all.slice(offset, offset + limit).map(compactApmQuery);
        const truncated = offset + queries.length < all.length;
        return {
          index: item.index,
          ...(item.connectorRef ? { connectorRef: item.connectorRef } : {}),
          status: item.status,
          ...(item.error ? { error: item.error } : {}),
          ...(item.connector != null ? { connector: compactApmConnector(item.connector) } : {}),
          ...(item.probeType ? { probeType: item.probeType } : {}),
          totalQueries: all.length,
          offset,
          shown: queries.length,
          truncated,
          ...(truncated ? { nextOffset: offset + queries.length } : {}),
          queries,
        };
      })
    : [];
  return {
    succeeded: raw.succeeded,
    failed: raw.failed,
    results,
  };
}

export function chaosApmComparatorExtract(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  return {
    ...pickPresent(raw, [
      "probeId", "source", "direction", "directionSource", "lookback",
      "reasoning", "baselineFailRatio", "fallback", "rule", "note",
    ]),
    ...(isRecord(raw.comparator) && { comparator: pickPresent(raw.comparator, ["type", "criteria", "value"]) }),
    ...(isRecord(raw.stats) && { stats: pickPresent(raw.stats, ["count", "min", "max", "mean", "stdDev", "p1", "p50", "p99"]) }),
    ...(isRecord(raw.baseline) && { baseline: pickPresent(raw.baseline, ["typical", "envelope", "typicalStat", "envelopeStat"]) }),
  };
}

/** Keep only creation outcomes and identifiers needed for follow-up calls. */
export function chaosApmCreateExtract(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const results = Array.isArray(raw.results)
    ? raw.results.map((item) => {
        if (!isRecord(item)) return item;
        const outcome = asRecord(item.probe);
        const saved = asRecord(outcome?.probe);
        const requested = asRecord(asRecord(outcome?.probeRequest)?.probeProperties);
        const comparator = asRecord(asRecord(saved?.apmProperties)?.comparator)
          ?? asRecord(asRecord(requested?.apmProbe)?.comparator);
        const suggestion = asRecord(outcome?.comparatorSuggestion);
        return {
          ...pickPresent(item, ["index", "status", "error"]),
          ...(saved && pickPresent(saved, ["probeId", "name", "revisionId"])),
          ...(comparator && { comparator: pickPresent(comparator, ["type", "criteria", "value"]) }),
          ...(suggestion && { comparatorSuggestion: chaosApmComparatorExtract(suggestion) }),
        };
      })
    : [];
  return {
    created: raw.created,
    failed: raw.failed,
    results,
  };
}

/**
 * Extract chaos infrastructure list response: { totalNoOfInfras, infras: [...] }
 */
export const chaosInfraListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { infras?: unknown[]; totalNoOfInfras?: number };
  return {
    items: r.infras ?? [],
    total: r.totalNoOfInfras ?? (Array.isArray(r.infras) ? r.infras.length : 0),
  };
};

/**
 * Extract chaos K8s infrastructure list response:
 * { infras: [...], totalNoOfInfrastructures, pagination }
 */
export const chaosK8sInfraListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { infras?: unknown[]; totalNoOfInfrastructures?: number };
  return {
    items: r.infras ?? [],
    total: r.totalNoOfInfrastructures ?? (Array.isArray(r.infras) ? r.infras.length : 0),
  };
};

// Pick the tool-specific sub-object out of toolConfig; loadTestManager also
// accepts flat toolConfig at the root for forward-compat, so fall back to that.
const pickToolBlock = (
  toolType: unknown,
  toolConfig: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (!toolConfig) return undefined;
  const key = typeof toolType === "string" ? toolType.toLowerCase() : "";
  const nested = key
    ? (toolConfig[key] as Record<string, unknown> | undefined)
    : undefined;
  return nested ?? toolConfig;
};

const readTunable = (
  tc: Record<string, unknown> | undefined,
  name: string,
): unknown => {
  if (!tc) return undefined;
  const tunables = tc.tunables as Record<string, unknown> | undefined;
  return tunables?.[name];
};

const readScriptField = (
  tc: Record<string, unknown> | undefined,
  name: string,
): unknown => {
  if (!tc) return undefined;
  const script = tc.script as Record<string, unknown> | undefined;
  return script?.[name];
};

// K6 rpsLimit has two historical storage locations: tunables.rpsLimit (current
// authoring surface) and options.rpsLimit (legacy/UI-authored path — see
// loadTestManager k6.go LoadOptions.RPSLimit). Mirror the backend's own
// dispatch-time fallback precedence (loadtest_handlers.go) so read-side scalars
// stay truthful regardless of which shape a given record was persisted with.
const readK6RpsLimit = (tc: Record<string, unknown> | undefined): unknown => {
  const fromTunables = readTunable(tc, "rpsLimit");
  if (fromTunables != null && fromTunables !== 0) return fromTunables;
  const options = tc?.options as Record<string, unknown> | undefined;
  const fromOptions = options?.rpsLimit;
  if (fromOptions != null && fromOptions !== 0) return fromOptions;
  return undefined;
};

/**
 * Project a single load test (LoadTestResponse) to a stable shape.
 *
 * Since the variables migration, all tunables and custom env vars live under
 * toolConfig.<tool>.tunables / toolConfig.<tool>.variables (see LocustSpec /
 * K6Spec / JMeterSpec in loadTestManager/internal/domain). We pass toolConfig
 * through as-is for fidelity AND surface derived convenience scalars mirroring
 * the create-side LLM surface so round-trips are intuitive.
 *
 * Mirrors `identity` into `loadtestId` so the deep-link resolver fills
 * {loadtestId} instead of falling back to the name.
 */
export const chaosLoadTestExtract = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const t = raw as Record<string, unknown>;
  const toolConfig = t.toolConfig as Record<string, unknown> | undefined;
  const toolBlock = pickToolBlock(t.toolType, toolConfig);
  const variables = toolBlock?.variables as unknown[] | undefined;
  const envVars = toolBlock?.envVars as unknown[] | undefined;
  return {
    loadtestId: t.identity,
    uniqueId: t.uniqueId,
    parentUniqueId: t.parentUniqueId,
    identity: t.identity,
    name: t.name,
    description: t.description,
    tags: t.tags,
    serviceReferences: t.serviceReferences,
    environmentIdentifier: t.environmentIdentifier,
    infraIdentifier: t.infraIdentifier,
    infraType: t.infraType,
    targetType: t.targetType,
    managedInfra: Boolean(t.managedInfra),
    toolType: t.toolType,
    scriptSource: t.scriptSource,
    importType: t.importType,
    templateReference: t.templateReference,
    templateUpdateAvailable: t.templateUpdateAvailable,
    latestRevisionIdentifier: t.latestRevisionIdentifier,
    maxDurationSec: t.maxDurationSec,
    cleanupPolicy: t.cleanupPolicy,
    resources: t.resources,
    // Canonical tool config — passed through as-is for fidelity.
    toolConfig,
    variables,
    envVars,
    // Denormalised display strings the backend emits for table renders.
    targetUsersDisplay: t.targetUsers,
    durationSecondsDisplay: t.durationSeconds,
    // Derived convenience scalars (typed tunables under toolConfig.<tool>.tunables).
    target_url: readTunable(toolBlock, "targetUrl"),
    users: readTunable(toolBlock, "targetUsers"),
    duration_sec: readTunable(toolBlock, "durationSeconds"),
    ramp_up_sec: readTunable(toolBlock, "rampUpTimeSec"),
    worker_count: readTunable(toolBlock, "workerCount"),
    spawn_rate: readTunable(toolBlock, "spawnRate"),
    host_url: readTunable(toolBlock, "hostUrl"),
    iterations: readTunable(toolBlock, "iterations"),
    rps_limit: readK6RpsLimit(toolBlock),
    // Derived convenience scalars from toolConfig.<tool>.script (image mode).
    script_image: readScriptField(toolBlock, "image"),
    script_entrypoint: readScriptField(toolBlock, "entrypoint"),
    load_args: readScriptField(toolBlock, "loadArgs"),
    image_pull_secret: readScriptField(toolBlock, "imagePullSecret"),
    recentRuns: t.recentRuns,
    isSampleTest: t.isSampleTest,
    isApiGenerated: t.isApiGenerated,
    isAIUsed: t.isAIUsed,
    lastExecuted: t.lastExecuted,
    createdAt: t.createdAt,
    createdBy: t.createdBy,
    updatedAt: t.updatedAt,
    updatedBy: t.updatedBy,
    yaml: t.yaml,
  };
};

/**
 * Load test list response: { items, pagination: { totalItems } }.
 * Projects each item via chaosLoadTestExtract → { items, total }.
 */
export const chaosLoadTestListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: unknown[]; pagination?: { totalItems?: number } };
  const items = (r.items ?? []).map(chaosLoadTestExtract);
  return { items, total: r.pagination?.totalItems ?? items.length };
};

/**
 * HAR conversion response. The backend returns the script base64-encoded;
 * decode it so it can be passed straight to chaos_loadtest.create as `script`.
 */
export const chaosHarConvertExtract = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (typeof r.scriptContent !== "string") return raw;
  return {
    toolType: r.toolType,
    fileName: r.fileName,
    script: Buffer.from(r.scriptContent, "base64").toString("utf8"),
  };
};

/**
 * Load test run — passed through, with identity mirrored to run_id.
 * resolvedVariables can hold resolved secret values, so only the names are kept.
 */
export const chaosLoadTestRunExtract = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const t = raw as Record<string, unknown>;
  const run: Record<string, unknown> = { run_id: t.identity, ...t };
  const vars = t.resolvedVariables;
  if (vars && typeof vars === "object" && !Array.isArray(vars)) {
    run.resolvedVariables = Object.fromEntries(Object.keys(vars).map((k) => [k, "[REDACTED]"]));
  }
  return run;
};

/** Run status view for polling. See loadtest-live.ts. */
export const chaosLoadTestRunStatusExtract = (raw: unknown): unknown => buildRunStatus(raw);

/** Live metrics view for polling. See loadtest-live.ts. */
export const chaosLoadTestRunLiveMetricsExtract = (raw: unknown, input?: Record<string, unknown>): unknown =>
  buildLiveMetrics(raw, input ?? {});

/** Load test run list: { items, pagination: { totalItems } } → { items, total }. */
export const chaosLoadTestRunListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: unknown[]; pagination?: { totalItems?: number } };
  const items = (r.items ?? []).map(chaosLoadTestRunExtract);
  return { items, total: r.pagination?.totalItems ?? items.length };
};

/**
 * Chaos Service (v3) list response: { data: [...], correlationID, pagination: { index, limit, totalPages, totalItems } }.
 * Distinct from chaos_loadtest's { items, pagination } envelope — the v3 chaos-services API
 * wraps the array under `data` per shared PaginationResponse contract.
 */
export const chaosServiceListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { data?: unknown[]; pagination?: { totalItems?: number } };
  const items = r.data ?? [];
  return { items, total: r.pagination?.totalItems ?? items.length };
};

/**
 * Extract chaos hub list response: { items: [...], pagination: { totalItems } }
 */
export const chaosHubListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: unknown[]; pagination?: { totalItems?: number } };
  return {
    items: r.items ?? [],
    total: r.pagination?.totalItems ?? (Array.isArray(r.items) ? r.items.length : 0),
  };
};

/** v3 list-metadata envelope: { items, pagination.totalItems }. Same shape as hub list. */
export const chaosMetadataListExtract = chaosHubListExtract;

/** Dashboard list keeps counts. The sidebar is not inside data. */
export const chaosDashboardListExtract = (
  raw: unknown,
): { items: unknown[]; total: number; counts?: unknown } => {
  const r = raw as { data?: unknown[]; pagination?: { totalItems?: number }; counts?: unknown };
  const items = r.data ?? [];
  return {
    items,
    total: r.pagination?.totalItems ?? items.length,
    ...(r.counts !== undefined ? { counts: r.counts } : {}),
  };
};

/** ChaosGuard rows are under conditions or rules, not data. */
function chaosGuardListExtract(key: "conditions" | "rules") {
  return (raw: unknown): { items: unknown[]; total: number } => {
    const r = raw as { pagination?: { totalItems?: number } } & Record<string, unknown>;
    const items = Array.isArray(r[key]) ? (r[key] as unknown[]) : [];
    return { items, total: r.pagination?.totalItems ?? items.length };
  };
}

/** Onboarding list is { data, page.totalItems }, not pagination. */
export const chaosOnboardingListExtract = chaosAppMapPageExtract;

/** Pipeline onboarding list is pipelineOnboardings, not data. */
export const chaosPipelineOnboardingListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const items = (raw as { pipelineOnboardings?: unknown[] })?.pipelineOnboardings ?? [];
  return { items, total: items.length };
};

export const chaosGuardConditionListExtract = chaosGuardListExtract("conditions");
export const chaosGuardRuleListExtract = chaosGuardListExtract("rules");

/** Extract chaos DR test list response: { items: [...], pagination: { totalItems } } */
export const chaosDRTestListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: unknown[]; pagination?: { totalItems?: number } };
  const items = r.items ?? [];
  return { items, total: r.pagination?.totalItems ?? items.length };
};

// ---------------------------------------------------------------------------
// Service Discovery extractors
// ---------------------------------------------------------------------------

/**
 * Extract Service Discovery paginated list response — common envelope shape:
 *   { correlationID, page: { totalItems, ... }, items: [...] }
 * Used by namespaces, discoveredservices, workloads, connections, agents.
 *
 * Two server-side quirks are smoothed over here:
 *   1. When the request uses `all=true` or `limit=0`, the SD server returns
 *      `page: { all: true }` with no `totalItems` field — Go zero-values it
 *      to 0. We compensate with `Math.max(reportedTotal, items.length)` so
 *      `total` always reflects what was actually returned.
 *   2. When `items` is empty, we attach a `_hint` covering the four most
 *      common failure modes (wrong agent_identity, no sync yet, case-
 *      sensitive exact `name` match, K8s-only `namespace` filter) so the
 *      LLM can guide the user without an extra round trip.
 */
export const sdPageExtract = (raw: unknown): { items: unknown[]; total: number; _hint?: string } => {
  const r = raw as { items?: unknown[]; page?: { totalItems?: number } };
  const items = r.items ?? [];
  const reported = r.page?.totalItems ?? 0;
  const total = Math.max(reported, items.length);
  if (items.length === 0) {
    return {
      items,
      total,
      _hint:
        "Empty result. Common causes: " +
        "(1) agent_identity is not a Service Discovery agent — a chaos infrastructure ID (chaos_k8s_infrastructure) is NOT an SD agent ID, they are separate; verify against the SD UI URL. " +
        "(2) The agent has not completed a discovery sync yet (new agents take a few minutes to populate). " +
        "(3) For discovered_namespace, the `name` filter is EXACT case-sensitive equality — for partial/case-insensitive matches, list with `all: true` and filter client-side. " +
        "(4) For discovered_service, the `namespace` filter only matches Kubernetes-typed records (Lambda/EC2/VM/process records won't match).",
    };
  }
  return { items, total };
};

/**
 * Extract Service Discovery v2 list response (custom services):
 *   { items: [...], pagination: { total, pageSize, pageCount, pageNumber }, correlationID }
 * v2 reports pagination.total, not the v1 page.totalItems envelope.
 */
export const sdV2PageExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = raw as { items?: unknown[]; pagination?: { total?: number } };
  const items = r.items ?? [];
  return { items, total: r.pagination?.total ?? items.length };
};

function sdCursor(raw: unknown, name: string): string | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const value = (raw as Record<string, unknown>)[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function sdCursorHint(param: string, cursor: string | undefined): string | undefined {
  return cursor ? `More edges match. Call this action again with ${param} set to ${cursor}.` : undefined;
}

/**
 * Extract a service-discovery traffic edge list. Same shape as sdV2PageExtract,
 * plus nextCursor when the server has another page.
 */
export const sdTrafficListExtract = (
  raw: unknown,
): { items: unknown[]; total: number; nextCursor?: string; _hint?: string } => {
  const page = sdV2PageExtract(raw);
  const nextCursor = sdCursor(raw, "nextCursor");
  const hint = sdCursorHint("cursor", nextCursor);
  return { ...page, ...(nextCursor ? { nextCursor } : {}), ...(hint ? { _hint: hint } : {}) };
};

/**
 * Extract the SD v2 service-connection graph:
 *   { source: "traffic" | "connection", items: [...], correlationID }
 * `source` is kept because it tells the caller whether the rows carry traffic counters.
 */
export const sdServiceConnectionsExtract = (
  raw: unknown,
): { source?: string; items: unknown[]; total: number; nextCursor?: string; _hint?: string } => {
  const r = raw as { source?: string; items?: unknown[] };
  const items = r.items ?? [];
  const nextCursor = sdCursor(raw, "nextCursor");
  if (items.length === 0 && !nextCursor) {
    return {
      source: r.source,
      items,
      total: 0,
      _hint:
        "Empty result. Check agent_identity and environment_id against discovered_agent, and that the agent has " +
        "completed a discovery sync. Connections are only recorded between services the agent can see traffic for.",
    };
  }
  const hint = sdCursorHint("cursor", nextCursor);
  return {
    source: r.source,
    items,
    total: items.length,
    ...(nextCursor ? { nextCursor } : {}),
    ...(hint ? { _hint: hint } : {}),
  };
};

/**
 * Extract SD v2 discovered-service dependencies:
 *   { upstream: [...], downstream: [...], correlationID }
 * Flattens both lists into `items`, tagging each edge with `direction`, so list compaction and search apply.
 */
export const sdServiceDependenciesExtract = (
  raw: unknown,
  input?: Record<string, unknown>,
): {
  items: Array<Record<string, unknown>>;
  total: number;
  upstream: number;
  downstream: number;
  nextUpstreamCursor?: string;
  nextDownstreamCursor?: string;
  _hint?: string;
} => {
  const r = raw as { upstream?: Array<Record<string, unknown>>; downstream?: Array<Record<string, unknown>> };
  const upstream = (r.upstream ?? []).map(edge => ({ ...edge, direction: "upstream" }));
  const downstream = (r.downstream ?? []).map(edge => ({ ...edge, direction: "downstream" }));
  const items = [...upstream, ...downstream];
  const nextUpstreamCursor = sdCursor(raw, "nextUpstreamCursor");
  const nextDownstreamCursor = sdCursor(raw, "nextDownstreamCursor");
  let hint: string | undefined;
  if (nextUpstreamCursor && nextDownstreamCursor) {
    hint = [sdCursorHint("upstream_cursor", nextUpstreamCursor), sdCursorHint("downstream_cursor", nextDownstreamCursor)]
      .filter((line): line is string => line !== undefined)
      .join(" ");
  } else if (nextUpstreamCursor) {
    const status = input?.direction === "upstream" ? "downstream was not queried" : "downstream is complete";
    hint = `More upstream edges match; ${status}. Call this action again with direction set to upstream and upstream_cursor set to ${nextUpstreamCursor}.`;
  } else if (nextDownstreamCursor) {
    const status = input?.direction === "downstream" ? "upstream was not queried" : "upstream is complete";
    hint = `More downstream edges match; ${status}. Call this action again with direction set to downstream and downstream_cursor set to ${nextDownstreamCursor}.`;
  }
  return {
    items,
    total: items.length,
    upstream: upstream.length,
    downstream: downstream.length,
    ...(nextUpstreamCursor ? { nextUpstreamCursor } : {}),
    ...(nextDownstreamCursor ? { nextDownstreamCursor } : {}),
    ...(hint ? { _hint: hint } : {}),
  };
};

// ---------------------------------------------------------------------------
// Feature Management Enterprise (FME) extractors
// ---------------------------------------------------------------------------

/**
 * Flattens `trafficType.id` → `trafficTypeId` at the top level of an FME item.
 * Enables deep link templates to reference `trafficTypeId` directly.
 */
export function flattenTrafficType(item: Record<string, unknown>): void {
  const tt = item.trafficType;
  if (tt && typeof tt === "object" && !Array.isArray(tt)) {
    const ttRecord = tt as Record<string, unknown>;
    if (ttRecord.id !== undefined && item.trafficTypeId === undefined) {
      item.trafficTypeId = ttRecord.id;
    }
  }
}

function resolveFmeCollectionTotal(record: Record<string, unknown>, itemCount: number): number {
  if (typeof record.total === "number" && Number.isFinite(record.total) && record.total >= 0) {
    return record.total;
  }
  if (typeof record.totalCount === "number" && Number.isFinite(record.totalCount) && record.totalCount >= 0) {
    return record.totalCount;
  }
  return itemCount;
}

/**
 * Public v4 paginated lists (`EnvironmentListResponse`, `TrafficTypeListResponse` / `RolloutStatusListResponse`):
 * `{ data, limit, offset, totalCount }`. Promote `data`→`items` and `totalCount`→`total`, and drop the rest of
 * the raw envelope (`data`/`limit`/`offset`/`totalCount`) — otherwise it survives on the result alongside `items`
 * and crosses the tool boundary uncompacted (harness_list's compact pass only touches `items`).
 */
export const fmeV4PaginatedListExtract = (raw: unknown): unknown => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.data)) return raw;
  const total = resolveFmeCollectionTotal(r, r.data.length);
  return { items: r.data, total };
};

/**
 * FME experiment metric-results (`{ data, calculatedAt }`) — not a normal pagination page, no
 * `totalCount`. Promote `data`→`items`, drop `data` itself, and keep `calculatedAt` alongside.
 */
export const fmeExperimentResultExtract = (raw: unknown): unknown => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.data)) return raw;
  return { items: r.data, total: r.data.length, calculatedAt: r.calculatedAt ?? null };
};

/**
 * FME raw impressions/events (`{ data, limit, hasMore, startAt, endAt }`) — not paginated, no
 * `totalCount`. Promote `data`→`items` and keep `hasMore` plus the effective window, which tell the
 * caller whether to narrow the window or add filters.
 */
export const fmeRawDataListExtract = (raw: unknown): unknown => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.data)) return raw;
  return {
    items: r.data,
    total: r.data.length,
    hasMore: r.hasMore ?? false,
    limit: r.limit,
    startAt: r.startAt,
    endAt: r.endAt,
  };
};

/**
 * Single-experiment GET (`GET /fme/api/v4/experiments/{id}`): the response is the experiment
 * definition plus a `summary` object. Return only `{sampleCounts, calculatedAt}` so the
 * `fme_experiment_result` `summary` action keeps its response contract. A never-calculated
 * experiment still carries a summary (zero counts, `calculatedAt: null`); a response without one
 * is a contract violation, so fail loudly instead of returning the experiment definition.
 */
export const fmeExperimentSummaryExtract = (raw: unknown): unknown => {
  const summary =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).summary
      : undefined;
  if (
    summary === null ||
    typeof summary !== "object" ||
    Array.isArray(summary) ||
    !Array.isArray((summary as Record<string, unknown>).sampleCounts)
  ) {
    throw new Error(
      "Experiment response did not include a summary with sampleCounts. The Harness FME backend may not return " +
        "summary on GET /fme/api/v4/experiments/{id} yet.",
    );
  }
  const s = summary as Record<string, unknown>;
  return { sampleCounts: s.sampleCounts, calculatedAt: s.calculatedAt ?? null };
};

/**
 * Public v4 mutation envelopes (`ExperimentResponse`, `ExperimentSettingsResponse`, and other
 * `{ entity, governance }` shapes): flatten `entity`'s fields to the top level and keep
 * `governance` alongside them, so callers get the resource directly instead of having to reach
 * into `.entity` — mirrors how `fmeV4PaginatedListExtract` promotes `data`→`items`.
 */
export const fmeV4EntityExtract = (raw: unknown): unknown => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (r.entity === null || typeof r.entity !== "object" || Array.isArray(r.entity)) return raw;
  return { ...(r.entity as Record<string, unknown>), governance: r.governance };
};

/** Extract FME feature flag list — passthrough with trafficType.id flattened on each item. */
export const fmeListExtract = (raw: unknown): unknown => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    if (Array.isArray(r.data)) {
      const items = r.data.map((entry) => {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const copy = { ...(entry as Record<string, unknown>) };
          flattenTrafficType(copy);
          return copy;
        }
        return entry;
      });
      return { items, total: resolveFmeCollectionTotal(r, items.length) };
    }
    const objects = r.objects;
    if (Array.isArray(objects)) {
      for (const item of objects) {
        if (item && typeof item === "object") {
          flattenTrafficType(item as Record<string, unknown>);
        }
      }
    }
  }
  return raw;
};

/** Extract FME feature flag single item — passthrough with trafficType.id flattened. */
export const fmeGetExtract = (raw: unknown): unknown => {
  if (raw && typeof raw === "object") {
    flattenTrafficType(raw as Record<string, unknown>);
  }
  return raw;
};

// ── Harness Code — file content ───────────────────────────────────────────

function fileContentHints(content: Record<string, unknown>, hasText: boolean): string[] {
  const hints: string[] = [];

  const lfsObjectId = typeof content.lfs_object_id === "string" ? content.lfs_object_id : undefined;
  if (lfsObjectId) {
    hints.push(
      `This file is stored via Git LFS — the returned content is the LFS pointer (lfs_object_id: ${lfsObjectId}), not the actual file body. Clone the repo with LFS support enabled to fetch the real content.`,
    );
  }

  if (!hasText) {
    hints.push(
      "content.text was omitted: the decoded bytes are not valid UTF-8 (likely a binary file), or the server's base64 payload was malformed. Use content.data (base64) for the raw bytes.",
    );
  }

  const size = typeof content.size === "number" ? content.size : undefined;
  const dataSize = typeof content.data_size === "number" ? content.data_size : undefined;
  if (size !== undefined && dataSize !== undefined && dataSize < size) {
    hints.push(
      `Content was truncated by the server (${size} byte file, only ${dataSize} bytes returned — the /content endpoint caps at 10 MB). Clone the repo or use a range-limited approach to read the full file.`,
    );
  }

  return hints;
}

/**
 * Harness Code's `/content/{path}` endpoint always base64-encodes file
 * content (`content.encoding === "base64"`). Add a decoded `content.text`
 * field so callers get readable text without decoding client-side, dropping
 * `content.data` once decoded so agents aren't paying to carry both copies
 * of the same bytes — and flipping `content.encoding` to `"utf8"` so it
 * still accurately describes what's on the object. Binary files that don't
 * decode to clean UTF-8 keep `content.data`/`encoding: "base64"` and get a
 * `_hint` instead of a silently-omitted `text`.
 *
 * Also flags truncation (the endpoint caps content at 10 MB and silently
 * returns a partial blob rather than erroring) and Git LFS pointers (the
 * decoded "file" is actually the LFS pointer document, not the real bytes).
 */
export const fileContentGetExtract = (raw: unknown): unknown => {
  if (!isRecord(raw)) return raw;
  const content = raw.content;
  if (!isRecord(content) || content.encoding !== "base64" || typeof content.data !== "string") {
    return raw;
  }

  const decodedText = decodeBase64ToUtf8(content.data);
  const decodedContent: Record<string, unknown> = { ...content };
  const hasText = decodedText !== undefined;
  if (hasText) {
    decodedContent.text = decodedText;
    decodedContent.encoding = "utf8";
    delete decodedContent.data;
  }

  const size = typeof content.size === "number" ? content.size : undefined;
  const dataSize = typeof content.data_size === "number" ? content.data_size : undefined;
  if (size !== undefined && dataSize !== undefined && dataSize < size) {
    decodedContent._truncated = true;
  }

  const hints = fileContentHints(content, hasText);
  if (hints.length > 0) {
    decodedContent._hint = hints.join(" ");
  }

  return { ...raw, content: decodedContent };
};

/**
 * Code's `GET /repos/{repo}/paths` has no page or limit — it returns the whole
 * tree. harness_list still advertises `size` 1–100 (default 20). Slice here so
 * that bound is the response the agent sees. `total` stays the filtered count
 * so a later page can be requested. The raw `files` / `directories` arrays are
 * not copied onto the result; they duplicate `items` and would ignore `size`.
 */
const FILE_CONTENT_LIST_DEFAULT_SIZE = 20;
const FILE_CONTENT_LIST_MAX_SIZE = 100;

function fileContentListWindow(input?: Record<string, unknown>): { page: number; size: number } {
  const requestedSize = input?.size;
  if (
    requestedSize !== undefined &&
    (typeof requestedSize !== "number" || !Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > FILE_CONTENT_LIST_MAX_SIZE)
  ) {
    throw new Error(
      `file_content list size must be an integer from 1 to ${FILE_CONTENT_LIST_MAX_SIZE}. Received ${JSON.stringify(requestedSize)}.`,
    );
  }
  const requestedPage = input?.page;
  if (
    requestedPage !== undefined &&
    (typeof requestedPage !== "number" || !Number.isInteger(requestedPage) || requestedPage < 0)
  ) {
    throw new Error(
      `file_content list page must be an integer >= 0. Received ${JSON.stringify(requestedPage)}.`,
    );
  }
  return {
    page: requestedPage === undefined ? 0 : requestedPage,
    size: requestedSize === undefined ? FILE_CONTENT_LIST_DEFAULT_SIZE : requestedSize,
  };
}

/** Directory prefix: `src` matches `src` and `src/index.ts`, not `src-old`. */
function fileContentPathPrefix(input?: Record<string, unknown>): string {
  const raw = input?.path;
  if (typeof raw !== "string") return "";
  const normalized = raw.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return normalized === "." ? "" : normalized;
}

function fileContentPathMatches(path: string, prefix: string, term: string): boolean {
  if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) return false;
  if (term && !path.toLowerCase().includes(term)) return false;
  return true;
}

function fileContentListNextHint(
  input: Record<string, unknown> | undefined,
  page: number,
  size: number,
): string {
  const params: Record<string, unknown> = {};
  if (typeof input?.repo_id === "string" && input.repo_id) params.repo_id = input.repo_id;
  const filters: Record<string, unknown> = {};
  if (typeof input?.git_ref === "string" && input.git_ref) filters.git_ref = input.git_ref;
  const prefix = fileContentPathPrefix(input);
  if (prefix) filters.path = prefix;
  if (input?.include_directories === true || input?.include_directories === "true") {
    filters.include_directories = true;
  }
  const search = typeof input?.search_term === "string" ? input.search_term.trim() : "";
  const searchArg = search ? ` search_term=${JSON.stringify(search)}` : "";
  const scopeArg = (name: string, value: unknown) =>
    typeof value === "string" && value ? ` ${name}=${JSON.stringify(value)}` : "";
  const scopeArgs =
    scopeArg("resource_scope", input?.resource_scope) +
    scopeArg("org_id", input?.org_id) +
    scopeArg("project_id", input?.project_id);
  return (
    `More paths remain. Next page: harness_list resource_type="file_content"${scopeArgs} page=${page + 1} size=${size}` +
    `${searchArg} params=${JSON.stringify(params)} filters=${JSON.stringify(filters)}. ` +
    "Keep size, search_term, filters, resource_scope, org_id, and project_id unchanged."
  );
}

/**
 * File-path listings return `{ files, directories }`. Normalize to
 * `{ items: [{ path, filePath, type, git_ref? }], total, page, size }` so
 * harness_list compact/search work and deep-link `{filePath}` / `{git_ref}`
 * placeholders resolve. `page` and `size` are applied after `path` and
 * `search_term`.
 */
export function fileContentListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  if (!isRecord(raw)) return raw;
  const files = Array.isArray(raw.files)
    ? raw.files.filter((value): value is string => typeof value === "string")
    : [];
  const directories = Array.isArray(raw.directories)
    ? raw.directories.filter((value): value is string => typeof value === "string")
    : [];
  const gitRef = typeof input?.git_ref === "string" && input.git_ref ? input.git_ref : undefined;
  const prefix = fileContentPathPrefix(input);
  const term = typeof input?.search_term === "string" ? input.search_term.trim().toLowerCase() : "";
  const toItem = (path: string, type: "file" | "directory") => ({
    path,
    filePath: path,
    type,
    ...(gitRef ? { git_ref: gitRef } : {}),
  });
  const items = [
    ...files.map((path) => toItem(path, "file")),
    ...directories.map((path) => toItem(path, "directory")),
  ].filter((item) => fileContentPathMatches(item.path, prefix, term));
  const { page, size } = fileContentListWindow(input);
  const start = page * size;
  const pageItems = items.slice(start, start + size);
  const hasMore = start + pageItems.length < items.length;
  return {
    items: pageItems,
    total: items.length,
    page,
    size,
    ...(hasMore ? { _truncated: true, _nextPageHint: fileContentListNextHint(input, page, size) } : {}),
  };
}

// ── Release Management (RMG) ──────────────────────────────────────────────

const RMG_API_PREFIX = "/gateway/rmg/api";
export const RMG_DEFAULT_DAYS_BACK = 30;
export const RMG_MAX_DAYS_BACK = 365;
/** Days of look-ahead included in the window so scheduled releases stay visible. */
export const RMG_DAYS_FORWARD = 7;
const RMG_DAY_MS = 86_400_000;
export const RMG_DEFAULT_TASK_LIMIT = 50;
export const RMG_MAX_TASK_LIMIT = 100;

function rmgClampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function rmgAsRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** First key holding an array — RMG list payloads vary by gateway version. */
function rmgFirstArrayAt(
  source: Record<string, unknown>,
  keys: readonly string[],
): Array<Record<string, unknown>> | undefined {
  for (const key of keys) {
    const value = source[key];
    if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  }
  return undefined;
}

/**
 * Copy HARNESS_ORG / HARNESS_PROJECT into input when scopeOptional resources
 * omit explicit org_id/project_id (same pattern as release list preflight).
 */
export async function releaseFillScopeFromConfig({ input, registry }: PreflightContext): Promise<void> {
  if (!input.org_id && registry.orgId) input.org_id = registry.orgId;
  if (!input.project_id && registry.projectId) input.project_id = registry.projectId;
}

export async function releaseProcessListPreflight(ctx: PreflightContext): Promise<void> {
  await releaseFillScopeFromConfig(ctx);
  const processIdentifiers = rmgSplitCsvFilter(ctx.input.process_identifiers);
  if (processIdentifiers) ctx.input.process_identifiers = processIdentifiers;
}

/**
 * Resolve the effective scope and time window before the body/query are built.
 * The registry only merges HARNESS_ORG/HARNESS_PROJECT into `input` when the
 * caller passes `resource_scope`, but the body always needs them.
 */
export async function releaseListPreflight(ctx: PreflightContext): Promise<void> {
  await releaseFillScopeFromConfig(ctx);
  const { input } = ctx;

  const status = rmgSplitCsvFilter(input.status);
  if (status) input.status = status;
  const releaseGroupIds = rmgSplitCsvFilter(input.release_group_ids);
  if (releaseGroupIds) input.release_group_ids = releaseGroupIds;

  const timeRange = typeof input.time_range === "string" ? input.time_range.trim() : "";
  if (timeRange) input.time_range = timeRange;
  if (timeRange && timeRange !== "CUSTOM") {
    delete input.start_ts;
    delete input.end_ts;
    return;
  }

  if (timeRange === "CUSTOM") {
    if (
      input.start_ts == null || input.start_ts === "" ||
      input.end_ts == null || input.end_ts === ""
    ) {
      throw new Error("start_ts and end_ts are required when time_range is CUSTOM");
    }
    return;
  }

  const now = Date.now();
  const daysBack = rmgClampInt(input.days_back, 1, RMG_MAX_DAYS_BACK, RMG_DEFAULT_DAYS_BACK);
  if (input.start_ts === undefined || input.start_ts === "") {
    input.start_ts = now - daysBack * RMG_DAY_MS;
  }
  if (input.end_ts === undefined || input.end_ts === "") {
    input.end_ts = now + RMG_DAYS_FORWARD * RMG_DAY_MS;
  }
}

/** POST /api/release/list — scope travels in the body as `scopes`, not as query params. */
export function releaseListBody(input: Record<string, unknown>): Record<string, unknown> {
  const scope: Record<string, string> = {};
  if (typeof input.org_id === "string" && input.org_id) scope.orgIdentifier = input.org_id;
  if (typeof input.project_id === "string" && input.project_id) {
    scope.projectIdentifier = input.project_id;
  }
  return { scopes: Object.keys(scope).length > 0 ? [scope] : [] };
}

/** Normalize the list payload while preserving the server-reported total. */
export function releaseListExtract(raw: unknown): unknown {
  const root = rmgAsRecord(raw);
  const payload = Array.isArray(raw)
    ? { content: raw }
    : rmgFirstArrayAt(root, ["content", "releases", "items"])
      ? root
      : rmgAsRecord(root.data);

  const items = rmgFirstArrayAt(payload, ["content", "releases", "items"]) ?? [];
  const total = ["totalElements", "totalItems", "totalCount", "total"]
    .map((key) => payload[key])
    .find((value): value is number => typeof value === "number");

  return { items, total: total ?? items.length };
}

/** Flatten GET /api/release/{id} and retain the source plus metadata required for a full update. */
export function releaseGetExtract(raw: unknown): unknown {
  const r = raw as { releaseInfo?: Record<string, unknown>; yaml?: unknown };
  if (r.releaseInfo && typeof r.releaseInfo === "object") {
    const yaml = typeof r.yaml === "string" ? r.yaml : undefined;
    const releaseDocument = yaml === undefined ? {} : rmgAsRecord(YAML.parse(yaml));
    const duration = rmgAsRecord(releaseDocument.cadence).duration;
    return {
      release: r.releaseInfo,
      ...(yaml !== undefined ? { yaml } : {}),
      ...(r.releaseInfo.expectedStartTs !== undefined ? { startTs: r.releaseInfo.expectedStartTs } : {}),
      ...(typeof duration === "string" ? { duration } : {}),
      ...(r.releaseInfo.processIdentifier !== undefined ? { processIdentifier: r.releaseInfo.processIdentifier } : {}),
      ...(r.releaseInfo.processInputIdentifier !== undefined
        ? { processInputIdentifier: r.releaseInfo.processInputIdentifier }
        : {}),
    };
  }
  return raw;
}

function rmgSplitCsvFilter(value: unknown): string[] | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

export function normalizeReleasePhaseExecutionInput(input: Record<string, unknown>): void {
  const status = rmgSplitCsvFilter(input.status);
  if (status) input.status = status;
}

/** Normalize sort/status/type filters before query param mapping (GET list). */
export function normalizeReleaseActivityExecutionInput(input: Record<string, unknown>): void {
  const sortField =
    typeof input.sort_field === "string" && input.sort_field.length > 0
      ? input.sort_field
      : "start_ts";
  const sortDirection = input.sort_direction === "asc" ? "asc" : "desc";
  input.sort = [sortField, sortDirection];

  const statusParts = rmgSplitCsvFilter(input.status);
  if (statusParts) input.status = statusParts;

  const typeParts = rmgSplitCsvFilter(input.activity_type);
  if (typeParts) input.activity_type = typeParts;
}

export function normalizeReleaseTaskLimit(input: Record<string, unknown>): void {
  if (input.limit === undefined && input.size !== undefined) {
    input.limit = input.size;
  }
  input.limit = rmgClampInt(input.limit, 1, RMG_MAX_TASK_LIMIT, RMG_DEFAULT_TASK_LIMIT);
}

/** GET /api/release/{id}/tasks → standard list envelope with cursor pagination. */
export function releaseTaskListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = raw as {
    tasks?: unknown[];
    nextRequest?: { cursor?: string };
    last?: boolean;
  };
  const items = Array.isArray(r.tasks) ? r.tasks : [];
  const limit = rmgClampInt(input?.limit ?? input?.size, 1, RMG_MAX_TASK_LIMIT, RMG_DEFAULT_TASK_LIMIT);
  return {
    items,
    total: items.length,
    limit_applied: limit,
    status_filter: typeof input?.status === "string" && input.status ? input.status : "all",
    pagination: {
      cursor: typeof input?.cursor === "string" ? input.cursor : undefined,
      next_cursor: r.nextRequest?.cursor,
      last: r.last,
    },
  };
}

/** Pending RMG approval/task queues use content plus opaque forward/backward cursors. */
export function releasePendingActionListExtract(
  compactItem?: (item: Record<string, unknown>) => Record<string, unknown>,
) {
  return (raw: unknown, input?: Record<string, unknown>): unknown => {
    const r = rmgAsRecord(raw);
    const rawItems = Array.isArray(r.content) ? r.content : [];
    const items = compactItem
      ? rawItems.map((item) => isRecord(item) ? compactItem(item) : item)
      : rawItems;
    const hasMore = typeof r.hasMore === "boolean" ? r.hasMore : undefined;
    const cursor = typeof input?.next_cursor === "string" && input.next_cursor !== ""
      ? input.next_cursor
      : typeof input?.previous_cursor === "string" && input.previous_cursor !== "" ? input.previous_cursor : undefined;
    return {
      items,
      total: typeof r.currentSize === "number" ? r.currentSize : items.length,
      total_scope: "current_page",
      pagination: {
        cursor,
        next_cursor: hasMore === false || typeof r.nextCursor !== "string" ? undefined : r.nextCursor,
        previous_cursor: typeof r.prevCursor === "string" ? r.prevCursor : undefined,
        has_more: hasMore,
      },
    };
  };
}

/** RMG cursor lists whose backend payload uses a named collection plus nextRequest/last. */
export function rmgNextRequestListExtract(
  field: string,
  compactItem?: (item: Record<string, unknown>) => Record<string, unknown>,
) {
  return (raw: unknown, input?: Record<string, unknown>): unknown => {
    const r = rmgAsRecord(raw);
    const nextRequest = rmgAsRecord(r.nextRequest);
    const rawItems = Array.isArray(r[field]) ? r[field] : [];
    const items = compactItem
      ? rawItems.map((item) => item !== null && typeof item === "object" && !Array.isArray(item) ? compactItem(rmgAsRecord(item)) : item)
      : rawItems;
    const hasCursor = typeof input?.cursor === "string" && input.cursor.length > 0;
    const last = typeof r.last === "boolean" ? r.last : undefined;
    const cursor = typeof input?.cursor === "string" ? input.cursor : undefined;
    const nextCursor = last === true || typeof nextRequest.cursor !== "string" ? undefined : nextRequest.cursor;
    const unpaginated = last === undefined && cursor === undefined && nextCursor === undefined;
    return {
      items,
      total: unpaginated || (last === true && !hasCursor) ? items.length : undefined,
      ...(unpaginated ? {} : { pagination: { cursor, next_cursor: nextCursor, last } }),
    };
  };
}

/** GET /api/release/{id}/environments → standard list envelope with cursor pagination. */
export function releaseEnvironmentListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = rmgAsRecord(raw) as {
    environments?: unknown[];
    nextRequest?: { cursor?: string };
    last?: boolean;
  };
  const items = Array.isArray(r.environments) ? r.environments : [];
  return {
    items,
    total: items.length,
    total_scope: "current_page",
    _hint:
      "The API does not return a release-wide total; total is the current page's item count. " +
      "Use pagination.next_cursor until pagination.last is true to reach all environments.",
    pagination: {
      cursor: typeof input?.cursor === "string" ? input.cursor : undefined,
      next_cursor: r.nextRequest?.cursor,
      last: r.last,
    },
  };
}

/** GET /api/freeze/list → standard list envelope with cursor pagination. */
export function releaseFreezeListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = rmgAsRecord(raw);
  const nextRequest = rmgAsRecord(r.nextRequest);
  const items = Array.isArray(r.freezes) ? r.freezes : [];
  const hasCursor = typeof input?.cursor === "string" && input.cursor.length > 0;
  const last = typeof r.last === "boolean" ? r.last : undefined;
  return {
    items,
    total: last === true && !hasCursor ? items.length : undefined,
    pagination: {
      cursor: typeof input?.cursor === "string" ? input.cursor : undefined,
      next_cursor: last === true || typeof nextRequest.cursor !== "string" ? undefined : nextRequest.cursor,
      last,
    },
  };
}

/** Release/process activity pages and process-phase activity graph responses. */
export function releaseActivityExecutionListExtract(raw: unknown): unknown {
  const r = raw as {
    content?: unknown[];
    activities?: unknown[];
    process_execution_id?: string;
    phase_execution_id?: string;
    total_running_activities?: number;
    totalElements?: number;
    totalPages?: number;
    size?: number;
    number?: number;
    numberOfElements?: number;
    first?: boolean;
    last?: boolean;
  };
  const paginated = Array.isArray(r.content);
  const items = paginated ? r.content! : Array.isArray(r.activities) ? r.activities : [];
  return {
    items,
    total: typeof r.totalElements === "number" ? r.totalElements : items.length,
    ...(r.process_execution_id !== undefined ? { process_execution_id: r.process_execution_id } : {}),
    ...(r.phase_execution_id !== undefined ? { phase_execution_id: r.phase_execution_id } : {}),
    ...(typeof r.total_running_activities === "number"
      ? { total_running_activities: r.total_running_activities }
      : {}),
    ...(paginated
      ? {
          pagination: {
            page: r.number,
            size: r.size,
            total_pages: r.totalPages,
            total_elements: r.totalElements,
            number_of_elements: r.numberOfElements,
            first: r.first,
            last: r.last,
          },
        }
      : {}),
  };
}

/** Process execution history nests its Spring page under the outer content field. */
export function releaseProcessExecutionPageExtract(raw: unknown): unknown {
  const page = rmgAsRecord(rmgAsRecord(raw).content);
  const items = Array.isArray(page.content) ? page.content : [];
  return {
    items,
    total: typeof page.totalElements === "number" ? page.totalElements : items.length,
    pagination: {
      page: page.number,
      size: page.size,
      total_pages: page.totalPages,
      total_elements: page.totalElements,
      last: page.last,
    },
  };
}

/** Non-paginated phase activities returned by the orchestration graph endpoint. */
export function releaseExecutionActivityListExtract(raw: unknown): unknown {
  const r = rmgAsRecord(raw);
  const items = Array.isArray(r.activities)
    ? r.activities.map((item) => {
      if (!isRecord(item)) return item;
      const { yaml: _yaml, ...summary } = item;
      return summary;
    })
    : [];
  return {
    items,
    total: items.length,
    ...(r.release_id !== undefined ? { release_id: r.release_id } : {}),
    ...(r.process_execution_id !== undefined ? { process_execution_id: r.process_execution_id } : {}),
    ...(r.phase_execution_id !== undefined ? { phase_execution_id: r.phase_execution_id } : {}),
    ...(r.total_running_activities !== undefined ? { total_running_activities: r.total_running_activities } : {}),
  };
}

function requireReleaseAndPhase(input: Record<string, unknown>): { releaseId: string; phaseId: string } {
  const releaseId = input.release_id;
  const phaseId = input.phase_identifier;
  if (typeof releaseId !== "string" || !releaseId) {
    throw new Error("release_id is required");
  }
  if (typeof phaseId !== "string" || !phaseId) {
    throw new Error(
      "phase_identifier is required — pass via params on harness_get (from harness_list release_execution_phase)",
    );
  }
  return { releaseId, phaseId };
}

export function releaseExecutionPhaseOutputPath(input: Record<string, unknown>): string {
  const { releaseId, phaseId } = requireReleaseAndPhase(input);
  const enc = encodePathSegment;
  return `${RMG_API_PREFIX}/orchestration/execution/release/${enc(releaseId)}/phase/${enc(phaseId)}/output`;
}

export function releaseExecutionPhaseInputPath(input: Record<string, unknown>): string {
  const { releaseId, phaseId } = requireReleaseAndPhase(input);
  const enc = encodePathSegment;
  return `${RMG_API_PREFIX}/orchestration/execution/release/${enc(releaseId)}/phase/${enc(phaseId)}/input`;
}

export function releaseExecutionActivityOutputPath(input: Record<string, unknown>): string {
  const { releaseId, phaseId } = requireReleaseAndPhase(input);
  const activityId = input.activity_identifier;
  if (typeof activityId !== "string" || !activityId) {
    throw new Error(
      "activity_identifier is required — pass via params on harness_get (from harness_list release_execution_activity)",
    );
  }
  const enc = encodePathSegment;
  return `${RMG_API_PREFIX}/orchestration/execution/release/${enc(releaseId)}/phase/${enc(phaseId)}/activity/${enc(activityId)}/output`;
}

function releasePhaseIoGetExtract(
  raw: unknown,
  input: Record<string, unknown> | undefined,
  field: "inputs" | "outputs",
): unknown {
  const r = raw as { inputs?: unknown[]; outputs?: unknown[] };
  const items = Array.isArray(r[field]) ? r[field] : [];
  return {
    [field]: items,
    phase_identifier: input?.phase_identifier,
    [`total_${field}`]: items.length,
  };
}

export function releasePhaseOutputGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return releasePhaseIoGetExtract(raw, input, "outputs");
}

export function releasePhaseInputGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return releasePhaseIoGetExtract(raw, input, "inputs");
}

export function releaseActivityOutputGetExtract(
  raw: unknown,
  input: Record<string, unknown> | undefined,
): unknown {
  const r = raw as { outputs?: unknown[] };
  const items = Array.isArray(r.outputs) ? r.outputs : [];
  return {
    outputs: items,
    phase_identifier: input?.phase_identifier,
    activity_identifier: input?.activity_identifier,
    total_outputs: items.length,
  };
}

/** Grouped output values shared by the phase and activity output v2 endpoints. */
export function releaseGroupedOutputExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = rmgAsRecord(raw);
  const values = Array.isArray(r.values) ? r.values : [];
  return {
    values,
    phase_identifier: input?.phase_identifier,
    ...(input?.activity_identifier !== undefined ? { activity_identifier: input.activity_identifier } : {}),
    total_values: values.length,
  };
}

export function releaseActivityInputGetExtract(raw: unknown): unknown {
  const r = raw as { inputs?: unknown[] };
  const items = Array.isArray(r.inputs) ? r.inputs : [];
  return {
    inputs: items,
    total_inputs: items.length,
  };
}

export function releaseInputGetExtract(raw: unknown): unknown {
  const r = raw as { release_id?: string; process_execution_id?: string; yaml?: string };
  return {
    release_id: r.release_id,
    process_execution_id: r.process_execution_id,
    yaml: r.yaml,
  };
}

/** GET /api/orchestration/execution/{id}/phases → standard list envelope. */
export function releasePhaseListExtract(raw: unknown): {
  items: unknown[];
  total: number;
  release_id?: string;
  process_execution_id?: string;
  total_running_phases?: number;
} {
  const r = raw as {
    phases?: unknown[];
    release_id?: string;
    process_execution_id?: string;
    total_running_phases?: number;
  };
  const items = Array.isArray(r.phases) ? r.phases : [];
  return {
    items,
    total: items.length,
    ...(r.release_id ? { release_id: r.release_id } : {}),
    ...(r.process_execution_id ? { process_execution_id: r.process_execution_id } : {}),
    ...(typeof r.total_running_phases === "number" ? { total_running_phases: r.total_running_phases } : {}),
  };
}

/** Project RMG process/activity YAML entity responses to a stable agent shape. */
export function rmgYamlEntityExtract(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const gitDetails = raw.git_details ?? raw.gitDetails;
  const out: Record<string, unknown> = {};
  if (typeof raw.identifier === "string") out.identifier = raw.identifier;
  if (typeof raw.name === "string") out.name = raw.name;
  if (typeof raw.yaml === "string") out.yaml = raw.yaml;
  if (typeof raw.orgIdentifier === "string") out.orgIdentifier = raw.orgIdentifier;
  if (typeof raw.projectIdentifier === "string") out.projectIdentifier = raw.projectIdentifier;
  if (gitDetails !== undefined) out.git_details = gitDetails;
  if (Object.keys(out).length > 0) return out;
  return raw;
}

/** Normalize RMG delete responses to a stable confirmation shape. */
export function rmgYamlEntityDeleteExtract(raw: unknown): unknown {
  if (raw === null || raw === undefined) return { deleted: true };
  if (!isRecord(raw)) return { deleted: true };
  const out: Record<string, unknown> = { deleted: true };
  if (typeof raw.identifier === "string") out.identifier = raw.identifier;
  if (raw.status !== undefined) out.status = raw.status;
  return out;
}

/** Release group deletion reports an explicit boolean result. */
export function releaseGroupDeleteExtract(raw: unknown): unknown {
  if (isRecord(raw) && raw.data === false) {
    throw new Error("Release group delete returned data=false");
  }
  return rmgYamlEntityDeleteExtract(raw);
}

export function yamlWriteBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = input.body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") {
    throw new Error("body is required and must be an object with yaml (and optional git_details)");
  }
  if (typeof b.yaml !== "string" || b.yaml.length === 0) {
    throw new Error("body.yaml is required (non-empty YAML string)");
  }
  const out: Record<string, unknown> = { yaml: b.yaml };
  if (b.git_details !== undefined) out.git_details = b.git_details;
  return out;
}

export function validateReleaseBlueprintVersion(input: Readonly<Record<string, unknown>>): void {
  if (typeof input.version !== "string" || input.version.length === 0) {
    throw new Error("version is required and must be a non-empty string");
  }
}

export function releaseBlueprintInlineBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown> | undefined;
  if (body?.git_details !== undefined) {
    throw new Error("body.git_details is not supported; process blueprints and their inputs accept inline YAML only");
  }
  return { yaml: yamlWriteBody(input).yaml };
}

function releaseBlueprintYamlEntity(
  yaml: string,
  root: "processBlueprint" | "processInput",
): Record<string, unknown> {
  let document: unknown;
  try {
    document = YAML.parse(yaml);
  } catch (err) {
    throw new Error(`body.yaml must be valid YAML: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(document)) return {};
  const entity = document[root];
  return isRecord(entity) ? entity : {};
}

function releaseBlueprintYamlId(yaml: string, root: "processBlueprint" | "processInput"): unknown {
  return releaseBlueprintYamlEntity(yaml, root).id;
}

function releaseBlueprintAssertCreateField(
  input: Record<string, unknown>,
  param: "blueprint_id" | "version" | "input_id",
  root: "processBlueprint" | "processInput",
  field: "id" | "version",
): void {
  const paramValue = input[param];
  if (paramValue === undefined) return;
  const body = input.body as Record<string, unknown>;
  const yamlValue = releaseBlueprintYamlEntity(body.yaml as string, root)[field];
  if (paramValue !== yamlValue) {
    throw new Error(`params.${param} must match body.yaml ${root}.${field} for create`);
  }
}

export function releaseBlueprintCreateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBlueprintInlineBody(input);
  releaseBlueprintAssertCreateField(input, "blueprint_id", "processBlueprint", "id");
  releaseBlueprintAssertCreateField(input, "version", "processBlueprint", "version");
  return body;
}

export function validateReleaseBlueprintCreateInput(input: Record<string, unknown>): void {
  releaseBlueprintCreateBody(input);
}

export function releaseBlueprintInputCreateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBlueprintInlineBody(input);
  releaseBlueprintAssertCreateField(input, "input_id", "processInput", "id");
  return body;
}

export function validateReleaseBlueprintInputCreateInput(input: Record<string, unknown>): void {
  validateReleaseBlueprintVersion(input);
  releaseBlueprintInputCreateBody(input);
}

export function releaseBlueprintAddVersionBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBlueprintInlineBody(input);
  const yamlId = releaseBlueprintYamlId(body.yaml as string, "processBlueprint");
  if (yamlId !== input.blueprint_id) {
    throw new Error("body.yaml processBlueprint.id must match blueprint_id for add_version");
  }
  return body;
}

export function releaseBlueprintInputUpdateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = releaseBlueprintInlineBody(input);
  const yamlId = releaseBlueprintYamlId(body.yaml as string, "processInput");
  if (yamlId !== input.input_id) {
    throw new Error("body.yaml processInput.id must match input_id for update");
  }
  return body;
}

function releaseBlueprintNoteScope(input: Record<string, unknown>): string {
  const org = input.resource_scope === "account" ? undefined : input.org_id;
  const project = input.resource_scope === "account" || input.resource_scope === "org" ? undefined : input.project_id;
  const location = [
    typeof org === "string" && org ? `org ${JSON.stringify(org)}` : undefined,
    typeof project === "string" && project ? `project ${JSON.stringify(project)}` : undefined,
  ].filter(Boolean).join(", ");
  return location
    ? ` in ${location}`
    : ` at ${typeof input.resource_scope === "string" ? input.resource_scope : "account"} scope`;
}

function releaseBlueprintNoteField(
  input: Record<string, unknown>,
  root: "processBlueprint" | "processInput",
  field: "id" | "version",
): string | undefined {
  const body = input.body as Record<string, unknown> | undefined;
  if (typeof body?.yaml !== "string") return undefined;
  try {
    const value = releaseBlueprintYamlEntity(body.yaml, root)[field];
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

function releaseBlueprintNoteValue(value: unknown): string {
  return typeof value === "string" && value ? JSON.stringify(value) : "unknown";
}

function releaseBlueprintNotePreview(input: Record<string, unknown>): string {
  const body = input.body as Record<string, unknown> | undefined;
  return typeof body?.yaml === "string" ? `\nYAML preview:\n${formatBodyPreview(body.yaml)}` : "";
}

export function releaseBlueprintConfirmNote(operation: "create" | "add_version" | "delete") {
  return (input: Record<string, unknown>): string => {
    const yamlBlueprintId = releaseBlueprintNoteField(input, "processBlueprint", "id");
    const yamlVersion = releaseBlueprintNoteField(input, "processBlueprint", "version");
    const blueprintId = operation === "create"
      ? yamlBlueprintId ?? input.blueprint_id
      : input.blueprint_id ?? yamlBlueprintId;
    const version = operation === "delete" ? input.version : yamlVersion ?? input.version;
    const blueprint = releaseBlueprintNoteValue(blueprintId);
    const target = `process blueprint ${blueprint} version ${releaseBlueprintNoteValue(version)}`;
    const scope = releaseBlueprintNoteScope(input);
    if (operation === "delete") return `Delete immutable ${target}${scope}. This cannot be undone.`;
    if (operation === "add_version") {
      return `Add immutable ${target}${scope}. Existing versions cannot be updated.${releaseBlueprintNotePreview(input)}`;
    }
    return `Create ${target} as its first immutable version${scope}.${releaseBlueprintNotePreview(input)}`;
  };
}

export function releaseBlueprintInputConfirmNote(operation: "create" | "update" | "delete") {
  return (input: Record<string, unknown>): string => {
    const yamlInputId = releaseBlueprintNoteField(input, "processInput", "id");
    const inputId = operation === "create" ? yamlInputId ?? input.input_id : input.input_id ?? yamlInputId;
    const target =
      `INLINE input ${releaseBlueprintNoteValue(inputId)} on process blueprint ${releaseBlueprintNoteValue(input.blueprint_id)} ` +
      `version ${releaseBlueprintNoteValue(input.version)}`;
    const scope = releaseBlueprintNoteScope(input);
    if (operation === "delete") return `Delete ${target}${scope}. This cannot be undone.`;
    const verb = operation === "create" ? "Create" : "Replace";
    return `${verb} ${target}${scope}.${releaseBlueprintNotePreview(input)}`;
  };
}

function releaseCatalogYamlId(yaml: string): unknown {
  let document: unknown;
  try {
    document = YAML.parse(yaml);
  } catch (err) {
    throw new Error(`body.yaml must be valid YAML: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(document) || !isRecord(document.catalog)) return undefined;
  return document.catalog.id;
}

/** Catalog create/update accepts only inline YAML and requires its identity before confirmation or dispatch. */
export function releaseCatalogWriteBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body as Record<string, unknown> | undefined;
  if (body?.git_details !== undefined) {
    throw new Error("body.git_details is not supported; catalogs accept inline YAML only");
  }
  const out = yamlWriteBody(input);
  const yamlId = releaseCatalogYamlId(out.yaml as string);
  if (typeof yamlId !== "string" || yamlId.trim().length === 0) {
    throw new Error("body.yaml catalog.id is required and must be a non-empty string");
  }
  if (input.catalog_id !== undefined && yamlId !== input.catalog_id) {
    throw new Error("body.yaml catalog.id must match catalog_id");
  }
  return out;
}

/** Validate and project one versionId pick per component without special-casing object keys. */
export function releaseCatalogBundleBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body;
  if (!isRecord(body)) throw new Error("body is required and must be an object with items");
  const items = body.items;
  if (!isRecord(items)) {
    throw new Error("body.items is required and must be an object keyed by component identifier");
  }
  const picks: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [componentId, value] of Object.entries(items)) {
    if (!isRecord(value)) throw new Error(`body.items.${componentId} must be an object with versionId`);
    if (typeof value.versionId !== "string" || value.versionId.length === 0) {
      throw new Error(`body.items.${componentId}.versionId must be a non-empty string`);
    }
    picks[componentId] = { versionId: value.versionId };
  }
  return { items: picks };
}

export function validateReleaseCatalogBundleVersion(input: Readonly<Record<string, unknown>>): void {
  const version = input.version;
  const validNumber = typeof version === "number" && Number.isSafeInteger(version) && version >= 1;
  const validString = typeof version === "string" && /^[1-9]\d*$/.test(version) && Number.isSafeInteger(Number(version));
  if (!validNumber && !validString) throw new Error("version must be a positive integer");
}

export function validateReleaseCatalogBundleCompare(input: Readonly<Record<string, unknown>>): void {
  validateReleaseCatalogBundleVersion(input);
  if (typeof input.environment_id !== "string" || input.environment_id.trim().length === 0) {
    throw new Error("environment_id is required and must be a non-empty string");
  }
}

/** Preserve RMG Spring pagination so callers can request every remaining catalog/bundle page. */
export function releaseCatalogPageExtract(raw: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = springPageExtract(raw);
  if (!isRecord(raw)) return result;
  if (typeof raw.pageNumber === "number") result.page = raw.pageNumber;
  if (typeof raw.pageSize === "number") result.pageSize = raw.pageSize;
  if (typeof raw.totalPages === "number") result.totalPages = raw.totalPages;
  if (typeof result.page === "number" && typeof result.totalPages === "number") {
    const hasMore = result.page + 1 < result.totalPages;
    result.hasMore = hasMore;
    if (hasMore) result.nextPage = result.page + 1;
  }
  return result;
}

export function releaseCatalogConfirmNote(operation: "create" | "update" | "delete") {
  return (input: Record<string, unknown>): string => {
    let yamlId: unknown;
    const body = input.body as Record<string, unknown> | undefined;
    if (typeof body?.yaml === "string") {
      try {
        yamlId = releaseCatalogYamlId(body.yaml);
      } catch {
        yamlId = undefined;
      }
    }
    const catalogId = operation === "create" ? yamlId ?? input.catalog_id : input.catalog_id ?? yamlId;
    const target = `catalog ${releaseBlueprintNoteValue(catalogId)}`;
    const scope = releaseBlueprintNoteScope(input);
    if (operation === "create") return `Create ${target}${scope}.`;
    if (operation === "update") {
      return `Fully replace ${target}${scope}; components omitted from the YAML are removed, and FAILED components are retried.`;
    }
    return `Delete ${target}${scope} together with its components and bundles. This is destructive and cannot be undone.`;
  };
}

export function releaseCatalogBundleConfirmNote(input: Record<string, unknown>): string {
  return `Create an immutable bundle in catalog ${releaseBlueprintNoteValue(input.catalog_id)}` +
    `${releaseBlueprintNoteScope(input)}; an identical existing bundle is returned without creating a duplicate.`;
}

// ---------------------------------------------------------------------------
// GitOps — AppProject mapping / Argo discovery / import / autocreate logs
// ---------------------------------------------------------------------------

/**
 * v1 GetAppProjectMappingListByAgent returns `{ appProjMap: { <argoName>: Project } }`.
 * harness_list expects `{ items, total }`. Flatten map keys into row objects.
 */
export function appProjMapExtract(raw: unknown): { items: unknown[]; total: number } {
  if (!isRecord(raw)) return { items: [], total: 0 };
  const map = raw.appProjMap;
  if (!isRecord(map)) return { items: [], total: 0 };

  const items: unknown[] = [];
  for (const [argoproject, value] of Object.entries(map)) {
    const proj = isRecord(value) ? value : {};
    items.push({
      argoproject,
      orgIdentifier: proj.orgIdentifier ?? "",
      projectIdentifier: proj.projectIdentifier ?? "",
      autoCreateServiceEnv: proj.autoCreateServiceEnv ?? false,
    });
  }
  return { items, total: items.length };
}

/** Flat discovery row — avoids forwarding the full AppProject proto. */
function projectArgoProjectRow(item: unknown): Record<string, unknown> {
  const rec = isRecord(item) ? item : {};
  const meta = isRecord(rec.metadata) ? rec.metadata : {};
  const spec = isRecord(rec.spec) ? rec.spec : {};
  const row: Record<string, unknown> = {
    name: String(meta.name ?? "").trim(),
  };
  const description = String(spec.description ?? "").trim();
  if (description) row.description = description;
  const createdAt = String(meta.creationTimestamp ?? "").trim();
  if (createdAt) row.createdAt = createdAt;
  return row;
}

/**
 * AgentProjectService.List → harness_list discovery rows (name + light metadata).
 * Always synthesize `total` (API often omits it).
 */
export function argoProjectListExtract(raw: unknown): { items: unknown[]; total: number; metadata?: unknown } {
  if (Array.isArray(raw)) {
    return { items: raw.map(projectArgoProjectRow), total: raw.length };
  }
  if (!isRecord(raw)) return { items: [], total: 0 };
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems.map(projectArgoProjectRow);
  const total = typeof raw.total === "number" ? raw.total : items.length;
  return raw.metadata !== undefined
    ? { items, total, metadata: raw.metadata }
    : { items, total };
}

function countOrZero(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Import response → flat MCP handoff (importRequestId + autoCreateCounts always present). */
export function importReconcileExtract(raw: unknown): Record<string, unknown> {
  const emptyCounts = { serviceCount: 0, environmentCount: 0, clusterLinkCount: 0 };
  if (!isRecord(raw)) {
    return { importRequestId: "", autoCreateCounts: emptyCounts };
  }
  const nested = isRecord(raw.reconcileAppResponse) ? raw.reconcileAppResponse : {};
  const counts = isRecord(nested.autoCreateCounts) ? nested.autoCreateCounts : {};
  const { reconcileAppResponse: _dropped, ...rest } = raw;
  return {
    ...rest,
    importRequestId: String(raw.importRequestId ?? "").trim(),
    autoCreateCounts: {
      serviceCount: countOrZero(counts.serviceCount),
      environmentCount: countOrZero(counts.environmentCount),
      clusterLinkCount: countOrZero(counts.clusterLinkCount),
    },
  };
}

/**
 * ListAutoCreateLogsResponse → harness_list shape.
 * Preserves page aggregates (counted from returned logs, not DB-wide).
 */
export function autoCreateLogExtract(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) {
    return { items: [], total: 0 };
  }
  const logs = Array.isArray(raw.logs) ? raw.logs : [];
  const total = typeof raw.total === "number" ? raw.total : logs.length;
  return {
    items: logs,
    total,
    successServices: raw.successServices ?? 0,
    failedServices: raw.failedServices ?? 0,
    successEnvironments: raw.successEnvironments ?? 0,
    failedEnvironments: raw.failedEnvironments ?? 0,
    successClusterLinks: raw.successClusterLinks ?? 0,
    failedClusterLinks: raw.failedClusterLinks ?? 0,
  };
}

/**
 * Server-side row cap for the agent metrics range endpoint
 * (`maxAgentMetricsListLimit` in the GitOps server DAL). Rows are returned newest
 * first, so hitting the cap silently drops the oldest samples in the window.
 */
export const AGENT_METRICS_MAX_ROWS = 50_000;

/**
 * GetMetrics → harness_list shape. The endpoint returns `{ content: [...] }`, is not
 * paginated, and returns an empty body (no `content`) when the metrics feature flag is off.
 * Adds a `note` (page/size are ignored) and `truncated` when the server row cap was reached.
 */
export function agentMetricsListExtract(raw: unknown): Record<string, unknown> {
  const note =
    `Not paginated: page/size are ignored; all samples in the range are returned, newest first (server cap ${AGENT_METRICS_MAX_ROWS} rows).`;
  const content = isRecord(raw) && Array.isArray(raw.content) ? raw.content : [];
  return {
    items: content,
    total: content.length,
    ...(content.length >= AGENT_METRICS_MAX_ROWS ? { truncated: true } : {}),
    note,
  };
}

/**
 * Project a `TimelineEventResponse` to its five documented fields, dropping the
 * empty `actor` the backend emits for system-generated events.
 *
 * `message` is never truncated: there is no per-event get endpoint, so a trimmed
 * message is unrecoverable (unlike an incident summary, which `harness_get`
 * restores). Agents bound volume with `event_groups` and `size` instead.
 */
export function projectTimelineEvent(e: unknown): unknown {
  if (!isRecord(e)) return e;
  const out: Record<string, unknown> = {};
  if (typeof e.eventId === "string") out.eventId = e.eventId;
  if (typeof e.eventType === "string") out.eventType = e.eventType;
  if (typeof e.timestamp === "number") out.timestamp = e.timestamp;
  if (typeof e.actor === "string" && e.actor.length > 0) out.actor = e.actor;
  if (typeof e.message === "string") out.message = e.message;
  return out;
}

/**
 * Map `CursorPaginatedResult<String, TimelineEventResponse>` onto the canonical
 * list envelope.
 *
 * `total` can only be the page length — this endpoint builds the result with the
 * 3-arg constructor, so `totalCount` is always null. `has_more` is therefore the
 * only correct stop signal: the backend drops unrenderable events *after* the
 * underlying query paged, so a page shorter than `pageSize` with more results
 * pending is normal.
 *
 * Paired with `skipCompact: true` — the generic key whitelist keeps only
 * `eventId` and `message`, dropping `eventType`, `actor`, and `timestamp` (which
 * misses the case-sensitive timestamp-suffix pattern). Projecting here instead of
 * via `compactItem` also makes compact and non-compact responses identical, which
 * is right when there is nothing verbose to withhold.
 */
export function timelineListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  if (!isRecord(raw)) return raw;
  const items = Array.isArray(raw.results) ? raw.results.map(projectTimelineEvent) : [];
  return {
    items,
    total: items.length,
    pagination: cursorPagination(raw, input),
  };
}

/**
 * Pagination envelope for the AI-SRE `{ nextPageCursor, hasMoreResults }` cursor APIs.
 * `next_cursor` is suppressed on the terminal page: the backend echoes the last item's
 * cursor even when hasMoreResults is false, so surfacing it unconditionally makes an
 * agent's `while (next_cursor)` loop re-request the final page forever.
 */
export function cursorPagination(
  raw: Record<string, unknown>,
  input?: Record<string, unknown>,
): { cursor?: string; next_cursor?: string; has_more: boolean } {
  const hasMore = raw.hasMoreResults === true;
  return {
    cursor: typeof input?.cursor === "string" ? input.cursor : undefined,
    next_cursor: hasMore && typeof raw.nextPageCursor === "string" ? raw.nextPageCursor : undefined,
    has_more: hasMore,
  };
}

export {
  appsecApiSpansListExtract,
  appsecApiSpecGetExtract,
  appsecAstScanGetExtract,
  appsecAstScanListExtract,
  appsecDatatypeGetExtract,
  appsecDatatypesListExtract,
  appsecEntitiesListExtract,
  appsecEntityGetExtract,
  appsecExploreListExtract,
  appsecThreatActivityGetExtract,
  appsecThreatActivityListExtract,
  appsecTrendListExtract,
  appsecVulnEnumValuesExtract,
  appsecVulnerabilitiesListExtract,
  appsecVulnerabilityGetExtract,
  buildAppSecEntityUrl,
  buildAppSecFilterUrl,
  compactAppSecItem,
  flattenAppSecResultRow,
  redactSpanCookies,
  redactSpanHeaders,
  sanitizeAndBoundSpanBody,
  unwrapAppSecGraphql,
} from "./appsec/extractors.js";

// ---------------------------------------------------------------------------
// AI Code Review (AICR)
// ---------------------------------------------------------------------------

/**
 * The backend returns the same empty 200 (`run_id: ""`) for a PR with no completed review
 * and for a repo or PR that does not exist, which looks like "no issues". Say so explicitly.
 */
export const AICR_NO_REVIEW_NOTE =
  "No completed AI Code Review found for this pull request, so an empty result does not mean there are no issues. " +
  "The same result comes back for a repository or pull request that does not exist: check repo_id, org_id, " +
  "project_id and pr_number. Check harness_list(resource_type=\"aicr_run\") for a pending, running, or failed run.";

/** Input keys the aicr toolset uses to pass data from request building to the extractors. */
export const AICR_LINK_KEY = "_aicr_pr_url";
export const AICR_OVERVIEW_KEY = "_aicr_overview";
export const AICR_FINDINGS_KEY = "_aicr_findings";

const AICR_FINDING_FIELDS = [
  "key", "status", "severity", "category", "source", "issue_code", "language",
  "path", "line_start", "line_end", "column_start", "column_end",
  "title", "summary", "text", "fix", "dismissal",
] as const;

const AICR_RUN_FIELDS = [
  "id", "status", "head_sha", "merge_base_sha", "diff_type", "from_run_id",
  "languages", "stats", "error_message", "started", "finished", "created", "updated",
] as const;

/** Gate result and grade of the pull request's latest successful review (`verdict` on `GET /review`). */
const AICR_VERDICT_FIELDS = [
  "run_id", "passed", "grade", "failing", "open", "new", "resolved", "rules_total", "rules_failed",
] as const;

const AICR_OVERVIEW_FIELDS = ["status", "risk", "commit_sha", "content", "error_message", "updated"] as const;

function pickPresent(record: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter((k) => record[k] !== undefined && record[k] !== null && record[k] !== "").map((k) => [k, record[k]]),
  );
}

function aicrLink(input?: Record<string, unknown>): { openInHarness?: string } {
  const link = input?.[AICR_LINK_KEY];
  return typeof link === "string" ? { openInHarness: link } : {};
}

/**
 * Drop the run's `config` (it can hold MCP server auth headers) and per-agent token and cost
 * usage from each language's run stats.
 */
function aicrRunView(run: unknown): unknown {
  if (!isRecord(run)) return run;
  const { config: _config, ...visible } = run;
  if (!isRecord(visible.stats)) return visible;
  const stats = Object.fromEntries(
    Object.entries(visible.stats).map(([language, s]) => {
      if (!isRecord(s)) return [language, s];
      const { usage: _usage, ...rest } = s;
      return [language, rest];
    }),
  );
  return { ...visible, stats };
}

/** `GET /pullreqs/{n}/runs` returns a bare array; `headerPagination` supplies the real total. */
export function aicrRunListExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const runs = Array.isArray(raw) ? raw : [];
  return { items: runs.map(aicrRunView), total: runs.length, ...aicrLink(input) };
}

export function aicrRunGetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const run = aicrRunView(raw);
  return isRecord(run) ? { ...run, ...aicrLink(input) } : run;
}

/** The severities a finding list was filtered to (comma-separated or an array), lower-cased. */
function aicrSeverityFilter(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return parts.map((p) => String(p).trim().toLowerCase()).filter(Boolean);
}

/**
 * `GET /pullreqs/{n}/findings` → `{run_id, counts, dismissed, findings}` for the latest successful
 * run. Findings are paged but no pagination headers are sent. `counts` apply every filter except
 * severity (so they still break down by severity), so the total is `counts.total`, or the sum of
 * the chosen severities' counts.
 */
export function aicrFindingsExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = asRecord(raw) ?? {};
  const findings = Array.isArray(r.findings) ? r.findings : [];
  const runId = typeof r.run_id === "string" ? r.run_id : "";
  const counts = asRecord(r.counts);
  const severities = aicrSeverityFilter(input?.severity);
  const total = !counts ? undefined
    : severities.length > 0 ? severities.reduce((sum, s) => sum + (typeof counts[s] === "number" ? counts[s] : 0), 0)
    : typeof counts.total === "number" ? counts.total : undefined;
  const page = Number(input?.page ?? 0);
  const size = Number(input?.size ?? 0);

  return {
    run_id: runId,
    ...(counts ? { counts } : {}),
    ...(typeof r.dismissed === "number" ? { dismissed: r.dismissed } : {}),
    items: findings,
    total: total ?? findings.length,
    ...(total !== undefined && size > 0 ? { has_more: page * size + findings.length < total } : {}),
    ...(runId ? {} : { note: AICR_NO_REVIEW_NOTE }),
    ...aicrLink(input),
  };
}

/** Static-analysis findings carry their text in `message`; it is kept only when it adds to the title. */
export function aicrFindingCompact(item: Record<string, unknown>): Record<string, unknown> {
  const out = pickPresent(item, AICR_FINDING_FIELDS);
  if (typeof item.message === "string" && item.message && item.message !== item.title) out.message = item.message;
  if (item.is_duplicate === true) out.is_duplicate = true;
  return out;
}

export function aicrRunCompact(item: Record<string, unknown>): Record<string, unknown> {
  return pickPresent(item, AICR_RUN_FIELDS);
}

const AICR_REVIEW_STATUS_CALL =
  'harness_execute(resource_type="aicr_review", action="review_status") with the same repo and pr_number';

/** What to do next for each on-demand review status. */
const AICR_REVIEW_STATUS_NOTES: Record<string, string> = {
  none:
    'No AI Code Review run for this pull request yet. harness_execute(resource_type="aicr_review", action="request_review") starts one.',
  running:
    `The review is running. Check again with ${AICR_REVIEW_STATUS_CALL} until status is success or failure.`,
  success:
    'The review finished. Read it with harness_get(resource_type="aicr_review"). run.head_sha is the commit it reviewed.',
  failure:
    "The review did not finish: run.status and run.error_message say why. request_review starts a new one.",
};

/**
 * `POST /pullreqs/{n}/review/start` and `GET /pullreqs/{n}/review/status` → `{pr_number, status?, run?}`.
 * `status` (running, success, failure) is absent until a review has been started.
 */
export function aicrReviewStatusExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const r = asRecord(raw) ?? {};
  const status = typeof r.status === "string" && r.status ? r.status : "none";
  const run = isRecord(r.run) ? aicrRunCompact(aicrRunView(r.run) as Record<string, unknown>) : undefined;
  const note = AICR_REVIEW_STATUS_NOTES[status];
  return {
    pr_number: r.pr_number,
    status,
    ...(run ? { run } : {}),
    ...(note ? { note } : {}),
    ...aicrLink(input),
  };
}

/**
 * `GET /prs` rows. State, draft, and branch fields are always zero values
 * (the AICR store has no such columns), so they are dropped.
 */
const AICR_PR_FIELDS = [
  "number", "title", "repo_path", "source_sha", "author", "risk", "status", "grade", "issues", "latest_run_id",
  "created", "updated",
] as const;

/** `GET /repos` rows are full repo settings; prompt, MCP servers, and criteria are config, not repo identity. */
const AICR_REPOSITORY_FIELDS = [
  "repo_path", "source", "connector_ref", "provider_repo", "has_linked_repo", "created", "updated",
] as const;

/** Bare array → `{items, total}`; `headerPagination` replaces `total` with the server's count. */
function aicrPickList(raw: unknown, fields: readonly string[]): { items: unknown[]; total: number } {
  const rows = Array.isArray(raw) ? raw.filter(isRecord) : [];
  return { items: rows.map((row) => pickPresent(row, fields)), total: rows.length };
}

export function aicrPullRequestListExtract(raw: unknown): unknown {
  return aicrPickList(raw, AICR_PR_FIELDS);
}

export function aicrRepositoryListExtract(raw: unknown): unknown {
  return aicrPickList(raw, AICR_REPOSITORY_FIELDS);
}

export function aicrPullRequestCompact(item: Record<string, unknown>): Record<string, unknown> {
  const author = asRecord(item.author);
  const name = author?.display_name || author?.uid;
  return {
    ...pickPresent(item, ["number", "title", "repo_path", "risk", "status", "grade", "issues", "updated"]),
    ...(name ? { author: name } : {}),
  };
}

export function aicrRepositoryCompact(item: Record<string, unknown>): Record<string, unknown> {
  return pickPresent(item, ["repo_path", "source", "provider_repo", "updated"]);
}

type AicrSideCall = { ok: true; value: unknown } | { ok: false; error: string };

function aicrSideCall(input: Record<string, unknown> | undefined, key: string): AicrSideCall | undefined {
  const value = input?.[key];
  return isRecord(value) && typeof value.ok === "boolean" ? (value as AicrSideCall) : undefined;
}

/**
 * aicr_review.get: criteria checks from `GET /review` (the main response) merged
 * with the overview and findings the preflight fetched. A failed side call is
 * reported under `unavailable` rather than failing the whole review.
 */
export function aicrReviewExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const review = asRecord(raw) ?? {};
  const result: Record<string, unknown> = {
    pr_number: review.pr_number ?? input?.pr_number,
    repo_path: input?.repo_path,
    ...(review.source_sha ? { source_sha: review.source_sha } : {}),
    checks: Array.isArray(review.criteria) ? review.criteria : [],
  };
  // Absent until a review has finished and published, and on backends that predate it.
  const verdict = asRecord(review.verdict);
  if (verdict) result.verdict = pickPresent(verdict, AICR_VERDICT_FIELDS);
  const unavailable: Record<string, string> = {};

  const overview = aicrSideCall(input, AICR_OVERVIEW_KEY);
  if (overview?.ok) {
    const o = pickPresent(asRecord(overview.value) ?? {}, AICR_OVERVIEW_FIELDS);
    // Rows written before `status` existed: the backend reads a set risk as success, else running.
    if (Object.keys(o).length && !o.status) o.status = o.risk ? "success" : "running";
    result.overview = o;
  }
  else if (overview) unavailable.overview = overview.error;

  const findings = aicrSideCall(input, AICR_FINDINGS_KEY);
  if (findings?.ok) {
    const f = asRecord(findings.value) ?? {};
    const all = Array.isArray(f.findings) ? f.findings.filter(isRecord) : [];
    const counts = asRecord(f.counts);
    if (f.run_id) result.run_id = f.run_id;
    if (counts) result.counts = counts;
    if (typeof f.dismissed === "number") result.dismissed = f.dismissed;
    result.open_issues = all.filter((x) => x.status !== "dismissed").map(aicrFindingCompact);
    // The preflight fetches one page; point to aicr_finding when the review has more.
    if (typeof counts?.total === "number" && counts.total > all.length) result.open_issues_truncated = true;
    if (!f.run_id) result.note = AICR_NO_REVIEW_NOTE;
  } else if (findings) {
    unavailable.findings = findings.error;
  }

  if (Object.keys(unavailable).length > 0) result.unavailable = unavailable;
  return { ...result, ...aicrLink(input) };
}

/** Dismiss returns the Dismissal: finding_key, reason, note, dismissed_by, dismissed. */
export function aicrDismissExtract(raw: unknown): unknown {
  const d = asRecord(raw);
  return d ? { ...d, status: "dismissed" } : raw;
}

/** Undo answers 204 with no body; report the finding as reopened. */
export function aicrUndoDismissExtract(_raw: unknown, input?: Record<string, unknown>): unknown {
  return { finding_key: input?.finding_key, status: "open" };
}

/**
 * v2 onboard of one repo. A repo that fails to onboard comes back as a 200 with
 * `repositories[0].error`; surface that as an error instead of a success.
 */
export function aicrEnableExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const out = asRecord(raw);
  const repo = out && Array.isArray(out.repositories) ? asRecord(out.repositories[0]) : undefined;
  if (!out || !repo) return raw;
  if (typeof repo.error === "string" && repo.error !== "") {
    throw new Error(`Enabling AI Code Review on "${repo.repo_path ?? input?.repo_path}" failed: ${repo.error}`);
  }
  // trigger_created is also true when an existing trigger was updated; a failed trigger comes back as `error`.
  const settingOn = repo.setting_enabled === true;
  return {
    repo_path: repo.repo_path,
    enabled: settingOn,
    trigger_created: repo.trigger_created,
    setting_enabled: repo.setting_enabled,
    pipeline_created: out.pipeline_created,
    service_account_created: out.service_account_created,
    ...(settingOn ? {} : {
      warning: "The pull request trigger is in place, but the repository's AI review setting could not be turned on, " +
        "so AI Code Review is not fully enabled. Run enable again, or turn on AI review in the repository's settings.",
    }),
  };
}

/**
 * Code's general repository settings come back after the PATCH; `ai_pullreq_review_enabled` is the
 * repository's AI review setting. A response without it confirms nothing, so `enabled` is left out
 * and the caller is told to read the setting again rather than shown the state it asked for.
 */
export function aicrDisableExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const flag = asRecord(raw)?.ai_pullreq_review_enabled;
  if (typeof flag === "boolean") return { repo_path: input?.repo_path, enabled: flag };
  return {
    repo_path: input?.repo_path,
    warning: "The response did not include the AI review setting, so the result is unknown. " +
      "Read the repository's settings to check whether AI review is off.",
  };
}

/** Gates: the per-category thresholds only; config ids and SCM connector fields are internal. */
export function aicrGateExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const g = asRecord(raw) ?? {};
  const scope = input?.repo_path ? { repo_path: input.repo_path } : { space_path: input?.space_path };
  return { ...scope, categories: Array.isArray(g.categories) ? g.categories : [] };
}

export const AICR_GATE_CATEGORIES: readonly string[] = ["security", "reliability", "complexity", "hygiene"];
export const AICR_TRIGGERS: readonly string[] = ["on_pr_open", "on_push", "drafts"];

/**
 * A repository with no AI Code Review config row is gated with nothing reported
 * (aicr-server `gating.ForRepo(nil)`); its spaces' gates do not apply to it.
 */
export function aicrGateNoRepoConfig(repoPath: string): unknown {
  return {
    repo_path: repoPath,
    categories: AICR_GATE_CATEGORIES.map((category) => ({
      category, reported: false, fail_at: "never", org_reported: false, org_fail_at: "never", set_by: "organization",
    })),
    note: "This repository has no AI Code Review config of its own, so its check never fails on a finding; " +
      "gates set on its org or project do not apply to it. aicr_repository enable creates the config.",
  };
}

/**
 * Rules and conventions of a space or repository. Each row belongs to a space (`space_path`) or to a
 * repository (`repo_config_id` only). It is labelled with the named repository's repo_path only when
 * its config id is that repository's; a by-id read can name any scope. Provider and connector fields
 * are copied from the repo config and say nothing new. An override's own id is left out: it is
 * changed only through execute override on the rule it overrides.
 */
function aicrPolicyView(raw: unknown, fields: readonly string[], input?: Record<string, unknown>): unknown {
  const row = asRecord(raw);
  if (!row) return raw;
  const out = pickPresent(row, fields);
  if (!row.space_path && row.repo_config_id != null) {
    if (input?.repo_path && input.repo_config_id === row.repo_config_id) out.repo_path = input.repo_path;
    else out.repo_config_id = row.repo_config_id;
  }
  for (const key of ["created_by", "updated_by"]) {
    const who = asRecord(row[key]);
    const name = who?.name || who?.uid;
    if (name) out[key] = name;
  }
  if (row.inherited === true) out.inherited = true;
  const override = asRecord(row.overridden_by);
  if (override) out.repo_override = { enabled: override.enabled };
  return out;
}

const AICR_RULE_FIELDS = [
  "id", "title", "description", "enabled", "overridable", "paths", "status", "source",
  "space_path", "overrides_id", "created", "updated",
] as const;

export function aicrRuleExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return aicrPolicyView(raw, AICR_RULE_FIELDS, input);
}

/** `POST /rules` and `POST /conventions` answer before `space_path` is joined in; a space row lands on the space the call named. */
function withCreatedSpacePath(out: unknown, raw: unknown, input?: Record<string, unknown>): unknown {
  const row = asRecord(raw);
  if (row && !row.space_path && row.space_config_id != null && typeof input?.space_path === "string") {
    return { ...(out as Record<string, unknown>), space_path: input.space_path };
  }
  return out;
}

export function aicrRuleCreateExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return withCreatedSpacePath(aicrRuleExtract(raw, input), raw, input);
}

/** `GET /rules` and `GET /conventions` are bare arrays; `headerPagination` supplies the total from `x-total`. */
function aicrPolicyListExtract(row: (raw: unknown, input?: Record<string, unknown>) => unknown) {
  return (raw: unknown, input?: Record<string, unknown>): unknown => {
    const rows = Array.isArray(raw) ? raw : [];
    return { items: rows.map((r) => row(r, input)), total: rows.length };
  };
}

export const aicrRuleListExtract = aicrPolicyListExtract(aicrRuleExtract);

export function aicrRuleCompact(item: Record<string, unknown>): Record<string, unknown> {
  return pickPresent(item, ["id", "title", "enabled", "overridable", "status", "space_path", "repo_path", "inherited", "repo_override"]);
}

/** DELETE archives the row and answers 204. */
export function aicrArchiveExtract(idField: "rule_id" | "convention_id") {
  return (_raw: unknown, input?: Record<string, unknown>): unknown => ({ id: input?.[idField], status: "archived" });
}

const AICR_CONVENTION_FIELDS = [
  "id", "title", "body", "enabled", "languages", "repos", "paths", "status", "source",
  "space_path", "created", "updated",
] as const;

export function aicrConventionExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return aicrPolicyView(raw, AICR_CONVENTION_FIELDS, input);
}

export function aicrConventionCreateExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return withCreatedSpacePath(aicrConventionExtract(raw, input), raw, input);
}

export const aicrConventionListExtract = aicrPolicyListExtract(aicrConventionExtract);

export function aicrConventionCompact(item: Record<string, unknown>): Record<string, unknown> {
  return pickPresent(item, ["id", "title", "enabled", "status", "languages", "space_path", "repo_path", "inherited"]);
}

/** Prepare (aicr-bridge `writePolicy`) gives a repository with no config row of its own no rules or conventions. */
export function aicrPolicyNoRepoConfig(kind: "rules" | "conventions", repoPath: string): unknown {
  return {
    items: [],
    total: 0,
    repo_path: repoPath,
    note: `This repository has no AI Code Review config of its own, so its reviews use no ${kind}; ` +
      `${kind} set on its org or project do not apply to it. aicr_repository enable creates the config.`,
  };
}

/** The scope an AICR config value is set on; the API leaves it empty (or out) for the built-in default. */
function aicrConfigScope(scope: unknown): string {
  return typeof scope === "string" && scope !== "" ? scope : "default";
}

/**
 * AICR settings of a space or repository. mcp_servers (the MCP connectors the review agent itself
 * calls) are not shown. `resolved` is a recursive read: every value is the effective one, with the
 * scope it is set on. Otherwise it is the scope's own row, where null (or an empty connector) inherits.
 */
function aicrSettingView(raw: unknown, input: Record<string, unknown> | undefined, resolved: boolean): Record<string, unknown> {
  const c = asRecord(raw) ?? {};
  const repo = Boolean(input?.repo_path);
  const out: Record<string, unknown> = repo ? { repo_path: input?.repo_path } : { space_path: input?.space_path };

  if (resolved) {
    const triggersScope = asRecord(c.review_triggers_scope) ?? {};
    out.llm_connector_ref = c.llm_connector_ref;
    out.llm_connector_ref_scope = aicrConfigScope(c.llm_connector_ref_scope);
    out.review_triggers = c.review_triggers;
    out.review_triggers_scope = Object.fromEntries(
      AICR_TRIGGERS.map((k) => [k, aicrConfigScope(triggersScope[k])]),
    );
    out.dismissable = c.dismissable;
    out.dismissable_scope = aicrConfigScope(c.dismissable_scope);
  } else {
    if (!repo) out.llm_connector_ref = c.llm_connector_ref || null;
    out.review_triggers = c.review_triggers;
    out.dismissable = c.dismissable ?? null;
  }
  out.paths = (Array.isArray(c.paths) ? c.paths : []).map((p) => {
    const path = asRecord(p) ?? {};
    const view = pickPresent(path, ["pattern", "type", "source"]);
    return resolved ? { ...view, scope: aicrConfigScope(path.scope) } : view;
  });

  if (c.updated) out.updated = c.updated;
  const who = asRecord(c.updated_by);
  if (who?.name || who?.uid) out.updated_by = who.name || who.uid;
  return out;
}

/** Recursive `GET /config/space|repo`. A repository without a row of its own answers with id 0 and inherited values. */
export function aicrSettingExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  const out = aicrSettingView(raw, input, true);
  if (input?.repo_path && asRecord(raw)?.id === 0) {
    out.note = "This repository has no AI Code Review config of its own, so every value here is inherited. " +
      "To set any on the repository itself, run aicr_repository enable on it first; that creates the config. " +
      "A repository that does not exist answers the same way: if this one should already be reviewed, check repo_id and org_id/project_id.";
  }
  return out;
}

/** `PUT /config/space|repo` answers with the scope's own row. */
export function aicrSettingSetExtract(raw: unknown, input?: Record<string, unknown>): unknown {
  return aicrSettingView(raw, input, false);
}

export {
  ccmPerspectiveFilterValuesExtract,
  chaosComponentVarExtract,
  chaosEnvironmentsListExtract,
  chaosProbesInRunExtract,
  governanceEvaluationListExtract,
  hqlValidateExtract,
  idpScoresListExtract,
  stoBulkExemptionExtract,
  stoPipelineSecurityIssuesExtract,
  stoPipelineSecurityStepsExtract,
} from "./extractors/inline-migrated.js";

export {
  activityChangesExtract,
  ansibleListExtract,
  costsListExtract,
  iacmResourcesExtract,
  moduleExtract,
  moduleListExtract,
  providerExtract,
  providerListExtract,
  variableSetExtract,
  variableSetListExtract,
  workspaceGetExtract,
  workspaceListExtract,
  workspaceWriteExtract,
} from "./extractors/iacm.js";

export {
  COMPONENT_DRIFT_LIST_FIELDS,
  COMPONENT_ENRICHMENT_FIELDS,
  artifactComponentListExtract,
  artifactSecurityListExtract,
  artifactSourceListExtract,
  attestationDetailsExtract,
  attestationDownloadExtract,
  attestationListExtract,
  bomViolationListExtract,
  chainOfCustodyExtract,
  codeRepoListExtract,
  componentDependenciesExtract,
  componentRemediationExtract,
  componentVulnerabilityExtract,
  projectAttestationListItem,
  projectSecurityOverviewExtract,
  remediationPrListExtract,
  sbomDownloadExtract,
} from "./extractors/scs.js";

export {
  actionItemExtract,
  addRootCauseTheoryExtract,
  investigationGetExtract,
  alertGetExtract,
  deployGetExtract,
  extractCostCategoryFilterPanel,
  fmeActionExtract,
  grammarExtract,
  hqlRunExtract,
  incidentGetExtract,
  infrastructureExtract,
  infrastructurePageExtract,
  keyEventExtract,
  observabilityEvalExtract,
  observabilityEvalListExtract,
  projectInvestigation,
  projectAlert,
  projectIncident,
  queryableTypeSummaryExtract,
  relatedTypesExtract,
  schemaTypeExtract,
  schemaTypesExtract,
  scorecardStatsExtract,
  securityIssueListExtract,
  sessionSubscriptionExtract,
  slackThreadReplyExtract,
  transcriptGetExtract,
  transcriptListExtract,
  unifiedSearchExecuteExtract,
  unifiedSearchListExtract,
  unifiedSearchSourcesExtract,
  workArtifactListExtract,
} from "./extractors/domain.js";

export {
  ccmGovernanceAlertGetExtract,
  ccmGovernanceAlertListExtract,
  ccmGovernanceEnforcementListExtract,
  ccmGovernanceEnforcementRecommendationListExtract,
  ccmGovernanceEnqueueExtract,
  ccmGovernanceEvaluationGetExtract,
  ccmGovernanceExecutionDetailsExtract,
  ccmGovernanceLastEvaluationExtract,
  ccmGovernancePotentialRulesExtract,
  ccmGovernanceRuleListExtract,
  ccmGovernanceRuleSetFirstExtract,
  ccmGovernanceRuleSetListExtract,
  ccmGovernanceStringListExtract,
  ccmGovernanceTargetListExtract,
  ccmGovernanceValidateExtract,
  ccmGovernanceWriteExtract,
} from "./extractors/ccm-governance.js";

/**
 * Extract the public CI test-cases response ({ data: { totalItems, ... }, content: [...] })
 * into the standard { items, total } list shape. A 204 (no test cases found) arrives as an
 * empty body and yields an empty list.
 */
export const testCaseListExtract = (raw: unknown): { items: unknown[]; total: number } => {
  const r = (raw ?? {}) as { content?: unknown[] | null; data?: { totalItems?: number } };
  const items = Array.isArray(r.content) ? r.content : [];
  return { items, total: r.data?.totalItems ?? items.length };
};

/**
 * Compact a test case list item. The generic key whitelist would keep only `name`, dropping
 * suite/class/file, the nested result and the flaky flags; stdout/stderr are bulky and only
 * returned with compact=false.
 */
export function compactTestCase(item: Record<string, unknown>): Record<string, unknown> {
  const result = (item.result ?? {}) as { status?: unknown; message?: unknown };
  return {
    name: item.name,
    suite_name: item.suite_name,
    class_name: item.class_name,
    file_name: item.file_name,
    result: { status: result.status, message: result.message },
    duration_ms: item.duration_ms,
    flaky: item.flaky,
    quarantine: item.quarantine,
    problematic: item.problematic,
  };
}
