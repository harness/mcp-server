import type { EndpointSpec, OperationPolicy, PreflightContext, ResourceDefinition, ToolsetDefinition } from "../types.js";
import type { RequestOptions } from "../../client/types.js";
import {
  vibeProjectExtract,
  vibePrepareExtract,
  vibeExecutionExtract,
  vibeLifecycleExtract,
  vibeLifecycleEventsExtract,
  vibeSpaceCompactItem,
  vibeSpaceListExtract,
  vibeSpaceGetExtract,
  vibeAppListExtract,
  vibeAppGetExtract,
  vibeAppCreateExtract,
  vibePrepareUploadExtract,
  vibeResumeUploadExtract,
  vibeCompleteUploadExtract,
  vibeFrameworkDetectExtract,
  vibeAppSummaryExtract,
  vibeAppVersionsExtract,
  vibeAppEnvironmentsExtract,
  vibeWorkflowStatusExtract,
  vibeOnboardingListExtract,
  vibeOnboardingGetExtract,
  vibeOnboardingCreateExtract,
  vibeGateDecisionExtract,
  vibeOnboardingStatusExtract,
  vibeDeploymentListExtract,
  vibeDeploymentGetExtract,
  vibeDeploymentStatusExtract,
  vibeStageLogsExtract,
  vibeLogsDownloadExtract,
  compactVibeApp,
  compactVibeOnboarding,
  compactVibeDeployment,
} from "../extractors.js";
import { isRecord } from "../../utils/type-guards.js";
import { HarnessApiError } from "../../utils/errors.js";
import { encodePathSegment } from "../../utils/path.js";

function objectBody(input: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(input.body)) throw new Error("body must be a JSON object. Use harness_describe for the Vibe request fields.");
  return input.body;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} must be a non-empty string.`);
  return value;
}

function importBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = objectBody(input);
  requiredString(body.mode, "body.mode");
  // The OpenAPI deliberately leaves mode-specific fields open for backend validation.
  return { ...body };
}

function prepareBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = objectBody(input);
  const name = requiredString(body.name, "body.name");
  if (!isRecord(body.file)) throw new Error("body.file must be an object with a path.");
  const file: Record<string, unknown> = { ...body.file, path: requiredString(body.file.path, "body.file.path") };
  if (body.file.size_bytes !== undefined) {
    const size = body.file.size_bytes;
    if (size !== null && (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)) {
      throw new Error("body.file.size_bytes must be a non-negative integer or null.");
    }
    file.size_bytes = size;
  }
  for (const field of ["content_type", "md5"] as const) {
    const value = body.file[field];
    if (value !== undefined) {
      if (value !== null && typeof value !== "string") throw new Error(`body.file.${field} must be a string or null.`);
      file[field] = value;
    }
  }
  // The OpenAPI does not prohibit additional properties at either object level.
  return { ...body, name, file };
}

function deployBody(input: Record<string, unknown>): Record<string, unknown> {
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  const body = isRecord(input.body) ? input.body : {};
  if (body.projectId !== undefined) throw new Error("Use body.project_id (snake_case) for deployment, or pass the Vibe app id as resource_id.");
  const bodyId = body.project_id;
  const targetId = input.app_id;
  if (bodyId !== undefined) requiredString(bodyId, "body.project_id");
  if (targetId !== undefined) requiredString(targetId, "app_id");
  if (bodyId !== undefined && targetId !== undefined && bodyId !== targetId) {
    throw new Error("body.project_id conflicts with the Vibe app id supplied via resource_id/app_id.");
  }
  // Top-level project_id is Harness scope, never the Vibe deployment target.
  return { project_id: requiredString(bodyId ?? targetId, "Vibe app id (resource_id, params.app_id, or body.project_id)") };
}

const VIBE_SPACES_PATH = "/vibe-mode/v2/vibe-spaces";
const VIBE_SPACE_PATH = `${VIBE_SPACES_PATH}/{space_id}`;
const VIBE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const VIBE_ID_FIELDS = [
  "space_id",
  "app_id",
  "onboarding_id",
  "deployment_id",
  "workflow_id",
  "source_id",
  "source_version_id",
  "workload_id",
  "workload_version_id",
] as const;
const VIBE_SPACE_RESOLUTION_HINT =
  "pass space_id or configure HARNESS_ORG and HARNESS_PROJECT; create the project space in the Vibe UI";

type VibeEndpoint = Omit<EndpointSpec, "operationPolicy" | "userFixableStatuses">;

function vibeOperation(spec: VibeEndpoint, operationPolicy: OperationPolicy): EndpointSpec {
  return { ...spec, operationPolicy, userFixableStatuses: [403, 409] };
}

function vibeRead(spec: VibeEndpoint): EndpointSpec {
  return vibeOperation(spec, { risk: "read", retryPolicy: "safe" });
}

function vibeWrite(spec: VibeEndpoint, risk: "low_write" | "medium_write" | "high_write"): EndpointSpec {
  return vibeOperation(spec, { risk, retryPolicy: "do_not_retry" });
}

function validateVibeInput(requiredIds: readonly string[] = [], requiredStrings: readonly string[] = []) {
  return (input: Readonly<Record<string, unknown>>): void => {
    for (const field of VIBE_ID_FIELDS) {
      const value = input[field];
      if (value !== undefined && (typeof value !== "string" || !VIBE_ID_PATTERN.test(value))) {
        throw new Error(`${field} must be a 22-character base64url id.`);
      }
    }
    for (const field of requiredIds) {
      if (input[field] === undefined) throw new Error(`${field} must be a 22-character base64url id.`);
    }
    for (const field of requiredStrings) {
      if (typeof input[field] !== "string" || input[field].trim() === "") {
        throw new Error(`${field} must be a non-empty string.`);
      }
    }
  };
}

async function vibePreflightRequest<T>(
  ctx: PreflightContext,
  options: RequestOptions & { retryPolicy: NonNullable<RequestOptions["retryPolicy"]> },
): Promise<T> {
  try {
    return await ctx.client.request<T>({
      ...options,
      errorPath: options.path,
      headerBasedScoping: true,
      signal: ctx.signal,
    });
  } catch (err: unknown) {
    if (err instanceof HarnessApiError && [400, 403, 404, 409].includes(err.statusCode)) {
      throw new Error(err.message, { cause: err });
    }
    throw err;
  }
}

async function resolveVibeSpace(ctx: PreflightContext): Promise<void> {
  if (ctx.input.space_id !== undefined) return;
  const organizationId = ctx.input.org_id ?? ctx.registry.orgId;
  const projectId = ctx.input.project_id ?? ctx.registry.projectId;
  if (typeof organizationId !== "string" || organizationId === "" || typeof projectId !== "string" || projectId === "") {
    throw new Error(`org_id and project_id are required together; ${VIBE_SPACE_RESOLUTION_HINT}.`);
  }
  const page = await vibePreflightRequest<unknown>(ctx, {
    method: "GET",
    path: VIBE_SPACES_PATH,
    params: { organizationId, projectId },
    retryPolicy: "safe",
  });
  if (!isRecord(page) || !Array.isArray(page.content)) {
    throw new HarnessApiError("Unexpected Vibe space lookup response: content must be an array", 502);
  }
  if (page.content.length === 0) {
    throw new Error(`No Vibe space matches the configured org and project; ${VIBE_SPACE_RESOLUTION_HINT}.`);
  }
  if (page.content.length !== 1) {
    throw new Error(`Expected one Vibe space for the configured org and project, found ${page.content.length}; pass space_id explicitly.`);
  }
  const space = page.content[0];
  if (!isRecord(space) || typeof space.id !== "string" || !VIBE_ID_PATTERN.test(space.id)) {
    throw new HarnessApiError("Unexpected Vibe space lookup response: expected a valid space id", 502);
  }
  ctx.input.space_id = space.id;
}

const VIBE_CONFIG_ENVIRONMENTS = ["default", "preview", "production"] as const;
const VIBE_CONFIG_BLOCKS = ["appConfigs", "runtimeConfigs", "runtimeSecrets"] as const;
const VIBE_APP_CONFIG_KEYS = ["hpa", "resources", "replicas", "workloads"] as const;
const VIBE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const VIBE_SECRET_REFERENCE = /^(?:(?:account|org)\.)?[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function vibeHasExpressionOrControl(value: unknown): boolean {
  if (typeof value === "string") return value.includes("<+") || [...value].some(char => {
    const code = char.charCodeAt(0);
    return code <= 31 || (code >= 127 && code <= 159);
  });
  if (Array.isArray(value)) return value.some(vibeHasExpressionOrControl);
  if (isRecord(value)) return Object.entries(value).some(([key, child]) => vibeHasExpressionOrControl(key) || vibeHasExpressionOrControl(child));
  return false;
}

function vibeHasUnsafeInteger(value: unknown): boolean {
  if (typeof value === "number") return Number.isInteger(value) && !Number.isSafeInteger(value);
  if (Array.isArray(value)) return value.some(vibeHasUnsafeInteger);
  return isRecord(value) && Object.values(value).some(vibeHasUnsafeInteger);
}

function validateVibeConfigs(value: unknown): void {
  if (!isRecord(value)) throw new Error("configs must be an object keyed by default, preview, or production.");
  for (const [env, rawBlocks] of Object.entries(value)) {
    if (!(VIBE_CONFIG_ENVIRONMENTS as readonly string[]).includes(env)) {
      throw new Error(`configs.${env} is unknown; use default, preview, or production.`);
    }
    if (rawBlocks === null) continue;
    if (!isRecord(rawBlocks)) throw new Error(`configs.${env} must be an object with appConfigs, runtimeConfigs, or runtimeSecrets.`);
    for (const block of Object.keys(rawBlocks)) {
      if (!(VIBE_CONFIG_BLOCKS as readonly string[]).includes(block)) {
        throw new Error(`configs.${env}.${block} is unknown; use appConfigs, runtimeConfigs, or runtimeSecrets.`);
      }
    }
    const appConfigs = rawBlocks.appConfigs;
    if (appConfigs !== undefined && appConfigs !== null) {
      if (!isRecord(appConfigs)) throw new Error(`configs.${env}.appConfigs must be an object.`);
      for (const [key, child] of Object.entries(appConfigs)) {
        const path = `configs.${env}.appConfigs.${key}`;
        if (key === "size") throw new Error(`${path} is not supported; use hpa, resources, replicas, or workloads.`);
        if (!(VIBE_APP_CONFIG_KEYS as readonly string[]).includes(key)) {
          throw new Error(`${path} is unknown; use hpa, resources, replicas, or workloads.`);
        }
        if (child === null) throw new Error(`${path} must not be null.`);
        if (key === "replicas") {
          if (typeof child !== "number" || !Number.isSafeInteger(child) || child < 0) throw new Error(`${path} must be a non-negative whole number.`);
        } else if (!isRecord(child)) throw new Error(`${path} must be an object.`);
        if (vibeHasExpressionOrControl(child)) throw new Error(`${path} must not contain control characters or Harness expressions.`);
        if (vibeHasUnsafeInteger(child)) throw new Error(`${path} contains an integer too large to send exactly; use at most ${Number.MAX_SAFE_INTEGER}.`);
      }
    }
    const runtimeConfigs = rawBlocks.runtimeConfigs;
    if (runtimeConfigs !== undefined && runtimeConfigs !== null) {
      if (!isRecord(runtimeConfigs)) throw new Error(`configs.${env}.runtimeConfigs must be an object.`);
      const entries = Object.entries(runtimeConfigs);
      if (entries.length > 100) throw new Error(`configs.${env}.runtimeConfigs has more than 100 entries.`);
      for (const [name, child] of entries) {
        const path = `configs.${env}.runtimeConfigs.${name}`;
        if (!VIBE_ENV_NAME.test(name)) throw new Error(`${path} is not a valid environment variable name.`);
        if (child === null) {
          if (env === "default") throw new Error(`${path} must not be null in default.`);
          continue;
        }
        if (typeof child !== "string" || child.trim() === "" || child.length > 4096 || vibeHasExpressionOrControl(child)) {
          throw new Error(`${path} must be 1 to 4096 characters, with no control characters or Harness expressions.`);
        }
      }
    }
    const runtimeSecrets = rawBlocks.runtimeSecrets;
    if (runtimeSecrets !== undefined && runtimeSecrets !== null) {
      if (!isRecord(runtimeSecrets)) throw new Error(`configs.${env}.runtimeSecrets must be an object.`);
      const entries = Object.entries(runtimeSecrets);
      if (entries.length > 50) throw new Error(`configs.${env}.runtimeSecrets has more than 50 entries.`);
      for (const [name, reference] of entries) {
        const path = `configs.${env}.runtimeSecrets.${name}`;
        if (!VIBE_ENV_NAME.test(name)) throw new Error(`${path} is not a valid environment variable name.`);
        if (reference === null) {
          if (env === "default" || name === "VIBE_SAT_SECRET") throw new Error(`${path} must not be null.`);
          continue;
        }
        if (typeof reference !== "string" || !VIBE_SECRET_REFERENCE.test(reference)) {
          throw new Error(`${path} must be a Harness secret reference (<id>, org.<id>, or account.<id>); literal secret values are not accepted.`);
        }
      }
    }
  }
}

function validateVibeAppCreateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput()(input);
  if (!isRecord(input.body)) throw new Error("body must be a JSON object with a name.");
  requiredString(input.body.name, "body.name");
  if (input.body.description !== undefined && typeof input.body.description !== "string") throw new Error("body.description must be a string.");
}

function vibeAppCreateBody(input: Record<string, unknown>): Record<string, unknown> {
  validateVibeAppCreateInput(input);
  const body = objectBody(input);
  return {
    name: body.name,
    ...(body.description !== undefined ? { description: body.description } : {}),
    includeUpload: true,
    source: "zip",
  };
}

function vibeOnboardingSourceVersionId(input: Readonly<Record<string, unknown>>): string {
  const body = isRecord(input.body) ? input.body : {};
  const paramId = input.source_version_id;
  const bodyId = body.sourceVersionId ?? body.source_version_id;
  if (paramId !== undefined && bodyId !== undefined && paramId !== bodyId) {
    throw new Error("params.source_version_id conflicts with body.sourceVersionId.");
  }
  const id = paramId ?? bodyId;
  requiredString(id, "source_version_id");
  if (typeof id !== "string" || !VIBE_ID_PATTERN.test(id)) throw new Error("source_version_id must be a 22-character base64url id.");
  return id;
}

function validateVibeOnboardingInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  vibeOnboardingSourceVersionId(input);
  const body = isRecord(input.body) ? input.body : {};
  if (body.framework !== undefined) requiredString(body.framework, "body.framework");
  if (body.database !== undefined) requiredString(body.database, "body.database");
  if (body.configs !== undefined) validateVibeConfigs(body.configs);
}

function vibeOnboardingBody(input: Record<string, unknown>): Record<string, unknown> {
  validateVibeOnboardingInput(input);
  const body = isRecord(input.body) ? input.body : {};
  return {
    sourceVersionId: vibeOnboardingSourceVersionId(input),
    ...(body.framework !== undefined ? { framework: body.framework } : {}),
    ...(body.database !== undefined ? { database: body.database } : {}),
    ...(body.configs !== undefined ? { configs: body.configs } : {}),
  };
}

async function resumeVibeUpload(ctx: PreflightContext): Promise<void> {
  await resolveVibeSpace(ctx);
  const source = await vibePreflightRequest<unknown>(ctx, {
    method: "GET",
    path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}`
      .replace("{space_id}", encodePathSegment(String(ctx.input.space_id)))
      .replace("{app_id}", encodePathSegment(String(ctx.input.app_id)))
      .replace("{source_id}", encodePathSegment(String(ctx.input.source_id))),
    retryPolicy: "safe",
  });
  if (!isRecord(source) || !Array.isArray(source.versions)) {
    throw new HarnessApiError("Unexpected Vibe source response: versions must be an array", 502);
  }
  const receiving = source.versions
    .map((version, index) => ({ version, index }))
    .filter(({ version }) => isRecord(version) && version.status === "RECEIVING")
    .sort((a, b) => {
      const aNumber = isRecord(a.version) && typeof a.version.versionNumber === "number" ? a.version.versionNumber : -1;
      const bNumber = isRecord(b.version) && typeof b.version.versionNumber === "number" ? b.version.versionNumber : -1;
      return aNumber - bNumber || a.index - b.index;
    });
  const selected = receiving.at(-1)?.version;
  if (!isRecord(selected) || typeof selected.id !== "string" || !VIBE_ID_PATTERN.test(selected.id)) {
    throw new Error("No RECEIVING source version was found to resume; use prepare_upload only when no version is in progress.");
  }
  ctx.input.source_version_id = selected.id;
  ctx.input._vibe_version = selected;
}

function vibeGatePath(input: Record<string, unknown>): string {
  const base = `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}`;
  for (const field of ["space_id", "app_id", "onboarding_id"] as const) {
    if (typeof input[field] !== "string") throw new Error(`${field} must be a 22-character base64url id.`);
  }
  const route = input.gate === "security" ? "security-approvals" : input.gate === "publish" ? "approvals" : undefined;
  if (!route) throw new Error("gate must be publish or security.");
  return base
    .replace("{space_id}", encodePathSegment(String(input.space_id)))
    .replace("{app_id}", encodePathSegment(String(input.app_id)))
    .replace("{onboarding_id}", encodePathSegment(String(input.onboarding_id))) + `/${route}`;
}

function validateVibeGateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id", "onboarding_id"])(input);
  if (input.gate !== "publish" && input.gate !== "security") throw new Error("gate must be publish or security.");
}

function vibeApproveBody(): Record<string, unknown> {
  return { decision: "APPROVED" };
}

function vibeRejectBody(): Record<string, unknown> {
  return { decision: "REJECTED" };
}

const VIBE_CONFIRM_APP_NAME = "_vibe_confirm_app_name";

async function prefetchVibeAppName(ctx: PreflightContext): Promise<void> {
  if (typeof ctx.input.app_id !== "string") return;
  const lookup: Record<string, unknown> = { app_id: ctx.input.app_id };
  for (const key of ["space_id", "org_id", "project_id"]) if (ctx.input[key] !== undefined) lookup[key] = ctx.input[key];
  let app: unknown;
  try {
    app = await ctx.registry.dispatch(ctx.client, "vibe_app", "get", lookup, ctx.signal);
  } catch (error) {
    if (!(error instanceof HarnessApiError) || error.statusCode !== 404) throw error;
    app = await ctx.registry.dispatch(ctx.client, "vibe_app", "get", { ...lookup, include_all_owners: true }, ctx.signal);
  }
  if (isRecord(app) && typeof app.name === "string" && app.name.trim() !== "") ctx.input[VIBE_CONFIRM_APP_NAME] = app.name;
}

function vibeAppConfirmation(action: "onboard" | "approve" | "reject"): Pick<EndpointSpec, "confirmPrefetch" | "confirmNote"> {
  return {
    confirmPrefetch: prefetchVibeAppName,
    confirmNote: input => {
      const app = typeof input[VIBE_CONFIRM_APP_NAME] === "string" ? `"${String(input[VIBE_CONFIRM_APP_NAME])}"` : String(input.app_id);
      if (action === "onboard") return `Starts onboarding for Vibe app ${app}; a preview is built before any production gate is reached.`;
      const gate = input.gate === "security" ? "security" : "publish";
      if (action === "approve") return `Approves the ${gate} gate for Vibe app ${app}; onboarding continues, so poll its status for the next gate or outcome.`;
      return `Rejects the ${gate} gate for Vibe app ${app}; onboarding ends without publishing to production.`;
    },
  };
}

const vibeV2Resources: ResourceDefinition[] = [
  {
    resourceType: "vibe_space",
    displayName: "Vibe Space",
    description: "A Vibe Mode workspace anchored to one Harness project. Use its 22-character id as space_id for app and run reads.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["space_id"],
    searchAliases: ["vibe workspace", "vibe project space"],
    compactItem: vibeSpaceCompactItem,
    listFilterFields: [
      { name: "status", description: "Space lifecycle status.", enum: ["PROVISIONING", "ACTIVE", "FAILED"] },
      { name: "sort_by", description: "Sort by createdAt or id." },
      { name: "order", description: "Sort direction; used with sort_by.", enum: ["asc", "desc"] },
    ],
    operations: {
      list: vibeRead({
        method: "GET",
        path: VIBE_SPACES_PATH,
        queryParams: { status: "status", org_id: "organizationId", project_id: "projectId", sort_by: "sortBy", order: "order", page: "page", size: "size" },
        responseExtractor: vibeSpaceListExtract,
        description: "List Vibe spaces, optionally filtered to one org and project.",
      }),
      get: vibeRead({
        method: "GET",
        path: VIBE_SPACE_PATH,
        pathParams: { space_id: "space_id" },
        validateInput: validateVibeInput(["space_id"]),
        responseExtractor: vibeSpaceGetExtract,
        description: "Get one Vibe space by its 22-character id.",
      }),
    },
  },
  {
    resourceType: "vibe_app",
    displayName: "Vibe App",
    description: "An application in a Vibe space. Calls resolve space_id from the configured org/project when it is omitted.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id"],
    deepLinkTemplate: "/ng/account/{accountId}/all/vibe-mode/rvc/apps/{app_id}",
    compactItem: compactVibeApp,
    searchAliases: ["vibe application", "vibe versions", "vibe environments", "vibe workflow"],
    listFilterFields: [
      { name: "status", description: "App status or EXPIRING; comma-separated values are accepted.", enum: ["PROVISIONING", "DEPLOYING", "ADMIN_APPROVAL_WAITING", "ACTIVE", "FAILED", "STOPPED", "DEGRADED", "EXPIRING"] },
      { name: "created_by", description: "Creator id or email." },
      { name: "sort_by", description: "Sort by createdAt or updatedAt." },
      { name: "order", description: "Sort direction; used with sort_by.", enum: ["asc", "desc"] },
      { name: "include_all_owners", description: "Include apps created by anyone in the space.", type: "boolean" },
    ],
    operations: {
      create: vibeWrite({
        method: "POST",
        path: `${VIBE_SPACE_PATH}/apps`,
        pathParams: { space_id: "space_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeAppCreateInput,
        bodyBuilder: vibeAppCreateBody,
        responseExtractor: vibeAppCreateExtract,
        confirmNote: input => {
          const name = isRecord(input.body) && typeof input.body.name === "string" ? input.body.name : String(input.body);
          return `Creates Vibe app "${name}" with an initial zip upload; upload the source, then create its onboarding.`;
        },
        bodySchema: {
          description: "App display name and optional description. The initial ZIP source and upload are always requested.",
          fields: [
            { name: "name", type: "string", required: true, description: "App display name, up to 63 characters." },
            { name: "description", type: "string", required: false, description: "Optional app description, up to 512 characters." },
          ],
        },
        description: "Create an app and its first ZIP source version with a signed upload target.",
      }, "medium_write"),
      list: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps`,
        pathParams: { space_id: "space_id" },
        queryParams: { status: "status", created_by: "createdBy", sort_by: "sortBy", order: "order", include_all_owners: "includeOwnedByAll", page: "page", size: "size" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(),
        responseExtractor: vibeAppListExtract,
        description: "List apps in the resolved Vibe space. Apps that have not started their first onboarding can be omitted, so retain the app_id returned by create.",
      }),
      get: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        queryParams: { include_all_owners: "includeOwnedByAll" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id"]),
        responseExtractor: vibeAppGetExtract,
        description: "Get an app and its source and URLs. Use the versions action for current built and live version state.",
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "include_all_owners", required: false, description: "Read an app created by anyone in the space; requires the same admin permission as the all-owner list." },
        ] },
      }),
    },
    executeActions: {
      prepare_upload: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}/versions`,
          pathParams: { space_id: "space_id", app_id: "app_id", source_id: "source_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "source_id"]),
          responseExtractor: vibePrepareUploadExtract,
          bodySchema: { description: "No request body; app and source ids are path parameters.", fields: [] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_id", required: true, description: "22-character ZIP source id returned by app create." },
        ] },
        actionDescription: "Create the next ZIP source version and return its signed upload target. Does not deploy it.",
      },
      resume_upload: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}/versions/{source_version_id}/upload-url`,
          pathParams: { space_id: "space_id", app_id: "app_id", source_id: "source_id", source_version_id: "source_version_id" },
          preflight: resumeVibeUpload,
          validateInput: validateVibeInput(["app_id", "source_id"]),
          responseExtractor: vibeResumeUploadExtract,
          bodySchema: { description: "No request body; the newest RECEIVING version is selected by the source read.", fields: [] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_id", required: true, description: "22-character ZIP source id whose newest RECEIVING version is resumed." },
        ] },
        actionDescription: "Read the source, select its newest RECEIVING version, and return a fresh signed upload target.",
      },
      complete_upload: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}/versions/{source_version_id}/upload-complete`,
          pathParams: { space_id: "space_id", app_id: "app_id", source_id: "source_id", source_version_id: "source_version_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "source_id", "source_version_id"]),
          responseExtractor: vibeCompleteUploadExtract,
          bodySchema: { description: "No request body; app, source, and version ids are path parameters.", fields: [] },
          skipDeepLink: true,
        }, "low_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_id", required: true, description: "22-character ZIP source id." },
          { name: "source_version_id", required: true, description: "22-character uploaded source version id." },
        ] },
        actionDescription: "Check the uploaded ZIP in storage and require READY; rejected uploads return their failure details.",
      },
      detect_framework: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}/summary`,
          pathParams: { space_id: "space_id", app_id: "app_id", source_id: "source_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "source_id"]),
          responseExtractor: vibeFrameworkDetectExtract,
          bodySchema: { description: "No request body; detection uses the source's newest version.", fields: [] },
          skipDeepLink: true,
        }, "low_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_id", required: true, description: "22-character source id to inspect." },
        ] },
        actionDescription: "Start source framework detection without waiting. While PENDING, poll framework_status; calling this again restarts a FAILED detection.",
      },
      framework_status: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/sources/{source_id}/summary`,
          pathParams: { space_id: "space_id", app_id: "app_id", source_id: "source_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "source_id"]),
          responseExtractor: vibeFrameworkDetectExtract,
          skipDeepLink: true,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_id", required: true, description: "22-character source id passed to detect_framework." },
        ] },
        actionDescription: "Read the detection started by detect_framework. Returns the single detected framework, or advises omitting framework when it FAILED or is ambiguous.",
      },
      summary: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/summary`,
          pathParams: { space_id: "space_id" },
          queryParams: { include_all_owners: "includeOwnedByAll" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(),
          responseExtractor: vibeAppSummaryExtract,
          skipDeepLink: true,
        }),
        actionDescription: "Count apps by lifecycle status in the resolved space.",
      },
      versions: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/versions`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          queryParams: { page: "page", size: "size" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id"]),
          responseExtractor: vibeAppVersionsExtract,
          skipDeepLink: true,
        }),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "List built app versions with live/preview flags and related run ids.",
      },
      environments: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/environments`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          queryParams: { page: "page", size: "size" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id"]),
          responseExtractor: vibeAppEnvironmentsExtract,
          skipDeepLink: true,
        }),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "List preview and production environment ids, hosts, and expiry times.",
      },
      workflow_status: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/workflow/{workflow_id}/status`,
          pathParams: { space_id: "space_id", workflow_id: "workflow_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["workflow_id"]),
          responseExtractor: vibeWorkflowStatusExtract,
          skipDeepLink: true,
        }),
        paramsSchema: { fields: [{ name: "workflow_id", required: true, description: "22-character workflow run id returned by an app operation." }] },
        actionDescription: "Read the status and stage states of an app operation workflow.",
      },
    },
  },
  {
    resourceType: "vibe_onboarding",
    displayName: "Vibe Onboarding",
    description: "The first build and deployment run for a Vibe app. Create it from an uploaded source, then read progress and decide gates explicitly.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id", "onboarding_id"],
    compactItem: compactVibeOnboarding,
    searchAliases: ["vibe first deployment", "vibe build logs", "vibe onboarding status"],
    operations: {
      create: vibeWrite({
        method: "POST",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeOnboardingInput,
        bodyBuilder: vibeOnboardingBody,
        responseExtractor: vibeOnboardingCreateExtract,
        ...vibeAppConfirmation("onboard"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "source_version_id", required: false, description: "22-character source version id; body.sourceVersionId is also accepted." },
        ] },
        bodySchema: {
          description: "Source version and optional framework, database, and initial environment configs.",
          fields: [
            { name: "sourceVersionId", type: "string", required: true, description: "22-character uploaded source version id; params.source_version_id is also accepted." },
            { name: "framework", type: "string", required: false, description: "Optional detected preset: vite, nextjs, cra, sveltekit, or static.", enum: ["vite", "nextjs", "cra", "sveltekit", "static"] },
            { name: "database", type: "string", required: false, description: "Optional supported database id from the source summary." },
            { name: "configs", type: "object", required: false, description: "Initial config by default, preview, or production, stored only on the first onboarding. Blocks: appConfigs (hpa/resources/replicas/workloads), runtimeConfigs, runtimeSecrets (references only). Later changes require vibe_app_config.update, not another onboarding create." },
          ],
        },
        description: "Start first onboarding once. PENDING_UPLOAD means to make a separate identical create call after upload. Config is stored only on the first onboarding; later changes require vibe_app_config.update.",
      }, "high_write"),
      list: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        queryParams: { page: "page", size: "size" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id"]),
        responseExtractor: vibeOnboardingListExtract,
        description: "List onboarding runs for an app.",
      }),
      get: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}`,
        pathParams: { space_id: "space_id", app_id: "app_id", onboarding_id: "onboarding_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id", "onboarding_id"]),
        responseExtractor: vibeOnboardingGetExtract,
        description: "Get one onboarding run and its stage progress.",
      }),
    },
    executeActions: {
      approve: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/approvals`,
          pathBuilder: vibeGatePath,
          preflight: resolveVibeSpace,
          validateInput: validateVibeGateInput,
          bodyBuilder: vibeApproveBody,
          responseExtractor: vibeGateDecisionExtract,
          bodySchema: { description: "The approve action fixes the decision; params.gate selects the route.", fields: [{ name: "decision", type: "string", required: true, description: "Always APPROVED.", enum: ["APPROVED"] }] },
          ...vibeAppConfirmation("approve"),
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
          { name: "gate", required: true, description: "publish uses approvals; security uses security-approvals." },
        ] },
        actionDescription: "Record APPROVED once at the selected onboarding gate, then poll status for the result.",
      },
      reject: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/approvals`,
          pathBuilder: vibeGatePath,
          preflight: resolveVibeSpace,
          validateInput: validateVibeGateInput,
          bodyBuilder: vibeRejectBody,
          responseExtractor: vibeGateDecisionExtract,
          bodySchema: { description: "The reject action fixes the decision; params.gate selects the route.", fields: [{ name: "decision", type: "string", required: true, description: "Always REJECTED.", enum: ["REJECTED"] }] },
          ...vibeAppConfirmation("reject"),
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
          { name: "gate", required: true, description: "publish uses approvals; security uses security-approvals." },
        ] },
        actionDescription: "Record REJECTED once at the selected onboarding gate, ending it without production publication.",
      },
      status: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/status`,
          pathParams: { space_id: "space_id", app_id: "app_id", onboarding_id: "onboarding_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "onboarding_id"]),
          responseExtractor: vibeOnboardingStatusExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
        ] },
        actionDescription: "Read onboarding stages, preview readiness, failures, and the current approval gate. Read vibe_app get for preview and production URLs.",
      },
      logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/stage/{stage_key}/logs`,
          pathParams: { space_id: "space_id", app_id: "app_id", onboarding_id: "onboarding_id", stage_key: "stage_key" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "onboarding_id"], ["stage_key"]),
          responseExtractor: vibeStageLogsExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
          { name: "stage_key", required: true, description: "Stage key such as BUILD, PREVIEW, SECURITY, PUBLISH_GATE, or PUBLISH." },
        ] },
        actionDescription: "Read the last 200 lines for one onboarding stage; use download_logs for the archive.",
      },
      download_logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/logs/download`,
          pathParams: { space_id: "space_id", app_id: "app_id", onboarding_id: "onboarding_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "onboarding_id"]),
          responseExtractor: vibeLogsDownloadExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
        ] },
        actionDescription: "Get the state and signed link for this onboarding run's log archive; later production-publish logs are not included.",
      },
    },
  },
  {
    resourceType: "vibe_deployment",
    displayName: "Vibe Deployment",
    description: "A deployment of an existing Vibe app version. Use status for stages and approval gates; read bounded logs by app and deployment id.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id", "deployment_id"],
    compactItem: compactVibeDeployment,
    searchAliases: ["vibe deployment status", "vibe deployment logs", "vibe approval gate"],
    listFilterFields: [
      { name: "kind", description: "Deployment kind; comma-separated values are accepted.", enum: ["DEPLOY_VERSION", "APPLY_SETTINGS", "NEW_VERSION"] },
      { name: "sort_by", description: "Sort by createdAt." },
      { name: "order", description: "Sort direction; used with sort_by.", enum: ["asc", "desc"] },
    ],
    operations: {
      list: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        queryParams: { kind: "kind", sort_by: "sortBy", order: "order", page: "page", size: "size" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id"]),
        responseExtractor: vibeDeploymentListExtract,
        description: "List deployments for an app; an empty result remains an empty list. Use status for stages and approval gates.",
      }),
      get: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}`,
        pathParams: { space_id: "space_id", app_id: "app_id", deployment_id: "deployment_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id", "deployment_id"]),
        responseExtractor: vibeDeploymentGetExtract,
        description: "Get one deployment. Use the status action for stages and the current approval gate.",
      }),
    },
    executeActions: {
      status: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/status`,
          pathParams: { space_id: "space_id", app_id: "app_id", deployment_id: "deployment_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "deployment_id"]),
          responseExtractor: vibeDeploymentStatusExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
        ] },
        actionDescription: "Read deployment stages, version metadata, failures, and the current approval gate. Read vibe_app get for preview and production URLs.",
      },
      logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/stage/{stage_key}/logs`,
          pathParams: { space_id: "space_id", app_id: "app_id", deployment_id: "deployment_id", stage_key: "stage_key" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "deployment_id"], ["stage_key"]),
          responseExtractor: vibeStageLogsExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
          { name: "stage_key", required: true, description: "Stage key such as BUILD, PREVIEW, SECURITY, PUBLISH_GATE, or PUBLISH." },
        ] },
        actionDescription: "Read the last 200 lines for one deployment stage; use download_logs for the archive.",
      },
      download_logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/logs/download`,
          pathParams: { space_id: "space_id", app_id: "app_id", deployment_id: "deployment_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id", "deployment_id"]),
          responseExtractor: vibeLogsDownloadExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
        ] },
        actionDescription: "Get the state and signed link for this deployment run's log archive; later production-publish logs are not included.",
      },
    },
  },
];

export const vibeToolset: ToolsetDefinition = {
  name: "vibe",
  displayName: "Vibe",
  description: "Vibe Mode v2 space, app, onboarding, and deployment reads plus first-onboarding writes, alongside the legacy Vibe Orchestrator BFF flow.",
  optIn: true,
  resources: [
    ...vibeV2Resources,
    {
      resourceType: "vibe_project",
      displayName: "Vibe Project",
      description: "Create a Vibe Source + App from a registered JSON import mode, or prepare a direct upload. Import and prepare do not deploy; call the deploy action separately. These app IDs are not Harness project identifiers.",
      toolset: "vibe",
      scope: "account",
      headerBasedScoping: true,
      identifierFields: ["app_id"],
      searchAliases: ["vibe app", "vibe import", "zip upload", "github import", "vibe deploy"],
      relatedResources: [{ resourceType: "vibe_app_lifecycle", relationship: "deployment progress", description: "Read lifecycle progress using the app id returned by import (id) or prepare (projectId)." }],
      executeHint: "JSON import: harness_create with mode and its backend-specific fields, then deploy using the returned id. ZIP upload: prepare, upload file bytes to the returned uploadUrl using its method and headers, then deploy using projectId. For a source directory, the coding agent first archives the intended local workspace files into a ZIP (including intended uncommitted edits, excluding credentials, .git, dependencies, and generated artifacts), then uses the ZIP flow. A directory path is not transferable source content, and the hosted MCP server cannot read the caller's filesystem. Preserve signed URLs exactly; upload is an external storage request without Harness authorization headers. Deploy is a separate write operation.",
      diagnosticHint: "Use the Vibe app id, not a Harness project identifier. A 409 means no source is ready; a 422 may mean the prepared upload session is missing. Complete the signed upload before deploy. The supplied contract has no project list/get/update/delete endpoints; use vibe_app_lifecycle for status.",
      operations: {
        create: {
          method: "POST",
          path: "/vibe/v1/projects/import",
          bodyBuilder: importBody,
          responseExtractor: vibeProjectExtract,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          description: "Import from a registered JSON mode, creating a Source + App without deploying it.",
          bodySchema: {
            description: "JSON import envelope. Additional mode-specific fields are passed through and validated by the backend; this OpenAPI does not define their shapes. ZIP uploads use prepare instead.",
            fields: [{ name: "mode", type: "string", required: true, description: "Registered non-empty import mode, for example github_link or github_connector. Provide the extra fields required by that mode alongside mode." }],
          },
        },
      },
      executeActions: {
        prepare: {
          method: "POST",
          path: "/vibe/v1/projects/prepare",
          bodyBuilder: prepareBody,
          responseExtractor: vibePrepareExtract,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          actionDescription: "Create a Source + App and obtain signed file upload targets. Returns projectId, sourceId, and upload metadata; does not upload bytes or deploy.",
          bodySchema: {
            description: "Project name and metadata for the file to upload. Additional fields are preserved for backend validation. After prepare, upload directly to object storage, then deploy separately.",
            fields: [
              { name: "name", type: "string", required: true, description: "Vibe app name." },
              { name: "file", type: "object", required: true, description: "Upload file metadata (snake_case).", fields: [
                { name: "path", type: "string", required: true, description: "File path/name for the upload, such as app.zip." },
                { name: "size_bytes", type: "number", required: false, description: "Non-negative integer file size in bytes, or null. Zero is preserved." },
                { name: "content_type", type: "string", required: false, description: "File MIME type, or null." },
                { name: "md5", type: "string", required: false, description: "File checksum when available, or null." },
              ] },
            ],
          },
        },
        deploy: {
          method: "POST",
          path: "/vibe/v1/projects/deploy",
          bodyBuilder: deployBody,
          responseExtractor: vibeExecutionExtract,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          actionDescription: "Trigger the ship flow for the app's latest source. Publishes a receiving source inline first. This starts deployment and must be requested separately after import or upload.",
          paramsSchema: { fields: [{ name: "app_id", required: false, description: "Vibe app id, alternatively supplied as resource_id or body.project_id. Never use the top-level Harness project_id scope field for this id." }] },
          bodySchema: {
            description: "Deployment target. resource_id/params.app_id may supply the same id when body is omitted. The wire field is project_id, even though prepare returns projectId.",
            fields: [{ name: "project_id", type: "string", required: true, description: "Vibe app id from import.id or prepare.projectId, alternatively resolved from resource_id/params.app_id." }],
          },
        },
      },
    },
    {
      resourceType: "vibe_app_lifecycle",
      displayName: "Vibe App Lifecycle",
      description: "Current Vibe app, latest deployment execution, stages, substeps, preview/production URLs, and failure details. Uses the Vibe app UUID, not a Harness project id.",
      toolset: "vibe",
      scope: "account",
      headerBasedScoping: true,
      identifierFields: ["app_id"],
      searchAliases: ["vibe progress", "vibe preview", "vibe logs", "vibe lifecycle events"],
      relatedResources: [{ resourceType: "vibe_project", relationship: "app", description: "Import/prepare an app and explicitly deploy it before monitoring lifecycle progress." }],
      diagnosticHint: "A 404 means the app UUID does not resolve for this connection. Poll get for authoritative current progress; event batches are transient diffs, with no replay cursor documented by this API.",
      operations: {
        get: {
          method: "GET",
          path: "/vibe/v1/apps/{app_id}/lifecycle",
          pathParams: { app_id: "app_id" },
          responseExtractor: vibeLifecycleExtract,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          description: "Read the latest lifecycle snapshot including stages, failures, and preview readiness.",
        },
      },
      executeActions: {
        events: {
          method: "GET",
          path: "/vibe/v1/apps/{app_id}/lifecycle/events",
          pathParams: { app_id: "app_id" },
          headers: { Accept: "text/event-stream" },
          responseType: "sse",
          sseLimits: { maxEvents: 20, durationMs: 5000, maxBytes: 1_048_576 },
          responseExtractor: vibeLifecycleEventsExtract,
          operationPolicy: { risk: "read", retryPolicy: "do_not_retry" },
          paramsSchema: { fields: [{ name: "app_id", required: true, description: "Vibe app UUID. Supply as resource_id or params.app_id; resource_id resolves this required path identifier." }] },
          actionDescription: "Read a bounded SSE batch: up to 20 JSON events over 5 seconds after connection, capped at 1 MiB and subject to the connection's HTTP timeout. Returns events and stop_reason; no connection retries, automatic reconnect, or replay. Use get for a complete snapshot.",
        },
      },
    },
  ],
};
