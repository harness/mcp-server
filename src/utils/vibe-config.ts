import { isRecord } from "./type-guards.js";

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

