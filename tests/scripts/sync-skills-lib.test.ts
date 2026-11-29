import { describe, expect, it } from "vitest";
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
