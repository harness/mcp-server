/**
 * Copy skills from harness/harness-skills into src/data/skills/bundle.ts for
 * the MCP Skills extension (served when HARNESS_MCP_SKILLS=true).
 *
 * Usage:
 *   pnpm sync-skills                     # latest main
 *   pnpm sync-skills --ref <sha|branch>  # a specific commit
 *   pnpm sync-skills --source <dir>      # a local checkout with no uncommitted changes (its HEAD commit is recorded)
 *   pnpm sync-skills --out <file>        # write somewhere other than src/data/skills/bundle.ts
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SkillsExtension, memorySkillFiles } from "@modelcontextprotocol/server/ext/skills";
import { packageSkills, renderBundle } from "./sync-skills-lib.mjs";

const REPOSITORY = "https://github.com/harness/harness-skills";
const OUTPUT = path.join("src", "data", "skills", "bundle.ts");

function parseArgs(argv) {
  const args = { ref: "main", source: undefined, out: OUTPUT };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--ref") args.ref = argv[++i];
    else if (argv[i] === "--source") args.source = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function checkout(ref) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-skills-"));
  git(dir, "init", "-q");
  git(dir, "fetch", "-q", "--depth", "1", `${REPOSITORY}.git`, ref);
  git(dir, "checkout", "-q", "FETCH_HEAD");
  return dir;
}

function readRepoFiles(dir) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const files = {};
  for (const file of git(dir, "ls-files", "-z").split("\0").filter(Boolean)) {
    const full = path.join(dir, file);
    if (!fs.lstatSync(full).isFile()) continue;
    try {
      files[file] = decoder.decode(fs.readFileSync(full));
    } catch {
      if (file.startsWith("skills/")) throw new Error(`${file} is not UTF-8 text`);
    }
  }
  return files;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.source ?? checkout(args.ref);
  try {
    if (args.source && git(dir, "status", "--porcelain", "--untracked-files=no") !== "") {
      throw new Error(`${dir} has uncommitted changes; commit or stash them so the bundle matches its recorded commit`);
    }
    const commit = git(dir, "rev-parse", "HEAD");
    const { skillCount, files, warnings } = packageSkills(readRepoFiles(dir));
    if (warnings.length > 0) {
      throw new Error(`Unresolved references; fix them in harness-skills first:\n${warnings.join("\n")}`);
    }

    const catalog = await SkillsExtension.load(memorySkillFiles(files), { prefix: "harness", strict: true });
    if (catalog.entries.length !== skillCount) {
      throw new Error(`Expected ${skillCount} skills, the SDK catalog has ${catalog.entries.length}`);
    }

    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, renderBundle({ repository: REPOSITORY, commit, files }));
    console.log(`Saved ${args.out}: ${skillCount} skills, ${Object.keys(files).length} files from ${commit}`);
  } finally {
    if (!args.source) fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
