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
// Mirrors harness-skills scripts/check_links.py: whole-span repo paths agents follow as links.
const PATH_MENTION_RE = /^(\.\.\/)*(\.\/)?((references|templates|skills)\/|[a-z0-9-]+\/references\/)[A-Za-z0-9_./-]+\.md(#[A-Za-z0-9_-]+)?$/;
const ROOT_PREFIX_RE = /^(references|templates|skills)\//;
const SKILL_REFERENCES_RE = /^[a-z0-9-]+\/references\//;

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

/** Lines that are outside YAML frontmatter and fenced code, per CommonMark fence rules (as check_links.py). */
function proseLines(lines) {
  const prose = new Array(lines.length).fill(true);
  let start = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end !== -1) {
      for (let i = 0; i <= end; i++) prose[i] = false;
      start = end + 1;
    }
  }
  let fence;
  for (let i = start; i < lines.length; i++) {
    const match = FENCE_RE.exec(lines[i]);
    if (match) {
      const marker = match[1];
      if (fence === undefined) fence = { char: marker[0], length: marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length && lines[i].slice(match[0].length).trim() === "") fence = undefined;
      prose[i] = false;
      continue;
    }
    if (fence !== undefined) prose[i] = false;
  }
  return prose;
}

/**
 * Package one skill. Returns its files keyed by path under the output root
 * (`<category>/<name>/...`) and a list of links that could not be resolved.
 */
export function packageSkill(repoFiles, skillDir, skillDirs) {
  const owningSkill = (repoPath) => skillDirs.find((dir) => isInside(repoPath, dir));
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
    const owner = owningSkill(fromRepoPath);
    if (isMention && ROOT_PREFIX_RE.test(target)) bases.push(...(owner ? [owner] : []), "");
    if (isMention && owner && SKILL_REFERENCES_RE.test(target)) bases.push(posix.dirname(owner));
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
      warnings.push(`${fromRepoPath}: unresolved ${isMention ? "path mention" : "link"} ${rawTarget}`);
      return undefined;
    }
    const resolvedDir = posix.dirname(resolved);
    if (posix.basename(resolved) === "SKILL.md" && resolvedDir !== skillDir && skillDirs.includes(resolvedDir)) {
      return `${SKILL_URI_PREFIX}/${resolvedDir.replace(/^skills\//, "")}/SKILL.md${anchor}`;
    }
    if (isInside(resolved, skillDir) && isInside(fromRepoPath, skillDir)) return undefined;
    if (!isInside(resolved, skillDir)) enqueue(resolved);
    const from = posix.dirname(outPathFor(fromRepoPath));
    return `${posix.relative(from, outPathFor(resolved))}${anchor}`;
  };

  const rewriteMarkdown = (repoPath, text) => {
    const lines = text.split("\n");
    const prose = proseLines(lines);
    return lines.map((line, i) => {
      if (!prose[i]) return line;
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
