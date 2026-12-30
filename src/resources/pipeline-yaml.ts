import { ResourceTemplate } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import type { Config } from "../config.js";
import { createLogger } from "../utils/logger.js";
import { hasRequiredDiscoveryScope } from "./scope-check.js";

const log = createLogger("resource:pipeline-yaml");

export function registerPipelineYamlResource(server: McpServer, registry: Registry, client: HarnessClient, config: Config): void {
  const pipelineResourceType = (config.HARNESS_PIPELINE_VERSION ?? "0") === "0" ? "pipeline" : "pipeline_v1";

  const template = new ResourceTemplate("pipeline:///{pipelineId}", {
    list: async () => {
      let pipelineDef: ReturnType<Registry["getResource"]>;
      try {
        pipelineDef = registry.getResource(pipelineResourceType);
      } catch (err) {
        log.debug("Skipping pipeline resource discovery: resource unavailable", {
          resourceType: pipelineResourceType,
          error: String(err),
        });
        return { resources: [] };
      }

      const effectiveOrgId = registry.orgId ?? config.HARNESS_ORG;
      const effectiveProjectId = registry.projectId ?? config.HARNESS_PROJECT;
      if (!pipelineDef.scopeOptional && !hasRequiredDiscoveryScope(pipelineDef.scope, { ...config, HARNESS_ORG: effectiveOrgId, HARNESS_PROJECT: effectiveProjectId })) {
        log.debug("Skipping pipeline resource discovery: missing required scope", {
          resourceType: pipelineResourceType,
          scope: pipelineDef.scope,
        });
        return { resources: [] };
      }

      try {
        const result = await registry.dispatch(client, pipelineResourceType, "list", {
          org_id: effectiveOrgId,
          project_id: effectiveProjectId ?? "",
          size: 20,
          page: 0,
        }, { tool: "pipeline_yaml_resource" });
        const r = result as { items?: Array<{ identifier?: string; name?: string }> };
        return {
          resources: (r.items ?? [])
            .filter((p) => p.identifier)
            .map((p) => ({
              uri: `pipeline:///${p.identifier}`,
              name: p.name ?? p.identifier!,
            })),
        };
      } catch (err) {
        log.warn("Failed to list pipelines for resource discovery", { error: String(err) });
        return { resources: [] };
      }
    },
  });

  server.registerResource(
    "pipeline-yaml",
    template,
    {
      title: "Pipeline YAML",
      description: "Pipeline YAML definition. Provide orgId, projectId, and pipelineId in the URI path.",
      mimeType: "application/x-yaml",
    },
    async (uri) => {
      const path = uri.pathname.replace(/^\/+/, "");
      const parts = path.split("/");

      // URI format: pipeline:///pipelineId or pipeline:///orgId/projectId/pipelineId
      let orgId = registry.orgId ?? config.HARNESS_ORG;
      let projectId = registry.projectId ?? config.HARNESS_PROJECT ?? "";
      let pipelineId: string;

      if (parts.length >= 3) {
        orgId = parts[0] ?? orgId;
        projectId = parts[1] ?? projectId;
        pipelineId = parts[2] ?? "";
      } else {
        pipelineId = parts[0] ?? "";
      }

      log.info("Fetching pipeline YAML", { pipelineId, orgId, projectId });

      try {
        registry.getResource(pipelineResourceType);
      } catch (err) {
        log.debug("Skipping pipeline YAML read: resource unavailable", {
          resourceType: pipelineResourceType,
          error: String(err),
        });
        return {
          contents: [{
            uri: uri.href,
            mimeType: "application/x-yaml",
            text: "# Pipeline resource unavailable\nresource unavailable: pipeline toolset is not enabled\n",
          }],
        };
      }

      const result = await registry.dispatch(client, pipelineResourceType, "get", {
        pipeline_id: pipelineId,
        org_id: orgId,
        project_id: projectId,
      }, { tool: "pipeline_yaml_resource" });

      const data = result as Record<string, unknown>;
      const yamlContent = data?.yamlPipeline ?? data?.yaml ?? JSON.stringify(data, null, 2);

      return {
        contents: [{
          uri: uri.href,
          mimeType: "application/x-yaml",
          text: String(yamlContent),
        }],
      };
    },
  );
}
