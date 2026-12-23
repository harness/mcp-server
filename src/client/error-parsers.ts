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

const FME_ATTRIBUTE_PATH = /^\/fme\/api\/v4\/attributes(?:\/[^/]+)?$/;
const FME_ATTRIBUTE_ERROR_STATUSES = new Set([400, 402, 403, 404, 409, 415]);

/**
 * FME attribute errors are problem+json with `detail`, `errorType`, and field-level `errors[]` but no
 * `message`. Duplicate creates return only the generic "Resource already exists", so the errorType is kept.
 */
export const fmeAttributeErrorParser: ErrorParser = {
  name: "fme-attribute",
  match: ({ path, status }) => FME_ATTRIBUTE_ERROR_STATUSES.has(status) && FME_ATTRIBUTE_PATH.test(path),
  parse(body, ctx) {
    const parsed = parseFmeProblem(body, true);
    const errorType = nonEmptyString(body.errorType);
    if (!parsed?.message && !errorType) return parsed;
    const base = parsed?.message ? `: ${parsed.message}` : "";
    return { ...parsed, message: `HTTP ${ctx.status}${errorType ? ` ${errorType}` : ""}${base}` };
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

/** Registered parsers, checked in order. Add new API-specific parsers here. */
export const ERROR_PARSERS: readonly ErrorParser[] = [
  fmeUnprocessableEntityParser,
  fmeFlagDefinitionErrorParser,
  fmeSdkApiKeyErrorParser,
  fmeChangeRequestErrorParser,
  fmeAttributeErrorParser,
  unifiedSearchErrorParser,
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
