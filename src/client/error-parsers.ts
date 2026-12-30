import { isRecord } from "../utils/type-guards.js";

/** Request context an error parser uses to decide whether it applies. */
export interface ErrorParserContext {
  path: string;
  status: number;
}

/** What a parser contributes to the final error message. */
export interface ParsedApiError {
  /** Replaces the message only when the body has no usable `message` of its own. */
  message?: string;
  /** Appended after the message as " — <detail>", before the generic detail fields. */
  detail?: string;
}

/**
 * API-specific error parser. The first registered parser whose `match` returns true
 * and whose `parse` returns a result wins. If none does, the generic parsing in
 * harness-client.ts runs unchanged.
 */
export interface ErrorParser {
  name: string;
  match(ctx: ErrorParserContext): boolean;
  parse(body: Record<string, unknown>, ctx: ErrorParserContext): ParsedApiError | undefined;
}

/** Caps so a large response cannot flood the MCP error. */
export const MAX_FME_ERRORS_CHARS = 2000;
export const MAX_FME_MESSAGE_CHARS = 400;

/** Truncate to `max` chars with an ellipsis, without splitting a surrogate pair. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text || undefined;
}

function fmeProblemMessage(body: Record<string, unknown>): string | undefined {
  const rawMessage = nonEmptyString(body.detail) ?? nonEmptyString(body.title);
  return rawMessage && truncate(rawMessage, MAX_FME_MESSAGE_CHARS);
}

/**
 * FME problem+json uses detail and errors[] instead of message. Governance errors
 * name a policy, while definition validation can identify a field separately.
 */
function parseFmeProblem(body: Record<string, unknown>, includeField = false): ParsedApiError | undefined {
  const rawMessage = nonEmptyString(body.detail) ?? nonEmptyString(body.title);
  const message = rawMessage && truncate(rawMessage, MAX_FME_MESSAGE_CHARS);

  const lines: string[] = [];
  for (const entry of Array.isArray(body.errors) ? body.errors : []) {
    if (typeof entry === "string") {
      const text = nonEmptyString(entry);
      if (text) lines.push(text);
    } else if (isRecord(entry)) {
      const title = nonEmptyString(entry.title);
      const text = nonEmptyString(entry.detail) ?? nonEmptyString(entry.message);
      let line = title && text && title !== text ? `${title}: ${text}` : title ?? text;
      const field = includeField ? nonEmptyString(entry.field) : undefined;
      if (field && !line?.startsWith(field) && !line?.includes(`'${field}'`)) {
        line = line ? `${field}: ${line}` : field;
      }
      if (line) lines.push(line);
    }
  }

  const detail = truncate(lines.join("; "), MAX_FME_ERRORS_CHARS);

  if (!message && !detail) return undefined;
  return { message: message || undefined, detail: detail || undefined };
}

export const fmeUnprocessableEntityParser: ErrorParser = {
  name: "fme-422",
  match: ({ path, status }) => path.startsWith("/fme/") && status === 422,
  parse: (body) => parseFmeProblem(body),
};

const fmeFlagDefinitionErrorParser: ErrorParser = {
  name: "fme-flag-definition-400",
  match: ({ path, status }) => status === 400 && /^\/fme\/api\/v4\/feature-flag-definitions\/[^/]+$/.test(path),
  parse: (body) => parseFmeProblem(body, true),
};

/** SDK-key 400/402/409 responses are RFC 7807 problem+json without a message field. */
export const FME_SDK_API_KEY_PATH = "/fme/api/v4/sdk-api-keys";
const FME_SDK_API_KEY_ERROR_STATUSES = new Set([400, 402, 409]);

export function isFmeSdkApiKeyPath(path: string): boolean {
  return path === FME_SDK_API_KEY_PATH || path.startsWith(`${FME_SDK_API_KEY_PATH}/`);
}

export const fmeSdkApiKeyErrorParser: ErrorParser = {
  name: "fme-sdk-api-key",
  match: ({ path, status }) =>
    FME_SDK_API_KEY_ERROR_STATUSES.has(status) && isFmeSdkApiKeyPath(path),
  parse(body, ctx) {
    const message = fmeProblemMessage(body);
    if (!message) return undefined;
    // Keep the status and errorType: SDK-key detail text can be generic (e.g. 409 "Resource already exists").
    const errorType = nonEmptyString(body.errorType);
    return { message: `HTTP ${ctx.status}${errorType ? ` ${errorType}` : ""}: ${message}` };
  },
};

const FME_CHANGE_REQUEST_ERROR_STATUSES = new Set([400, 402, 403, 404, 409]);

/**
 * FME change request 400/402/403/404/409 responses are problem+json with `detail` and `errorType`
 * but no `message`. Without this parser a 403 gets the generic RBAC hint, and the API's reason
 * (not a listed approver, own change request, wrong status) is lost.
 */
export const fmeChangeRequestErrorParser: ErrorParser = {
  name: "fme-change-request",
  match: ({ path, status }) =>
    path.startsWith("/fme/api/v4/change-requests") && FME_CHANGE_REQUEST_ERROR_STATUSES.has(status),
  parse(body, ctx) {
    const parsed = parseFmeProblem(body);
    const errorType = nonEmptyString(body.errorType);
    // pendingChangeConflict names the open change request that blocks a submit; the agent can get or withdraw it.
    const blocking = nonEmptyString(body.blockingChangeRequestId);
    if (!parsed?.message && !errorType && !blocking) return parsed;
    const base = parsed?.message ? `: ${parsed.message}` : "";
    const suffix = blocking ? ` (blocking change request: ${blocking})` : "";
    return { ...parsed, message: `HTTP ${ctx.status}${errorType ? ` ${errorType}` : ""}${base}${suffix}` };
  },
};

const UNIFIED_SEARCH_HINTS: Record<number, { message: string; detail: string }> = {
  401: {
    message: "Unified search returned 401 Unauthorized",
    detail:
      "the API key or token is missing, invalid or expired. This is an authentication failure, not an empty result.",
  },
  403: {
    message: "Unified search returned 403 Forbidden",
    detail:
      "this is an authorization failure, not an empty result. Either semantic search is not enabled for this " +
      "account (feature flag) or the caller lacks permission for this request.",
  },
  404: {
    message: "Unified search returned 404 Not Found",
    detail: "unified search is not deployed on this cluster, or the source's index does not exist yet.",
  },
};

/** 403 detail when the service says the account's feature flag is off. */
const UNIFIED_SEARCH_FLAG_OFF_DETAIL =
  "semantic search is not enabled for this account (feature flag off). This is not an empty result and " +
  "retrying will not help; use harness_list for keyword lookups.";

/** The service's own error text: search-service sends `error`, Spring-style bodies send `message`. */
function serviceErrorText(body: Record<string, unknown>): string {
  return [body.message, body.error, body.detail].filter((v): v is string => typeof v === "string").join(" ");
}

/**
 * search-service unified-search errors. The service's own `message` (kept by the
 * client) says what failed; this adds what it means for the agent, so a 401/403
 * is never mistaken for "no matches". A 403 is only blamed on the feature flag
 * when the service says so; gateway or permission 403s get the neutral wording.
 */
export const unifiedSearchErrorParser: ErrorParser = {
  name: "unified-search",
  match: ({ path, status }) =>
    path.startsWith("/search-service/api/v1/unified-search") && status in UNIFIED_SEARCH_HINTS,
  parse(body, { status }) {
    const hint = UNIFIED_SEARCH_HINTS[status];
    if (status === 403 && /semantic search is not enabled/i.test(serviceErrorText(body ?? {}))) {
      return { ...hint, detail: UNIFIED_SEARCH_FLAG_OFF_DETAIL };
    }
    return hint;
  },
};

const VIBE_V2_ERROR_HINTS: Record<string, string> = {
  unauthenticated: "check that the Harness credential is valid and has access to this account",
  forbidden: "check the caller's Vibe and Harness permissions for this space",
  access_denied: "check the permission named in the API message before retrying",
  invalid_request: "correct the request fields named in the API message before retrying",
  invalid_scope: "pass the org and project that own the Vibe space, or pass its space_id explicitly",
  invalid_page: "use a zero-based page number within the available pages",
  invalid_size: "use a page size from 1 to 100, or a supported app size when the request is a scale operation",
  unsupported_scope: "use the Vibe space's owning org and project scope",
  not_found: "verify the 22-character space, app, run, workflow, and stage identifiers and their visibility to this caller",
  scope_not_found: "verify the org and project identifiers, or pass space_id explicitly",
  method_not_allowed: "use the read action documented for this Vibe resource",
  resource_already_exists: "use the existing Vibe resource or choose a different unique name",
  upstream_rejected: "retry later; for a PAT stage-log 502, report the regression with the request id",
  upstream_unavailable: "retry the read later and quote the request id if the failure persists",
  storage_unavailable: "retry after source storage becomes available and quote the request id if it persists",
  internal_error: "retry later and quote the request id when reporting a persistent failure",
  conflict: "read the current Vibe resource state before deciding whether a separate retry is appropriate",
  space_not_active: "wait for the Vibe space to become ACTIVE, then retry",
  app_workflow_in_progress: "wait for the current app workflow to finish, then retry",
  deploy_in_progress: "wait for the current deployment to finish, then retry",
  app_paused: "resume the app before deploying",
  upload_not_received: "retry after the upload completes; upload the source again if the error persists",
  version_in_progress: "finish or resume the interrupted source upload before creating another version",
  version_not_receiving: "resume the receiving upload or create a new source version instead of completing this one",
  source_version_not_ready: "fix any reported source errors and wait for a READY source version before retrying",
  version_not_ready: "wait for the source version to become READY, then retry",
  source_type_mismatch: "redeploy Git-sourced apps from their Git source; use a zip-sourced app for zip uploads",
  app_already_in_state: "no change is needed because the app is already in the requested state",
  no_release_deployed: "deploy the app before pausing, resuming, or scaling it",
  size_exceeds_max: "choose a smaller size or raise the space's max_resource_size setting",
  version_not_deployable: "choose a version that finished building and has a release tag; list app versions to find one",
  no_rollback_target: "deploy at least two successful versions before rolling back",
  invalid_framework: "use vite, nextjs, cra, sveltekit, or static",
  database_not_supported: "choose a database listed as supported by the app source summary",
  approval_already_decided: "the gate already has the opposite decision; follow the run to see its outcome",
  approval_not_pending: "wait until the run is WAITING at the selected gate, then retry",
  deployment_not_gated: "follow the deployment and retry only while its selected gate is waiting",
  stale_version: "re-read the config and retry the update with the new revision",
  secret_not_found: "use the identifier of a Harness secret visible to you, prefixed with org. or account. when needed",
  invalid_runtime_secret: "use an environment variable name mapped to <id>, org.<id>, or account.<id>, never a secret value",
  invalid_runtime_config: "use valid environment variable names and non-empty values without control characters or Harness expressions",
  invalid_app_config: "use hpa, resources, replicas, or workloads; change app size with the scale action",
  invalid_environment: "use default, preview, or production",
  subdomain_change_in_progress: "wait for the current subdomain workflow to finish, then retry",
  environment_not_provisioned: "wait for the requested preview or production environment to be provisioned, then retry",
};

export const vibeV2ErrorParser: ErrorParser = {
  name: "vibe-v2",
  match: ({ path }) => path.startsWith("/vibe-mode/v2/"),
  parse(body, ctx) {
    const code = nonEmptyString(body.code);
    if (!code) return undefined;
    const requestId = nonEmptyString(body.requestId);
    let hint = VIBE_V2_ERROR_HINTS[code] ?? `inspect the request and Vibe resource state associated with ${code} before retrying`;
    if (code === "conflict" && ctx.status === 409 && ctx.path.endsWith("/rollback")) {
      hint = "wait about 30 seconds for the previous deployment state to settle, then make a separate rollback call if still needed";
    }
    return { detail: [`code: ${code}`, `hint: ${hint}`, ...(requestId ? [`requestId: ${requestId}`] : [])].join("; ") };
  },
};

/** Registered parsers, checked in order. Add new API-specific parsers here. */
export const ERROR_PARSERS: readonly ErrorParser[] = [
  fmeUnprocessableEntityParser,
  fmeFlagDefinitionErrorParser,
  fmeSdkApiKeyErrorParser,
  fmeChangeRequestErrorParser,
  unifiedSearchErrorParser,
  vibeV2ErrorParser,
];

/** Run the first matching parser that produces a result; undefined means "use generic parsing". */
export function runErrorParsers(
  body: Record<string, unknown>,
  ctx: ErrorParserContext,
  parsers: readonly ErrorParser[] = ERROR_PARSERS,
): ParsedApiError | undefined {
  for (const parser of parsers) {
    if (!parser.match(ctx)) continue;
    const result = parser.parse(body, ctx);
    if (result) return result;
  }
  return undefined;
}
