import type { McpServer } from "@modelcontextprotocol/server";
import { parse as parseYaml } from "yaml";
import type * as z from "zod/v4";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { Config } from "../../src/config.js";
import type { Registry } from "../../src/registry/index.js";
import type { OperationName } from "../../src/registry/types.js";
import { registerAllTools } from "../../src/tools/index.js";
import { asRecord } from "../../src/utils/type-guards.js";
import type { SkillLintFinding } from "./skill-linter.js";

export function registeredInputs(registry: Registry, config: Config): Map<string, z.ZodObject> {
  const schemas = new Map<string, z.ZodObject>();
  const server = {
    registerTool(name: string, def: { inputSchema: z.ZodObject }) {
      schemas.set(name, def.inputSchema.strict());
    },
  };
  registerAllTools(server as unknown as McpServer, registry, { account: config.HARNESS_ACCOUNT_ID } as HarnessClient, config);
  return schemas;
}

export function lintSkillCalls(
  body: string, path: string, registry: Registry, schemas: Map<string, z.ZodObject>,
): SkillLintFinding[] {
  const findings: SkillLintFinding[] = [];
  for (const match of body.matchAll(/\bharness_(list|get|create|update|delete|execute)\s*\(([^)]+)\)/g)) {
    const op = match[1]! as OperationName | "execute";
    const tool = `harness_${op}`;
    const raw = match[2]!;
    try {
      // Skill examples use named arguments with literal JSON or YAML values, never executable expressions.
      const args = asRecord(parseYaml(`{${raw.replace(/(^|,)\s*(\w+)\s*=/g, "$1 $2: ")}}`));
      if (!args) throw new Error("Expected named arguments");
      const rt = args.resource_type;
      if (typeof rt !== "string") throw new Error("Expected resource_type");
      if (rt.startsWith("<") && rt.endsWith(">")) continue;
      const def = registry.getResource(rt);
      const action = args.action;
      if (op === "execute" ? !Object.keys(def.executeActions ?? {}).length : !registry.supportsOperation(rt, op)) {
        findings.push({ code: "L2_OPERATION", path, message: `${rt} does not support ${tool}` });
        continue;
      }
      if (op === "execute" && typeof action === "string" && !/^<.+>$/.test(action) && !Object.hasOwn(def.executeActions!, action)) {
        findings.push({ code: "L2_OPERATION", path, message: `${rt} has no execute action '${action}'` });
        continue;
      }
      const parsed = schemas.get(tool)!.safeParse(args);
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      const input = { ...args, ...asRecord(args.params), ...asRecord(args.filters) };
      const spec = op === "execute" ? def.executeActions?.[String(args.action)] : def.operations[op];
      if (args.resource_id && def.identifierFields.length === 1) input[def.identifierFields[0]!] ??= args.resource_id;
      const missing = (spec?.paramsSchema?.fields ?? []).filter(
        (field) => field.required && input[field.name] == null && asRecord(args.body)?.[field.name] == null,
      ).map((field) => field.name);
      if (op === "list") {
        for (const field of def.listFilterFields ?? []) {
          if (field.required && input[field.name] == null) missing.push(field.name);
        }
      }
      if (missing.length) throw new Error(`Missing ${missing.join(", ")}`);
      spec?.validateInput?.(input);
    } catch (err) {
      findings.push({ code: "L2_ARGUMENTS", path, message: `${tool}(${raw}): ${String(err)}` });
    }
  }
  return findings;
}
