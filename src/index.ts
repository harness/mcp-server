#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { appendFileSync, realpathSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingHttpHeaders } from "node:http";
import type { Express, Request, Response } from "express";
import { NodeStreamableHTTPServerTransport, toNodeHandler, toWebRequest } from "@modelcontextprotocol/node";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createMcpHandler, isLegacyRequest, McpServer } from "@modelcontextprotocol/server";
import { json } from "express";
import { loadConfig, type Config } from "./config.js";
import { setLogLevel, createLogger } from "./utils/logger.js";
import { HarnessClient } from "./client/harness-client.js";
import {
  runWithHarnessRequestCredentials,
  type HarnessRequestCredentials,
} from "./client/request-credentials.js";
import { RateLimiter } from "./utils/rate-limiter.js";
import { Registry } from "./registry/index.js";
import { registerAllTools } from "./tools/index.js";
import { registerAllResources } from "./resources/index.js";
import { registerAllPrompts } from "./prompts/index.js";
import { parseArgs, resolvePort, getVersion } from "./utils/cli.js";
import { configureElicitation, confirmationRequestStateVerifier } from "./utils/elicitation.js";
import { configurePreviewSigningKey } from "./code-engine/preview-token.js";
import { resolveCorsAllowOrigin, resolveHttpHostValidationOptions } from "./utils/http-hosts.js";
import { createMcpHttpAuthMiddleware, isLoopbackBindHost, validateHttpAuthForBindHost } from "./utils/http-auth.js";
import {
  refreshOAuthSessionCredential,
  registerOAuthProtectedResourceRoutes,
} from "./utils/oauth-auth.js";
import {
  createOAuthProxyRuntime,
  type OAuthProxyRuntime,
} from "./utils/oauth-proxy.js";
import {
  brokerProtectedResourceConfig,
  createOAuthBrokerRuntime,
  registerOAuthBrokerRoutes,
} from "./utils/oauth-broker.js";
import { loadEnvFile } from "./utils/env.js";
import { createAuditManager, type AuditManager } from "./audit/index.js";
import { SearchManager } from "./search/index.js";
import {
  InvalidSessionHeaderError,
  mergeConfigWithSessionHeaders,
  MissingSessionCredentialsError,
  parseRequestScopeHeaders,
} from "./utils/session-headers.js";
import { buildHttpHealthResponse } from "./utils/http-health.js";
import { beginSessionRequest, endSessionRequest, isSessionExpired, type HttpSessionActivity } from "./utils/http-sessions.js";
import { createHarnessHttpExpressApp } from "./utils/http-app.js";
import { MCP_APPS_EXTENSION_ID, mcpAppsEnabled } from "./apps/mcp-apps.js";
import { attachHarnessSkills } from "./skills/index.js";


const log = createLogger("main");

const registryCache = new Map<string, Registry>();

/** Registries are immutable for a config fingerprint, so modern per-request servers reuse one. */
function registryFor(config: Config, auditManager: AuditManager): Registry {
  const key = [
    config.HARNESS_TOOLSETS ?? "",
    config.HARNESS_SCHEMA_MODE,
    config.HARNESS_PIPELINE_VERSION ?? "",
    String(config.HARNESS_READ_ONLY),
    config.HARNESS_ORG ?? "",
    config.HARNESS_PROJECT ?? "",
    config.HARNESS_MCP_APPS ?? "",
    config.HARNESS_ACCOUNT_ID,
    config.HARNESS_MCP_MODE ?? "",
    config.HARNESS_BASE_URL,
  ].join("\0");
  const cached = registryCache.get(key);
  if (cached) return cached;
  const registry = new Registry(config, { auditManager });
  if (registryCache.size >= 64) {
    const oldest = registryCache.keys().next().value;
    if (oldest !== undefined) registryCache.delete(oldest);
  }
  registryCache.set(key, registry);
  return registry;
}

interface HarnessServerResult {
  server: McpServer;
  auditManager: AuditManager;
  searchManager: SearchManager;
}

interface OAuthSessionCredential {
  subject: string;
  identitySubject: string;
  accountId: string;
  accessToken: string;
}

/**
 * Create a fully-configured MCP server instance with all tools, resources, and prompts.
 * @param sharedAuditManager When set (HTTP mode), reuse this manager instead of creating one per session.
 * @param sharedRateLimiter When set (HTTP mode), every session and 2026 request shares one API throttle.
 * @param sharedClient When set, reuse this process-wide client. Request credentials come from the active HTTP call.
 */
export function createHarnessServer(
  config: Config,
  sharedAuditManager?: AuditManager,
  sharedSearchManager?: SearchManager,
  oauthCredential?: OAuthSessionCredential,
  sharedRateLimiter?: RateLimiter,
  sharedClient?: HarnessClient,
): HarnessServerResult {
  const auditManager = sharedAuditManager ?? createAuditManager(config);
  const client = sharedClient ?? new HarnessClient(config, sharedRateLimiter);
  if (!sharedClient && oauthCredential) {
    client.setAccountIdResolver(() => oauthCredential.accountId);
    client.setBearerTokenResolver(() => oauthCredential.accessToken);
  }
  const registry = registryFor(config, auditManager);
  const searchManager = sharedSearchManager ?? new SearchManager(config);

  const server = new McpServer(
    {
      name: "harness-mcp-server",
      version: getVersion(),
      icons: [{ src: "https://app.harness.io/favicon.ico" }],
      websiteUrl: "https://harness.io",
    },
    {
      capabilities: {
        logging: {},
        ...(mcpAppsEnabled(config) ? { extensions: { [MCP_APPS_EXTENSION_ID]: {} } } : {}),
      },
      cacheHints: {
        "tools/list": { ttlMs: 60_000, cacheScope: "private" },
        "prompts/list": { ttlMs: 60_000, cacheScope: "private" },
        "resources/list": { ttlMs: 60_000, cacheScope: "private" },
        "server/discover": { ttlMs: 60_000, cacheScope: "private" },
      },
      requestState: confirmationRequestStateVerifier(),
      instructions: [
        "Harness MCP server — manage CI/CD pipelines, code repos, PRs, services, environments, and more.",
        "",
        "URL SHORTCUT: All harness_ tools accept a `url` parameter. Paste any Harness UI URL and identifiers (org, project, resource type, ID) are auto-extracted. This works for nested resources too — a PR URL auto-extracts repo_id and pr_number.",
        "",
        "SCOPE: Project-scoped tools need org_id and project_id (or a Harness project URL) on the first call. Do not omit them expecting a default unless the field description names a configured default. resource_scope: account = account-level only, org = org_id, project = org_id+project; omit for the resource's default, and never use 'account' to skip a known org/project. Do not switch to resource_scope='account' just because a project-scoped lookup failed.",
        "",
        "COMMON PATTERNS:",
        "• Get PR details: harness_get(url='<Harness PR URL>')",
        "• List PR comments: harness_list(url='<Harness PR URL>', resource_type='pr_activity', filters={type: ['comment', 'code-comment']}) — comments are read from PR activity, not pr_comment",
        "• Add/update/delete PR comments: use resource_type='pr_comment' with harness_create/harness_update/harness_delete. Resolve or reopen a thread with harness_execute(resource_type='pr_comment', action='resolve' or 'unresolve', no body) — comment_id must be the parent comment, not a reply",
        "• List PR activity: harness_list(url='<Harness PR URL>', resource_type='pr_activity') — returns all comments, reviews, status changes",
        "• Get pipeline: harness_get(url='<Harness pipeline URL>')",
        "• Run pipeline: harness_execute(url='<Harness pipeline URL>', action='run', inputs={branch: 'main'})",
        "• Diagnose failure: harness_diagnose(url='<Harness execution URL>')",
        "",
        "DISCOVERY: Use harness_describe() to list all resource types, harness_describe(search_term='...') to find types by keyword, or harness_describe(resource_type='<type>') for operations and fields. Always search before telling the user a capability is unavailable.",
        "SCHEMA: Use harness_schema(resource_type='<type>') to fetch the exact JSON Schema for YAML entities (pipelines, templates, triggers, and others it lists). For any other type, harness_describe(resource_type='<type>') returns each operation's body fields.",
        "",
        "ENTITY SELECTION: When the user references an ordinal ('first repo', 'second artifact', 'latest execution'), pick the item at that index from the list response (0 = first, -1 = last). Do NOT substitute a different item or pick by name unless the user asks by name. If the list is empty, say so — never guess an ID.",
        "",
        "PR RESOURCES: pull_request, pr_activity, pr_reviewer, pr_check for reads; pr_comment for comment writes including resolve/unresolve. All accept URL or explicit repo_id + pr_number. To add a reviewer, pass body.reviewer_email from harness_list(user).",
        ...(config.HARNESS_PIPELINE_VERSION === "1"
          ? ["", "PIPELINES: Both v0 ('pipeline') and v1 ('pipeline_v1') are available. Default to v1. Use harness_describe for version detection hints."]
          : ["", "PIPELINES: Both v0 ('pipeline') and v1 ('pipeline_v1') are available. Default to v0 unless user explicitly requests v1 or 'agent pipeline'. Use harness_describe for version detection hints."]),
      ].join("\n"),
    },
  );

  configureElicitation({
    autoApproveRisk: config.HARNESS_AUTO_APPROVE_RISK as import("./registry/types.js").AutoApproveRisk,
    requestStateKey: config.HARNESS_MCP_REQUEST_STATE_KEY,
  });
  configurePreviewSigningKey(config.HARNESS_MCP_REQUEST_STATE_KEY);
  // Initialize search provider only if we created it (shared instances are pre-initialized)
  if (!sharedSearchManager) {
    searchManager.initialize().then(async () => {
      if (!searchManager.getProvider().isAvailable()) return;
      // Always index static content (schemas, examples, resource defs) — account-agnostic
      await searchManager.indexStaticContent(registry);
      // Pre-index tier-1 resources only in single-user mode where account is known
      if (config.HARNESS_MCP_MODE !== "multi-user") {
        await searchManager.initializeIndex(registry, client);
      }
    }).catch((err) => {
      log.error("SearchManager initialization failed", { error: String(err) });
    });
  }

  registerAllTools(server, registry, client, config, undefined, searchManager);
  registerAllResources(server, registry, client, config);
  registerAllPrompts(server);
  attachHarnessSkills(server, registry, config);

  return { server, auditManager, searchManager };
}

/**
 * Write a diagnostic line directly to a log file.
 * Used during disconnect/crash when stderr (console.error) may already be dead
 * because Claude Code closed the pipe.
 */
function logToFile(message: string, data?: Record<string, unknown>): void {
  try {
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      level: "error",
      module: "stdio-lifecycle",
      msg: message,
      ...data,
    });
    // Try env var first, then fall back to ~/.claude/harness-mcp.log
    const logPath = process.env.HARNESS_MCP_LOG_FILE
      ?? (process.env.HOME ? `${process.env.HOME}/.claude/harness-mcp.log` : undefined);
    if (logPath) {
      appendFileSync(logPath, entry + "\n");
    }
    // Also try stderr in case it's still alive
    console.error(entry);
  } catch {
    // Nothing we can do — both file and stderr are dead
  }
}

/**
 * Start the server in stdio mode — single persistent connection.
 */
async function startStdio(config: Config): Promise<void> {
  const client = new HarnessClient(config);
  const boot = createHarnessServer(config, undefined, undefined, undefined, undefined, client);
  const auditManager = boot.auditManager;
  const transport = new StdioServerTransport();
  log.info("harness-mcp-server connected via stdio", {
    pid: process.pid,
    node_version: process.version,
    uptime_s: Math.round(process.uptime()),
  });

  // --- Stdio disconnect diagnostics ---
  // Without these handlers, disconnects are completely silent because
  // stderr (where the logger writes) is piped through the same connection
  // that just broke. logToFile writes directly to disk as a fallback.
  let lastActivityTs = Date.now();
  const originalSend = transport.send.bind(transport) as (msg: never) => Promise<void>;
  transport.send = async (msg: never) => {
    lastActivityTs = Date.now();
    return originalSend(msg);
  };
  const stdioHandle = serveStdio(
    () => createHarnessServer(config, boot.auditManager, boot.searchManager, undefined, undefined, client).server,
    { transport },
  );

  process.stdin.on("data", () => { lastActivityTs = Date.now(); });

  process.stdin.on("end", () => {
    logToFile("stdin EOF — parent disconnected", {
      idle_ms: Date.now() - lastActivityTs,
      uptime_s: Math.round(process.uptime()),
      memory_mb: Math.round(process.memoryUsage.rss() / 1024 / 1024),
    });
    auditManager.close().catch(() => {}).finally(() => process.exit(0));
  });

  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    logToFile("stdout error — pipe broken", {
      code: err.code,
      idle_ms: Date.now() - lastActivityTs,
      uptime_s: Math.round(process.uptime()),
    });
    if (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED") {
      auditManager.close().catch(() => {}).finally(() => process.exit(0));
    }
  });

  let keepaliveTimer: ReturnType<typeof setInterval> | undefined;

  const shutdown = async (signal: string): Promise<void> => {
    if (keepaliveTimer) clearInterval(keepaliveTimer);
    log.info(`Received ${signal}, closing stdio transport...`, {
      idle_ms: Date.now() - lastActivityTs,
      uptime_s: Math.round(process.uptime()),
    });
    await auditManager.close();
    await stdioHandle.close();
    log.info("Stdio server closed");
    process.exit(0);
  };

  process.on("SIGINT", () => {
    shutdown("SIGINT").catch((err) => {
      logToFile("shutdown failed", { signal: "SIGINT", error: String(err) });
      process.exit(1);
    });
  });
  process.on("SIGTERM", () => {
    shutdown("SIGTERM").catch((err) => {
      logToFile("shutdown failed", { signal: "SIGTERM", error: String(err) });
      process.exit(1);
    });
  });

  // Keepalive check — detect half-dead connections where stdin hasn't sent EOF
  // but the parent process is gone. Exit immediately if reparented to init (ppid 1);
  // otherwise wait for idle timeout + stdin not readable.
  const KEEPALIVE_CHECK_MS = 30_000;
  const KEEPALIVE_TIMEOUT_MS = 5 * 60_000;
  keepaliveTimer = setInterval(() => {
    const idleMs = Date.now() - lastActivityTs;
    const reparented = process.ppid === 1;
    const stdinDead = !process.stdin.readable;

    if (reparented || (idleMs > KEEPALIVE_TIMEOUT_MS && stdinDead)) {
      logToFile("parent gone — exiting", {
        idle_ms: idleMs,
        reparented,
        stdin_readable: process.stdin.readable,
        uptime_s: Math.round(process.uptime()),
      });
      auditManager.close().catch(() => {}).finally(() => process.exit(0));
    }
  }, KEEPALIVE_CHECK_MS);
  keepaliveTimer.unref();
}

// ---------------------------------------------------------------------------
// Session store — maps session IDs to their MCP server + transport instances.
// ---------------------------------------------------------------------------
interface Session extends HttpSessionActivity {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
  oauthCredential?: OAuthSessionCredential;
  /** Captured at initialize. The access token is read from oauthCredential on each request. */
  credentials: HarnessRequestCredentials;
}

const REAP_INTERVAL_MS = 60_000; // check every minute

/**
 * Start the server in HTTP mode — stateful, session-based.
 * Each `initialize` request creates a persistent session (server + transport).
 * Subsequent requests re-use the session via the `mcp-session-id` header.
 * GET /mcp opens an SSE stream for server-initiated messages (progress, elicitation).
 * DELETE /mcp terminates a session.
 * Uses the MCP SDK's Express adapter which provides automatic DNS rebinding protection
 * when bound to localhost (validates Host header against allowed hostnames).
 */
export interface HarnessHttpRuntime {
  app: Express;
  host: string;
  port: number;
  sessionCount: () => number;
  close: () => Promise<void>;
}

/**
 * Create the Express HTTP runtime for Harness MCP without binding a listening socket.
 * Shared by `startHttp()` and HTTP integration tests so both exercise the exact same
 * auth, header parsing, 2025 session routing, 2026 stateless handler, and request context.
 */
export async function createHarnessHttpRuntime(
  config: Config,
  opts: { host?: string; port?: number } = {},
): Promise<HarnessHttpRuntime> {
  const host = opts.host ?? process.env.HOST ?? "127.0.0.1";
  const port = opts.port ?? 3000;

  validateHttpAuthForBindHost(host, config);

  const hostValidationOptions = resolveHttpHostValidationOptions(host, config);
  const app = createHarnessHttpExpressApp(hostValidationOptions);
  let oauthProxyRuntime: OAuthProxyRuntime | undefined;

  // Trust reverse proxies / load balancers in front of the server so req.ip
  // resolves to the real client (from X-Forwarded-For) instead of the proxy
  // socket peer. Without this, per-IP rate limiting buckets every client
  // behind the LB into a single counter. Default 0 = trust nothing.
  if (config.HARNESS_MCP_TRUST_PROXY > 0) {
    app.set("trust proxy", config.HARNESS_MCP_TRUST_PROXY);
  }

  // CORS — allow GET, POST, DELETE for session-based MCP
  app.use((req, res, next) => {
    const requestOrigin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    res.setHeader(
      "Access-Control-Allow-Origin",
      resolveCorsAllowOrigin(requestOrigin, host, port, hostValidationOptions.allowedHosts),
    );
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, x-harness-api-key, x-harness-appsec-api-key, x-harness-account-id, x-harness-org, x-harness-project, x-harness-pipeline-version, x-harness-auto-approve-risk");
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
    next();
  });

  if (config.HARNESS_MCP_MODE === "oauth-proxy") {
    oauthProxyRuntime = createOAuthProxyRuntime(config);
    await oauthProxyRuntime.vault.connect?.();
    registerOAuthProtectedResourceRoutes(app, brokerProtectedResourceConfig(config));
    registerOAuthBrokerRoutes(app, createOAuthBrokerRuntime(oauthProxyRuntime));
  } else if (config.HARNESS_MCP_MODE === "oauth") {
    registerOAuthProtectedResourceRoutes(app, config);
  }

  // Rate-limit before authentication so unknown-kid JWKS refreshes cannot be forced unbounded.
  const ipHits = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_LIMIT = 60;

  app.use((req, res, next) => {
    if (req.path === "/health" || req.method === "OPTIONS") {
      next();
      return;
    }
    const ip = req.ip ?? "unknown";
    const now = Date.now();
    let entry = ipHits.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + RATE_WINDOW_MS };
      ipHits.set(ip, entry);
    }
    entry.count++;
    if (entry.count > RATE_LIMIT) {
      res.status(429).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Too many requests. Try again later." },
        id: null,
      });
      return;
    }
    next();
  });

  // Auth gate before body parsing — reject unauthenticated requests without allocating body memory
  app.use(createMcpHttpAuthMiddleware(config, oauthProxyRuntime));

  const maxBodySize = config.HARNESS_MAX_BODY_SIZE_MB * 1024 * 1024;
  app.use(json({ limit: maxBodySize }));

  if (
    !isLoopbackBindHost(host) &&
    (config.HARNESS_MCP_MODE === "multi-user" ||
      config.HARNESS_MCP_MODE === "oauth" ||
      config.HARNESS_MCP_MODE === "oauth-proxy") &&
    (!config.HARNESS_MCP_REQUEST_STATE_KEY ||
      Buffer.byteLength(config.HARNESS_MCP_REQUEST_STATE_KEY, "utf8") < 32)
  ) {
    log.warn(
      "HARNESS_MCP_REQUEST_STATE_KEY is unset or shorter than 32 bytes in hosted HTTP mode; set a shared >=32-byte key across all replicas so 2026-07-28 confirmations verify across pods",
      { mode: config.HARNESS_MCP_MODE },
    );
  }

  // ---- Session store ----
  const sessions = new Map<string, Session>();
  const sharedAuditManager = createAuditManager(config);
  const sharedSearchManager = new SearchManager(config);
  const sharedRateLimiter = new RateLimiter(config.HARNESS_RATE_LIMIT_RPS);
  const sharedClient = new HarnessClient(config, sharedRateLimiter);

  function readOAuthCredential(res: Response): OAuthSessionCredential | undefined {
    if (config.HARNESS_MCP_MODE !== "oauth" && config.HARNESS_MCP_MODE !== "oauth-proxy") {
      return undefined;
    }
    return {
      subject: res.locals.harnessOAuthClaims.sub as string,
      identitySubject: (
        res.locals.harnessOAuthIdentitySubject as string | undefined
      ) ?? res.locals.harnessOAuthClaims.sub as string,
      accountId: res.locals.harnessOAuthAccountId as string,
      accessToken: res.locals.harnessOAuthAccessToken as string,
    };
  }

  function credentialsFor(
    sessionConfig: Config & { HARNESS_APPSEC_SESSION_API_KEY?: string },
    oauth?: OAuthSessionCredential,
  ): HarnessRequestCredentials {
    return {
      apiKey: sessionConfig.HARNESS_API_KEY,
      accountId: oauth?.accountId ?? sessionConfig.HARNESS_ACCOUNT_ID,
      accessToken: oauth?.accessToken,
      appsecApiKey: sessionConfig.HARNESS_APPSEC_SESSION_API_KEY,
      identitySubject: oauth?.identitySubject,
      defaultOrg: sessionConfig.HARNESS_ORG,
      defaultProject: sessionConfig.HARNESS_PROJECT,
    };
  }

  function liveCredentials(
    session: Session,
    headers?: IncomingHttpHeaders,
  ): HarnessRequestCredentials {
    const requestScope = headers ? parseRequestScopeHeaders(headers) : undefined;
    return {
      ...session.credentials,
      accountId: session.oauthCredential?.accountId ?? session.credentials.accountId,
      accessToken: session.oauthCredential?.accessToken,
      identitySubject: session.oauthCredential?.identitySubject ?? session.credentials.identitySubject,
      ...(requestScope?.defaultOrg !== undefined ? { defaultOrg: requestScope.defaultOrg } : {}),
      ...(requestScope?.defaultProject !== undefined ? { defaultProject: requestScope.defaultProject } : {}),
    };
  }
  // In HTTP mode: initialize + index static content using a baseline registry (no account needed)
  const baseRegistry = new Registry(config, { auditManager: sharedAuditManager });
  sharedSearchManager.initialize().then(async () => {
    if (sharedSearchManager.getProvider().isAvailable()) {
      await sharedSearchManager.indexStaticContent(baseRegistry);
    }
  }).catch((err) => {
    log.error("Shared SearchManager initialization failed", { error: String(err) });
  });

  async function destroySession(sessionId: string): Promise<void> {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    await session.transport.close().catch(() => {});
    await session.server.close().catch(() => {});
    log.info("Session destroyed", { sessionId, remaining: sessions.size });
  }

  // TTL reaper — evicts idle sessions and expired rate-limit entries
  const reaper = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (isSessionExpired(session, config.MCP_SESSION_TTL_MS, now)) {
        log.info("Reaping idle session", { sessionId: id });
        destroySession(id);
      }
    }
    // Evict expired rate-limit entries to prevent unbounded map growth
    for (const [ip, entry] of ipHits) {
      if (now >= entry.resetAt) {
        ipHits.delete(ip);
      }
    }
  }, REAP_INTERVAL_MS);
  reaper.unref();

  const httpCall = new AsyncLocalStorage<{ req: Request; res: Response; sessionConfig: Config }>();
  const modernHandler = toNodeHandler(createMcpHandler(() => {
    const stored = httpCall.getStore();
    const sessionConfig = stored?.sessionConfig ?? config;
    return createHarnessServer(
      sessionConfig,
      sharedAuditManager,
      sharedSearchManager,
      undefined,
      sharedRateLimiter,
      sharedClient,
    ).server;
  }, { legacy: "reject" }), { maxRequestBodySize: maxBodySize });

  // ---- Routes ----

  // Health check (includes session count and search readiness for observability)
  app.get("/health", (_req, res) => {
    const search = sharedSearchManager.getReadiness();
    const health = buildHttpHealthResponse(search, sessions.size);
    res.status(health.statusCode).json(health.body);
  });

  // POST /mcp — 2026-07-28 requests are stateless; 2025 clients keep session routing.
  app.post("/mcp", async (req, res) => {
    const webRequest = await toWebRequest(req, req.body);
    if (!(await isLegacyRequest(webRequest, req.body))) {
      let oauthCredential: OAuthSessionCredential | undefined;
      let sessionConfig: Config;
      try {
        oauthCredential = readOAuthCredential(res);
        const headerConfig = mergeConfigWithSessionHeaders(config, req.headers);
        sessionConfig = oauthCredential
          ? { ...headerConfig, HARNESS_ACCOUNT_ID: oauthCredential.accountId }
          : headerConfig;
      } catch (err) {
        if (err instanceof InvalidSessionHeaderError) {
          if (!res.headersSent) {
            res.status(400).json({
              jsonrpc: "2.0",
              error: { code: -32602, message: err.message },
              id: null,
            });
          }
          return;
        }
        throw err;
      }
      await httpCall.run({ req, res, sessionConfig }, () => runWithHarnessRequestCredentials(
        credentialsFor(sessionConfig, oauthCredential),
        () => modernHandler(req, res, req.body),
      ));
      return;
    }

    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    // Existing session — route request to its transport
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (!session) {
        res.status(404).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Session not found. Send an initialize request to start a new session." },
          id: null,
        });
        return;
      }
      if (!refreshOAuthSessionCredential(session.oauthCredential, res.locals)) {
        res.status(403).json({
          jsonrpc: "2.0",
          error: { code: -32003, message: "This MCP session belongs to another OAuth subject." },
          id: null,
        });
        return;
      }
      let requestCredentials: HarnessRequestCredentials;
      try {
        requestCredentials = liveCredentials(session, req.headers);
      } catch (err) {
        if (err instanceof InvalidSessionHeaderError) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32602, message: err.message },
            id: null,
          });
          return;
        }
        throw err;
      }
      beginSessionRequest(session);
      try {
        await runWithHarnessRequestCredentials(requestCredentials, () =>
          session.transport.handleRequest(req, res, req.body));
      } catch (err) {
        log.error("Error handling session request", { sessionId, error: String(err) });
        if (!res.headersSent) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32700, message: "Invalid request" },
            id: null,
          });
        }
      } finally {
        endSessionRequest(session);
      }
      return;
    }

    // No session header — must be an initialize request. Create a new session.
    let server: McpServer | undefined;
    let transport: NodeStreamableHTTPServerTransport | undefined;
    try {
      const oauthCredential = readOAuthCredential(res);
      const headerConfig = mergeConfigWithSessionHeaders(config, req.headers);
      const sessionConfig = oauthCredential
        ? { ...headerConfig, HARNESS_ACCOUNT_ID: oauthCredential.accountId }
        : headerConfig;
      const credentials = credentialsFor(sessionConfig, oauthCredential);
      const result = createHarnessServer(
        sessionConfig,
        sharedAuditManager,
        sharedSearchManager,
        undefined,
        sharedRateLimiter,
        sharedClient,
      );
      server = result.server;
      transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, {
            server: server!,
            transport: transport!,
            lastActivity: Date.now(),
            activeRequests: 0,
            oauthCredential,
            credentials,
          });
          log.info("Session created", { sessionId: id, total: sessions.size });
        },
      });

      transport.onclose = () => {
        if (transport!.sessionId) {
          destroySession(transport!.sessionId);
        }
      };

      await server.connect(transport);
      await runWithHarnessRequestCredentials(credentials, () => transport!.handleRequest(req, res, req.body));
    } catch (err) {
      if (err instanceof InvalidSessionHeaderError) {
        if (!res.headersSent) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32602, message: err.message },
            id: null,
          });
        }
        return;
      }
      if (err instanceof MissingSessionCredentialsError) {
        log.warn("Session rejected — missing credentials", { error: err.message });
        if (!res.headersSent) {
          res.status(401).json({
            jsonrpc: "2.0",
            error: { code: -32001, message: err.message },
            id: null,
          });
        }
        return;
      }
      log.error("Error initializing session", { error: String(err) });
      if (!res.headersSent) {
        res.status(400).json({
          jsonrpc: "2.0",
          error: { code: -32700, message: "Invalid request. Send a JSON-RPC initialize message to start a session." },
          id: null,
        });
      }
      await transport?.close();
      await server?.close();
    }
  });

  // GET /mcp — SSE stream for server-initiated messages (progress, elicitation)
  app.get("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "mcp-session-id header is required. Initialize a session first via POST." },
        id: null,
      });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session not found. Send an initialize request to start a new session." },
        id: null,
      });
      return;
    }
    if (!refreshOAuthSessionCredential(session.oauthCredential, res.locals)) {
      res.status(403).json({
        jsonrpc: "2.0",
        error: { code: -32003, message: "This MCP session belongs to another OAuth subject." },
        id: null,
      });
      return;
    }

    beginSessionRequest(session);
    let streamClosed = false;
    const markStreamClosed = (): void => {
      if (streamClosed) return;
      streamClosed = true;
      endSessionRequest(session);
    };
    res.once("close", markStreamClosed);
    try {
      await runWithHarnessRequestCredentials(liveCredentials(session), () => session.transport.handleRequest(req, res));
    } catch (err) {
      log.error("Error handling SSE request", { sessionId, error: String(err) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Failed to establish SSE stream" },
          id: null,
        });
      }
      markStreamClosed();
    } finally {
      if (res.writableEnded) {
        markStreamClosed();
      }
    }
  });

  // DELETE /mcp — terminate a session
  app.delete("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "mcp-session-id header is required." },
        id: null,
      });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session not found." },
        id: null,
      });
      return;
    }
    if (!refreshOAuthSessionCredential(session.oauthCredential, res.locals)) {
      res.status(403).json({
        jsonrpc: "2.0",
        error: { code: -32003, message: "This MCP session belongs to another OAuth subject." },
        id: null,
      });
      return;
    }

    beginSessionRequest(session);
    try {
      await runWithHarnessRequestCredentials(liveCredentials(session), () => session.transport.handleRequest(req, res));
    } catch (err) {
      log.error("Error handling DELETE request", { sessionId, error: String(err) });
    } finally {
      endSessionRequest(session);
    }
    destroySession(sessionId);
  });

  const close = async (): Promise<void> => {
    clearInterval(reaper);
    await Promise.allSettled(
      [...sessions.keys()].map((id) => destroySession(id)),
    );
    await sharedAuditManager.close().catch(() => {});
  };

  return {
    app,
    host,
    port,
    sessionCount: () => sessions.size,
    close,
  };
}

/**
 * Start the server in HTTP mode — stateful, session-based for 2025 clients and stateless for 2026-07-28.
 */
async function startHttp(config: Config, port: number): Promise<void> {
  const host = process.env.HOST || "127.0.0.1";
  const runtime = await createHarnessHttpRuntime(config, { host, port });
  const { app } = runtime;

  // Graceful shutdown — drain in-flight requests, then close all sessions
  const httpServer = app.listen(port, host, () => {
    log.info(`harness-mcp-server listening on http://${host}:${port}`);
    log.info(`  POST   /mcp    — MCP endpoint (session-based, DNS rebinding protected)`);
    log.info(`  GET    /mcp    — SSE stream (progress, elicitation)`);
    log.info(`  DELETE /mcp    — Terminate session`);
    log.info(`  GET    /health — Health check`);
  });

  let draining = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (draining) return; // prevent double-shutdown
    draining = true;
    log.info(`Received ${signal}, draining...`);

    // 1. Stop accepting new connections
    httpServer.close(() => {
      log.info("HTTP server closed — no new connections");
    });

    // 2. Reject new requests immediately via middleware
    app.use((_req, res, _next) => {
      res.status(503).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Server is shutting down" },
        id: null,
      });
    });

    // 3. Close all sessions (terminates SSE streams, notifies transports)
    await runtime.close();

    // 4. Allow in-flight responses to flush, then exit
    const DRAIN_TIMEOUT_MS = 10_000;
    setTimeout(() => {
      log.warn("Drain timeout — forcing exit");
      process.exit(1);
    }, DRAIN_TIMEOUT_MS).unref();

    // Check periodically if all connections are closed
    const drainCheck = setInterval(() => {
      httpServer.getConnections((err, count) => {
        if (err || count === 0) {
          clearInterval(drainCheck);
          log.info("All connections drained, exiting");
          process.exit(0);
        }
        log.debug("Draining...", { connections: count });
      });
    }, 500);
    drainCheck.unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

async function main(): Promise<void> {
  // Parse CLI args first to get env file path
  const { transport, envFile } = parseArgs();

  // Load .env file (custom path if specified, otherwise .env in current directory)
  loadEnvFile(envFile);

  // Resolve the HTTP port after dotenv is loaded so --env-file PORT is honored.
  const port = resolvePort();

  // Global error handlers for runtime errors.
  // Node 20+ defaults --unhandled-rejections=throw, so unhandled rejections
  // crash the process. We catch them to log context before exiting.
  // Note: CLI parsing and .env loading happen before these handlers are installed,
  // which is intentional — CLI errors should fail fast.
  process.on("unhandledRejection", (reason) => {
    const data = { error: String(reason), stack: (reason as Error)?.stack };
    log.error("Unhandled promise rejection — exiting", data);
    logToFile("unhandledRejection — exiting", data);
    process.exit(1);
  });
  process.on("uncaughtException", (err) => {
    const data = { error: err.message, stack: err.stack, code: (err as NodeJS.ErrnoException).code };
    log.error("Uncaught exception — exiting", data);
    logToFile("uncaughtException — exiting", data);
    process.exit(1);
  });

  const config = loadConfig();
  setLogLevel(config.LOG_LEVEL);

  if (
    (
      config.HARNESS_MCP_MODE === "multi-user"
      || config.HARNESS_MCP_MODE === "oauth"
      || config.HARNESS_MCP_MODE === "oauth-proxy"
    )
    && transport === "stdio"
  ) {
    throw new Error(
      `${config.HARNESS_MCP_MODE} mode is only supported with HTTP transport. ` +
      "Use --transport http or set HARNESS_MCP_MODE=single-user for stdio.",
    );
  }

  log.info("Starting harness-mcp-server", {
    transport,
    mode: config.HARNESS_MCP_MODE,
    baseUrl: config.HARNESS_BASE_URL,
    accountId: config.HARNESS_ACCOUNT_ID || "(per-session)",
    defaultOrg: config.HARNESS_ORG ?? "(none)",
    defaultProject: config.HARNESS_PROJECT ?? "(none)",
    toolsets: config.HARNESS_TOOLSETS ?? "(all)",
  });

  if (transport === "stdio") {
    await startStdio(config);
  } else {
    await startHttp(config, port);
  }
}

// Run main() only when this file is the process entrypoint. argv[1] is a symlink
// when launched via npx / npm bin shims, so resolve it before comparing.
function isEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entryArg)).href;
  } catch {
    return import.meta.url === pathToFileURL(entryArg).href;
  }
}

if (isEntrypoint()) {
  main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
