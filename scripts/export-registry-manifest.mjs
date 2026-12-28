#!/usr/bin/env node

/**
 * Export a deterministic machine-readable contract manifest (`registry-contract-manifest.json`)
 * and optionally self-contained skill bundles (`--export-skills <dir>`) from `build/`.
 *
 * Used by downstream repositories in CI to verify that
 * every `harness_*` tool, `ToolsetName`, canonical `resource_type`, operation, execute
 * action, filter field, and `schema:///` URI referenced in external skills matches
 * `harness/mcp-server` without silent drift.
 *
 * Usage:
 *   pnpm build && node scripts/export-registry-manifest.mjs [--out path/to/manifest.json] [--export-skills path/to/dir]
 *   node scripts/export-registry-manifest.mjs --check --out path/to/manifest.json
 *   node scripts/export-registry-manifest.mjs --compatible-with path/to/baseline-manifest.json
 *
 * Runtime-only limits (intentionally NOT encoded in static manifest JSON):
 *   - Dynamic `routeResolver` / `pathBuilder` mode selection (e.g. FME legacy `workspace_id` vs
 *     Harness-native `org_id` + `project_id` mutual exclusion).
 *   - Imperative `EndpointSpec.validateInput` / `bodyBuilder` checks (e.g. v0 vs v1 pipeline YAML
 *     dialect inspection, base64/multipart payload checks, mutually exclusive body fields).
 *   - Live backend state, entitlements/licenses, OPA governance policies, and entity existence.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { nodeSkillFiles } from "@modelcontextprotocol/server/ext/skills/node";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const urlParserModPath = join(ROOT, "build", "utils", "url-parser.js");
const { applyUrlDefaults, parseHarnessUrl } = existsSync(urlParserModPath)
  ? await import(urlParserModPath)
  : { applyUrlDefaults: (a) => ({ ...a }), parseHarnessUrl: () => undefined };

const RISK_RANK = Object.freeze({
  read: 0,
  low_write: 1,
  medium_write: 2,
  high_write: 3,
  destructive: 4,
});

export const MANIFEST_RUNTIME_LIMITS = Object.freeze([
  "dynamic_route_resolver_mode_selection",
  "imperative_validate_input_and_body_builders",
  "backend_entitlements_governance_and_state",
]);

function endpointContracts(specs) {
  return Object.fromEntries(Object.keys(specs).sort().map((name) => {
    const spec = specs[name];
    return [name, {
      policy: spec.operationPolicy,
      ...(spec.scope && { scope: spec.scope }),
      pathParams: Object.keys(spec.pathParams ?? {}),
      requiredParams: (spec.paramsSchema?.fields ?? []).filter((f) => f.required).map((f) => f.name).sort(),
      bodyFields: (spec.bodySchema?.fields ?? []).map(({ name, type, required }) => ({ name, type, required })),
    }];
  }));
}

export async function generateRegistryContractManifest(rootDir = ROOT) {
  const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
  const registryModPath = join(rootDir, "build", "registry", "index.js");
  const schemasModPath = join(rootDir, "build", "data", "schemas", "index.js");
  const builtSkillsDir = join(rootDir, "build", "skills", "catalog");

  if (!existsSync(registryModPath) || !existsSync(schemasModPath) || !existsSync(builtSkillsDir)) {
    throw new Error("build/ artifacts not found — run `pnpm build` first.");
  }

  const {
    Registry,
    ALL_TOOLSET_NAMES,
    DEPRECATED_RESOURCE_TYPE_ALIASES,
  } = await import(registryModPath);
  const { VALID_SCHEMAS } = await import(schemasModPath);

  const config = {
    HARNESS_API_KEY: "pat.manifest.gen.token",
    HARNESS_ACCOUNT_ID: "manifest",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_TOOLSETS: ALL_TOOLSET_NAMES.map((n) => `+${n}`).join(","),
    HARNESS_API_TIMEOUT_MS: 30_000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "error",
  };
  const reg = new Registry(config);

  const resources = {};
  for (const rt of [...reg.getAllResourceTypes()].sort()) {
    const def = reg.getResource(rt);
    resources[rt] = {
      toolset: def.toolset,
      scope: def.scope,
      operations: Object.keys(def.operations).sort(),
      executeActions: Object.keys(def.executeActions ?? {}).sort(),
      identifierFields: [...def.identifierFields],
      listFilterFields: (def.listFilterFields ?? []).map((f) => f.name).sort(),
      requiredListFilters: (def.listFilterFields ?? []).filter((f) => f.required).map((f) => f.name).sort(),
      operationContracts: endpointContracts(def.operations),
      actionContracts: endpointContracts(def.executeActions ?? {}),
    };
  }

  const catalog = await SkillCatalog.load(nodeSkillFiles(builtSkillsDir), { strict: true });
  if (catalog.entries.length === 0) {
    throw new Error("build/skills/catalog contains 0 skills — run `pnpm build` first.");
  }
  const { registerAllTools } = await import(join(rootDir, "build", "tools", "index.js"));
  const tools = [];
  registerAllTools({ registerTool: (name) => tools.push(name) }, reg, { account: config.HARNESS_ACCOUNT_ID }, config);
  const skills = catalog.entries.map((e) => ({
    name: e.frontmatter.name,
    uri: e.uri,
    toolsets: e.frontmatter.metadata?.toolsets ?? "",
    ownsResources: e.frontmatter.metadata?.["owns-resources"] ?? "",
    files: Array.isArray(e.resources) ? e.resources.map((r) => r.uri) : [],
  }));

  return {
    schemaVersion: 1,
    serverVersion: pkg.version,
    tools,
    toolsets: [...ALL_TOOLSET_NAMES].sort(),
    deprecatedResourceAliases: Object.fromEntries(
      Object.entries(DEPRECATED_RESOURCE_TYPE_ALIASES).sort(([a], [b]) => a.localeCompare(b)),
    ),
    schemaUris: [...VALID_SCHEMAS].sort().map((s) => `schema:///${s}`),
    resources,
    skills,
  };
}

function resolveThroughExistingAncestor(targetPath) {
  const lexical = resolve(targetPath);
  const root = parse(lexical).root;
  const tailSegments = [];
  let cursor = lexical;
  while (!existsSync(cursor) && cursor !== root) {
    tailSegments.unshift(basename(cursor));
    cursor = dirname(cursor);
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tailSegments.length > 0 ? join(realBase, ...tailSegments) : realBase;
}

function assertSafeSkillsExportDest(dest, rootDir = ROOT, cwd = process.cwd()) {
  const resolvedDest = resolveThroughExistingAncestor(dest);
  const resolvedRoot = resolveThroughExistingAncestor(rootDir);
  const resolvedCwd = resolveThroughExistingAncestor(cwd);
  const builtSkillsDir = join(resolvedRoot, "build", "skills", "catalog");
  const isSameOrAncestor = (ancestor, child) =>
    child === ancestor || child.startsWith(`${ancestor}${sep}`);

  if (
    resolvedDest === parse(resolvedDest).root ||
    isSameOrAncestor(resolvedDest, resolvedRoot) ||
    isSameOrAncestor(resolvedDest, resolvedCwd) ||
    isSameOrAncestor(resolvedDest, builtSkillsDir) ||
    isSameOrAncestor(resolvedRoot, resolvedDest) ||
    existsSync(join(resolvedDest, ".git"))
  ) {
    throw new Error(`Refusing to overwrite unsafe --export-skills destination '${dest}'`);
  }
}

export function exportSkillBundles(targetDir, rootDir = ROOT) {
  const builtSkillsDir = join(rootDir, "build", "skills", "catalog");
  if (!existsSync(builtSkillsDir)) {
    throw new Error("build/skills/catalog not found — run `pnpm build` first.");
  }
  const dest = resolve(targetDir);
  assertSafeSkillsExportDest(dest, rootDir);
  mkdirSync(dest, { recursive: true });
  cpSync(builtSkillsDir, dest, { recursive: true });
}

function compareEndpointContract(kind, resourceType, name, prevContract, nextContract, breaking, additive) {
  const label = `${resourceType}.${kind}:${name}`;
  const prevRisk = prevContract?.policy?.risk;
  const nextRisk = nextContract?.policy?.risk;
  if (prevRisk !== nextRisk) {
    const prevRank = RISK_RANK[prevRisk] ?? -1;
    const nextRank = RISK_RANK[nextRisk] ?? -1;
    if (prevRisk && nextRisk && prevRank >= 0 && nextRank >= 0 && nextRank > prevRank) {
      breaking.push(`${label}: policy.risk escalated from '${prevRisk}' to '${nextRisk}'`);
    } else if (prevRisk && nextRisk && prevRank >= 0 && nextRank >= 0 && nextRank < prevRank) {
      breaking.push(
        `${label}: policy.risk downgraded from '${prevRisk}' to '${nextRisk}' (alters safety/read-only gating)`,
      );
    } else {
      breaking.push(
        `${label}: policy.risk changed from ${JSON.stringify(prevRisk ?? null)} to ${JSON.stringify(nextRisk ?? null)}`,
      );
    }
  }

  const prevDestructiveWhen = prevContract?.policy?.destructiveWhen ?? null;
  const nextDestructiveWhen = nextContract?.policy?.destructiveWhen ?? null;
  if (prevDestructiveWhen !== nextDestructiveWhen) {
    breaking.push(
      `${label}: policy.destructiveWhen changed from ${JSON.stringify(prevDestructiveWhen)} to ${JSON.stringify(nextDestructiveWhen)}`,
    );
  }

  if ((prevContract?.scope ?? null) !== (nextContract?.scope ?? null)) {
    breaking.push(
      `${label}: endpoint scope changed from ${JSON.stringify(prevContract?.scope ?? null)} to ${JSON.stringify(nextContract?.scope ?? null)}`,
    );
  }

  const prevReqParams = new Set(prevContract?.requiredParams ?? []);
  const nextReqParams = new Set(nextContract?.requiredParams ?? []);
  for (const param of nextReqParams) {
    if (!prevReqParams.has(param)) {
      breaking.push(`${label}: added required param '${param}'`);
    }
  }
  for (const param of prevReqParams) {
    if (!nextReqParams.has(param)) {
      additive.push(`${label}: relaxed required param '${param}'`);
    }
  }

  const prevBody = new Map((prevContract?.bodyFields ?? []).map((f) => [f.name, f]));
  const nextBody = new Map((nextContract?.bodyFields ?? []).map((f) => [f.name, f]));
  for (const [fieldName, prevField] of prevBody.entries()) {
    const nextField = nextBody.get(fieldName);
    if (!nextField) {
      breaking.push(`${label}: removed body field '${fieldName}'`);
    } else if (prevField.required && !nextField.required) {
      additive.push(`${label}: relaxed required body field '${fieldName}'`);
    }
  }
  for (const [fieldName, nextField] of nextBody.entries()) {
    const prevField = prevBody.get(fieldName);
    if (!prevField) {
      if (nextField.required) {
        breaking.push(`${label}: added required body field '${fieldName}'`);
      } else {
        additive.push(`${label}: added optional body field '${fieldName}'`);
      }
      continue;
    }
    if (!prevField.required && nextField.required) {
      breaking.push(`${label}: body field '${fieldName}' became required`);
    }
    if (prevField.type !== nextField.type) {
      breaking.push(`${label}: body field '${fieldName}' type changed from '${prevField.type}' to '${nextField.type}'`);
    }
  }
}

export function compareRegistryManifests(baseline, current) {
  const breaking = [];
  const additive = [];

  if (baseline?.schemaVersion !== current?.schemaVersion) {
    breaking.push(`schemaVersion changed from ${String(baseline?.schemaVersion)} to ${String(current?.schemaVersion)}`);
  }

  const prevTools = new Set(baseline?.tools ?? []);
  const nextTools = new Set(current?.tools ?? []);
  for (const tool of prevTools) {
    if (!nextTools.has(tool)) breaking.push(`removed tool '${tool}'`);
  }
  for (const tool of nextTools) {
    if (!prevTools.has(tool)) additive.push(`added tool '${tool}'`);
  }

  const prevToolsets = new Set(baseline?.toolsets ?? []);
  const nextToolsets = new Set(current?.toolsets ?? []);
  for (const ts of prevToolsets) {
    if (!nextToolsets.has(ts)) breaking.push(`removed toolset '${ts}'`);
  }
  for (const ts of nextToolsets) {
    if (!prevToolsets.has(ts)) additive.push(`added toolset '${ts}'`);
  }

  const prevSchemas = new Set(baseline?.schemaUris ?? []);
  const nextSchemas = new Set(current?.schemaUris ?? []);
  for (const uri of prevSchemas) {
    if (!nextSchemas.has(uri)) breaking.push(`removed schema URI '${uri}'`);
  }
  for (const uri of nextSchemas) {
    if (!prevSchemas.has(uri)) additive.push(`added schema URI '${uri}'`);
  }

  const prevAliases = baseline?.deprecatedResourceAliases ?? {};
  const nextAliases = current?.deprecatedResourceAliases ?? {};
  for (const [alias, target] of Object.entries(prevAliases)) {
    if (!(alias in nextAliases)) {
      breaking.push(`removed deprecatedResourceAliases entry '${alias}' -> '${target}'`);
    } else if (nextAliases[alias] !== target) {
      breaking.push(`changed deprecatedResourceAliases '${alias}' from '${target}' to '${nextAliases[alias]}'`);
    }
  }

  const prevResources = baseline?.resources ?? {};
  const nextResources = current?.resources ?? {};
  for (const [rt, prevRes] of Object.entries(prevResources)) {
    const nextRes = nextResources[rt];
    if (!nextRes) {
      breaking.push(`removed canonical resource_type '${rt}'`);
      continue;
    }
    if (prevRes.toolset !== nextRes.toolset) {
      breaking.push(`${rt}: toolset changed from '${prevRes.toolset}' to '${nextRes.toolset}'`);
    }
    if (prevRes.scope !== nextRes.scope) {
      breaking.push(`${rt}: scope changed from '${prevRes.scope}' to '${nextRes.scope}'`);
    }
    const prevIdTuple = prevRes.identifierFields ?? [];
    const nextIdTuple = nextRes.identifierFields ?? [];
    if (
      prevIdTuple.length !== nextIdTuple.length ||
      prevIdTuple.some((idField, idx) => idField !== nextIdTuple[idx])
    ) {
      breaking.push(
        `${rt}: identifierFields changed from ${JSON.stringify(prevIdTuple)} to ${JSON.stringify(nextIdTuple)}`,
      );
    }
    const prevOps = new Set(prevRes.operations ?? []);
    const nextOps = new Set(nextRes.operations ?? []);
    for (const op of prevOps) {
      if (!nextOps.has(op)) {
        breaking.push(`${rt}: removed operation '${op}'`);
      } else {
        compareEndpointContract(
          "operation",
          rt,
          op,
          prevRes.operationContracts?.[op],
          nextRes.operationContracts?.[op],
          breaking,
          additive,
        );
      }
    }
    for (const op of nextOps) {
      if (!prevOps.has(op)) additive.push(`${rt}: added operation '${op}'`);
    }

    const prevActions = new Set(prevRes.executeActions ?? []);
    const nextActions = new Set(nextRes.executeActions ?? []);
    for (const act of prevActions) {
      if (!nextActions.has(act)) {
        breaking.push(`${rt}: removed execute action '${act}'`);
      } else {
        compareEndpointContract(
          "action",
          rt,
          act,
          prevRes.actionContracts?.[act],
          nextRes.actionContracts?.[act],
          breaking,
          additive,
        );
      }
    }
    for (const act of nextActions) {
      if (!prevActions.has(act)) additive.push(`${rt}: added execute action '${act}'`);
    }

    const prevReqFilters = new Set(prevRes.requiredListFilters ?? []);
    const nextReqFilters = new Set(nextRes.requiredListFilters ?? []);
    const prevAllFilters = new Set([...(prevRes.listFilterFields ?? []), ...prevReqFilters]);
    const nextAllFilters = new Set([...(nextRes.listFilterFields ?? []), ...nextReqFilters]);
    for (const filter of prevAllFilters) {
      if (!nextAllFilters.has(filter)) {
        breaking.push(`${rt}.list: removed list filter '${filter}'`);
      } else if (prevReqFilters.has(filter) && !nextReqFilters.has(filter)) {
        additive.push(`${rt}.list: relaxed required list filter '${filter}'`);
      }
    }
    for (const filter of nextReqFilters) {
      if (!prevReqFilters.has(filter)) {
        breaking.push(`${rt}.list: added required list filter '${filter}'`);
      }
    }
    for (const filter of nextAllFilters) {
      if (!prevAllFilters.has(filter) && !nextReqFilters.has(filter)) {
        additive.push(`${rt}.list: added optional list filter '${filter}'`);
      }
    }
  }

  for (const rt of Object.keys(nextResources)) {
    if (!(rt in prevResources)) additive.push(`added canonical resource_type '${rt}'`);
  }

  return {
    compatible: breaking.length === 0,
    breaking,
    additive,
  };
}

export function evaluateManifestCallContract(manifest, call) {
  const errors = [];
  const tools = new Set(manifest?.tools ?? []);
  const tool = call?.tool;
  if (!tool || !tools.has(tool)) {
    return { valid: false, errors: [`unknown MCP tool '${String(tool)}'`], effectiveRisk: undefined };
  }

  const args = call?.args && typeof call.args === "object" ? call.args : {};
  const explicitParams = args.params && typeof args.params === "object" ? args.params : undefined;
  const explicitFilters = args.filters && typeof args.filters === "object" ? args.filters : undefined;
  const rawFlatParams = {
    ...args,
    ...(explicitParams ?? {}),
    ...(explicitFilters ?? {}),
  };
  const hasUrl = typeof args.url === "string" && args.url.trim() !== "";
  let parsedUrl;
  if (hasUrl) {
    try {
      parsedUrl = parseHarnessUrl(args.url);
    } catch {
      parsedUrl = undefined;
    }
  }
  const flatParams = hasUrl
    ? applyUrlDefaults(rawFlatParams, args.url, { includeResourceScope: true })
    : rawFlatParams;
  if (explicitParams) Object.assign(flatParams, explicitParams);
  if (explicitFilters) Object.assign(flatParams, explicitFilters);

  const aliases = manifest?.deprecatedResourceAliases ?? {};
  const explicitRt = call?.resourceType ?? args.resource_type;
  if (explicitRt && explicitRt in aliases) {
    errors.push(`deprecated resource_type alias '${explicitRt}' (use '${aliases[explicitRt]}')`);
    return { valid: false, errors, effectiveRisk: undefined };
  }
  const rawRt = explicitRt ?? flatParams.resource_type;
  const rt = rawRt && rawRt in aliases ? aliases[rawRt] : rawRt;
  if (!rt) {
    return { valid: true, errors: [], effectiveRisk: "read" };
  }

  const res = manifest?.resources?.[rt];
  if (!res) {
    errors.push(`unknown canonical resource_type '${rt}'`);
    return { valid: false, errors, effectiveRisk: undefined };
  }
  const parsedUrlRt =
    parsedUrl?.resource_type && parsedUrl.resource_type in aliases
      ? aliases[parsedUrl.resource_type]
      : parsedUrl?.resource_type;
  if (
    rawFlatParams.resource_id === undefined &&
    parsedUrlRt &&
    parsedUrlRt !== rt &&
    (res.identifierFields ?? []).slice(0, -1).some((pf) => parsedUrl?.[pf] !== undefined && parsedUrl[pf] === flatParams.resource_id)
  ) {
    delete flatParams.resource_id;
  }
  let coercedBody = args.body;
  if (typeof coercedBody === "string" && coercedBody.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(coercedBody);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        coercedBody = parsed;
      }
    } catch {
      // Keep raw string body (e.g. YAML definition)
    }
  }
  const body = coercedBody && typeof coercedBody === "object" && !Array.isArray(coercedBody) ? coercedBody : undefined;
  const hasNonEmptyStringBody = typeof coercedBody === "string" && coercedBody.trim() !== "";
  const hasPatches = Array.isArray(args.patches) && args.patches.length > 0;
  const hasPreviewToken = typeof args.preview_token === "string" && args.preview_token.trim() !== "";

  let contract;
  if (tool === "harness_execute") {
    const action = call?.action ?? args.action;
    if (!action) {
      errors.push(`${rt}: harness_execute requires 'action'`);
      return { valid: false, errors, effectiveRisk: undefined };
    }
    if (!(res.executeActions ?? []).includes(action)) {
      errors.push(`${rt}: unsupported execute action '${action}'`);
      return { valid: false, errors, effectiveRisk: undefined };
    }
    contract = res.actionContracts?.[action];
    const idFields = res.identifierFields ?? [];
    const resourceId =
      typeof flatParams.resource_id === "string" && flatParams.resource_id !== "" ? flatParams.resource_id : undefined;
    const primaryField = idFields[0];
    if (primaryField && resourceId) {
      const actionPathFields = new Set(contract?.pathParams ?? []);
      const primaryIsFmeLegacyScope =
        res.toolset === "feature-flags" && primaryField === "workspace_id" && flatParams.workspace_id === undefined;
      const primaryUsedByAction = !primaryIsFmeLegacyScope && actionPathFields.has(primaryField);
      const actionTargetField = primaryUsedByAction
        ? undefined
        : [...idFields].reverse().find((field) => actionPathFields.has(field));
      if (actionTargetField) {
        flatParams[actionTargetField] = resourceId;
      } else if (primaryField === "agent_identity") {
        const childFields = (contract?.pathParams ?? []).filter((field) => field !== primaryField);
        if (childFields.length === 1) {
          const childField = childFields[0];
          const empty = (val) => val === undefined || val === "";
          if (empty(flatParams[childField])) {
            flatParams[childField] = resourceId;
          } else if (empty(flatParams[primaryField])) {
            flatParams[primaryField] = resourceId;
          }
        } else {
          flatParams[primaryField] = resourceId;
        }
      } else {
        const existing = flatParams[primaryField];
        const primaryAlreadySet = existing !== undefined && existing !== "" && existing !== resourceId;
        if (primaryAlreadySet && idFields.length > 1) {
          flatParams[idFields[idFields.length - 1]] = resourceId;
        } else {
          flatParams[primaryField] = resourceId;
        }
      }
    }
  } else if (tool.startsWith("harness_")) {
    const op = tool.slice("harness_".length);
    if (["list", "get", "create", "update", "delete"].includes(op)) {
      if (!(res.operations ?? []).includes(op)) {
        errors.push(`${rt}: unsupported operation '${op}'`);
        return { valid: false, errors, effectiveRisk: undefined };
      }
      contract = res.operationContracts?.[op];
      if (op === "list") {
        for (const reqFilter of res.requiredListFilters ?? []) {
          if (flatParams[reqFilter] === undefined || flatParams[reqFilter] === "") {
            errors.push(`${rt}.list: missing required filter '${reqFilter}'`);
          }
        }
      } else if ((op === "get" || op === "update" || op === "delete") && (res.identifierFields?.length ?? 0) > 0) {
        const idFields = res.identifierFields;
        const primaryField = idFields[idFields.length - 1];
        const hasResourceId = flatParams.resource_id !== undefined && flatParams.resource_id !== "";
        if (hasResourceId) {
          if (op === "get" && rt === "execution_log") {
            flatParams.execution_id ??= flatParams.resource_id;
          } else if (flatParams[primaryField] === undefined) {
            flatParams[primaryField] = flatParams.resource_id;
          }
        }
        const hasPrimaryField = flatParams[primaryField] !== undefined && flatParams[primaryField] !== "";
        const primaryOptional =
          op === "get" &&
          (rt === "file_content" ||
            (rt === "cost_commitment" && flatParams.aspect !== "estimated_savings") ||
            (rt === "execution_log" && flatParams.execution_id !== undefined && flatParams.execution_id !== ""));
        if (!primaryOptional && !hasResourceId && !hasPrimaryField) {
          errors.push(`${rt}.${op}: missing resource identifier ('resource_id' or '${primaryField}')`);
        }
        for (const parentField of idFields.slice(0, -1)) {
          if (res.toolset === "feature-flags" && parentField === "workspace_id") continue;
          if (op === "get" && rt === "cost_commitment" && parentField === "aspect") continue;
          if (res.toolset === "aicr" && parentField === "repo_id" && flatParams.repo_path) continue;
          if (flatParams[parentField] === undefined || flatParams[parentField] === "") {
            errors.push(`${rt}.${op}: missing parent identifier '${parentField}'`);
          }
        }
      }
      if (op === "create" && !body && !hasNonEmptyStringBody) {
        errors.push(`${rt}.create: missing required 'body'`);
      } else if (op === "update") {
        const modeCount = Number(args.body !== undefined) + Number(hasPatches) + Number(hasPreviewToken);
        if (modeCount === 0 || (args.body !== undefined && !body && !hasNonEmptyStringBody)) {
          errors.push(`${rt}.update: requires one of 'body', 'patches', or 'preview_token'`);
        } else if (modeCount > 1) {
          errors.push(`${rt}.update: pass only one of 'body', 'patches', or 'preview_token'`);
        }
      }
    }
  }

  for (const reqParam of contract?.requiredParams ?? []) {
    if (res.toolset === "aicr" && reqParam === "repo_id" && flatParams.repo_path) continue;
    if ((flatParams[reqParam] === undefined || flatParams[reqParam] === "") && body?.[reqParam] === undefined) {
      errors.push(`${rt}: missing required param '${reqParam}'`);
    }
  }

  if (args.queries !== undefined) {
    if (tool !== "harness_execute" || rt !== "hql_query") {
      errors.push("queries batch parameter is only supported for harness_execute on resource_type='hql_query'");
    } else if (!Array.isArray(args.queries) || args.queries.length === 0) {
      errors.push("hql_query: 'queries' must be a non-empty array");
    } else if (args.queries.length > 20) {
      errors.push("hql_query: 'queries' supports at most 20 entries");
    } else if (
      !args.queries.every(
        (q) => q && typeof q === "object" && typeof q.query_string === "string" && q.query_string.trim() !== "",
      )
    ) {
      errors.push("hql_query: every entry in 'queries' requires a non-empty 'query_string'");
    }
  }

  const hasValidHqlBatch =
    tool === "harness_execute" &&
    rt === "hql_query" &&
    ["validate", "run"].includes(call?.action ?? args.action) &&
    Array.isArray(args.queries) &&
    args.queries.length > 0 &&
    args.queries.length <= 20 &&
    args.queries.every(
      (q) => q && typeof q === "object" && typeof q.query_string === "string" && q.query_string.trim() !== "",
    );

  const skipBodyFieldChecks =
    (tool === "harness_update" && (hasPatches || hasPreviewToken) && args.body === undefined) ||
    ((tool === "harness_create" || tool === "harness_update") && hasNonEmptyStringBody) ||
    hasValidHqlBatch;

  if (!skipBodyFieldChecks && contract?.bodyFields) {
    for (const bf of contract.bodyFields) {
      if (bf.required && (!body || body[bf.name] === undefined)) {
        errors.push(`${rt}: missing required body field '${bf.name}'`);
      }
    }
  }

  const baseRisk = contract?.policy?.risk ?? "read";
  const destructiveField = contract?.policy?.destructiveWhen;
  const triggersDestructive = Boolean(
    destructiveField && (flatParams[destructiveField] === true || body?.[destructiveField] === true),
  );
  const effectiveRisk = triggersDestructive ? "destructive" : baseRisk;

  return {
    valid: errors.length === 0,
    errors,
    effectiveRisk,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      "export-skills": { type: "string" },
      check: { type: "boolean", default: false },
      "compatible-with": { type: "string" },
    },
  });

  if (values.check && !values.out) {
    console.error("[export-registry-manifest] --check requires --out <path>");
    process.exit(1);
  }

  if (values.check && values["export-skills"] !== undefined) {
    throw new Error("--check cannot be combined with --export-skills");
  }

  if (values["compatible-with"] !== undefined && values["export-skills"] !== undefined) {
    throw new Error("--compatible-with cannot be combined with --export-skills");
  }

  const manifest = await generateRegistryContractManifest(ROOT);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;

  if (values["compatible-with"]) {
    const baselinePath = resolve(values["compatible-with"]);
    if (!existsSync(baselinePath)) {
      throw new Error(`Baseline manifest not found at ${baselinePath}`);
    }
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
    const diff = compareRegistryManifests(baseline, manifest);
    if (!diff.compatible) {
      console.error(
        `[export-registry-manifest] Breaking contract changes vs ${baselinePath}:\n` +
          diff.breaking.map((line) => `  - ${line}`).join("\n"),
      );
      process.exit(1);
    }
    console.error(
      `[export-registry-manifest] Contract compatible with ${baselinePath} (${diff.additive.length} additive change(s))`,
    );
    if (!values.out) return;
  }

  if (values["export-skills"]) {
    const outSkills = resolve(values["export-skills"]);
    assertSafeSkillsExportDest(outSkills, ROOT);
    rmSync(outSkills, { recursive: true, force: true });
    exportSkillBundles(outSkills, ROOT);
    console.error(`[export-registry-manifest] Exported ${manifest.skills.length} self-contained skill bundles -> ${outSkills}`);
  }

  if (values.out) {
    const outPath = resolve(values.out);
    if (values.check) {
      if (!existsSync(outPath) || readFileSync(outPath, "utf8") !== serialized) {
        console.error(`[export-registry-manifest] Stale manifest at ${outPath}`);
        process.exit(1);
      }
      console.error(`[export-registry-manifest] Manifest is up to date: ${outPath}`);
      return;
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, serialized, "utf8");
    console.error(
      `[export-registry-manifest] Wrote ${Object.keys(manifest.resources).length} resources, ${manifest.toolsets.length} toolsets, ${manifest.skills.length} skills -> ${outPath}`,
    );
    return;
  }

  process.stdout.write(serialized);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch((err) => {
    console.error(`[export-registry-manifest] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
