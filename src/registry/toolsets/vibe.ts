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
  vibeAppSummaryExtract,
  vibeAppVersionsExtract,
  vibeAppEnvironmentsExtract,
  vibeWorkflowStatusExtract,
  vibeOnboardingListExtract,
  vibeOnboardingGetExtract,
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
    description: "An application in a Vibe space. Reads resolve space_id from the configured org/project when it is omitted.",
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
    description: "The first build and deployment run for a Vibe app. Read its stages, failures, and bounded logs by app and onboarding id.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id", "onboarding_id"],
    compactItem: compactVibeOnboarding,
    searchAliases: ["vibe first deployment", "vibe build logs", "vibe onboarding status"],
    operations: {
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
  description: "Vibe Mode v2 space, app, onboarding, and deployment reads, alongside the legacy Vibe Orchestrator BFF flow.",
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
