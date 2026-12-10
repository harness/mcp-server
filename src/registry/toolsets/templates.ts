import { LIST_ARRAY_KEYS, requireLinkParams } from "../../utils/deep-links.js";
import { encodePathSegment } from "../../utils/path.js";
import YAML from "yaml";
import type { BodySchema, DeepLinkParamResolverContext, ParamsSchema, PathBuilderConfig, ToolsetDefinition } from "../types.js";
import { ngExtract, pageExtract, passthrough, v1ListExtract } from "../extractors.js";
import { collectV1GitDetails, firstGitString, remoteGitUpdatePreflight } from "../remote-git-preflight.js";
import { SCOPE_BEHAVIOR_DOC, templateV1BasePathFromScope } from "../scope-utils.js";

/** Pass via harness_get/update/delete `params` — not top-level tool fields. */
const TEMPLATE_V0_GET_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "global",
      required: false,
      description:
        "When true, fetch from the global templates account. Pass via params.",
    },
    {
      name: "version_label",
      required: false,
      description: "Template version to fetch. Pass via params.",
    },
    {
      name: "branch",
      required: false,
      description: "Git branch for remote/git-backed templates. Pass via params.",
    },
    {
      name: "store_type",
      required: false,
      description: "Storage type (e.g. INLINE, REMOTE). Pass via params.",
    },
    {
      name: "connector_ref",
      required: false,
      description: "Git connector ref for remote templates. Pass via params.",
    },
    {
      name: "repo_name",
      required: false,
      description: "Git repo name for remote templates. Pass via params.",
    },
  ],
};

const TEMPLATE_V0_UPDATE_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "version_label",
      required: true,
      description: "Template version label to update. Pass via params.",
    },
    {
      name: "store_type",
      required: false,
      description:
        "Storage type. Use REMOTE for git-backed templates. Pass via params.",
    },
    {
      name: "branch",
      required: false,
      description:
        "Git branch for remote updates. Required when store_type=REMOTE. Pass via params.",
    },
    {
      name: "connector_ref",
      required: false,
      description:
        "Git connector ref for external remote templates. Pass via params.",
    },
    {
      name: "repo_name",
      required: false,
      description: "Git repo name for remote templates. Pass via params.",
    },
    {
      name: "file_path",
      required: false,
      description: "Path to the template file in the repo. Pass via params.",
    },
    {
      name: "is_harness_code_repo",
      required: false,
      description:
        "When true, use Harness Code (no connector_ref). Pass via params.",
    },
    {
      name: "last_object_id",
      required: false,
      description:
        "Git objectId from GET response gitDetails — required for remote updates. Pass via params.",
    },
    {
      name: "last_commit_id",
      required: false,
      description:
        "Git commitId from GET response gitDetails — required for remote updates. Pass via params.",
    },
    {
      name: "commit_msg",
      required: false,
      description: "Git commit message. Pass via params.",
    },
    {
      name: "is_new_branch",
      required: false,
      description: "When true, commit the update on a new branch. Pass base_branch as the branch to fork from. Pass via params.",
    },
    {
      name: "base_branch",
      required: false,
      description: "Existing branch to fork when is_new_branch is true. Pass via params.",
    },
    {
      name: "comments",
      required: false,
      description: "Optional update comment. Pass via params.",
    },
  ],
};

const TEMPLATE_V0_DELETE_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "version_label",
      required: false,
      description:
        "Version to delete. Omit to delete all versions (may require force_delete). Pass via params.",
    },
    {
      name: "force_delete",
      required: false,
      description: "Force delete when removing all versions or in-use templates. Pass via params.",
    },
    {
      name: "comments",
      required: false,
      description: "Optional delete comment. Pass via params.",
    },
  ],
};

const TEMPLATE_V1_GET_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "global",
      required: false,
      description:
        "When true, fetch a built-in global catalog template (routes to /v1/templates). Pass via params.",
    },
    {
      name: "version_label",
      required: false,
      description:
        "Template version to fetch. Omit for stable/default; set to pin a specific version. Pass via params.",
    },
    { name: "branch", required: false, description: "Git branch alias — maps to branch_name on the wire. Pass via params." },
    { name: "branch_name", required: false, description: "Git branch — sent as branch_name. Alias of branch. Pass via params." },
    { name: "repo_name", required: false, description: "Parent Git repository name — sent as parent_entity_repo_name. Pass via params." },
    { name: "connector_ref", required: false, description: "Parent Git connector — sent as parent_entity_connector_ref. Pass via params." },
    { name: "load_from_fallback_branch", required: false, description: "When true, load from the created non-default branch if the requested branch is empty. Pass via params." },
  ],
};

const TEMPLATE_V1_GIT_PARAMS: ParamsSchema = {
  fields: [
    { name: "store_type", required: false, description: "INLINE (default) or REMOTE. Pass via params; mapped into body.git_details." },
    { name: "branch", required: false, description: "Git branch (body.git_details.branch_name). Pass via params." },
    { name: "repo_name", required: false, description: "Git repo name. Pass via params." },
    { name: "file_path", required: false, description: "Path of the template YAML in the repo. Pass via params." },
    { name: "connector_ref", required: false, description: "Git connector ref for external Git. Pass via params." },
    { name: "is_harness_code_repo", required: false, description: "Set true for Harness Code repositories (body.git_details.is_harness_code_repo). Pass via params." },
    { name: "commit_msg", required: false, description: "Commit message (body.git_details.commit_message). Pass via params." },
    { name: "base_branch", required: false, description: "Base branch when creating a new branch. Pass via params." },
  ],
};

const TEMPLATE_V1_UPDATE_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "version_label",
      required: true,
      description: "Template version label to update. Pass via params.",
    },
    ...TEMPLATE_V1_GIT_PARAMS.fields,
    { name: "last_object_id", required: false, description: "Git blob/object id from GET git_details.object_id. Pass via params." },
    { name: "last_commit_id", required: false, description: "Git commit id from GET git_details.commit_id. Pass via params." },
  ],
};

const TEMPLATE_V1_VERSION_PARAMS: ParamsSchema = {
  fields: [
    {
      name: "version_label",
      required: true,
      description: "Template version label to update or delete. Pass via params.",
    },
  ],
};

function getTemplateYamlFromInput(input: Record<string, unknown>): string {
  const b = (input.body as Record<string, unknown>) ?? {};
  const templateYaml =
    typeof b.template_yaml === "string"
      ? b.template_yaml
      : typeof b.yaml === "string"
        ? b.yaml
        : typeof input.body === "string"
          ? input.body
          : null;
  if (!templateYaml) {
    throw new Error(
      "template_yaml (or yaml) is required: full template YAML string passed as body.template_yaml, body.yaml, or a raw YAML body string",
    );
  }
  return templateYaml;
}

function buildTemplateYamlBody(input: Record<string, unknown>): string {
  return getTemplateYamlFromInput(input);
}

/** v0 NG updates send Git fields as query params. */
const templateGitUpdatePreflight = remoteGitUpdatePreflight({
  resourceType: "template",
  idKeys: ["template_id", "version_label"],
});

/** v1 REST updates send Git fields in body.git_details. */
const templateV1GitUpdatePreflight = remoteGitUpdatePreflight({
  resourceType: "template_v1",
  idKeys: ["template_id", "version_label"],
  getDefaults: { include_yaml: true },
  accountIdGetKey: "parent_entity_account_id",
  copyNameTo: "template_name",
});

/**
 * NG delete path: /template/api/templates/{id}/{version} when version_label set,
 * else /template/api/templates/{id} (all versions).
 */
function templateNgDeletePath(input: Record<string, unknown>): string {
  const templateId = input.template_id as string;
  if (!templateId) throw new Error("template_id is required");
  const version = input.version_label as string | undefined;
  if (version) {
    return `/template/api/templates/${encodePathSegment(templateId)}/${encodePathSegment(version)}`;
  }
  return `/template/api/templates/${encodePathSegment(templateId)}`;
}

function templateV1GetPath(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const templateId = input.template_id as string;
  if (!templateId) throw new Error("template_id is required");
  const base = (input.global as boolean | undefined)
    ? "/v1/templates"
    : templateV1BasePathFromScope(input, config);
  const version = input.version_label as string | undefined;
  if (version) {
    return `${base}/${encodePathSegment(templateId)}/versions/${encodePathSegment(version)}`;
  }
  return `${base}/${encodePathSegment(templateId)}`;
}

function templateV1VersionedPath(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const templateId = input.template_id as string;
  const version = input.version_label as string;
  if (!templateId) throw new Error("template_id is required");
  if (!version) throw new Error("version_label is required");
  const base = templateV1BasePathFromScope(input, config);
  return `${base}/${encodePathSegment(templateId)}/versions/${encodePathSegment(version)}`;
}

function extractV1TemplateMeta(parsed: Record<string, unknown>): {
  identifier?: string;
  name?: string;
  label?: string;
} {
  const tmpl = parsed?.template as Record<string, unknown> | undefined;
  if (!tmpl || typeof tmpl !== "object") return {};
  return {
    identifier: typeof tmpl.identifier === "string" ? tmpl.identifier : undefined,
    name: typeof tmpl.name === "string" ? tmpl.name : undefined,
    label: typeof tmpl.versionLabel === "string" ? tmpl.versionLabel : undefined,
  };
}

/**
 * Build JSON body for v1 template create/update (template-service OpenAPI).
 * Accepts unified v1 YAML in body.template_yaml; identifier, label, and name can be
 * supplied explicitly or parsed from the YAML.
 */
function buildV1TemplateBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = (input.body as Record<string, unknown>) ?? {};
  const templateYaml = getTemplateYamlFromInput(input);

  let identifier = (b.identifier as string | undefined) ?? (input.template_id as string | undefined);
  let name = b.name as string | undefined;
  let label =
    (b.label as string | undefined) ??
    (b.version_label as string | undefined) ??
    (input.version_label as string | undefined);

  try {
    const parsed = YAML.parse(templateYaml) as Record<string, unknown>;
    const meta = extractV1TemplateMeta(parsed);
    if (!identifier && meta.identifier) identifier = meta.identifier;
    if (!name && meta.name) name = meta.name;
    if (!label && meta.label) label = meta.label;
  } catch {
    /* non-critical — caller can provide identifier/name/label explicitly */
  }

  if (!identifier) {
    throw new Error(
      "identifier is required for v1 template create/update: set body.identifier, template_id, or template.identifier in template_yaml",
    );
  }
  if (!name) {
    name = firstGitString(input.template_name) ?? identifier;
  }
  if (!label) {
    label = "1.0.0";
  }

  const result: Record<string, unknown> = {
    template_yaml: templateYaml,
    yaml_version: "1",
    identifier,
    name,
    label,
    git_details: collectV1GitDetails(input) ?? { store_type: "INLINE" },
  };

  if (b.description) result.description = b.description;
  if (b.tags) result.tags = b.tags;
  if (b.is_stable !== undefined) result.is_stable = b.is_stable;
  else if (input.is_stable !== undefined) result.is_stable = input.is_stable;
  if (b.comments) result.comments = b.comments;
  else if (input.comments) result.comments = input.comments;

  return result;
}

const templateListFilterFields = [
  { name: "search_term", description: "Filter templates by name or keyword" },
  {
    name: "template_type",
    description: "Template entity type",
    enum: ["Pipeline", "Stage", "Step", "CustomDeployment", "MonitoredService", "SecretManager", "ArtifactSource"],
  },
  { name: "template_list_type", description: "Template list type", enum: ["Stable", "LastUpdated", "All"] },
  {
    name: "global",
    description:
      "When true, accesses global templates (list: passes isGlobal=true; get: forces accountIdentifier to __GLOBAL_TEMPLATES_ACCOUNT_ID__)",
    type: "boolean" as const,
  },
  {
    name: "metadata_only",
    description:
      "When true, fetches only template metadata via list-metadata — faster than full list",
    type: "boolean" as const,
  },
];

const templateV1ListFilterFields = [
  { name: "search_term", description: "Filter templates by name or keyword" },
  {
    name: "template_type",
    description: "Template entity type (v1 query: entity_types)",
    enum: ["Pipeline", "Stage", "Step", "StepGroup"],
  },
  {
    name: "type",
    description: "Template list type (v1 API)",
    enum: ["STABLE_TEMPLATE", "LAST_UPDATES_TEMPLATE", "ALL"],
  },
  {
    name: "global",
    description:
      "When true, fetches from the Harness global template catalog (built-in step/stage/agent templates available to all accounts). Use this to discover available step identifiers for `template: uses: <identifier>` in v1 pipelines.",
    type: "boolean" as const,
  },
  {
    name: "entity_type",
    description: "Filter global templates by entity type",
    enum: ["Step", "Stage", "Agent"],
  },
  { name: "sort", description: "Field to sort by" },
  { name: "order", description: "Sort order", enum: ["asc", "desc"] },
];

const templateV0CreateSchema: BodySchema = {
  description:
    "Classic (v0) template YAML for NG API create. Root key `template` with identifier, name, versionLabel, type, and spec. Storage options via params: Inline (default), External Git (store_type='REMOTE', connector_ref, repo_name, branch, file_path), Harness Code (store_type='REMOTE', is_harness_code_repo=true, repo_name, branch, file_path).",
  fields: [
    {
      name: "template_yaml",
      type: "yaml",
      required: true,
      description:
        "v0 template YAML: template.identifier, template.name, template.versionLabel, template.type, template.spec",
    },
    { name: "is_stable", type: "boolean", required: false, description: "Mark as stable/default version (setDefaultTemplate query param)" },
    { name: "comments", type: "string", required: false, description: "Version comments" },
    { name: "is_new_template", type: "boolean", required: false, description: "When true, cannot add a version to an existing identifier" },
    { name: "enable_dag", type: "boolean", required: false, description: "Enable DAG for Pipeline templates" },
  ],
};

const templateV0UpdateSchema: BodySchema = {
  description:
    "Classic (v0) template YAML for NG API update (full version replacement). For a Git-backed template, omitted branch, repo, file path, connector, and last_object_id/last_commit_id are loaded from the current template and sent as query params. Pass is_new_branch and base_branch to commit on a new branch instead of the current one.",
  fields: [
    {
      name: "template_yaml",
      type: "yaml",
      required: true,
      description: "Full v0 template YAML including template.versionLabel and template.type",
    },
    { name: "is_stable", type: "boolean", required: false, description: "Mark as stable/default version" },
    { name: "comments", type: "string", required: false, description: "Version update comments" },
  ],
};

const templateV1CreateSchema: BodySchema = {
  description:
    "Unified v1 template for template-service v1 REST API (JSON body). Use harness_schema(resource_type='template_v1') for the full YAML schema. For remote templates, pass store_type='REMOTE' with repo_name, branch, and file_path via params — they become body.git_details.",
  fields: [
    {
      name: "template_yaml",
      type: "yaml",
      required: true,
      description:
        "Unified v1 YAML: top-level version: 1 and template.identifier, template.name, template.step|stage|pipeline",
    },
    { name: "identifier", type: "string", required: false, description: "Template identifier (defaults from template_yaml or template_id)" },
    { name: "name", type: "string", required: false, description: "Display name (defaults from template_yaml or identifier)" },
    { name: "label", type: "string", required: false, description: "Version label (defaults to 1.0.0)" },
    { name: "is_stable", type: "boolean", required: false, description: "Mark as stable/default version" },
    { name: "comments", type: "string", required: false, description: "Version comments" },
    { name: "git_details", type: "object", required: false, description: "Git Experience create fields. Prefer params: store_type, repo_name, branch, file_path, connector_ref, is_harness_code_repo, commit_msg, base_branch." },
  ],
};

const templateV1UpdateSchema: BodySchema = {
  description: "Unified v1 template for v1 REST API update. Requires template_id and version_label in params. For a Git-backed template, omitted Git location and last_object_id/last_commit_id are loaded from the current template and sent in body.git_details.",
  fields: [
    {
      name: "template_yaml",
      type: "yaml",
      required: true,
      description: "Full unified v1 template YAML (version: 1, template.step|stage|pipeline)",
    },
    { name: "identifier", type: "string", required: false, description: "Template identifier (defaults from template_id)" },
    { name: "name", type: "string", required: false, description: "Display name" },
    { name: "label", type: "string", required: false, description: "Version label (defaults from version_label param)" },
    { name: "is_stable", type: "boolean", required: false, description: "Mark as stable/default version" },
    { name: "comments", type: "string", required: false, description: "Version update comments" },
    { name: "git_details", type: "object", required: false, description: "Git Experience update fields, including last_object_id and last_commit_id. Prefer params; omitted remote fields are loaded from the current template." },
  ],
};

const templateDeepLinkPrefix =
  "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/templates";

const templateDeepLink = `${templateDeepLinkPrefix}/{templateIdentifier}/template-studio/{templateEntityType}/`;

const requireTemplateIdentifier = requireLinkParams("templateIdentifier");

async function resolveTemplateDeepLinkParams({
  result,
  linkParams,
}: DeepLinkParamResolverContext): Promise<Record<string, string> | null | undefined> {
  const list = LIST_ARRAY_KEYS.map((key) => result[key]).find(Array.isArray);
  if (list) {
    const allItemsHaveType = list.every(
      (item) =>
        typeof item !== "object" ||
        item === null ||
        (typeof (item as Record<string, unknown>).templateEntityType === "string" &&
          (item as Record<string, unknown>).templateEntityType !== ""),
    );
    return allItemsHaveType ? requireTemplateIdentifier({ result, linkParams }) : null;
  }

  let resolved: Record<string, string> | undefined;
  if (!linkParams.templateEntityType) {
    const response = result.templateResponseDTO;
    if (!response || typeof response !== "object" || Array.isArray(response)) return null;
    const templateEntityType = (response as Record<string, unknown>).templateEntityType;
    if (typeof templateEntityType !== "string" || !templateEntityType) return null;
    resolved = { templateEntityType };
  }

  const identifierResult = await requireTemplateIdentifier({
    result,
    linkParams: { ...linkParams, ...resolved },
  });
  return identifierResult === null ? null : resolved;
}

// v1 operations build their paths with pathBuilder, so the registry never sees a
// `templateIdentifier` path param and resolves the identifier under the input
// field name instead.
const templateV1DeepLink = `${templateDeepLinkPrefix}/{template_id}`;

export const templatesToolset: ToolsetDefinition = {
  name: "templates",
  displayName: "Templates",
  description: "Harness templates (pipeline, stage, step, etc.) — classic v0 and unified v1 resource types",
  resources: [
    {
      resourceType: "template",
      displayName: "Template (v0)",
      description:
        "Classic Harness template (v0 YAML). Use template.identifier, versionLabel, type, and spec. Supports list, get, create, update, and delete at account, org, or project scope.",
      toolset: "templates",
      scope: "project",
      scopeOptional: true,
      supportedScopes: ["account", "org", "project"],
      identifierFields: ["template_id"],
      searchAliases: ["v0 template", "classic template", "step template", "stage template"],
      listFilterFields: templateListFilterFields,
      deepLinkTemplate: templateDeepLink,
      deepLinkParamResolver: resolveTemplateDeepLinkParams,
      operations: {
        list: {
          method: "POST",
          path: "/template/api/templates/list",
          pathBuilder: (input) =>
            input.metadata_only || input.global
              ? "/template/api/templates/list-metadata"
              : "/template/api/templates/list",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "searchTerm",
            page: "page",
            size: "size",
            template_list_type: "templateListType",
            global: "isGlobal",
          },
          bodyBuilder: (input) => ({
            filterType: "Template",
            templateEntityTypes: input.template_type ? [input.template_type] : undefined,
          }),
          responseExtractor: pageExtract,
          description:
            "List templates. Use global=true for global templates. Use metadata_only=true for lightweight metadata list.",
        },
        get: {
          method: "GET",
          path: "/template/api/templates/{templateIdentifier}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateIdentifier" },
          queryParams: {
            version_label: "versionLabel",
            account_id: "accountIdentifier",
            branch: "branch",
            store_type: "storeType",
            connector_ref: "connectorRef",
            repo_name: "repoName",
          },
          responseExtractor: ngExtract,
          paramsSchema: TEMPLATE_V0_GET_PARAMS,
          description:
            "Get template details and YAML. Use global=true for global templates account. For remote/git-backed templates, pass branch to specify which branch to read from. The response gitDetails.objectId and gitDetails.commitId are needed as last_object_id/last_commit_id when updating a remote template. " +
            "Pass global, version_label, and git fields via params (see harness_describe).",
        },
        create: {
          method: "POST",
          path: "/template/api/templates",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          headers: { "Content-Type": "application/yaml" },
          queryParams: {
            comments: "comments",
            is_stable: "setDefaultTemplate",
            is_new_template: "isNewTemplate",
            enable_dag: "enableDAG",
            store_type: "storeType",
            connector_ref: "connectorRef",
            repo_name: "repoName",
            branch: "branch",
            file_path: "filePath",
            base_branch: "baseBranch",
            commit_msg: "commitMsg",
            is_new_branch: "isNewBranch",
            is_harness_code_repo: "isHarnessCodeRepo",
          },
          bodyBuilder: (input) => buildTemplateYamlBody(input),
          bodySchema: templateV0CreateSchema,
          responseExtractor: ngExtract,
          description:
            "Create a v0 template via NG API. Body is raw YAML (application/yaml). Scope via org_id/project_id query params; omit both for account scope. For external Git: store_type='REMOTE' + connector_ref, repo_name, branch, file_path. For Harness Code: store_type='REMOTE' + is_harness_code_repo=true, repo_name, branch, file_path.",
        },
        update: {
          method: "PUT",
          path: "/template/api/templates/update/{templateIdentifier}/{versionLabel}",
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { template_id: "templateIdentifier", version_label: "versionLabel" },
          preflight: templateGitUpdatePreflight,
          headers: { "Content-Type": "application/yaml" },
          queryParams: {
            comments: "comments",
            is_stable: "setDefaultTemplate",
            store_type: "storeType",
            connector_ref: "connectorRef",
            repo_name: "repoName",
            branch: "branch",
            file_path: "filePath",
            base_branch: "baseBranch",
            commit_msg: "commitMsg",
            is_new_branch: "isNewBranch",
            is_harness_code_repo: "isHarnessCodeRepo",
            last_object_id: "lastObjectId",
            last_commit_id: "lastCommitId",
          },
          bodyBuilder: (input) => buildTemplateYamlBody(input),
          bodySchema: templateV0UpdateSchema,
          responseExtractor: ngExtract,
          paramsSchema: TEMPLATE_V0_UPDATE_PARAMS,
          description:
            "Update a v0 template version via NG API. Requires template_id and version_label. Body is full v0 template YAML. For a Git-backed template, omitted branch, repo, file path, connector, and last_object_id/last_commit_id are loaded from the current template and sent as query params. Pass is_new_branch and base_branch to commit on a new branch. For Harness Code: add is_harness_code_repo=true (no connector_ref needed).",
        },
        delete: {
          method: "DELETE",
          path: "/template/api/templates/{templateIdentifier}/{versionLabel}",
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathBuilder: (input) => templateNgDeletePath(input),
          queryParams: {
            comments: "comments",
            force_delete: "forceDelete",
          },
          responseExtractor: ngExtract,
          paramsSchema: TEMPLATE_V0_DELETE_PARAMS,
          description:
            "Delete a template. Provide version_label to delete one version; omit to delete all versions (may require force_delete).",
        },
      },
    },
    {
      resourceType: "template_v1",
      displayName: "Template (v1)",
      description:
        "Unified v1 template (simplified YAML with version: 1 and template.step, template.stage, or template.pipeline). Uses template-service v1 REST API (/v1/templates...), not the NG YAML API.\n" +
        SCOPE_BEHAVIOR_DOC,
      toolset: "templates",
      scope: "project",
      scopeOptional: true,
      supportedScopes: ["account", "org", "project"],
      headerBasedScoping: true,
      identifierFields: ["template_id"],
      searchAliases: ["v1 template", "unified template", "agent template", "template v1"],
      listFilterFields: templateV1ListFilterFields,
      deepLinkTemplate: templateV1DeepLink,
      operations: {
        list: {
          method: "GET",
          path: "/v1/orgs/{org}/projects/{project}/templates",
          pathBuilder: (input, config) =>
            (input.global as boolean | undefined)
              ? "/v1/templates"
              : templateV1BasePathFromScope(input, config),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            page: "page",
            size: "limit",
            type: "type",
            sort: "sort",
            order: "order",
            global: "global_template",
            entity_type: "entity_types",
          },
          responseExtractor: v1ListExtract(),
          description:
            "List v1 templates. Use global=true to browse the Harness built-in catalog (step/stage/agent templates). " +
            "Combine with entity_type=Step|Stage|Agent to narrow results. " +
            "For scoped templates, scope follows org_id/project_id presence. " +
            "Filter with type=STABLE_TEMPLATE|LAST_UPDATES_TEMPLATE|ALL.",
        },
        get: {
          method: "GET",
          path: "/v1/orgs/{org}/projects/{project}/templates/{template}",
          pathBuilder: (input, config) => templateV1GetPath(input, config),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            global: "global_template",
            branch: "branch_name",
            branch_name: "branch_name",
            connector_ref: "parent_entity_connector_ref",
            repo_name: "parent_entity_repo_name",
            parent_entity_account_id: "parent_entity_account_id",
            org_id: "parent_entity_org_id",
            project_id: "parent_entity_project_id",
            load_from_fallback_branch: "load_from_fallback_branch",
            include_yaml: "include_yaml",
          },
          responseExtractor: passthrough,
          paramsSchema: TEMPLATE_V1_GET_PARAMS,
          description:
            "Get unified v1 template YAML including its full inputs schema. " +
            "Use global=true to fetch a built-in global template by identifier — the response `yaml` field contains the `inputs:` block listing all valid `with:` params. " +
            "Omit version_label for stable; pass version_label for a specific version. " +
            "For Git-backed templates, pass branch and repo_name. The response git_details.object_id and git_details.commit_id are used when updating a remote v1 template. " +
            "Pass global, version_label, and git fields via params (see harness_describe).",
        },
        create: {
          method: "POST",
          path: "/v1/orgs/{org}/projects/{project}/templates",
          pathBuilder: templateV1BasePathFromScope,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: buildV1TemplateBody,
          bodySchema: templateV1CreateSchema,
          paramsSchema: TEMPLATE_V1_GIT_PARAMS,
          responseExtractor: passthrough,
          description:
            "Create a unified v1 template via v1 REST API (JSON body with template_yaml, yaml_version=1). For remote templates, pass store_type='REMOTE' with repo_name, branch, and file_path via params — they become body.git_details.",
        },
        update: {
          method: "PUT",
          path: "/v1/orgs/{org}/projects/{project}/templates/{template}/versions/{version}",
          pathBuilder: (input, config) => templateV1VersionedPath(input, config),
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          preflight: templateV1GitUpdatePreflight,
          bodyBuilder: buildV1TemplateBody,
          bodySchema: templateV1UpdateSchema,
          responseExtractor: passthrough,
          paramsSchema: TEMPLATE_V1_UPDATE_PARAMS,
          description:
            "Update a unified v1 template version via v1 REST API. Requires template_id and version_label (via params). Body is JSON with template_yaml. For a Git-backed template, omitted branch, repo, file path, connector, and last_object_id/last_commit_id are loaded from the current template and sent in body.git_details.",
        },
        delete: {
          method: "DELETE",
          path: "/v1/orgs/{org}/projects/{project}/templates/{template}/versions/{version}",
          pathBuilder: (input, config) => templateV1VersionedPath(input, config),
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          queryParams: {
            comments: "comments",
            force_delete: "force_delete",
          },
          responseExtractor: passthrough,
          paramsSchema: TEMPLATE_V1_VERSION_PARAMS,
          description:
            "Delete a v1 template version. Requires template_id and version_label (via params).",
        },
      },
    },
  ],
};
