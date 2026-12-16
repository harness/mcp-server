import type { ToolsetDefinition, BodySchema } from "../types.js";
import { v1ListExtract, passthrough, governanceEvaluationListExtract } from "../extractors.js";

// ---------------------------------------------------------------------------
// Body schemas (for harness_describe output)
// ---------------------------------------------------------------------------

const REGO_VERSION_DESCRIPTION =
  "Rego language version, 'v0' or 'v1'. Write v1 syntax with `import rego.v1` and send 'v1'. "
  + "If the API says v1 is not enabled for the account, resend the same body with rego_version omitted: the v0 parser accepts `import rego.v1`, so it evaluates the same. "
  + "Omitting is not the same as sending 'v0': an explicit 'v0' together with `import rego.v1` is rejected. "
  + "Omitted on create stores v0; omitted on update keeps the stored version, but the API does not check the new source against it. "
  + "When editing a v1 policy with a raw body, always send rego_version 'v1' so v0-style code is rejected; harness_update patches do this automatically.";

const policyCreateSchema: BodySchema = {
  description: "OPA policy definition",
  fields: [
    { name: "identifier", type: "string", required: true, description: "Unique identifier for the policy" },
    { name: "name", type: "string", required: true, description: "Display name" },
    { name: "rego", type: "string", required: true, description: "Rego policy source code" },
    { name: "git_connector_ref", type: "string", required: false, description: "Git connector reference for remote policy storage" },
    { name: "git_path", type: "string", required: false, description: "Path within the git repo" },
    { name: "git_repo", type: "string", required: false, description: "Git repository name" },
    { name: "rego_version", type: "string", required: false, description: REGO_VERSION_DESCRIPTION, enum: ["v0", "v1"] },
  ],
};

const policyUpdateSchema: BodySchema = {
  description: "OPA policy update",
  fields: [
    { name: "name", type: "string", required: false, description: "Updated display name" },
    { name: "rego", type: "string", required: false, description: "Updated Rego policy source code" },
    { name: "rego_version", type: "string", required: false, description: REGO_VERSION_DESCRIPTION, enum: ["v0", "v1"] },
  ],
};

const policyDryRunSchema: BodySchema = {
  description: "Rego to evaluate against recent real evaluation inputs for an entity type. Nothing is saved.",
  fields: [
    { name: "rego", type: "string", required: true, description: "Rego source to evaluate" },
    { name: "type", type: "string", required: true, description: "Entity type whose recent evaluation inputs are used. Same values as policy_set type, e.g. pipeline, featureFlag, upstreamProxy" },
    { name: "identifier", type: "string", required: false, description: "Identifier of an existing policy being edited (also set by resource_id). Checks it exists and you have EDIT permission, otherwise CREATE permission is checked. When rego_version is omitted, the stored version is used" },
    { name: "entityOrgIdentifier", type: "string", required: false, description: "Only use inputs from entities in this org" },
    { name: "entityProjectIdentifier", type: "string", required: false, description: "Only use inputs from entities in this project" },
    { name: "action", type: "string", required: false, description: "Policy set action the inputs were evaluated for, e.g. onrun, onsave" },
    { name: "rego_version", type: "string", required: false, description: "Version to parse the supplied rego with, 'v0' or 'v1'. Send 'v1' for v1 code with `import rego.v1`. If v1 is not enabled for the account, resend with rego_version omitted (the v0 parser accepts `import rego.v1`). Omitted means the stored version when identifier is set, otherwise v0", enum: ["v0", "v1"] },
  ],
};

// Mirrors ValidPolicySetTypeActions in policy-mgmt (internal/enum/common.go); the API rejects any other type/action pair.
export const POLICY_SET_TYPE_ACTIONS: Record<string, string[]> = {
  pipeline: ["onrun", "onsave", "onstepstart"],
  flag: ["onsave"],
  connector: ["onsave"],
  secret: ["onsave"],
  custom: ["onstep"],
  template: ["onsave"],
  workspace: ["onsave"],
  terraformPlan: ["afterTerraformPlan"],
  terraformPlanCost: ["afterTerraformPlan"],
  terraformState: ["afterTerraformPlan", "afterTerraformApply"],
  sbom: ["onstep"],
  securityTests: ["onstep"],
  serviceAccount: ["onsave"],
  apiKey: ["onsave"],
  token: ["onsave"],
  repository: ["onsave"],
  service: ["onsave", "onrun"],
  environment: ["onsave", "onrun"],
  infrastructure: ["onsave", "onrun"],
  override: ["onsave"],
  variable: ["onsave"],
  registry: ["onsave"],
  featureFlag: ["onsave"],
  featureFlagDefinition: ["onsave"],
  fmeEnvironment: ["onsave"],
  fmeSegment: ["onsave"],
  fmeSegmentDefinition: ["onsave"],
  upstreamProxy: ["onEvaluation"],
  gitopsApplication: ["onsave", "onsync"],
  experiment: ["onsave"],
  idpEntity: ["onsave"],
  aiAgent: ["onsave"],
  awsCdkSynth: ["afterAWSCDKSynth"],
  ansiblePlaybook: ["onsave"],
  ansibleInventory: ["onsave"],
  attestation: ["onstep"],
  userGroup: ["onsave"],
  user: ["onsave"],
  release: ["onrun"],
  releaseGroup: ["onsave"],
  process: ["onsave", "onrun"],
  activity: ["onsave"],
  serviceMapping: ["onsave"],
  arVersion: ["onupload"],
  metric: ["onsave"],
};

const POLICY_SET_TYPES = Object.keys(POLICY_SET_TYPE_ACTIONS);
const POLICY_SET_ACTIONS = [...new Set(Object.values(POLICY_SET_TYPE_ACTIONS).flat())];
const POLICY_SET_TYPE_ACTION_TEXT = Object.entries(POLICY_SET_TYPE_ACTIONS)
  .map(([type, actions]) => `${type}: ${actions.join("|")}`)
  .join("; ");

const POLICY_SET_TYPE_DESCRIPTION =
  "Entity type the set applies to. Valid types and their allowed actions: " + POLICY_SET_TYPE_ACTION_TEXT + ". "
  + "UI names: Dependency Firewall / Upstream Firewall = upstreamProxy; FME feature flag = featureFlag (legacy FF = flag); "
  + "Artifact Registry version = arVersion; DB DevOps = custom. "
  + "For SBOM/SSCA enforcement use 'sbom' (the policies inside this set use 'sbom_enforcement').";
const POLICY_SET_ACTION_DESCRIPTION =
  "Enforcement action. Must be one of the actions allowed for the set's type (see the type field), e.g. upstreamProxy only accepts onEvaluation.";

const policySetCreateSchema: BodySchema = {
  description: "OPA policy set definition",
  fields: [
    { name: "identifier", type: "string", required: true, description: "Unique identifier for the policy set" },
    { name: "name", type: "string", required: true, description: "Display name" },
    { name: "action", type: "string", required: true, description: POLICY_SET_ACTION_DESCRIPTION, enum: POLICY_SET_ACTIONS },
    { name: "type", type: "string", required: true, description: POLICY_SET_TYPE_DESCRIPTION, enum: POLICY_SET_TYPES },
    { name: "enabled", type: "boolean", required: true, description: "Whether the policy set is enabled" },
    { name: "description", type: "string", required: false, description: "Description of the policy set" },
    { name: "policies", type: "array", required: false, description: "Policies to include: [{ identifier, severity }]", itemType: "{ identifier: string, severity: 'warning' | 'error' }" },
    { name: "yaml_version", type: "string", required: false, description: "YAML version for the policy set" },
  ],
};

const policySetUpdateSchema: BodySchema = {
  description: "OPA policy set update",
  fields: [
    { name: "name", type: "string", required: false, description: "Updated display name" },
    { name: "action", type: "string", required: false, description: POLICY_SET_ACTION_DESCRIPTION, enum: POLICY_SET_ACTIONS },
    { name: "type", type: "string", required: false, description: POLICY_SET_TYPE_DESCRIPTION, enum: POLICY_SET_TYPES },
    { name: "enabled", type: "boolean", required: false, description: "Enable or disable the policy set" },
    { name: "description", type: "string", required: false, description: "Updated description" },
    { name: "policies", type: "array", required: false, description: "Updated policies: [{ identifier, severity }]", itemType: "{ identifier: string, severity: 'warning' | 'error' }" },
    { name: "resource_groups", type: "array", required: false, description: "Resource group selectors", itemType: "object" },
    { name: "entity_selector", type: "array", required: false, description: "Entity selectors for scoping", itemType: "object" },
  ],
};

/** Builds the dry-run body from `body`, taking `identifier` from resource_id when not set. */
function policyDryRunBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body && typeof input.body === "object" && !Array.isArray(input.body)
    ? { ...(input.body as Record<string, unknown>) }
    : {};
  if (body.identifier === undefined && typeof input.policy_id === "string" && input.policy_id !== "") {
    body.identifier = input.policy_id;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Toolset definition
// ---------------------------------------------------------------------------

export const governanceToolset: ToolsetDefinition = {
  name: "governance",
  displayName: "Governance",
  description: "OPA policy management — policies, policy sets, and policy evaluation results",
  resources: [
    // ----- Policy -----
    {
      resourceType: "policy",
      displayName: "OPA Policy",
      description: "OPA Rego policy for Harness governance. Supports full CRUD. "
        + "Use resource_scope='account'|'org'|'project' to target account-, org-, or project-level policies. Default is project. "
        + "Use this for SCS/SBOM enforcement — create deny-list or allow-list policies that control which components are permitted in your supply chain. "
        + "Policies are written in Rego and evaluated against SBOM components during enforcement. "
        + "To list SBOM/SSCA-enforcement policies specifically, pass filter type='sbom_enforcement' "
        + "(note: individual policies use 'sbom_enforcement' while the policy sets that contain them use type='sbom' — "
        + "see the policy_set resource for details on this asymmetry).",
      searchAliases: ["opa policy", "rego policy", "deny list", "allow list", "sbom policy", "governance policy", "supply chain policy"],
      relatedResources: [
        { resourceType: "policy_set", relationship: "parent", description: "Group policies into policy sets with enforcement actions" },
        { resourceType: "policy_evaluation", relationship: "child", description: "View evaluation results for this policy" },
        { resourceType: "scs_compliance_result", relationship: "sibling", description: "SCS compliance results showing policy enforcement outcomes on artifacts" },
      ],
      toolset: "governance",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      identifierFields: ["policy_id"],
      codeSpec: {
        format: "rego",
        sourcePaths: ["rego"],
        // Only a stored v1 is carried: the API validates an update that omits rego_version as v0,
        // and rejects an explicit v0 next to `import rego.v1`.
        writeShape: { field: "rego", carryFields: ["name"], carryFieldsWhen: { rego_version: ["v1"] } },
      },
      deepLinkTemplate: "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/governance/policies/edit/{identifier}",
      listFilterFields: [
        { name: "search_term", description: "Filter policies by name or keyword" },
        { name: "type", description: "Filter by policy entity type. For SBOM/SSCA enforcement use 'sbom_enforcement'. Unknown values return an empty list rather than an error.", enum: ["sbom_enforcement", "pipeline", "connector", "service", "environment", "secret", "template", "infrastructure"] },
        { name: "sort", description: "Sort field" },
        { name: "identifier_filter", description: "Filter by policy identifier" },
        { name: "exclude_rego", description: "Exclude rego source from list response", type: "boolean" },
        { name: "include_policy_set_count", description: "Include count of policy sets referencing each policy", type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/pm/api/v1/policies",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "searchTerm",
            page: "page",
            size: "per_page",
            sort: "sort",
            type: "type",
            identifier_filter: "identifierFilter",
            exclude_rego: "excludeRegoFromResponse",
            include_policy_set_count: "includePolicySetCount",
          },
          responseExtractor: v1ListExtract(),
          description: "List OPA policies",
        },
        get: {
          method: "GET",
          path: "/pm/api/v1/policies/{identifier}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { policy_id: "identifier" },
          responseExtractor: passthrough,
          description: "Get an OPA policy by identifier, including its Rego source and rego_version ('v0' or 'v1')",
        },
        create: {
          method: "POST",
          path: "/pm/api/v1/policies",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          description: "Create a new OPA policy",
          bodySchema: policyCreateSchema,
        },
        update: {
          method: "PATCH",
          path: "/pm/api/v1/policies/{identifier}",
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { policy_id: "identifier" },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          description: "Update an existing OPA policy",
          bodySchema: policyUpdateSchema,
        },
        delete: {
          method: "DELETE",
          path: "/pm/api/v1/policies/{identifier}",
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { policy_id: "identifier" },
          responseExtractor: passthrough,
          description: "Delete an OPA policy",
        },
      },
      executeActions: {
        dry_run: {
          method: "POST",
          path: "/pm/api/v1/policies/dry-run",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          // Scope is carried by the query params; the dry-run body has its own entity* fields.
          skipScopeBodyInjection: true,
          skipDeepLink: true,
          bodyBuilder: policyDryRunBody,
          bodySchema: policyDryRunSchema,
          responseExtractor: passthrough,
          actionDescription: "Evaluate Rego against recent real evaluation inputs for an entity type without saving anything. "
            + "Call: harness_execute(resource_type='policy', action='dry_run', body={ rego, type, ... }); pass resource_id to test an edit of an existing policy. "
            + "Returns { summary: { total, passed, failed, errors }, results: [{ entity, status: 'pass'|'fail'|'error', deny_messages, error, source, source_evaluation_id }] }. "
            + "Read-only from the platform's view, so it needs no confirmation and is allowed when HARNESS_READ_ONLY=true.",
        },
      },
    },

    // ----- Policy Set -----
    {
      resourceType: "policy_set",
      displayName: "OPA Policy Set",
      description: "Policy set grouping OPA policies with an enforcement action and an entity type. Supports full CRUD. "
        + "Use resource_scope='account'|'org'|'project' to target account-, org-, or project-level policy sets. Default is project. "
        + "For SCS/SBOM enforcement, use filter type='sbom' to list the policy sets that apply deny-list or allow-list rules during artifact scans — "
        + "the SBOM enforcement step (e.g. action='onstep') binds these sets to the artifact pipeline. "
        + "IMPORTANT TYPE ASYMMETRY: policy sets use type='sbom', while the individual policies they contain use type='sbom_enforcement'. "
        + "Do NOT pass type='sbom_enforcement' or type='ssca_enforcement' when listing policy sets — both return an empty result even when "
        + "SBOM policy sets exist in the project. Other types (e.g. Dependency Firewall = upstreamProxy): see the create 'type' field. "
        + "Policy sets control when and how policies are evaluated (on pipeline run, on save, on step, etc.).",
      searchAliases: ["policy set", "enforcement rules", "sbom enforcement", "supply chain enforcement", "governance rules"],
      relatedResources: [
        { resourceType: "policy", relationship: "child", description: "Individual policies contained in this set (use type='sbom_enforcement' to list SBOM policies)" },
        { resourceType: "policy_evaluation", relationship: "child", description: "Evaluation results for this policy set" },
        { resourceType: "scs_compliance_result", relationship: "sibling", description: "SCS compliance results showing enforcement outcomes" },
        { resourceType: "scs_bom_violation", relationship: "sibling", description: "BOM enforcement violations — each violation references the policy set identifier that fired it" },
      ],
      toolset: "governance",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      identifierFields: ["policy_set_id"],
      codeSpec: {
        format: "json",
        writeShape: "root_object",
        collections: [
          {
            segment: "policy",
            path: "policies",
            keyFields: ["identifier"],
            typeField: "severity",
          },
        ],
      },
      deepLinkTemplate: "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/governance/policy-sets/{identifier}",
      listFilterFields: [
        { name: "search_term", description: "Filter policy sets by name or keyword" },
        { name: "type", description: "Filter by policy-set entity type. For SBOM/SSCA enforcement use 'sbom' (NOT 'sbom_enforcement' or 'ssca_enforcement' — those are valid only for the policy resource and return empty on policy sets).", enum: POLICY_SET_TYPES },
        { name: "action", description: "Filter by enforcement action. SBOM enforcement uses 'onstep'; upstreamProxy uses 'onEvaluation'. See policy_set create 'type' for which actions each type allows.", enum: POLICY_SET_ACTIONS },
        { name: "sort", description: "Sort field" },
        { name: "identifier_filter", description: "Filter by policy set identifier" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/pm/api/v1/policysets",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            search_term: "searchTerm",
            page: "page",
            size: "per_page",
            sort: "sort",
            type: "type",
            action: "action",
            identifier_filter: "identifierFilter",
          },
          responseExtractor: v1ListExtract(),
          description: "List OPA policy sets",
        },
        get: {
          method: "GET",
          path: "/pm/api/v1/policysets/{identifier}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { policy_set_id: "identifier" },
          responseExtractor: passthrough,
          description: "Get an OPA policy set by identifier",
        },
        create: {
          method: "POST",
          path: "/pm/api/v1/policysets",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          description: "Create a new OPA policy set",
          bodySchema: policySetCreateSchema,
        },
        update: {
          method: "PATCH",
          path: "/pm/api/v1/policysets/{identifier}",
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { policy_set_id: "identifier" },
          bodyBuilder: (input) => input.body,
          responseExtractor: passthrough,
          description: "Update an existing OPA policy set",
          bodySchema: policySetUpdateSchema,
        },
        delete: {
          method: "DELETE",
          path: "/pm/api/v1/policysets/{identifier}",
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { policy_set_id: "identifier" },
          responseExtractor: passthrough,
          description: "Delete an OPA policy set",
        },
      },
    },

    // ----- Policy Evaluation -----
    {
      resourceType: "policy_evaluation",
      displayName: "Policy Evaluation",
      description: "OPA policy evaluation result. Read-only — list and get evaluation outcomes.",
      toolset: "governance",
      scope: "project",
      identifierFields: ["evaluation_id"],
      deepLinkTemplate: "/ng/account/{accountId}/all/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/governance/evaluation/{id}",
      listFilterFields: [
        { name: "entity", description: "Filter by entity identifier" },
        { name: "type", description: "Filter by entity type. Matches the evaluated policy_set's type — for SBOM/SSCA enforcement use 'sbom' (NOT 'sbom_enforcement'; that is the policy-level type, not the evaluation-level type). For STO scan-step enforcement use 'securityTests'.", enum: POLICY_SET_TYPES },
        { name: "action", description: "Filter by enforcement action. SBOM enforcement and STO scan-step (Semgrep/Trivy etc. with enforce.policySets) both use 'onstep'. Pipeline governance uses 'onrun'.", enum: POLICY_SET_ACTIONS },
        { name: "status", description: "Filter by evaluation status. Pass 'error' to find failing evaluations." },
        { name: "execution_id", description: "Filter by pipeline plan execution ID (e.g. 'drWLj24BRQCHZYeIuaquEQ'). Returns the OPA evaluation(s) that ran for that execution, including STO onstep enforcement evaluations." },
        { name: "created_date_from", description: "Filter evaluations created after this epoch-millis timestamp. ⚠️ IMPORTANT: when omitted, the upstream policy-mgmt API silently defaults to 'past 7 days', which hides older executions. This resource overrides that default to 0 (no lower bound) so execution_id lookups work for arbitrarily old runs. Pass an explicit value only if you want to narrow the window." },
        { name: "created_date_to", description: "Filter evaluations created before this epoch-millis timestamp" },
        { name: "include_child_scopes", description: "Include evaluations from child scopes", type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/pm/api/v1/evaluations",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            size: "per_page",
            entity: "entity",
            type: "type",
            action: "action",
            status: "status",
            execution_id: "execution_id",
            created_date_from: "created_date_from",
            created_date_to: "created_date_to",
            include_child_scopes: "includeChildScopes",
          },
          // Defeat policy-mgmt's silent 7-day default window. Without this, listing by
          // execution_id silently returns 0 items for executions older than 7 days
          // (see policy-mgmt internal/handlers/evaluations/list.go:44-48). Callers can
          // still override by passing their own created_date_from.
          defaultQueryParams: {
            created_date_from: "0",
          },
          responseExtractor: governanceEvaluationListExtract,
          description: "List OPA policy evaluation results. Covers BOTH pipeline-governance onrun evaluations AND STO scan-step onstep enforcement evaluations (type=securityTests). Filter by execution_id to find evaluations for a specific pipeline run.",
        },
        get: {
          method: "GET",
          path: "/pm/api/v1/evaluations/{id}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { evaluation_id: "id" },
          responseExtractor: passthrough,
          description: "Get a specific policy evaluation result by ID",
        },
      },
    },
  ],
};
