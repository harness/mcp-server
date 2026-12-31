import { encodePathSegment } from "../utils/path.js";
import { randomUUID } from "node:crypto";
import { type Config, resolveProductBaseUrl } from "../config.js";
import type { HarnessClient } from "../client/harness-client.js";
import { currentHarnessRequestCredentials } from "../client/request-credentials.js";
import { HarnessApiError } from "../utils/errors.js";
import type { ResourceDefinition, ToolsetDefinition, ToolsetName, OperationName, EndpointSpec, FilterFieldSpec, ResourceScope } from "./types.js";
import type { AuditManager } from "../audit/manager.js";
import type { AuditContext, AuditEvent, AuditOutcome } from "../audit/types.js";
import { createLogger } from "../utils/logger.js";
import { buildDeepLink, appendStoreType, appendAgentTypeQuery, LIST_ARRAY_KEYS } from "../utils/deep-links.js";
import { resolveOperationRisk } from "./types.js";
import { applyHeaderPagination } from "./pagination.js";
import { isFormDataBody, isRecord } from "../utils/type-guards.js";
import { canonicalizeListFilterEnums } from "./enum-utils.js";
import { assertListScopeResolved } from "./list-filter-utils.js";
import { normalizeScopeValue, resolveScopeValue } from "./scope-utils.js";

// Import all toolsets
import { pipelinesToolset } from "./toolsets/pipelines.js";
import { agentsToolset } from "./toolsets/agents.js";
import { servicesToolset } from "./toolsets/services.js";
import { environmentsToolset } from "./toolsets/environments.js";
import { connectorsToolset } from "./toolsets/connectors.js";
import { infrastructureToolset } from "./toolsets/infrastructure.js";
import { secretsToolset } from "./toolsets/secrets.js";
import { logsToolset } from "./toolsets/logs.js";
import { auditToolset } from "./toolsets/audit.js";
import { delegatesToolset } from "./toolsets/delegates.js";
import { repositoriesToolset } from "./toolsets/repositories.js";
import { registriesToolset } from "./toolsets/registries.js";
import { registriesV3Toolset } from "./toolsets/registries-v3.js";
import { registriesFirewallToolset } from "./toolsets/registries-firewall.js";
import { registriesLifecycleToolset } from "./toolsets/registries-lifecycle.js";
import { templatesToolset } from "./toolsets/templates.js";
import { dashboardsToolset } from "./toolsets/dashboards.js";
import { idpToolset } from "./toolsets/idp.js";
import { pullRequestsToolset } from "./toolsets/pull-requests.js";
import { featureFlagsToolset } from "./toolsets/feature-flags.js";
import { gitopsToolset } from "./toolsets/gitops.js";
import { chaosToolset } from "./toolsets/chaos.js";
import { ccmToolset } from "./toolsets/ccm.js";
import { seiToolset } from "./toolsets/sei.js";
import { scsToolset } from "./toolsets/scs.js";
import { evidenceVaultToolset } from "./toolsets/evidence-vault.js";
import { stoToolset } from "./toolsets/sto.js";
import { dbopsToolset } from "./toolsets/dbops.js";
import { autonomousWorkToolset } from "./toolsets/autonomous_work.js";
import { accessControlToolset } from "./toolsets/access-control.js";
import { settingsToolset } from "./toolsets/settings.js";
import { platformToolset } from "./toolsets/platform.js";
import { fileStoreToolset } from "./toolsets/file-store.js";

import { governanceToolset } from "./toolsets/governance.js";
import { freezeToolset } from "./toolsets/freeze.js";
import { overridesToolset } from "./toolsets/overrides.js";
import { aiEvalsToolset } from "./toolsets/ai-evals.js";
import { observabilityEvaluationsToolset } from "./toolsets/observability-evaluations.js";
import { iacmToolset } from "./toolsets/iacm.js";
import { knowledgeGraphToolset } from "./toolsets/knowledge-graph.js";
import { unifiedSearchToolset } from "./toolsets/unified-search.js";
import { aicrToolset } from "./toolsets/aicr.js";
import { semanticLayerToolset } from "./toolsets/semantic-layer.js";
import { ansibleToolset } from "./toolsets/ansible.js";
import { incidentsToolset } from "./toolsets/incidents.js";
import { investigationsToolset } from "./toolsets/investigations.js";
import { alertsToolset } from "./toolsets/alerts.js";
import { deploysToolset } from "./toolsets/deploys.js";
import { timelinesToolset } from "./toolsets/timelines.js";
import { runbooksToolset } from "./toolsets/runbooks.js";
import { releaseManagementToolset } from "./toolsets/release-management.js";
import { vibeToolset } from "./toolsets/vibe.js";
import { appsecToolset } from "./toolsets/appsec.js";
import { tiToolset } from "./toolsets/ti.js";

const log = createLogger("registry");

/** Keys under which different Harness APIs return list arrays. */
const RESOURCE_SCOPES: readonly ResourceScope[] = ["account", "org", "project"];

/**
 * Backward-compatible & `harness-nav-config.yaml` aliases for toolset names.
 * Maps nav aliases (`flags`, `infra-deploys`, `db-deploys`, `supply-chain`,
 * `security-tests`, `protection`, `costs`, `dev-insights`, `devx`, `resilience`,
 * `repos`, `code-reviews`, `builds`, `policies`, `access`, `kg`, `sre`,
 * `worker-agents`, `artifacts`, `evals`, `account`) to their canonical toolset.
 */
export const TOOLSET_ALIASES: Readonly<Record<string, string>> = {
  "agent-pipelines": "agents",
  builds: "pipelines",
  repos: "repositories",
  "code-reviews": "pull-requests",
  "infra-deploys": "iacm",
  "db-deploys": "dbops",
  artifacts: "registries",
  flags: "feature-flags",
  evals: "ai-evals",
  "security-tests": "sto",
  "supply-chain": "scs",
  protection: "appsec",
  "api-discovery": "appsec",
  "api-testing": "appsec",
  costs: "ccm",
  "dev-insights": "sei",
  devx: "idp",
  sre: "incidents",
  resilience: "chaos",
  "worker-agents": "autonomous_work",
  kg: "knowledge-graph",
  access: "access_control",
  account: "platform",
  policies: "governance",
};

/**
 * Nav aliases from `harness-nav-config.yaml` that expand to multiple underlying
 * toolsets when passed in `HARNESS_TOOLSETS` (e.g. `HARNESS_TOOLSETS=+artifacts`).
 */
export const TOOLSET_GROUP_ALIASES: Readonly<Record<string, readonly string[]>> = {
  artifacts: ["registries", "registries-v3", "registries-firewall", "registries-lifecycle"],
  evals: ["ai-evals", "observability-evaluations"],
  sre: ["incidents", "investigations", "alerts", "deploys", "runbooks", "timelines"],
  "worker-agents": ["autonomous_work", "agents"],
  kg: ["knowledge-graph", "semantic-layer"],
  access: ["access_control", "audit"],
  account: ["platform", "settings", "freeze", "overrides", "file_store"],
};

function isResourceScope(value: unknown): value is ResourceScope {
  return typeof value === "string" && RESOURCE_SCOPES.includes(value as ResourceScope);
}

function getSupportedScopes(def: ResourceDefinition): readonly ResourceScope[] {
  if (def.supportedScopes?.length) {
    return def.supportedScopes;
  }
  return [def.scope];
}

function getRequestedScope(def: ResourceDefinition, input: Record<string, unknown>): ResourceScope | undefined {
  const value = input.resource_scope;
  if (value === undefined || value === "") {
    return undefined;
  }
  if (!isResourceScope(value)) {
    throw new Error(`Invalid resource_scope "${String(value)}". Expected one of: ${RESOURCE_SCOPES.join(", ")}`);
  }
  const supported = getSupportedScopes(def);
  if (!supported.includes(value)) {
    throw new Error(
      `${def.resourceType} does not support ${value} scope. Supported scopes: ${supported.join(", ")}`,
    );
  }
  return value;
}

function shouldUseOrg(scope: ResourceScope): boolean {
  return scope === "org" || scope === "project";
}

function shouldUseProject(scope: ResourceScope): boolean {
  return scope === "project";
}

interface ExplicitScopeValues {
  orgId?: string;
  projectId?: string;
}

function resolveScopeString(value: unknown, fallback: string | undefined): string | undefined {
  return resolveScopeValue(value, fallback);
}

function getExplicitScopeValues(scope: ResourceScope, input: Record<string, unknown>, config: Config): ExplicitScopeValues {
  const orgId = resolveScopeString(input.org_id, config.HARNESS_ORG);
  const projectId = resolveScopeString(input.project_id, config.HARNESS_PROJECT);

  if (shouldUseOrg(scope) && !orgId) {
    throw new Error(`resource_scope "${scope}" requires org_id or HARNESS_ORG.`);
  }
  if (shouldUseProject(scope) && !projectId) {
    throw new Error(`resource_scope "${scope}" requires project_id or HARNESS_PROJECT.`);
  }

  return { orgId, projectId };
}

const ALL_TOOLSETS: ToolsetDefinition[] = [
  pipelinesToolset,
  agentsToolset,
  servicesToolset,
  environmentsToolset,
  connectorsToolset,
  infrastructureToolset,
  secretsToolset,
  logsToolset,
  auditToolset,
  delegatesToolset,
  repositoriesToolset,
  registriesToolset,
  registriesV3Toolset,
  registriesFirewallToolset,
  registriesLifecycleToolset,
  templatesToolset,
  dashboardsToolset,
  idpToolset,
  pullRequestsToolset,
  featureFlagsToolset,
  gitopsToolset,
  chaosToolset,
  ccmToolset,
  seiToolset,
  scsToolset,
  evidenceVaultToolset,
  stoToolset,
  dbopsToolset,
  autonomousWorkToolset,
  accessControlToolset,
  settingsToolset,
  platformToolset,
  fileStoreToolset,

  governanceToolset,
  freezeToolset,
  overridesToolset,
  aiEvalsToolset,
  observabilityEvaluationsToolset,
  iacmToolset,
  knowledgeGraphToolset,
  semanticLayerToolset,
  unifiedSearchToolset,
  aicrToolset,
  ansibleToolset,
  incidentsToolset,
  investigationsToolset,
  alertsToolset,
  deploysToolset,
  timelinesToolset,
  runbooksToolset,
  releaseManagementToolset,
  vibeToolset,
  appsecToolset,
  tiToolset,
];

/** All available toolset names â€” used by docs generation to discover opt-in toolsets. */
export const ALL_TOOLSET_NAMES: string[] = ALL_TOOLSETS.map((t) => t.name);

/**
 * Options for extending the Registry with additional toolsets.
 */
export interface RegistryOptions {
  additionalToolsets?: ToolsetDefinition[];
  /**
   * Optional callback that resolves the effective account ID for the current
   * request.  Used by multi-tenant deployments (internal HTTP mode) where the
   * account ID varies per request and is not known at startup.
   * When provided, `registry.getAccountId()` calls this first and falls back
   * to `config.HARNESS_ACCOUNT_ID` if it returns `undefined`.
   */
  accountIdResolver?: () => string | undefined;
  /** When provided, every dispatch emits an AuditEvent to all registered sinks. */
  auditManager?: AuditManager;
}

/**
 * The enabled registry â€” filtered by HARNESS_TOOLSETS config.
 */
/**
 * Deprecated legacy `resource_type` names that have been superseded by clean,
 * version-free domain names. Calling these still works transparently, emits a
 * one-time structured deprecation log to stderr, and is scheduled for removal
 * in v4.0.0.
 */
export const DEPRECATED_RESOURCE_TYPE_ALIASES: Readonly<Record<string, string>> = {
  package_v3: "package",
  version_v3: "package_version",
  file_v3: "package_file",
  registry_metadata_v3: "registry_metadata",
  package_metadata_v3: "package_metadata",
  version_metadata_v3: "version_metadata",
  file_metadata_v3: "file_metadata",
  metadata_key_v3: "metadata_key",
  metadata_value_v3: "metadata_value",
  artifact_scan_v3: "artifact_scan",
  bulk_scan_evaluation_v3: "bulk_scan_evaluation",
  firewall_exception_v3: "firewall_exception",
  firewall_exception_version_v3: "firewall_exception_version",
};

/**
 * Preferred prefix-free (`harness-nav-config.yaml`-aligned) names for legacy
 * module-prefixed resource types (`fme_*`, `iacm_*`, `scs_*`, `idp_*`, `sei_*`,
 * `appsec_*`, `chaos_*`). Both the prefix-free name and the legacy prefixed
 * name resolve to the same resource definition; the legacy prefixed names are
 * deprecated and scheduled to become aliases in v4.0.0.
 */
export const PREFERRED_RESOURCE_TYPE_NAMES: Readonly<Record<string, string>> = {
  // Feature Flags (`alias: flags`)
  fme_workspace: "flag_workspace",
  fme_environment: "flag_environment",
  fme_feature_flag: "feature_flag",
  fme_feature_flag_definition: "feature_flag_definition",
  fme_rollout_status: "rollout_status",
  fme_rule_based_segment: "rule_based_segment",
  fme_rule_based_segment_definition: "rule_based_segment_definition",
  fme_traffic_type: "traffic_type",
  fme_identity: "flag_identity",
  fme_standard_segment: "standard_segment",
  fme_segment: "segment",
  fme_segment_definition: "segment_definition",
  fme_metric: "flag_metric",
  fme_experiment: "flag_experiment",
  fme_experiment_settings: "flag_experiment_settings",
  fme_experiment_alerting: "flag_experiment_alerting",
  fme_experiment_result: "flag_experiment_result",
  fme_change_request: "flag_change_request",
  fme_event_type: "event_type",
  fme_impression: "flag_impression",
  fme_event: "flag_event",
  fme_segment_keys: "segment_keys",
  fme_sdk_api_key: "sdk_api_key",
  // Infrastructure (`alias: infra-deploys`)
  iacm_workspace: "workspace",
  iacm_variable_set: "variable_set",
  iacm_resource: "workspace_resource",
  iacm_module: "terraform_module",
  iacm_provider: "terraform_provider",
  iacm_workspace_costs: "workspace_costs",
  iacm_activity_resource_change: "workspace_resource_change",
  // Supply Chain (`alias: supply-chain`)
  scs_artifact_source: "artifact_source",
  scs_artifact_component: "artifact_component",
  scs_component_search: "component_search",
  scs_component_dependencies: "component_dependencies",
  scs_artifact_remediation: "artifact_remediation",
  scs_chain_of_custody: "chain_of_custody",
  scs_compliance_result: "compliance_result",
  scs_bom_violation: "bom_violation",
  scs_component_remediation: "component_remediation",
  scs_remediation_pr: "remediation_pr",
  scs_auto_pr_config: "auto_pr_config",
  scs_component_enrichment: "component_enrichment",
  scs_component_vulnerability: "component_vulnerability",
  scs_oss_risk_summary: "oss_risk_summary",
  scs_project_security_overview: "project_security_overview",
  scs_sbom_drift: "sbom_drift",
  scs_component_drift: "component_drift",
  scs_sbom: "sbom",
  // DevX Agent (`alias: devx`)
  idp_entity: "catalog_entity",
  idp_score: "catalog_score",
  idp_score_summary: "catalog_score_summary",
  idp_workflow: "workflow",
  idp_tech_doc: "tech_doc",
  // Engineering Insights (`alias: dev-insights`)
  sei_metric: "engineering_metric",
  sei_productivity_metric: "productivity_metric",
  sei_dora_metric: "dora_metric",
  sei_team: "engineering_team",
  sei_team_detail: "engineering_team_detail",
  sei_org_tree: "org_tree",
  sei_org_tree_detail: "org_tree_detail",
  sei_business_alignment: "business_alignment",
  sei_ai_usage: "ai_usage",
  sei_ai_adoption: "ai_adoption",
  sei_ai_impact: "ai_impact",
  sei_ai_raw_metric: "ai_raw_metric",
  // Runtime Protection & API Discovery (`alias: protection`)
  appsec_api: "discovered_api",
  appsec_api_spec: "api_spec",
  appsec_api_span: "api_span",
  appsec_entity: "protection_entity",
  appsec_vulnerability: "runtime_vulnerability",
  appsec_threat_activity: "threat_activity",
  appsec_security_event: "security_event",
  appsec_ast_scan: "api_security_scan",
  appsec_inventory_trend: "api_inventory_trend",
  appsec_datatype: "sensitive_datatype",
  // Resilience Agent (`alias: resilience`)
  chaos_experiment: "experiment",
  chaos_experiment_run: "experiment_run",
  chaos_probe: "probe",
  chaos_probe_in_run: "probe_in_run",
  chaos_experiment_template: "experiment_template",
  chaos_experiment_variable: "experiment_variable",
  chaos_component_variable: "component_variable",
  chaos_input_set: "experiment_input_set",
  chaos_infrastructure: "resilience_infrastructure",
  chaos_loadtest: "load_test",
  chaos_loadtest_run: "load_test_run",
  chaos_service: "resilience_service",
  chaos_k8s_infrastructure: "resilience_k8s_infrastructure",
  chaos_enabled_infrastructure: "resilience_enabled_infrastructure",
  chaos_hub: "resilience_hub",
  chaos_fault: "fault",
  chaos_fault_experiment_run: "fault_experiment_run",
  chaos_fault_template: "fault_template",
  chaos_probe_template: "probe_template",
  chaos_action_template: "resilience_action_template",
  chaos_action: "resilience_action",
  chaos_hub_fault: "hub_fault",
  chaos_environment: "resilience_environment",
  chaos_application_map: "application_map",
  chaos_guard_condition: "guard_condition",
  chaos_guard_rule: "guard_rule",
  chaos_recommendation: "resilience_recommendation",
  chaos_risk: "resilience_risk",
  chaos_dr_test: "dr_test",
  chaos_risk_rule: "risk_rule",
  chaos_risk_scan: "risk_scan",
  chaos_onboarding: "resilience_onboarding",
  chaos_pipeline_onboarding: "resilience_pipeline_onboarding",
  chaos_dashboard: "resilience_dashboard",
  chaos_image_registry: "resilience_image_registry",
};

/** Invert legacy â†’ preferred names without silently dropping a duplicate preferred name. */
export function invertResourceTypeAliases(
  preferredNames: Readonly<Record<string, string>>,
): Record<string, string> {
  const inverted: Record<string, string> = {};
  for (const [legacy, preferred] of Object.entries(preferredNames)) {
    const existing = inverted[preferred];
    if (existing && existing !== legacy) {
      throw new Error(`Resource alias "${preferred}" maps to both "${existing}" and "${legacy}".`);
    }
    inverted[preferred] = legacy;
  }
  return inverted;
}

/** Compose alias maps without allowing a later spread to redirect an existing alias silently. */
export function mergeResourceTypeAliases(
  sources: readonly (readonly [string, Readonly<Record<string, string>>])[],
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [sourceName, aliases] of sources) {
    for (const [alias, target] of Object.entries(aliases)) {
      const existing = merged[alias];
      if (existing && existing !== target) {
        throw new Error(
          `Resource alias "${alias}" from ${sourceName} targets "${target}", but it already targets "${existing}".`,
        );
      }
      merged[alias] = target;
    }
  }
  return merged;
}

/** Reverse map: clean `harness-nav-config.yaml` domain name â†’ registered resourceType. */
export const NAV_DOMAIN_RESOURCE_ALIASES: Readonly<Record<string, string>> = invertResourceTypeAliases(
  PREFERRED_RESOURCE_TYPE_NAMES,
);

/** Common abbreviations, nav-aligned domain names, and deprecated aliases. */
const RESOURCE_TYPE_ALIASES: Record<string, string> = mergeResourceTypeAliases([
  ["common aliases", {
    repo: "repository",
    git_repo: "repository",
    pr: "pull_request",
    exec: "execution",
    pipeline_execution: "execution",
    env: "environment",
    svc: "service",
    probe: "chaos_probe",
    inputset: "input_set",
  }],
  ["deprecated aliases", DEPRECATED_RESOURCE_TYPE_ALIASES],
  ["preferred domain aliases", NAV_DOMAIN_RESOURCE_ALIASES],
]);

const warnedDeprecatedAliases = new Set<string>();

/**
 * Non-breaking execute redirects for legacy single-action resource types that
 * were consolidated into `executeActions` on their parent entity.
 */
export const LEGACY_EXECUTE_REDIRECTS: Readonly<Record<string, { resourceType: string; action: string }>> = {
  work_item_resume: { resourceType: "work_item", action: "resume" },
  work_item_approve: { resourceType: "work_item", action: "approve" },
  budget_grant: { resourceType: "budget", action: "grant" },
};

function validateResourceAliases(
  enabledResources: ReadonlyMap<string, ResourceDefinition>,
  allToolsets: readonly ToolsetDefinition[],
): void {
  const allResources = new Map<string, ResourceDefinition>();
  for (const toolset of allToolsets) {
    for (const resource of toolset.resources) {
      if (!allResources.has(resource.resourceType)) allResources.set(resource.resourceType, resource);
    }
  }

  for (const [alias, target] of Object.entries(RESOURCE_TYPE_ALIASES)) {
    if (!allResources.has(target)) {
      throw new Error(`Resource alias "${alias}" targets unknown resource_type "${target}".`);
    }
    const canonical = enabledResources.get(alias);
    if (canonical) {
      throw new Error(
        `Resource alias "${alias}" conflicts with an enabled canonical resource from toolset "${canonical.toolset}"; the alias targets "${target}".`,
      );
    }
  }

  for (const [legacy, redirect] of Object.entries(LEGACY_EXECUTE_REDIRECTS)) {
    const target = allResources.get(redirect.resourceType);
    if (!target) {
      throw new Error(`Legacy execute alias "${legacy}" targets unknown resource_type "${redirect.resourceType}".`);
    }
    if (!target.executeActions?.[redirect.action]) {
      throw new Error(
        `Legacy execute alias "${legacy}" targets missing action "${redirect.resourceType}.${redirect.action}".`,
      );
    }
    const canonical = enabledResources.get(legacy);
    if (canonical) {
      throw new Error(
        `Legacy execute alias "${legacy}" conflicts with an enabled canonical resource from toolset "${canonical.toolset}".`,
      );
    }
  }
}

/** A required filter that is undefined, null, or an empty/whitespace string is missing. */
function isBlankFilterValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

export class Registry {
  private resourceMap: Map<string, ResourceDefinition> = new Map();
  private toolsets: ToolsetDefinition[] = [];
  private accountIdResolver?: () => string | undefined;
  private auditManager?: AuditManager;

  constructor(private config: Config, options: RegistryOptions = {}) {
    this.accountIdResolver = options.accountIdResolver;
    this.auditManager = options.auditManager;
    const allToolsets = [...ALL_TOOLSETS, ...(options.additionalToolsets ?? [])];
    const enabledNames = this.parseToolsetFilter(allToolsets);
    this.toolsets = enabledNames
      ? allToolsets.filter((t) => enabledNames.has(t.name))
      : allToolsets.filter((t) => !t.optIn);

    for (const toolset of this.toolsets) {
      for (const resource of toolset.resources) {
        const existing = this.resourceMap.get(resource.resourceType);
        if (existing) {
          throw new Error(
            `Duplicate resource_type "${resource.resourceType}" registered by toolsets "${existing.toolset}" and "${toolset.name}". Resource types must be unique across enabled toolsets.`,
          );
        }
        this.resourceMap.set(resource.resourceType, resource);
      }
    }
    validateResourceAliases(this.resourceMap, allToolsets);

    log.info(`Registry loaded: ${this.resourceMap.size} resource types from ${this.toolsets.length} toolsets`, {
      defaultPipelineVersion: this.config.HARNESS_PIPELINE_VERSION ?? "0",
    });
  }

  getAccountId(): string {
    return this.accountIdResolver?.() ?? this.config.HARNESS_ACCOUNT_ID;
  }

  /** Harness UI link for a deep-link template, or undefined when it cannot be built. */
  deepLink(template: string, params: Record<string, string>): string | undefined {
    try {
      return buildDeepLink(this.config.HARNESS_BASE_URL, this.getAccountId(), template, params);
    } catch {
      return undefined;
    }
  }

  /**
   * Parse HARNESS_TOOLSETS env var. Supports three modes:
   *
   *  - Explicit list:    "pipelines,services"         â†’ only those toolsets
   *  - Additive (+):     "+ai-evals"                  â†’ defaults + ai-evals
   *  - Subtractive (-):  "-chaos,-ccm"                â†’ defaults minus chaos & ccm
   *  - Mixed +/-:        "+ai-evals,-chaos"            â†’ defaults + ai-evals - chaos
   *
   * Returns `null` when the value is empty (meaning "all defaults").
   * Returns `"defaults"` when +/- modifiers are used (caller applies them).
   */
  private parseToolsetFilter(allToolsets: ToolsetDefinition[]): Set<string> | null {
    const raw = this.config.HARNESS_TOOLSETS;
    if (!raw || raw.trim() === "") return null;

    const validNames = new Set<string>(allToolsets.map((t) => t.name));
    const parsed = raw.split(",").map((s) => s.trim()).filter(Boolean);

    const hasModifiers = parsed.some((s) => s.startsWith("+") || s.startsWith("-"));

    if (hasModifiers) {
      const defaults = new Set(allToolsets.filter((t) => !t.optIn).map((t) => t.name));
      const invalid: string[] = [];

      for (const token of parsed) {
        const op = token[0];
        const rawName = (op === "+" || op === "-") ? token.slice(1) : token;
        const group = TOOLSET_GROUP_ALIASES[rawName];
        const targets = group ?? [TOOLSET_ALIASES[rawName] ?? rawName];
        for (const name of targets) {
          if (!validNames.has(name)) {
            invalid.push(rawName);
            continue;
          }
          if (op === "+") {
            defaults.add(name);
          } else if (op === "-") {
            defaults.delete(name);
          } else {
            defaults.add(name);
          }
        }
      }

      if (invalid.length > 0) {
        const available = Array.from(validNames).sort().join(", ");
        throw new Error(
          `Invalid HARNESS_TOOLSETS: ${invalid.map((n) => `"${n}"`).join(", ")}. ` +
          `Valid toolset names: ${available}`,
        );
      }

      return defaults;
    }

    const valid: string[] = [];
    const invalid: string[] = [];

    for (const rawName of parsed) {
      const group = TOOLSET_GROUP_ALIASES[rawName];
      const targets = group ?? [TOOLSET_ALIASES[rawName] ?? rawName];
      for (const name of targets) {
        if (validNames.has(name)) {
          valid.push(name);
        } else {
          invalid.push(rawName);
        }
      }
    }

    if (invalid.length > 0) {
      const available = Array.from(validNames).sort().join(", ");
      throw new Error(
        `Invalid HARNESS_TOOLSETS: ${invalid.map((n) => `"${n}"`).join(", ")}. ` +
        `Valid toolset names: ${available}`,
      );
    }

    if (valid.length === 0) return null;
    return new Set(valid);
  }

  get orgId(): string | undefined {
    return normalizeScopeValue(currentHarnessRequestCredentials()?.defaultOrg)
      ?? normalizeScopeValue(this.config.HARNESS_ORG);
  }
  get projectId(): string | undefined {
    return normalizeScopeValue(currentHarnessRequestCredentials()?.defaultProject)
      ?? normalizeScopeValue(this.config.HARNESS_PROJECT);
  }
  get baseUrl(): string { return this.config.HARNESS_BASE_URL; }
  /** True when tool schemas should not inline the resource_type enum. */
  get compactSchemas(): boolean { return this.config.HARNESS_SCHEMA_MODE !== "full"; }
  get mcpAppsEnabled(): boolean { return this.config.HARNESS_MCP_APPS === "auto"; }
  get schemaProfile(): "full" | "compact" { return this.compactSchemas ? "compact" : "full"; }

  /** Get a resource definition by type, or throw. */
  getResource(resourceType: string): ResourceDefinition {
    const def = this.findDefinition(resourceType);
    if (!def) {
      const closest = this.suggestResourceTypes(resourceType);
      const hint = closest.length > 0 ? ` Did you mean: ${closest.join(", ")}?` : "";
      throw new Error(
        `Unknown resource_type "${resourceType}".${hint} Call harness_describe(search_term="...") to find valid resource types.`,
      );
    }
    return def;
  }

  private findDefinition(resourceType: string): ResourceDefinition | undefined {
    return this.resourceMap.get(resourceType) ?? this.resourceMap.get(this.resolveAlias(resourceType) ?? "");
  }

  /** Canonical name for a resource_type (resolving near-misses); unknown input is returned unchanged. */
  canonicalResourceType(resourceType: string): string {
    return this.findDefinition(resourceType)?.resourceType ?? resourceType;
  }

  /**
   * Map a near-miss resource_type (case, hyphens, plurals, common abbreviations) to the one
   * enabled type it unambiguously means, so callers never pay a retry for a trivial guess.
   */
  private resolveAlias(input: string): string | undefined {
    const norm = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const deprecatedTarget = DEPRECATED_RESOURCE_TYPE_ALIASES[norm];
    if (deprecatedTarget && !warnedDeprecatedAliases.has(norm)) {
      warnedDeprecatedAliases.add(norm);
      log.warn("Deprecated resource_type alias used; migrate before v4.0.0", {
        deprecated_resource_type: norm,
        replacement_resource_type: deprecatedTarget,
      });
    }
    const stems = [norm];
    if (norm.endsWith("ies")) stems.push(`${norm.slice(0, -3)}y`);
    if (norm.endsWith("es")) stems.push(norm.slice(0, -2));
    if (norm.endsWith("s")) stems.push(norm.slice(0, -1));
    const candidates = stems.flatMap((t) => [t, RESOURCE_TYPE_ALIASES[t]]);
    return candidates.find((c): c is string => !!c && this.resourceMap.has(c));
  }

  /** Closest enabled resource types to an unknown input (substring / shared-token match). */
  private suggestResourceTypes(input: string, limit = 5): string[] {
    const needle = input.toLowerCase();
    const tokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length > 1);
    return this.getAllResourceTypes()
      .map((rt) => {
        const lower = rt.toLowerCase();
        let score = lower.includes(needle) || needle.includes(lower) ? 10 : 0;
        for (const t of tokens) if (lower.includes(t)) score += 1;
        return { rt, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.rt.localeCompare(b.rt))
      .slice(0, limit)
      .map((x) => x.rt);
  }

  /** Get all enabled resource types. */
  getAllResourceTypes(): string[] {
    return Array.from(this.resourceMap.keys()).sort();
  }

  /** Get resource types that support a specific CRUD operation. */
  getTypesForOperation(operation: OperationName): string[] {
    return this.getAllResourceTypes().filter(rt => this.supportsOperation(rt, operation));
  }

  /** Get scopes supported by a resource for explicit resource_scope selection. */
  getSupportedScopes(resourceType: string): readonly ResourceScope[] {
    return getSupportedScopes(this.getResource(resourceType));
  }

  /** Get resource types that have at least one execute action. */
  getTypesWithExecuteActions(): string[] {
    return this.getAllResourceTypes().filter(rt => {
      const actions = this.getExecuteActions(rt);
      return actions !== undefined && Object.keys(actions).length > 0;
    });
  }

  /** Get all unique filter fields across all enabled resource definitions. */
  getAllFilterFields(): FilterFieldSpec[] {
    const seen = new Set<string>();
    const fields: FilterFieldSpec[] = [];
    for (const [, def] of this.resourceMap) {
      for (const f of def.listFilterFields ?? []) {
        if (!seen.has(f.name)) {
          seen.add(f.name);
          fields.push(f);
        }
      }
    }
    return fields;
  }

  /** Get all enabled toolsets with their resources. */
  getAllToolsets(): ToolsetDefinition[] {
    return this.toolsets;
  }

  /** Check if a resource type supports an operation. */
  supportsOperation(resourceType: string, operation: OperationName): boolean {
    const def = this.findDefinition(resourceType);
    return def?.operations[operation] !== undefined;
  }

  /** Check if a resource type has execute actions. */
  getExecuteActions(resourceType: string): Record<string, EndpointSpec & { actionDescription: string }> | undefined {
    const def = this.findDefinition(resourceType);
    return def?.executeActions;
  }

  private static readonly READ_OPERATIONS: Set<OperationName> = new Set(["list", "get"]);

  /** Dispatch a CRUD operation to the Harness API. */
  async dispatch(
    client: HarnessClient,
    resourceType: string,
    operation: OperationName,
    input: Record<string, unknown>,
    signalOrAudit?: AbortSignal | AuditContext,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const auditCtx = signalOrAudit instanceof AbortSignal ? undefined : signalOrAudit;
    const abortSignal = signalOrAudit instanceof AbortSignal ? signalOrAudit : signal;

    if (this.config.HARNESS_READ_ONLY && !Registry.READ_OPERATIONS.has(operation)) {
      throw new Error(`Read-only mode is enabled (HARNESS_READ_ONLY=true). "${operation}" operations are not allowed.`);
    }

    const def = this.getResource(resourceType);
    const spec = def.operations[operation];
    if (!spec) {
      const supported = Object.keys(def.operations).join(", ");
      throw new Error(`Resource "${resourceType}" does not support "${operation}". Supported: ${supported}`);
    }

    if (operation === "list") {
      assertListScopeResolved(
        resourceType,
        spec.scope ? { ...def, scope: spec.scope } : def,
        input,
        this.orgId,
        this.projectId,
      );
      if (def.listFilterFields) {
        const missing = def.listFilterFields
          .filter(f => f.required && isBlankFilterValue(input[f.name]))
          .map(f => f.name);
        if (missing.length > 0) {
          throw new Error(
            `Missing required filter(s) for listing ${resourceType}: ${missing.join(", ")}. ` +
            `Pass them via filters (e.g. filters: { ${missing.map(n => `${n}: "..."`).join(", ")} }).`
          );
        }
        // Rewrite case variants (e.g. "pending" â†’ "Pending") to declared enum values
        // so agents that skip harness_describe don't get opaque API 400s.
        canonicalizeListFilterEnums(input, def.listFilterFields);
      }
    }

    this.assertRequiredParams(spec, input, resourceType, operation);

    return this.executeSpecWithAudit(client, def, spec, operation, resourceType, input, auditCtx, abortSignal);
  }

  /** Dispatch an execute action to the Harness API. */
  async dispatchExecute(
    client: HarnessClient,
    resourceType: string,
    action: string,
    input: Record<string, unknown>,
    signalOrAudit?: AbortSignal | AuditContext,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const auditCtx = signalOrAudit instanceof AbortSignal ? undefined : signalOrAudit;
    const abortSignal = signalOrAudit instanceof AbortSignal ? signalOrAudit : signal;

    const redirect = LEGACY_EXECUTE_REDIRECTS[resourceType];
    if (redirect) {
      resourceType = redirect.resourceType;
      action = redirect.action;
    }

    const def = this.getResource(resourceType);
    const actionSpec = def.executeActions?.[action];
    if (!actionSpec) {
      const available = def.executeActions ? Object.keys(def.executeActions).join(", ") : "none";
      throw new Error(`Resource "${resourceType}" has no execute action "${action}". Available: ${available}`);
    }

    if (this.config.HARNESS_READ_ONLY && resolveOperationRisk(actionSpec.operationPolicy, input) !== "read") {
      throw new Error(`Read-only mode is enabled (HARNESS_READ_ONLY=true). Execute action "${action}" is not allowed.`);
    }

    this.assertRequiredParams(actionSpec, input, resourceType, action);

    return this.executeSpecWithAudit(client, def, actionSpec, "execute", resourceType, input, { ...auditCtx, tool: auditCtx?.tool ?? "harness_execute", action }, abortSignal);
  }

  /** Fail-fast when paramsSchema marks a field required and the caller omitted it. */
  private assertRequiredParams(
    spec: EndpointSpec,
    input: Record<string, unknown>,
    resourceType: string,
    operation: string,
  ): void {
    if (!spec.paramsSchema) return;
    const body = isRecord(input.body) ? input.body : undefined;
    const nestedParams = isRecord(input.params) ? input.params : undefined;
    const missingParams = spec.paramsSchema.fields
      .filter(f => f.required && input[f.name] === undefined && body?.[f.name] === undefined && nestedParams?.[f.name] === undefined)
      .map(f => f.name);
    if (missingParams.length > 0) {
      throw new Error(
        `Missing required param(s) for ${resourceType}.${operation}: ${missingParams.join(", ")}. ` +
        `Pass them via params (e.g. params: { ${missingParams.map(n => `${n}: "..."`).join(", ")} }). ` +
        `Use harness_describe(resource_type="${resourceType}") to see valid values.`
      );
    }
  }

  /**
   * Wraps executeSpec with timing and audit event emission.
   */
  private async executeSpecWithAudit(
    client: HarnessClient,
    def: ResourceDefinition,
    spec: EndpointSpec,
    operation: string,
    resourceType: string,
    input: Record<string, unknown>,
    auditCtx?: AuditContext,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.auditManager) {
      return this.executeSpec(client, def, spec, input, signal);
    }

    const startTime = Date.now();
    try {
      const result = await this.executeSpec(client, def, spec, input, signal);
      this.emitAuditEvent(def, spec, operation, resourceType, input, auditCtx, "success", Date.now() - startTime);
      return result;
    } catch (err) {
      const httpStatus = err instanceof HarnessApiError ? err.statusCode : undefined;
      this.emitAuditEvent(def, spec, operation, resourceType, input, auditCtx, "error", Date.now() - startTime, String(err), httpStatus);
      throw err;
    }
  }

  /**
   * Emit a pre-dispatch audit event for an operation that was blocked
   * (e.g. by elicitation when the client could not surface a confirmation
   * prompt). The blocked attempt does not run; this exists so operators can
   * see in audit logs that the LLM tried to execute something that was
   * gated.
   *
   * Best-effort: if path resolution throws (e.g. a `pathBuilder` requires
   * identifier fields that haven't been populated on the input map yet for
   * this blocked attempt), the failure is swallowed and the audit row is
   * emitted with `http_path` omitted. Audit emission must NEVER block or
   * alter the user-visible response â€” the blocked attempt itself is the
   * load-bearing signal, not the path. Safe to call when no audit manager
   * is configured (no-ops).
   */
  auditBlockedAttempt(
    resourceType: string,
    operation: string,
    input: Record<string, unknown>,
    auditCtx: AuditContext | undefined,
    blockReason: string,
  ): void {
    if (!this.auditManager) return;
    const def = this.findDefinition(resourceType);
    if (!def) return;
    let spec: EndpointSpec | undefined;
    if (operation === "execute") {
      spec = auditCtx?.action ? def.executeActions?.[auditCtx.action] : undefined;
    } else {
      spec = def.operations[operation as OperationName];
    }
    if (!spec) return;
    // For blocked attempts, treat path resolution as best-effort: a
    // `pathBuilder` may require identifier fields that aren't populated on
    // the input map for this attempt (the operation never ran), so skip the
    // builder and use the static template path. The audit row still records
    // the operation, resource_type, action, confirmation, and reason â€” the
    // load-bearing signal â€” even when the templated path retains its
    // placeholders. Falling back here prevents pathBuilder errors from
    // killing the user-visible response.
    let safeSpec = spec;
    if (spec.pathBuilder) {
      try {
        spec.pathBuilder(input, {
          HARNESS_ACCOUNT_ID: this.getAccountId(), HARNESS_ORG: this.orgId,
          HARNESS_PROJECT: this.projectId, HARNESS_BASE_URL: this.config.HARNESS_BASE_URL,
        });
      } catch {
        safeSpec = { ...spec, pathBuilder: undefined };
      }
    }
    try {
      this.emitAuditEvent(def, safeSpec, operation, resourceType, input, auditCtx, "blocked", 0, blockReason);
    } catch (err) {
      log.warn("Failed to emit blocked-attempt audit event", { resourceType, operation, error: String(err) });
    }
  }

  private emitAuditEvent(
    def: ResourceDefinition,
    spec: EndpointSpec,
    operation: string,
    resourceType: string,
    input: Record<string, unknown>,
    auditCtx: AuditContext | undefined,
    outcome: AuditOutcome,
    durationMs: number,
    error?: string,
    httpStatus?: number,
  ): void {
    if (!this.auditManager) return;
    const effectiveDefScope = spec.scope ?? def.scope;
    const auditScope = spec.scope ? undefined : (isResourceScope(input.resource_scope) ? input.resource_scope : undefined);

    const defaultOrgId = this.orgId;
    const defaultProjectId = this.projectId;

    // Audit paths are best-effort and must never replace the operation's result or error.
    let resolvedPath = spec.path;
    if (spec.pathBuilder) {
      try {
        resolvedPath = spec.pathBuilder(input, {
          HARNESS_ACCOUNT_ID: this.getAccountId(), HARNESS_ORG: defaultOrgId,
          HARNESS_PROJECT: defaultProjectId, HARNESS_BASE_URL: this.config.HARNESS_BASE_URL,
        });
      } catch {
        // Keep the static template when preflight failed before path inputs were populated.
      }
    }

    const event: AuditEvent = {
      event_id: randomUUID(),
      timestamp: new Date().toISOString(),
      tool: auditCtx?.tool ?? `harness_${operation}`,
      operation,
      resource_type: resourceType,
      resource_id: auditCtx?.resource_id ?? (input.resource_id as string | undefined),
      action: auditCtx?.action,
      org_id: auditScope
        ? shouldUseOrg(auditScope)
          ? resolveScopeValue(input.org_id, defaultOrgId)
          : undefined
        : effectiveDefScope === "account"
          ? undefined
          : resolveScopeValue(input.org_id, def.scopeOptional && !spec.scope ? undefined : defaultOrgId),
      project_id: auditScope
        ? shouldUseProject(auditScope)
          ? resolveScopeValue(input.project_id, defaultProjectId)
          : undefined
        : effectiveDefScope === "account" || effectiveDefScope === "org"
          ? undefined
          : resolveScopeValue(input.project_id, def.scopeOptional && !spec.scope ? undefined : defaultProjectId),
      account_id: this.getAccountId(),
      risk: resolveOperationRisk(spec.operationPolicy, input),
      confirmation: auditCtx?.confirmation,
      outcome,
      duration_ms: durationMs,
      http_method: spec.method,
      http_path: resolvedPath,
      ...(error ? { error } : {}),
      ...(httpStatus ? { http_status: httpStatus } : {}),
    };

    this.auditManager.emit(event);
  }

  private async executeSpec(
    client: HarnessClient,
    def: ResourceDefinition,
    spec: EndpointSpec,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    spec.validateInput?.(input);
    // Reject explicit whitespace-only org_id/project_id rather than silently
    // redirecting to a default scope or sending blank spaces to Harness APIs.
    // Preserve explicit "" sentinels (e.g. STO account-scope preflight clearing).
    if (typeof input.org_id === "string" && input.org_id !== "" && input.org_id.trim() === "") {
      throw new Error("org_id must not be blank.");
    }
    if (typeof input.project_id === "string" && input.project_id !== "" && input.project_id.trim() === "") {
      throw new Error("project_id must not be blank.");
    }
    const resolvedAccountId = this.getAccountId();
    const resolvedOrgId = this.orgId;
    const resolvedProjectId = this.projectId;
    const resolvedConfig: Config = {
      ...this.config,
      HARNESS_ACCOUNT_ID: resolvedAccountId,
      HARNESS_ORG: resolvedOrgId,
      HARNESS_PROJECT: resolvedProjectId,
    };
    const effectiveDefScope = spec.scope ?? def.scope;
    const requestedScope = spec.scope ? undefined : getRequestedScope(def, input);
    const explicitScopeValues = requestedScope ? getExplicitScopeValues(requestedScope, input, resolvedConfig) : undefined;
    const pathDefaultScope = requestedScope ?? effectiveDefScope;

    const resolvedRoute = spec.routeResolver ? spec.routeResolver(input, resolvedConfig) : undefined;

    // Run preflight hook (e.g. duplicate-check before create) before hitting the API.
    // Pass registry-resolved accountId so hooks do not depend on client.account,
    // which is the process placeholder in multi-tenant chat MCP.
    if (spec.preflight) {
      const answered = await spec.preflight({ client, input, registry: this, signal, accountId: resolvedAccountId });
      if (answered) return answered.result;
    }

    if (spec.inputNormalizer) {
      spec.inputNormalizer(input, resolvedConfig);
    }

    // When explicit resource_scope resolved org/project from config defaults,
    // merge them into input so pathBuilder functions see the effective values.
    // Only inject for scopes that actually use those params.
    if (requestedScope && explicitScopeValues) {
      if (shouldUseOrg(requestedScope) && explicitScopeValues.orgId && !input.org_id) input = { ...input, org_id: explicitScopeValues.orgId };
      if (shouldUseProject(requestedScope) && explicitScopeValues.projectId && !input.project_id) input = { ...input, project_id: explicitScopeValues.projectId };
    }

    // Build path with substitutions (or pathBuilder when present)
    let path: string;
    if (resolvedRoute) {
      path = resolvedRoute.path;
    } else if (spec.pathBuilder) {
      path = spec.pathBuilder(input, resolvedConfig);
    } else {
      path = spec.path;
      if (spec.pathParams) {
        for (const [inputKey, pathPlaceholder] of Object.entries(spec.pathParams)) {
          let value = input[inputKey];
          if (value === undefined) {
            // Default omitted scope placeholders from request/config defaults for project/org-scoped resources
            if (pathPlaceholder === "org" && shouldUseOrg(pathDefaultScope)) {
              value = explicitScopeValues?.orgId ?? resolvedOrgId;
            } else if (pathPlaceholder === "project" && shouldUseProject(pathDefaultScope)) {
              value = explicitScopeValues?.projectId ?? resolvedProjectId;
            }
          }
          if (value === undefined || value === "") {
            const supportedScopes = getSupportedScopes(def);
            const scopeHint = supportedScopes.length > 1
              ? ` This resource supports ${supportedScopes.join("/")} scope â€” pass "${inputKey}" via params, set resource_scope appropriately, or use a Harness URL.`
              : "";
            throw new Error(
              `Missing required field "${inputKey}" for ${def.resourceType}.${scopeHint}`,
            );
          }
          path = path.replace(`{${pathPlaceholder}}`, encodePathSegment(String(value)));
        }
      }
    }

    // Build query params (values may be string[] for repeated query keys â€” see HarnessClient.buildUrl)
    const params: Record<string, string | number | boolean | string[] | undefined> = {};

    // Add scope params (allow per-resource, per-operation, or per-route via routeResolver,
    // override of query param names). When scopeOptional is true, only add org/project if
    // explicitly provided in input. Otherwise, fall back to config defaults based on
    // the effective scope level (spec.scope ?? def.scope).
    const effectiveScopeParams = resolvedRoute?.scopeParams ?? spec.scopeParams ?? def.scopeParams;
    const orgParam = effectiveScopeParams?.org ?? "orgIdentifier";
    const projectParam = effectiveScopeParams?.project ?? "projectIdentifier";
    if (requestedScope) {
      // Explicit resource scoping: account omits org/project, org injects org only, project injects both.
      if (shouldUseOrg(requestedScope)) {
        params[orgParam] = explicitScopeValues?.orgId;
      }
      if (shouldUseProject(requestedScope)) {
        params[projectParam] = explicitScopeValues?.projectId;
      }
    } else if (def.scopeOptional && !spec.scope) {
      // Dynamic scoping: only inject when caller explicitly provides them.
      // A legacy workspace_id (FME's Split.io identifier) takes precedence over
      // any org/project incidentally picked up from a UI URL â€” these are two
      // mutually exclusive scoping modes for FME resources. The suppression is
      // keyed on product: "fme" so a future non-FME scopeOptional resource with an
      // unrelated field literally named `workspace_id` never loses its scope params.
      const suppressForFmeWorkspace = def.product === "fme" && input.workspace_id !== undefined;
      const explicitOrg = normalizeScopeValue(input.org_id);
      const explicitProject = normalizeScopeValue(input.project_id);
      if (explicitOrg && !suppressForFmeWorkspace) {
        params[orgParam] = explicitOrg;
      }
      if (explicitProject && !suppressForFmeWorkspace) {
        params[projectParam] = explicitProject;
      }
    } else {
      // Standard scoping: always inject based on scope level, falling back to request/config defaults
      // only when the caller omitted org_id/project_id. Explicit "" sentinels are preserved as "".
      if (effectiveDefScope === "project" || effectiveDefScope === "org") {
        params[orgParam] = (input.org_id as string | undefined) ?? resolvedOrgId;
      }
      if (effectiveDefScope === "project") {
        params[projectParam] = (input.project_id as string | undefined) ?? resolvedProjectId;
      }
    }
    // Inject custom account param when scopeParams.account is set
    // (in addition to the client's default accountIdentifier)
    if (effectiveScopeParams?.account) {
      params[effectiveScopeParams.account] = resolvedAccountId;
    }


    // Account-scoped resources sometimes still need orgIdentifier in query params (NG /ng/api/projects).
    if (spec.injectOrgQueryFallback) {
      const orgKey = effectiveScopeParams?.org ?? "orgIdentifier";
      const cur = params[orgKey];
      if (cur === undefined || cur === "") {
        const fallback = resolveScopeValue(input.org_id, resolvedOrgId);
        if (fallback) {
          params[orgKey] = fallback;
        }
      }
    }

    // Add static query params (not derived from input)
    if (spec.staticQueryParams) {
      for (const [key, value] of Object.entries(spec.staticQueryParams)) {
        params[key] = value;
      }
    }

    // Apply default query params first (can be overridden by input)
    if (spec.defaultQueryParams) {
      for (const [queryKey, defaultValue] of Object.entries(spec.defaultQueryParams)) {
        params[queryKey] = defaultValue;
      }
    }

    // Build body BEFORE mapping inputâ†’queryParams so that bodyBuilders that
    // hoist fields onto input (e.g. trigger's pipelineIdentifier â†’ pipeline_id)
    // take effect before query params are resolved.
    const body = spec.bodyBuilder ? spec.bodyBuilder(input, resolvedConfig) : undefined;

    // Map input fields to query params (overrides defaults)
    if (spec.queryParams) {
      for (const [inputKey, queryKey] of Object.entries(spec.queryParams)) {
        let value = input[inputKey];
        // Convert 0-indexed page to 1-indexed when the API requires it
        if (spec.pageOneIndexed && inputKey === "page" && value !== undefined && value !== "") {
          const n = Number(value);
          if (Number.isFinite(n)) {
            value = n + 1;
          }
        }
        if (Array.isArray(value)) {
          const parts = value.filter(
            (v): v is string | number | boolean => v !== undefined && v !== "" && v !== null,
          );
          if (parts.length > 0) {
            params[queryKey] = parts.map(String);
          }
        } else if (value !== undefined && value !== "") {
          params[queryKey] = value as string | number | boolean;
        }
      }
    }

    // Resolve HTTP method â€” methodBuilder overrides static method when present.
    const resolvedMethod = spec.methodBuilder ? spec.methodBuilder(input) : spec.method;

    // Inject orgIdentifier/projectIdentifier into the body for mutating operations (POST/PUT).
    // Harness NG APIs require these in the body (not just query params) to scope the resource correctly.
    // Header-scoped APIs and explicit endpoint exceptions scope through headers/path/query and reject
    // generic NG scope fields in their API-specific JSON bodies. Multipart bodies carry scope in
    // query params and must not be mutated as plain JSON.
    const shouldSkipScopeBodyInjection =
      spec.skipScopeBodyInjection || spec.headerBasedScoping || def.headerBasedScoping;
    if (
      body &&
      typeof body === "object" &&
      !isFormDataBody(body) &&
      !shouldSkipScopeBodyInjection &&
      (resolvedMethod === "POST" || resolvedMethod === "PUT")
    ) {
      const bodyRecord = body as Record<string, unknown>;
      // Determine where to inject: inside wrapper if present, otherwise at top level
      const targetRecord = spec.bodyWrapperKey && 
        bodyRecord[spec.bodyWrapperKey] && 
        typeof bodyRecord[spec.bodyWrapperKey] === "object"
          ? (bodyRecord[spec.bodyWrapperKey] as Record<string, unknown>)
          : bodyRecord;
      // Only inject account ID when the endpoint explicitly requires it
      // (gRPC-gateway APIs with body:"*" need it in the body, not just query params)
      // When injectAccountInBody is a string, use it as the field name (e.g. "accountId" for CCM APIs).
      if (spec.injectAccountInBody && resolvedAccountId) {
        const accountField = typeof spec.injectAccountInBody === "string" ? spec.injectAccountInBody : "accountIdentifier";
        if (!targetRecord[accountField]) {
          targetRecord[accountField] = resolvedAccountId;
        }
      }
      if (params.orgIdentifier && !targetRecord.orgIdentifier) {
        targetRecord.orgIdentifier = params.orgIdentifier;
      }
      if (params.projectIdentifier && !targetRecord.projectIdentifier) {
        targetRecord.projectIdentifier = params.projectIdentifier;
      }
    }

    // Validate required fields if bodySchema is defined.
    // When the API body is transformed into a raw array, validate the caller's
    // canonical object-shaped input body so registry behavior matches harness_describe.
    // Multipart validation is enforced inside the resource bodyBuilder.
    if (spec.bodySchema && body && typeof body === "object" && !isFormDataBody(body)) {
      const payload = this.getBodySchemaValidationPayload(spec, input, body);
      const missing = spec.bodySchema.fields
        .filter(f => f.required && payload[f.name] === undefined)
        .map(f => f.name);
      if (missing.length > 0) {
        throw new Error(
          `Missing required fields for ${def.resourceType}: ${missing.join(", ")}. ` +
          `Use harness_describe(resource_type="${def.resourceType}") to see the schema.`
        );
      }
    }

    // Make request â€” resolve base URL and auth from product backend
    const product = resolvedRoute?.product ?? def.product ?? "harness";
    const baseUrl = resolveProductBaseUrl(this.config, product);
    const productHeaders: Record<string, string> = { ...spec.headers, ...resolvedRoute?.headers };

    // Populated by the client only when spec.headerPagination is set.
    let responseHeaders: Record<string, string> = {};

    const requestOpts = {
      method: resolvedMethod,
      path,
      errorPath: path,
      params,
      body,
      ...(baseUrl ? { baseUrl } : {}),
      ...(Object.keys(productHeaders).length > 0 ? { headers: productHeaders } : {}),
      ...(spec.responseType ? { responseType: spec.responseType } : {}),
      ...(spec.maxResponseBytes != null ? { maxResponseBytes: spec.maxResponseBytes } : {}),
      ...(spec.sseLimits ? { sseLimits: spec.sseLimits } : {}),
      ...(product !== "harness" ? { product } : {}),
      ...(spec.headerBasedScoping || def.headerBasedScoping ? { headerBasedScoping: true } : {}),
      ...(spec.operationPolicy?.retryPolicy ? { retryPolicy: spec.operationPolicy.retryPolicy } : {}),
      ...(!spec.pathBuilder && !resolvedRoute ? { tracing: { route: spec.path } } : {}),
      ...(spec.timeoutMs != null ? { timeoutMs: spec.timeoutMs } : {}),
      ...(spec.headerPagination ? { onResponseHeaders: (h: Record<string, string>) => { responseHeaders = h; } } : {}),
      signal,
    };

    // ELKâ†’Mongo fallback: when elkFallback is enabled, try Elasticsearch first.
    // On server-side failure (5xx / timeout), retry against MongoDB.
    let raw: unknown;
    let dataSource: "elasticsearch" | "mongodb" | undefined;
    if (spec.elkFallback) {
      try {
        raw = await client.request({ ...requestOpts, params: { ...params, enforce_elasticsearch: "true" } });
        dataSource = "elasticsearch";
      } catch (elkErr: unknown) {
        const isApiError = elkErr instanceof HarnessApiError;
        // Fall back to MongoDB on any server error (5xx), timeout (408),
        // or client error (4xx) â€” a 404 often means the ES index doesn't
        // exist yet for this account, and a 400 may be ES-specific.
        // Only auth failures (401/403) are re-thrown immediately.
        const status = isApiError ? elkErr.statusCode : 0;
        const isRetryable = status >= 400 && status !== 401 && status !== 403;
        if (isRetryable) {
          log.warn(`ELK query failed for ${def.resourceType} (${status}); falling back to MongoDB`);
          raw = await client.request({ ...requestOpts, params: { ...params, enforce_elasticsearch: "false" } });
          dataSource = "mongodb";
        } else {
          throw elkErr;
        }
      }
    } else if (spec.userFixableStatuses?.length) {
      try {
        raw = await client.request(requestOpts);
      } catch (err: unknown) {
        // A plain Error is what the tool layer returns as an actionable tool error.
        if (err instanceof HarnessApiError && spec.userFixableStatuses.includes(err.statusCode)) {
          throw new Error(err.message, { cause: err });
        }
        throw err;
      }
    } else {
      raw = await client.request(requestOpts);
    }

    // Extract response
    let result = spec.responseExtractor ? spec.responseExtractor(raw, input) : raw;

    // Opt-in (spec.headerPagination): replace a page-length `total` with the
    // population size the API reported in headers, so counting questions are
    // not answered from a single page.
    if (spec.headerPagination) {
      result = applyHeaderPagination(result, responseHeaders);
    }

    // Tag ELK/Mongo data source on the response when fallback is active
    if (dataSource && result && typeof result === "object" && !Array.isArray(result)) {
      result = Object.assign({}, result, { _data_source: dataSource });
    }

    // Propagate spec.skipCompact as a non-enumerable marker so the tool layer
    // can opt this result out of the global compactItems pass without leaking
    // the flag into the user-visible JSON output. Must be set AFTER any
    // Object.assign cloning so the marker survives.
    if (spec.skipCompact && result && typeof result === "object" && !Array.isArray(result)) {
      Object.defineProperty(result, "__skipCompact", { value: true, enumerable: false, configurable: true });
    }

    // Propagate storeType from the request query params into the result when
    // the API response didn't include one.  Create/update endpoints like
    // `/pipeline/api/pipelines/v2` return a slim `PipelineSaveResponse` that
    // omits `storeType`, so the caller's intent (REMOTE vs INLINE) would be
    // lost without this propagation.  This also ensures the `openInHarness`
    // deep link gets the correct `?storeType=` suffix.
    if (result && typeof result === "object" && params.storeType) {
      const r = result as Record<string, unknown>;
      if (!r.storeType) {
        r.storeType = params.storeType;
      }
    }

    // Attach deep link if available
    if (def.deepLinkTemplate && !spec.skipDeepLink && typeof result === "object" && result !== null) {
      const resultRecord = result as Record<string, unknown>;
      const baseLinkParams: Record<string, string> = {
        orgIdentifier: (params.orgIdentifier as string) ?? (params.organizationIdentifier as string) ?? "",
        projectIdentifier: (params.projectIdentifier as string) ?? "",
      };

      // Populate resolved path param values so deep link templates using
      // path-style placeholders (e.g. {org}, {project}) get substituted.
      // Merge from both the current spec and the get spec to cover cases where
      // the list spec lacks path params that the deep link template references.
      const allPathParams: Record<string, string> = {
        ...def.operations.get?.pathParams,
        ...spec.pathParams,
      };
      for (const [inputKey, pathPlaceholder] of Object.entries(allPathParams)) {
        if (baseLinkParams[pathPlaceholder]) continue; // already set
        let value = input[inputKey] as string | undefined;
        if (value === undefined && pathPlaceholder === "org") {
          value = resolvedOrgId;
        } else if (value === undefined && pathPlaceholder === "project") {
          value = resolvedProjectId;
        }
        if (value) {
          baseLinkParams[pathPlaceholder] = value;
        }
      }

      // Ensure common deep link placeholders {org} and {project} are resolved
      // even when they aren't declared in pathParams (e.g. project list uses
      // queryParams for org scoping but the deep link template has {org}).
      // For list results, only use explicitly-provided values (not config defaults)
      // since each item may belong to a different org/project. Per-item resolution
      // will fill or override these from item fields.
      if (!baseLinkParams.org) {
        const orgValue = (params.orgIdentifier as string) || (input.org_id as string);
        if (orgValue) baseLinkParams.org = orgValue;
      }
      if (!baseLinkParams.project) {
        const projValue = (params.projectIdentifier as string) || (input.project_id as string);
        if (projValue) baseLinkParams.project = projValue;
      }

      const getPathParam = def.operations.get?.pathParams;
      for (const field of def.identifierFields) {
        const pathParamName = spec.pathParams?.[field] ?? getPathParam?.[field] ?? field;
        let value = input[field];
        if (!value && resultRecord) {
          // Check top-level first
          value = resultRecord[pathParamName] ?? resultRecord.identifier;
          if (!value) {
            // Look for identifier in any nested object that has an 'identifier' field
            // This handles wrapped responses like {service: {identifier: "..."}}, {environment: {...}}, etc.
            for (const key of Object.keys(resultRecord)) {
              const nested = resultRecord[key];
              if (nested && typeof nested === "object" && !Array.isArray(nested)) {
                const nestedObj = nested as Record<string, unknown>;
                if ("identifier" in nestedObj) {
                  value = nestedObj[pathParamName] ?? nestedObj.identifier;
                  if (value) break;
                }
              }
            }
          }
        }
        if (value) {
          baseLinkParams[pathParamName] = String(value);
        }
      }
      // Resolve remaining {placeholder} tokens directly from response fields.
      // This covers cases where the API response field name differs from the
      // pathParams mapping (e.g. PR responses return "number" not "prNumber").
      const remaining = def.deepLinkTemplate.match(/\{(\w+)\}/g);
      if (remaining) {
        for (const token of remaining) {
          const key = token.slice(1, -1);
          if (key === "accountId" || baseLinkParams[key]) continue;
          if (resultRecord[key] !== undefined) {
            baseLinkParams[key] = String(resultRecord[key]);
          } else if (params[key] !== undefined && params[key] !== "") {
            baseLinkParams[key] = String(params[key]);
          }
        }
      }

      // Let the resource correct link params the API accepted but the UI route cannot
      // use (e.g. a numeric Code repo ID where the route needs the repo identifier).
      // Resolved once per dispatch; `null` or a throw omits every link rather than
      // emitting one known to be broken. Bare-array results are skipped: no link built
      // for them survives serialization, so a lookup would only add latency.
      let pinnedLinkParams: Record<string, string> = {};
      let linkSuppressed = false;
      if (def.deepLinkParamResolver && !Array.isArray(result)) {
        try {
          const resolved = await def.deepLinkParamResolver({
            client,
            input,
            result: resultRecord,
            linkParams: baseLinkParams,
            signal,
          });
          if (resolved === null) {
            linkSuppressed = true;
          } else if (resolved) {
            pinnedLinkParams = resolved;
            Object.assign(baseLinkParams, resolved);
          }
        } catch (err) {
          linkSuppressed = true;
          log.debug(`Deep link param resolution failed for ${def.resourceType}; omitting openInHarness`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // Only attach top-level openInHarness for single-item results (get/create/update),
      // not for list results where there's no single entity to link to.
      const r = result as Record<string, unknown>;
      const isList = LIST_ARRAY_KEYS.some(
        (key) => Array.isArray(r[key])
      );
      if (!isList && !linkSuppressed) {
        // For single-item results, apply request/config defaults for {org}/{project} only when omitted
        if (!baseLinkParams.org && input.org_id === undefined && resolvedOrgId) {
          baseLinkParams.org = resolvedOrgId;
        }
        if (!baseLinkParams.project && input.project_id === undefined && resolvedProjectId) {
          baseLinkParams.project = resolvedProjectId;
        }
        try {
          let link = buildDeepLink(
            this.config.HARNESS_BASE_URL,
            resolvedAccountId,
            def.deepLinkTemplate,
            baseLinkParams,
          );
          link = appendStoreType(link, resultRecord);
          if (def.resourceType === "agent") {
            link = appendAgentTypeQuery(link, resultRecord);
          }
          resultRecord.openInHarness = link;
        } catch {
          // Deep link construction failed â€” non-critical
        }
      }
      // Handle various list array keys used by different APIs
      let listArray: unknown[] | undefined;
      for (const key of LIST_ARRAY_KEYS) {
        const arr = (result as Record<string, unknown>)[key];
        if (Array.isArray(arr)) {
          listArray = arr;
          break;
        }
      }
      if (listArray && !linkSuppressed) {
        for (const item of listArray) {
          if (typeof item !== "object" || item === null) continue;
          try {
            const itemRecord = item as Record<string, unknown>;
            const itemLinkParams: Record<string, string> = { ...baseLinkParams };

            // Resolve identifier fields from each item
            for (const field of def.identifierFields) {
              // Use get spec's path param name when present so deep link template placeholder matches (e.g. templateIdentifier)
              const getPathParam = def.operations.get?.pathParams?.[field];
              const pathParamName = spec.pathParams?.[field] ?? getPathParam ?? field;
              // Look for the API param name directly in the item (e.g., pipelineIdentifier, identifier)
              const rawValue = itemRecord[pathParamName];
              if (rawValue !== undefined && typeof rawValue !== "object") {
                itemLinkParams[pathParamName] = String(rawValue);
              } else if (itemRecord.identifier !== undefined && typeof itemRecord.identifier !== "object") {
                itemLinkParams[pathParamName] = String(itemRecord.identifier);
              } else if (itemRecord.name !== undefined && typeof itemRecord.name !== "object") {
                itemLinkParams[pathParamName] = String(itemRecord.name);
              } else {
                // Check for nested wrapper objects (e.g., connector.identifier, service.identifier)
                // Common wrapper keys used by Harness NG APIs
                const wrapperKeys = ["connector", "service", "environment", "secret", "role", "resourceGroup", "pipeline", "template", "artifact", "organization", "project"];
                for (const wrapperKey of wrapperKeys) {
                  const nested = itemRecord[wrapperKey];
                  if (nested && typeof nested === "object") {
                    const nestedRecord = nested as Record<string, unknown>;
                    if (nestedRecord[pathParamName] !== undefined) {
                      itemLinkParams[pathParamName] = String(nestedRecord[pathParamName]);
                      break;
                    } else if (nestedRecord.identifier !== undefined) {
                      itemLinkParams[pathParamName] = String(nestedRecord.identifier);
                      break;
                    }
                  }
                }
              }
            }

            // Also resolve any remaining placeholders directly from item fields
            // (e.g., pipelineIdentifier, registryIdentifier that aren't in identifierFields)
            const placeholderRegex = /\{(\w+)\}/g;
            let match;
            while ((match = placeholderRegex.exec(def.deepLinkTemplate)) !== null) {
              const placeholder = match[1];
              if (placeholder && !itemLinkParams[placeholder] && itemRecord[placeholder] !== undefined) {
                itemLinkParams[placeholder] = String(itemRecord[placeholder]);
              }
            }

            // Resolve any remaining {placeholder} tokens directly from item fields.
            // This covers cases like execution items that carry pipelineIdentifier
            // but it's not in identifierFields (since the resource's identifier is execution_id).
            const remaining: RegExpMatchArray | null = def.deepLinkTemplate.match(/\{(\w+)\}/g);
            if (remaining) {
              for (const token of remaining) {
                const key = token.slice(1, -1); // strip { }
                if (key === "accountId" || itemLinkParams[key]) continue;
                if (itemRecord[key] !== undefined && typeof itemRecord[key] !== "object") {
                  itemLinkParams[key] = String(itemRecord[key]);
                }
              }
            }

            // Resolve {org} and {project} from item fields, overriding baseLinkParams.
            // Each item may belong to a different org (e.g. account-scoped project list),
            // so the item's own orgIdentifier takes precedence over any default.
            const itemOrg = itemRecord.orgIdentifier ?? itemRecord.org;
            if (itemOrg && typeof itemOrg === "string") itemLinkParams.org = itemOrg;
            const itemProj = itemRecord.projectIdentifier ?? itemRecord.project ?? itemRecord.identifier;
            if (itemProj && typeof itemProj === "string") itemLinkParams.project = itemProj;

            // Resolver output reflects the real location of the parent resource, so it wins
            // over anything inferred from item fields (e.g. a branch item's `name`).
            Object.assign(itemLinkParams, pinnedLinkParams);

            let itemLink = buildDeepLink(
              this.config.HARNESS_BASE_URL,
              resolvedAccountId,
              def.deepLinkTemplate,
              itemLinkParams,
            );
            itemLink = appendStoreType(itemLink, itemRecord);
            if (def.resourceType === "agent") {
              itemLink = appendAgentTypeQuery(itemLink, itemRecord);
            }
            itemRecord.openInHarness = itemLink;
          } catch {
            // Per-item deep link failed â€” non-critical, skip
          }
        }
      }
    }

    return result;
  }

  private getBodySchemaValidationPayload(
    spec: EndpointSpec,
    input: Record<string, unknown>,
    body: object,
  ): Record<string, unknown> {
    if (Array.isArray(body) || spec.validateInputBody) {
      const inputBody = input.body;
      return inputBody && typeof inputBody === "object" && !Array.isArray(inputBody)
        ? (inputBody as Record<string, unknown>)
        : {};
    }

    const bodyRecord = body as Record<string, unknown>;
    return spec.bodyWrapperKey &&
      bodyRecord[spec.bodyWrapperKey] != null &&
      typeof bodyRecord[spec.bodyWrapperKey] === "object" &&
      !Array.isArray(bodyRecord[spec.bodyWrapperKey])
        ? (bodyRecord[spec.bodyWrapperKey] as Record<string, unknown>)
        : bodyRecord;
  }

  /** Get describe metadata for all enabled resource types (full detail). */
  describe(): Record<string, unknown> {
    const toolsets: Record<string, unknown> = {};
    for (const ts of this.toolsets) {
      toolsets[ts.name] = {
        displayName: ts.displayName,
        description: ts.description,
        resources: ts.resources.map((r) => ({
          resource_type: r.resourceType,
          displayName: r.displayName,
          description: r.description,
          scope: r.scope,
          supportedScopes: getSupportedScopes(r).length > 1 ? getSupportedScopes(r) : undefined,
          operations: Object.keys(r.operations),
          executeActions: r.executeActions ? Object.keys(r.executeActions) : undefined,
          identifierFields: r.identifierFields,
          listFilterFields: r.listFilterFields,
          diagnosticHint: r.diagnosticHint ?? undefined,
          relatedResources: r.relatedResources ?? undefined,
        })),
      };
    }
    return {
      total_resource_types: this.resourceMap.size,
      total_toolsets: this.toolsets.length,
      toolsets,
    };
  }

  /**
   * Describe a single toolset for `harness_describe(toolset=...)`.
   * In compact schema mode (`compact=true`), omits per-resource `listFilterFields`,
   * `diagnosticHint`, and `relatedResources` and bounds `description` to its first
   * sentence (â‰¤ 200 chars) so large toolsets (e.g. `chaos` at 108.9 KB full) stay
   * compact while directing callers to `harness_describe(resource_type='<type>')`.
   */
  describeToolset(toolsetName: string, compact = false): Record<string, unknown> {
    const resolvedName = TOOLSET_ALIASES[toolsetName] ?? toolsetName;
    const ts = this.toolsets.find((t) => t.name === resolvedName);
    if (!ts) {
      const available = this.toolsets.map((t) => t.name);
      return {
        error: `Unknown toolset "${toolsetName}". Available: ${available.join(", ")}`,
        available_toolsets: available,
      };
    }
    if (!compact) {
      const full = (this.describe().toolsets as Record<string, object>)[resolvedName]!;
      return { toolset: resolvedName, ...full };
    }
    const truncateDesc = (text: string): string => {
      const firstLine = text.split("\n")[0]!.trim();
      const sentenceEnd = firstLine.indexOf(". ");
      const candidate = sentenceEnd !== -1 && sentenceEnd <= 200 ? firstLine.slice(0, sentenceEnd + 1) : firstLine;
      return candidate.length > 200 ? `${candidate.slice(0, 197)}...` : candidate;
    };
    return {
      toolset: ts.name,
      displayName: ts.displayName,
      description: truncateDesc(ts.description),
      resources: ts.resources.map((r) => ({
        resource_type: r.resourceType,
        ...(PREFERRED_RESOURCE_TYPE_NAMES[r.resourceType]
          ? { preferred_alias: PREFERRED_RESOURCE_TYPE_NAMES[r.resourceType] }
          : {}),
        displayName: r.displayName,
        description: truncateDesc(r.description),
        scope: r.scope,
        supportedScopes: getSupportedScopes(r).length > 1 ? getSupportedScopes(r) : undefined,
        operations: Object.keys(r.operations),
        executeActions: r.executeActions ? Object.keys(r.executeActions) : undefined,
        identifierFields: r.identifierFields,
        ...(r.searchAliases?.length ? { aliases: r.searchAliases } : {}),
      })),
      hint: "Call harness_describe(resource_type='<type>') for full details including listFilterFields, bodySchema, diagnosticHint, and relatedResources.",
    };
  }

  /** Search resource types by keyword â€” matches type, display name, toolset, description. */
  searchResources(query: string): Array<{ type: string; name: string; toolset: string; ops: string[]; description: string }> {
    const q = query.toLowerCase();
    const results: Array<{ type: string; name: string; toolset: string; ops: string[]; description: string; score: number }> = [];

    for (const def of this.resourceMap.values()) {
      let score = 0;
      const toolsetName = this.toolsets.find((t) => t.resources.includes(def))?.name ?? "";

      if (def.resourceType.toLowerCase() === q) score = 100;
      else if (def.searchAliases?.some(a => a.toLowerCase() === q)) score = 95;
      else if (def.searchAliases?.some(a => a.toLowerCase().includes(q) || q.includes(a.toLowerCase()))) score = 90;
      else if (def.resourceType.toLowerCase().includes(q)) score = 80;
      else if (def.displayName.toLowerCase().includes(q)) score = 60;
      else if (toolsetName.toLowerCase().includes(q)) score = 40;
      else if (def.description.toLowerCase().includes(q)) score = 20;

      if (score > 0) {
        const ops = [
          ...Object.keys(def.operations),
          ...Object.keys(def.executeActions ?? {}),
        ];
        results.push({
          type: def.resourceType,
          name: def.displayName,
          toolset: toolsetName,
          ops,
          description: def.description,
          score,
        });
      }
    }

    return results
      .sort((a, b) => b.score - a.score)
      .map(({ score, ...rest }) => rest);
  }

  /**
   * Catalog limited to one consolidated-tool operation. CRUD entries omit operation lists
   * (support is implied). `execute` includes each type's action names. `searchTerm` and
   * `toolset` intersect with that set; the unfiltered summary stays on `describeSummary`.
   */
  describeByOperation(filter: {
    operation: OperationName | "execute";
    toolset?: string;
    searchTerm?: string;
  }): Record<string, unknown> {
    const resolvedToolsetTargets = filter.toolset
      ? (TOOLSET_GROUP_ALIASES[filter.toolset] ?? [TOOLSET_ALIASES[filter.toolset] ?? filter.toolset])
      : undefined;
    const matchedToolsetNames = resolvedToolsetTargets
      ? new Set(this.toolsets.filter((ts) => resolvedToolsetTargets.includes(ts.name)).map((ts) => ts.name))
      : undefined;
    if (filter.toolset && (!matchedToolsetNames || matchedToolsetNames.size === 0)) {
      const available = this.toolsets.map((ts) => ts.name);
      return {
        error: `Unknown toolset "${filter.toolset}". Available: ${available.join(", ")}`,
        available_toolsets: available,
      };
    }

    const ranked = filter.searchTerm
      ? new Map(this.searchResources(filter.searchTerm).map((result, index) => [result.type, index]))
      : undefined;
    const matches: Array<{ entry: Record<string, unknown> & { type: string }; rank: number }> = [];
    for (const ts of this.toolsets) {
      if (matchedToolsetNames && !matchedToolsetNames.has(ts.name)) continue;
      for (const resource of ts.resources) {
        if (ranked && !ranked.has(resource.resourceType)) continue;
        const actions = resource.executeActions ? Object.keys(resource.executeActions) : [];
        const supports = filter.operation === "execute"
          ? actions.length > 0
          : resource.operations[filter.operation] !== undefined;
        if (!supports) continue;
        matches.push({
          entry: {
            type: resource.resourceType,
            name: resource.displayName,
            toolset: ts.name,
            ...(resource.searchAliases?.length ? { aliases: resource.searchAliases } : {}),
            ...(filter.operation === "execute" ? { actions } : {}),
          },
          rank: ranked?.get(resource.resourceType) ?? 0,
        });
      }
    }
    if (ranked) {
      matches.sort((a, b) => a.rank - b.rank || a.entry.type.localeCompare(b.entry.type));
    }
    const resource_types = matches.map((m) => m.entry);

    const emptySearch = Boolean(filter.searchTerm) && resource_types.length === 0;
    return {
      operation: filter.operation,
      ...(filter.toolset ? { toolset: filter.toolset } : {}),
      ...(filter.searchTerm ? { search_term: filter.searchTerm, total_results: resource_types.length } : {}),
      total_resource_types: resource_types.length,
      resource_types,
      hint: emptySearch
        ? "No matches found. Try a broader term, or call harness_describe with no arguments to see all resource types."
        : "Call harness_describe(resource_type='<type>') for full details including fields, scopes, and action schemas.",
    };
  }

  /** Get compact summary â€” one line per resource type, ~15 tokens each. */
  describeSummary(): Record<string, unknown> {
    const resource_types = [];
    for (const ts of this.toolsets) {
      for (const r of ts.resources) {
        const ops = Object.keys(r.operations);
        if (r.executeActions) {
          ops.push(...Object.keys(r.executeActions));
        }
        resource_types.push({
          type: r.resourceType,
          name: r.displayName,
          toolset: ts.name,
          ops,
          ...(r.searchAliases?.length ? { aliases: r.searchAliases } : {}),
        });
      }
    }
    return {
      total_resource_types: this.resourceMap.size,
      total_toolsets: this.toolsets.length,
      resource_types,
      hint: "Call harness_describe(resource_type='<type>') for full details including diagnosticHint and executeHint.",
    };
  }
}
