import type { ToolsetDefinition } from "../types.js";
import { harV3ListExtract, harV3DataArrayUnwrap, harV3DataObjectUnwrap, harV3Queued, passthrough } from "../extractors.js";
import { buildIdListBody, requireIdParam } from "../../utils/body-normalizer.js";
import { encodePathSegment } from "../../utils/path.js";
import {
  V3_SCOPE_PARAMS, V3_STATS_MAX_IDS, V3_PACKAGE_TYPES, V3_SORT_DESC, V3_PACKAGE_TYPES_DESC, statsBodySchema,
} from "./har-common.js";
import { metadataWriteOperations, metadataReplaceAction, type MetadataOwner } from "./har-metadata-writes.js";

export { V3_SCOPE_PARAMS, V3_PACKAGE_TYPES, V3_SORT_DESC, V3_PACKAGE_TYPES_DESC };

// Projects a raw v3 package list item down to the fields agents actually need.
// The default `compactItems()` whitelist keeps `id`/`name`/timestamps but drops
// `packageType`, `packageKind`, `latestVersion`, `registryName`, etc — those
// aren't recoverable via a per-package `get`, so lose them here and they're
// gone. Also renames `id` -> `package_id` to match `identifierFields`.
const compactPackageV3 = (item: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (item.id != null) { out.package_id = item.id; out.id = item.id; }
  if (item.name != null) out.name = item.name;
  if (item.packageType != null) out.packageType = item.packageType;
  if (item.packageKind != null) out.packageKind = item.packageKind;
  if (item.latestVersion != null) out.latestVersion = item.latestVersion;
  if (item.registryId != null) out.registryId = item.registryId;
  if (item.registryName != null) out.registryName = item.registryName;
  if (item.isPublic != null) out.isPublic = item.isPublic;
  if (item.isQuarantined != null) out.isQuarantined = item.isQuarantined;
  if (item.quarantineReason != null) out.quarantineReason = item.quarantineReason;
  if (item.modifiedAt != null) out.modifiedAt = item.modifiedAt;
  if (item.deletedAt != null) out.deletedAt = item.deletedAt;
  if (item.orgIdentifier != null) out.orgIdentifier = item.orgIdentifier;
  if (item.projectIdentifier != null) out.projectIdentifier = item.projectIdentifier;
  return out;
};

const compactVersionV3 = (item: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (item.id != null) { out.version_id = item.id; out.id = item.id; }
  if (item.name != null) out.name = item.name;
  if (item.packageId != null) out.packageId = item.packageId;
  if (item.packageName != null) out.packageName = item.packageName;
  if (item.packageType != null) out.packageType = item.packageType;
  if (item.packageKind != null) out.packageKind = item.packageKind;
  if (item.registryId != null) out.registryId = item.registryId;
  if (item.registryName != null) out.registryName = item.registryName;
  if (item.registryType != null) out.registryType = item.registryType;
  if (item.pullCommand != null) out.pullCommand = item.pullCommand;
  if (item.isQuarantined != null) out.isQuarantined = item.isQuarantined;
  if (item.createdAt != null) out.createdAt = item.createdAt;
  if (item.modifiedAt != null) out.modifiedAt = item.modifiedAt;
  if (item.deletedAt != null) out.deletedAt = item.deletedAt;
  return out;
};

const compactFileV3 = (item: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (item.id != null) { out.file_id = item.id; out.id = item.id; }
  for (const key of ["name", "path", "size", "contentType", "checksums", "downloadUrl", "downloadCmd", "createdAt", "modifiedAt"]) {
    if (item[key] != null) out[key] = item[key];
  }
  return out;
};

/**
 * HAR v3 toolset.
 *
 * v3 is the standardized surface described in the Artifact Registry
 * v3 API standardization guide. Unlike v1 (which uses path-based
 * space refs like `/har/api/v1/spaces/{acct}/{org}/{proj}/+/…`),
 * v3 paths are flat and scope is passed via snake_case query params
 * (`account_identifier`, `org_identifier`, `project_identifier`).
 *
 * External gateway prefix: `/har/api/v3/…`.
 *
 * Firewall exception / scan resources live in the separate, default-enabled
 * `registries-firewall` toolset (no v1 equivalent, so no naming collision to
 * guard against) — see `./registries-firewall.js`.
 * `x-internal: true` operations are excluded on purpose.
 */

const V3_PACKAGE_KINDS = ["model", "dataset", "module", "provider"];

const REGISTRY_METADATA: MetadataOwner = {
  resourceType: "registry_metadata", idField: "registry_id", noun: "registry", path: "/har/api/v3/registries/{id}/metadata",
};
const PACKAGE_METADATA: MetadataOwner = {
  resourceType: "package_metadata", idField: "package_id", noun: "package", path: "/har/api/v3/packages/{id}/metadata",
};
const VERSION_METADATA: MetadataOwner = {
  resourceType: "version_metadata", idField: "version_id", noun: "version", path: "/har/api/v3/versions/{id}/metadata",
};
const FILE_METADATA: MetadataOwner = {
  resourceType: "file_metadata", idField: "file_id", noun: "file", path: "/har/api/v3/files/{id}/metadata",
};

// Conan revision ids are strings, or numbers such as "0"; anything else would
// reach the path as "[object Object]", and blank ids would pass as present.
const conanIdSegment = (input: Record<string, unknown>, field: string): string | undefined => {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`${field} must be a string or number, got ${Array.isArray(value) ? "array" : typeof value}.`);
  }
  const id = String(value).trim();
  return id === "" ? undefined : encodePathSegment(id);
};

// Each id narrows one level: version → recipe revision (RREV) → package (PKGID)
// → package revision (PREV). A level requires every level above it.
const conanRevisionPath = (mode: "list" | "get") => (input: Record<string, unknown>): string => {
  const versionId = conanIdSegment(input, "version_id");
  const rrev = conanIdSegment(input, "recipe_revision_id");
  const pkg = conanIdSegment(input, "conan_package_id");
  const prev = conanIdSegment(input, "package_revision_id");
  if (!versionId) throw new Error("conan_revision requires version_id (a CONAN version UUID from package_version list).");
  if (pkg && !rrev) throw new Error("conan_package_id requires recipe_revision_id.");
  if (prev && !pkg) throw new Error("package_revision_id requires conan_package_id and recipe_revision_id.");

  const base = `/har/api/v3/versions/${versionId}/conan/recipe-revisions`;
  if (mode === "list") {
    if (prev) throw new Error("package_revision_id is not a list level; use get for one package revision, or drop it to list package revisions.");
    if (!rrev) return base;
    if (!pkg) return `${base}/${rrev}/packages`;
    return `${base}/${rrev}/packages/${pkg}/package-revisions`;
  }
  if (!rrev) throw new Error("conan_revision get requires recipe_revision_id (plus conan_package_id / package_revision_id to go deeper).");
  // harness_get maps resource_id onto recipe_revision_id only when that param is unset. A
  // different resource_id was not consumed, and ignoring it would return the parent level.
  const resourceId = input.resource_id == null ? "" : String(input.resource_id).trim();
  if (resourceId !== "" && resourceId !== String(input.recipe_revision_id).trim()) {
    throw new Error(
      `resource_id "${resourceId}" conflicts with recipe_revision_id "${String(input.recipe_revision_id).trim()}": ` +
        "resource_id fills recipe_revision_id only. Pass a package or package revision as params.conan_package_id / params.package_revision_id.",
    );
  }
  if (!pkg) return `${base}/${rrev}/details`;
  if (!prev) return `${base}/${rrev}/packages/${pkg}/details`;
  return `${base}/${rrev}/packages/${pkg}/package-revisions/${prev}/details`;
};

export const registriesV3Toolset: ToolsetDefinition = {
  name: "registries-v3",
  displayName: "Artifact Registry Packages",
  description:
    "Harness Artifact Registry packages, versions and files, with their metadata and metadata key/value discovery. " +
    "Includes metadata upsert/replace/delete and Terraform state rollback (account-scoped writes).",
  // Opt-in until a v3 registry list lands, so agents don't have to
  // disambiguate between v1 registries/artifacts and v3 packages/versions.
  optIn: true,
  resources: [
    {
      resourceType: "package",
      displayName: "Package",
      description: "Package in a registry (the registries toolset calls it an artifact).",
      toolset: "registries-v3",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["package_id"],
      compactItem: compactPackageV3,
      listFilterFields: [
        { name: "search_term", description: "Filter packages by name or keyword" },
        { name: "registry_ids", description: "Comma-separated registry IDs to filter within" },
        { name: "package_types", description: V3_PACKAGE_TYPES_DESC, enum: V3_PACKAGE_TYPES },
        {
          name: "package_kind",
          description: "Package kind (huggingface model/dataset, terraform module/provider)",
          enum: V3_PACKAGE_KINDS,
        },
        {
          name: "deleted",
          description: "Include soft-deleted packages",
          enum: ["exclude", "include", "only"],
        },
        { name: "metadata", description: "Filter by metadata using key:value format" },
        {
          name: "include_meta",
          description: "Include list-envelope counts (`activeCount`/`deletedCount`) in the response",
          type: "boolean",
        },
        { name: "sort", description: V3_SORT_DESC },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/packages",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            registry_ids: "registry_ids",
            package_types: "package_types",
            package_kind: "package_kind",
            deleted: "deleted",
            metadata: "metadata",
            include_meta: "include_meta",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List packages",
        },
      },
      executeActions: {
        stats: {
          method: "POST",
          path: "/har/api/v3/packages/stats",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: buildIdListBody({ singleKey: "package_id", listKey: "package_ids", bodyKey: "packageIds", max: V3_STATS_MAX_IDS }),
          responseExtractor: harV3ListExtract,
          actionDescription:
            `Download count, size and version count for one package (resource_id) or up to ${V3_STATS_MAX_IDS} (params.package_ids, comma-separated UUIDs from list).`,
          bodySchema: statsBodySchema("package_ids", "packageIds", true),
        },
        rebuild_index: {
          method: "POST",
          path: "/har/api/v3/packages/rebuild-index",
          // RebuildPackageIndexV3 takes only account_identifier.
          scope: "account",
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          userFixableStatuses: [405],
          bodyBuilder: (input) => ({ packageId: requireIdParam(input, "package_id", "the package UUID (resource_id)") }),
          responseExtractor: harV3Queued("The package index rebuild"),
          confirmNote: (input) => `Rebuilds the index of package ${String(input.package_id)} in the background.`,
          actionDescription:
            "Queue a rebuild of one package's index (resource_id = package UUID). Only RUBY packages keep one; others " +
            "return 405. Returns no job id to poll.",
          bodySchema: {
            description: "Built from resource_id; you do not need to send a body.",
            fields: [{ name: "packageId", type: "string", required: true, description: "Package UUID" }],
          },
        },
      },
    },
    {
      resourceType: "package_version",
      displayName: "Package Version",
      description: "Version of a package.",
      toolset: "registries-v3",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["version_id"],
      compactItem: compactVersionV3,
      listFilterFields: [
        { name: "search_term", description: "Filter versions by name or keyword" },
        { name: "registry_ids", description: "Comma-separated registry IDs" },
        { name: "package_ids", description: "Comma-separated package IDs" },
        { name: "package_types", description: V3_PACKAGE_TYPES_DESC, enum: V3_PACKAGE_TYPES },
        { name: "deleted", description: "Include soft-deleted versions", enum: ["exclude", "include", "only"] },
        { name: "metadata", description: "Filter by metadata using key:value format" },
        { name: "uploaded_by", description: "Filter by uploader user ID" },
        {
          name: "include_meta",
          description: "Include list-envelope counts (`activeCount`/`deletedCount`) in the response",
          type: "boolean",
        },
        { name: "sort", description: V3_SORT_DESC },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/versions",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            registry_ids: "registry_ids",
            package_ids: "package_ids",
            package_types: "package_types",
            deleted: "deleted",
            metadata: "metadata",
            uploaded_by: "uploaded_by",
            include_meta: "include_meta",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List versions",
        },
      },
      executeActions: {
        stats: {
          method: "POST",
          path: "/har/api/v3/versions/stats",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: buildIdListBody({ singleKey: "version_id", listKey: "version_ids", bodyKey: "versionIds", max: V3_STATS_MAX_IDS }),
          responseExtractor: harV3ListExtract,
          actionDescription:
            `Download count, size and scan status for one version (resource_id) or up to ${V3_STATS_MAX_IDS} (params.version_ids, comma-separated UUIDs from list).`,
          bodySchema: statsBodySchema("version_ids", "versionIds", true),
        },
        copy: {
          method: "POST",
          path: "/har/api/v3/copy",
          // CopyResourcesV3 takes only account_identifier; source and target registries may be in any scope.
          scope: "account",
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          userFixableStatuses: [405, 409],
          bodyBuilder: (input) => ({
            source: { versionId: requireIdParam(input, "version_id", "the version UUID to copy (resource_id)") },
            target: {
              registryId: requireIdParam(input, "target_registry_uuid", "the target registry `uuid` from registry list/get"),
            },
          }),
          responseExtractor: passthrough,
          confirmNote: (input) =>
            `Copies version ${String(input.version_id)} into registry ${String(input.target_registry_uuid)}, under the ` +
            "same package name and version.",
          actionDescription:
            "Copy a version (resource_id) into another registry (params.target_registry_uuid: the `uuid` from registry " +
            "list/get) under the same package name and version. Needs download permission on the source registry and " +
            "upload on the target. Fails with 409 if the target already has that version; nothing is overwritten.",
          bodySchema: {
            description: "Built from resource_id and params.target_registry_uuid; you do not need to send a body.",
            fields: [
              { name: "source", type: "object", required: true, description: "{ versionId }: the version UUID to copy" },
              { name: "target", type: "object", required: true, description: "{ registryId }: the target registry UUID" },
            ],
          },
        },
        deployments: {
          method: "GET",
          path: "/har/api/v3/versions/{id}/deployments",
          pathParams: { version_id: "id" },
          // ListVersionDeploymentsV3 takes only account_identifier.
          scope: "account",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            env_type: "env_type",
            package_tag: "package_tag",
            search_term: "search_term",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          actionDescription:
            "Environments and services where this version (resource_id) is deployed, plus prodEnvCount/nonProdEnvCount. " +
            "Docker/Helm return nothing unless params.package_tag is set. Optional: env_type (PRODUCTION|PRE_PRODUCTION), search_term, sort, page, size.",
        },
        terraform_rollback: {
          method: "POST",
          path: "/har/api/v3/versions/{id}/terraform-backend/rollback",
          pathParams: { version_id: "id" },
          // RollbackTerraformBackendV3 takes only account_identifier.
          scope: "account",
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          // 423 means the workspace is locked; the backend's message says who holds the lock.
          userFixableStatuses: [423],
          responseExtractor: passthrough,
          confirmNote:
            "This state version becomes the workspace's current Terraform state, written as a new serial. " +
            "The next plan or apply runs against it.",
          actionDescription:
            "Terraform Backend state versions only: make this version (resource_id) the workspace's current state by " +
            "copying it forward as a new serial; earlier serials are kept. Fails with 423 while the workspace is locked.",
          bodySchema: { description: "No body. Pass resource_id = version_id of the state to restore.", fields: [] },
        },
      },
    },
    {
      resourceType: "package_file",
      displayName: "Package File",
      description:
        "Files stored in a registry, scoped by registry / package / version. Use get by file_id for checksums, size, contentType, and downloadUrl (file bytes are not returned).",
      toolset: "registries-v3",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["file_id"],
      compactItem: compactFileV3,
      listFilterFields: [
        { name: "search_term", description: "Filter files by name or keyword" },
        { name: "registry_id", description: "Registry ID to scope the file search" },
        { name: "package_id", description: "Package ID to scope the file search" },
        { name: "version_id", description: "Version ID to scope the file search" },
        { name: "sort", description: V3_SORT_DESC },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/files",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            registry_id: "registry_id",
            package_id: "package_id",
            version_id: "version_id",
            sort: "sort",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List files",
        },
        get: {
          method: "GET",
          path: "/har/api/v3/files/{id}",
          pathParams: { file_id: "id" },
          scope: "account",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataObjectUnwrap,
          description: "Get file details by UUID: checksums, size, contentType, and downloadUrl / downloadCmd.",
        },
      },
    },
    // Metadata (registry/package/version/file) is ACCOUNT-scoped in the spec:
    // every *MetadataV3 operation declares only AccountIdentifierV3, and the backend
    // finds the owning scope from the entity. Responses are `{ data: [{ id, key, type, value }] }`,
    // unwrapped to `{ items: [...] }`. Writes and their checks are in `./har-metadata-writes.js`.
    {
      resourceType: "registry_metadata",
      displayName: "Registry Metadata",
      description:
        "Metadata key-value pairs on a registry, manual (MANUAL) or system-generated (AUTO). " +
        "harness_create adds or overwrites keys, the replace action sets the full manual list, harness_delete removes one entry.",
      toolset: "registries-v3",
      scope: "account",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["registry_id"],
      operations: {
        get: {
          method: "GET",
          path: REGISTRY_METADATA.path,
          pathParams: { registry_id: "id" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataArrayUnwrap,
          description: "Get the metadata entries of a registry, with each entry id and type",
        },
        ...metadataWriteOperations(REGISTRY_METADATA),
      },
      executeActions: {
        replace: metadataReplaceAction(REGISTRY_METADATA),
      },
    },
    {
      resourceType: "package_metadata",
      displayName: "Package Metadata",
      description:
        "Metadata key-value pairs on a package, manual (MANUAL) or system-generated (AUTO). " +
        "harness_create adds or overwrites keys, the replace action sets the full manual list, harness_delete removes one entry.",
      toolset: "registries-v3",
      scope: "account",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["package_id"],
      operations: {
        get: {
          method: "GET",
          path: PACKAGE_METADATA.path,
          pathParams: { package_id: "id" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataArrayUnwrap,
          description: "Get the metadata entries of a package, with each entry id and type",
        },
        ...metadataWriteOperations(PACKAGE_METADATA),
      },
      executeActions: {
        replace: metadataReplaceAction(PACKAGE_METADATA),
      },
    },
    {
      resourceType: "version_metadata",
      displayName: "Version Metadata",
      description:
        "Metadata key-value pairs on a version, manual (MANUAL) or system-generated (AUTO). " +
        "harness_create adds or overwrites keys, the replace action sets the full manual list, harness_delete removes one entry.",
      toolset: "registries-v3",
      scope: "account",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["version_id"],
      operations: {
        get: {
          method: "GET",
          path: VERSION_METADATA.path,
          pathParams: { version_id: "id" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataArrayUnwrap,
          description: "Get the metadata entries of a version, with each entry id and type",
        },
        ...metadataWriteOperations(VERSION_METADATA),
      },
      executeActions: {
        replace: metadataReplaceAction(VERSION_METADATA),
      },
    },
    {
      resourceType: "file_metadata",
      displayName: "File Metadata",
      description:
        "Metadata key-value pairs on a file, manual (MANUAL) or system-generated (AUTO). " +
        "harness_create adds or overwrites keys, the replace action sets the full manual list, harness_delete removes one entry.",
      toolset: "registries-v3",
      scope: "account",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: ["file_id"],
      operations: {
        get: {
          method: "GET",
          path: FILE_METADATA.path,
          pathParams: { file_id: "id" },
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataArrayUnwrap,
          description: "Get the metadata entries of a file, with each entry id and type",
        },
        ...metadataWriteOperations(FILE_METADATA),
      },
      executeActions: {
        replace: metadataReplaceAction(FILE_METADATA),
      },
    },
    {
      resourceType: "metadata_key",
      displayName: "Metadata Key",
      description: "Discover metadata keys defined in the account/org/project scope.",
      toolset: "registries-v3",
      scope: "project",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: [],
      listFilterFields: [
        { name: "search_term", description: "Filter keys by substring" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/metadata/keys",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "search_term",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List metadata keys",
        },
      },
    },
    {
      resourceType: "metadata_value",
      displayName: "Metadata Value",
      description: "Discover the values a metadata key has taken across the scope.",
      toolset: "registries-v3",
      scope: "project",
      scopeParams: V3_SCOPE_PARAMS,
      identifierFields: [],
      listFilterFields: [
        { name: "key", description: "Metadata key whose values to enumerate (required)", required: true },
        { name: "search_term", description: "Filter values by substring" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/har/api/v3/metadata/values",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            key: "key",
            search_term: "search_term",
            page: "page",
            size: "size",
          },
          responseExtractor: harV3ListExtract,
          description: "List possible values for a metadata key",
        },
      },
    },
    {
      resourceType: "conan_revision",
      displayName: "Conan Revision",
      description:
        "Conan drill-down under a CONAN version. version_id alone lists recipe revisions (RREV); add recipe_revision_id to list packages (PKGID); add conan_package_id to list package revisions (PREV). get returns the deepest level given; resource_id fills recipe_revision_id, deeper ids go in params. conan_package_id is the Conan PKGID, not a package UUID.",
      toolset: "registries-v3",
      scope: "account",
      scopeParams: V3_SCOPE_PARAMS,
      // harness_get maps resource_id to the last identifier field, so stop at the
      // recipe revision; conan_package_id / package_revision_id are passed as params.
      identifierFields: ["version_id", "recipe_revision_id"],
      listFilterFields: [
        { name: "version_id", description: "Version UUID of a CONAN package version (required)", required: true },
        { name: "recipe_revision_id", description: "Recipe revision (RREV); lists its packages" },
        { name: "conan_package_id", description: "Conan package ID (PKGID); lists its package revisions. Requires recipe_revision_id" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "",
          pathBuilder: conanRevisionPath("list"),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { page: "page", size: "size" },
          skipCompact: true,
          responseExtractor: harV3ListExtract,
          description: "List Conan recipe revisions, packages or package revisions",
        },
        get: {
          method: "GET",
          path: "",
          pathBuilder: conanRevisionPath("get"),
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: harV3DataObjectUnwrap,
          description:
            "Get a Conan recipe revision, package or package revision. Requires version_id and recipe_revision_id; add conan_package_id for a package, and package_revision_id as well for a package revision.",
          paramsSchema: {
            fields: [
              { name: "version_id", required: true, description: "Version UUID of a CONAN package version" },
              { name: "recipe_revision_id", required: true, description: "Recipe revision (RREV); resource_id fills it when omitted" },
              { name: "conan_package_id", required: false, description: "Conan package ID (PKGID) to get a package. Requires recipe_revision_id" },
              { name: "package_revision_id", required: false, description: "Package revision (PREV) to get one. Requires conan_package_id" },
            ],
          },
        },
      },
    },
  ],
};
