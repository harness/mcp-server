import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SkillsExtension, memorySkillFiles } from "@modelcontextprotocol/server/ext/skills";
import {
  findSkillDirs,
  packageSkill,
  packageSkills,
  renderBundle,
} from "../../scripts/sync-skills-lib.mjs";

const skill = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: ${name} skill\n---\n\n${body}\n`;

function repo(): Record<string, string> {
  return {
    "README.md": "# repo\n",
    "references/shared.md": "# Shared\n\nSee [nested](nested/deep.md#top).\n",
    "references/nested/deep.md": "# Deep\n",
    "templates/summary.md": "# Summary\n",
    "skills/cat/alpha/SKILL.md": skill("alpha", [
      "Read [shared](../../../references/shared.md#intro) first.",
      "Use [own ref](references/local.md) and [docs](https://example.com/x.md).",
      "Hand off to [beta](../beta/SKILL.md#create) and read [beta ref](../beta/references/b.md).",
      "Mention `templates/summary.md` and `references/local.md`.",
      "```markdown",
      "[untouched](../../../references/shared.md)",
      "```",
      "Broken [link](../../../references/missing.md).",
    ].join("\n")),
    "skills/cat/alpha/references/local.md": "# Local\n",
    "skills/cat/alpha/.hidden/notes.md": "hidden\n",
    "skills/cat/beta/SKILL.md": skill("beta", "Standalone."),
    "skills/cat/beta/references/b.md": "# B\n\nBack to [shared](../../../../references/shared.md).\n",
  };
}

describe("findSkillDirs", () => {
  it("finds skills/<category>/<name> folders that contain SKILL.md", () => {
    expect(findSkillDirs(repo())).toEqual(["skills/cat/alpha", "skills/cat/beta"]);
  });
});

describe("packageSkill", () => {
  const files = repo();
  const { files: out, warnings } = packageSkill(files, "skills/cat/alpha", findSkillDirs(files));
  const alpha = out["cat/alpha/SKILL.md"]!;

  it("copies shared files, and files they link to, under shared/ with rewritten links", () => {
    expect(alpha).toContain("[shared](shared/references/shared.md#intro)");
    expect(out["cat/alpha/shared/references/shared.md"]).toContain("[nested](nested/deep.md#top)");
    expect(out["cat/alpha/shared/references/nested/deep.md"]).toBe("# Deep\n");
  });

  it("rewrites links to another skill's SKILL.md as skill:// URIs without copying it", () => {
    expect(alpha).toContain("[beta](skill://harness/cat/beta/SKILL.md#create)");
    expect(Object.keys(out).some((path) => path.endsWith("beta/SKILL.md"))).toBe(false);
  });

  it("copies another skill's supporting files and resolves their own links", () => {
    expect(alpha).toContain("[beta ref](shared/skills/cat/beta/references/b.md)");
    expect(out["cat/alpha/shared/skills/cat/beta/references/b.md"]).toContain(
      "[shared](../../../../references/shared.md)",
    );
  });

  it("rewrites whole-path code-span mentions resolved from the repo root", () => {
    expect(alpha).toContain("`shared/templates/summary.md`");
    expect(out["cat/alpha/shared/templates/summary.md"]).toBe("# Summary\n");
  });

  it("leaves local links, URLs, fenced code and hidden files unchanged", () => {
    expect(alpha).toContain("[own ref](references/local.md)");
    expect(alpha).toContain("`references/local.md`");
    expect(alpha).toContain("[docs](https://example.com/x.md)");
    expect(alpha).toContain("[untouched](../../../references/shared.md)");
    expect(out["cat/alpha/.hidden/notes.md"]).toBeUndefined();
  });

  it("warns on unresolved links and leaves them as written", () => {
    expect(alpha).toContain("[link](../../../references/missing.md)");
    expect(warnings).toEqual(["skills/cat/alpha/SKILL.md: unresolved link ../../../references/missing.md"]);
  });

  it("resolves mentions in a file copied from another skill against that skill's root", () => {
    const files = {
      "skills/cat/user/SKILL.md": skill("user", "Read [step](../owner/references/step.md)."),
      "skills/cat/owner/SKILL.md": skill("owner", "Owner."),
      "skills/cat/owner/references/step.md": "Pair with `references/group.md`.\n",
      "skills/cat/owner/references/group.md": "# Group\n",
    };
    const { files: out, warnings } = packageSkill(files, "skills/cat/user", findSkillDirs(files));
    expect(warnings).toEqual([]);
    expect(out["cat/user/shared/skills/cat/owner/references/step.md"]).toBe("Pair with `group.md`.\n");
    expect(out["cat/user/shared/skills/cat/owner/references/group.md"]).toBe("# Group\n");
  });

  it("resolves `<skill>/references/...` mentions against the category folder", () => {
    const files = {
      "skills/cat/user/SKILL.md": skill("user", "See `owner/references/step.md#usage`."),
      "skills/cat/owner/SKILL.md": skill("owner", "Owner."),
      "skills/cat/owner/references/step.md": "# Step\n",
    };
    const { files: out, warnings } = packageSkill(files, "skills/cat/user", findSkillDirs(files));
    expect(warnings).toEqual([]);
    expect(out["cat/user/SKILL.md"]).toContain("`shared/skills/cat/owner/references/step.md#usage`");
    expect(out["cat/user/shared/skills/cat/owner/references/step.md"]).toBe("# Step\n");
  });

  it("warns on an unresolved path mention", () => {
    const files = { "skills/cat/user/SKILL.md": skill("user", "See `references/gone.md`.") };
    expect(packageSkill(files, "skills/cat/user", findSkillDirs(files)).warnings).toEqual([
      "skills/cat/user/SKILL.md: unresolved path mention references/gone.md",
    ]);
  });

  it("follows CommonMark fences and skips YAML frontmatter, as check_links.py does", () => {
    const shared = "../../../references/shared.md";
    const body = [
      "~~~",
      `[tilde](${shared})`,
      "~~~",
      "````markdown",
      "```",
      `[nested](${shared})`,
      "```",
      `[still fenced](${shared})`,
      "```` not a close",
      `[after info string](${shared})`,
      "````",
      `[prose](${shared})`,
    ].join("\n");
    const files = {
      ...repo(),
      "skills/cat/alpha/SKILL.md": `---\nname: alpha\ndescription: See [shared](${shared})\n---\n\n${body}\n`,
    };
    const text = packageSkill(files, "skills/cat/alpha", findSkillDirs(files)).files["cat/alpha/SKILL.md"]!;
    expect(text).toContain(`description: See [shared](${shared})`);
    for (const label of ["tilde", "nested", "still fenced", "after info string"]) {
      expect(text).toContain(`[${label}](${shared})`);
    }
    expect(text).toContain("[prose](shared/references/shared.md)");
  });

  it("keeps every relative link inside the skill folder", () => {
    for (const [path, text] of Object.entries(out)) {
      for (const [, target] of text.matchAll(/\]\(([^)#\s]+)/g)) {
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target!)) continue;
        if (path === "cat/alpha/SKILL.md" && target!.includes("missing.md")) continue;
        if (text.includes("```") && target === "../../../references/shared.md") continue;
        const resolved = new URL(target!, `file:///${path}`).pathname.slice(1);
        expect(resolved.startsWith("cat/alpha/"), `${path} -> ${target}`).toBe(true);
        expect(out[resolved], `${path} -> ${target}`).toBeDefined();
      }
    }
  });
});

describe("packageSkills", () => {
  it("produces skills the SDK catalog loads in strict mode", async () => {
    const files = repo();
    delete files["skills/cat/alpha/SKILL.md"];
    files["skills/cat/alpha/SKILL.md"] = skill("alpha", "Read [shared](../../../references/shared.md).");
    const { skillCount, files: out, warnings } = packageSkills(files);
    expect(warnings).toEqual([]);
    const catalog = await SkillsExtension.load(memorySkillFiles(out), { prefix: "harness", strict: true });
    expect(skillCount).toBe(2);
    expect(catalog.entries.map((entry) => entry.uri)).toEqual([
      "skill://harness/cat/alpha/SKILL.md",
      "skill://harness/cat/beta/SKILL.md",
    ]);
  });
});

describe("sync-skills script", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function source(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "sync-skills-src-"));
    dirs.push(dir);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");
    return dir;
  }

  function run(dir: string) {
    const out = join(dir, "out", "bundle.ts");
    const result = spawnSync(process.execPath, ["scripts/sync-skills.mjs", "--source", dir, "--out", out], { encoding: "utf8" });
    return { ...result, out };
  }

  it("writes the bundle and records the source commit", () => {
    const dir = source(repo() as Record<string, string>);
    const files = repo();
    delete files["skills/cat/alpha/SKILL.md"];
    files["skills/cat/alpha/SKILL.md"] = skill("alpha", "Read [shared](../../../references/shared.md).");
    writeFileSync(join(dir, "skills/cat/alpha/SKILL.md"), files["skills/cat/alpha/SKILL.md"]);
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qam", "fix"], { cwd: dir });
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();

    const result = run(dir);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(result.out, "utf8")).toContain(`"commit":"${commit}"`);
  });

  it("fails without writing when a reference does not resolve", () => {
    const result = run(source(repo() as Record<string, string>));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("skills/cat/alpha/SKILL.md: unresolved link ../../../references/missing.md");
    expect(() => readFileSync(result.out)).toThrow();
  });

  it("refuses a --source checkout with uncommitted changes to tracked files", () => {
    const dir = source({ "skills/cat/beta/SKILL.md": skill("beta", "Clean.") });
    writeFileSync(join(dir, "skills/cat/beta/SKILL.md"), skill("beta", "Edited."));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has uncommitted changes");
  });
});

describe("renderBundle", () => {
  it("records the source commit and sorts files by path", () => {
    const text = renderBundle({ repository: "https://example.com/repo", commit: "abc123", files: { "b/SKILL.md": "b", "a/SKILL.md": "a" } });
    expect(text).toContain('{"repository":"https://example.com/repo","commit":"abc123"}');
    expect(text.indexOf('"a/SKILL.md"')).toBeLessThan(text.indexOf('"b/SKILL.md"'));
  });

  it("stores identical file contents once and maps every path to them", () => {
    const shared = "# Shared reference\n".repeat(50);
    const files = { "a/shared/ref.md": shared, "b/shared/ref.md": shared, "a/SKILL.md": "a" };
    const text = renderBundle({ repository: "r", commit: "c", files });
    expect(text.split("# Shared reference").length - 1).toBe(50);

    const body = text
      .replace(/^export /gm, "")
      .replace(/: readonly string\[\]|: Record<string, string>| as const/g, "")
      .replace(/\]!,/g, "],");
    const decoded = new Function(`${body}\nreturn HARNESS_SKILL_FILES;`)() as Record<string, string>;
    expect(decoded).toEqual(files);
  });
});
