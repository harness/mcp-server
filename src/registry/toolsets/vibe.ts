import type { EndpointSpec, OperationPolicy, PreflightContext, ResourceDefinition, ToolsetDefinition } from "../types.js";
import {
  vibeSpaceCompactItem,
  vibeSpaceListExtract,
  vibeSpaceGetExtract,
  vibeAppListExtract,
  vibeAppGetExtract,
  vibeAppDeleteExtract,
  vibeAppCreateExtract,
  vibePrepareUploadExtract,
  vibeResumeUploadExtract,
  vibeCompleteUploadExtract,
  vibeFrameworkDetectExtract,
  vibeAppSummaryExtract,
  vibeAppVersionsExtract,
  vibeAppConfigExtract,
  vibeAppDeployExtract,
  vibeAppEnvironmentsExtract,
  vibeAppPauseExtract,
  vibeAppScaleExtract,
  vibeAppSubdomainExtract,
  vibeWorkflowStatusExtract,
  vibeOnboardingListExtract,
  vibeOnboardingGetExtract,
  vibeOnboardingCreateExtract,
  vibeDeploymentGateDecisionExtract,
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
import { objectBody, requiredString, VIBE_ID_PATTERN, VIBE_SPACE_PATH, VIBE_SPACES_PATH, validateVibeInput, vibePreflightRequest, resolveVibeSpace } from "../../utils/vibe-shared.js";
import { HarnessApiError } from "../../utils/errors.js";
import { encodePathSegment } from "../../utils/path.js";
import { validateVibeConfigs, validateVibeConfigGetInput, validateVibeConfigUpdateInput, getVibeConfigPreflight, updateVibeConfigPreflight, redeployVibeLiveVersionPreflight } from "../../utils/vibe-config.js";

type VibeEndpoint = Omit<EndpointSpec, "operationPolicy" | "userFixableStatuses">;

function vibeOperation(spec: VibeEndpoint, operationPolicy: OperationPolicy): EndpointSpec {
  return { ...spec, operationPolicy, userFixableStatuses: [403, 409] };
}

function vibeRead(spec: VibeEndpoint): EndpointSpec {
  return vibeOperation(spec, { risk: "read", retryPolicy: "safe" });
}

function vibeWrite(spec: VibeEndpoint, risk: "low_write" | "medium_write" | "high_write" | "destructive"): EndpointSpec {
  return vibeOperation(spec, { risk, retryPolicy: "do_not_retry" });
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

function validateVibeAppUpdateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  const body = objectBody(input);
  if (body.name !== undefined) {
    const name = requiredString(body.name, "body.name");
    if (name.length > 63) throw new Error("body.name must be at most 63 characters.");
  }
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") throw new Error("body.description must be a string or null.");
    if (body.description.length > 512) throw new Error("body.description must be at most 512 characters.");
  }
}

function vibeAppUpdateBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = objectBody(input);
  if (body.description === null) body.description = "";
  validateVibeAppUpdateInput(input);
  return {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.description !== undefined ? { description: body.description } : {}),
  };
}

function vibeDeploySourceVersionId(input: Readonly<Record<string, unknown>>): string | undefined {
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  const body = isRecord(input.body) ? input.body : {};
  const paramId = input.source_version_id;
  const bodyId = body.sourceVersionId ?? body.source_version_id;
  if (paramId !== undefined && bodyId !== undefined && paramId !== bodyId) {
    throw new Error("params.source_version_id conflicts with body.sourceVersionId.");
  }
  const id = paramId ?? bodyId;
  if (id === undefined || id === null) return undefined;
  requiredString(id, "source_version_id");
  if (typeof id !== "string" || !VIBE_ID_PATTERN.test(id)) throw new Error("source_version_id must be a 22-character base64url id.");
  return id;
}

function validateVibeDeployInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeDeploySourceVersionId(input);
}

function vibeDeployBody(input: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = vibeDeploySourceVersionId(input);
  return id === undefined ? undefined : { sourceVersionId: id };
}

function vibeWorkloadVersionId(input: Readonly<Record<string, unknown>>): string {
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  const body = isRecord(input.body) ? input.body : {};
  const paramId = input.workload_version_id;
  const bodyId = body.workloadVersionId ?? body.workload_version_id;
  if (paramId !== undefined && bodyId !== undefined && paramId !== bodyId) {
    throw new Error("params.workload_version_id conflicts with body.workloadVersionId.");
  }
  const id = paramId ?? bodyId;
  requiredString(id, "workload_version_id");
  if (typeof id !== "string" || !VIBE_ID_PATTERN.test(id)) throw new Error("workload_version_id must be a 22-character base64url id.");
  return id;
}

function validateVibeDeploymentCreateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeWorkloadVersionId(input);
}

function vibeDeploymentCreateBody(input: Record<string, unknown>): Record<string, unknown> {
  return { workloadVersionId: vibeWorkloadVersionId(input) };
}

function validateVibeRedeployInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  if (input.resource_id !== undefined && input.app_id !== input.resource_id) {
    throw new Error("redeploy requires resource_id and params.app_id to identify the same app.");
  }
  if (input.workload_version_id !== undefined) throw new Error("redeploy selects the live version; do not supply workload_version_id.");
  if (input.body !== undefined && (!isRecord(input.body) || Object.keys(input.body).length > 0)) {
    throw new Error("redeploy accepts no body; it uses the live version and current saved config.");
  }
}

function vibeDeploymentCreatePath(input: Record<string, unknown>): string {
  return `${VIBE_SPACE_PATH}/apps/{app_id}/deployments`
    .replace("{space_id}", encodePathSegment(String(input.space_id)))
    .replace("{app_id}", encodePathSegment(String(input.app_id)));
}

const VIBE_SCALE_SIZES = ["SMALL", "MEDIUM", "LARGE", "XLARGE"] as const;

function vibeScaleSize(input: Readonly<Record<string, unknown>>): string {
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  const body = isRecord(input.body) ? input.body : {};
  const value = input.size ?? body.size;
  requiredString(value, "size");
  if (typeof value !== "string") throw new Error("size must be SMALL, MEDIUM, LARGE, or XLARGE.");
  const size = value.trim().toUpperCase();
  if (!(VIBE_SCALE_SIZES as readonly string[]).includes(size)) throw new Error("size must be SMALL, MEDIUM, LARGE, or XLARGE.");
  return size;
}

function validateVibeScaleInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeScaleSize(input);
}

function vibeScaleBody(input: Record<string, unknown>): Record<string, unknown> {
  return { size: vibeScaleSize(input) };
}

const VIBE_SUBDOMAIN_PATTERN = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

function vibeSubdomain(input: Readonly<Record<string, unknown>>): string {
  if (input.body !== undefined && !isRecord(input.body)) throw new Error("body must be a JSON object.");
  const body = isRecord(input.body) ? input.body : {};
  const value = input.subdomain ?? body.subdomain;
  requiredString(value, "subdomain");
  if (typeof value !== "string" || value.length > 26 || !VIBE_SUBDOMAIN_PATTERN.test(value)) {
    throw new Error("subdomain must be at most 26 lowercase letters, digits, or hyphens, start with a letter, and end with a letter or digit.");
  }
  return value;
}

function validateVibeSubdomainInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeSubdomain(input);
}

function vibeSubdomainBody(input: Record<string, unknown>): Record<string, unknown> {
  return { subdomain: vibeSubdomain(input) };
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

function vibeGatePath(kind: "onboarding" | "deployment", input: Record<string, unknown>): string {
  const idField = kind === "deployment" ? "deployment_id" : "onboarding_id";
  const base = `${VIBE_SPACE_PATH}/apps/{app_id}/${kind === "deployment" ? "deployments/{deployment_id}" : "onboardings/{onboarding_id}"}`;
  for (const field of ["space_id", "app_id", idField] as const) {
    if (typeof input[field] !== "string") throw new Error(`${field} must be a 22-character base64url id.`);
  }
  const route = input.gate === "security" ? "security-approvals" : input.gate === "publish" ? "approvals" : undefined;
  if (!route) throw new Error("gate must be publish or security.");
  return base
    .replace("{space_id}", encodePathSegment(String(input.space_id)))
    .replace("{app_id}", encodePathSegment(String(input.app_id)))
    .replace(`{${idField}}`, encodePathSegment(String(input[idField]))) + `/${route}`;
}

function vibeLogsDownloadPath(kind: "onboarding" | "deployment", input: Record<string, unknown>): string {
  const idField = kind === "deployment" ? "deployment_id" : "onboarding_id";
  const base = `${VIBE_SPACE_PATH}/apps/{app_id}/${kind === "deployment" ? "deployments/{deployment_id}" : "onboardings/{onboarding_id}"}`;
  for (const field of ["space_id", "app_id", idField] as const) requiredString(input[field], field);
  let path = base
    .replace("{space_id}", encodePathSegment(String(input.space_id)))
    .replace("{app_id}", encodePathSegment(String(input.app_id)))
    .replace(`{${idField}}`, encodePathSegment(String(input[idField])));
  if (input.stage_key !== undefined) path += `/stage/${encodePathSegment(requiredString(input.stage_key, "stage_key"))}/logs/download`;
  else path += "/logs/download";
  return path;
}

function validateVibeLogsDownloadInput(kind: "onboarding" | "deployment", input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id", kind === "deployment" ? "deployment_id" : "onboarding_id"])(input);
  if (input.stage_key !== undefined) requiredString(input.stage_key, "stage_key");
}

function validateVibeGateInput(kind: "onboarding" | "deployment", input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id", kind === "deployment" ? "deployment_id" : "onboarding_id"])(input);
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

type VibeAppConfirmationAction = "onboard" | "approve" | "reject" | "deployment_approve" | "deployment_reject" | "deploy" | "deploy_version" | "redeploy" | "rollback" | "pause" | "resume" | "scale" | "set_subdomain" | "config_update" | "update" | "delete";

function vibeAppConfirmation(action: VibeAppConfirmationAction): Pick<EndpointSpec, "confirmPrefetch" | "confirmNote"> {
  return {
    confirmPrefetch: prefetchVibeAppName,
    confirmNote: input => {
      const app = typeof input[VIBE_CONFIRM_APP_NAME] === "string" ? `"${String(input[VIBE_CONFIRM_APP_NAME])}"` : String(input.app_id);
      if (action === "onboard") return `Starts onboarding for Vibe app ${app}; a preview is built before any production gate is reached.`;
      if (action === "deployment_approve" || action === "deployment_reject") {
        const gate = input.gate === "security" ? "security" : "publish";
        const deployment = String(input.deployment_id ?? input.resource_id);
        if (action === "deployment_approve") return `Approves the ${gate} gate for deployment ${deployment} of Vibe app ${app}; deployment continues, so poll its status for the next gate or outcome.`;
        return `Rejects the ${gate} gate for deployment ${deployment} of Vibe app ${app}; deployment ends without publishing that version to production.`;
      }
      if (action === "approve" || action === "reject") {
        const gate = input.gate === "security" ? "security" : "publish";
        if (action === "approve") return `Approves the ${gate} gate for Vibe app ${app}; onboarding continues, so poll its status for the next gate or outcome.`;
        return `Rejects the ${gate} gate for Vibe app ${app}; onboarding ends without publishing to production.`;
      }
      if (action === "deploy") {
        const source = vibeDeploySourceVersionId(input);
        return `Requests ${source === undefined ? "the newest source" : `source ${source}`} for Vibe app ${app} using the current saved config; an unchanged version follows its existing run, and a new run waits at its approval gate.`;
      }
      if (action === "deploy_version") return `Deploys built version ${vibeWorkloadVersionId(input)} of Vibe app ${app} using the current saved config; the run waits at its production approval gate.`;
      if (action === "redeploy") return `Redeploys the current live version of Vibe app ${app} using the current saved config at deployment creation; the run may require security and production approval gates.`;
      if (action === "rollback") return `Rolls back Vibe app ${app} to its previous successful version using the current saved config; the run waits at its production approval gate.`;
      if (action === "pause") return `Immediately pauses Vibe app ${app}, scales its current releases to zero, discards custom HPA/replica overrides, and applies saved config changes to preview and production without an approval gate.`;
      if (action === "resume") return `Immediately resumes Vibe app ${app} with backend-managed autoscaling, discards custom HPA/replica overrides, and applies saved config changes to preview and production without an approval gate.`;
      if (action === "scale") return `Immediately changes the resource size of Vibe app ${app} to ${vibeScaleSize(input)} and applies any saved config changes to preview and production without an approval gate.`;
      if (action === "set_subdomain") return `Changes the subdomain of Vibe app ${app} to ${vibeSubdomain(input)}; its preview and production URLs change when the workflow succeeds.`;
      if (action === "config_update") {
        const isFullReplacement = input.patches !== undefined || (isRecord(input.body) && input.body.env !== undefined && input.body.revision !== undefined);
        if (isFullReplacement) {
          return `Replaces the entire ${String(input.env)} config for Vibe app ${app} using the prepared revision; omitted blocks are removed and stale replacement fails without merge or retry. No deployment is started by this call.`;
        }
        return `Saves the ${String(input.env)} config for Vibe app ${app} by merging the requested changes into the latest saved config after approval; no deployment is started by this call, and concurrent changes may be included. A later deploy, rollback, scale, pause, or resume can apply the saved config.`;
      }
      if (action === "update") return `Updates the display metadata of Vibe app ${app}; no source or runtime settings are changed.`;
      return `Archives Vibe app ${app}, removing it and its sources, workloads, onboarding runs, and deployments from normal reads. Version lists omit archived apps.`;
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
    description: "An application in a Vibe space. Calls resolve space_id to the account's Vibe space when it is omitted.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id"],
    deepLinkTemplate: "/ng/account/{accountId}/all/vibe-mode/rvc/apps/{app_id}",
    compactItem: compactVibeApp,
    codeSpec: { format: "json", writeShape: "root_object" },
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
        description: "Create an app and its first ZIP source version with a signed upload target. Before creating, read any `.harness/vibeapp.yaml`; if a link already exists, ask before replacing it and send no create on decline. After success, write exactly `space_id`, `app_id`, and `source_id` to that file at the Git project root. Do not change `.gitignore`.",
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
      update: vibeWrite({
        method: "PATCH",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeAppUpdateInput,
        bodyBuilder: vibeAppUpdateBody,
        responseExtractor: vibeAppGetExtract,
        ...vibeAppConfirmation("update"),
        bodySchema: {
          description: "Display fields to change; omitted fields stay unchanged.",
          fields: [
            { name: "name", type: "string", required: false, description: "Non-blank display name, up to 63 characters." },
            { name: "description", type: "string", required: false, description: "New description, up to 512 characters; an empty string clears it." },
          ],
        },
        description: "Update an app's display name or description without changing its source or runtime settings.",
      }, "low_write"),
      delete: vibeWrite({
        method: "DELETE",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeInput(["app_id"]),
        responseExtractor: vibeAppDeleteExtract,
        ...vibeAppConfirmation("delete"),
        description: "Archive an app, removing it and its source, workload, onboarding, and deployment records from normal reads. Version lists omit archived apps.",
      }, "destructive"),
    },
    executeActions: {
      deploy: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/versions`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeDeployInput,
          bodyBuilder: vibeDeployBody,
          responseExtractor: vibeAppDeployExtract,
          ...vibeAppConfirmation("deploy"),
          bodySchema: {
            description: "Optional ZIP source version. Omit it to use the newest READY ZIP version or the Git source's current HEAD.",
            fields: [{ name: "sourceVersionId", type: "string", required: false, description: "22-character uploaded ZIP source version id; params.source_version_id is also accepted. Git apps must omit it." }],
          },
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "source_version_id", required: false, description: "Optional 22-character ZIP source version id; omit for newest READY ZIP or Git HEAD." },
        ] },
        actionDescription: "Build and deploy a new source version once using the current saved config, or follow the existing deployment/onboarding when nothing new starts.",
      },
      rollback: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/rollback`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id"]),
          responseExtractor: vibeDeploymentGetExtract,
          ...vibeAppConfirmation("rollback"),
          bodySchema: { description: "No request body; the backend selects the previous successful version.", fields: [] },
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "Start one rollback to the previous successful version using the current saved config; follow the returned deployment id and approve its gate explicitly.",
      },
      pause: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/pause`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id"]),
          responseExtractor: vibeAppPauseExtract,
          ...vibeAppConfirmation("pause"),
          bodySchema: { description: "No request body.", fields: [] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "Immediately pause the app by scaling its current releases to zero, discard custom HPA/replica overrides, and apply saved config changes without an approval gate; poll workflow_status with the returned workflow_id.",
      },
      resume: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/resume`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeInput(["app_id"]),
          responseExtractor: vibeAppPauseExtract,
          ...vibeAppConfirmation("resume"),
          bodySchema: { description: "No request body.", fields: [] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "Immediately resume the app with backend-managed autoscaling, discard custom HPA/replica overrides, and apply saved config changes without an approval gate; poll workflow_status with the returned workflow_id.",
      },
      scale: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/scale`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeScaleInput,
          bodyBuilder: vibeScaleBody,
          responseExtractor: vibeAppScaleExtract,
          ...vibeAppConfirmation("scale"),
          bodySchema: { description: "Logical app resource size.", fields: [{ name: "size", type: "string", required: true, description: "SMALL, MEDIUM, LARGE, or XLARGE; case-insensitive.", enum: [...VIBE_SCALE_SIZES] }] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "size", type: "string", required: true, description: "SMALL, MEDIUM, LARGE, or XLARGE; body.size is also accepted.", enum: [...VIBE_SCALE_SIZES] },
        ] },
        actionDescription: "Immediately change the app's resource size and apply saved config changes to preview and production without an approval gate; poll workflow_status with the returned workflow_id.",
      },
      set_subdomain: {
        ...vibeWrite({
          method: "PATCH",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/subdomain`,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: resolveVibeSpace,
          validateInput: validateVibeSubdomainInput,
          bodyBuilder: vibeSubdomainBody,
          responseExtractor: vibeAppSubdomainExtract,
          ...vibeAppConfirmation("set_subdomain"),
          bodySchema: { description: "New lowercase DNS label for the app's preview and production hosts.", fields: [{ name: "subdomain", type: "string", required: true, description: "At most 26 lowercase letters, digits, or hyphens; start with a letter and end with a letter or digit." }] },
          skipDeepLink: true,
        }, "medium_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "subdomain", required: true, description: "New lowercase DNS label; body.subdomain is also accepted." },
        ] },
        actionDescription: "Change the app's subdomain; poll workflow_status with the returned workflow_id, then read the app for its new URLs.",
      },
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
        actionDescription: "Create the next ZIP source version and return a signed upload target; do not deploy. Read `.harness/vibeapp.yaml` first. Fill missing space/app/source IDs from the link and reject explicit mismatches with no upload write. If only `source_id` is missing, validate the app and space with `vibe_app.get`, recover `source.id`, and persist it to the link. Missing files or insufficient app/space targets require clarification; never use a source-version ID.",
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
        actionDescription: "Read the source and return a fresh signed upload target for its newest RECEIVING version. Read `.harness/vibeapp.yaml` first. Fill missing space/app/source IDs from the link and reject explicit mismatches with no upload write. Recover a missing `source_id` through `vibe_app.get` after app/space validation, then persist it. Missing files or insufficient app/space targets require clarification; never guess.",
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
        actionDescription: "List built app versions with live/preview flags and related run ids. Archived apps are omitted from version lists.",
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
    resourceType: "vibe_app_config",
    displayName: "Vibe App Config",
    description: "Environment-specific runtime and chart config for an app's primary workload. Get reads saved config and update saves it without starting a deployment; use vibe_deployment.redeploy for the current live version.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id"],
    codeSpec: { format: "json", writeShape: "root_object" },
    searchAliases: ["vibe environment config", "vibe runtime variables", "vibe app settings"],
    operations: {
      get: vibeRead({
        method: "GET",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/workloads/{workload_id}/config/{env}`,
        pathParams: { space_id: "space_id", app_id: "app_id", workload_id: "workload_id", env: "env" },
        preflight: getVibeConfigPreflight,
        validateInput: validateVibeConfigGetInput,
        responseExtractor: vibeAppConfigExtract,
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "env", required: false, description: "default, preview, or production; omit to return all three in that order." },
        ] },
        description: "Read one environment's config, or all three when env is omitted. The primary workload is resolved from the app.",
      }),
      update: vibeWrite({
        method: "PUT",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/workloads/{workload_id}/config/{env}`,
        pathParams: { space_id: "space_id", app_id: "app_id", workload_id: "workload_id", env: "env" },
        preflight: updateVibeConfigPreflight,
        validateInput: validateVibeConfigUpdateInput,
        bodyBuilder: objectBody,
        responseExtractor: vibeAppConfigExtract,
        ...vibeAppConfirmation("config_update"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." },
          { name: "env", required: true, description: "Environment to update: default, preview, or production." },
        ] },
        bodySchema: {
          description: "For a partial config update, appConfigs merge deeply, variables merge by name, and arrays/scalars replace; a nested null deletes an appConfig key. A revisioned document or JSON Patch instead replaces the entire environment config, removes omitted blocks, and fails stale_version without merging or retrying.",
          fields: [
            { name: "appConfigs", type: "object", required: false, description: "Only hpa, resources, replicas, and workloads; nested objects merge and nested null deletes." },
            { name: "runtimeConfigs", type: "object", required: false, description: "Environment variables by name. Null hides a default in preview/production and is invalid in default." },
            { name: "runtimeSecrets", type: "object", required: false, description: "Harness secret references by variable name: <id>, org.<id>, or account.<id>; never literal secret values." },
            { name: "unset", type: "array", itemType: "string", required: false, description: "Variable names to delete in default or set null in preview/production." },
          ],
        },
        description: "Apply a partial config update by merging it into the latest saved config with revision protection and one stale_version retry. A revisioned document or JSON Patch instead replaces the entire environment config; omitted blocks are removed and stale_version fails without merging or retrying. Saving starts no deployment.",
      }, "medium_write"),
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
          pathBuilder: input => vibeGatePath("onboarding", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeGateInput("onboarding", input),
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
          pathBuilder: input => vibeGatePath("onboarding", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeGateInput("onboarding", input),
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
        actionDescription: "Read the last 200 lines for one onboarding stage; use download_logs with an optional stage_key for a complete stage archive.",
      },
      download_logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/onboardings/{onboarding_id}/logs/download`,
          pathBuilder: input => vibeLogsDownloadPath("onboarding", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeLogsDownloadInput("onboarding", input),
          responseExtractor: vibeLogsDownloadExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "onboarding_id", required: true, description: "22-character onboarding id; resource_id is accepted when app_id is supplied." },
          { name: "stage_key", required: false, description: "Optional stage key such as PUBLISH; selects that stage's archive instead of the whole-pipeline archive." },
        ] },
        actionDescription: "Get a log archive link. Omit stage_key for the build/preview pipeline archive (production-publish logs are not included); set stage_key to retrieve a stage-specific archive, including PUBLISH.",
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
      create: vibeWrite({
        method: "POST",
        path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments`,
        pathParams: { space_id: "space_id", app_id: "app_id" },
        preflight: resolveVibeSpace,
        validateInput: validateVibeDeploymentCreateInput,
        bodyBuilder: vibeDeploymentCreateBody,
        responseExtractor: vibeDeploymentGetExtract,
        ...vibeAppConfirmation("deploy_version"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "workload_version_id", required: false, description: "Required 22-character built workload version id; supply it here or as body.workloadVersionId." },
        ] },
        bodySchema: { description: "Built workload version to deploy again.", fields: [{ name: "workloadVersionId", type: "string", required: true, description: "22-character workload version id; params.workload_version_id is also accepted." }] },
        description: "Deploy one built workload version to production; poll status with its deployment id and approve its gate explicitly.",
      }, "high_write"),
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
      redeploy: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments`,
          pathBuilder: vibeDeploymentCreatePath,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: redeployVibeLiveVersionPreflight,
          validateInput: validateVibeRedeployInput,
          bodyBuilder: vibeDeploymentCreateBody,
          responseExtractor: vibeDeploymentGetExtract,
          confirmNote: input => `Redeploys the current live version of Vibe app ${String(input.app_id)} using the current saved config at deployment creation; the run may require security and production approval gates.`,
          bodySchema: { description: "No user-supplied body; the current live workload version is discovered after confirmation and sent as workloadVersionId.", fields: [] },
        }, "high_write"),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "Redeploy the current live workload with the saved config captured at deployment creation; approval gates may follow. Read `.harness/vibeapp.yaml` before confirmation. Fill missing app/space IDs from the link and reject explicit mismatches with no deployment write. `source_id` is not an input. Missing or insufficient targets require clarification; never guess from listings.",
      },
      approve: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/approvals`,
          pathBuilder: input => vibeGatePath("deployment", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeGateInput("deployment", input),
          bodyBuilder: vibeApproveBody,
          responseExtractor: vibeDeploymentGateDecisionExtract,
          bodySchema: { description: "The approve action fixes the decision; params.gate selects the route.", fields: [{ name: "decision", type: "string", required: true, description: "Always APPROVED.", enum: ["APPROVED"] }] },
          ...vibeAppConfirmation("deployment_approve"),
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
          { name: "gate", required: true, description: "publish uses approvals; security uses security-approvals." },
        ] },
        actionDescription: "Record APPROVED once at the selected deployment gate, then poll status for the result.",
      },
      reject: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/approvals`,
          pathBuilder: input => vibeGatePath("deployment", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeGateInput("deployment", input),
          bodyBuilder: vibeRejectBody,
          responseExtractor: vibeDeploymentGateDecisionExtract,
          bodySchema: { description: "The reject action fixes the decision; params.gate selects the route.", fields: [{ name: "decision", type: "string", required: true, description: "Always REJECTED.", enum: ["REJECTED"] }] },
          ...vibeAppConfirmation("deployment_reject"),
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
          { name: "gate", required: true, description: "publish uses approvals; security uses security-approvals." },
        ] },
        actionDescription: "Record REJECTED once at the selected deployment gate, ending that deployment without production publication.",
      },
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
        actionDescription: "Read the last 200 lines for one deployment stage; use download_logs with an optional stage_key for a complete stage archive.",
      },
      download_logs: {
        ...vibeRead({
          method: "GET",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments/{deployment_id}/logs/download`,
          pathBuilder: input => vibeLogsDownloadPath("deployment", input),
          preflight: resolveVibeSpace,
          validateInput: input => validateVibeLogsDownloadInput("deployment", input),
          responseExtractor: vibeLogsDownloadExtract,
        }),
        paramsSchema: { fields: [
          { name: "app_id", required: true, description: "22-character app id." },
          { name: "deployment_id", required: true, description: "22-character deployment id; resource_id is accepted when app_id is supplied." },
          { name: "stage_key", required: false, description: "Optional stage key such as PUBLISH; selects that stage's archive instead of the whole-pipeline archive." },
        ] },
        actionDescription: "Get a log archive link. Omit stage_key for the build/preview pipeline archive (production-publish logs are not included); set stage_key to retrieve a stage-specific archive, including PUBLISH.",
      },
    },
  },
];

export const vibeToolset: ToolsetDefinition = {
  name: "vibe",
  displayName: "Vibe",
  description: "Vibe Mode v2 spaces, apps, onboarding, deployments, app operations, and environment config.",
  optIn: true,
  resources: vibeV2Resources,
};
