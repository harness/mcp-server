import { isRecord } from "./type-guards.js";
import type { PreflightContext } from "../registry/types.js";
import { vibeAppConfigExtract } from "../registry/extractors.js";
import { HarnessApiError } from "./errors.js";
import { encodePathSegment } from "./path.js";
import { objectBody, requiredString, VIBE_ID_PATTERN, VIBE_SPACE_PATH, validateVibeInput, vibePreflightRequest, resolveVibeSpace } from "./vibe-shared.js";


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

export function validateVibeConfigs(value: unknown): void {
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

export function validateVibeConfigGetInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  vibeConfigEnvironment(input, false);
}

function vibeConfigUpdateBody(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const body = objectBody(input as Record<string, unknown>);
  const isPatchedDocument = input.patches !== undefined || (body.env !== undefined && body.revision !== undefined);
  if (!isPatchedDocument) return body;
  const changes: Record<string, unknown> = {};
  for (const key of [...VIBE_CONFIG_BLOCKS, "unset"]) if (body[key] !== undefined) changes[key] = body[key];
  if (isRecord(changes.appConfigs) && "size" in changes.appConfigs) {
    const appConfigs = { ...changes.appConfigs };
    delete appConfigs.size;
    changes.appConfigs = appConfigs;
  }
  return changes;
}

export function validateVibeConfigUpdateInput(input: Readonly<Record<string, unknown>>): void {
  validateVibeInput(["app_id"])(input);
  const env = vibeConfigEnvironment(input, true)!;
  const rawBody = objectBody(input as Record<string, unknown>);
  if (rawBody.env !== undefined && rawBody.env !== env) {
    throw new Error(`body.env "${String(rawBody.env)}" conflicts with params.env "${env}".`);
  }
  if (Array.isArray(input.patches)) {
    for (const patch of input.patches) {
      if (!isRecord(patch) || typeof patch.field !== "string") continue;
      const root = patch.field.split(".").filter(Boolean)[0]!;
      if (["revision", "app_id", "workload_id"].includes(root)) {
        throw new Error(`${root} metadata cannot be patched; it must match the target document.`);
      }
    }
  }
  if (rawBody.app_id !== undefined && rawBody.app_id !== input.app_id) {
    throw new Error(`body.app_id "${String(rawBody.app_id)}" does not match the target app "${String(input.app_id)}".`);
  }
  const body = vibeConfigUpdateBody(input);
  const blocks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "unset") continue;
    if (!(VIBE_CONFIG_BLOCKS as readonly string[]).includes(key)) {
      throw new Error(`${env}.${key} is unknown; use appConfigs, runtimeConfigs, runtimeSecrets, or unset.`);
    }
    if (value === null) throw new Error(`${env}.${key} must not be null.`);
    blocks[key] = value;
  }
  validateVibeConfigs({ [env]: blocks });
  if (body.unset !== undefined) {
    if (!Array.isArray(body.unset) || body.unset.length > 100
      || body.unset.some(name => typeof name !== "string" || !VIBE_ENV_NAME.test(name))) {
      throw new Error("body.unset must contain at most 100 valid environment variable names.");
    }
    if (body.unset.includes("VIBE_SAT_SECRET")) throw new Error("body.unset cannot remove the required VIBE_SAT_SECRET.");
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

export async function getVibeConfigPreflight(ctx: PreflightContext): Promise<void | { result: unknown }> {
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
  const runtimeSecrets = merged.runtimeSecrets as Record<string, unknown>;
  for (const name of Array.isArray(body.unset) ? body.unset : []) {
    if (stored.env === "default") {
      delete runtimeConfigs[name as string];
      delete runtimeSecrets[name as string];
    } else {
      runtimeConfigs[name as string] = null;
      runtimeSecrets[name as string] = null;
    }
  }
  return merged;
}

function isVibeErrorCode(error: unknown, code: string): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof HarnessApiError && error.harnessCode === code) return true;
  return isVibeErrorCode(error.cause, code);
}

export async function updateVibeConfigPreflight(ctx: PreflightContext): Promise<{ result: unknown }> {
  await resolveVibePrimaryWorkload(ctx);
  const env = vibeConfigEnvironment(ctx.input, true)!;
  const inputBody = objectBody(ctx.input as Record<string, unknown>);
  if (inputBody.workload_id !== undefined && inputBody.workload_id !== ctx.input.workload_id) {
    throw new Error(`body.workload_id "${String(inputBody.workload_id)}" does not match the target workload "${String(ctx.input.workload_id)}".`);
  }
  const isFullReplacement = ctx.input.patches !== undefined || (inputBody.env !== undefined && inputBody.revision !== undefined);
  const body = vibeConfigUpdateBody(ctx.input);
  const sendUpdate = async (revision: unknown, config: Record<string, unknown>) => {
    const raw = await vibePreflightRequest<unknown>(ctx, {
      method: "PUT",
      path: vibeConfigPath(ctx.input, env),
      body: { revision, ...config },
      retryPolicy: "do_not_retry",
    });
    const updated = isRecord(raw) ? { ...raw } : raw;
    if (isRecord(updated)) {
      if (updated.env === undefined) updated.env = env;
      for (const block of VIBE_CONFIG_BLOCKS) if (updated[block] === undefined) updated[block] = config[block];
    }
    const result = vibeAppConfigExtract(updated, { ...ctx.input, env });
    return { result: { ...result as Record<string, unknown>, next: "Config saved but not applied by this call; use vibe_deployment redeploy to deploy the live version with a gate. Deploy and rollback also use saved config with gates; scale, pause, and resume apply it without an approval gate." } };
  };
  if (isFullReplacement) {
    if (inputBody.revision === undefined) throw new Error("Full config replacement requires its original revision.");
    const replacement = mergeVibeConfig({ env }, body);
    return sendUpdate(inputBody.revision, replacement);
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stored = await readVibeConfig(ctx, env);
    if (isRecord(stored.appConfigs) && "size" in stored.appConfigs) {
      const appConfigs = { ...stored.appConfigs };
      delete appConfigs.size;
      stored.appConfigs = appConfigs;
    }
    if (vibeHasUnsafeInteger(stored)) {
      throw new Error(`Stored ${env} config contains an integer too large to update exactly; replace it through the API with safe integers first.`);
    }
    const merged = mergeVibeConfig(stored, body);
    try {
      return await sendUpdate(stored.revision, merged);
    } catch (error) {
      if (attempt === 0 && isVibeErrorCode(error, "stale_version")) continue;
      throw error;
    }
  }
  throw new Error(`Updating ${env} config failed after one stale_version retry.`);
}

const VIBE_LIVE_VERSION_PAGE_SIZE = 100;
const VIBE_LIVE_VERSION_PAGE_CAP = 50;

/** Runs after confirmation: select the workload version that is live for this deployment POST. */
export async function redeployVibeLiveVersionPreflight(ctx: PreflightContext): Promise<void> {
  await resolveVibeSpace(ctx);
  const base = `${VIBE_SPACE_PATH}/apps/{app_id}/versions`
    .replace("{space_id}", encodePathSegment(String(ctx.input.space_id)))
    .replace("{app_id}", encodePathSegment(String(ctx.input.app_id)));
  let lastTotalPages: number | undefined;
  let lastPageSize = 0;
  for (let pageNumber = 0; pageNumber < VIBE_LIVE_VERSION_PAGE_CAP; pageNumber += 1) {
    const page = await vibePreflightRequest<unknown>(ctx, {
      method: "GET",
      path: base,
      params: { page: pageNumber, size: VIBE_LIVE_VERSION_PAGE_SIZE },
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
    lastPageSize = page.content.length;
    lastTotalPages = typeof page.totalPages === "number" && Number.isSafeInteger(page.totalPages) && page.totalPages >= 0
      ? page.totalPages
      : undefined;
    if (lastTotalPages !== undefined ? pageNumber + 1 >= lastTotalPages : page.content.length < VIBE_LIVE_VERSION_PAGE_SIZE) break;
  }
  if (lastTotalPages !== undefined ? lastTotalPages > VIBE_LIVE_VERSION_PAGE_CAP : lastPageSize === VIBE_LIVE_VERSION_PAGE_SIZE) {
    throw new Error(`Live version discovery is incomplete after ${VIBE_LIVE_VERSION_PAGE_CAP} pages with potentially unsearched pages; no deployment was started.`);
  }
  throw new Error("No live version is available to redeploy; deploy a new source version first.");
}
