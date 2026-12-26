import { requireLinkParams } from "../../utils/deep-links.js";
import type { ToolsetDefinition, PathBuilderConfig, BodySchema } from "../types.js";
import { ngExtract, harListExtract, harV3ListExtract, harV3DataObjectUnwrap, harV3Queued, passthrough } from "../extractors.js";
import { buildIdListBody, requireIdParam } from "../../utils/body-normalizer.js";
import { encodePathSegment } from "../../utils/path.js";
import { V3_SCOPE_PARAMS, V3_STATS_MAX_IDS, statsBodySchema } from "./har-common.js";

const REGISTRY_UUID_HINT = "the registry `uuid` from registry list/get";

/** Builds /registries/{uuid}/rebuild-index[/{request_id}], rejecting blank or non-string ids before any request. */
const rebuildIndexPath = (withRequest: boolean) => (input: Record<string, unknown>): string => {
  const base = `/har/api/v3/registries/${encodePathSegment(requireIdParam(input, "registry_uuid", REGISTRY_UUID_HINT))}/rebuild-index`;
  return withRequest
    ? `${base}/${encodePathSegment(requireIdParam(input, "request_id", "the `id` returned by rebuild_index"))}`
    : base;
};

/** Package types whose registries keep a rebuildable index (rebuildIndexSupportedPackageTypes). */
const REBUILD_INDEX_PACKAGE_TYPES = "HELM_HTTP, RUBY, CONDA, CRAN, ALPINE and WOLFI";

// Canonical PackageType enum — matches RegistryRequest.PackageType in the v1 OpenAPI spec.
const PACKAGE_TYPES = [
  "CARGO", "COMPOSER", "CONDA", "CRAN", "DART", "DEBIAN", "DOCKER",
  "GENERIC", "GO", "HELM", "HELM_HTTP", "HUGGINGFACE", "MAVEN", "NPM",
  "NUGET", "PUPPET", "PYTHON", "RAW", "RPM", "RUBY", "SWIFT",
  "TERRAFORM", "TERRAFORM_BACKEND", "CONAN", "WOLFI", "ALPINE",
];

const registryCreateSchema: BodySchema = {
  description:
    "Registry body (RegistryRequest). The registry kind (VIRTUAL or UPSTREAM) is set via `config.type`. " +
    "`parentRef` is derived automatically from the scope — omit it unless you need to override.",
  fields: [
    { name: "identifier", type: "string", required: true, description: "Registry slug / identifier (e.g. my-npm-registry)" },
    { name: "packageType", type: "string", required: true, description: `Package ecosystem: ${PACKAGE_TYPES.join(", ")}` },
    { name: "isPublic", type: "boolean", required: true, description: "Whether the registry is publicly accessible" },
    {
      name: "config",
      type: "object",
      required: true,
      description:
        "Registry-kind config — `config.type` is required. " +
        "VIRTUAL: `{ type: 'VIRTUAL', upstreamProxies: ['<spaceRef>/<registryName>', ...] }`. " +
        "UPSTREAM: `{ type: 'UPSTREAM', source: 'Dockerhub|PyPi|NpmJs|MavenCentral|NugetOrg|Crates|" +
        "RubyGems|GoProxy|HuggingFace|Anaconda|Pubdev|Packagist|PuppetForge|HelmChartRepo|" +
        "ConanCenter|TerraformRegistry|CRAN|Wolfi|Alpine|Custom', authType: 'AccessKeySecretKey|Anonymous|" +
        "UserPassword|BearerToken', url: '<url>' }` (`authType` is required for UPSTREAM — use 'Anonymous' " +
        "when no credentials are needed; url required for Custom source).",
    },
    { name: "parentRef", type: "string", required: false, description: "Scope ref accountId/orgId/projectId — auto-filled from scope; override only when creating in a different scope" },
    { name: "description", type: "string", required: false, description: "Human-readable description" },
    { name: "allowedPattern", type: "array", required: false, description: "Glob patterns for artifacts allowed in this registry", itemType: "string" },
    { name: "blockedPattern", type: "array", required: false, description: "Glob patterns for artifacts blocked in this registry", itemType: "string" },
    { name: "cleanupPolicy", type: "array", required: false, description: "Cleanup policies attached to this registry" },
    { name: "labels", type: "array", required: false, description: "Labels to attach to the registry", itemType: "string" },
    { name: "policyRefs", type: "array", required: false, description: "OPA policy set references to enforce on this registry", itemType: "string" },
    { name: "scanners", type: "array", required: false, description: "Security scanners to run against artifacts in this registry" },
  ],
};

// PUT replaces the full resource — same required fields as create.
const registryUpdateSchema: BodySchema = {
  description: "Full registry definition to replace the existing one (PUT semantics). Same fields as create; `parentRef` is auto-filled.",
  fields: registryCreateSchema.fields,
};

function harSpaceRef(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const account = config.HARNESS_ACCOUNT_ID ?? "";
  const org = (input.org_id as string) || config.HARNESS_ORG || "";
  const project = (input.project_id as string) || config.HARNESS_PROJECT || "";
  return `${account}/${org}/${project}`;
}

function harSpacePath(input: Record<string, unknown>, config: PathBuilderConfig): string {
  return [config.HARNESS_ACCOUNT_ID ?? "", (input.org_id as string) || config.HARNESS_ORG || "",
    (input.project_id as string) || config.HARNESS_PROJECT || ""].map(encodePathSegment).join("/");
}

// `GetAllRegistries` (list) is the one v1 endpoint whose `space_ref` genuinely supports
// account-only (`accountId/+`) and org-only (`accountId/org/+`) refs, not just project-level —
// so unlike harSpacePath, an explicit resource_scope of "account"/"org" must omit the
// trailing segments entirely rather than falling back to configured org/project defaults.
function harListSpacePath(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const scope = input.resource_scope as string | undefined;
  const org = scope === "account" ? "" : (input.org_id as string) || config.HARNESS_ORG || "";
  const project = scope === "account" || scope === "org" ? "" : (input.project_id as string) || config.HARNESS_PROJECT || "";
  return [config.HARNESS_ACCOUNT_ID ?? "", org, project].filter((segment) => segment !== "").map(encodePathSegment).join("/");
}

function harRegistryRef(input: Record<string, unknown>, config: PathBuilderConfig): string {
  const registry = input.registry_id as string;
  return `${harSpacePath(input, config)}/${encodePathSegment(registry)}`;
}

export const registriesToolset: ToolsetDefinition = {
  name: "registries",
  displayName: "Artifact Registries",
  description: "Harness Artifact Registry — registries, artifacts, and versions",
  resources: [
    {
      resourceType: "registry",
      displayName: "Registry",
      description:
        "Artifact registry. list supports account/org/project scope with a scope=ancestors/descendants " +
        "filter, so a registry can be located by name from account level without knowing its exact org/" +
        "project first. get, create, and update remain project-scoped, keyed by the registry's slug.",
      toolset: "registries",
      scope: "project",
      // Only `list` genuinely supports account/org scope (GetAllRegistries' space_ref can be
      // account-only or org-only); get/create/update/quarantine stay project-scoped.
      supportedScopes: ["account", "org", "project"],
      identifierFields: ["registry_id"],
      listFilterFields: [
        { name: "search_term", description: "Filter artifact registries by name or keyword" },
        { name: "type", description: "Registry type filter", enum: ["UPSTREAM", "VIRTUAL"] },
        {
          name: "package_type",
          description: "Filter registries by package type",
          enum: PACKAGE_TYPES,
        },
        {
          name: "scope",
          description: "Which registries to include relative to the requested scope: none (default, that " +
            "level only), ancestors (plus parent levels), descendants (plus all child orgs/projects). " +
            "Combine with resource_scope=account and search_term to find a registry by name anywhere in " +
            "the account.",
          enum: ["none", "ancestors", "descendants"],
        },
        { name: "sort_field", description: "Field to sort by" },
        { name: "sort_order", description: "Sort order (asc/desc)" },
      ],
      deepLinkTemplate: "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/registries/{registryIdentifier}",
      deepLinkParamResolver: requireLinkParams("registryIdentifier"),
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v1/spaces",
          pathBuilder: (input, config) =>
            `/har/api/v1/spaces/${harListSpacePath(input, config)}/+/registries`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            type: "type",
            package_type: "package_type",
            scope: "scope",
            sort_field: "sort_field",
            sort_order: "sort_order",
            page: "page",
            size: "size",
          },
          responseExtractor: harListExtract("registries"),
          description: "List artifact registries",
        },
        // get/create/update stay pinned to project scope: their HAR builders (harRegistryRef/
        // harSpaceRef) always resolve org/project from input or configured defaults, so without
        // this override the resource-level supportedScopes above would let a caller pass
        // resource_scope=account/org here and silently get project-scoped behavior instead.
        get: {
          method: "GET",
          path: "/har/api/v1/registry",
          scope: "project",
          pathBuilder: (input, config) =>
            `/har/api/v1/registry/${harRegistryRef(input, config)}/+`,
          pathParams: { registry_id: "registryIdentifier" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: ngExtract,
          description: "Get registry details",
        },
        create: {
          method: "POST",
          path: "/har/api/v1/registry",
          scope: "project",
          // HAR create requires space_ref=<accountId>/<orgId>/<projectId>/+
          queryParams: { space_ref: "space_ref" },
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input, config) => {
            input.space_ref = `${harSpaceRef(input, config)}/+`;
            const body = ((input.body ?? {}) as Record<string, unknown>);
            return {
              ...body,
              parentRef: body.parentRef ?? harSpaceRef(input, config),
            };
          },
          responseExtractor: ngExtract,
          description: "Create a new artifact registry",
          bodySchema: registryCreateSchema,
        },
        update: {
          method: "PUT",
          path: "/har/api/v1/registry",
          scope: "project",
          pathBuilder: (input, config) =>
            `/har/api/v1/registry/${harRegistryRef(input, config)}/+`,
          pathParams: { registry_id: "registryIdentifier" },
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input, config) => {
            const body = ((input.body ?? {}) as Record<string, unknown>);
            return {
              ...body,
              parentRef: body.parentRef ?? harSpaceRef(input, config),
            };
          },
          responseExtractor: ngExtract,
          description: "Update (replace) an existing artifact registry",
          bodySchema: registryUpdateSchema,
        },
      },
      executeActions: {
        stats: {
          method: "POST",
          path: "/har/api/v3/registries/stats",
          scopeParams: V3_SCOPE_PARAMS,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          queryParams: { scope: "scope" },
          bodyBuilder: buildIdListBody({ listKey: "registry_uuids", bodyKey: "registryIds", max: V3_STATS_MAX_IDS }),
          responseExtractor: harV3ListExtract,
          actionDescription:
            `Package count, size, downloads and firewall mode for up to ${V3_STATS_MAX_IDS} registries. Pass params.registry_uuids ` +
            "(comma-separated `uuid` values from registry list/get, not the identifier). Optional: scope (none|ancestors|descendants).",
          bodySchema: statsBodySchema("registry_uuids", "registryIds", false),
        },
        rebuild_index: {
          method: "POST",
          path: "",
          pathBuilder: rebuildIndexPath(false),
          userFixableStatuses: [405],
          // RebuildRegistryIndexV3 takes only account_identifier; the registry UUID sets the scope.
          scope: "account",
          scopeParams: V3_SCOPE_PARAMS,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          responseExtractor: harV3DataObjectUnwrap,
          confirmNote: (input) => `Rebuilds the index of registry ${String(input.registry_uuid)} in the background.`,
          actionDescription:
            "Queue a rebuild of a registry's index (params.registry_uuid: the `uuid` from registry list/get, not the " +
            `identifier). Only ${REBUILD_INDEX_PACKAGE_TYPES} registries keep one; others return 405. Returns { id, status }: ` +
            "poll it with action=rebuild_index_status and params.request_id = id.",
          bodySchema: { description: "No body", fields: [] },
        },
        rebuild_index_status: {
          method: "GET",
          path: "",
          pathBuilder: rebuildIndexPath(true),
          scope: "account",
          scopeParams: V3_SCOPE_PARAMS,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataObjectUnwrap,
          actionDescription:
            "Status of a registry index rebuild (params.registry_uuid, params.request_id from rebuild_index): " +
            "PENDING, PROCESSING, SUCCESS or FAILED (with message), and updatedAt. A request made while a rebuild was " +
            "already running stays PENDING until the follow-up rebuild starts.",
        },
        rebuild_metadata: {
          method: "POST",
          path: "/har/api/v3/versions/rebuild-metadata",
          // RebuildVersionMetadataV3 takes only account_identifier.
          scope: "account",
          scopeParams: V3_SCOPE_PARAMS,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => ({
            registryId: requireIdParam(input, "registry_uuid", REGISTRY_UUID_HINT),
          }),
          responseExtractor: harV3Queued("The metadata rebuild"),
          confirmNote: (input) =>
            `Rebuilds the metadata of every version in registry ${String(input.registry_uuid)} in the background.`,
          actionDescription:
            "Queue a metadata rebuild for every version in a registry (params.registry_uuid: the `uuid` from registry " +
            "list/get). Returns no job id to poll.",
          bodySchema: {
            description: "Built from params.registry_uuid; you do not need to send a body.",
            fields: [{ name: "registryId", type: "string", required: true, description: "Registry UUID" }],
          },
        },
      },
    },
    {
      resourceType: "artifact",
      displayName: "Artifact",
      description: "Artifact within a registry. Supports list.",
      toolset: "registries",
      scope: "project",
      identifierFields: ["registry_id", "artifact_id"],
      listFilterFields: [
        { name: "search_term", description: "Filter artifacts by name or keyword" },
      ],
      deepLinkTemplate: "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/registries/{registryIdentifier}/artifacts/{artifactIdentifier}",
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v1/registry",
          pathBuilder: (input, config) =>
            `/har/api/v1/registry/${harRegistryRef(input, config)}/+/artifacts`,
          pathParams: { registry_id: "registryIdentifier", artifact_id: "artifactIdentifier" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            page: "page",
            size: "size",
          },
          responseExtractor: harListExtract("artifacts"),
          description: "List artifacts in a registry",
        },
      },
    },
    {
      resourceType: "artifact_version",
      displayName: "Artifact Version",
      description: "Version of an artifact. Supports list.",
      toolset: "registries",
      scope: "project",
      identifierFields: ["registry_id", "artifact_id", "version"],
      listFilterFields: [
        { name: "search_term", description: "Filter artifact versions by name or keyword" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v1/registry",
          pathBuilder: (input, config) => {
            const artifact = input.artifact_id as string;
            return `/har/api/v1/registry/${harRegistryRef(input, config)}/+/artifact/${encodePathSegment(artifact)}/+/versions`;
          },
          pathParams: {
            registry_id: "registryIdentifier",
            artifact_id: "artifactIdentifier",
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            page: "page",
            size: "size",
          },
          responseExtractor: harListExtract("artifactVersions"),
          description: "List versions of an artifact",
        },
      },
    },
    {
      resourceType: "artifact_file",
      displayName: "Artifact File",
      description: "Files within an artifact version. Supports list.",
      toolset: "registries",
      scope: "project",
      identifierFields: ["registry_id", "artifact_id", "version"],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v1/registry",
          pathBuilder: (input, config) => {
            const artifact = input.artifact_id as string;
            const version = input.version as string;
            return `/har/api/v1/registry/${harRegistryRef(input, config)}/+/artifact/${encodePathSegment(artifact)}/+/version/${encodePathSegment(version)}/files`;
          },
          pathParams: {
            registry_id: "registryIdentifier",
            artifact_id: "artifactIdentifier",
            version: "versionIdentifier",
          },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            sort_order: "sort_order",
            sort_field: "sort_field",
            search_term: "search_term",
            page: "page",
            size: "size",
          },
          responseExtractor: harListExtract("files"),
          description: "List files in an artifact version",
        },
      },
    },
    {
      resourceType: "quarantine",
      displayName: "Quarantine",
      description:
        "Quarantine or unquarantine an artifact in a registry. Quarantine immediately blocks pulls — use update (PUT) to quarantine, delete (DELETE) to lift quarantine.",
      toolset: "registries",
      scope: "project",
      // resource_id maps to "artifact" (last identifierField); registry_id is passed via params.
      identifierFields: ["registry_id", "artifact"],
      operations: {
        // PUT is idempotent upsert — maps to update. Quarantine blocks artifact pulls immediately.
        update: {
          method: "PUT",
          path: "/har/api/v1/registry",
          pathBuilder: (input, config) =>
            `/har/api/v1/registry/${harRegistryRef(input, config)}/+/quarantine`,
          pathParams: { registry_id: "registryIdentifier" },
          operationPolicy: { risk: "medium_write", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => input.body,
          responseExtractor: ngExtract,
          description: "Quarantine an artifact in a registry — blocks pulls immediately",
          bodySchema: {
            description: "Quarantine request. Marks a specific artifact (and optionally a file path) as quarantined.",
            fields: [
              { name: "artifact", type: "string", required: true, description: "Artifact name to quarantine" },
              { name: "reason", type: "string", required: true, description: "Reason for quarantine" },
              { name: "filePath", type: "string", required: false, description: "Specific file path within the artifact to quarantine" },
              { name: "version", type: "string", required: false, description: "Artifact version to quarantine" },
              { name: "artifactType", type: "string", required: false, description: "Artifact type (e.g. model, dataset, module, provider)" },
              { name: "artifactKeyFilters", type: "object", required: false, description: "Key-value filters (format: key:value) to further scope the quarantine target" },
            ],
          },
        },
        // DELETE removes quarantine — restores artifact availability.
        delete: {
          method: "DELETE",
          path: "/har/api/v1/registry",
          pathBuilder: (input, config) =>
            `/har/api/v1/registry/${harRegistryRef(input, config)}/+/quarantine`,
          pathParams: { registry_id: "registryIdentifier" },
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          queryParams: {
            artifact: "artifact",
            version: "version",
            file_path: "file_path",
            artifact_type: "artifact_type",
            filters: "filters",
          },
          responseExtractor: passthrough,
          description: "Remove quarantine from an artifact — restores pull access",
        },
      },
    },
  ],
};
