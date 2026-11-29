/**
 * Pure helpers used by scripts/sync-skills.mjs and unit tests.
 *
 * Turns a harness-skills checkout into self-contained skill folders for the
 * MCP Skills extension (SEP-2640): a served skill may only reference files
 * inside its own folder, so shared files it links to are copied under
 * `<skill>/shared/<repo path>` and the links rewritten. Links to another
 * skill's SKILL.md become `skill://` URIs instead of copies.
 */

import path from "node:path";

export const SKILL_URI_PREFIX = "skill://harness";
export const SHARED_DIR = "shared";

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const URL_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;
const LINK_DEST_RE = /(\]\(\s*)(<[^>]*>|[^\s)]+)/g;
const CODE_SPAN_RE = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
const PATH_MENTION_RE = /^(\.\.\/)*(\.\/)?(references|templates|skills)\/[^\s<*{]+\.md(#[^\s]*)?$/;

const posix = path.posix;

/** Skill folders: `skills/<category>/<name>` paths that contain a SKILL.md. */
export function findSkillDirs(repoFiles) {
  return Object.keys(repoFiles)
    .filter((p) => /^skills\/[^/]+\/[^/]+\/SKILL\.md$/.test(p))
    .map((p) => posix.dirname(p))
    .sort();
}

function splitAnchor(target) {
  const i = target.indexOf("#");
  return i === -1 ? [target, ""] : [target.slice(0, i), target.slice(i)];
}

function isInside(file, dir) {
  return file.startsWith(`${dir}/`);
}

/**
 * Package one skill. Returns its files keyed by path under the output root
 * (`<category>/<name>/...`) and a list of links that could not be resolved.
 */
export function packageSkill(repoFiles, skillDir, skillDirs) {
  const outRoot = skillDir.replace(/^skills\//, "");
  const out = {};
  const warnings = [];
  const queue = [];
  const queued = new Set();

  const outPathFor = (repoPath) => (isInside(repoPath, skillDir)
    ? `${outRoot}/${repoPath.slice(skillDir.length + 1)}`
    : `${outRoot}/${SHARED_DIR}/${repoPath}`);

  const enqueue = (repoPath) => {
    if (queued.has(repoPath)) return;
    queued.add(repoPath);
    queue.push(repoPath);
  };

  for (const repoPath of Object.keys(repoFiles).sort()) {
    if (isInside(repoPath, skillDir) && !repoPath.split("/").some((s) => s.startsWith("."))) enqueue(repoPath);
  }

  /** Resolve `target` (no anchor) to a repo path, or undefined. */
  const resolveTarget = (fromRepoPath, target, isMention) => {
    const bases = [posix.dirname(fromRepoPath)];
    if (isMention) bases.push(isInside(fromRepoPath, skillDir) ? skillDir : "", "");
    for (const base of bases) {
      const candidate = posix.normalize(posix.join(base, target));
      if (candidate.startsWith("../")) continue;
      if (candidate in repoFiles) return candidate;
    }
    return undefined;
  };

  /** New reference text for `target` written in `fromRepoPath`, or undefined to leave it unchanged. */
  const rewrite = (fromRepoPath, rawTarget, isMention) => {
    const [target, anchor] = splitAnchor(rawTarget);
    if (target === "" || URL_RE.test(target) || target.startsWith("/")) return undefined;
    const resolved = resolveTarget(fromRepoPath, decodeURI(target), isMention);
    if (resolved === undefined) {
      if (!isMention) warnings.push(`${fromRepoPath}: unresolved link ${rawTarget}`);
      return undefined;
    }
    const resolvedDir = posix.dirname(resolved);
    if (posix.basename(resolved) === "SKILL.md" && resolvedDir !== skillDir && skillDirs.includes(resolvedDir)) {
      return `${SKILL_URI_PREFIX}/${resolvedDir.replace(/^skills\//, "")}/SKILL.md${anchor}`;
    }
    if (!isInside(resolved, skillDir)) enqueue(resolved);
    const from = posix.dirname(outPathFor(fromRepoPath));
    const relative = posix.relative(from, outPathFor(resolved));
    const unchanged = posix.normalize(posix.join(posix.dirname(fromRepoPath), target)) === resolved
      && isInside(resolved, skillDir);
    return unchanged ? undefined : `${relative}${anchor}`;
  };

  const rewriteMarkdown = (repoPath, text) => {
    let inFence = false;
    return text.split("\n").map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      const rewriteLinks = (segment) => segment.replace(LINK_DEST_RE, (match, open, dest) => {
        const bracketed = dest.startsWith("<") && dest.endsWith(">");
        const target = bracketed ? dest.slice(1, -1) : dest;
        const replacement = rewrite(repoPath, target, false);
        if (replacement === undefined) return match;
        return `${open}${bracketed ? `<${replacement}>` : replacement}`;
      });
      let next = "";
      let last = 0;
      for (const span of line.matchAll(CODE_SPAN_RE)) {
        const [match, ticks, content] = span;
        next += rewriteLinks(line.slice(last, span.index));
        const replacement = PATH_MENTION_RE.test(content) ? rewrite(repoPath, content, true) : undefined;
        next += replacement === undefined ? match : `${ticks}${replacement}${ticks}`;
        last = span.index + match.length;
      }
      return next + rewriteLinks(line.slice(last));
    }).join("\n");
  };

  while (queue.length > 0) {
    const repoPath = queue.shift();
    const content = repoFiles[repoPath];
    if (outPathFor(repoPath) in out) throw new Error(`${skillDir}: ${outPathFor(repoPath)} is produced twice`);
    out[outPathFor(repoPath)] = repoPath.endsWith(".md") ? rewriteMarkdown(repoPath, content) : content;
  }
  return { files: out, warnings };
}

/** Package every skill in a harness-skills checkout. */
export function packageSkills(repoFiles) {
  const skillDirs = findSkillDirs(repoFiles);
  const files = {};
  const warnings = [];
  for (const dir of skillDirs) {
    const result = packageSkill(repoFiles, dir, skillDirs);
    Object.assign(files, result.files);
    warnings.push(...result.warnings);
  }
  return { skillCount: skillDirs.length, files, warnings };
}

/** TypeScript module that embeds the packaged files, storing each distinct file content once. */
export function renderBundle({ repository, commit, files }) {
  const sorted = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const contents = [];
  const indexOf = new Map();
  const entries = sorted.map(([filePath, content]) => {
    if (!indexOf.has(content)) {
      indexOf.set(content, contents.length);
      contents.push(content);
    }
    return `  ${JSON.stringify(filePath)}: CONTENTS[${indexOf.get(content)}]!,`;
  });
  return [
    `// Auto-generated from ${repository} at ${commit}.`,
    "// Do not edit manually. Run `pnpm sync-skills` to regenerate.",
    "",
    `export const HARNESS_SKILLS_SOURCE = ${JSON.stringify({ repository, commit })} as const;`,
    "",
    `const CONTENTS: readonly string[] = ${JSON.stringify(contents, null, 2)};`,
    "",
    "export const HARNESS_SKILL_FILES: Record<string, string> = {",
    ...entries,
    "};",
    "",
  ].join("\n");
}
