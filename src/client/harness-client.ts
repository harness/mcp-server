import { type Config, isPlaceholderCredential, resolveAppSecApiKey, resolveFmeApiKey } from "../config.js";
import { currentHarnessRequestCredentials } from "./request-credentials.js";
import type { RequestOptions } from "./types.js";
import { HarnessApiError } from "../utils/errors.js";
import { RateLimiter } from "../utils/rate-limiter.js";
import { createLogger } from "../utils/logger.js";
import { redactJsonString, redactSensitiveFields } from "../utils/redact.js";
import { runErrorParsers } from "./error-parsers.js";
import { isFormDataBody, isRecord } from "../utils/type-guards.js";
import { assertJsonEventStreamLimits, readJsonEventStream } from "./sse.js";
import { getVersion } from "../utils/cli.js";

const log = createLogger("harness-client");

const HARNESS_MCP_USER_AGENT = `harness-mcp-server/${getVersion()}`;

// Keep aliases used by registry scopeParams under the same account boundary.
const ACCOUNT_SCOPE_QUERY_KEYS = new Set([
  "accountIdentifier", "routingId", "accountID", "accountId", "account_id", "account_identifier",
]);

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set(["EAI_AGAIN", "ECONNRESET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether the caller explicitly set a body (including empty string).
 * `""` must be preserved: `if (options.body)` treats it as absent, which drops the
 * YAML body on pipeline execute — Harness then ignores `inputSetIdentifiers` and
 * fails with "Value not provided for required variable".
 */
function hasExplicitBody(body: unknown): boolean {
  return body !== undefined && body !== null;
}

function serializeRequestBody(body: unknown): string | undefined {
  if (!hasExplicitBody(body)) return undefined;
  if (isFormDataBody(body)) return undefined;
  return typeof body === "string" ? body : JSON.stringify(body);
}

function formatByteLimitMessage(actualBytes: number, maxBytes: number): string {
  return (
    `Response too large (${Math.round(actualBytes / 1024 / 1024)}MB). ` +
    `Maximum: ${Math.round(maxBytes / 1024 / 1024)}MB.`
  );
}

/**
 * Read a binary response with an optional hard size cap.
 * Prefer Content-Length short-circuit (no body buffer) when present; otherwise
 * stream and abort once the cap is exceeded so oversized logs cannot OOM the process.
 */
async function readResponseBuffer(response: Response, maxBytes?: number): Promise<ArrayBuffer> {
  if (maxBytes == null) {
    return response.arrayBuffer();
  }

  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new HarnessApiError(formatByteLimitMessage(contentLength, maxBytes), 413);
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new HarnessApiError(formatByteLimitMessage(buffer.byteLength, maxBytes), 413);
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HarnessApiError(formatByteLimitMessage(total, maxBytes), 413);
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

function getHeaderValue(headers: Record<string, string>, headerName: string): string | undefined {
  const normalizedName = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === normalizedName) {
      return value;
    }
  }
  return undefined;
}

function deleteHeaderValues(headers: Record<string, string>, headerName: string): string[] {
  const normalizedName = headerName.toLowerCase();
  const values: string[] = [];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === normalizedName) {
      values.push(headers[key]!);
      delete headers[key];
    }
  }
  return values;
}

const BASE_BACKOFF_MS = 1000;

/** Strip HTML tags, script/style contents, and collapse whitespace. */
function stripHtml(html: string): string {
  return html
    .replace(/<script[\s>][\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s>][\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when body is an HTML page (redirect, access block, or intermediary error). */
function isHtmlBody(body: string): boolean {
  return /^\s*</.test(body) || /<!doctype/i.test(body.slice(0, 100));
}

function humanizeHtmlError(status: number): string {
  const prefix = `HTTP ${status}: Harness returned an HTML error page`;
  if (status === 404) {
    return `${prefix}. Check HARNESS_BASE_URL and whether the requested product route is available in that environment.`;
  }
  if (status === 502 || status === 503 || status === 504) {
    return `${prefix}: the requested service is unavailable or did not respond. ` +
      "Retry later, or check service availability in that environment.";
  }
  return `${prefix}. Check HARNESS_BASE_URL and the request.`;
}

/** Produce a clean, actionable error message for non-JSON HTTP error responses. */
function humanizeHttpError(status: number, rawBody: string): string {
  const html = isHtmlBody(rawBody);
  if (status !== 401 && status !== 403 && html) {
    return humanizeHtmlError(status);
  }

  switch (status) {
    case 401:
      return "HTTP 401 Unauthorized — API key is invalid or expired. Verify HARNESS_API_KEY is a valid PAT or Service Account token.";
    case 403:
      return "HTTP 403 Forbidden — access denied. Possible causes: wrong HARNESS_ACCOUNT_ID, IP restrictions, missing RBAC permissions, or corporate proxy/WAF blocking the request.";
    case 404:
      return `HTTP 404 Not Found — the API endpoint or resource does not exist. Verify the base URL and resource identifiers.`;
    default: {
      if (html) return `HTTP ${status}: Harness returned an HTML error page (possible proxy, WAF, or redirect). Check HARNESS_BASE_URL and network connectivity.`;
      const hint = rawBody.slice(0, 200);
      return `HTTP ${status}: ${hint || "empty response"}`;
    }
  }
}

function isSafeRetry(options: RequestOptions, method: string): boolean {
  if (options.retryPolicy === "do_not_retry" || options.retryPolicy === "idempotency_key_required") return false;
  return options.retryPolicy === "safe" || IDEMPOTENT_METHODS.has(method);
}

function getNetworkErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string") {
    return (cause as { code: string }).code;
  }
  return typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : undefined;
}

function isRetryableTransportError(err: unknown, options: RequestOptions, method: string): boolean {
  return isSafeRetry(options, method) && TRANSIENT_NETWORK_CODES.has(getNetworkErrorCode(err) ?? "");
}

function transportError(err: unknown): HarnessApiError {
  const code = getNetworkErrorCode(err);
  const message = code === "ENOTFOUND"
    ? "Cannot resolve the Harness API host (ENOTFOUND). Check HARNESS_BASE_URL and DNS configuration."
    : code === "EAI_AGAIN"
      ? "Temporary DNS lookup failure (EAI_AGAIN). Retry after checking DNS availability."
      : TRANSIENT_NETWORK_CODES.has(code ?? "")
        ? `Transient network failure (${code}). Retry after checking network connectivity.`
        : "Network request failed before Harness returned a response. Check HARNESS_BASE_URL and network connectivity.";
  return new HarnessApiError(message, 503, code ?? "NETWORK_ERROR", undefined, err);
}

/**
 * Detect when parsed.message contains HTML/JS from a redirect page
 * rather than a real Harness API error message.
 */
function isGarbageMessage(message: string | undefined): boolean {
  if (!message) return true;
  if (isHtmlBody(message)) return true;
  if (/function\s+\w+\s*\(/.test(message)) return true;
  if (/redirectPage|signInPath|encodeURIComponent/.test(message)) return true;
  return false;
}

/**
 * Per-path-prefix error field enrichments.
 * When an API error response contains the named field AND the request path
 * matches the prefix, the field value is appended to the error message.
 * Add entries here for endpoint groups that return extra context fields.
 */
const ERROR_FIELD_ENRICHMENTS: Array<{ pathPrefix: string; field: string }> = [
  { pathPrefix: "/chaos/", field: "description" },
  { pathPrefix: "/loadTest/", field: "description" },
];

const MAX_ERROR_DETAIL_CHARS = 400;

/** Return the human-readable detail from an FME v4 problem+json error when present. */
function problemJsonErrorMessage(parsed: Record<string, unknown>): string | undefined {
  for (const field of ["detail", "title"]) {
    const value = parsed[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** Preserve standard Harness errors; adapt Vibe's nested BFF envelope only on Vibe paths. */
function parseApiError(body: string, path: string): Record<string, unknown> & { message?: string; code?: string | number; correlationId?: string } {
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { return {}; }
  if (!isRecord(raw)) return {};
  const nested = path.startsWith("/vibe/v1/") && isRecord(raw.error) ? raw.error : {};
  const message = typeof raw.message === "string" ? raw.message : nested.message;
  const code = raw.code ?? nested.code;
  return {
    ...raw,
    message: typeof message === "string" ? message : undefined,
    code: typeof code === "string" || typeof code === "number" ? code : undefined,
    details: raw.details ?? (isRecord(nested.details) ? JSON.stringify(redactSensitiveFields(nested.details)) : nested.details),
    correlationId: typeof raw.correlationId === "string" ? raw.correlationId : undefined,
  };
}

/** Extra NG fields (`details`, `detailedMessage`, `responseMessages`) not already in `message`. */
function collectErrorDetail(parsed: Record<string, unknown>, message: string): string | undefined {
  const seen = new Set([message.trim()]);
  const extras: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    extras.push(text);
  };

  add(parsed.details);
  add(parsed.detailedMessage);
  for (const entry of Array.isArray(parsed.responseMessages) ? parsed.responseMessages : []) {
    if (entry && typeof entry === "object") add((entry as Record<string, unknown>).message);
  }

  if (extras.length === 0) return undefined;
  const detail = extras.join("; ");
  return detail.length > MAX_ERROR_DETAIL_CHARS
    ? `${detail.slice(0, MAX_ERROR_DETAIL_CHARS)}…`
    : detail;
}

function enrichErrorMessage(
  rawMessage: string,
  parsed: Record<string, unknown>,
  path: string,
  status: number,
  errorPath?: string,
): string {
  // API-specific parsers (see error-parsers.ts) refine the message and detail for the
  // statuses they register for. Generic enrichments below still run on top.
  const custom = runErrorParsers(parsed, { path: errorPath ?? path, status });
  const base = custom?.message && isGarbageMessage(typeof parsed.message === "string" ? parsed.message : undefined) ? custom.message : rawMessage;
  const generic = collectErrorDetail(parsed, base);
  const detail = [custom?.detail, generic].filter(Boolean).join("; ");
  let message = detail ? `${base} — ${detail}` : base;
  for (const { pathPrefix, field } of ERROR_FIELD_ENRICHMENTS) {
    const value = parsed[field];
    if (path.startsWith(pathPrefix) && typeof value === "string" && value) {
      message += ` — ${value}`;
    }
  }
  return message;
}

/**
 * Optional per-request account ID resolver. When provided, HarnessClient
 * calls this to get the real account ID (e.g. from JWT claims stored in
 * AsyncLocalStorage) instead of using the static config value.
 */
export type AccountIdResolver = () => string | undefined;
export type BearerTokenResolver = () => string | undefined;

export class HarnessClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly accountId: string;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly rateLimiter: RateLimiter;
  private readonly logUnsafeBodies: boolean;
  private readonly fmeApiKey: string | undefined;
  private readonly appsecApiKey: string | undefined;
  private readonly mcpMode: Config["HARNESS_MCP_MODE"];
  private accountIdResolver?: AccountIdResolver;
  private bearerTokenResolver?: BearerTokenResolver;
  private currentUserId?: string;
  private currentUserCacheKey?: string;
  private currentUserPromise?: Promise<string>;

  constructor(config: Config, sharedRateLimiter?: RateLimiter) {
    this.baseUrl = config.HARNESS_BASE_URL.replace(/\/$/, "");
    this.token = config.HARNESS_API_KEY;
    this.accountId = config.HARNESS_ACCOUNT_ID;
    this.timeout = config.HARNESS_API_TIMEOUT_MS;
    this.maxRetries = config.HARNESS_MAX_RETRIES;
    this.rateLimiter = sharedRateLimiter ?? new RateLimiter(config.HARNESS_RATE_LIMIT_RPS);
    this.logUnsafeBodies = config.HARNESS_LOG_UNSAFE_BODIES;
    this.fmeApiKey = resolveFmeApiKey(config);
    this.appsecApiKey = resolveAppSecApiKey(config);
    this.mcpMode = config.HARNESS_MCP_MODE;
  }

  /**
   * Set a per-request account ID resolver. When set, resolveAccountId()
   * calls this first, falling back to the static config value.
   */
  setAccountIdResolver(resolver: AccountIdResolver): void {
    this.accountIdResolver = resolver;
  }

  /** Set the per-session OAuth access token used for downstream Harness calls. */
  setBearerTokenResolver(resolver: BearerTokenResolver): void {
    this.bearerTokenResolver = resolver;
  }

  /** Resolve the account ID: active request → resolver → static config. */
  private resolveAccountId(): string {
    return currentHarnessRequestCredentials()?.accountId
      ?? this.accountIdResolver?.()
      ?? this.accountId;
  }

  /** API key for this call. The active HTTP request wins over the process config. */
  private resolveApiKey(): string {
    return currentHarnessRequestCredentials()?.apiKey ?? this.token;
  }

  private resolveAccessToken(): string | undefined {
    return currentHarnessRequestCredentials()?.accessToken ?? this.bearerTokenResolver?.();
  }

  private resolveAppSecKey(): string | undefined {
    return currentHarnessRequestCredentials()?.appsecApiKey ?? this.appsecApiKey;
  }

  private resolveFmeKey(): string | undefined {
    if (this.mcpMode === "oauth" || this.mcpMode === "oauth-proxy") return undefined;
    if (this.fmeApiKey) return this.fmeApiKey;
    const sessionKey = currentHarnessRequestCredentials()?.apiKey;
    if (sessionKey && !isPlaceholderCredential(sessionKey)) return sessionKey;
    return undefined;
  }

  get account(): string {
    return this.resolveAccountId();
  }

  get baseURL(): string {
    return this.baseUrl;
  }

  private buildHeaders(options: RequestOptions): Record<string, string> {
    const isFme = options.product === "fme";
    const isAppSec = options.product === "appsec";
    const accountId = this.resolveAccountId();
    const headers: Record<string, string> = {
      ...(isFme || isAppSec ? {} : { "Harness-Account": accountId }),
      "User-Agent": HARNESS_MCP_USER_AGENT,
      ...options.headers,
    };
    // gRPC-proxy services (query-service, schema-service, config-service) require x-tenant-id,
    // consistent with how /log-service/ gets accountID in buildUrl.
    if (
      options.path.includes("/query-service/") ||
      options.path.includes("/schema-service/") ||
      options.path.includes("/config-service/")
    ) {
      headers["x-tenant-id"] = accountId;
    }
    this.applyDefaultAuth(headers, isFme, isAppSec);
    return headers;
  }

  private applyDefaultAuth(headers: Record<string, string>, isFme: boolean, isAppSec = false): void {
    if (isAppSec) {
      // Never forward Harness x-api-key, session x-harness-api-key, or HarnessID OAuth tokens to api.traceable.ai.
      deleteHeaderValues(headers, "x-api-key");
      const headerAppSecKey = deleteHeaderValues(headers, "x-harness-appsec-api-key")
        .map((value) => value.trim())
        .find((value) => value && !isPlaceholderCredential(value));

      if (getHeaderValue(headers, "authorization")) return;

      const appsecApiKey = headerAppSecKey ?? this.resolveAppSecKey();
      if (!appsecApiKey) {
        const remediation =
          this.mcpMode === "single-user"
            ? "Set HARNESS_APPSEC_API_KEY to a valid Traceable Platform API token (HARNESS_API_KEY is never forwarded to Traceable)."
            : `Supply a per-session Traceable token via the x-harness-appsec-api-key header (Harness credentials and HarnessID OAuth tokens are never forwarded to Traceable in ${this.mcpMode} mode).`;
        throw new HarnessApiError(
          `AppSec is not configured or authorized for this MCP session. ${remediation}`,
          401,
          "APPSEC_AUTH_MISSING",
        );
      }

      headers["Authorization"] = appsecApiKey;
      return;
    }

    if (this.mcpMode === "oauth" || this.mcpMode === "oauth-proxy") {
      deleteHeaderValues(headers, "x-api-key");
      if (isFme) {
        throw new HarnessApiError(
          `Legacy workspace-based FME calls are unavailable in ${this.mcpMode} mode. ` +
          "Pass org_id and project_id to use the Harness-native FME API.",
          401,
          "FME_AUTH_MISSING",
        );
      }
      if (getHeaderValue(headers, "authorization")) return;

      const token = this.resolveAccessToken();
      if (!token) {
        throw new HarnessApiError(
          "OAuth access token is unavailable for this MCP session.",
          401,
          "OAUTH_TOKEN_MISSING",
        );
      }
      headers["Authorization"] = `Bearer ${token}`;
      return;
    }

    if (isFme) {
      // FME/Split Admin APIs expect Bearer auth. Drop x-api-key here so
      // placeholder credentials are never forwarded to api.split.io.
      const headerApiKey = deleteHeaderValues(headers, "x-api-key")
        .map((value) => value.trim())
        .find((value) => value && !isPlaceholderCredential(value));

      // Preserve caller-provided auth instead of layering fallback credentials on top.
      if (getHeaderValue(headers, "authorization")) return;

      const fmeApiKey = headerApiKey && !isPlaceholderCredential(headerApiKey)
        ? headerApiKey
        : this.resolveFmeKey();

      if (!fmeApiKey) {
        const remediation = this.mcpMode === "multi-user"
          ? "Ensure the session x-harness-api-key is an FME-entitled Harness PAT/SAT. " +
            "Do not configure HARNESS_FME_API_KEY in multi-user mode."
          : "Configure an FME/Split Admin credential, " +
            "or set HARNESS_FME_API_KEY to a legacy Split admin key or FME-entitled Harness PAT/SAT. " +
            "A non-placeholder HARNESS_API_KEY may also be used when it is FME-entitled.";
        throw new HarnessApiError(
          "FME is not configured or authorized for this MCP session. " +
          `${remediation} ` +
          "Placeholder credentials such as \"dummy\" are not sent to api.split.io.",
          401,
          "FME_AUTH_MISSING",
        );
      }

      headers["Authorization"] = `Bearer ${fmeApiKey}`;
      return;
    }

    // Preserve caller-provided auth instead of layering fallback credentials on top.
    if (getHeaderValue(headers, "authorization")) return;

    // Non-FME Harness services continue to use the standard API-key header.
    if (!getHeaderValue(headers, "x-api-key")) {
      headers["x-api-key"] = this.resolveApiKey();
    }
  }

  /**
   * Resolve the UUID of the user authenticated by the current PAT.
   * Cached for the lifetime of the process and inflight-deduped so concurrent
   * callers share a single GET /ng/api/user/currentUser request.
   *
   * Used by callers (e.g. STO exemption approve/reject/promote) that need to
   * stamp the authenticated user as the actor without forcing the LLM to ask
   * the human for a UUID.
   */
  async getCurrentUserId(): Promise<string> {
    const cacheKey = `${this.resolveAccountId()}:${this.resolveAccessToken() ?? this.resolveApiKey()}`;
    if (this.currentUserCacheKey !== cacheKey) {
      this.currentUserId = undefined;
      this.currentUserPromise = undefined;
      this.currentUserCacheKey = cacheKey;
    }
    if (this.currentUserId) return this.currentUserId;
    if (this.currentUserPromise) return this.currentUserPromise;
    const inflightPromise = (async () => {
      const resp = await this.request<{ data?: { uuid?: string } }>({
        method: "GET",
        path: "/ng/api/user/currentUser",
      });
      const uuid = resp?.data?.uuid;
      if (!uuid) {
        throw new HarnessApiError(
          "Could not resolve current user UUID via /ng/api/user/currentUser. " +
          "The PAT may belong to a service account without a user identity.",
          500,
        );
      }
      if (this.currentUserCacheKey === cacheKey) {
        this.currentUserId = uuid;
      }
      return uuid;
    })();
    this.currentUserPromise = inflightPromise;
    try {
      return await inflightPromise;
    } catch (err) {
      if (this.currentUserPromise === inflightPromise) {
        this.currentUserPromise = undefined;
      }
      throw err;
    }
  }

  async request<T>(options: RequestOptions): Promise<T> {
    if (options.responseType === "sse") assertJsonEventStreamLimits(options.sseLimits);
    await this.rateLimiter.acquire();

    const method = options.method ?? "GET";
    const url = this.buildUrl(options);
    const headers = this.buildHeaders(options);

    if (hasExplicitBody(options.body)) {
      if (isFormDataBody(options.body)) {
        // Let fetch set multipart boundary — never force application/json
      } else if (typeof options.body === "string") {
        headers["Content-Type"] = headers["Content-Type"] ?? "application/yaml";
      } else {
        headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
      }
    }

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt - 1) * (0.5 + Math.random() * 0.5);
        log.debug(`Retry attempt ${attempt}/${this.maxRetries}`, { backoffMs: Math.round(backoff) });
        await new Promise((r) => setTimeout(r, backoff));
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Check if already aborted before starting the request
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
        }

        const timeoutController = new AbortController();
        const effectiveTimeout = options.timeoutMs ?? this.timeout;
        timer = setTimeout(() => timeoutController.abort(), effectiveTimeout);
        // Merge external signal (client disconnect) with timeout signal
        const signal = options.signal
          ? AbortSignal.any([options.signal, timeoutController.signal])
          : timeoutController.signal;

        const formBody = isFormDataBody(options.body) ? options.body : undefined;
        const bodyString = serializeRequestBody(options.body);
        const fetchBody: BodyInit | undefined = formBody ?? bodyString;

        log.debug(`${method} ${url}`);
        if (formBody) {
          log.debug("Request body", { body: "[multipart/form-data FormData]" });
        } else if (bodyString !== undefined) {
          log.debug("Request body", {
            body: this.logUnsafeBodies ? bodyString.slice(0, 1000) : redactJsonString(bodyString),
          });
        }

        const response = await fetch(url, {
          method,
          headers,
          body: fetchBody,
          signal,
        });

        // JSON/binary behavior is unchanged; SSE keeps the HTTP deadline through consumption.
        if (options.responseType !== "sse") clearTimeout(timer);

        if (!response.ok) {
          const body = await response.text();
          const parsed = parseApiError(body, options.path);

          const rawMessage = isGarbageMessage(parsed.message)
              ? (problemJsonErrorMessage(parsed) ?? humanizeHttpError(response.status, body))
              : parsed.message!;
          const message = enrichErrorMessage(rawMessage, parsed, options.path, response.status, options.errorPath);
          log.debug(`HTTP ${response.status} error`, {
            body: this.logUnsafeBodies ? body.slice(0, 1000) : redactJsonString(body),
          });
          const error = new HarnessApiError(
            message,
            response.status,
            parsed.code,
            parsed.correlationId,
          );

          if (
            RETRYABLE_STATUS_CODES.has(response.status) &&
            attempt < this.maxRetries &&
            isSafeRetry(options, method)
          ) {
            lastError = error;
            continue;
          }

          throw error;
        }

        if (options.responseType === "sse") {
          try {
            return await readJsonEventStream(response, signal, options.sseLimits!) as T;
          } catch (cause) {
            // Never reconnect a consumed stream, including when the overall HTTP deadline expires.
            if (timeoutController.signal.aborted && !options.signal?.aborted) {
              throw new HarnessApiError("Request timed out", 408, undefined, undefined, cause);
            }
            throw cause;
          }
        }

        // Hand response headers to the caller before the body is read — some
        // list endpoints report the population size only in `x-total-elements`.
        if (options.onResponseHeaders) {
          const responseHeaders: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            responseHeaders[key.toLowerCase()] = value;
          });
          options.onResponseHeaders(responseHeaders);
        }

        // Binary response mode — return raw ArrayBuffer (used for log/blob downloads).
        // When maxResponseBytes is set, Content-Length short-circuits and streaming
        // enforces a hard cap so oversized bodies never fully buffer into the heap.
        if (options.responseType === "buffer") {
          const buffer = await readResponseBuffer(response, options.maxResponseBytes);
          log.debug("Binary response", { bytes: buffer.byteLength });
          return buffer as T;
        }

        const text = await response.text();
        // Empty body on 2xx is a valid success (204 No Content; also 201 from
        // IaCM provider-registry create/update version, which returns no JSON).
        if (!text) {
          return { status: "SUCCESS", message: "No content" } as T;
        }
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch (parseErr) {
          const message = isHtmlBody(text)
            ? "Harness returned an HTML page instead of API JSON. " +
              "Check HARNESS_BASE_URL and whether this product route is deployed in that environment."
            : `Non-JSON response from ${method} ${options.path}: ${text.slice(0, 200)}`;
          throw new HarnessApiError(
            message,
            502,
            undefined,
            undefined,
            parseErr,
          );
        }
        log.debug("Response body", {
          body: this.logUnsafeBodies ? text.slice(0, 1000) : redactJsonString(text),
        });
        return data as T;
      } catch (err) {
        if (err instanceof HarnessApiError) throw err;
        if (err instanceof Error && err.name === "AbortError") {
          // External signal (client disconnect) — stop immediately, don't retry
          if (options.signal?.aborted) {
            throw new HarnessApiError("Request cancelled", 499, undefined, undefined, err);
          }
          // Timeout — retry if allowed (and policy permits)
          lastError = new HarnessApiError("Request timed out", 408, undefined, undefined, err);
          if (attempt < this.maxRetries && isSafeRetry(options, method)) continue;
          throw lastError;
        }
        lastError = transportError(err);
        if (attempt < this.maxRetries && isRetryableTransportError(err, options, method)) continue;
        throw lastError;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new HarnessApiError("Max retries exceeded", 500);
  }

  /**
   * Make a request and return the raw Response (for streaming).
   * Reuses auth, URL building, rate limiting, and retry on non-OK status
   * (before body consumption). Caller is responsible for reading the body.
   */
  async requestStream(options: RequestOptions): Promise<Response> {
    await this.rateLimiter.acquire();

    const method = options.method ?? "POST";
    const url = this.buildUrl(options);
    const headers = this.buildHeaders(options);

    if (hasExplicitBody(options.body)) {
      if (isFormDataBody(options.body)) {
        // boundary set by fetch
      } else if (typeof options.body === "string") {
        headers["Content-Type"] = headers["Content-Type"] ?? "application/yaml";
      } else {
        headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
      }
    }

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt - 1) * (0.5 + Math.random() * 0.5);
        log.debug(`Stream retry attempt ${attempt}/${this.maxRetries}`, { backoffMs: Math.round(backoff) });
        await new Promise((r) => setTimeout(r, backoff));
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
        }

        const timeoutController = new AbortController();
        const effectiveTimeout = options.timeoutMs ?? this.timeout;
        timer = setTimeout(() => timeoutController.abort(), effectiveTimeout);
        const signal = options.signal
          ? AbortSignal.any([options.signal, timeoutController.signal])
          : timeoutController.signal;

        const formBody = isFormDataBody(options.body) ? options.body : undefined;
        const bodyString = serializeRequestBody(options.body);
        const fetchBody: BodyInit | undefined = formBody ?? bodyString;

        log.debug(`STREAM ${method} ${url}`);

        const response = await fetch(url, { method, headers, body: fetchBody, signal });

        clearTimeout(timer);

        if (!response.ok) {
          const body = await response.text();
          const parsed = parseApiError(body, options.path);

          const rawMessage = isGarbageMessage(parsed.message)
              ? (problemJsonErrorMessage(parsed) ?? humanizeHttpError(response.status, body))
              : parsed.message!;
          const message = enrichErrorMessage(rawMessage, parsed, options.path, response.status, options.errorPath);
          const error = new HarnessApiError(message, response.status, parsed.code, parsed.correlationId);

          if (
            RETRYABLE_STATUS_CODES.has(response.status) &&
            attempt < this.maxRetries &&
            isSafeRetry(options, method)
          ) {
            lastError = error;
            continue;
          }
          throw error;
        }

        return response;
      } catch (err) {
        if (err instanceof HarnessApiError) throw err;
        if (err instanceof Error && err.name === "AbortError") {
          if (options.signal?.aborted) {
            throw new HarnessApiError("Request cancelled", 499, undefined, undefined, err);
          }
          lastError = new HarnessApiError("Request timed out", 408, undefined, undefined, err);
          if (attempt < this.maxRetries && isSafeRetry(options, method)) continue;
          throw lastError;
        }
        lastError = transportError(err);
        if (attempt < this.maxRetries && isRetryableTransportError(err, options, method)) continue;
        throw lastError;
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new HarnessApiError("Max retries exceeded", 500);
  }

  private buildUrl(options: RequestOptions): string {
    const baseUrl = (options.baseUrl ?? this.baseUrl).replace(/\/$/, "");
    let path = options.path;
    // Paths are routes only: query values belong in options.params. Reject URL
    // normalization syntax before fetch can reinterpret the intended endpoint.
    if (!path.startsWith("/") || path.startsWith("//") || /[?#\\\u0000-\u0020\u007f]/u.test(path) ||
        path.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))) {
      throw new Error("Invalid request path: use encoded path segments and options.params for query values");
    }

    const basePath = new URL(baseUrl).pathname.replace(/\/$/, "");
    if (basePath && basePath !== "/" && path.startsWith(`${basePath}/`)) {
      path = path.slice(basePath.length);
    }

    // Inject accountIdentifier into query params (used by most Harness APIs).
    // Some APIs (e.g. SEI) use only the Harness-Account header — skip when told.
    // FME/Split and Traceable AppSec APIs use neither Harness account query params nor Harness-Account header.
    const isExternalProduct = options.product === "fme" || options.product === "appsec";
    const params = new URLSearchParams();
    if (!options.headerBasedScoping && !isExternalProduct) {
      const accountId = this.resolveAccountId();
      params.set("accountIdentifier", accountId);
      params.set("routingId", accountId);

      // Log-service gateway expects accountID (capital ID) in query params
      if (path.includes("/log-service/")) {
        params.set("accountID", accountId);
      }
    }

    if (options.params) {
      for (const [key, value] of Object.entries(options.params)) {
        if (value === undefined || value === "") continue;
        if (!isExternalProduct && ACCOUNT_SCOPE_QUERY_KEYS.has(key)) {
          // The public global template catalog has its own account. Permit only
          // its single-template GET; routing and authentication stay session-bound.
          const isGlobalTemplateRead = key === "accountIdentifier"
            && value === "__GLOBAL_TEMPLATES_ACCOUNT_ID__"
            && options.method === "GET"
            && /^\/template\/api\/templates\/[^/]+$/.test(path);
          if (!isGlobalTemplateRead && (Array.isArray(value) || String(value) !== this.resolveAccountId())) {
            throw new Error(`Cannot override account scoping parameter "${key}"`);
          }
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            if (item !== undefined && item !== "") {
              params.append(key, String(item));
            }
          }
        } else {
          params.set(key, String(value));
        }
      }
    }

    const queryParts: string[] = [];
    params.forEach((value, key) => {
      queryParts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    });
    const queryString = queryParts.join('&');

    const url = queryString ? `${baseUrl}${path}?${queryString}` : `${baseUrl}${path}`;
    log.debug(`Built URL: ${url}`);
    return url;
  }
}
