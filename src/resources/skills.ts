/**
 * MCP Skills extension (SEP-2640, extension io.modelcontextprotocol/skills).
 *
 * Serves the workflows from harness/harness-skills, bundled at a pinned commit
 * by `pnpm sync-skills`, as `skill://harness/<category>/<skill>/...` resources.
 * The SDK catalog implements skills/list, skills/get, resources/directory/read
 * and declares the capability. Hosts without the extension see ordinary resources.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension, memorySkillFiles, type SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import type { Config } from "../config.js";
import { HARNESS_SKILL_FILES } from "../data/skills/bundle.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("resource:skills");

export const SKILLS_PREFIX = "harness";

let catalog: SkillCatalog | undefined;

/** Build the catalog once per process. Must finish before servers are created with HARNESS_MCP_SKILLS=true. */
export async function loadHarnessSkills(config: Config): Promise<void> {
  if (!config.HARNESS_MCP_SKILLS || catalog) return;
  catalog = await SkillsExtension.load(memorySkillFiles(HARNESS_SKILL_FILES), {
    prefix: SKILLS_PREFIX,
    strict: true,
    cacheHint: { ttlMs: 300_000, cacheScope: "public" },
    onWarning: (warning) => log.warn("Skill warning", { path: warning.path, message: warning.message }),
  });
  log.info("Loaded skills", { count: catalog.entries.length });
}

export function registerSkillsResources(server: McpServer, config: Config): void {
  if (!config.HARNESS_MCP_SKILLS) return;
  if (!catalog) throw new Error("HARNESS_MCP_SKILLS is enabled but loadHarnessSkills() has not completed");
  catalog.attach(server);
}
