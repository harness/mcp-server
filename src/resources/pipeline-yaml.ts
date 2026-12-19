import { ResourceTemplate } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Registry } from "../registry/index.js";
import type { HarnessClient } from "../client/harness-client.js";
import type { Config } from "../config.js";
import { createLogger } from "../utils/logger.js";
import { hasRequiredDiscoveryScope } from "./scope-check.js";

const log = createLogger("resource:pipeline-yaml");

export function registerPipelineYamlResource(server: McpServer, registry: Registry, client: HarnessClient, config: Config): void {
  registerPipelineYamlResourceForType(server, registry, client, config, {
    resourceType: "pipeline",
    uriPrefix: "pipeline:///",
    registrationName: "pipeline-yaml",
    title: "Pipeline YAML",
  });
  registerPipelineYamlResourceForType(server, registry, client, config, {
    resourceType: "pipeline_v1",
    uriPrefix: "pipeline-v1:///",
    registrationName: "pipeline-v1-yaml",
    title: "Pipeline V1 YAML",
  });
}

function registerPipelineYamlResourceForType(
  server: McpServer,
  registry: Registry,
  client: HarnessClient,
  config: Config,
  options: {
    resourceType: "pipeline" | "pipeline_v1";
    uriPrefix: "pipeline:///" | "pipeline-v1:///";
    registrationName: string;
    title: string;
  },
): void {
  const { resourceType, uriPrefix, registrationName, title } = options;
  const template = new ResourceTemplate(`${uriPrefix}{pipelineId}`, {
    list: async () => {
      let pipelineDef: ReturnType<Registry["getResource"]>;
      try {
        pipelineDef = registry.getResource(resourceType);
      } catch (err) {
        log.debug("Skipping pipeline resource discovery: resource unavailable", {
          resourceType,
          error: String(err),
        });
        return { resources: [] };
      }

      if (!pipelineDef.scopeOptional && !hasRequiredDiscoveryScope(pipelineDef.scope, config)) {
        log.debug("Skipping pipeline resource discovery: missing required scope", {
          resourceType,
          scope: pipelineDef.scope,
        });
        return { resources: [] };
      }

      try {
        const result = await registry.dispatch(client, resourceType, "list", {
          org_id: config.HARNESS_ORG,
          project_id: config.HARNESS_PROJECT ?? "",
          size: 20,
          page: 0,
        }, { tool: "pipeline_yaml_resource" });
        const r = result as { items?: Array<{ identifier?: string; id?: string; name?: string }> };
        return {
          resources: (r.items ?? [])
            .filter((p) => p.identifier || p.id)
            .map((p) => ({
              uri: `${uriPrefix}${p.identifier ?? p.id}`,
              name: p.name ?? p.identifier ?? p.id!,
            })),
        };
      } catch (err) {
        log.warn("Failed to list pipelines for resource discovery", { resourceType, error: String(err) });
        return { resources: [] };
      }
    },
  });

  server.registerResource(
    registrationName,
    template,
    {
      title,
      description: `${title} definition. Provide orgId, projectId, and pipelineId in the URI path.`,
      mimeType: "application/x-yaml",
    },
    async (uri) => {
      const path = uri.pathname.replace(/^\/+/, "");
      const parts = path.split("/");

      // URI format: <scheme>:///pipelineId or <scheme>:///orgId/projectId/pipelineId
      let orgId = config.HARNESS_ORG;
      let projectId = config.HARNESS_PROJECT ?? "";
      let pipelineId: string;

      if (parts.length >= 3) {
        orgId = parts[0] ?? orgId;
        projectId = parts[1] ?? projectId;
        pipelineId = parts[2] ?? "";
      } else {
        pipelineId = parts[0] ?? "";
      }

      log.info("Fetching pipeline YAML", { resourceType, pipelineId, orgId, projectId });

      try {
        registry.getResource(resourceType);
      } catch (err) {
        log.debug("Skipping pipeline YAML read: resource unavailable", {
          resourceType,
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

      const result = await registry.dispatch(client, resourceType, "get", {
        pipeline_id: pipelineId,
        org_id: orgId,
        project_id: projectId,
      }, { tool: "pipeline_yaml_resource" });

      const data = result as Record<string, unknown>;
      const yamlContent = data?.yamlPipeline ?? data?.pipeline_yaml ?? data?.yaml ?? JSON.stringify(data, null, 2);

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
