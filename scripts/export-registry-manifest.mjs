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
 */

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { nodeSkillFiles } from "@modelcontextprotocol/server/ext/skills/node";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

function endpointContracts(specs) {
  return Object.fromEntries(Object.keys(specs).sort().map((name) => {
    const spec = specs[name];
    return [name, {
      policy: spec.operationPolicy,
      ...(spec.scope && { scope: spec.scope }),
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

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      "export-skills": { type: "string" },
      check: { type: "boolean", default: false },
    },
  });

  if (values.check && !values.out) {
    console.error("[export-registry-manifest] --check requires --out <path>");
    process.exit(1);
  }

  if (values.check && values["export-skills"] !== undefined) {
    throw new Error("--check cannot be combined with --export-skills");
  }

  const manifest = await generateRegistryContractManifest(ROOT);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;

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
