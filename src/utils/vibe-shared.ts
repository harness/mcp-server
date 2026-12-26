import type { PreflightContext } from "../registry/types.js";
import type { RequestOptions } from "../client/types.js";
import { isRecord } from "./type-guards.js";
import { HarnessApiError } from "./errors.js";
import { encodePathSegment } from "./path.js";

export function objectBody(input: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(input.body)) throw new Error("body must be a JSON object. Use harness_describe for the Vibe request fields.");
  return input.body;
}

export function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} must be a non-empty string.`);
  return value;
}

export const VIBE_SPACES_PATH = "/vibe-mode/v2/vibe-spaces";
export const VIBE_SPACE_PATH = `${VIBE_SPACES_PATH}/{space_id}`;
export const VIBE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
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

export function validateVibeInput(requiredIds: readonly string[] = [], requiredStrings: readonly string[] = []) {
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

export async function vibePreflightRequest<T>(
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

export async function resolveVibeSpace(ctx: PreflightContext): Promise<void> {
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

