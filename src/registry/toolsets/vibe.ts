import type { EndpointSpec, OperationPolicy, PreflightContext, ResourceDefinition, ToolsetDefinition } from "../types.js";
import type { RequestOptions } from "../../client/types.js";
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
import { HarnessApiError } from "../../utils/errors.js";
import { encodePathSegment } from "../../utils/path.js";
import { validateVibeConfigs } from "../../utils/vibe-config.js";

function objectBody(input: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(input.body)) throw new Error("body must be a JSON object. Use harness_describe for the Vibe request fields.");
  return input.body;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} must be a non-empty string.`);
  return value;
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

function vibeWrite(spec: VibeEndpoint, risk: "low_write" | "medium_write" | "high_write" | "destructive"): EndpointSpec {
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

function vibeConfigEnvironment(input: Readonly<Record<string, unknown>>, required: boolean): string | undefined {
  if (input.env === undefined && !required) return undefined;
  requiredString(input.env, "env");
  if (typeof input.env !== "string" || !(VIBE_CONFIG_ENVIRONMENTS as readonly string[]).includes(input.env)) {
    throw new Error("env must be default, preview, or production.");
  }
  return input.env;
}

function validateVibeConfigGetInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeConfigEnvironment(input, false);
}

function validateVibeConfigUpdateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  const env = vibeConfigEnvironment(input, true)!;
  const body = objectBody(input);
  const blocks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "unset") continue;
    if (!(VIBE_CONFIG_BLOCKS as readonly string[]).includes(key)) {
      throw new Error(`${env}.${key} is unknown; use appConfigs, runtimeConfigs, runtimeSecrets, or unset.`);
    }
    blocks[key] = value;
  }
  validateVibeConfigs({ [env]: blocks });
  if (body.unset !== undefined) {
    if (!Array.isArray(body.unset) || body.unset.length > 100
      || body.unset.some(name => typeof name !== "string" || !VIBE_ENV_NAME.test(name))) {
      throw new Error("body.unset must contain at most 100 valid environment variable names.");
    }
  }
}

function vibeConfigPath(input: Readonly<Record<string, unknown>>, env: string): string {
  for (const field of ["space_id", "app_id", "workload_id"] as const) requiredString(input[field], field);
  return `${VIBE_SPACE_PATH}/apps/{app_id}/workloads/{workload_id}/config/{env}`
    .replace("{space_id}", encodePathSegment(String(input.space_id)))
    .replace("{app_id}", encodePathSegment(String(input.app_id)))
    .replace("{workload_id}", encodePathSegment(String(input.workload_id)))
    .replace("{env}", encodePathSegment(env));
}

async function resolveVibePrimaryWorkload(ctx: PreflightContext): Promise<void> {
  await resolveVibeSpace(ctx);
  const path = `${VIBE_SPACE_PATH}/apps/{app_id}/workloads`
    .replace("{space_id}", encodePathSegment(String(ctx.input.space_id)))
    .replace("{app_id}", encodePathSegment(String(ctx.input.app_id)));
  const page = await vibePreflightRequest<unknown>(ctx, { method: "GET", path, retryPolicy: "safe" });
  if (!isRecord(page) || !Array.isArray(page.content)) {
    throw new HarnessApiError("Unexpected Vibe workload response: content must be an array", 502);
  }
  if (page.content.length === 0) {
    throw new Error("The app has no primary workload; onboard it before reading or changing its config.");
  }
  if (page.content.length !== 1 || !isRecord(page.content[0])
    || typeof page.content[0].id !== "string" || !VIBE_ID_PATTERN.test(page.content[0].id)) {
    throw new HarnessApiError("Unexpected Vibe workload response: expected exactly one primary workload with a valid id", 502);
  }
  ctx.input.workload_id = page.content[0].id;
}

async function readVibeConfig(ctx: PreflightContext, env: string): Promise<Record<string, unknown>> {
  const raw = await vibePreflightRequest<unknown>(ctx, {
    method: "GET",
    path: vibeConfigPath(ctx.input, env),
    retryPolicy: "safe",
  });
  const config = vibeAppConfigExtract(raw, { ...ctx.input, env });
  if (!isRecord(config)) throw new HarnessApiError("Unexpected Vibe config response: expected an object", 502);
  return config;
}

async function getVibeConfigPreflight(ctx: PreflightContext): Promise<void | { result: unknown }> {
  await resolveVibePrimaryWorkload(ctx);
  if (ctx.input.env !== undefined) return;
  const configs = [];
  for (const env of VIBE_CONFIG_ENVIRONMENTS) configs.push(await readVibeConfig(ctx, env));
  return { result: { space_id: ctx.input.space_id, app_id: ctx.input.app_id, workload_id: ctx.input.workload_id, items: configs } };
}

function mergeVibeAppConfigs(stored: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...stored };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      delete merged[key];
      continue;
    }
    if (isRecord(value)) {
      const current = isRecord(merged[key]) ? merged[key] as Record<string, unknown> : {};
      merged[key] = mergeVibeAppConfigs(current, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function mergeVibeConfig(stored: Record<string, unknown>, body: Record<string, unknown>): Record<string, unknown> {
  const appChanges = isRecord(body.appConfigs) ? body.appConfigs : {};
  const runtimeChanges = isRecord(body.runtimeConfigs) ? body.runtimeConfigs : {};
  const secretChanges = isRecord(body.runtimeSecrets) ? body.runtimeSecrets : {};
  const merged: Record<string, unknown> = {
    appConfigs: mergeVibeAppConfigs(stored.appConfigs as Record<string, unknown>, appChanges),
    runtimeConfigs: { ...stored.runtimeConfigs as Record<string, unknown>, ...runtimeChanges },
    runtimeSecrets: { ...stored.runtimeSecrets as Record<string, unknown>, ...secretChanges },
  };
  const runtimeConfigs = merged.runtimeConfigs as Record<string, unknown>;
  for (const name of Array.isArray(body.unset) ? body.unset : []) {
    if (stored.env === "default") delete runtimeConfigs[name as string];
    else runtimeConfigs[name as string] = null;
  }
  return merged;
}

function isVibeErrorCode(error: unknown, code: string): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof HarnessApiError && error.harnessCode === code) return true;
  return isVibeErrorCode(error.cause, code);
}

async function updateVibeConfigPreflight(ctx: PreflightContext): Promise<{ result: unknown }> {
  await resolveVibePrimaryWorkload(ctx);
  const env = vibeConfigEnvironment(ctx.input, true)!;
  const body = objectBody(ctx.input);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stored = await readVibeConfig(ctx, env);
    if (vibeHasUnsafeInteger(stored)) {
      throw new Error(`Stored ${env} config contains an integer too large to update exactly; replace it through the API with safe integers first.`);
    }
    const merged = mergeVibeConfig(stored, body);
    try {
      const raw = await vibePreflightRequest<unknown>(ctx, {
        method: "PUT",
        path: vibeConfigPath(ctx.input, env),
        body: { revision: stored.revision, ...merged },
        retryPolicy: "do_not_retry",
      });
      const updated = isRecord(raw) ? { ...raw } : raw;
      if (isRecord(updated)) {
        if (updated.env === undefined) updated.env = stored.env;
        for (const block of VIBE_CONFIG_BLOCKS) if (updated[block] === undefined) updated[block] = merged[block];
      }
      const result = vibeAppConfigExtract(updated, { ...ctx.input, env });
      return { result: { ...result as Record<string, unknown>, next: "Config saved but not applied by this call; use vibe_app_config apply to deploy with a gate. Deploy and rollback also use saved config with gates; scale, pause, and resume apply it without an approval gate." } };
    } catch (error) {
      if (attempt === 0 && isVibeErrorCode(error, "stale_version")) continue;
      throw error;
    }
  }
  throw new Error(`Updating ${env} config failed after one stale_version retry.`);
}

async function applyVibeConfigPreflight(ctx: PreflightContext): Promise<void> {
  await resolveVibeSpace(ctx);
  const base = `${VIBE_SPACE_PATH}/apps/{app_id}/versions`
    .replace("{space_id}", encodePathSegment(String(ctx.input.space_id)))
    .replace("{app_id}", encodePathSegment(String(ctx.input.app_id)));
  for (let pageNumber = 0; ; pageNumber += 1) {
    const page = await vibePreflightRequest<unknown>(ctx, {
      method: "GET",
      path: base,
      params: { page: pageNumber, size: 100 },
      retryPolicy: "safe",
    });
    if (!isRecord(page) || !Array.isArray(page.content)) {
      throw new HarnessApiError("Unexpected Vibe versions response: content must be an array", 502);
    }
    for (const version of page.content) {
      if (!isRecord(version) || version.live !== true) continue;
      if (typeof version.id !== "string" || !VIBE_ID_PATTERN.test(version.id)) {
        throw new HarnessApiError("Unexpected Vibe versions response: live version has an invalid id", 502);
      }
      ctx.input.workload_version_id = version.id;
      return;
    }
    if (page.content.length < 100) break;
  }
  throw new Error("No live version is available to apply the saved config; deploy a new source version first.");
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

type VibeAppConfirmationAction = "onboard" | "approve" | "reject" | "deployment_approve" | "deployment_reject" | "deploy" | "deploy_version" | "rollback" | "pause" | "resume" | "scale" | "set_subdomain" | "config_update" | "config_apply" | "update" | "delete";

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
      if (action === "rollback") return `Rolls back Vibe app ${app} to its previous successful version using the current saved config; the run waits at its production approval gate.`;
      if (action === "pause") return `Immediately pauses Vibe app ${app}, scales its current releases to zero, discards custom HPA/replica overrides, and applies saved config changes to preview and production without an approval gate.`;
      if (action === "resume") return `Immediately resumes Vibe app ${app} with backend-managed autoscaling, discards custom HPA/replica overrides, and applies saved config changes to preview and production without an approval gate.`;
      if (action === "scale") return `Immediately changes the resource size of Vibe app ${app} to ${vibeScaleSize(input)} and applies any saved config changes to preview and production without an approval gate.`;
      if (action === "set_subdomain") return `Changes the subdomain of Vibe app ${app} to ${vibeSubdomain(input)}; its preview and production URLs change when the workflow succeeds.`;
      if (action === "config_update") return `Saves the ${String(input.env)} config for Vibe app ${app}; no deployment is started by this call, but a later deploy, rollback, scale, pause, or resume can apply the saved config.`;
      if (action === "config_apply") return `Applies the saved config to the live version of Vibe app ${app}; the deployment waits at its production approval gate.`;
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
    description: "An application in a Vibe space. Calls resolve space_id from the configured org/project when it is omitted.",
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
    description: "Environment-specific runtime and chart config for an app's primary workload. Saving starts no deployment; apply deploys with a gate, while later app operations can also consume saved config.",
    toolset: "vibe",
    scope: "account",
    headerBasedScoping: true,
    identifierFields: ["app_id"],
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
          description: "Changes merged into the selected environment. appConfigs merge deeply, variables merge by name, and arrays/scalars replace. A nested null deletes an appConfig key.",
          fields: [
            { name: "appConfigs", type: "object", required: false, description: "Only hpa, resources, replicas, and workloads; nested objects merge and nested null deletes." },
            { name: "runtimeConfigs", type: "object", required: false, description: "Environment variables by name. Null hides a default in preview/production and is invalid in default." },
            { name: "runtimeSecrets", type: "object", required: false, description: "Harness secret references by variable name: <id>, org.<id>, or account.<id>; never literal secret values." },
            { name: "unset", type: "array", itemType: "string", required: false, description: "Variable names to delete in default or set null in preview/production." },
          ],
        },
        description: "Read, merge and save one environment's config with its revision. Re-read and re-merge once on stale_version; never apply it implicitly.",
      }, "medium_write"),
    },
    executeActions: {
      apply: {
        ...vibeWrite({
          method: "POST",
          path: `${VIBE_SPACE_PATH}/apps/{app_id}/deployments`,
          pathBuilder: vibeDeploymentCreatePath,
          pathParams: { space_id: "space_id", app_id: "app_id" },
          preflight: applyVibeConfigPreflight,
          validateInput: validateVibeInput(["app_id"]),
          bodyBuilder: vibeDeploymentCreateBody,
          responseExtractor: vibeDeploymentGetExtract,
          ...vibeAppConfirmation("config_apply"),
          bodySchema: { description: "No user-supplied body; the live workload version found across all version pages is sent as workloadVersionId.", fields: [] },
          skipDeepLink: true,
        }, "high_write"),
        paramsSchema: { fields: [{ name: "app_id", required: true, description: "22-character app id; resource_id is also accepted." }] },
        actionDescription: "Find the live version across all pages and start one DEPLOY_VERSION to apply saved config; approve its gate separately.",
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
            { name: "configs", type: "object", required: false, description: "Initial config by default, preview, or production, stored only on the first onboarding. Blocks: appConfigs (hpa/resources/replicas/workloads), runtimeConfigs, runtimeSecrets (references only). Later changes are not applied by another onboarding create." },
          ],
        },
        description: "Start first onboarding once. PENDING_UPLOAD means to make a separate identical create call after upload. Config is stored only on the first onboarding; later changes are not applied by another onboarding create.",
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
  description: "Vibe Mode v2 spaces, apps, onboarding, deployments, app operations, and environment config.",
  optIn: true,
  resources: vibeV2Resources,
};
