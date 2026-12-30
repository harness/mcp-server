import { encodePathSegment } from "../utils/path.js";
import type { PathBuilderConfig, ResourceScope } from "./types.js";

/**
 * Normalize an org/project scope value. Non-string, empty, and whitespace-only
 * values are treated as absent so they never suppress configured defaults or
 * leak blank identifiers into Harness API requests.
 */
export function normalizeScopeValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed !== "" ? trimmed : undefined;
}

/**
 * Resolve an effective scope identifier with explicit argument precedence over
 * a configured/request-scoped default.
 *
 * Only an omitted (`undefined`) argument falls back to `defaultValue`. Explicit
 * empty or whitespace-only strings return `undefined` instead of silently
 * redirecting an operation into a default organization or project.
 */
export function resolveScopeValue(
  explicit: unknown,
  defaultValue: string | undefined,
): string | undefined {
  if (explicit === undefined) {
    return normalizeScopeValue(defaultValue);
  }
  if (typeof explicit === "string") {
    return explicit.trim() !== "" ? explicit : undefined;
  }
  return undefined;
}

/** Standard scope guidance (matches gitops, connectors, services toolsets). */
export const SCOPE_BEHAVIOR_DOC =
  "SCOPE BEHAVIOR (account ID is always from config):\n" +
  "- Account-level: Do NOT pass org_id or project_id\n" +
  "- Org-level: Pass org_id only (no project_id)\n" +
  "- Project-level: Pass both org_id AND project_id";

/**
 * Build v1 template-service base path from explicit resource_scope, or from
 * org_id/project_id presence when callers rely on legacy inferred scoping.
 */
export function templateV1BasePathFromScope(
  input: Record<string, unknown>,
  config: PathBuilderConfig,
): string {
  const requestedScope = input.resource_scope as ResourceScope | undefined;
  const org = resolveScopeValue(input.org_id, config.HARNESS_ORG);
  const project = resolveScopeValue(input.project_id, config.HARNESS_PROJECT);

  if (requestedScope === "account") {
    return "/v1/templates";
  }
  if (requestedScope === "org") {
    if (!org) throw new Error("resource_scope \"org\" requires org_id or HARNESS_ORG.");
    return `/v1/orgs/${encodePathSegment(org)}/templates`;
  }
  if (requestedScope === "project") {
    if (!org) throw new Error("resource_scope \"project\" requires org_id or HARNESS_ORG.");
    if (!project) throw new Error("resource_scope \"project\" requires project_id or HARNESS_PROJECT.");
    return `/v1/orgs/${encodePathSegment(org)}/projects/${encodePathSegment(project)}/templates`;
  }

  const inputOrg = normalizeScopeValue(input.org_id);
  const inputProject = normalizeScopeValue(input.project_id);
  if (inputOrg && inputProject) {
    return `/v1/orgs/${encodePathSegment(inputOrg)}/projects/${encodePathSegment(inputProject)}/templates`;
  }
  if (inputOrg) {
    return `/v1/orgs/${encodePathSegment(inputOrg)}/templates`;
  }
  return "/v1/templates";
}

/**
 * Build v1 pipeline-service base path from explicit resource_scope, or from
 * org_id/project_id presence when callers rely on legacy inferred scoping.
 * Mirrors templateV1BasePathFromScope — account scope is `/v1/pipelines`,
 * org scope is `/v1/orgs/{org}/pipelines`, project scope is
 * `/v1/orgs/{org}/projects/{project}/pipelines`.
 */
export function pipelineV1BasePathFromScope(
  input: Record<string, unknown>,
  config: PathBuilderConfig,
): string {
  const requestedScope = input.resource_scope as ResourceScope | undefined;
  const org = resolveScopeValue(input.org_id, config.HARNESS_ORG);
  const project = resolveScopeValue(input.project_id, config.HARNESS_PROJECT);

  if (requestedScope === "account") {
    return "/v1/pipelines";
  }
  if (requestedScope === "org") {
    if (!org) throw new Error("resource_scope \"org\" requires org_id or HARNESS_ORG.");
    return `/v1/orgs/${encodePathSegment(org)}/pipelines`;
  }
  if (requestedScope === "project") {
    if (!org) throw new Error("resource_scope \"project\" requires org_id or HARNESS_ORG.");
    if (!project) throw new Error("resource_scope \"project\" requires project_id or HARNESS_PROJECT.");
    return `/v1/orgs/${encodePathSegment(org)}/projects/${encodePathSegment(project)}/pipelines`;
  }

  // Scope omitted: stay project-scoped like before. Account/org scope must be requested explicitly,
  // so a missing org/project fails instead of silently targeting a wider scope.
  if (!org) throw new Error("org_id is required (or configure HARNESS_ORG). For account/org-level pipelines pass resource_scope='account' or 'org'.");
  if (!project) throw new Error("project_id is required (or configure HARNESS_PROJECT). For org-level pipelines pass resource_scope='org'.");
  return `/v1/orgs/${encodePathSegment(org)}/projects/${encodePathSegment(project)}/pipelines`;
}

/**
 * validateInput guard for operations that only exist at project scope. Rejects an explicit
 * account/org `resource_scope` instead of letting it reach a project-oriented endpoint.
 */
export function assertProjectScopeOnly(input: Readonly<Record<string, unknown>>, operation: string): void {
  const scope = input.resource_scope;
  if (scope === "account" || scope === "org") {
    throw new Error(`${operation} is project-scope only; resource_scope="${scope}" is not supported. Account/org-level pipelines can only be created or updated with pipeline_v1 (run them from the Harness UI).`);
  }
}

/**
 * Build the item path (get/update/delete) for a v1 pipeline under the base
 * path resolved by `pipelineV1BasePathFromScope`.
 */
export function pipelineV1ItemPath(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const pipelineId = input.pipeline_id as string;
  if (!pipelineId) throw new Error("pipeline_id is required");
  const base = pipelineV1BasePathFromScope(input, config);
  return `${base}/${encodePathSegment(pipelineId)}`;
}

export type FmeDualModeResult =
  | { mode: "legacy"; workspaceId: string }
  | { mode: "harness_native"; orgId: string; projectId: string };

/**
 * Detects whether FME call uses deprecated `workspace_id` contract or
 * new Harness-native `org_id`+`project_id` contract. Shared by every
 * `fme_*` resource's `routeResolver` in `feature-flags.ts`.
 */
export function resolveFmeDualMode(input: Record<string, unknown>, resourceType: string): FmeDualModeResult {
  const workspaceId = input.workspace_id as string | undefined;
  const orgId = input.org_id as string | undefined;
  const projectId = input.project_id as string | undefined;

  // Check for mixing deprecated and new approaches
  if (workspaceId && (orgId || projectId)) {
    throw new Error(
      `${resourceType}: pass either workspace_id (deprecated) OR org_id+project_id, not both.`,
    );
  }

  // Handle legacy workspace_id mode
  if (workspaceId) {
    console.error(
      `[DEPRECATION] ${resourceType}: workspace_id-based FME calls are deprecated — pass org_id+project_id instead.`,
    );
    return { mode: "legacy", workspaceId };
  }

  // Handle Harness-native mode
  if (orgId && projectId) {
    return { mode: "harness_native", orgId, projectId };
  }

  // If neither mode is satisfied, throw
  throw new Error(
    `${resourceType}: org_id and project_id are required (account is taken from config), or pass the deprecated workspace_id instead.`,
  );
}

/**
 * Validates that an FME identifier the caller must supply is actually present.
 *
 * FME `routeResolver`s build their own paths, which bypasses the registry's
 * `pathParams` presence check — without this guard a missing identifier would
 * silently produce a malformed URL (e.g. a trailing-slash DELETE) instead of a
 * clear error. Returns the raw value; callers still encode it.
 */
export function requireFmeIdentifier(input: Record<string, unknown>, field: string, resourceType: string): string {
  const value = input[field];
  if (value === undefined || value === null || value === "") {
    throw new Error(`${resourceType}: "${field}" is required.`);
  }
  return String(value);
}

/**
 * Mode selector for FME operations that have no Harness-native implementation yet
 * and therefore cannot use `resolveFmeDualMode`. Returns true when the caller
 * selected the Harness-native contract (org_id+project_id), false for the legacy
 * contract. A partial pair is rejected: half a scope would otherwise leak a stray
 * orgIdentifier/projectIdentifier query param onto a legacy Split.io API call.
 */
export function isFmeHarnessNativeSelected(input: Record<string, unknown>, resourceType: string): boolean {
  const orgId = input.org_id;
  const projectId = input.project_id;
  if (orgId && !projectId) {
    throw new Error(`${resourceType}: project_id is required when org_id is provided.`);
  }
  if (projectId && !orgId) {
    throw new Error(`${resourceType}: org_id is required when project_id is provided.`);
  }
  return Boolean(orgId && projectId);
}

/**
 * Guards Harness-native-only operations that have no legacy Split.io fallback.
 * Rejects workspace_id (including mixed with org/project) so new ops cannot
 * dual-route. Unlike `resolveFmeDualMode`, missing org_id/project_id must throw
 * rather than falling back to config.HARNESS_ORG/HARNESS_PROJECT, and the error
 * must not offer workspace_id as an alternative.
 */
export function requireHarnessNativeSegmentScope(input: Record<string, unknown>, resourceType: string): void {
  if (input.workspace_id) {
    throw new Error(
      `${resourceType}: Harness-native (org_id/project_id) only — pass org_id+project_id instead of workspace_id.`,
    );
  }
  if (!input.org_id || !input.project_id) {
    throw new Error(`${resourceType}: org_id and project_id are required (account is taken from config).`);
  }
}

/**
 * Toolset files may not call `console.*` directly (see architecture.test.ts —
 * logging belongs in handlers/registry, not toolsets). Route deprecation
 * logging that doesn't go through `resolveFmeDualMode` (e.g. permissive
 * mode-selector resolvers) through here instead.
 */
export function logFmeDeprecation(message: string): void {
  console.error(message);
}
