import type { IncomingHttpHeaders } from "node:http";
import type { Config } from "../config.js";
import { extractAccountIdFromToken } from "../config.js";
import { RISK_SEVERITY, type RiskLevel } from "../registry/types.js";
import { createLogger } from "./logger.js";

const log = createLogger("session-headers");

export const PIPELINE_VERSION_HEADER = "x-harness-pipeline-version";
export const AUTO_APPROVE_RISK_HEADER = "x-harness-auto-approve-risk";
export const API_KEY_HEADER = "x-harness-api-key";
export const APPSEC_API_KEY_HEADER = "x-harness-appsec-api-key";
export const ACCOUNT_ID_HEADER = "x-harness-account-id";
export const ORG_HEADER = "x-harness-org";
export const PROJECT_HEADER = "x-harness-project";

type ConfigAutoApproveRisk = Config["HARNESS_AUTO_APPROVE_RISK"];

/**
 * Valid Harness organization/project identifier pattern for HTTP default-scope headers.
 * Rejects empty/whitespace strings, path separators, traversal sequences, query/fragment
 * characters, comma-joined duplicate headers, control characters, and overlong values.
 */
const SCOPE_IDENTIFIER_PATTERN = /^[A-Za-z0-9_$][A-Za-z0-9_$.-]{0,127}$/;

function getRawHeader(headers: IncomingHttpHeaders, name: string): string | string[] | undefined {
  if (name in headers) return headers[name];
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function getHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = getRawHeader(headers, name);
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : undefined;
}

function isValidScopeIdentifier(value: string): boolean {
  return SCOPE_IDENTIFIER_PATTERN.test(value) && !value.includes("..");
}

export class InvalidSessionHeaderError extends Error {
  constructor(
    public readonly header: string,
    message: string,
  ) {
    super(message);
    this.name = "InvalidSessionHeaderError";
  }
}

/**
 * Parse an organization or project default header (`x-harness-org` / `x-harness-project`).
 * - Absent, empty, or whitespace-only values return `undefined` (preserve existing default).
 * - Valid values are trimmed; identical duplicate arrays deduplicate cleanly.
 * - Conflicting duplicate arrays and malformed values fail closed with
 *   `InvalidSessionHeaderError` (never logging or echoing raw header contents so
 *   misplaced credentials cannot leak, and never silently falling back to another
 *   default scope on mutating operations).
 */
export function parseScopeHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = getRawHeader(headers, name);
  if (raw === undefined) return undefined;

  let candidate: string;
  if (Array.isArray(raw)) {
    const nonEmpty = raw
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (nonEmpty.length === 0) return undefined;
    const unique = [...new Set(nonEmpty)];
    if (unique.length > 1) {
      log.warn("Rejecting conflicting duplicate scope header", {
        header: name,
        count: unique.length,
      });
      throw new InvalidSessionHeaderError(
        name,
        `Conflicting duplicate ${name} headers are not allowed.`,
      );
    }
    candidate = unique[0]!;
  } else if (typeof raw === "string") {
    candidate = raw.trim();
    if (candidate.length === 0) return undefined;
  } else {
    return undefined;
  }

  if (!isValidScopeIdentifier(candidate)) {
    log.warn("Rejecting malformed scope header", {
      header: name,
      reason: "invalid_identifier",
    });
    throw new InvalidSessionHeaderError(
      name,
      `Invalid ${name} header value. Expected a valid Harness identifier.`,
    );
  }

  return candidate;
}

export function parseOrgHeader(headers: IncomingHttpHeaders): string | undefined {
  return parseScopeHeader(headers, ORG_HEADER);
}

export function parseProjectHeader(headers: IncomingHttpHeaders): string | undefined {
  return parseScopeHeader(headers, PROJECT_HEADER);
}

export interface RequestScopeHeaders {
  defaultOrg?: string;
  defaultProject?: string;
}

export function parseRequestScopeHeaders(headers: IncomingHttpHeaders): RequestScopeHeaders {
  return {
    defaultOrg: parseOrgHeader(headers),
    defaultProject: parseProjectHeader(headers),
  };
}

export function parsePipelineVersionHeader(headers: IncomingHttpHeaders): "0" | "1" | undefined {
  const value = getHeader(headers, PIPELINE_VERSION_HEADER);
  if (value === "0" || value === "1") return value;
  return undefined;
}

export function parseAutoApproveRiskHeader(
  headers: IncomingHttpHeaders,
): Config["HARNESS_AUTO_APPROVE_RISK"] | undefined {
  const value = getHeader(headers, AUTO_APPROVE_RISK_HEADER);
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "none" ||
    normalized === "low_write" ||
    normalized === "medium_write" ||
    normalized === "high_write" ||
    normalized === "all"
  ) {
    return normalized as Config["HARNESS_AUTO_APPROVE_RISK"];
  }
  // Unrecognized value (e.g. "read", a typo) — warn rather than silently fall
  // back to the deployment default, which would give the client a different
  // security posture than it intended without any signal.
  log.warn("Ignoring unrecognized X-Harness-Auto-Approve-Risk header value; using deployment default", {
    value,
    allowed: "none | low_write | medium_write | high_write | all",
  });
  return undefined;
}

function autoApproveSeverity(risk: ConfigAutoApproveRisk): number {
  if (risk === "none") return -1;
  if (risk === "all") return Number.POSITIVE_INFINITY;
  return RISK_SEVERITY.get(risk as RiskLevel) ?? -1;
}

function capAutoApproveRisk(
  requested: ConfigAutoApproveRisk,
  maximum: ConfigAutoApproveRisk,
): ConfigAutoApproveRisk {
  return autoApproveSeverity(requested) <= autoApproveSeverity(maximum) ? requested : maximum;
}

/**
 * Error thrown when a multi-user session is missing required credentials.
 * Handled in the HTTP session creation path to return a JSON-RPC error.
 */
export class MissingSessionCredentialsError extends Error {
  constructor(missing: string[]) {
    super(
      `Multi-user mode requires ${missing.join(" and ")} headers on the initialize request. ` +
      `Missing: ${missing.join(", ")}`,
    );
    this.name = "MissingSessionCredentialsError";
  }
}

export function mergeConfigWithSessionHeaders(
  baseConfig: Config,
  headers: IncomingHttpHeaders,
): Config {
  const pipelineVersion = parsePipelineVersionHeader(headers);
  const autoApproveRisk = parseAutoApproveRiskHeader(headers);

  const isMultiUser = baseConfig.HARNESS_MCP_MODE === "multi-user";
  const isSingleUser = baseConfig.HARNESS_MCP_MODE === "single-user";

  // Identity headers are only accepted in non-single-user hosted modes.
  // In single-user mode, the operator's config is authoritative.
  const sessionApiKey = isMultiUser ? getHeader(headers, API_KEY_HEADER) : undefined;
  const sessionAppSecApiKey = !isSingleUser ? getHeader(headers, APPSEC_API_KEY_HEADER)?.trim() : undefined;
  const rawSessionAccountId = isMultiUser ? getHeader(headers, ACCOUNT_ID_HEADER) : undefined;
  const tokenAccountId = sessionApiKey ? extractAccountIdFromToken(sessionApiKey) : undefined;
  const sessionAccountId = rawSessionAccountId ?? tokenAccountId;
  const { defaultOrg: sessionOrg, defaultProject: sessionProject } = parseRequestScopeHeaders(headers);

  if (isMultiUser) {
    const missing: string[] = [];
    if (!sessionApiKey) missing.push(API_KEY_HEADER);
    if (!sessionAccountId) missing.push(ACCOUNT_ID_HEADER);
    if (missing.length > 0) {
      throw new MissingSessionCredentialsError(missing);
    }

    if (tokenAccountId && rawSessionAccountId && tokenAccountId !== rawSessionAccountId) {
      throw new MissingSessionCredentialsError([
        `${ACCOUNT_ID_HEADER} (value "${rawSessionAccountId}" does not match API key account "${tokenAccountId}")`,
      ]);
    }
  }

  const hasOverrides = pipelineVersion !== undefined
    || autoApproveRisk !== undefined
    || sessionApiKey !== undefined
    || sessionAppSecApiKey !== undefined
    || sessionAccountId !== undefined
    || sessionOrg !== undefined
    || sessionProject !== undefined;

  if (!hasOverrides) return baseConfig;

  const cappedAutoApproveRisk = autoApproveRisk === undefined
    ? undefined
    : capAutoApproveRisk(autoApproveRisk, baseConfig.HARNESS_AUTO_APPROVE_RISK ?? "none");
  return {
    ...baseConfig,
    ...(pipelineVersion !== undefined ? { HARNESS_PIPELINE_VERSION: pipelineVersion } : {}),
    ...(cappedAutoApproveRisk !== undefined ? { HARNESS_AUTO_APPROVE_RISK: cappedAutoApproveRisk } : {}),
    ...(sessionApiKey !== undefined ? { HARNESS_API_KEY: sessionApiKey } : {}),
    ...(sessionAppSecApiKey !== undefined ? { HARNESS_APPSEC_SESSION_API_KEY: sessionAppSecApiKey } : {}),
    ...(sessionAccountId !== undefined ? { HARNESS_ACCOUNT_ID: sessionAccountId } : {}),
    ...(sessionOrg !== undefined ? { HARNESS_ORG: sessionOrg } : {}),
    ...(sessionProject !== undefined ? { HARNESS_PROJECT: sessionProject } : {}),
  };
}
