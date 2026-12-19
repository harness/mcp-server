import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";

export function registerCreatePipelinePrompt(server: McpServer): void {
  server.registerPrompt(
    "create-pipeline",
    {
      description: "Generate a new Harness pipeline YAML from requirements",
      argsSchema: z.object({
              description: z.string().describe("Describe what the pipeline should do"),
              projectId: z.string().describe("Target project identifier").optional(),
              version: z.enum(["v0", "v1"]).optional().describe("Pipeline YAML version. Defaults to v0; use v1 only when explicitly requested"),
            }),
    },
    async ({ description, projectId, version }) => version === "v1" ? ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Create a Harness v1 pipeline based on these requirements:

${description}

Steps:
1. Call harness_schema with resource_type="pipeline_v1" and harness_describe with resource_type="pipeline_v1" to understand the simplified v1 YAML structure and available operations. Use a named v1 example from harness_schema when helpful.
2. If helpful, call harness_list with resource_type="pipeline_v1"${projectId ? ` and project_id="${projectId}"` : ""} to see existing v1 pipeline patterns.
3. Check any connectors, services, or environments referenced by the requirements. Use their existing identifiers; do not invent resources.
4. Generate v1 YAML using pipeline.id and the simplified stage/step forms from the v1 schema. Do not use v0 stage/step wrappers, v0-only step types, or <+input> placeholders.
5. **Choose storage mode** — ask the user where to store the pipeline:
   - **Inline (default)**: After confirmation, call harness_create with resource_type="pipeline_v1" and the raw YAML body. The server extracts pipeline.id and name and defaults version to "1".
   - **Remote (External Git)**: Pass params { store_type: "REMOTE", connector_ref: "<git_connector>", repo_name: "<repo>", branch: "main", file_path: ".harness/<pipeline_id>.yaml", commit_msg: "Add v1 pipeline via MCP" }.
   - **Remote (Harness Code)**: Pass params { store_type: "REMOTE", is_harness_code_repo: true, repo_name: "<repo>", branch: "main", file_path: ".harness/<pipeline_id>.yaml", commit_msg: "Add v1 pipeline via MCP" }.
6. Present the YAML for review before creating. Do NOT create the pipeline until I confirm.
7. After creation, if the YAML declares \${{ inputs.* }} values, suggest fetching harness_get with resource_type="runtime_input_template_v1" and resource_id=<pipeline_id>. For execution, pass named values through harness_execute with resource_type="pipeline_v1", action="run", and the top-level inputs argument.`,
        },
      }],
    }) : ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Create a Harness pipeline based on these requirements:

${description}

Steps:
1. Read the pipeline JSON Schema resource (schema:///pipeline) to understand the required pipeline structure and fields
2. Call harness_describe with resource_type="pipeline" to understand available operations
3. If helpful, call harness_list with resource_type="pipeline"${projectId ? ` and project_id="${projectId}"` : ""} to see existing pipeline patterns
4. Also check available connectors (harness_list resource_type="connector"), services (harness_list resource_type="service"), and environments (harness_list resource_type="environment")
   NOTE: If the source repo is in Harness Code, no Git connector is needed — use \`properties.ci.codebase.repoName\` directly. Only create Git connectors for third-party repos (GitHub, GitLab, Bitbucket).
5. If the pipeline involves building/pushing Docker images, determine the registry type:
   - If the user says "Harness Artifact Registry" or "HAR" → use TEMPLATE A below
   - If the user says DockerHub, ECR, GCR, ACR, or any other provider → use TEMPLATE B below
   - Call harness_list with resource_type="registry"${projectId ? ` and project_id="${projectId}"` : ""} to discover existing HAR registries

   **TEMPLATE A — Harness Artifact Registry (use when user says "Harness Artifact Registry" or "HAR"):**
   \`\`\`yaml
   - step:
       type: BuildAndPushDockerRegistry
       name: Build and Push to Harness Artifact Registry
       identifier: build_and_push_har
       spec:
         repo: <+input>
         tags:
           - latest
           - <+pipeline.sequenceId>
         caching: true
         registryRef: <+input>
   \`\`\`
   Key: uses \`registryRef\`. Does NOT have \`connectorRef\`. No Docker connector needed.

   **TEMPLATE B — Third-party registry (DockerHub, ECR, GCR, ACR, etc.):**
   \`\`\`yaml
   - step:
       type: BuildAndPushDockerRegistry
       name: Build and Push Docker Image
       identifier: build_and_push_docker
       spec:
         connectorRef: <+input>
         repo: <+input>
         tags:
           - latest
           - <+pipeline.sequenceId>
         caching: true
   \`\`\`
   Key: uses \`connectorRef\`. Does NOT have \`registryRef\`.

6. Generate the pipeline YAML conforming to the schema, using the correct template from step 5
7. **Choose storage mode** — ask the user where to store the pipeline:
   - **Inline (default)**: Stored in Harness. Simplest setup, no Git required. Just call harness_create with resource_type="pipeline" and the YAML body.
   - **Remote (External Git)**: Stored in GitHub/GitLab/Bitbucket. Pass \`params: { store_type: "REMOTE", connector_ref: "<git_connector>", repo_name: "<repo>", branch: "main", file_path: ".harness/<pipeline_id>.yaml", commit_msg: "Add pipeline via MCP" }\`
   - **Remote (Harness Code)**: Stored in a Harness Code repo. Pass \`params: { store_type: "REMOTE", is_harness_code_repo: true, repo_name: "<repo>", branch: "main", file_path: ".harness/<pipeline_id>.yaml", commit_msg: "Add pipeline via MCP" }\`
8. Present the YAML for review before creating

Do NOT create the pipeline until I confirm — just show me the YAML first.

After the pipeline is created, if it contains \`<+input>\` runtime placeholders:
9. **Suggest creating input sets** to save common configurations for future runs:
   - Call harness_get with resource_type="runtime_input_template" and resource_id=<pipeline_id> to discover all \`<+input>\` placeholders
   - Propose input sets for common scenarios (e.g., "dev-defaults", "prod-defaults") that pre-fill values
   - Create using harness_create with resource_type="input_set", pipeline_id=<pipeline_id>, and a YAML body like:
     \`\`\`yaml
     inputSet:
       name: Dev Defaults
       identifier: dev_defaults
       pipeline:
         identifier: <pipeline_id>
         variables:
           - name: env
             type: String
             value: dev
     \`\`\`
   - This lets future runs use \`input_set_ids: ["dev_defaults"]\` instead of manual input each time
   - This step is optional — only create if the user wants reusable run configurations`,
        },
      }],
    }),
  );
}
