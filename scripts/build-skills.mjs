#!/usr/bin/env node

/**
 * Materialize `src/skills/catalog/*` + `src/skills/_shared/*` into `build/skills/catalog/*`,
 * normalizing LF line endings + trailing newlines, enforcing zero symlinks, and validating
 * the built bundle with `@modelcontextprotocol/server/ext/skills` (`strict: true`).
 *
 * Must run AFTER `tsc` in `pnpm build` so `build/skills/` is populated alongside `build/skills/index.js`.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { nodeSkillFiles } from "@modelcontextprotocol/server/ext/skills/node";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const ALLOWED_EXTS = new Set([".md", ".yaml", ".yml", ".json", ".txt"]);
const INCLUDE_RE = /^[ \t]*<!--\s*@include\s+_shared\/([A-Za-z0-9._-]+\.md)\s*-->[ \t]*$/gm;

function normalizeText(raw) {
  const lf = raw.replaceAll("\r\n", "\n");
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

export async function buildSkillsBundle(rootDir = ROOT) {
  const srcSkills = join(rootDir, "src", "skills");
  const SRC_CATALOG = join(srcSkills, "catalog");
  const SRC_SHARED = join(srcSkills, "_shared");
  const OUT_CATALOG = join(rootDir, "build", "skills", "catalog");

  rmSync(OUT_CATALOG, { recursive: true, force: true });
  mkdirSync(OUT_CATALOG, { recursive: true });

  if (!existsSync(SRC_CATALOG)) {
    throw new Error("src/skills/catalog directory not found.");
  }

  const shared = new Map();
  if (existsSync(SRC_SHARED)) {
    for (const entry of readdirSync(SRC_SHARED).sort()) {
      if (entry.startsWith(".")) continue;
      const full = join(SRC_SHARED, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink forbidden in src/skills/_shared: ${full}`);
      }
      if (st.isFile()) {
        if (!ALLOWED_EXTS.has(extname(entry).toLowerCase())) {
          throw new Error(`Unsupported file extension in src/skills/_shared: ${entry}`);
        }
        shared.set(entry, normalizeText(readFileSync(full, "utf8")));
      }
    }
  }

  let skillCount = 0;
  let fileCount = 0;

  for (const skillName of readdirSync(SRC_CATALOG).sort()) {
    if (skillName.startsWith(".")) continue;
    const srcSkillDir = join(SRC_CATALOG, skillName);
    const st = lstatSync(srcSkillDir);
    if (st.isSymbolicLink()) {
      throw new Error(`Symlink forbidden in src/skills/catalog: ${srcSkillDir}`);
    }
    if (!st.isDirectory()) continue;

    skillCount++;
    const materialized = new Map();

    function walk(absDir, relPrefix) {
      for (const entry of readdirSync(absDir).sort()) {
        if (entry.startsWith(".")) continue;
        const full = join(absDir, entry);
        const itemStat = lstatSync(full);
        if (itemStat.isSymbolicLink()) {
          throw new Error(`Symlink forbidden in skill '${skillName}': ${full}`);
        }
        const relPath = relPrefix ? posix.join(relPrefix, entry) : entry;
        if (itemStat.isDirectory()) {
          walk(full, relPath);
          continue;
        }
        if (!itemStat.isFile()) {
          throw new Error(`Unsupported special file in skill '${skillName}': ${full}`);
        }
        if (!ALLOWED_EXTS.has(extname(entry).toLowerCase())) {
          throw new Error(`Unsupported file extension '${entry}' in skill '${skillName}'`);
        }
        let text = normalizeText(readFileSync(full, "utf8"));
        text = text.replace(INCLUDE_RE, (_m, sharedName) => {
          const replacement = shared.get(sharedName);
          if (replacement === undefined) {
            throw new Error(`Skill '${skillName}/${relPath}' includes unknown _shared file '${sharedName}'`);
          }
          return replacement.trimEnd();
        });
        materialized.set(relPath, normalizeText(text));
      }
    }

    walk(srcSkillDir, "");

    const texts = [...materialized.values()];
    for (const [sharedName, sharedContent] of shared) {
      const refRel = posix.join("references", sharedName);
      if (materialized.has(refRel)) continue;
      if (texts.some((t) => t.includes(refRel))) {
        materialized.set(refRel, sharedContent);
      }
    }

    for (const [relPath, content] of materialized) {
      const dest = join(OUT_CATALOG, skillName, ...relPath.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, "utf8");
      fileCount++;
    }
  }

  if (skillCount === 0) {
    throw new Error("src/skills/catalog contains 0 skills.");
  }
  const warnings = [];
  const catalog = await SkillCatalog.load(nodeSkillFiles(OUT_CATALOG), {
    strict: true,
    onWarning: (w) => warnings.push(`${w.path}: ${w.message}`),
  });
  if (warnings.length > 0) {
    throw new Error(`SkillCatalog reported warnings:\n  ${warnings.join("\n  ")}`);
  }
  if (catalog.entries.length !== skillCount) {
    throw new Error(`Expected ${skillCount} built skill(s), SkillCatalog loaded ${catalog.entries.length}`);
  }

  const frontmatterBytes = Buffer.byteLength(
    JSON.stringify(catalog.entries.map((e) => e.frontmatter)),
    "utf8",
  );
  console.error(
    `[build-skills] Built ${catalog.entries.length} skill(s), ${fileCount} file(s), frontmatter=${frontmatterBytes} B -> build/skills/catalog`,
  );
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  buildSkillsBundle().catch((err) => {
    console.error(`[build-skills] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
