import { encodePathSegment } from "../../utils/path.js";
import { randomUUID } from "node:crypto";
import YAML from "yaml";
import type { ToolsetDefinition, ParamsSchema, EndpointSpec, BodySchema, BodyFieldSpec, PreflightContext } from "../types.js";
import {
  passthrough,
  ngExtract,
  chaosPageExtract,
  chaosHeatmapExtract,
  chaosScannedRiskGetExtract,
  chaosExperimentListExtract,
  chaosInputSetListExtract,
  chaosAppMapPageExtract,
  chaosOnboardingListExtract,
  chaosPipelineOnboardingListExtract,
  chaosProbeListExtract,
  chaosApmRecommendationsExtract,
  chaosApmQueriesExtract,
  chaosApmComparatorExtract,
  chaosApmCreateExtract,
  chaosInfraListExtract,
  chaosK8sInfraListExtract,
  chaosLoadTestListExtract,
  chaosLoadTestExtract,
  chaosLoadTestRunListExtract,
  chaosLoadTestRunExtract,
  chaosLoadTestRunStatusExtract,
  chaosLoadTestRunLiveMetricsExtract,
  chaosHarConvertExtract,
  chaosServiceListExtract,
  chaosHubListExtract,
  chaosMetadataListExtract,
  chaosDashboardListExtract,
  chaosGuardConditionListExtract,
  chaosGuardRuleListExtract,
  chaosDRTestListExtract,
  sdPageExtract,
  sdV2PageExtract,
  sdTrafficListExtract,
  sdServiceConnectionsExtract,
  sdServiceDependenciesExtract,
  chaosRunTimeInputsExtract,
  chaosActionExtract,
  chaosComponentVarExtract,
  chaosProbesInRunExtract,
  chaosEnvironmentsListExtract,
} from "../extractors.js";
import {
  validateLiveMetricsInput,
  LIVE_SERIES_INPUT_KEY,
  type LiveSeriesFetch,
} from "../loadtest-live.js";
import {
  descToolsetChaos,
  // Resource descriptions
  descChaosExperiment, descChaosExperimentRun, descChaosProbe,
  descChaosExperimentTemplate, descChaosExperimentVariable,
  descChaosInfrastructure, descChaosLoadtest, descChaosService, descChaosK8sInfrastructure, descChaosEnabledInfrastructure,
  descChaosHub, descChaosFault, descChaosFaultExperimentRun, descChaosFaultTemplate,
  descChaosProbeTemplate, descChaosActionTemplate,
  descChaosHubFault, descChaosEnvironment,
  descChaosApplicationMap,
  descDiscoveredNetworkMap,
  descChaosGuardCondition, descChaosGuardRule,
  descChaosRecommendation, descChaosRisk,
  descChaosAction, descChaosProbeInRun,
  descChaosDRTest, descChaosComponentVariable,
  // Operation descriptions
  descListExperiments, descGetExperiment,
  descGetExperimentRun,
  descListProbes, descGetProbe, descCreateProbe,
  descListExperimentTemplates, descGetExperimentTemplate, descDeleteExperimentTemplate,
  descListExperimentVariables, descGetComponentVariable, descCreateExperiment,
  descListLinuxInfra,
  descListLoadtests, descGetLoadtest, descCreateLoadtest, descUpdateLoadtest, descDeleteLoadtest,
  descListChaosServices, descGetChaosService, descDeleteChaosService, descCreateChaosService, descUpdateChaosService,
  descChaosServiceEnvironmentIds, descChaosServiceInfrastructureIds,
  descChaosServiceTags, descChaosServiceIncludeAllScope,
  descChaosServiceProbeIds, descChaosServiceOnboardingIdFilter,
  descListChaosServiceExperimentRuns, descListChaosServiceLoadTests,
  descChaosServiceSearch,
  descChaosServiceIdentity,
  descBodyChaosServiceCreate, descBodyChaosServiceUpdate,
  descChaosServiceName, descChaosServiceDescription, descChaosServiceTagsBody,
  descChaosServiceExternalServiceId, descChaosServiceAgentId,
  descChaosServiceEnvironmentId, descChaosServiceInfrastructureId,
  descChaosServiceInfrastructureType, descChaosServiceOnboardingId,
  descChaosServiceLinkedDiscoveredService,
  descChaosServiceProbes,
  descCustomService, descListCustomServices, descGetCustomService, descCreateCustomService,
  descBodyCustomServiceCreate, descCustomServiceIdentity, descCustomServiceName,
  descCustomServiceType, descCustomServiceRepoURL, descCustomServiceModule, descCustomServiceSpec,
  descUpdateCustomService, descBodyCustomServiceUpdate,
  descCustomServiceTypeFilter, descCustomServiceCategoryFilter,
  descChaosServiceProbesUpdate,
  descListK8sInfra, descGetK8sInfra, descCreateK8sInfra, descListChaosEnabledInfra,
  descBodyK8sInfraCreate, descK8sInfraIdentityCreate, descK8sInfraNameCreate,
  descK8sInfraEnvironmentIdCreate, descK8sInfraInfraIdCreate, descK8sInfraConnectorIdCreate,
  descK8sInfraNamespaceCreate, descK8sInfraServiceAccountCreate, descK8sInfraScopeCreate,
  descK8sInfraTypeCreate, descK8sInfraAiEnabledCreate,
  descListHubs, descGetHub, descCreateHub, descUpdateHub, descDeleteHub,
  descListFaults, descGetFault,
  descListFaultTemplates, descGetFaultTemplate, descDeleteFaultTemplate,
  descListProbeTemplates, descGetProbeTemplate, descDeleteProbeTemplate,
  descListActionTemplates, descGetActionTemplate, descDeleteActionTemplate,
  descListHubFaults, descListChaosEnvironments,
  descListApplicationMaps, descGetApplicationMap,
  descAppMapSearch, descAppMapEnvironmentId, descAppMapInfraId,
  descAppMapAll, descAppMapMinimal,
  descListDiscoveredNetworkMaps, descSDNetworkMapSearch,
  descListDiscoveredServiceConnections, descListDiscoveredServiceDependencies,
  descListDiscoveredServiceTraffic, descGetTrafficEdgeFaultParams, descListTrafficBuckets,
  descListGuardConditions, descGetGuardCondition, descDeleteGuardCondition,
  descListGuardRules, descGetGuardRule, descDeleteGuardRule,
  descListRecommendations, descGetRecommendation,
  descListRisks, descGetRisk,
  descListDRTests,
  descDeleteProbe, descGetProbeManifest,
  descListProbesInRun,
  descGetFaultVariables, descGetFaultYaml, descListFaultExperimentRuns, descDeleteFault,
  descListActions, descGetAction, descGetActionManifest, descDeleteAction,
  descCreateAction, descBodyActionCreate, descActionName, descActionIdentityCreate,
  descActionEntityTypeCreate, descActionInfraTypeCreate, descActionPropertiesBody,
  descActionDurationShorthand, descActionDescriptionCreate, descActionTagsCreate,
  descActionVariablesBody, descActionRunPropertiesBody, descActionInputsBody,
  // Action descriptions
  descRunExperiment, descStopExperiment, descDeleteExperiment,
  descEnableProbe, descVerifyProbe,
  descRecommendApmProbe, descListApmProbeQueries, descRecommendApmComparator, descCreateApmProbe,
  descBodyRecommendApm, descBodyListApmQueries, descBodyRecommendApmComparator, descBodyCreateApm,
  descApmComparatorProbeId,
  descApmConnectorRef, descApmConnectorRefs, descApmListConnectorRefs, descApmPrompt, descApmTopK,
  descApmServiceId, descApmGcp, descApmQueryLimit, descApmQueryOffset, descApmQuery, descApmProbeName,
  descApmProbeId, descApmDirection, descApmAggregation, descApmResultField,
  descApmApplicationName, descApmLookback, descApmDurationInMin, descApmComparator,
  descApmCreateProbes,
  descCreateFromTemplate,
  descListRevisions, descListExperimentTemplateRevisions, descGetVariables, descGetYaml, descCompareRevisions,
  descRunLoadtest, descStopLoadtest, descCheckK8sHealth, descEstimateWorkers, descConvertHar,
  descEnableGuardRule,
  descGetProbeTemplateVariables,
  descListActionTemplateRevisions, descGetActionTemplateVariables, descCompareActionTemplateRevisions,
  // Body schema descriptions
  descBodyExperimentRun, descBodyNoBody, descBodyExperimentCreate,
  descBodyCreateFromTemplate, descBodyLoadtestDefinition, descBodyEstimateWorkers, descBodyConvertHar,
  descConvertHarToolType, descConvertHarContent,
  descBodyProbeEnable, descBodyProbeVerify, descBodyProbesInRun, descBodyProbeCreate,
  // Field descriptions
  descInputsetIdentity, descRuntimeInputs,
  descHubIdentity, descInfraType,
  descExperimentName, descExperimentIdentity, descInfraRef,
  descExperimentId, descInfraStatus,
  descLoadtestName, descLoadtestType,
  descLoadtestIdentity, descLoadtestDescription, descLoadtestTags,
  descLoadtestEnvId, descLoadtestInfraId, descLoadtestManagedInfra, descLoadtestManagedInfraUpdate, descLoadtestTargetType,
  descLoadtestTargetUrl, descLoadtestScript, descLoadtestUsers,
  descLoadtestDurationSec, descLoadtestRampUpSec, descLoadtestWorkerCount,
  descLoadtestScriptSource, descLoadtestScriptImage,
  descLoadtestScriptEntrypoint, descLoadtestLoadArgs, descLoadtestImagePullSecret,
  descLoadtestHostUrl, descLoadtestRpsLimit, descLoadtestIterations, descLoadtestEnvVars,
  descLoadtestProperties, descLoadtestThresholds,
  descLoadtestCleanupPolicy, descLoadtestResources,
  descEstimateToolType, descEstimateTargetUsers, descEstimateTargetRps,
  descEstimateResources, descEstimateHeadroom, descEstimateLoadTestIdentity,
  descChaosLoadtestRun, descListLoadtestRuns, descGetLoadtestRun,
  descGetRunAIInsights, descGenerateRunAIInsights,
  descRunStatus, descRunLiveMetrics, descRunLiveSince, descRunLiveMaxPoints, descRunLiveMaxEndpoints,
  descRunLoadtestId, descRunStatusFilter, descRunSearch, descRunId, descRunAIInsightsLoadTestIdentity,
  descHubIdentityExact, descHubName, descHubNameUpdate,
  descHubDescription, descHubDescriptionUpdate,
  descHubTags, descHubTagsReplace,
  descConnectorRef, descRepoName, descRepoBranch,
  descHubSearch, descIncludeAllScope,
  descTemplateSearch, descSortField, descSortAsc,
  descTags, descInfrastructure, descTemplateIdentity,
  descRevision, descRevision1, descRevision2, descRevisionToCompare,
  descFaultType, descFaultCategory, descFaultPermissions, descFaultIsEnterprise,
  descImportType, descExperimentDescription, descExperimentTags,
  descEntityTypeProbe, descEntityTypeAction,
  descEntityTypeFault, descPermissionsRequiredEnum, descOnlyTemplatisedFaults,
  descEnvironmentId, descK8sInfraStatus, descIncludeLegacyInfra, descSearchK8sInfra,
  descChaosEnabledInfraType, descInfraScope, descInfraAiEnabled,
  descSearchTermEnv, descSortEnv, descEnvironmentType,
  descGuardSearch, descGuardInfraType, descGuardTags, descGuardEnabled,
  descExperimentRunIdStop, descNotifyId, descForce,
  descIsEnabledFlag, descIsBulkUpdate, descVerifyFlag,
  descExperimentRunIds, descNotifyIds,
  descFaultIdentityParam, descIsEnterpriseFilter,
  descFaultSearch, descFaultListType, descFaultListInfraType, descFaultListInfrastructure,
  descFaultListTags, descFaultListCategory, descFaultListSortField, descFaultListSortAscending,
  descIsEnterpriseYaml, descIsEnterpriseVars, descIsEnterpriseRuns,
  descActionIdentityParam, descSearchActionsParam, descHubIdentityActions,
  descExperimentVariablesParam, descTasksParam,
  descEnvironmentIdCreate, descInfraIdCreate,
  descAccountIdBody, descOrgIdBody, descProjectIdBody,
  descSearchExperiments, descExperimentInfraId, descExperimentEnvironmentId, descExperimentIds,
  descExperimentStartDate, descExperimentEndDate,
  descExperimentTargetNetworkMapIds, descExperimentMyExperiments, descExperimentExcludeAutomation,
  descSearchProbes, descProbeIds, descProbeSortField,
  descProbeIdField, descProbeNameField, descProbePropertiesField, descRunPropertiesField,
  descDRTestSort,
  descCreateDRTest,
  descBodyDRTestCreate,
  descDRTestName,
  descDRTestIdentifier,
  descDRTestDescription,
  descDRTestObjective,
  descDRTestTags,
  // Input set descriptions
  descChaosInputSet, descListInputSets, descGetInputSet,
  descCreateInputSet, descUpdateInputSet, descDeleteInputSet,
  descInputSetIdentityField, descInputSetName, descInputSetDescription,
  descInputSetSpec, descIsIdentity,
  // Component variable descriptions
  descComponentType, descComponentIdentifier, descComponentHubReference,
  // Experiment create field descriptions
  descExperimentManifest, descExperimentInfraType, descExperimentInfraIdCreate, descExperimentCronSyntax,
  descExperimentIdUUID,
  // Service Discovery
  descSDAgentIdentity, descSDEnvironmentId, descSDAgentListEnvironmentId, descSDFetchAll, descSDAgentDiagnostic,
  descDiscoveredAgent, descListDiscoveredAgents, descDiscoveredAgentSearch,
  descDiscoveredNamespace, descListDiscoveredNamespaces, descSDNamespaceNameFilter,
  descDiscoveredService, descListDiscoveredServices, descSDNamespaceFilter, descSDSearchFilter,
  // Scanned Risks / Risk Rules / Risk Scans (chaos-manager v3)
  descScannedRisk, descChaosRiskRule, descChaosRiskScan,
  descListScannedRisks, descGetScannedRisk, descListScannedRiskOccurrences, descSummarizeScannedRisksByService,
  descListRiskRules, descGetRiskRule, descCreateRiskRule, descUpdateRiskRule, descDeleteRiskRule,
  descBodyRiskRuleCreate, descBodyRiskRuleUpdate,
  descRiskRuleIdentity, descRiskRuleName, descRiskRuleDescription, descRiskRuleTags,
  descRiskRuleSeverity, descRiskRuleCategory, descRiskRuleSpec, descRiskRuleCustomOnly,
  descRiskRuleIncludeInPassiveScan,
  descListRiskScans, descGetRiskScan, descCreateRiskScan, descUpdateRiskScan, descDeleteRiskScan,
  descRetryRiskScan, descAbortRiskScan,
  descSubmitRiskScanFindings, descBodySubmitRiskScanFindings, descRiskScanFindings, descRiskScanDetectionMethod,
  descGetRiskScanReport, descGetRiskScanReportDownload, descGetRiskScanHeatmap,
  descBodyRiskScanCreate, descBodyRiskScanUpdate,
  descRiskScanIdentity, descRiskScanName, descRiskScanDescription, descRiskScanTags,
  descRiskScanType, descRiskScanSource,
  descScannedRiskSeverity, descScannedRiskRuleId, descScannedRiskValidationType,
  descScannedRiskServiceIdentity, descScannedRiskScanType,
  descRiskEnvironmentIdentity, descRiskAgentIdentity, descRiskPipelineIdentity, descRiskRepoURL, descRiskScanStatus,
  descRiskSearch, descRiskSortField, descRiskSortAscending, descRiskTags, descRiskIncludeAllScope,
  descRiskStartTime, descRiskEndTime,
  descRiskRuleDataSource, descRiskRuleIsSystem, descHeatmapSearch,
  descListMetadata, descBodyListMetadata, descMetadataIdentifiers, descMetadataSearch,
  descMetadataSortField, descMetadataSortAscending, descMetadataTags,
  descUpdateExperimentCron, descBodyUpdateExperimentCron, descCronExperimentIds, descCronAction, descCronSyntax,
  descChaosDashboard, descListDashboards, descGetDashboard, descUpdateDashboard, descBodyDashboardUpdate,
  descDashboardSearch, descDashboardCategory, descDashboardFavourite, descDashboardTags,
  descDashboardSortField, descDashboardIsFavourite, descDashboardTagsBody,
  descChaosImageRegistry, descGetImageRegistry, descCreateImageRegistry, descUpdateImageRegistry, descResolveImageRegistry,
  descBodyImageRegistry, descBodyImageRegistryUpdate, descImageRegistryServer, descImageRegistryAccount, descImageRegistryInfraId,
  descImageRegistryPrivate, descImageRegistrySecretName, descImageRegistryDefault, descImageRegistryAllowOverride,
  descImageRegistryUseCustomImages, descImageRegistryCustomImages, descImageRegistryCustomImagesUpdate,
  descImageRegistryPrivateUpdate, descImageRegistryDefaultUpdate, descImageRegistryAllowOverrideUpdate, descImageRegistryUseCustomImagesUpdate,
  descImageRegistryArtifactType, descImageRegistryArtifactTypeUpdate,
  descImageRegistryConnectorRef, descImageRegistryConnectorSpec, descImageRegistryConnectorSpecUpdate,
  descUpdateExperiment, descBodyExperimentTemplateWrite, descUpdateAction,
  descTemplateEntityWrite, descUpdateK8sInfra, descDeleteK8sInfra, descGetK8sInfraYaml, descK8sInfraById,
  descMachineInfraWrite, descChaosOnboarding, descCreateOnboarding, descGetOnboardingStats, descChaosPipelineOnboarding,
  descGuardConditionWrite, descGuardRuleWrite,
} from "./chaos-descriptions.js";

/**
 * Chaos API base path.
 * REST endpoints live under rest/v2/ (experiments, probes) and rest/ (templates).
 * Load test endpoints live under v1/.
 */
const CHAOS = "/chaos/manager/api";

/** Load test API uses a separate service path per v1 Go server. */
const CHAOS_LOADTEST = "/loadTest/manager/api";

/**
 * Service Discovery API base path. SD is a Chaos sub-feature backed by a
 * separate `servicediscovery` service behind the Harness gateway.
 * Endpoints expose Kubernetes inventory + eBPF-derived network edges
 * collected by an SD agent running inside the user's cluster.
 */
const SD = "/gateway/servicediscovery/api/v1";
const SD_V2 = "/gateway/servicediscovery/api/v2";
const CUSTOM_DISCOVERY_AGENT = "custom-discovery-agent";

/** Chaos scope override — Chaos REST API uses organizationIdentifier (not orgIdentifier). */
const CHAOS_SCOPE = { org: "organizationIdentifier" } as const;

/** Reject a discovered_service execute call before it leaves without an environment. */
function requireDiscoveredServiceEnvironment(input: Record<string, unknown>): void {
  const value = input.environment_id;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      "Missing required param(s) for discovered_service: environment_id. " +
        'Pass it via params (e.g. params: { environment_id: "..." }).',
    );
  }
}

const sdEnvironmentParam = {
  name: "environment_id",
  required: true,
  description: descSDEnvironmentId,
};

/** template_id and hub_identity are required on every experiment-template call except list and list_revisions. */
const experimentTemplateParams = {
  fields: [
    { name: "template_id", required: true, description: "Template identity. Pass as resource_id or params.template_id." },
    { name: "hub_identity", required: true, description: "hubIdentity from the same list row. Pass as params.hub_identity." },
  ],
} satisfies ParamsSchema;

/** Compact projection for chaos_loadtest list items — keeps cheap discriminator
 * scalars (toolType/targetType/scriptSource/infraType/cleanupPolicy) that the
 * generic compactItems() whitelist in utils/compact.ts would otherwise drop
 * (it only matches the literal key "type", not "toolType"/"targetType"), while
 * still excluding heavy fields (toolConfig, yaml, variables, envVars, recentRuns). */
function compactLoadTest(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "loadtestId", "uniqueId", "identity", "name", "description", "tags",
    "environmentIdentifier", "infraIdentifier", "infraType", "targetType", "managedInfra",
    "toolType", "scriptSource", "cleanupPolicy", "latestRevisionIdentifier",
    "createdAt", "updatedAt", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

/** Compact projection for chaos_loadtest_run list items — keeps aiInsights,
 * toolType and the tunables, which the generic compactItems() whitelist drops. */
function compactLoadTestRun(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "run_id", "uniqueId", "identity", "name", "runSequence",
    "loadTestIdentity", "loadTestName", "toolType", "targetType",
    "status", "managedInfra", "infraPreparation", "errorCode", "errorMessage",
    "thresholdVerdict", "isAIUsed", "aiInsights",
    "targetUsers", "durationSeconds", "workerCount",
    "startedAt", "finishedAt", "createdAt", "updatedAt", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

/** Compact projection for discovered_agent list items — keeps serviceCount/
 * networkMapCount (STEP 1 of chaos_service create shows these) which the
 * generic compactItems() whitelist in utils/compact.ts would otherwise drop. */
function compactDiscoveredAgent(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "identity", "name", "description", "tags", "environmentIdentifier",
    "serviceCount", "networkMapCount", "installationType",
    "createdAt", "updatedAt", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

// Generic compact drops hubIdentity, environmentID, and infraID (they do not
// match the *Id / *Identifier whitelist). Later gets need those exact fields.
function compactExperimentTemplate(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "identity", "name", "description", "tags", "hubIdentity",
    "revision", "infraType", "isDefault", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function compactK8sInfra(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "identity", "name", "description", "tags", "environmentID", "infraID", "status",
    "isChaosEnabled", "infraType", "infraScope", "createdAt", "updatedAt", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

function optionalText(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = String(value).trim();
  return text === "" ? undefined : text;
}

function stringList(value: unknown): string[] | undefined {
  if (value == null || value === "") return undefined;
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

const LINKED_DISCOVERED_SERVICE_KEYS = new Set([
  "agent_id", "agentId",
  "environment_id", "environmentId",
  "external_id", "externalId",
]);

function valueIsSet(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim() !== "";
  return true;
}

// "absent" leaves the stored link unchanged. "clear" is {} or the three known
// id fields all blank, with no other key set, and removes the link on update.
// A discovered-service record or a typo such as agentID is not a clear.
function linkedDiscoveredService(value: unknown): "absent" | "clear" | Record<string, string> {
  if (value == null) return "absent";
  if (typeof value !== "object" || Array.isArray(value)) return "absent";
  const linked = value as Record<string, unknown>;
  const agentId = optionalText(linked.agent_id ?? linked.agentId);
  const environmentId = optionalText(linked.environment_id ?? linked.environmentId);
  const externalId = optionalText(linked.external_id ?? linked.externalId);
  const unrecognized = Object.keys(linked).some(
    (key) => !LINKED_DISCOVERED_SERVICE_KEYS.has(key) && valueIsSet(linked[key]),
  );
  if (!agentId && !environmentId && !externalId && !unrecognized) return "clear";
  if (!agentId || !environmentId || !externalId) {
    const missing = [
      !agentId ? "agent_id" : "",
      !environmentId ? "environment_id" : "",
      !externalId ? "external_id" : "",
    ].filter(Boolean);
    throw new Error(
      `linked_discovered_service requires agent_id, environment_id, and external_id. Missing: ${missing.join(", ")}.`,
    );
  }
  return { agentId, environmentId, externalId };
}

function linkedDiscoveredServiceBody(value: unknown, allowClear: boolean): Record<string, unknown> {
  const linked = linkedDiscoveredService(value);
  if (linked === "absent" || (linked === "clear" && !allowClear)) return {};
  if (linked === "clear") return { linkedDiscoveredService: {} };
  return { linkedDiscoveredService: linked };
}

/**
 * A CodeRepository chaos service is the only one that may omit infrastructure,
 * and only when agent_id is the custom discovery agent. Every other service
 * must send both identifiers so an update cannot clear its mapping.
 */
function assertChaosServiceInfrastructure(
  agentId: string | undefined,
  environmentId: string | undefined,
  infrastructureId: string | undefined,
): void {
  if (agentId === CUSTOM_DISCOVERY_AGENT) {
    if (Boolean(environmentId) !== Boolean(infrastructureId)) {
      throw new Error(
        "environment_id and infrastructure_id must both be set or both omitted for a CodeRepository service (agent_id custom-discovery-agent).",
      );
    }
    return;
  }
  const missing = [
    !environmentId ? "environment_id" : "",
    !infrastructureId ? "infrastructure_id" : "",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(" and ")} required for a chaos service. Omit both only for a CodeRepository service with agent_id ${CUSTOM_DISCOVERY_AGENT}.`,
    );
  }
}

function buildCustomServiceBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  const type = optionalText(b.type) ?? "";
  const specInput = b.spec;
  const specRecord = specInput && typeof specInput === "object" && !Array.isArray(specInput)
    ? specInput as Record<string, unknown>
    : undefined;
  let spec: Record<string, unknown> | undefined;
  if (type === "CodeRepository") {
    const nested = specRecord?.codeRepository;
    const nestedRecord = nested && typeof nested === "object" && !Array.isArray(nested)
      ? nested as Record<string, unknown>
      : undefined;
    const repoURL = optionalText(b.repo_url ?? b.repoURL ?? nestedRecord?.repoURL ?? nestedRecord?.repo_url);
    if (!repoURL) {
      throw new Error("repo_url is required when type is CodeRepository");
    }
    spec = {
      codeRepository: {
        repoURL,
        module: optionalText(b.module ?? nestedRecord?.module) ?? ".",
      },
    };
  } else if (specRecord) {
    spec = specRecord;
  } else if (type) {
    throw new Error(`spec is required when type is ${type}`);
  }
  const tags = stringList(b.tags);
  return {
    ...(optionalText(b.identity) ? { identity: optionalText(b.identity) } : {}),
    ...(optionalText(b.name) ? { name: optionalText(b.name) } : {}),
    ...(type ? { type } : {}),
    ...(optionalText(b.description) ? { description: optionalText(b.description) } : {}),
    ...(tags ? { tags } : {}),
    ...(spec ? { spec } : {}),
  };
}

/**
 * PUT /api/v2/services/{identity} replaces name, description, tags, type and spec.
 * The identity belongs on the path, not in the body, and the API requires name and type.
 */
function buildCustomServiceUpdateBody(input: Record<string, unknown>): Record<string, unknown> {
  const { identity: _identity, ...body } = buildCustomServiceBody(input);
  if (!body.name) throw new Error("name is required to update a custom service");
  if (!body.type) throw new Error("type is required to update a custom service");
  return body;
}

/**
 * Parse input.body when LLMs double-serialize it as a JSON string instead of an object.
 * Fails loudly on malformed JSON so callers' defaults can never silently produce a
 * phantom write to Harness (see CLAUDE.md "Fail Loudly" rule).
 */
function coerceBody(input: Record<string, unknown>): Record<string, unknown> {
  const raw = input.body ?? input;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Invalid JSON in 'body': ${detail}. Pass 'body' as an object or a valid JSON-encoded string.`,
      );
    }
  }
  return raw as Record<string, unknown>;
}

const APM_PROBE_TIMEOUT_MS = 120_000;
const MAX_APM_CONNECTORS = 5;
const MAX_APM_PROBES_PER_CREATE = 25;

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStringList(value: unknown): string[] {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function apmGcpTarget(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const g = value as Record<string, unknown>;
  const serviceAccountKeyRef = trimString(g.service_account_key_ref ?? g.serviceAccountKeyRef);
  if (!serviceAccountKeyRef) {
    throw new Error("gcp.service_account_key_ref is required for GCP Cloud Monitoring.");
  }
  const projectId = trimString(g.project_id ?? g.projectId);
  return { serviceAccountKeyRef, ...(projectId ? { projectId } : {}) };
}

function apmConnectorSources(body: Record<string, unknown>): Array<Record<string, unknown>> {
  const shorthand = trimString(body.connector_ref ?? body.connectorRef);
  const raw = body.connector_refs ?? body.connectorRefs;
  if (shorthand && raw != null) {
    throw new Error("send either connector_ref or connector_refs, not both");
  }
  if (shorthand) return [{ connectorRef: shorthand }];
  if (raw == null) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  return items.map((item, i) => {
    if (typeof item === "string") {
      const connectorRef = item.trim();
      if (!connectorRef) throw new Error(`connector_refs[${i}] is empty`);
      return { connectorRef };
    }
    if (!item || typeof item !== "object") {
      throw new Error(`connector_refs[${i}] must be a string or { connector_ref, queries? }`);
    }
    const rec = item as Record<string, unknown>;
    const connectorRef = trimString(rec.connector_ref ?? rec.connectorRef);
    if (!connectorRef) throw new Error(`connector_refs[${i}].connector_ref is required`);
    const queries = asStringList(rec.queries);
    return queries.length > 0 ? { connectorRef, queries } : { connectorRef };
  });
}

function buildApmRecommendBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  const prompt = trimString(b.prompt);
  if (!prompt) throw new Error("prompt is required: the natural-language check to rank queries against.");
  const sources = apmConnectorSources(b);
  const gcp = apmGcpTarget(b.gcp);
  if (sources.length === 0 && !gcp) {
    throw new Error("connector_ref (or connector_refs or gcp) is required.");
  }
  const total = sources.length + (gcp ? 1 : 0);
  if (total > MAX_APM_CONNECTORS) {
    throw new Error(`at most ${MAX_APM_CONNECTORS} connectors per request (gcp counts as one).`);
  }
  const topKRaw = b.top_k ?? b.topK;
  const topK = typeof topKRaw === "number" ? topKRaw : topKRaw != null && topKRaw !== "" ? Number(topKRaw) : undefined;
  if (topK != null && (!Number.isInteger(topK) || topK < 1 || topK > 10)) {
    throw new Error("top_k must be an integer from 1 to 10.");
  }
  const serviceId = trimString(b.service_id ?? b.serviceId);
  const body: Record<string, unknown> = { prompt };
  if (sources.length === 1 && !("queries" in sources[0]!) && !gcp) {
    body.connectorRef = sources[0]!.connectorRef;
  } else if (sources.length > 0) {
    body.connectorRefs = sources;
  }
  if (gcp) body.gcp = gcp;
  if (serviceId) body.serviceId = serviceId;
  if (topK != null) body.topK = topK;
  return body;
}

function apmConnectorRefList(value: unknown): string[] {
  if (value == null || value === "") return [];
  if (!Array.isArray(value) && typeof value !== "string") {
    throw new Error("connector_refs must be a string or an array of non-empty strings");
  }
  const items = Array.isArray(value) ? value : value.split(",");
  return items.map((item, i) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(`connector_refs[${i}] must be a non-empty string`);
    }
    return item.trim();
  });
}

function buildApmListQueriesBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  const shorthand = trimString(b.connector_ref ?? b.connectorRef);
  const refs = apmConnectorRefList(b.connector_refs ?? b.connectorRefs);
  if (shorthand && refs.length > 0) {
    throw new Error("send either connector_ref or connector_refs, not both");
  }
  const connectorRefs = shorthand ? [shorthand] : refs;
  if (connectorRefs.length === 0) throw new Error("connector_ref (or connector_refs) is required.");
  if (connectorRefs.length > MAX_APM_CONNECTORS) {
    throw new Error(`at most ${MAX_APM_CONNECTORS} connectors per request.`);
  }
  const rawOffset = b.offset;
  if (rawOffset != null && rawOffset !== "") {
    if (typeof rawOffset !== "number" && typeof rawOffset !== "string") {
      throw new Error("offset must be a non-negative integer.");
    }
    const offset = typeof rawOffset === "number" ? rawOffset : Number(rawOffset);
    if (!Number.isInteger(offset) || offset < 0) {
      throw new Error("offset must be a non-negative integer.");
    }
  }
  return connectorRefs.length === 1
    ? { connectorRef: connectorRefs[0] }
    : { connectorRefs };
}

function buildApmComparatorBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  const probeId = trimString(b?.probe_id ?? b?.probeId);
  if (!probeId) throw new Error("probe_id is required: use the identifier of an existing APM probe.");
  if (b.lookback != null && typeof b.lookback !== "string") {
    throw new Error('lookback must be a duration string, e.g. "1h".');
  }
  const lookback = trimString(b.lookback);
  return { probeId, ...(lookback ? { lookback } : {}) };
}

function apmCreateProbeItem(raw: Record<string, unknown>, index: number): Record<string, unknown> {
  const name = trimString(raw.name);
  const query = trimString(raw.query);
  const connectorRef = trimString(raw.connector_ref ?? raw.connectorRef);
  const gcp = raw.gcp != null ? apmGcpTarget(raw.gcp) : undefined;
  if (!name) throw new Error(`probes[${index}].name is required`);
  if (!query) throw new Error(`probes[${index}].query is required`);
  if (!connectorRef && !gcp) throw new Error(`probes[${index}].connector_ref (or gcp) is required`);
  const probeId = trimString(raw.probe_id ?? raw.probeId);
  const description = trimString(raw.description);
  const tags = asStringList(raw.tags);
  const direction = trimString(raw.direction);
  const lookback = trimString(raw.lookback);
  const applicationName = trimString(raw.application_name ?? raw.applicationName);
  const resultField = trimString(raw.result_field ?? raw.resultField);
  const aggregation = trimString(raw.aggregation);
  const durationRaw = raw.duration_in_min ?? raw.durationInMin;
  const durationInMin = typeof durationRaw === "number" ? durationRaw : durationRaw != null && durationRaw !== "" ? Number(durationRaw) : undefined;
  const infrastructureType = trimString(raw.infrastructure_type ?? raw.infrastructureType);
  const item: Record<string, unknown> = { name, query };
  if (connectorRef) item.connectorRef = connectorRef;
  if (gcp) item.gcp = gcp;
  if (probeId) item.probeId = probeId;
  if (description) item.description = description;
  if (tags.length > 0) item.tags = tags;
  if (raw.comparator != null) item.comparator = raw.comparator;
  if (direction) item.direction = direction;
  if (lookback) item.lookback = lookback;
  if (applicationName) item.applicationName = applicationName;
  if (resultField) item.resultField = resultField;
  if (aggregation) item.aggregation = aggregation;
  if (durationInMin != null) {
    if (!Number.isInteger(durationInMin) || durationInMin < 1) {
      throw new Error(`probes[${index}].duration_in_min must be an integer >= 1`);
    }
    item.durationInMin = durationInMin;
  }
  if (infrastructureType) item.infrastructureType = infrastructureType;
  if (raw.run_properties != null || raw.runProperties != null) {
    item.runProperties = raw.run_properties ?? raw.runProperties;
  }
  return item;
}

function parseJsonBody(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Invalid JSON in 'body': ${detail}. Pass 'body' as an object, array, or a valid JSON-encoded string.`,
    );
  }
}

function buildApmCreateBody(input: Record<string, unknown>): Record<string, unknown>[] {
  const parsed = parseJsonBody(input.body ?? input);
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).probes)
      ? (parsed as Record<string, unknown>).probes as unknown[]
      : [parsed];
  if (items.length === 0) throw new Error("at least one probe is required (name + query + connector_ref).");
  if (items.length > MAX_APM_PROBES_PER_CREATE) {
    throw new Error(`at most ${MAX_APM_PROBES_PER_CREATE} probes per request.`);
  }
  return items.map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`probes[${i}] must be an object`);
    }
    return apmCreateProbeItem(item as Record<string, unknown>, i);
  });
}

const MAX_RISK_SCAN_FINDINGS = 100;
const RISK_RULE_BODY_FIELDS: BodyFieldSpec[] = [
  { name: "name", type: "string", required: true, description: descRiskRuleName },
  { name: "description", type: "string", required: false, description: descRiskRuleDescription },
  { name: "tags", type: "array", required: false, itemType: "string", description: descRiskRuleTags },
  { name: "severity", type: "string", required: true, description: descRiskRuleSeverity },
  { name: "category", type: "string", required: true, description: descRiskRuleCategory },
  { name: "spec", type: "object", required: true, description: descRiskRuleSpec },
];

const RISK_RULE_DATA_SOURCES = ["SourceCode", "ApplicationManifest"] as const;
const DEFAULT_RISK_RULE_DATA_SOURCE = "SourceCode";
const RISK_RULE_IDENTITY_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const RISK_RULE_PROMPT_LIST_LIMIT = 10;
const RISK_RULE_PROMPT_ENTRY_LIMIT = 500;

function isRiskRuleDataSource(value: unknown): value is (typeof RISK_RULE_DATA_SOURCES)[number] {
  return typeof value === "string" && (RISK_RULE_DATA_SOURCES as readonly string[]).includes(value);
}

/**
 * Validates spec.dataSource. Create passes defaultWhenOmitted so a missing
 * value becomes SourceCode. Update does not: an omitted value is rejected
 * so an ApplicationManifest rule is not rewritten to SourceCode.
 */
function riskRuleDataSource(value: unknown, defaultWhenOmitted: boolean): string[] {
  const dataSource = value ?? (defaultWhenOmitted ? [DEFAULT_RISK_RULE_DATA_SOURCE] : undefined);
  const source = Array.isArray(dataSource) && dataSource.length === 1 ? dataSource[0] : undefined;
  if (!isRiskRuleDataSource(source)) {
    throw new Error('spec.dataSource must be exactly ["SourceCode"] or ["ApplicationManifest"].');
  }
  return [source];
}

/**
 * prompt.do and prompt.outcome are required; prompt.dont is optional.
 * Each list holds at most 10 entries of 500 characters.
 */
function riskRulePromptList(value: unknown, field: string, required: boolean): void {
  if (value == null) {
    if (required) throw new Error(`${field} must list at least one entry.`);
    return;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array of strings.`);
  }
  if (required && value.length === 0) {
    throw new Error(`${field} must list at least one entry.`);
  }
  if (value.length > RISK_RULE_PROMPT_LIST_LIMIT) {
    throw new Error(`${field} holds at most ${RISK_RULE_PROMPT_LIST_LIMIT} entries.`);
  }
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`${field} entries must be non-empty strings.`);
    }
    if (entry.length > RISK_RULE_PROMPT_ENTRY_LIMIT) {
      throw new Error(`${field} entries must be at most ${RISK_RULE_PROMPT_ENTRY_LIMIT} characters.`);
    }
  }
}

/** Builds the mutable part of a custom risk rule. defaultDataSource is create-only. */
function buildRiskRuleBody(
  b: Record<string, unknown>,
  options: { defaultDataSource?: boolean } = {},
): Record<string, unknown> {
  const missing = ["name", "severity", "category", "spec"].filter((k) => b[k] == null || b[k] === "");
  if (missing.length > 0) {
    throw new Error(`Missing required field(s): ${missing.join(", ")}.`);
  }
  if (typeof b.spec !== "object" || b.spec == null || Array.isArray(b.spec)) {
    throw new Error("spec must be an object.");
  }
  const spec: Record<string, unknown> = { ...(b.spec as Record<string, unknown>) };
  const dataSource = riskRuleDataSource(spec.dataSource, options.defaultDataSource === true);
  if (!Array.isArray(spec.faults) || spec.faults.length === 0) {
    throw new Error("spec.faults must list at least one chaos fault that can prove the risk (e.g. pod-network-latency).");
  }
  if (typeof spec.prompt !== "object" || spec.prompt == null || Array.isArray(spec.prompt)) {
    throw new Error("spec.prompt must include non-empty do and outcome lists.");
  }
  const prompt = spec.prompt as Record<string, unknown>;
  riskRulePromptList(prompt.do, "spec.prompt.do", true);
  riskRulePromptList(prompt.dont, "spec.prompt.dont", false);
  riskRulePromptList(prompt.outcome, "spec.prompt.outcome", true);
  // The list filter is include_in_passive_scan. Accept that key inside spec and
  // send the camelCase field the API stores. Null is not a boolean.
  if ("include_in_passive_scan" in spec) {
    spec.includeInPassiveScan = spec.include_in_passive_scan;
    delete spec.include_in_passive_scan;
  }
  if (spec.includeInPassiveScan !== undefined && typeof spec.includeInPassiveScan !== "boolean") {
    throw new Error("spec.includeInPassiveScan must be a boolean. Omit it to leave the rule out of the passive scan.");
  }
  return {
    name: b.name,
    ...(b.description != null ? { description: b.description } : {}),
    ...(b.tags != null ? { tags: b.tags } : {}),
    severity: b.severity,
    category: b.category,
    spec: { ...spec, dataSource },
  };
}

/** Matches tool_type case-insensitively and returns the canonical casing. */
function normalizeLoadTestToolType(value: unknown): "Locust" | "JMeter" | "K6" {
  if (value == null || value === "") {
    throw new Error("tool_type is required: 'Locust', 'JMeter', or 'K6'.");
  }
  const toolType = (["Locust", "JMeter", "K6"] as const).find(
    (t) => t.toLowerCase() === String(value).trim().toLowerCase(),
  );
  if (!toolType) {
    throw new Error(`tool_type '${String(value)}' must be 'Locust', 'JMeter', or 'K6'.`);
  }
  return toolType;
}

/**
 * Adds snake_case copies of required fields so the registry's required-field
 * check passes. They are non-enumerable, so they are not serialized.
 */
function withRequiredFieldAliases(
  body: Record<string, unknown>,
  aliases: Record<string, unknown>,
): Record<string, unknown> {
  for (const [key, value] of Object.entries(aliases)) {
    Object.defineProperty(body, key, { value, enumerable: false });
  }
  return body;
}

/**
 * The backend expects harContent as base64. JSON text (starts with "{") or an
 * object is encoded here; any other string is sent as-is.
 */
function encodeHarContent(value: unknown): string {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      "har_content is required: pass the HAR file's JSON text (or object), or its base64 encoding.",
    );
  }
  const trimmed = value.trim();
  return trimmed.startsWith("{") ? Buffer.from(trimmed, "utf8").toString("base64") : trimmed;
}

/**
 * Detects whether a chaos experiment identifier looks like the internal UUID
 * (e.g. "ef9199b6-0248-4c0b-9d63-9176bf2b7123") rather than a human-readable
 * identity slug. Used to auto-default `is_identity` for chaos_experiment.run
 * and chaos_experiment_variable.list so callers who only have the UUID
 * (the only shape harness_list/harness_get ever return for chaos_experiment)
 * don't need to know to pass is_identity=false explicitly.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function looksLikeExperimentUuid(id: unknown): boolean {
  return typeof id === "string" && UUID_RE.test(id);
}

const METADATA_SORT_FIELDS = ["name", "lastUpdated", "experimentName", "lastExecuted", "createdAt"];
const DASHBOARD_SORT_FIELDS = ["name", "lastUpdated", "createdAt"];

function listMetadataAction(path: string): EndpointSpec & { actionDescription: string } {
  return {
    method: "POST",
    path,
    operationPolicy: { risk: "read", retryPolicy: "safe" },
    // Scope is already on the query string. The metadata body is only { identifiers }.
    skipScopeBodyInjection: true,
    queryParams: {
      page: "page",
      limit: "limit",
      search: "search",
      sort_field: "sortField",
      sort_ascending: "sortAscending",
      tags: "tags",
      include_all_scope: "includeAllScope",
    },
    defaultQueryParams: { page: "0", limit: "15" },
    bodyBuilder: (input) => {
      const b = coerceBody(input);
      const raw = b.identifiers ?? input.identifiers;
      if (raw == null || raw === "") return {};
      const identifiers = Array.isArray(raw)
        ? raw.map(String).filter(Boolean)
        : String(raw).split(",").map((id) => id.trim()).filter(Boolean);
      return identifiers.length > 0 ? { identifiers } : {};
    },
    responseExtractor: chaosMetadataListExtract,
    actionDescription: descListMetadata,
    bodySchema: {
      description: descBodyListMetadata,
      fields: [
        { name: "identifiers", type: "array", required: false, itemType: "string", description: descMetadataIdentifiers },
      ],
    },
    paramsSchema: {
      fields: [
        { name: "page", required: false, description: "Page number (0-indexed). Default 0." },
        { name: "limit", required: false, description: "Page size. Default 15, maximum 100." },
        { name: "search", required: false, description: descMetadataSearch },
        { name: "sort_field", required: false, description: `${descMetadataSortField} Valid: ${METADATA_SORT_FIELDS.join(", ")}.` },
        { name: "sort_ascending", required: false, description: descMetadataSortAscending },
        { name: "tags", required: false, description: descMetadataTags },
        { name: "include_all_scope", required: false, description: descIncludeAllScope },
        { name: "identifiers", required: false, description: descMetadataIdentifiers },
      ],
    } satisfies ParamsSchema,
  };
}

const CRON_ACTIONS: Record<string, "Enable" | "Disable" | "Update"> = {
  enable: "Enable",
  disable: "Disable",
  update: "Update",
  Enable: "Enable",
  Disable: "Disable",
  Update: "Update",
};

function buildUpdateCronBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  const rawIds = b.experiment_ids ?? b.experimentIDs ?? input.experiment_ids;
  const experimentIDs = Array.isArray(rawIds)
    ? rawIds.map(String).filter(Boolean)
    : typeof rawIds === "string"
      ? rawIds.split(",").map((id) => id.trim()).filter(Boolean)
      : [];
  if (experimentIDs.length === 0) {
    throw new Error("experiment_ids is required (1-20 experiment IDs).");
  }
  if (experimentIDs.length > 20) {
    throw new Error("only 20 experiments can be updated at a time.");
  }
  const action = CRON_ACTIONS[String(b.action ?? "")];
  if (!action) {
    throw new Error("action is required. Valid values: Enable, Disable, Update.");
  }
  const cronSyntax = (b.cron_syntax ?? b.cronSyntax) as string | undefined;
  if (action === "Update" && !cronSyntax) {
    throw new Error("cron_syntax is required when action is Update.");
  }
  return {
    experimentIDs,
    action,
    ...(cronSyntax ? { cronSyntax } : {}),
  };
}

const IMAGE_REGISTRY_ARTIFACT_TYPES = new Set(["DockerRegistry", "Ecr", "GoogleArtifactRegistry", "Har"]);

function parseBool(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * Maps the MCP body onto imageregistries.CreateRequest / UpdateRequest.
 * mode "update" is a full replace: the API $sets every field, so omitted
 * bools and custom images are stored as false / empty.
 */
function buildImageRegistryBody(input: Record<string, unknown>, mode: "create" | "update" = "create"): Record<string, unknown> {
  const isUpdate = mode === "update";
  const b = coerceBody(input);
  const artifactTypeRaw = b.artifact_type !== undefined ? b.artifact_type : b.artifactType;
  const artifactTypeProvided = artifactTypeRaw !== undefined;
  const artifactType = artifactTypeProvided ? String(artifactTypeRaw) : "";
  if (isUpdate && !artifactTypeProvided) {
    throw new Error(
      "artifact_type is required on update. Copy it from the get response, or send an empty string when that document has no connector. Omitting it clears connector mode and stores a legacy registry.",
    );
  }
  if (artifactType !== "" && !IMAGE_REGISTRY_ARTIFACT_TYPES.has(artifactType)) {
    throw new Error(`invalid artifact_type: ${artifactType}. Valid: DockerRegistry, Ecr, GoogleArtifactRegistry, Har.`);
  }
  const registryServer = (b.registry_server ?? b.registryServer) as string | undefined;
  const registryAccount = (b.registry_account ?? b.registryAccount) as string | undefined;
  const connectorRef = (b.connector_ref ?? b.connectorRef) as string | undefined;
  const specRaw = (b.connector_spec ?? b.connectorSpec) as Record<string, unknown> | undefined;
  const connectorSpec: Record<string, unknown> = {};
  if (specRaw && typeof specRaw === "object") {
    if (specRaw.region != null) connectorSpec.region = specRaw.region;
    const hostname = specRaw.registryHostname ?? specRaw.registry_hostname;
    if (hostname != null) connectorSpec.registryHostname = hostname;
    if (specRaw.project != null) connectorSpec.project = specRaw.project;
    if (specRaw.repository != null) connectorSpec.repository = specRaw.repository;
  }
  if (artifactType !== "") {
    if (!connectorRef) throw new Error("connector_ref is required when artifact_type is set.");
    if (artifactType === "Ecr" && !connectorSpec.region) {
      throw new Error("connector_spec.region is required for Ecr.");
    }
    if (
      artifactType === "GoogleArtifactRegistry" &&
      (!connectorSpec.registryHostname || !connectorSpec.project || !connectorSpec.repository)
    ) {
      throw new Error("connector_spec.registryHostname, project, and repository are required for GoogleArtifactRegistry.");
    }
  } else if (!registryServer || !registryAccount) {
    throw new Error("registry_server and registry_account are required when artifact_type is empty.");
  }

  const imagesRaw = (b.custom_images ?? b.customImages) as Record<string, unknown> | undefined;
  const customImages: Record<string, unknown> = {};
  if (imagesRaw && typeof imagesRaw === "object") {
    const logWatcher = imagesRaw.logWatcher ?? imagesRaw.log_watcher;
    const ddcrLib = imagesRaw.ddcrLib ?? imagesRaw.ddcr_lib;
    const ddcrFault = imagesRaw.ddcrFault ?? imagesRaw.ddcr_fault;
    const loadTestRunner = imagesRaw.loadTestRunner ?? imagesRaw.load_test_runner;
    if (logWatcher != null) customImages.logWatcher = logWatcher;
    if (imagesRaw.ddcr != null) customImages.ddcr = imagesRaw.ddcr;
    if (ddcrLib != null) customImages.ddcrLib = ddcrLib;
    if (ddcrFault != null) customImages.ddcrFault = ddcrFault;
    if (loadTestRunner != null) customImages.loadTestRunner = loadTestRunner;
  }
  const infraID = (b.infra_id ?? b.infraID ?? input.infra_id) as string | undefined;
  const isPrivate = b.is_private ?? b.isPrivate;
  const isDefault = b.is_default ?? b.isDefault;
  const allowChildOverride = b.allow_child_override ?? b.allowChildOverride;
  const useCustomImages = b.use_custom_images ?? b.useCustomImages;
  const secretName = b.secret_name ?? b.secretName;

  // toDefaultCreateRequest / toDefaultUpdateRequest drop InfraID, so a default
  // write with an infra id persists the scope singleton and leaves the infra doc.
  if (parseBool(isDefault) && infraID) {
    throw new Error(
      "is_default cannot be combined with infra_id. The API drops infra_id when is_default is true and writes the account, org, or project singleton. Omit infra_id to store the platform default, or omit is_default to write that infrastructure's registry.",
    );
  }

  if (isUpdate) {
    const missing: string[] = [];
    if (isPrivate === undefined) missing.push("is_private");
    if (allowChildOverride === undefined) missing.push("allow_child_override");
    if (useCustomImages === undefined) missing.push("use_custom_images");
    if (isDefault === undefined) missing.push("is_default");
    if (imagesRaw == null || typeof imagesRaw !== "object" || Array.isArray(imagesRaw)) missing.push("custom_images");
    if (missing.length > 0) {
      throw new Error(
        `update replaces every stored image-registry field. Missing ${missing.join(", ")}. Get the registry and send the current document back with your changes.`,
      );
    }
    if (parseBool(isPrivate) && (secretName == null || secretName === "")) {
      throw new Error("secret_name is required when is_private is true, because update replaces the pull secret.");
    }
  }

  const customImagesBody = Object.keys(customImages).length > 0 ? customImages : {};
  return {
    ...(registryServer != null ? { registryServer } : {}),
    ...(registryAccount != null ? { registryAccount } : {}),
    ...(infraID ? { infraID } : {}),
    ...(isPrivate !== undefined || isUpdate ? { isPrivate: parseBool(isPrivate) } : {}),
    ...(secretName != null ? { secretName } : {}),
    ...(isDefault !== undefined || isUpdate ? { isDefault: parseBool(isDefault) } : {}),
    ...(allowChildOverride !== undefined || isUpdate ? { allowChildOverride: parseBool(allowChildOverride) } : {}),
    ...(useCustomImages !== undefined || isUpdate ? { useCustomImages: parseBool(useCustomImages) } : {}),
    ...(Object.keys(customImages).length > 0 || isUpdate ? { customImages: customImagesBody } : {}),
    ...(isUpdate || artifactType !== "" ? { artifactType } : {}),
    ...(connectorRef ? { connectorRef } : {}),
    ...(Object.keys(connectorSpec).length > 0 ? { connectorSpec } : {}),
  };
}

function compactDashboard(item: Record<string, unknown>): Record<string, unknown> {
  const slim: Record<string, unknown> = {};
  for (const key of [
    "identity", "name", "description", "tags", "category", "isFavourite", "dashboardID",
    "createdAt", "updatedAt", "openInHarness",
  ]) {
    if (item[key] !== undefined) slim[key] = item[key];
  }
  return slim;
}

const imageRegistryBodyFields: BodySchema["fields"] = [
  { name: "registry_server", type: "string", required: false, description: descImageRegistryServer },
  { name: "registry_account", type: "string", required: false, description: descImageRegistryAccount },
  { name: "infra_id", type: "string", required: false, description: descImageRegistryInfraId },
  { name: "is_private", type: "boolean", required: false, description: descImageRegistryPrivate },
  { name: "secret_name", type: "string", required: false, description: descImageRegistrySecretName },
  { name: "is_default", type: "boolean", required: false, description: descImageRegistryDefault },
  { name: "allow_child_override", type: "boolean", required: false, description: descImageRegistryAllowOverride },
  { name: "use_custom_images", type: "boolean", required: false, description: descImageRegistryUseCustomImages },
  { name: "custom_images", type: "object", required: false, description: descImageRegistryCustomImages },
  { name: "artifact_type", type: "string", required: false, description: descImageRegistryArtifactType },
  { name: "connector_ref", type: "string", required: false, description: descImageRegistryConnectorRef },
  { name: "connector_spec", type: "object", required: false, description: descImageRegistryConnectorSpec },
];

const imageRegistryBodySchema: BodySchema = {
  description: descBodyImageRegistry,
  fields: imageRegistryBodyFields,
};

const imageRegistryUpdateSchema: BodySchema = {
  description: descBodyImageRegistryUpdate,
  fields: [
    { name: "registry_server", type: "string", required: false, description: descImageRegistryServer },
    { name: "registry_account", type: "string", required: false, description: descImageRegistryAccount },
    { name: "infra_id", type: "string", required: false, description: descImageRegistryInfraId },
    { name: "isPrivate", type: "boolean", required: true, description: descImageRegistryPrivateUpdate },
    { name: "secret_name", type: "string", required: false, description: descImageRegistrySecretName },
    { name: "isDefault", type: "boolean", required: true, description: descImageRegistryDefaultUpdate },
    { name: "allowChildOverride", type: "boolean", required: true, description: descImageRegistryAllowOverrideUpdate },
    { name: "useCustomImages", type: "boolean", required: true, description: descImageRegistryUseCustomImagesUpdate },
    { name: "customImages", type: "object", required: true, description: descImageRegistryCustomImagesUpdate },
    { name: "artifactType", type: "string", required: true, description: descImageRegistryArtifactTypeUpdate },
    { name: "connector_ref", type: "string", required: false, description: descImageRegistryConnectorRef },
    { name: "connector_spec", type: "object", required: false, description: descImageRegistryConnectorSpecUpdate },
  ],
};

const imageRegistryInfraParams: ParamsSchema = {
  fields: [
    { name: "infra_id", required: false, description: descImageRegistryInfraId },
  ],
};

function isBlank(value: unknown): boolean {
  return value == null || value === "";
}

function optionalNonBlankString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`${field} must be a non-empty string, got ${typeof value}`);
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return trimmed;
}

function toTagList(raw: unknown): string[] | undefined {
  if (raw == null) return undefined;
  return Array.isArray(raw)
    ? raw.map(String)
    : String(raw).split(",").map((tag) => tag.trim()).filter(Boolean);
}

function copyQueryField(input: Record<string, unknown>, body: Record<string, unknown>, field: string): void {
  if (input[field] === undefined && body[field] !== undefined) input[field] = body[field];
}

function buildHubTemplateBody(input: Record<string, unknown>, templateKind: "fault" | "probe" | "action"): Record<string, unknown> {
  const b = coerceBody(input);
  copyQueryField(input, b, "hub_identity");
  if (isBlank(b.identity)) b.identity = input.template_identity ?? input.template_id;
  const infraType = b.infra_type ?? b.infrastructure_type ?? b.infraType ?? b.infrastructureType;
  if (templateKind === "fault") b.infra_type = infraType;
  else b.infrastructure_type = infraType;
  const probeProperties = b.probe_properties ?? b.probeProperties;
  const actionProperties = b.action_properties ?? b.actionProperties;
  if (isBlank(input.hub_identity)) {
    throw new Error("hub_identity is required. List chaos_hub and pass that hub's identity. It is sent as the hubIdentity query param.");
  }
  const hints: Record<string, string> = {
    name: "template display name.",
    identity: "template slug, unique in the hub.",
    type: templateKind === "fault"
      ? "fault name such as pod-delete, from chaos_fault list."
      : templateKind === "probe"
        ? "probe type: httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe."
        : "delay, customScript, or container.",
  };
  if (templateKind === "fault") {
    hints.infra_type = "Kubernetes, KubernetesV2, Linux, or Windows.";
  } else {
    hints.infrastructure_type = "Kubernetes, KubernetesV2, Linux, Windows, CloudFoundry, or Container.";
  }
  explainMissing(b, hints);
  if (templateKind === "fault" && isBlank(b.spec)) {
    throw new Error("spec is required. Copy spec from chaos_fault_template get. faulttemplate.Spec is { chaos: { faultName, params }, target? }. { faults: [] } is a ChaosGuard fault_spec, not this object, and the API rejects it.");
  }
  if (templateKind === "probe" && isBlank(probeProperties)) {
    throw new Error("probe_properties is required. Copy probeProperties from chaos_probe_template get on update. On create, put the probe body under one key: httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe.");
  }
  if (templateKind === "action" && isBlank(actionProperties)) {
    throw new Error("action_properties is required. For delay this is { delayAction: { duration } }. Copy actionProperties from chaos_action_template get when updating.");
  }
  const tags = toTagList(b.tags);
  const spec = templateKind === "fault" ? faultTemplateSpec(b.spec) : undefined;
  const probeProps = templateKind === "probe" ? probeTemplateProperties(probeProperties) : undefined;
  return {
    name: b.name,
    identity: b.identity,
    type: b.type,
    ...(b.description ? { description: b.description } : {}),
    ...(tags ? { tags } : {}),
    ...(templateKind === "fault" ? { infraType } : { infrastructureType: infraType }),
    hubRef: b.hub_ref ?? b.hubRef ?? input.hub_identity,
    ...(spec ? { spec } : {}),
    ...(probeProps ? { probeProperties: probeProps } : {}),
    ...(actionProperties ? { actionProperties } : {}),
    ...(b.run_properties || b.runProperties ? { runProperties: b.run_properties ?? b.runProperties } : {}),
    ...(b.variables ? { variables: b.variables } : {}),
    ...(b.inputs ? { inputs: b.inputs } : {}),
  };
}

function explainMissing(b: Record<string, unknown>, hints: Record<string, string>): void {
  const missing = Object.keys(hints).filter((field) => isBlank(b[field]));
  if (missing.length === 0) return;
  const details = missing.map((field) => `${field} — ${hints[field]}`).join(" ");
  throw new Error(`Missing required field(s): ${missing.join(", ")}. ${details}`);
}

const GUARD_OPERATORS = new Set(["EQUAL_TO", "NOT_EQUAL_TO"]);
const RECURRENCE_TYPES = new Set(["Yearly", "Monthly", "Daily", "Weekly", "None"]);
const PROBE_TEMPLATE_KEYS = ["httpProbe", "cmdProbe", "promProbe", "k8sProbe", "sloProbe", "datadogProbe", "dynatraceProbe", "apmProbe", "containerProbe"];

function faultTemplateSpec(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("spec must be an object. Copy spec from chaos_fault_template get. faulttemplate.Spec is { chaos: { faultName, params }, target? }.");
  }
  const spec = raw as Record<string, unknown>;
  const chaos = spec.chaos;
  if (chaos == null || typeof chaos !== "object" || Array.isArray(chaos) || isBlank((chaos as Record<string, unknown>).faultName)) {
    throw new Error("spec.chaos.faultName is required. faulttemplate.Spec is { chaos: { faultName, params }, target? }. Copy spec from chaos_fault_template get. { faults: [] } is a ChaosGuard fault_spec and the API rejects it.");
  }
  return spec;
}

function probeTemplateProperties(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("probe_properties must be an object. Copy probeProperties from chaos_probe_template get. On create, put the probe body under httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe.");
  }
  const props = raw as Record<string, unknown>;
  const present = PROBE_TEMPLATE_KEYS.filter((key) => props[key] != null && typeof props[key] === "object");
  if (present.length !== 1) {
    throw new Error("probe_properties must contain exactly one of httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe. Copy probeProperties from chaos_probe_template get on update. On create, put the probe body under that key (httpProbe for an HTTP probe). Do not nest probeProperties inside probe_properties, and do not send a flat map such as { probeTimeout }.");
  }
  return props;
}

function toInfraScopeSpec(raw: unknown, field: "k8s_spec" | "machine_spec"): Record<string, unknown> {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(
      `${field} must be an object. Keep the body field named ${field}. Inside it the API reads infraSpec ({ operator: EQUAL_TO | NOT_EQUAL_TO, infraIds: string[] })${field === "k8s_spec" ? ", and optionally applicationSpec and chaosServiceAccountSpec" : ""}. infra_spec is sent as infraSpec, and infra_ids is sent as infraIds.`,
    );
  }
  const spec = raw as Record<string, unknown>;
  const infraSpec = spec.infraSpec ?? spec.infra_spec;
  if (infraSpec == null || typeof infraSpec !== "object" || Array.isArray(infraSpec)) {
    throw new Error(
      `${field}.infraSpec is required. Shape: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds: string[] }. ${field === "k8s_spec" ? "Optional siblings on k8s_spec: applicationSpec ({ operator, workloads }) and chaosServiceAccountSpec ({ operator, serviceAccounts })." : "Optional sibling on machine_spec: unverifiedProbe (ALLOWED or BLOCKED)."} A spec without infraSpec is stored empty.`,
    );
  }
  const infra = infraSpec as Record<string, unknown>;
  if (!GUARD_OPERATORS.has(String(infra.operator))) {
    throw new Error(`${field}.infraSpec.operator must be EQUAL_TO or NOT_EQUAL_TO.`);
  }
  const infraIds = infra.infraIds ?? infra.infra_ids;
  if (!Array.isArray(infraIds)) {
    throw new Error(`${field}.infraSpec.infraIds is required (a string array of environmentId/infraId values). infra_ids is accepted and sent as infraIds. A missing list is stored empty.`);
  }
  return {
    infraSpec: { operator: infra.operator, infraIds },
    ...(field === "k8s_spec" && (spec.applicationSpec || spec.application_spec)
      ? { applicationSpec: spec.applicationSpec ?? spec.application_spec }
      : {}),
    ...(field === "k8s_spec" && (spec.chaosServiceAccountSpec || spec.chaos_service_account_spec)
      ? { chaosServiceAccountSpec: spec.chaosServiceAccountSpec ?? spec.chaos_service_account_spec }
      : {}),
    ...(spec.unverifiedProbe || spec.unverified_probe
      ? { unverifiedProbe: spec.unverifiedProbe ?? spec.unverified_probe }
      : {}),
  };
}

function toTimeWindows(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      "time_windows must be a non-empty array. Each item uses timeZone (IANA name), startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Optional: endTime, duration, recurrence.spec.until, recurrence.spec.value. On update, copy timeWindows from chaos_guard_rule get. time_zone/start_time are accepted and sent as timeZone/startTime; a window without startTime is stored with startTime 0.",
    );
  }
  return raw.map((item, index) => {
    if (item == null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`time_windows[${index}] must be an object with timeZone, startTime, and recurrence.type.`);
    }
    const window = item as Record<string, unknown>;
    const timeZone = window.timeZone ?? window.time_zone;
    const startTime = window.startTime ?? window.start_time;
    const recurrenceRaw = window.recurrence;
    const recurrence = recurrenceRaw && typeof recurrenceRaw === "object" && !Array.isArray(recurrenceRaw)
      ? recurrenceRaw as Record<string, unknown>
      : undefined;
    const recurrenceType = recurrence?.type;
    if (isBlank(timeZone) || startTime == null || startTime === "" || startTime === 0 || isBlank(recurrenceType)) {
      throw new Error(
        `time_windows[${index}] needs timeZone, startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Optional recurrence.spec.until and recurrence.spec.value.`,
      );
    }
    if (!RECURRENCE_TYPES.has(String(recurrenceType))) {
      throw new Error(`time_windows[${index}].recurrence.type must be Yearly, Monthly, Daily, Weekly, or None.`);
    }
    const specRaw = recurrence?.spec;
    const spec = specRaw && typeof specRaw === "object" && !Array.isArray(specRaw)
      ? specRaw as Record<string, unknown>
      : undefined;
    return {
      timeZone,
      startTime,
      ...(window.duration ? { duration: window.duration } : {}),
      ...(window.endTime != null || window.end_time != null ? { endTime: window.endTime ?? window.end_time } : {}),
      recurrence: {
        type: recurrenceType,
        ...(spec ? { spec: { ...(spec.until != null ? { until: spec.until } : {}), ...(spec.value != null ? { value: spec.value } : {}) } } : {}),
      },
    };
  });
}

function buildGuardConditionBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  if (isBlank(b.condition_id)) b.condition_id = b.conditionId ?? input.condition_id;
  if (isBlank(b.infra_type)) b.infra_type = b.infraType;
  if (isBlank(b.fault_spec)) b.fault_spec = b.faultSpec;
  explainMissing(b, {
    condition_id: "slug you choose for this condition.",
    name: "display name.",
    infra_type: "Kubernetes, KubernetesV2, Linux, or Windows.",
    fault_spec: "{ operator: EQUAL_TO | NOT_EQUAL_TO, faults: [{ faultType: FAULT_NAME | FAULT_GROUP, name }] }. Fault names come from chaos_fault list.",
  });
  const faultSpec = b.fault_spec as Record<string, unknown>;
  if (!faultSpec || typeof faultSpec !== "object" || !GUARD_OPERATORS.has(String(faultSpec.operator))) {
    throw new Error("fault_spec.operator must be EQUAL_TO or NOT_EQUAL_TO. faults is a list of { faultType, name }.");
  }
  const tags = toTagList(b.tags);
  const k8sRaw = b.k8s_spec ?? b.k8sSpec;
  const machineRaw = b.machine_spec ?? b.machineSpec;
  const infraType = String(b.infra_type);
  if ((infraType === "Kubernetes" || infraType === "KubernetesV2") && !k8sRaw) {
    throw new Error("k8s_spec is required when infra_type is Kubernetes or KubernetesV2. Keep the field named k8s_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds: string[] }. infra_ids is accepted and sent as infraIds. Optional: applicationSpec and chaosServiceAccountSpec. A Kubernetes condition without k8s_spec is stored with a nil k8sSpec.");
  }
  if ((infraType === "Linux" || infraType === "Windows") && !machineRaw) {
    throw new Error("machine_spec is required when infra_type is Linux or Windows. Keep the field named machine_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds: string[] }. infra_ids is accepted and sent as infraIds. Optional: unverifiedProbe (ALLOWED or BLOCKED).");
  }
  return {
    conditionId: b.condition_id,
    name: b.name,
    infraType: b.infra_type,
    faultSpec,
    ...(b.description ? { description: b.description } : {}),
    ...(tags ? { tags } : {}),
    ...(k8sRaw ? { k8sSpec: toInfraScopeSpec(k8sRaw, "k8s_spec") } : {}),
    ...(machineRaw ? { machineSpec: toInfraScopeSpec(machineRaw, "machine_spec") } : {}),
  };
}

function buildGuardRuleBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  if (isBlank(b.rule_id)) b.rule_id = b.ruleId ?? input.rule_id;
  if (isBlank(b.user_group_ids)) b.user_group_ids = b.userGroupIds;
  if (isBlank(b.condition_ids)) b.condition_ids = b.conditionIds;
  if (isBlank(b.time_windows)) b.time_windows = b.timeWindows;
  explainMissing(b, {
    rule_id: "slug you choose. On update this is also the path id.",
    name: "display name.",
    user_group_ids: "Harness user group ids this rule applies to.",
    condition_ids: "chaos_guard_condition ids from chaos_guard_condition list.",
    time_windows: "non-empty list. Each item needs timeZone, startTime (unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None).",
  });
  const timeWindows = toTimeWindows(b.time_windows);
  const tags = toTagList(b.tags);
  return {
    ruleId: b.rule_id,
    name: b.name,
    userGroupIds: b.user_group_ids,
    conditionIds: b.condition_ids,
    timeWindows,
    ...(b.description ? { description: b.description } : {}),
    ...(tags ? { tags } : {}),
    ...(b.is_enabled != null || b.isEnabled != null ? { isEnabled: parseBool(b.is_enabled ?? b.isEnabled) } : {}),
  };
}

function buildExperimentWriteBody(input: Record<string, unknown>, mode: "create" | "update"): Record<string, unknown> {
  const b = coerceBody(input);
  if (isBlank(b.infra_type)) b.infra_type = b.infraType;
  if (isBlank(b.infra_id)) b.infra_id = b.infraId;
  if (mode === "update" && isBlank(b.experiment_id)) b.experiment_id = input.experiment_id;
  const hints: Record<string, string> = {
    name: "display name.",
    manifest: mode === "update"
      ? "full experiment JSON or YAML. Copy it from chaos_experiment get. An omitted manifest is stored empty."
      : "full experiment JSON or YAML string.",
    infra_type: "Kubernetes, KubernetesV2, Linux, or Windows.",
    infra_id: "from chaos_k8s_infrastructure or chaos_infrastructure. Kubernetes uses environmentId/infraId.",
  };
  if (mode === "create") hints.identity = "slug, unique in the project. Not the experiment UUID.";
  else hints.experiment_id = "path id. Slug, or the UUID from list (experimentId). A UUID sets is_identity to false.";
  explainMissing(b, hints);
  const tags = toTagList(b.tags);
  const infraType = b.infra_type;
  const infraId = b.infra_id;
  return {
    ...(mode === "create" ? { identity: b.identity } : {}),
    name: b.name,
    manifest: b.manifest,
    infraType,
    infraId,
    ...(b.experiment_id || b.experimentId ? { experimentId: b.experiment_id ?? b.experimentId } : {}),
    ...(b.description ? { description: b.description } : {}),
    ...(tags ? { tags } : {}),
    ...(b.cron_syntax || b.cronSyntax ? { cronSyntax: b.cron_syntax ?? b.cronSyntax } : {}),
    ...(b.is_single_run_cron != null || b.isSingleRunCronEnabled != null
      ? { isSingleRunCronEnabled: parseBool(b.is_single_run_cron ?? b.isSingleRunCronEnabled) }
      : {}),
    ...(b.experiment_type || b.experimentType ? { experimentType: b.experiment_type ?? b.experimentType } : {}),
    ...(b.validate_manifest != null || b.validateManifest != null
      ? { validateManifest: parseBool(b.validate_manifest ?? b.validateManifest) }
      : {}),
  };
}

function buildOnboardingBody(input: Record<string, unknown>): Record<string, unknown> {
  const b = coerceBody(input);
  if (isBlank(b.environmentRef)) b.environmentRef = b.environment_id ?? b.environment_ref;
  if (isBlank(b.infrastructureRef)) b.infrastructureRef = b.infra_id ?? b.infrastructure_ref;
  explainMissing(b, {
    environmentRef: "scoped Harness environment id from chaos_environment list. Keep an org. or account. prefix.",
    infrastructureRef: "Harness CD infrastructure id in that environment.",
    mode: "Manual or Automatic.",
  });
  const mode = String(b.mode);
  if (mode !== "Manual" && mode !== "Automatic") {
    throw new Error("mode must be Manual or Automatic.");
  }
  const manualMethod = b.manual_method ?? b.manualMethod;
  if (!isBlank(manualMethod) && manualMethod !== "NetworkMap" && manualMethod !== "Service") {
    throw new Error("manual_method must be NetworkMap or Service. Use it when mode is Manual.");
  }
  const serviceAccount = b.service_account ?? b.serviceAccount;
  const discovery = b.discoveryAdvanceConfiguration ?? b.discovery_advance_configuration;
  const chaosConfig = b.chaosAdvanceConfiguration ?? b.chaos_advance_configuration;
  return {
    environmentRef: b.environmentRef,
    infrastructureRef: b.infrastructureRef,
    mode,
    ...(serviceAccount ? { serviceAccount } : {}),
    ...(b.is_ai_enabled != null || b.isAIEnabled != null ? { isAIEnabled: parseBool(b.is_ai_enabled ?? b.isAIEnabled) } : {}),
    ...(manualMethod ? { manualMethod } : {}),
    ...(discovery ? { discoveryAdvanceConfiguration: discovery } : {}),
    ...(chaosConfig ? { chaosAdvanceConfiguration: chaosConfig } : {}),
  };
}

// ── Load test helpers ────────────────────────────────────────────────
// Since the loadTestManager variables migration, all tunables and custom env
// vars live under toolConfig.<tool>.tunables / toolConfig.<tool>.variables. The
// MCP keeps its LLM surface as ergonomic snake_case scalars and translates
// them into the nested toolConfig shape here, so agents never construct the
// nested map, base64, or YAML themselves.

// ── Shared env-var helper (K6 + JMeter) ──────────────────────────────
// Env vars and secret references live in `toolConfig.<tool>.envVars`.

// Reserved env-var names (case-insensitive). Mirrors
// loadTestManager/internal/domain/ReservedEnvVarNames (shared base set, all
// tools) + K6ReservedEnvVarNames (K6-only extras). The frontend list is at
// hce-saas/web/src/services/loadTest/loadTestVariables.ts:337-372.
const BASE_RESERVED_ENV_VAR_NAMES = new Set<string>([
  "RUN_ID", "LOAD_TEST_ID", "TARGET_USERS", "SPAWN_RATE", "SCRIPT_CONTENT_BASE64",
  "TARGET_URL", "ACCOUNT_ID", "ORG_ID", "PROJECT_ID", "ENV_ID", "DURATION_SECONDS",
  "CONTROL_PLANE_URL", "CONTROL_PLANE_TOKEN", "HARNESS_CUSTOM_VAR_NAMES",
  "METRICS_PUSH_INTERVAL", "INFRA_ID", "ACCESS_KEY", "TENANT_ID",
  "PYTHONPATH", "PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "HOSTNAME",
  "PWD", "LD_LIBRARY_PATH", "LD_PRELOAD", "TMPDIR", "TMP", "TEMP",
]);
const K6_EXTRA_RESERVED_ENV_VAR_NAMES = new Set<string>([
  "HOST_URL", "K6_VUS", "K6_DURATION", "K6_ITERATIONS", "K6_STAGES", "K6_RPS",
]);
const ENV_VAR_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

type EnvVarWire = { key: string; value: string; secret?: true };

// Build the HSM secret reference: account → "account.<id>", org → "org.<id>", project → "<id>".
// Matches the Harness UI convention (scope prefix encodes which secret manager the value lives in).
function buildSecretReference(secretId: string, scope: "account" | "org" | "project"): string {
  const prefix = scope === "account" ? "account." : scope === "org" ? "org." : "";
  return `secrets.getValue("${prefix}${secretId}")`;
}

// Validate + project the structured env_vars input into the wire shape K6/JMeter expect.
// Each entry sets exactly one of:
//   - { key, value }                              → literal env var
//   - { key, secret_id, secret_scope?: "..." }    → MCP builds the secrets.getValue(...) string
function buildEnvVars(raw: unknown, tool: "K6" | "JMeter"): EnvVarWire[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("env_vars must be an array of {key, value | secret_id, secret_scope?} entries.");
  }
  const seen = new Set<string>();
  return raw.map((entry, idx) => {
    const ev = entry as Record<string, unknown>;
    const key = ev.key as string | undefined;
    if (!key || typeof key !== "string") {
      throw new Error(`env_vars[${idx}].key is required.`);
    }
    if (!ENV_VAR_KEY_REGEX.test(key)) {
      throw new Error(
        `env_vars[${idx}].key '${key}' is invalid: must match /^[A-Za-z_][A-Za-z0-9_]*$/.`,
      );
    }
    const upper = key.toUpperCase();
    if (BASE_RESERVED_ENV_VAR_NAMES.has(upper) || (tool === "K6" && K6_EXTRA_RESERVED_ENV_VAR_NAMES.has(upper))) {
      throw new Error(
        `env_vars[${idx}].key '${key}' is a reserved name and cannot be used as a custom env var.`,
      );
    }
    if (seen.has(key)) {
      throw new Error(`env_vars[${idx}].key '${key}' is duplicated.`);
    }
    seen.add(key);

    const hasValue = ev.value != null;
    const hasSecretId = ev.secret_id != null;
    if (hasValue === hasSecretId) {
      throw new Error(
        `env_vars[${idx}] must set exactly one of 'value' (literal) or 'secret_id' (with optional secret_scope).`,
      );
    }
    if (hasSecretId) {
      const scopeRaw = (ev.secret_scope as string | undefined) ?? "project";
      if (scopeRaw !== "account" && scopeRaw !== "org" && scopeRaw !== "project") {
        throw new Error(
          `env_vars[${idx}].secret_scope '${scopeRaw}' must be 'account', 'org', or 'project'.`,
        );
      }
      return { key, value: buildSecretReference(ev.secret_id as string, scopeRaw), secret: true };
    }
    return { key, value: String(ev.value) };
  });
}

// Strip path/query/fragment, keep <protocol>//<host>. Mirrors K6LoadTestService's
// resolveBaseHost (web/src/services/loadTest/K6LoadTestService.ts:117-129).
function parseHostOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const u = new URL(rawUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return rawUrl;
  }
}

// Build the K6 `toolConfig.k6` block for script or image mode (UI mode deferred).
// Matches K6Spec + ScriptSpec in loadTestManager: mode +
// script{content|image|entrypoint|loadArgs|imagePullSecret} +
// tunables{targetUrl, targetUsers, durationSeconds, rampUpTimeSec, workerCount, hostUrl,
// iterations, rpsLimit} + envVars.
function buildK6ToolConfig(
  b: Record<string, unknown>,
  args: { scriptSource: string; script?: string; targetUrl?: string },
): Record<string, unknown> {
  const hostUrl =
    (b.host_url as string | undefined) ??
    (b.hostUrl as string | undefined) ??
    parseHostOrigin(args.targetUrl);
  const rpsLimit = b.rps_limit != null ? (b.rps_limit as number) : undefined;
  const iterations = b.iterations != null ? (b.iterations as number) : undefined;
  const envVars = buildEnvVars(b.env_vars, "K6");

  // Script/image artifact lives under `script`, not `scriptContent`/`customImage`.
  let mode: "script" | "image";
  const script: Record<string, unknown> = {};
  if (args.scriptSource === "image") {
    const scriptImage = (b.script_image ?? b.scriptImage) as string | undefined;
    if (scriptImage == null) {
      throw new Error("K6 image mode requires 'script_image'.");
    }
    mode = "image";
    script.image = scriptImage;
    const entrypoint = (b.script_entrypoint ?? b.scriptEntrypoint) as string | undefined;
    if (entrypoint != null) script.entrypoint = entrypoint;

    const loadArgs = (b.load_args ?? b.loadArgs) as string | undefined;
    if (loadArgs != null && loadArgs !== "") {
      validateLoadArgs(loadArgs);
      script.loadArgs = loadArgs;
    }

    const imagePullSecret = (b.image_pull_secret ?? b.imagePullSecret) as string | undefined;
    if (imagePullSecret != null && imagePullSecret !== "") {
      script.imagePullSecret = imagePullSecret;
    }
  } else {
    if (args.script == null) {
      throw new Error("K6 script mode requires 'script' (the raw JavaScript K6 source).");
    }
    // Mandatory client-side rule (matches Harness UI validateScriptContent).
    if (!args.script.includes("export default")) {
      throw new Error(
        "K6 script must export a default function (export default function ...).",
      );
    }
    mode = "script";
    script.content = Buffer.from(args.script, "utf8").toString("base64");
  }

  // Tunables live under `tunables`, not flat on the toolConfig object.
  const tunables: Record<string, unknown> = {};
  if (args.targetUrl != null) tunables.targetUrl = args.targetUrl;
  if (b.users != null) tunables.targetUsers = b.users;
  if (b.duration_sec != null) tunables.durationSeconds = b.duration_sec;
  if (b.ramp_up_sec != null) tunables.rampUpTimeSec = b.ramp_up_sec;
  if (b.worker_count != null) tunables.workerCount = b.worker_count;
  if (hostUrl) tunables.hostUrl = hostUrl;
  if (iterations != null && iterations > 0) tunables.iterations = iterations;
  // rpsLimit's sole authoring surface is tunables (loadTestManager k6.go);
  // options.rpsLimit is a legacy run-dispatch fallback only, never written here.
  if (rpsLimit != null && rpsLimit > 0) tunables.rpsLimit = rpsLimit;

  const toolConfig: Record<string, unknown> = { mode, script };
  if (Object.keys(tunables).length > 0) toolConfig.tunables = tunables;
  if (envVars.length > 0) toolConfig.envVars = envVars;
  return toolConfig;
}

// Reject known legacy/mistaken field names on chaos_loadtest create/update instead
// of silently ignoring them (Fail Loudly — see coerceBody above). 'scriptContent' /
// 'customImage' are old wire-shape names superseded by 'script' / 'script_image';
// 'inputs' belongs to chaos_probe, not chaos_loadtest.
const LEGACY_LOADTEST_KEYS = ["scriptContent", "customImage", "inputs"] as const;
function rejectLegacyLoadtestFields(b: Record<string, unknown>): void {
  for (const key of LEGACY_LOADTEST_KEYS) {
    if (b[key] !== undefined) {
      throw new Error(
        `'${key}' is not a supported chaos_loadtest field. Use 'script'/'script_image' instead of 'scriptContent'/'customImage'; 'inputs' is a chaos_probe field, not chaos_loadtest.`,
      );
    }
  }
}

// ── JMeter-specific helpers ──────────────────────────────────────────
// Matches JMeterSpec in loadTestManager/internal/domain/jmeter.go.

type JMeterProperty = { key: string; value: string; sendToEngines?: boolean };
type JMeterThreshold = { metric: string; stat?: string; operator: string; value: number; abortOnFail?: boolean };

const JMETER_THRESHOLD_METRICS = new Set(["response_time_ms", "error_rate_pct", "throughput_rps", "latency_ms"]);
const JMETER_THRESHOLD_OPERATORS = new Set(["<", "<=", ">", ">=", "==", "!="]);
const JMETER_STAT_REQUIRED_METRICS = new Set(["response_time_ms", "latency_ms"]);

// Validate + project the structured properties input into toolConfig.jmeter.properties[].
function buildJMeterProperties(raw: unknown): JMeterProperty[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("properties must be an array of {key, value, send_to_engines?} entries.");
  }
  return raw.map((entry, idx) => {
    const p = entry as Record<string, unknown>;
    const key = p.key as string | undefined;
    if (!key) {
      throw new Error(`properties[${idx}].key is required.`);
    }
    const out: JMeterProperty = { key, value: String(p.value ?? "") };
    if (typeof p.send_to_engines === "boolean") out.sendToEngines = p.send_to_engines;
    return out;
  });
}

// Validate + project the structured thresholds input into toolConfig.jmeter.thresholds[].
// Mirrors JMeterThreshold.validate() in loadTestManager/internal/domain/jmeter.go:245-256.
function buildJMeterThresholds(raw: unknown): JMeterThreshold[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("thresholds must be an array of {metric, stat?, operator, value, abort_on_fail?} entries.");
  }
  return raw.map((entry, idx) => {
    const t = entry as Record<string, unknown>;
    const metric = t.metric as string | undefined;
    if (!metric || !JMETER_THRESHOLD_METRICS.has(metric)) {
      throw new Error(`thresholds[${idx}].metric must be one of ${[...JMETER_THRESHOLD_METRICS].join(", ")}.`);
    }
    const operator = t.operator as string | undefined;
    if (!operator || !JMETER_THRESHOLD_OPERATORS.has(operator)) {
      throw new Error(`thresholds[${idx}].operator must be one of ${[...JMETER_THRESHOLD_OPERATORS].join(", ")}.`);
    }
    const stat = t.stat as string | undefined;
    if (JMETER_STAT_REQUIRED_METRICS.has(metric) && !stat) {
      throw new Error(`thresholds[${idx}]: metric '${metric}' requires 'stat' (e.g. p95, p99, avg, median, max).`);
    }
    if (t.value == null) {
      throw new Error(`thresholds[${idx}].value is required.`);
    }
    const out: JMeterThreshold = { metric, operator, value: t.value as number };
    if (stat) out.stat = stat;
    if (typeof t.abort_on_fail === "boolean") out.abortOnFail = t.abort_on_fail;
    return out;
  });
}

// Build the JMeter `toolConfig.jmeter` block for script or image mode.
// Matches JMeterSpec in loadTestManager/internal/domain/jmeter.go: mode + script{content|image|entrypoint}
// + tunables{workerCount} + properties[] + envVars[] + thresholds[].
function buildJMeterToolConfig(
  b: Record<string, unknown>,
  args: { scriptSource: string; script?: string },
): Record<string, unknown> {
  let mode: "script" | "image";
  const script: Record<string, unknown> = {};
  if (args.scriptSource === "image") {
    const scriptImage = (b.script_image ?? b.scriptImage) as string | undefined;
    if (scriptImage == null) {
      throw new Error("JMeter image mode requires 'script_image'.");
    }
    mode = "image";
    script.image = scriptImage;
    const entrypoint = (b.script_entrypoint ?? b.scriptEntrypoint) as string | undefined;
    if (entrypoint != null) script.entrypoint = entrypoint;

    const loadArgs = (b.load_args ?? b.loadArgs) as string | undefined;
    if (loadArgs != null && loadArgs !== "") {
      validateLoadArgs(loadArgs);
      script.loadArgs = loadArgs;
    }

    const imagePullSecret = (b.image_pull_secret ?? b.imagePullSecret) as string | undefined;
    if (imagePullSecret != null && imagePullSecret !== "") {
      script.imagePullSecret = imagePullSecret;
    }
  } else {
    if (args.script == null) {
      throw new Error("JMeter script mode requires 'script' (the raw .jmx/.xml plan text).");
    }
    mode = "script";
    script.content = Buffer.from(args.script, "utf8").toString("base64");
  }

  const toolConfig: Record<string, unknown> = { mode, script };

  if (b.worker_count != null) toolConfig.tunables = { workerCount: b.worker_count };

  const properties = buildJMeterProperties(b.properties);
  if (properties.length > 0) toolConfig.properties = properties;

  const envVars = buildEnvVars(b.env_vars, "JMeter");
  if (envVars.length > 0) toolConfig.envVars = envVars;

  const thresholds = buildJMeterThresholds(b.thresholds);
  if (thresholds.length > 0) toolConfig.thresholds = thresholds;

  return toolConfig;
}

// Validate the Locust/K6/JMeter load_args string. Mirrors ValidateLoadArgs in
// loadTestManager/internal/api/dto.go: semicolon-separated k=v pairs; keys
// must be non-empty, contain no whitespace, and not start with '-'.
function validateLoadArgs(loadArgs: string): void {
  for (const raw of loadArgs.split(";")) {
    const pair = raw.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = (eq >= 0 ? pair.slice(0, eq) : pair).trim();
    if (!key) throw new Error(`load_args: empty key in pair ${JSON.stringify(pair)}`);
    if (/[ \t]/.test(key)) {
      throw new Error(`load_args: key ${JSON.stringify(key)} must not contain spaces`);
    }
    if (key.startsWith("-")) {
      throw new Error(`load_args: key ${JSON.stringify(key)} must not start with '-'`);
    }
  }
}

// Build the Locust `toolConfig.locust` block for script or image mode. Matches
// LocustSpec + ScriptSpec in loadTestManager: mode +
// script{content|image|entrypoint|loadArgs|imagePullSecret} +
// tunables{targetUrl, targetUsers, spawnRate, rampUpTimeSec, durationSeconds, workerCount}.
// NOTE: Locust intentionally has no target_type guard (unlike K6/JMeter) —
// loadTestManager supports Locust script AND image mode on both Linux VM and
// Kubernetes infra (loadtest_handlers.go has no Locust kubernetes-only check).
// Do not add one here.
function buildLocustToolConfig(
  b: Record<string, unknown>,
  args: { scriptSource: string; script?: string; targetUrl?: string },
): Record<string, unknown> {
  let mode: "script" | "image";
  const script: Record<string, unknown> = {};
  if (args.scriptSource === "image") {
    const scriptImage = (b.script_image ?? b.scriptImage) as string | undefined;
    if (scriptImage == null) {
      throw new Error("Locust image mode requires 'script_image'.");
    }
    mode = "image";
    script.image = scriptImage;
    const entrypoint = (b.script_entrypoint ?? b.scriptEntrypoint) as string | undefined;
    if (entrypoint != null) script.entrypoint = entrypoint;

    const loadArgs = (b.load_args ?? b.loadArgs) as string | undefined;
    if (loadArgs != null && loadArgs !== "") {
      validateLoadArgs(loadArgs);
      script.loadArgs = loadArgs;
    }

    const imagePullSecret = (b.image_pull_secret ?? b.imagePullSecret) as string | undefined;
    if (imagePullSecret != null && imagePullSecret !== "") {
      script.imagePullSecret = imagePullSecret;
    }
  } else {
    if (args.script == null) {
      throw new Error("Locust script mode requires 'script' (the raw Python locustfile).");
    }
    mode = "script";
    script.content = Buffer.from(args.script, "utf8").toString("base64");
  }

  const tunables: Record<string, unknown> = {};
  if (args.targetUrl != null) tunables.targetUrl = args.targetUrl;
  if (b.users != null) tunables.targetUsers = b.users;
  if (b.spawn_rate != null) tunables.spawnRate = b.spawn_rate;
  if (b.duration_sec != null) tunables.durationSeconds = b.duration_sec;
  if (b.ramp_up_sec != null) tunables.rampUpTimeSec = b.ramp_up_sec;
  if (b.worker_count != null) tunables.workerCount = b.worker_count;

  const toolConfig: Record<string, unknown> = { mode, script };
  if (Object.keys(tunables).length > 0) toolConfig.tunables = tunables;
  return toolConfig;
}

function parseOptionalManagedInfra(b: Record<string, unknown>): boolean | undefined {
  const snake = b.managed_infra;
  const camel = b.managedInfra;
  if (snake !== undefined && camel !== undefined && snake !== camel) {
    throw new Error("Conflicting 'managed_infra' and 'managedInfra' values.");
  }
  const raw = snake !== undefined ? snake : camel;
  if (raw === undefined) return undefined;
  if (typeof raw !== "boolean") {
    throw new Error("'managed_infra' must be a boolean (true or false).");
  }
  return raw;
}

interface ParsedLoadtestStringField {
  provided: boolean;
  value: string | undefined;
}

function parseOptionalLoadtestStringField(
  b: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
): ParsedLoadtestStringField {
  const hasSnake = b[snakeKey] !== undefined;
  const hasCamel = b[camelKey] !== undefined;
  if (hasSnake && hasCamel && b[snakeKey] !== b[camelKey]) {
    throw new Error(`Conflicting '${snakeKey}' and '${camelKey}' values.`);
  }
  if (!hasSnake && !hasCamel) {
    return { provided: false, value: undefined };
  }
  const raw = hasSnake ? b[snakeKey] : b[camelKey];
  if (raw === null) {
    return { provided: false, value: undefined };
  }
  if (typeof raw !== "string") {
    throw new Error(`'${snakeKey}' must be a string.`);
  }
  const trimmed = raw.trim();
  return { provided: true, value: trimmed === "" ? undefined : trimmed };
}

function assertManagedInfraInputs(args: {
  targetTypeField: ParsedLoadtestStringField;
  envField: ParsedLoadtestStringField;
  infraField: ParsedLoadtestStringField;
  rawServiceRefs: unknown;
}): void {
  if (args.targetTypeField.provided && args.targetTypeField.value !== "kubernetes") {
    throw new Error(
      "managed_infra=true requires target_type='kubernetes' (Harness-managed infrastructure is Kubernetes-only).",
    );
  }
  if (args.envField.provided || args.infraField.provided) {
    throw new Error(
      "environment_id and infra_id must be omitted when managed_infra is true (Harness provides the infrastructure).",
    );
  }
  if (args.rawServiceRefs != null) {
    throw new Error(
      "service_references cannot be set when managed_infra is true (Harness-managed load tests do not link chaos_service references).",
    );
  }
}

const PREFETCHED_MANAGED_SWITCH = "_prefetched_loadtest_managed_switch";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizePromptToken(value: unknown, maxLen = 64): string {
  const oneLine = String(value).replace(/[\r\n\t]+/g, " ").trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
}

async function prefetchLoadtestManagedSwitch(ctx: PreflightContext): Promise<void> {
  delete ctx.input[PREFETCHED_MANAGED_SWITCH];
  const b = coerceBody(ctx.input);
  if (!isPlainObject(b) || (b.managed_infra !== true && b.managedInfra !== true)) return;
  const rawId = ctx.input.loadtest_id ?? ctx.input.resource_id;
  if (typeof rawId !== "string" || rawId.trim() === "") return;
  const getInput: Record<string, unknown> = { loadtest_id: rawId.trim() };
  if (ctx.input.org_id !== undefined) getInput.org_id = ctx.input.org_id;
  if (ctx.input.project_id !== undefined) getInput.project_id = ctx.input.project_id;
  const existing = await ctx.registry.dispatch(ctx.client, "chaos_loadtest", "get", getInput, ctx.signal);
  if (!isPlainObject(existing)) return;
  const cleared: string[] = [];
  if (typeof existing.environmentIdentifier === "string" && existing.environmentIdentifier.trim() !== "") {
    cleared.push(`environment_id=${sanitizePromptToken(existing.environmentIdentifier)}`);
  }
  if (typeof existing.infraIdentifier === "string" && existing.infraIdentifier.trim() !== "") {
    cleared.push(`infra_id=${sanitizePromptToken(existing.infraIdentifier)}`);
  }
  if (Array.isArray(existing.serviceReferences) && existing.serviceReferences.length > 0) {
    const shown = existing.serviceReferences.slice(0, 5).map((s) => sanitizePromptToken(s));
    const more = existing.serviceReferences.length > 5 ? ` (+${existing.serviceReferences.length - 5} more)` : "";
    cleared.push(`service_references=[${shown.join(", ")}]${more}`);
  }
  if (typeof existing.targetType === "string" && existing.targetType.trim() !== "" && existing.targetType !== "kubernetes") {
    cleared.push(`target_type=${sanitizePromptToken(existing.targetType)} -> kubernetes`);
  }
  ctx.input[PREFETCHED_MANAGED_SWITCH] = {
    alreadyManaged: existing.managedInfra === true,
    cleared,
  };
}

function buildLoadtestUpdateConfirmNote(input: Record<string, unknown>): string | undefined {
  const b = coerceBody(input);
  if (!isPlainObject(b) || (b.managed_infra !== true && b.managedInfra !== true)) return undefined;
  const prefetched = input[PREFETCHED_MANAGED_SWITCH];
  if (isPlainObject(prefetched)) {
    const cleared = Array.isArray(prefetched.cleared) ? (prefetched.cleared as string[]) : [];
    if (cleared.length > 0) {
      return `Switches to Harness-managed Kubernetes infrastructure and clears stored ${cleared.join(", ")}.`;
    }
    if (prefetched.alreadyManaged === true) {
      return "Keeps Harness-managed Kubernetes infrastructure (target_type='kubernetes').";
    }
    return "Switches to Harness-managed Kubernetes infrastructure (target_type='kubernetes'; no stored environment/infra/service references to clear).";
  }
  return "Switches to Harness-managed Kubernetes infrastructure (target_type='kubernetes') and clears any stored environment_id, infra_id, and service_references.";
}

/**
 * Build the canonical LoadTest YAML manifest. Mirrors the studio's
 * formDataToManifest shape (kind: LoadTest, apiVersion: v1alpha1, spec.{...}).
 *
 * The wire toolBlock carries base64 script.content; for readability the YAML
 * view carries plain-text script.content instead. Caller base64-encodes the
 * returned string into the `yaml` request field.
 */
function buildLoadtestYamlManifest(args: {
  name: string;
  description?: string;
  tags?: string[];
  serviceReferences?: string[];
  identity: string;
  toolType: "Locust" | "K6" | "JMeter";
  targetType: string;
  toolBlock: Record<string, unknown>;
  environmentIdentifier?: string;
  infraIdentifier?: string;
  managedInfra?: boolean;
  cleanupPolicy?: string;
  resources?: Record<string, unknown>;
}): string {
  const infraType = args.targetType === "kubernetes" ? "kubernetes" : "linux";

  const metadata: Record<string, unknown> = { name: args.name };
  if (args.description) metadata.description = args.description;
  if (args.tags && args.tags.length) metadata.tags = args.tags;
  if (!args.managedInfra && args.serviceReferences && args.serviceReferences.length) {
    metadata.serviceReferences = args.serviceReferences;
  }

  const manifest: Record<string, unknown> = {
    kind: "LoadTest",
    apiVersion: "v1alpha1",
    metadata,
  };

  // In the YAML view we want plain-text script content for readability; the
  // wire toolConfig carries it base64. Decode a copy for the manifest.
  const yamlToolBlock: Record<string, unknown> = { ...args.toolBlock };
  const s = yamlToolBlock.script as Record<string, unknown> | undefined;
  if (s?.content && typeof s.content === "string") {
    try {
      yamlToolBlock.script = {
        ...s,
        content: Buffer.from(s.content, "base64").toString("utf8"),
      };
    } catch {
      // If the content isn't valid base64 for any reason, keep as-is.
    }
  }

  const spec: Record<string, unknown> = {
    identity: args.identity,
    toolType: args.toolType,
    infraType,
    targetType: args.targetType,
    cleanupPolicy: args.cleanupPolicy ?? "delete",
  };
  if (args.resources != null) spec.resources = args.resources;
  if (args.managedInfra) {
    spec.managedInfra = true;
  } else {
    if (args.infraIdentifier) spec.infraId = args.infraIdentifier;
    if (args.environmentIdentifier) spec.envId = args.environmentIdentifier;
  }
  spec.toolConfig = { [args.toolType.toLowerCase()]: yamlToolBlock };
  manifest.spec = spec;

  return YAML.stringify(manifest);
}

export const chaosToolset: ToolsetDefinition = {
  name: "chaos",
  displayName: "Chaos Engineering",
  description: descToolsetChaos,
  resources: [
    // ── Chaos Experiments ──────────────────────────────────────────────
    {
      resourceType: "chaos_experiment",
      displayName: "Chaos Experiment",
      description: descChaosExperiment,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["experiment_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/experiments/{experimentId}/chaos-studio",
      diagnosticHint: "If run fails with \"mongo: no documents in result\", the auto-detected is_identity value may not match this experiment_id's shape (UUID vs. human-readable slug). Retry the same call with the opposite is_identity value (params={is_identity: true|false}).",
      searchAliases: [
        "chaos test", "fault injection", "fault injection experiment",
        "blast radius experiment", "resilience test", "chaos engineering test",
      ],
      listFilterFields: [
        { name: "search", description: "Substring match on experiment name and identity." },
        { name: "tags", description: descTags },
        { name: "experiment_ids", description: "Comma-separated experiment UUIDs (experimentId)." },
        { name: "identities", description: "Comma-separated experiment slugs." },
        { name: "infra_types", description: "Comma-separated infrastructure types: Kubernetes, KubernetesV2, Linux, Windows." },
        { name: "infra_ids", description: "Comma-separated chaos infrastructure ids." },
        { name: "experiment_type", description: "experiment, cronexperiment, or gameday." },
        { name: "is_cron_enabled", description: "When true, only experiments with cron enabled.", type: "boolean" },
        { name: "my_experiments", description: descExperimentMyExperiments, type: "boolean" },
        { name: "exclude_automation", description: descExperimentExcludeAutomation, type: "boolean" },
        { name: "status", description: "Run status filter accepted by GET /v3/experiments." },
        { name: "environment_id", description: descExperimentEnvironmentId },
        { name: "start_time", description: "Range start, unix millis." },
        { name: "end_time", description: "Range end, unix millis." },
        { name: "sort_field", description: "name, lastUpdated, experimentName, lastExecuted, or createdAt." },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
      ],
      relatedResources: [
        { resourceType: "chaos_experiment_variable", relationship: "child", description: "Runtime variables for the experiment. List these to discover required inputs before running." },
        { resourceType: "chaos_input_set", relationship: "child", description: "Saved collections of variable overrides. Create input sets to reuse runtime configurations across runs." },
        { resourceType: "chaos_application_map", relationship: "scoped_by", description: "When an experiment is bound to a chaos_application_map, the backend auto-emits workload=<name> AND service=<name> system tags. GET /v3/experiments has no target_network_map_ids filter. Find experiments for a map with tags=workload=<name> or tags=service=<name>." },
        { resourceType: "chaos_fault", relationship: "uses", description: "Each fault step in the experiment manifest emits a fault=<faultName> system tag. Use chaos_fault to discover available fault identities, then filter chaos_experiment with tags=fault=<name>." },
        { resourceType: "chaos_probe", relationship: "uses", description: "Each probe reference in the experiment manifest emits a probe=<probeID> system tag. Use chaos_probe to discover probe identities, then filter chaos_experiment with tags=probe=<probeID>." },
        { resourceType: "chaos_k8s_infrastructure", relationship: "scoped_by", description: "Experiments execute on a chaos infrastructure. Filter list with infra_ids and, separately, environment_id. Both are optional on GET /v3/experiments." },
        { resourceType: "discovered_network_map", relationship: "discovery_source", description: "When the user gives a high-level target (e.g. 'experiments for the payments app') without an app-map ID, the discovery path is: discovered_network_map → enumerate services/workloads → tags=workload=<name> on chaos_experiment. See descToolsetChaos REASONING PLAYBOOK for the full step-by-step." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/experiments`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            experiment_ids: "experimentIDs",
            identities: "identities",
            infra_types: "infraTypes",
            infra_ids: "infraIDs",
            tags: "tags",
            experiment_type: "experimentType",
            is_cron_enabled: "isCronEnabled",
            my_experiments: "myExperiments",
            exclude_automation: "excludeAutomation",
            status: "status",
            environment_id: "environmentID",
            start_time: "startTime",
            end_time: "endTime",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosExperimentListExtract,
          description: descListExperiments,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/experiments/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          inputNormalizer: (input) => {
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }
          },
          responseExtractor: passthrough,
          description: descGetExperiment,
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/experiments/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          bodyBuilder: (input) => {
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }
            return undefined;
          },
          responseExtractor: passthrough,
          description: descDeleteExperiment,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/experiments`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => buildExperimentWriteBody(input, "create"),
          responseExtractor: passthrough,
          description: descCreateExperiment,
          bodySchema: {
            description: descCreateExperiment,
            fields: [
              { name: "name", type: "string", required: true, description: descExperimentName },
              { name: "identity", type: "string", required: true, description: descExperimentIdentity },
              { name: "manifest", type: "string", required: true, description: descExperimentManifest },
              { name: "infraType", type: "string", required: true, description: descExperimentInfraType },
              { name: "infraId", type: "string", required: true, description: descExperimentInfraIdCreate },
              { name: "experiment_id", type: "string", required: false, description: descExperimentIdUUID },
              { name: "description", type: "string", required: false, description: descExperimentDescription },
              { name: "tags", type: "array", required: false, description: descExperimentTags },
              { name: "cron_syntax", type: "string", required: false, description: descExperimentCronSyntax },
              { name: "is_single_run_cron", type: "boolean", required: false, description: "When true with cron_syntax, the schedule runs once." },
              { name: "experiment_type", type: "string", required: false, description: "Optional. Leave unset and the API chooses from cron_syntax. If set: experiment, cronexperiment, or gameday." },
              { name: "validate_manifest", type: "boolean", required: false, description: "When true, the API validates the manifest before saving." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/experiments/{identity}`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          bodyBuilder: (input) => {
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }
            return buildExperimentWriteBody(input, "update");
          },
          responseExtractor: passthrough,
          description: descUpdateExperiment,
          bodySchema: {
            description: descUpdateExperiment,
            fields: [
              { name: "experiment_id", type: "string", required: false, description: "Path identity. Slug, or UUID when is_identity is false." },
              { name: "name", type: "string", required: true, description: descExperimentName },
              { name: "manifest", type: "string", required: true, description: "Full manifest. Get the experiment and send it back. Omitting it stores an empty manifest." },
              { name: "infraType", type: "string", required: true, description: descExperimentInfraType },
              { name: "infraId", type: "string", required: true, description: descExperimentInfraIdCreate },
              { name: "description", type: "string", required: false, description: descExperimentDescription },
              { name: "tags", type: "array", required: false, description: descExperimentTags },
              { name: "cron_syntax", type: "string", required: false, description: descExperimentCronSyntax },
              { name: "is_single_run_cron", type: "boolean", required: false, description: "When true with cron_syntax, the schedule runs once." },
              { name: "experiment_type", type: "string", required: false, description: "experiment, cronexperiment, or gameday." },
              { name: "validate_manifest", type: "boolean", required: false, description: "When true, the API validates the manifest before saving." },
            ],
          },
        },
      },
      executeActions: {
        run: {
          method: "POST",
          path: `${CHAOS}/v3/experiments/{identity}/run`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          bodyBuilder: (input) => {
            // Unwrap input.body (object or JSON string) so the documented
            // harness_execute(body={runtime_inputs|experiment_variables|tasks: ...})
            // path flows through. coerceBody throws on malformed JSON (fail-loud).
            const b = coerceBody(input);
            const body: Record<string, unknown> = {};

            // is_identity is declared in BOTH queryParams (URL) and bodySchema.fields
            // (so LLMs reasonably nest it inside `body`). The Registry's queryParam
            // resolver only reads top-level input — see index.ts:633-652 — so we
            // hoist body-nested is_identity back onto input here. The dispatcher
            // builds the body BEFORE resolving queryParams (see index.ts:628-631),
            // making this the sanctioned point to hoist. Top-level input wins on
            // conflict; we only hoist when top-level is unset.
            if (input.is_identity === undefined && b.is_identity !== undefined) {
              (input as Record<string, unknown>).is_identity = b.is_identity;
            }

            // Auto-detect UUID vs slug when the caller didn't explicitly set
            // is_identity (top-level or body-nested, handled above). harness_list/
            // harness_get for chaos_experiment only ever return the internal UUID
            // (no `identity` field in the ExperimentV2 response shape), so a caller
            // that just listed/got an experiment and passes that ID straight into
            // run would otherwise silently get isIdentity=true (slug lookup) and
            // fail with "mongo: no documents in result". Explicit is_identity always
            // wins; this only fills the gap when it's omitted entirely.
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }

            if (b.inputset_identity) {
              body.inputsetIdentity = b.inputset_identity;
            }

            // Seed runtimeInputs from caller's raw runtime_inputs so we never
            // silently drop it when experiment_variables / tasks are also passed.
            // Defensive shallow clone — do not mutate the caller's input.
            const seed = (b.runtime_inputs as Record<string, unknown>) ?? {};
            const runtimeInputs: Record<string, unknown> = { ...seed };

            const expVars = b.experiment_variables as Array<{ name: string; value?: unknown }> | undefined;
            if (expVars && expVars.length > 0) {
              const existing = (runtimeInputs.experiment as Array<{ name: string; value: unknown }>) ?? [];
              // Top-level experiment_variables override runtime_inputs.experiment on name conflict.
              const byName = new Map(existing.map(v => [v.name, v]));
              for (const v of expVars) byName.set(v.name, { name: v.name, value: v.value });
              runtimeInputs.experiment = Array.from(byName.values());
            }

            const taskVars = b.tasks as Record<string, Record<string, unknown>> | undefined;
            if (taskVars && Object.keys(taskVars).length > 0) {
              const existing = (runtimeInputs.tasks as Record<string, Array<{ name: string; value: unknown }>>) ?? {};
              for (const [taskName, vars] of Object.entries(taskVars)) {
                // Top-level tasks override runtime_inputs.tasks on (taskName, varName) conflict.
                const byName = new Map((existing[taskName] ?? []).map(v => [v.name, v]));
                for (const [n, v] of Object.entries(vars as Record<string, unknown>)) {
                  byName.set(n, { name: n, value: v });
                }
                existing[taskName] = Array.from(byName.values());
              }
              runtimeInputs.tasks = existing;
            }

            if (Object.keys(runtimeInputs).length > 0) {
              body.runtimeInputs = runtimeInputs;
            }
            return Object.keys(body).length > 0 ? body : {};
          },
          responseExtractor: passthrough,
          actionDescription: descRunExperiment,
          bodySchema: {
            description: descBodyExperimentRun,
            fields: [
              { name: "inputset_identity", type: "string", required: false, description: descInputsetIdentity },
              { name: "runtime_inputs", type: "object", required: false, description: descRuntimeInputs },
              { name: "experiment_variables", type: "array", required: false, description: descExperimentVariablesParam },
              { name: "tasks", type: "object", required: false, description: descTasksParam },
              { name: "is_identity", type: "boolean", required: false, description: descIsIdentity },
            ],
          },
        },
        stop: {
          method: "POST",
          path: `${CHAOS}/v3/experiments/{identity}/stop`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            if (input.is_identity === undefined && b.is_identity !== undefined) {
              (input as Record<string, unknown>).is_identity = b.is_identity;
            }
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }
            const experimentRunId = b.experiment_run_id ?? b.experimentRunId ?? input.experiment_run_id;
            const notifyId = b.notify_id ?? b.notifyId ?? input.notify_id;
            const force = b.force ?? b.forceStop ?? input.force;
            return {
              ...(experimentRunId ? { experimentRunId } : {}),
              ...(notifyId ? { notifyId } : {}),
              ...(force != null ? { forceStop: parseBool(force) } : {}),
            };
          },
          responseExtractor: passthrough,
          actionDescription: descStopExperiment,
          bodySchema: {
            description: "POST /v3/experiments/{identity}/stop. experiment_run_id, notify_id, and force are sent in the body. is_identity is a query param. Omit both ids to stop every running run of the experiment.",
            fields: [
              { name: "experiment_run_id", type: "string", required: false, description: descExperimentRunIdStop },
              { name: "notify_id", type: "string", required: false, description: descNotifyId },
              { name: "force", type: "boolean", required: false, description: descForce },
              { name: "is_identity", type: "boolean", required: false, description: descIsIdentity },
            ],
          },
        },
        list_metadata: listMetadataAction(`${CHAOS}/v3/experiments/list-metadata`),
        update_cron: {
          method: "POST",
          path: `${CHAOS}/v3/experiments/update-cron`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: buildUpdateCronBody,
          responseExtractor: passthrough,
          actionDescription: descUpdateExperimentCron,
          bodySchema: {
            description: descBodyUpdateExperimentCron,
            fields: [
              { name: "experimentIDs", type: "array", required: true, itemType: "string", description: `${descCronExperimentIds} experiment_ids is accepted.` },
              { name: "action", type: "string", required: true, description: descCronAction },
              { name: "cronSyntax", type: "string", required: false, description: `${descCronSyntax} cron_syntax is accepted.` },
            ],
          },
        },
      },
    },

    // ── Chaos Experiment Run - Gives the status of an experiment run. (It doesn't start a run) ───────────────────────────────────────────
    {
      resourceType: "chaos_experiment_run",
      displayName: "Chaos Experiment Run",
      description: descChaosExperimentRun,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["experiment_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/experiments/{experimentId}/runs",
      operations: {
        get: {
          method: "GET",
          path: `${CHAOS}/rest/v2/chaos-pipeline/{experimentId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { experiment_id: "experimentId" },
          queryParams: { run_id: "experimentRunId", notify_id: "notifyId" },
          // OpenAPI marks both experimentRunId and notifyId required. The handler
          // (GetExperimentDetails) applies experimentRunId when set, otherwise
          // notifyId, and only omits the run filter when both are empty. Either
          // id selects one run. Both empty returns an arbitrary run, or an error
          // when the experiment has none.
          preflight: async ({ input }) => {
            if (!input.run_id && !input.notify_id) {
              throw new Error(
                "Missing required param for chaos_experiment_run.get: run_id or notify_id. " +
                "Read experimentRunID or notifyID from harness_get resource_type=chaos_experiment.",
              );
            }
          },
          responseExtractor: passthrough,
          description: descGetExperimentRun,
        },
      },
    },

    // ── Chaos Probes ───────────────────────────────────────────────────
    {
      resourceType: "chaos_probe",
      displayName: "Chaos Probe",
      description: descChaosProbe,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["probe_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/probes/{probeId}",
      listFilterFields: [
        { name: "search", description: descSearchProbes },
        { name: "tags", description: descTags },
        { name: "start_date", description: descExperimentStartDate },
        { name: "end_date", description: descExperimentEndDate },
        { name: "probe_ids", description: descProbeIds },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "sort_field", description: descProbeSortField, enum: ["NAME", "TIME", "ENABLED"] },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" as const },
        { name: "entity_type", description: descEntityTypeProbe },
      ],
      relatedResources: [
        { resourceType: "connector", relationship: "uses", description: "APM probes use a Harness observability connector. List with include_all_connectors_available_at_scope=true and type Prometheus|Dynatrace|AppDynamics|SignalFX|NewRelic|Datadog|Splunk, then recommend_apm / list_apm_queries / create_apm." },
        { resourceType: "chaos_service", relationship: "associates", description: "Optional service_id on recommend_apm so ranking can filter queries to a discovered workload." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/v2/probes`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            tags: "tags",
            start_date: "startDate",
            end_date: "endDate",
            probe_ids: "probeIDs",
            infra_type: "infraType",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            entity_type: "entityType",
          },
          responseExtractor: chaosProbeListExtract,
          description: descListProbes,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/v2/probes/{probeId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { probe_id: "probeId" },
          responseExtractor: passthrough,
          description: descGetProbe,
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/v2/probes/{probeId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { probe_id: "probeId" },
          responseExtractor: passthrough,
          description: descDeleteProbe,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/v2/probes`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const probeId = b.probe_id ?? b.probeId ?? b.identity;
            const tags = b.tags;
            const isEnabled = b.is_enabled ?? b.isEnabled;
            const infrastructureType =
              b.infrastructure_type ?? b.infrastructureType ?? "Kubernetes";
            const type = b.type ?? "httpProbe";
            const probeProperties = b.probe_properties ?? b.probeProperties;
            const runProperties = b.run_properties ?? b.runProperties;
            return {
              probeId,
              ...(probeId !== undefined ? { probe_id: probeId } : {}),
              name: b.name ?? probeId,
              ...(b.description ? { description: b.description } : {}),
              ...(tags
                ? {
                    tags: Array.isArray(tags)
                      ? tags
                      : (tags as string).split(",").map((t: string) => t.trim()).filter(Boolean),
                  }
                : {}),
              type,
              infrastructureType,
              infrastructure_type: infrastructureType,
              ...(isEnabled !== undefined ? { isEnabled } : {}),
              ...(probeProperties ? { probeProperties, probe_properties: probeProperties } : {}),
              ...(runProperties ? { runProperties } : {}),
              ...(b.variables ? { variables: b.variables } : {}),
              ...(b.inputs ? { inputs: b.inputs } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descCreateProbe,
          bodySchema: {
            description: descBodyProbeCreate,
            fields: [
              { name: "probe_id", type: "string", required: true, description: descProbeIdField },
              { name: "name", type: "string", required: true, description: descProbeNameField },
              {
                name: "type",
                type: "string",
                required: true,
                description: "Probe type discriminator: httpProbe | cmdProbe | promProbe | k8sProbe | sloProbe | datadogProbe | dynatraceProbe | apmProbe | containerProbe. NOTE: promProbe and apmProbe are DIFFERENT — promProbe queries a Prometheus endpoint URL directly (no connector); apmProbe.type=Prometheus uses a managed Harness Prometheus connector by ID. Pick promProbe for a raw URL; pick apmProbe (sub-type Prometheus) when you have a Harness Prometheus connector. httpProbe, cmdProbe, promProbe, k8sProbe, datadogProbe, dynatraceProbe, and apmProbe (Prometheus sub-type only) are fully documented below; sloProbe, containerProbe, and the other apmProbe sub-types pass through to the Harness API.",
              },
              {
                name: "infrastructure_type",
                type: "string",
                required: true,
                description: "Kubernetes | Linux | Windows. Default Kubernetes.",
              },
              { name: "description", type: "string", required: false, description: "Free-form probe description." },
              { name: "tags", type: "array", required: false, description: "Tags array or comma-separated string. Each tag follows the 'key:value' convention." },
              { name: "is_enabled", type: "boolean", required: false, description: "Whether the probe is enabled. Defaults to true server-side." },
              {
                name: "probe_properties",
                type: "object",
                required: true,
                description: descProbePropertiesField,
                fields: [
                  {
                    name: "httpProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=httpProbe. Defines URL, method, optional auth/tlsConfig/headers.",
                    fields: [
                      { name: "url", type: "string", required: true, description: "Target HTTP/HTTPS endpoint the probe sends requests to." },
                      {
                        name: "method",
                        type: "object",
                        required: true,
                        description: "HTTP method. Set exactly one of: get (GET) | post (POST).",
                        fields: [
                          {
                            name: "get",
                            type: "object",
                            required: false,
                            description: "GET request method. Use either get OR post, not both.",
                            fields: [
                              { name: "criteria", type: "string", required: true, description: "Comparator. For responseCode (numeric): == | != | >= | <= | > | < | oneOf | between. For responseBody (string): contains | equal | notEqual | matches | notMatches | oneOf." },
                              { name: "responseCode", type: "string", required: false, description: "Numeric response code as string, e.g. \"200\". Set this XOR responseBody." },
                              { name: "responseBody", type: "string", required: false, description: "Expected substring/regex in response body. Set this XOR responseCode." },
                            ],
                          },
                          {
                            name: "post",
                            type: "object",
                            required: false,
                            description: "POST request method. Use either get OR post, not both.",
                            fields: [
                              { name: "contentType", type: "string", required: false, description: "HTTP Content-Type header for the request body, e.g. \"application/json\"." },
                              { name: "body", type: "string", required: false, description: "Inline request body. Set this XOR bodyPath." },
                              { name: "bodyPath", type: "string", required: false, description: "Path to a file containing the request body. Set this XOR body." },
                              { name: "criteria", type: "string", required: true, description: "Comparator. For responseCode (numeric): == | != | >= | <= | > | < | oneOf | between. For responseBody (string): contains | equal | notEqual | matches | notMatches | oneOf." },
                              { name: "responseCode", type: "string", required: false, description: "Numeric response code as string, e.g. \"200\". Set this XOR responseBody." },
                              { name: "responseBody", type: "string", required: false, description: "Expected substring/regex in response body. Set this XOR responseCode." },
                            ],
                          },
                        ],
                      },
                      {
                        name: "auth",
                        type: "object",
                        required: false,
                        description: "Optional HTTP authorization (Bearer, Basic, etc.).",
                        fields: [
                          { name: "type", type: "string", required: false, description: "Auth scheme: Basic | Bearer. Omit auth entirely for no-auth." },
                          { name: "credentials", type: "string", required: false, description: "Authentication credentials (base64-encoded username=password) required to access the URL. Plain text or secret reference." },
                        ],
                      },
                      {
                        name: "tlsConfig",
                        type: "object",
                        required: false,
                        description: "Optional TLS configuration for mTLS / custom CA.",
                        fields: [
                          { name: "caFile", type: "string", required: false, description: "CA certificate file or file path used to validate the target's TLS certificate." },
                          { name: "certFile", type: "string", required: false, description: "Client certificate file or file path required for mTLS." },
                          { name: "keyFile", type: "string", required: false, description: "Client key file or file path required for mTLS." },
                          { name: "insecureSkipVerify", type: "boolean", required: false, description: "If true, bypass SSL/TLS certificate verification (allows invalid/self-signed certs). Dev only." },
                        ],
                      },
                      {
                        name: "headers",
                        type: "array",
                        required: false,
                        itemType: "object",
                        description: "Extra request headers. Each item: { key, value }.",
                      },
                    ],
                  },
                  {
                    name: "cmdProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=cmdProbe. Runs a shell command (sh -c) and asserts on its stdout via comparator.",
                    fields: [
                      { name: "command", type: "string", required: true, description: "Shell command to execute (sh -c). Pipes, redirects, &&, etc. supported. Example: \"redis-cli -h redis ping\"." },
                      {
                        name: "comparator",
                        type: "object",
                        required: true,
                        description: "Stdout assertion. The runner casts stdout to `type` and compares against `value` using `criteria`.",
                        fields: [
                          { name: "type", type: "string", required: true, description: "Data type for comparison: int | float | string." },
                          { name: "criteria", type: "string", required: true, description: "Operator. For type=int|float: == | != | >= | <= | > | <. For type=string: equal | notEqual | contains." },
                          { name: "value", type: "string", required: true, description: "Expected value (always a string; cast to `type` before comparing)." },
                        ],
                      },
                      {
                        name: "source",
                        type: "string",
                        required: false,
                        description: "Execution mode. OMIT for inline mode (command runs in the chaos runner pod). For source mode, provide a JSON-ENCODED STRING (NOT a structured object) — the Harness backend persists source as an opaque string and returns 'failed to convert cmd probe source to string' if passed as a JSON object. Build the spec object then JSON.stringify() it before assigning. Inner JSON shape is documented in `fields` below for reference (image required; optionally command, args, env, inheritInputs, hostNetwork, privileged, imagePullPolicy, imagePullSecrets, nodeSelector, tolerations, volumes, volumeMount, labels, annotations). Example: source: \"{\\\"image\\\":\\\"redis:7-alpine\\\",\\\"inheritInputs\\\":true}\". When source is set, top-level cmdProbe.env is ignored — put env vars in source.env (inside the JSON string).",
                        fields: [
                          { name: "image", type: "string", required: true, description: "Container image for the source pod, e.g. \"redis:7-alpine\". The only required field inside source." },
                          { name: "command", type: "array", required: false, itemType: "string", description: "Override the image's ENTRYPOINT, e.g. [\"sh\", \"-c\"]." },
                          { name: "args", type: "array", required: false, itemType: "string", description: "Override the image's CMD, e.g. [\"redis-cli -h redis ping\"]." },
                          { name: "env", type: "array", required: false, itemType: "object", description: "Source-pod env vars. Each item is a Kubernetes corev1.EnvVar — supports {name, value} or {name, valueFrom: {secretKeyRef: {name, key}}} or {name, valueFrom: {configMapKeyRef: {name, key}}}." },
                          { name: "inheritInputs", type: "boolean", required: false, description: "If true, source pod inherits experiment pod's env, volumes, and volumeMounts. Default false." },
                          { name: "hostNetwork", type: "boolean", required: false, description: "Run source pod with hostNetwork: true. Required for node-level network probes. Default false." },
                          { name: "privileged", type: "boolean", required: false, description: "Run source container as privileged. Default false. Use sparingly." },
                          { name: "imagePullPolicy", type: "string", required: false, description: "IfNotPresent | Always | Never." },
                          { name: "imagePullSecrets", type: "array", required: false, itemType: "object", description: "List of {name} for private-registry image pull, e.g. [{\"name\": \"regcred\"}]." },
                          { name: "nodeSelector", type: "object", required: false, description: "Map of node-label selectors, e.g. {\"kubernetes.io/os\": \"linux\"}." },
                          { name: "tolerations", type: "array", required: false, itemType: "object", description: "Kubernetes Toleration objects to schedule onto tainted nodes." },
                          { name: "volumes", type: "array", required: false, itemType: "object", description: "Kubernetes Volume objects (configMap, secret, emptyDir, hostPath, persistentVolumeClaim, etc.)." },
                          { name: "volumeMount", type: "array", required: false, itemType: "object", description: "Kubernetes VolumeMount objects. NOTE: JSON key is `volumeMount` (singular), not `volumeMounts`." },
                          { name: "labels", type: "object", required: false, description: "Map of labels for the source pod." },
                          { name: "annotations", type: "object", required: false, description: "Map of annotations for the source pod, e.g. {\"sidecar.istio.io/inject\": \"false\"}." },
                        ],
                      },
                      { name: "env", type: "array", required: false, itemType: "object", description: "Inline-mode env vars (each {name, value}). IGNORED when `source` is set — put env vars in source.env instead." },
                    ],
                  },
                  {
                    name: "promProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=promProbe. Asserts a PromQL scalar result against a numeric comparator. Common pattern: bound a golden signal (error rate, latency, saturation) during chaos.",
                    fields: [
                      { name: "endpoint", type: "string", required: true, description: "Prometheus base URL. The probe appends /api/v1/query. In-cluster example: \"http://prometheus-server.monitoring.svc:9090\". Use a runtime expression (\"<+input>\") to parameterise per-env." },
                      { name: "query", type: "string", required: false, description: "Inline PromQL. The first scalar of the result vector is compared via comparator. Set this XOR queryPath. Example: \"sum(rate(http_requests_total{status=~\\\"5..\\\"}[1m])) / sum(rate(http_requests_total[1m]))\"." },
                      { name: "queryPath", type: "string", required: false, description: "Filesystem path inside the probe container that holds the PromQL query. Use for long queries managed via ConfigMap/volume. Set this XOR query." },
                      {
                        name: "comparator",
                        type: "object",
                        required: true,
                        description: "Scalar assertion on the PromQL result. type MUST be \"float\" (Prometheus always returns numerics).",
                        fields: [
                          { name: "type", type: "string", required: true, description: "MUST be \"float\". The Harness UI enforces float-only for promProbe." },
                          { name: "criteria", type: "string", required: true, description: "Numeric operator: == | != | >= | <= | > | <. String operators (equal/contains/...) are NOT supported for promProbe." },
                          { name: "value", type: "string", required: true, description: "Threshold as a numeric string, e.g. \"0.05\" (5% error budget), \"500\" (latency ms), \"1\" (boolean up/down)." },
                        ],
                      },
                      {
                        name: "auth",
                        type: "object",
                        required: false,
                        description: "Optional Prometheus authorization. Omit for unauthenticated in-cluster Prometheus.",
                        fields: [
                          { name: "type", type: "string", required: false, description: "Auth scheme: Basic | Bearer. Omit auth entirely for no-auth." },
                          { name: "credentials", type: "string", required: false, description: "Plain credentials or a Harness secret reference (<+secrets.getValue('promToken')>)." },
                        ],
                      },
                      {
                        name: "tlsConfig",
                        type: "object",
                        required: false,
                        description: "Optional TLS configuration for HTTPS Prometheus endpoints / mTLS / custom CA.",
                        fields: [
                          { name: "caFile", type: "string", required: false, description: "CA certificate file or path used to validate the Prometheus TLS cert." },
                          { name: "certFile", type: "string", required: false, description: "Client certificate file or path for mTLS." },
                          { name: "keyFile", type: "string", required: false, description: "Client key file or path for mTLS." },
                          { name: "insecureSkipVerify", type: "boolean", required: false, description: "If true, skip TLS verification. Dev only." },
                        ],
                      },
                    ],
                  },
                  {
                    name: "k8sProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=k8sProbe. Performs a Kubernetes API operation against a resource (or selector) and asserts on its lifecycle/existence. Kubernetes-infra ONLY (not Linux/Windows — the (infra, type) matrix enforces this). Common patterns: assert a Deployment/Pod/CR is `present` (or `absent`) during a chaos fault; verify an operator recreated a deleted ConfigMap.",
                    fields: [
                      { name: "group", type: "string", required: false, description: "Kubernetes API group of the resource. Examples: \"apps\" for Deployments/StatefulSets/DaemonSets, \"batch\" for Jobs/CronJobs, \"networking.k8s.io\" for Ingress, \"\" (empty) or omit for core resources like Pods/ConfigMaps/Services." },
                      { name: "version", type: "string", required: true, description: "apiVersion of the resource (e.g. \"v1\", \"v1beta1\", \"v1alpha1\"). Combined with `group` and `resource` to form the GVR (Group/Version/Resource) for the Kubernetes API call." },
                      { name: "resource", type: "string", required: true, description: "Plural resource name (lowercase). Examples: \"pods\", \"deployments\", \"configmaps\", \"services\", \"<crd-plural>\"." },
                      { name: "operation", type: "string", required: true, description: "Operation to perform on the resource. One of: \"create\" | \"delete\" | \"present\" | \"absent\". Use \"present\"/\"absent\" for read-only liveness assertions during steady-state. Use \"create\"/\"delete\" only for action probes (rare — most chaos hypotheses are about steady state)." },
                      { name: "namespace", type: "string", required: false, description: "Namespace scope, e.g. \"boutique\". Omit for cluster-scoped resources (e.g. Nodes, Namespaces themselves) or to operate cluster-wide on a namespaced resource." },
                      { name: "resourceNames", type: "string", required: false, description: "Comma-separated list of specific resource names to target (e.g. \"checkout,payment\"). Omit to operate on all resources matching the selectors. Mutually compatible with fieldSelector and labelSelector — all provided constraints are AND-combined by the Kubernetes API." },
                      { name: "fieldSelector", type: "string", required: false, description: "Kubernetes field selector to derive the target resource(s). Examples: \"metadata.name=checkout\", \"status.phase=Running\", \"spec.nodeName=node-1\"." },
                      { name: "labelSelector", type: "string", required: false, description: "Kubernetes label selector. Examples: \"app=checkout\", \"app in (checkout,payment)\", \"tier=frontend,env=prod\"." },
                    ],
                  },
                  {
                    name: "datadogProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=datadogProbe. Queries Datadog (metrics or synthetics) and asserts on the result during chaos. Common patterns: bound a Datadog metric (CPU, latency, error rate) during a fault; ensure a Datadog synthetic API/browser test still passes during chaos. Mutually exclusive sub-selectors: set EXACTLY ONE of `metrics` XOR `syntheticsTest`.",
                    fields: [
                      { name: "datadogSite", type: "string", required: true, description: "Datadog site/region identifier. Valid values (per https://docs.datadoghq.com/getting_started/site/): \"datadoghq.com\" (US1), \"us3.datadoghq.com\" (US3), \"us5.datadoghq.com\" (US5), \"datadoghq.eu\" (EU1), \"ap1.datadoghq.com\" (AP1, Japan), \"ap2.datadoghq.com\" (AP2, Australia), \"ddog-gov.com\" (US1-FED), \"us2.ddog-gov.com\" (US2-FED). Pass just the host, NOT the full URL." },
                      { name: "datadogCredentialsSecretName", type: "string", required: false, description: "Name of the Kubernetes secret in the chaos-runner namespace holding the Datadog API key and application key (keys: `dd-api-key`, `dd-app-key`). REQUIRED when infrastructure_type=Kubernetes; ignored on Linux (set blank or omit on Linux infra)." },
                      {
                        name: "syntheticsTest",
                        type: "object",
                        required: false,
                        description: "Datadog synthetics-test assertion. Set this XOR `metrics`. The probe polls the test's most-recent result and passes iff the synthetic test passed.",
                        fields: [
                          { name: "testType", type: "string", required: true, description: "Synthetic-test kind. EXACTLY one of: \"api\" | \"browser\". Any other value is rejected." },
                          { name: "publicId", type: "string", required: true, description: "Datadog synthetic-test Public ID (e.g. \"abc-123-xyz\"). Find under Datadog UI → Synthetics → <test> → Settings → Public ID." },
                        ],
                      },
                      {
                        name: "metrics",
                        type: "object",
                        required: false,
                        description: "Datadog metrics assertion. Set this XOR `syntheticsTest`. The probe runs the Datadog metrics query over `timeFrame` and applies `comparator` to the scalar result.",
                        fields: [
                          { name: "query", type: "string", required: true, description: "Datadog metrics query string. Example: \"avg:system.cpu.user{service:checkout}\" or \"avg:trace.http.request.duration{service:checkout}.rollup(avg, 60)\". Use the same syntax as Datadog Metrics Explorer." },
                          { name: "timeFrame", type: "string", required: true, description: "Relative time-range expression. MUST match the regex /^now-\\d+[smh]$/ — e.g. \"now-1m\", \"now-5m\", \"now-1h\". Plain \"now\" and absolute timestamps are NOT supported." },
                          {
                            name: "comparator",
                            type: "object",
                            required: true,
                            description: "Scalar assertion on the Datadog metrics result. type MUST be \"float\" (Datadog metrics are numeric).",
                            fields: [
                              { name: "type", type: "string", required: true, description: "MUST be \"float\". The Harness UI enforces float-only for datadogProbe metrics." },
                              { name: "criteria", type: "string", required: true, description: "Numeric operator: == | != | >= | <= | > | <. String operators (equal/contains/...) are NOT supported." },
                              { name: "value", type: "string", required: true, description: "Threshold as a numeric string, e.g. \"80\" (CPU %), \"500\" (latency ms), \"0.05\" (error budget)." },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  {
                    name: "dynatraceProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=dynatraceProbe. Queries the Dynatrace API for a metric over a timeframe and asserts on the numeric result. Supported on Kubernetes and Linux infra (NOT Windows — the (infra, type) matrix enforces this). Common pattern: bound a SaaS observability metric (CPU, latency, error count) during chaos.",
                    fields: [
                      { name: "endpoint", type: "string", required: true, description: "Dynatrace tenant endpoint URL. Examples: \"https://abc.live.dynatrace.com\" (SaaS), \"https://abc.dynatrace-managed.com/e/<env-id>\" (Managed). Use a runtime expression (\"<+input>\") to parameterise per-env." },
                      { name: "timeFrame", type: "string", required: true, description: "Aggregation window in Dynatrace expression syntax: \"now-1m\" (last minute), \"now-5m\" (last 5 minutes), \"now-1h\", etc. The probe queries Dynatrace over this window and feeds the avg/min/max scalar to the comparator." },
                      { name: "apiTokenSecretName", type: "string", required: false, description: "Kubernetes secret holding the Dynatrace API token. The probe runner reads the token from this secret to authenticate API calls. Omit only if your tenant doesn't require auth (rare)." },
                      {
                        name: "metrics",
                        type: "object",
                        required: true,
                        description: "Dynatrace metric query. Selects which metric series to evaluate and which entities to scope. Both selectors are required.",
                        fields: [
                          { name: "metricsSelector", type: "string", required: true, description: "Dynatrace metric selector. Examples: \"builtin:host.cpu.usage\", \"builtin:service.errors.total.rate\", \"builtin:service.response.time:avg\"." },
                          { name: "entitySelector", type: "string", required: true, description: "Dynatrace entity selector that scopes the metric to specific hosts/services/pods. Examples: \"type(HOST)\", \"type(SERVICE),tag(\\\"env:prod\\\")\", \"entityName(\\\"checkout\\\")\"." },
                        ],
                      },
                      {
                        name: "comparator",
                        type: "object",
                        required: true,
                        description: "Numeric assertion on the Dynatrace metric result. Dynatrace metrics are numeric — comparator.type MUST be \"float\". String comparators are NOT supported for dynatraceProbe.",
                        fields: [
                          { name: "type", type: "string", required: true, description: "MUST be \"float\". The Harness UI enforces float-only for dynatraceProbe metrics." },
                          { name: "criteria", type: "string", required: true, description: "Numeric operator: == | != | >= | <= | > | <. String operators (equal/contains/...) are NOT supported." },
                          { name: "value", type: "string", required: true, description: "Threshold as a numeric string, e.g. \"80\" (CPU% upper bound), \"500\" (latency ms), \"0.05\" (error rate)." },
                        ],
                      },
                    ],
                  },
                  {
                    name: "apmProbe",
                    type: "object",
                    required: false,
                    description: "Required when type=apmProbe. Wraps an APM/observability backend via a managed Harness connector (Prometheus, AppDynamics, SplunkObservability, Dynatrace, NewRelic, GcpCloudMonitoring, Datadog APM, SplunkEnterprise) and asserts on a metric/query result. apmProbe.type discriminates the sub-type; the matching <type>ProbeInputs object holds the connectorID (a Harness connector identifier) and per-backend inputs. NOT the same as promProbe — promProbe queries a Prometheus URL directly; apmProbe.type=Prometheus uses a Harness Prometheus connector. Phase 1: Prometheus sub-type is fully documented; the other 7 sub-types pass through.",
                    fields: [
                      {
                        name: "comparator",
                        type: "object",
                        required: true,
                        description: "Numeric assertion on the APM metric result. type MUST be \"float\" — the Harness UI enforces float-only for apmProbe.",
                        fields: [
                          { name: "type", type: "string", required: true, description: "MUST be \"float\". apmProbe metrics are numeric." },
                          { name: "criteria", type: "string", required: true, description: "Numeric operator: == | != | >= | <= | > | <." },
                          { name: "value", type: "string", required: true, description: "Threshold as a numeric string, e.g. \"90\", \"0.05\", \"500\"." },
                        ],
                      },
                      {
                        name: "type",
                        type: "string",
                        required: true,
                        description: "APM backend discriminator. EXACTLY one of: Prometheus | AppDynamics | SplunkObservability | Dynatrace | NewRelic | GcpCloudMonitoring | Datadog | SplunkEnterprise. The matching <type>ProbeInputs object must be set.",
                      },
                      {
                        name: "prometheusProbeInputs",
                        type: "object",
                        required: false,
                        description: "Required when apmProbe.type=Prometheus. Holds the Harness Prometheus connector reference and the PromQL query/TLS config. The Prometheus URL/auth lives on the connector — do NOT pass an endpoint URL here (that's the promProbe shape, a different probe).",
                        fields: [
                          { name: "connectorID", type: "string", required: true, description: "Harness Prometheus connector identifier (NOT a connectorRef expression, NOT a URL — just the bare identifier, e.g. \"gcpmgrpromconnector\"). Discover via harness_list resource_type=connector with type=Prometheus and include_all_connectors_available_at_scope=true. Distinct from promProbe.endpoint, which is a raw Prometheus URL." },
                          { name: "query", type: "string", required: true, description: "PromQL query whose scalar result is compared via comparator (e.g. \"sum(rate(http_requests_total[1m]))\"). Same query language as promProbe.query, but executed against the Prometheus endpoint resolved from the connectorID rather than a raw URL." },
                          {
                            name: "tlsConfig",
                            type: "object",
                            required: false,
                            description: "Optional TLS config for the Prometheus endpoint. Shape DIFFERS from promProbe.tlsConfig (which uses caFile/certFile/keyFile string paths). Here each cert field is an object { identifier: \"secrets.getValue(\\\"<secretId>\\\")\" } pointing to a Harness secret — discover secrets via harness_list resource_type=secret type=SecretText include_all_secrets_accessible_at_scope=true.",
                            fields: [
                              {
                                name: "caCrt",
                                type: "object",
                                required: false,
                                description: "CA certificate secret reference. Shape: { identifier: \"secrets.getValue(\\\"<secretId>\\\")\" }.",
                                fields: [{ name: "identifier", type: "string", required: true, description: "Wrapped secret expression: secrets.getValue(\"<secretId>\")." }],
                              },
                              {
                                name: "clientCrt",
                                type: "object",
                                required: false,
                                description: "Client certificate secret reference. Shape: { identifier: \"secrets.getValue(\\\"<secretId>\\\")\" }.",
                                fields: [{ name: "identifier", type: "string", required: true, description: "Wrapped secret expression: secrets.getValue(\"<secretId>\")." }],
                              },
                              {
                                name: "key",
                                type: "object",
                                required: false,
                                description: "Client key secret reference. Shape: { identifier: \"secrets.getValue(\\\"<secretId>\\\")\" }.",
                                fields: [{ name: "identifier", type: "string", required: true, description: "Wrapped secret expression: secrets.getValue(\"<secretId>\")." }],
                              },
                              { name: "insecureSkipVerify", type: "boolean", required: false, description: "If true, skip TLS verification (allows invalid/self-signed certs). Dev only." },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
              {
                name: "run_properties",
                type: "object",
                required: false,
                description: descRunPropertiesField,
                fields: [
                  { name: "timeout", type: "string", required: false, description: "Time limit for the probe to execute the check and return output, e.g. \"10s\"." },
                  { name: "interval", type: "string", required: false, description: "Duration the probe waits between subsequent attempts, e.g. \"2s\"." },
                  { name: "attempt", type: "number", required: false, description: "Number of times the check is retried upon failure before declaring FAILED." },
                  { name: "pollingInterval", type: "string", required: false, description: "Wait time between iterations for Continuous / OnChaos probe modes, e.g. \"30s\"." },
                  { name: "initialDelay", type: "string", required: false, description: "Duration to wait before the probe begins execution, e.g. \"5s\"." },
                  { name: "stopOnFailure", type: "boolean", required: false, description: "If true, stop experiment execution when the probe fails. Default false (continue)." },
                  { name: "verbosity", type: "string", required: false, description: "Log level: info | debug. Default info." },
                ],
              },
              {
                name: "variables",
                type: "array",
                required: false,
                itemType: "object",
                description: "Probe-level template variables. Each item: { name, type, value, required, description }.",
              },
              {
                name: "inputs",
                type: "array",
                required: false,
                itemType: "object",
                description: "Optional template inputs (advanced). Usually [].",
              },
            ],
          },
        },
      },
      executeActions: {
        list_metadata: listMetadataAction(`${CHAOS}/v3/probes/list-metadata`),
        enable: {
          method: "POST",
          path: `${CHAOS}/rest/v2/probes/{probeId}/enable`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { probe_id: "probeId" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              isEnabled: b.is_enabled ?? true,
              ...(b.is_bulk_update !== undefined ? { isBulkUpdate: b.is_bulk_update } : {}),
            };
          },
          responseExtractor: passthrough,
          actionDescription: descEnableProbe,
          bodySchema: {
            description: descBodyProbeEnable,
            fields: [
              { name: "is_enabled", type: "boolean", required: false, description: descIsEnabledFlag },
              { name: "is_bulk_update", type: "boolean", required: false, description: descIsBulkUpdate },
            ],
          },
        },
        verify: {
          method: "POST",
          path: `${CHAOS}/rest/v2/probes/{probeId}/verify`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { probe_id: "probeId" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return { verify: b.verify ?? true };
          },
          responseExtractor: passthrough,
          actionDescription: descVerifyProbe,
          bodySchema: {
            description: descBodyProbeVerify,
            fields: [
              { name: "verify", type: "boolean", required: true, description: descVerifyFlag },
            ],
          },
        },
        get_manifest: {
          method: "GET",
          path: `${CHAOS}/rest/v2/probes/manifest/{probeId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { probe_id: "probeId" },
          responseExtractor: passthrough,
          actionDescription: descGetProbeManifest,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        recommend_apm: {
          method: "POST",
          path: `${CHAOS}/v3/probes/apm/recommendations`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          timeoutMs: APM_PROBE_TIMEOUT_MS,
          userFixableStatuses: [405],
          bodyBuilder: buildApmRecommendBody,
          responseExtractor: chaosApmRecommendationsExtract,
          actionDescription: descRecommendApmProbe,
          bodySchema: {
            description: descBodyRecommendApm,
            fields: [
              { name: "prompt", type: "string", required: true, description: descApmPrompt },
              { name: "connector_ref", type: "string", required: false, description: descApmConnectorRef },
              { name: "connector_refs", type: "array", required: false, description: descApmConnectorRefs },
              { name: "gcp", type: "object", required: false, description: descApmGcp },
              { name: "service_id", type: "string", required: false, description: descApmServiceId },
              { name: "top_k", type: "number", required: false, description: descApmTopK },
            ],
          },
        },
        list_apm_queries: {
          method: "POST",
          path: `${CHAOS}/v3/probes/apm/queries`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          timeoutMs: APM_PROBE_TIMEOUT_MS,
          userFixableStatuses: [405],
          bodyBuilder: buildApmListQueriesBody,
          responseExtractor: chaosApmQueriesExtract,
          actionDescription: descListApmProbeQueries,
          bodySchema: {
            description: descBodyListApmQueries,
            fields: [
              { name: "connector_ref", type: "string", required: false, description: descApmConnectorRef },
              { name: "connector_refs", type: "array", required: false, itemType: "string", description: descApmListConnectorRefs },
              { name: "limit", type: "number", required: false, description: descApmQueryLimit },
              { name: "offset", type: "number", required: false, description: descApmQueryOffset },
            ],
          },
        },
        recommend_apm_comparator: {
          method: "POST",
          path: `${CHAOS}/v3/probes/apm/comparator`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          timeoutMs: APM_PROBE_TIMEOUT_MS,
          userFixableStatuses: [405],
          bodyBuilder: buildApmComparatorBody,
          responseExtractor: chaosApmComparatorExtract,
          actionDescription: descRecommendApmComparator,
          bodySchema: {
            description: descBodyRecommendApmComparator,
            fields: [
              { name: "probeId", type: "string", required: true, description: descApmComparatorProbeId },
              { name: "lookback", type: "string", required: false, description: descApmLookback },
            ],
          },
        },
        create_apm: {
          method: "POST",
          path: `${CHAOS}/v3/probes/apm/create`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          timeoutMs: APM_PROBE_TIMEOUT_MS,
          userFixableStatuses: [405],
          bodyBuilder: buildApmCreateBody,
          responseExtractor: chaosApmCreateExtract,
          actionDescription: descCreateApmProbe,
          bodySchema: {
            description: descBodyCreateApm,
            fields: [
              { name: "connector_ref", type: "string", required: false, description: descApmConnectorRef },
              { name: "gcp", type: "object", required: false, description: descApmGcp },
              { name: "query", type: "string", required: false, description: descApmQuery },
              { name: "name", type: "string", required: false, description: descApmProbeName },
              { name: "probe_id", type: "string", required: false, description: descApmProbeId },
              { name: "description", type: "string", required: false, description: "Free-form probe description." },
              { name: "tags", type: "array", required: false, itemType: "string", description: "Tags array or comma-separated string." },
              { name: "direction", type: "string", required: false, description: descApmDirection },
              { name: "aggregation", type: "string", required: false, description: descApmAggregation },
              { name: "result_field", type: "string", required: false, description: descApmResultField },
              { name: "application_name", type: "string", required: false, description: descApmApplicationName },
              { name: "lookback", type: "string", required: false, description: descApmLookback },
              { name: "duration_in_min", type: "number", required: false, description: descApmDurationInMin },
              { name: "infrastructure_type", type: "string", required: false, description: "Kubernetes | KubernetesV2 | Linux | Windows | Container. Default Kubernetes." },
              { name: "comparator", type: "object", required: false, description: descApmComparator },
              { name: "run_properties", type: "object", required: false, description: descRunPropertiesField },
              { name: "probes", type: "array", required: false, description: descApmCreateProbes },
            ],
          },
        },
      },
    },

    // ── Chaos Probes in Experiment Run ─────────────────────────────────
    {
      resourceType: "chaos_probe_in_run",
      displayName: "Chaos Probe in Experiment Run",
      description: descChaosProbeInRun,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: [],
      listFilterFields: [
        { name: "experiment_run_ids", description: descExperimentRunIds },
        { name: "notify_ids", description: descNotifyIds },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${CHAOS}/rest/v2/probes/experiment-run`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          bodyBuilder: (input) => {
            const body: Record<string, unknown> = {};
            if (input.experiment_run_ids) {
              body.experimentRunIds = Array.isArray(input.experiment_run_ids)
                ? input.experiment_run_ids
                : (input.experiment_run_ids as string).split(",").map((s: string) => s.trim());
            }
            if (input.notify_ids) {
              body.notifyIds = Array.isArray(input.notify_ids)
                ? input.notify_ids
                : (input.notify_ids as string).split(",").map((s: string) => s.trim());
            }
            return body;
          },
          responseExtractor: chaosProbesInRunExtract,
          description: descListProbesInRun,
          bodySchema: {
            description: descBodyProbesInRun,
            fields: [
              { name: "experiment_run_ids", type: "array", required: false, description: descExperimentRunIds },
              { name: "notify_ids", type: "array", required: false, description: descNotifyIds },
            ],
          },
        },
      },
    },

    // ── Chaos Experiment Templates ─────────────────────────────────────
    {
      resourceType: "chaos_experiment_template",
      displayName: "Chaos Experiment Template",
      description: descChaosExperimentTemplate,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["template_id"],
      compactItem: compactExperimentTemplate,
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentity },
        { name: "infrastructure_type", description: descInfraType },
        { name: "search", description: descTemplateSearch },
        { name: "infrastructure", description: descInfrastructure },
        { name: "tags", description: descTags },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
        { name: "sort_field", description: descSortField, enum: ["name", "lastUpdated", "experimentName"] },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            hub_identity: "hubIdentity",
            infrastructure_type: "infrastructureType",
            search: "search",
            infrastructure: "infrastructure",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            include_all_scope: "includeAllScope",
            tags: "tags",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosPageExtract,
          description: descListExperimentTemplates,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateId" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          paramsSchema: experimentTemplateParams,
          responseExtractor: passthrough,
          description: descGetExperimentTemplate,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/experimenttemplates`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            copyQueryField(input, b, "hub_identity");
            explainMissing(b, { manifest: "full experiment template manifest. A partial manifest overwrites the stored template." });
            if (isBlank(input.hub_identity)) throw new Error("hub_identity is required. List chaos_hub and pass that hub's identity.");
            return { manifest: b.manifest };
          },
          responseExtractor: passthrough,
          description: descBodyExperimentTemplateWrite,
          bodySchema: {
            description: descBodyExperimentTemplateWrite,
            fields: [
              { name: "manifest", type: "string", required: true, description: "Experiment template manifest." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { template_id: "templateId" },
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            copyQueryField(input, b, "hub_identity");
            explainMissing(b, { manifest: "full experiment template manifest. A partial manifest overwrites the stored template." });
            if (isBlank(input.hub_identity)) throw new Error("hub_identity is required. List chaos_hub and pass that hub's identity.");
            if (isBlank(input.template_id)) throw new Error("template_id is required.");
            return { manifest: b.manifest };
          },
          responseExtractor: passthrough,
          description: descBodyExperimentTemplateWrite,
          bodySchema: {
            description: descBodyExperimentTemplateWrite,
            fields: [
              { name: "manifest", type: "string", required: true, description: "Replacement experiment template manifest." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { template_id: "templateId" },
          queryParams: { hub_identity: "hubIdentity" },
          paramsSchema: experimentTemplateParams,
          responseExtractor: passthrough,
          description: descDeleteExperimentTemplate,
        },
      },
      executeActions: {
        create_from_template: {
          method: "POST",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}/launch`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { template_id: "templateId" },
          queryParams: { hub_identity: "hubIdentity", revision: "revision" },
          paramsSchema: experimentTemplateParams,
          injectAccountInBody: true,
          bodyBuilder: (input, config) => {
            const b = coerceBody(input);
            let infraRef = b.infra_ref as string | undefined;
            if (!infraRef && b.infra_id) {
              const envId = b.environment_id as string | undefined;
              const infraId = b.infra_id as string;
              if (infraId.includes("/")) {
                infraRef = infraId;
              } else if (envId) {
                infraRef = `${envId}/${infraId}`;
              }
            }
            if (!infraRef || !infraRef.includes("/")) {
              throw new Error(
                "Missing required field infra_ref for chaos_experiment_template.create_from_template. " +
                "Pass infra_ref as environmentID/infraID, or pass infra_id and environment_id.",
              );
            }
            return {
              name: b.name,
              identity: b.identity,
              infraRef,
              // Snake-case alias so the required-field check, which reads the built
              // body, sees infra_ref. The launch API reads infraRef.
              infra_ref: infraRef,
              importType: (b.import_type as string) ?? "LOCAL",
              ...(b.description ? { description: b.description } : {}),
              ...(b.tags ? { tags: b.tags } : {}),
              accountIdentifier: b.account_id ?? input.account_id,
              organizationIdentifier: b.org_id ?? input.org_id ?? config.HARNESS_ORG,
              projectIdentifier: b.project_id ?? input.project_id ?? config.HARNESS_PROJECT,
            };
          },
          responseExtractor: passthrough,
          actionDescription: descCreateFromTemplate,
          bodySchema: {
            description: descBodyCreateFromTemplate,
            fields: [
              { name: "account_id", type: "string", required: false, description: descAccountIdBody },
              { name: "org_id", type: "string", required: false, description: descOrgIdBody },
              { name: "project_id", type: "string", required: false, description: descProjectIdBody },
              { name: "name", type: "string", required: true, description: descExperimentName },
              { name: "identity", type: "string", required: true, description: descExperimentIdentity },
              { name: "infra_ref", type: "string", required: true, description: descInfraRef },
              { name: "infra_id", type: "string", required: false, description: descInfraIdCreate },
              { name: "environment_id", type: "string", required: false, description: descEnvironmentIdCreate },
              { name: "description", type: "string", required: false, description: descExperimentDescription },
              { name: "tags", type: "array", required: false, description: descExperimentTags },
              { name: "import_type", type: "string", required: false, description: descImportType },
            ],
          },
        },
        list_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}/revisions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateId" },
          queryParams: {
            hub_identity: "hubIdentity",
            page: "page",
            limit: "limit",
          },
          responseExtractor: passthrough,
          // ListExperimentTemplateQuery.Validate does not require hubIdentity.
          actionDescription: descListExperimentTemplateRevisions,
        },
        get_variables: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateId" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          paramsSchema: experimentTemplateParams,
          responseExtractor: passthrough,
          actionDescription: descGetVariables,
        },
        get_yaml: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}/yaml`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateId" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          paramsSchema: experimentTemplateParams,
          responseExtractor: passthrough,
          actionDescription: descGetYaml,
        },
        compare_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/experimenttemplates/{templateId}/compare`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_id: "templateId" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision1: "revision1",
            revision2: "revision2",
          },
          paramsSchema: {
            fields: [
              ...experimentTemplateParams.fields,
              { name: "revision1", required: true, description: "First revision to compare." },
              { name: "revision2", required: true, description: "Second revision to compare." },
            ],
          } satisfies ParamsSchema,
          responseExtractor: passthrough,
          actionDescription: descCompareRevisions,
        },
      },
    },

    // ── Chaos Experiment Variables ──────────────────────────────────────
    {
      resourceType: "chaos_experiment_variable",
      displayName: "Chaos Experiment Variable",
      description: descChaosExperimentVariable,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["experiment_id"],
      listFilterFields: [
        { name: "experiment_id", description: descExperimentId, required: true },
        { name: "is_identity", description: descIsIdentity, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/experiments/{identity}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "true" },
          inputNormalizer: (input) => {
            if (input.is_identity === undefined && looksLikeExperimentUuid(input.experiment_id)) {
              (input as Record<string, unknown>).is_identity = false;
            }
          },
          responseExtractor: chaosRunTimeInputsExtract,
          description: descListExperimentVariables,
        },
      },
    },

    // ── Chaos Component Variables (unified v3) ─────────────────────────
    {
      resourceType: "chaos_component_variable",
      displayName: "Chaos Component Variable",
      description: descChaosComponentVariable,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identifier"],
      relatedResources: [
        { resourceType: "chaos_probe", relationship: "parent", description: "The probe whose variables are being retrieved. Use harness_get with resource_type=chaos_probe to fetch the full probe definition." },
        { resourceType: "chaos_fault", relationship: "parent", description: "The fault whose variables are being retrieved. Use harness_get with resource_type=chaos_fault to fetch the full fault definition." },
        { resourceType: "chaos_action", relationship: "parent", description: "The action whose variables are being retrieved. Use harness_get with resource_type=chaos_action to fetch the full action definition." },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${CHAOS}/v3/integrations/get-chaos-component-variable`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            type: "type",
            identifier: "identifier",
            hub_reference: "hubReference",
          },
          // Registry only enforces listFilterFields.required for operation==="list"
          // and this resource has only `get`, so we validate locally via preflight.
          paramsSchema: {
            fields: [
              { name: "type", required: true, description: `${descComponentType} (Fault | Probe | Action)` },
              { name: "identifier", required: true, description: descComponentIdentifier },
              { name: "hub_reference", required: false, description: descComponentHubReference },
            ],
          } satisfies ParamsSchema,
          preflight: async ({ input }) => {
            const missing: string[] = [];
            if (input.type === undefined || input.type === "") missing.push("type");
            if (input.identifier === undefined || input.identifier === "") missing.push("identifier");
            if (missing.length > 0) {
              throw new Error(
                `Missing required field(s) for get on chaos_component_variable: ${missing.join(", ")}. ` +
                `Both 'type' (Fault | Probe | Action) and 'identifier' must be provided.`,
              );
            }
          },
          responseExtractor: chaosComponentVarExtract,
          description: descGetComponentVariable,
        },
      },
    },

    // ── Chaos Experiment Input Sets ──────────────────────────────────
    {
      resourceType: "chaos_input_set",
      displayName: "Chaos Experiment Input Set",
      description: descChaosInputSet,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["experiment_id", "inputset_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/experiments/{experimentId}/inputsets",
      listFilterFields: [
        { name: "experiment_id", description: descExperimentId, required: true },
        { name: "is_identity", description: descIsIdentity, type: "boolean" },
      ],
      relatedResources: [
        { resourceType: "chaos_experiment", relationship: "parent", description: "The experiment this input set belongs to." },
        { resourceType: "chaos_experiment_variable", relationship: "related", description: "Variables that can be overridden via the input set spec." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/experiments/{identity}/inputsets`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { experiment_id: "identity" },
          queryParams: { page: "page", limit: "limit", search: "search", is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "false" },
          responseExtractor: chaosInputSetListExtract,
          description: descListInputSets,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/experiments/{identity}/inputsets/{inputsetIdentity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { experiment_id: "identity", inputset_id: "inputsetIdentity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "false" },
          responseExtractor: ngExtract,
          description: descGetInputSet,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/experiments/{identity}/inputsets`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { experiment_id: "identity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "false" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              identity: b.identity,
              name: b.name,
              description: b.description,
              spec: b.spec,
            };
          },
          responseExtractor: ngExtract,
          description: descCreateInputSet,
          bodySchema: {
            description: "Create a new input set with variable overrides for a chaos experiment.",
            fields: [
              { name: "identity", type: "string", required: true, description: descInputSetIdentityField },
              { name: "name", type: "string", required: false, description: descInputSetName },
              { name: "description", type: "string", required: false, description: descInputSetDescription },
              { name: "spec", type: "string", required: true, description: descInputSetSpec },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/experiments/{identity}/inputsets/{inputsetIdentity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { experiment_id: "identity", inputset_id: "inputsetIdentity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "false" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              name: b.name,
              description: b.description,
              spec: b.spec,
            };
          },
          responseExtractor: ngExtract,
          description: descUpdateInputSet,
          bodySchema: {
            description: "Update an existing input set. Spec is required; name and description are optional.",
            fields: [
              { name: "name", type: "string", required: false, description: descInputSetName },
              { name: "description", type: "string", required: false, description: descInputSetDescription },
              { name: "spec", type: "string", required: true, description: descInputSetSpec },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/experiments/{identity}/inputsets/{inputsetIdentity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { experiment_id: "identity", inputset_id: "inputsetIdentity" },
          queryParams: { is_identity: "isIdentity" },
          defaultQueryParams: { isIdentity: "false" },
          responseExtractor: passthrough,
          description: descDeleteInputSet,
        },
      },
    },

    // ── Chaos Infrastructure — Linux / Machine ─────────────────────────
    {
      resourceType: "chaos_infrastructure",
      displayName: "Chaos Infrastructure (Linux)",
      description: descChaosInfrastructure,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["infra_id"],
      listFilterFields: [
        { name: "status", description: descInfraStatus, enum: ["Active", "All"] },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${CHAOS}/rest/machine/infras`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          staticQueryParams: { infraType: "Linux" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
          },
          bodyBuilder: (input) => {
            const filter: Record<string, unknown> = {};
            const statusInput = input.status as string | undefined;
            if (statusInput && statusInput !== "All") {
              filter.status = statusInput;
            } else if (!statusInput) {
              filter.status = "Active";
            }
            return {
              filter,
              sort: { field: "NAME", ascending: true },
            };
          },
          responseExtractor: chaosInfraListExtract,
          description: descListLinuxInfra,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/machine/infra/{id}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { infra_id: "id" },
          queryParams: { infra_type: "infraType" },
          defaultQueryParams: { infraType: "Linux" },
          responseExtractor: passthrough,
          description: "GET /rest/machine/infra/{id}. infra_id is the path id. infra_type defaults to Linux.",
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/machine/infra`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { infra_type: "infraType" },
          defaultQueryParams: { infraType: "Linux" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            copyQueryField(input, b, "infra_type");
            if (isBlank(b.environmentID)) b.environmentID = b.environment_id;
            explainMissing(b, {
              name: "infrastructure name.",
              environmentID: "Harness environment id. environment_id is accepted.",
            });
            const tags = toTagList(b.tags);
            return {
              name: b.name,
              environmentID: b.environmentID,
              ...(b.description ? { description: b.description } : {}),
              ...(tags ? { tags } : {}),
              ...(b.version ? { version: b.version } : {}),
              ...(b.load_enabled != null || b.loadEnabled != null ? { loadEnabled: parseBool(b.load_enabled ?? b.loadEnabled) } : {}),
              ...(b.k8s_infra_reference || b.k8sInfraReference ? { k8sInfraReference: b.k8s_infra_reference ?? b.k8sInfraReference } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descMachineInfraWrite,
          bodySchema: {
            description: descMachineInfraWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Infrastructure name." },
              { name: "environmentID", type: "string", required: true, description: `${descEnvironmentId} environment_id is accepted.` },
              { name: "description", type: "string", required: false, description: "Optional description." },
              { name: "tags", type: "array", required: false, description: "Optional tags." },
              { name: "version", type: "string", required: false, description: "Chaos infrastructure version. Create only. Update does not store version." },
              { name: "loadEnabled", type: "boolean", required: false, description: "Whether load testing is enabled. load_enabled is accepted; true or the string \"true\" enables it, and the string \"false\" is false. Omit and the API stores false." },
              { name: "k8sInfraReference", type: "string", required: false, description: "Kubernetes infra this machine is linked to for remote runs. k8s_infra_reference is accepted." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/machine/infra/{id}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { infra_id: "id" },
          queryParams: { infra_type: "infraType" },
          defaultQueryParams: { infraType: "Linux" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            explainMissing(b, { name: "infrastructure name." });
            if (isBlank(input.infra_id)) throw new Error("infra_id is required.");
            const environmentID = b.environmentID ?? b.environment_id;
            const tags = toTagList(b.tags);
            return {
              name: b.name,
              ...(environmentID ? { environmentID } : {}),
              ...(b.description ? { description: b.description } : {}),
              ...(tags ? { tags } : {}),
              ...(b.load_enabled != null || b.loadEnabled != null ? { loadEnabled: parseBool(b.load_enabled ?? b.loadEnabled) } : {}),
              ...(b.k8s_infra_reference || b.k8sInfraReference ? { k8sInfraReference: b.k8s_infra_reference ?? b.k8sInfraReference } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descMachineInfraWrite,
          bodySchema: {
            description: descMachineInfraWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Infrastructure name." },
              { name: "environmentID", type: "string", required: false, description: `${descEnvironmentId} environment_id is accepted.` },
              { name: "description", type: "string", required: false, description: "Optional description. Get the infra and send the current value back unless you mean to change it." },
              { name: "tags", type: "array", required: false, description: "Optional tags. Get the infra and send the current tags back unless you mean to change them." },
              { name: "loadEnabled", type: "boolean", required: false, description: "Whether load testing is enabled. load_enabled is accepted; true or the string \"true\" enables it, and the string \"false\" is false. Omit and the API stores false, which turns load testing off. Get the infra and send the current value back unless you mean to change it." },
              { name: "k8sInfraReference", type: "string", required: false, description: "Kubernetes infra this machine is linked to for remote runs. k8s_infra_reference is accepted. Get the infra and send the current value back unless you mean to change it." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/machine/infra/{id}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { infra_id: "id" },
          queryParams: { infra_type: "infraType" },
          defaultQueryParams: { infraType: "Linux" },
          responseExtractor: passthrough,
          description: "DELETE /rest/machine/infra/{id}. infra_id is required. infra_type defaults to Linux.",
        },
      },
    },

    // ── Load Tests ─────────────────────────────────────────────────────
    // Note: Load test API uses a different service path (loadTest/manager/api)
    // than the chaos manager (chaos/manager/api), per v1 Go code.
    // Like the chaos REST API, it scopes via organizationIdentifier (CHAOS_SCOPE).
    {
      resourceType: "chaos_loadtest",
      displayName: "Chaos Load Test",
      description: descChaosLoadtest,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["loadtest_id"],
      compactItem: compactLoadTest,
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/load-tests/{loadtestId}",
      listFilterFields: [
        { name: "environment_id", description: descEnvironmentId },
        { name: "tool_type", description: descLoadtestType, enum: ["Locust", "K6", "JMeter"] },
        { name: "tags", description: descLoadtestTags },
        { name: "search", description: "Free-text search. NOTE: backend currently matches only the load test's display name (substring, case-insensitive) -- it does not match identity/slug and is not fuzzy or prefix-tolerant." },
        { name: "sort_field", description: "Field to sort by (e.g. createdAt, updatedAt, name)." },
        { name: "sort_ascending", description: "Sort ascending when true, descending when false.", type: "boolean" },
      ],
      diagnosticHint: "Load tests are looked up by their identity slug (e.g. 'mcplocustscript001'), not the uniqueId UUID. If you only have a uniqueId, call harness_list resource_type=chaos_loadtest (optionally with search_term) and use the matching item's 'identity'/'loadtestId' field instead.",
      relatedResources: [
        {
          resourceType: "chaos_infrastructure",
          relationship: "prerequisite",
          description:
            "Linux VM load-runner infrastructure (user-owned only; skip when managed_infra=true). When the load test targets Linux VM (target_type='machine-chaos-linux', the default for user-owned tests), its 'environmentID' supplies environment_id and its 'infraID' supplies infra_id. Only loadEnabled + ACTIVE infras are usable. In MCP, Linux VM supports tool_type Locust only -- K6 (a genuine backend restriction) and JMeter (an MCP/UI-parity restriction; the backend itself allows Linux JMeter) with a Linux target_type are rejected by MCP.",
        },
        {
          resourceType: "chaos_enabled_infrastructure",
          relationship: "prerequisite",
          description:
            "Customer Kubernetes load-runner infrastructure (user-owned only; skip when managed_infra=true). When the load test targets customer Kubernetes, filter this list by infra_type='KubernetesV2'; its 'environmentID' supplies environment_id and its 'infraID' supplies infra_id. Kubernetes infra supports tool_type Locust, K6, or JMeter. IMPORTANT: target_type MUST be explicitly set to 'kubernetes' -- it is not auto-derived from which infra list you picked from; omitting it defaults to Linux naming and dispatches wrong.",
        },
        {
          resourceType: "chaos_service",
          relationship: "prerequisite",
          description:
            "Resilience Testing Services attached to a user-owned load test (skip when managed_infra=true — managed tests cannot link chaos services). List with infrastructure_ids='<environment_id>/<infra_id>' to see services already onboarded on the chosen load-runner infra. A user may pick one or more identities from the list, OR onboard a brand-new service via chaos_service's create flow (see chaos_service.relatedResources for the discovered_agent/discovered_service chain) regardless of whether the list is empty -- creating a new service is a user-intent decision, not gated on list length. The chosen identity/identities are passed on the load test as service_references (required when the account has CHAOS_RISK_SERVICES_ENABLED on).",
        },
        {
          resourceType: "chaos_loadtest_run",
          relationship: "child",
          description:
            "Runs of this load test, started via the run action above. List with loadtest_id=<this load test's identity> to find run identities, then check a run's status and AI-generated performance insights on chaos_loadtest_run itself.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/load-tests`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            environment_id: "environmentIdentifier",
            tool_type: "toolType",
            tags: "tags",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
          },
          responseExtractor: chaosLoadTestListExtract,
          description: descListLoadtests,
        },
        get: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/load-tests/{loadtestId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { loadtest_id: "loadtestId" },
          responseExtractor: chaosLoadTestExtract,
          description: descGetLoadtest,
        },
        create: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/load-tests`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            rejectLegacyLoadtestFields(b);
            const name = (b.name as string) ?? "";
            if (!name) {
              throw new Error("name is required.");
            }

            // identity is the slug-constrained key; auto-derive from name when omitted.
            const slug = (s: string) => s.replace(/[^a-zA-Z0-9]/g, "");
            const identity = (b.identity as string) || slug(name) || randomUUID();
            if (!/^[a-zA-Z0-9_]+$/.test(identity)) {
              throw new Error(
                `Invalid identity '${identity}': only letters, numbers and underscores are allowed (derived from name when omitted).`,
              );
            }

            // Tool type: Locust (default), K6, or JMeter. Gatling/Custom are deprecated
            // and the backend now rejects them with a 400.
            const toolType = ((b.tool_type as string) ?? "Locust") as
              | "Locust"
              | "K6"
              | "JMeter";
            if (toolType !== "Locust" && toolType !== "K6" && toolType !== "JMeter") {
              throw new Error(`tool_type '${toolType}' must be 'Locust', 'K6', or 'JMeter'.`);
            }

            const managedInfra = parseOptionalManagedInfra(b);
            const targetTypeField = parseOptionalLoadtestStringField(b, "target_type", "targetType");
            const envField = parseOptionalLoadtestStringField(b, "environment_id", "environmentIdentifier");
            const infraField = parseOptionalLoadtestStringField(b, "infra_id", "infraIdentifier");
            const rawServiceRefs = b.service_references ?? b.serviceReferences;

            if (managedInfra === true) {
              assertManagedInfraInputs({ targetTypeField, envField, infraField, rawServiceRefs });
            } else {
              if (targetTypeField.provided && !targetTypeField.value) {
                throw new Error("'target_type' cannot be empty.");
              }
              const missing = [
                !envField.value ? "environment_id" : "",
                !infraField.value ? "infra_id" : "",
              ].filter(Boolean);
              if (missing.length > 0) {
                throw new Error(
                  `${missing.join(" and ")} required when managed_infra is false or omitted. Omit them only when managed_infra=true.`,
                );
              }
            }

            const environmentIdentifier = envField.value;
            const infraIdentifier = infraField.value;
            const targetType = managedInfra === true ? "kubernetes" : (targetTypeField.value ?? "machine-chaos-linux");
            if ((toolType === "K6" || toolType === "JMeter") && targetType !== "kubernetes") {
              throw new Error(`${toolType} load tests require target_type='kubernetes'.`);
            }

            const targetUrl = (b.target_url ?? b.targetUrl) as string | undefined;
            const script = b.script as string | undefined;
            const scriptImage = (b.script_image ?? b.scriptImage) as string | undefined;
            const scriptSource =
              (b.script_source as string) ?? (scriptImage != null ? "image" : "inline");

            // Normalise tags (accept array or comma-separated string; default []).
            const rawTags = b.tags;
            const tags: string[] = Array.isArray(rawTags)
              ? (rawTags as string[])
              : typeof rawTags === "string"
                ? (rawTags as string).split(",").map((t) => t.trim()).filter(Boolean)
                : [];

            // Build toolConfig.<tool>. JMeter builds from scalars by default;
            // 'tool_config' remains an escape hatch for advanced/back-compat callers
            // (e.g. .zip bundles) who want to hand-construct the object.
            let toolBlock: Record<string, unknown>;
            if (toolType === "K6") {
              toolBlock = buildK6ToolConfig(b, { scriptSource, script, targetUrl });
            } else if (toolType === "Locust") {
              toolBlock = buildLocustToolConfig(b, { scriptSource, script, targetUrl });
            } else {
              const supplied = b.tool_config as Record<string, unknown> | undefined;
              toolBlock = supplied != null
                ? ((supplied.jmeter as Record<string, unknown>) ?? supplied)
                : buildJMeterToolConfig(b, { scriptSource, script });
            }
            const toolKey = toolType.toLowerCase();
            const toolConfig: Record<string, unknown> = { [toolKey]: toolBlock };

            // Variables live under toolConfig.<tool>.variables.
            if (Array.isArray(b.variables)) {
              (toolBlock as Record<string, unknown>).variables = b.variables;
            }

            const body: Record<string, unknown> = {
              identity,
              name,
              description: (b.description as string) ?? "",
              tags,
              targetType,
              toolType,
              toolConfig,
            };
            if (managedInfra !== undefined) {
              body.managedInfra = managedInfra;
            }
            if (!managedInfra) {
              body.environmentIdentifier = environmentIdentifier;
              body.infraIdentifier = infraIdentifier;
            }

            // Optional pass-through fields.
            if (!managedInfra && rawServiceRefs != null) body.serviceReferences = rawServiceRefs;
            if (b.cleanup_policy != null) body.cleanupPolicy = b.cleanup_policy;
            if (b.max_duration_sec != null) body.maxDurationSec = b.max_duration_sec;
            if (b.resources != null) body.resources = b.resources;

            // Optional canonical YAML manifest (backend accepts it as an alternative
            // source; MCP still sends toolConfig authoritatively).
            const yamlManifest = buildLoadtestYamlManifest({
              name,
              description: b.description as string | undefined,
              tags,
              serviceReferences: body.serviceReferences as string[] | undefined,
              identity,
              toolType,
              targetType,
              toolBlock,
              environmentIdentifier,
              infraIdentifier,
              managedInfra,
              cleanupPolicy: body.cleanupPolicy as string | undefined,
              resources: body.resources as Record<string, unknown> | undefined,
            });
            body.yaml = Buffer.from(yamlManifest, "utf8").toString("base64");

            // Snake-case aliases for the registry's required-field validator (which
            // checks the built body against the snake_case bodySchema field names).
            if (!managedInfra) {
              if (environmentIdentifier != null) body.environment_id = environmentIdentifier;
              if (infraIdentifier != null) body.infra_id = infraIdentifier;
            }

            return body;
          },
          responseExtractor: chaosLoadTestExtract,
          description: descCreateLoadtest,
          bodySchema: {
            description: descBodyLoadtestDefinition,
            fields: [
              { name: "name", type: "string", required: true, description: descLoadtestName },
              { name: "managed_infra", type: "boolean", required: false, description: descLoadtestManagedInfra },
              { name: "environment_id", type: "string", required: false, description: descLoadtestEnvId },
              { name: "infra_id", type: "string", required: false, description: descLoadtestInfraId },
              { name: "identity", type: "string", required: false, description: descLoadtestIdentity },
              { name: "description", type: "string", required: false, description: descLoadtestDescription },
              { name: "tags", type: "array", required: false, description: descLoadtestTags },
              { name: "target_type", type: "string", required: false, description: descLoadtestTargetType },
              { name: "tool_type", type: "string", required: false, description: descLoadtestType },
              { name: "target_url", type: "string", required: false, description: descLoadtestTargetUrl },
              { name: "script_source", type: "string", required: false, description: descLoadtestScriptSource },
              { name: "script", type: "string", required: false, description: descLoadtestScript },
              { name: "script_image", type: "string", required: false, description: descLoadtestScriptImage },
              { name: "script_entrypoint", type: "string", required: false, description: descLoadtestScriptEntrypoint },
              { name: "load_args", type: "string", required: false, description: descLoadtestLoadArgs },
              { name: "image_pull_secret", type: "string", required: false, description: descLoadtestImagePullSecret },
              { name: "users", type: "number", required: false, description: descLoadtestUsers },
              { name: "spawn_rate", type: "number", required: false, description: "Locust spawn rate (users/sec)." },
              { name: "duration_sec", type: "number", required: false, description: descLoadtestDurationSec },
              { name: "ramp_up_sec", type: "number", required: false, description: descLoadtestRampUpSec },
              { name: "worker_count", type: "number", required: false, description: descLoadtestWorkerCount },
              { name: "host_url", type: "string", required: false, description: descLoadtestHostUrl },
              { name: "rps_limit", type: "number", required: false, description: descLoadtestRpsLimit },
              { name: "iterations", type: "number", required: false, description: descLoadtestIterations },
              { name: "env_vars", type: "array", required: false, description: descLoadtestEnvVars },
              { name: "properties", type: "array", required: false, description: descLoadtestProperties },
              { name: "thresholds", type: "array", required: false, description: descLoadtestThresholds },
              { name: "variables", type: "array", required: false, description: "Custom template.Variable entries stored under toolConfig.<tool>.variables." },
              { name: "tool_config", type: "object", required: false, description: "JMeter-only pass-through toolConfig.jmeter object -- escape hatch for advanced/back-compat use (e.g. .zip test-plan bundles). Ignored for K6/Locust on create (use the scalar fields for those); not required for JMeter either -- prefer script/script_image/properties/env_vars/thresholds/worker_count unless you need this override." },
              { name: "service_references", type: "array", required: false, description: "chaosService identity strings; required when CHAOS_RISK_SERVICES_ENABLED is on." },
              { name: "cleanup_policy", type: "string", required: false, description: descLoadtestCleanupPolicy },
              { name: "max_duration_sec", type: "number", required: false, description: "Per-load-test hard cap on any run." },
              { name: "resources", type: "object", required: false, description: descLoadtestResources },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS_LOADTEST}/v1/load-tests/{loadtestId}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { loadtest_id: "loadtestId" },
          skipScopeBodyInjection: true,
          confirmPrefetch: prefetchLoadtestManagedSwitch,
          confirmNote: buildLoadtestUpdateConfirmNote,
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            rejectLegacyLoadtestFields(b);
            const body: Record<string, unknown> = {};
            const managedInfra = parseOptionalManagedInfra(b);
            const targetTypeField = parseOptionalLoadtestStringField(b, "target_type", "targetType");
            const envField = parseOptionalLoadtestStringField(b, "environment_id", "environmentIdentifier");
            const infraField = parseOptionalLoadtestStringField(b, "infra_id", "infraIdentifier");
            const rawServiceRefs = b.service_references ?? b.serviceReferences;

            if (managedInfra === true) {
              assertManagedInfraInputs({ targetTypeField, envField, infraField, rawServiceRefs });
              body.managedInfra = true;
              body.targetType = "kubernetes";
            } else {
              if (envField.provided && !envField.value) {
                throw new Error("'environment_id' cannot be empty.");
              }
              if (infraField.provided && !infraField.value) {
                throw new Error("'infra_id' cannot be empty.");
              }
              if (targetTypeField.provided && !targetTypeField.value) {
                throw new Error("'target_type' cannot be empty.");
              }
              if (managedInfra === false) body.managedInfra = false;
              if (rawServiceRefs != null) body.serviceReferences = rawServiceRefs;
              if (envField.value != null) body.environmentIdentifier = envField.value;
              if (infraField.value != null) body.infraIdentifier = infraField.value;
              if (targetTypeField.value != null) body.targetType = targetTypeField.value;
            }

            if (b.name != null) body.name = b.name;
            if (b.description != null) body.description = b.description;
            if (b.tags != null) body.tags = b.tags;
            if (b.max_duration_sec != null) body.maxDurationSec = b.max_duration_sec;
            if (b.cleanup_policy != null) body.cleanupPolicy = b.cleanup_policy;
            if (b.resources != null) body.resources = b.resources;

            // tool_type is never sent to the API (immutable after creation) --
            // used only internally to pick the right scalar builder / wrap key.
            const toolType = b.tool_type as "Locust" | "K6" | "JMeter" | undefined;
            const toolConfigEscapeHatch = b.tool_config as Record<string, unknown> | undefined;

            // Same scalar surface as create -- if any of these are present,
            // toolConfig.<tool> must be rebuilt wholesale (server does a full
            // overwrite; see UpdateLoadTestRequest.ToolConfig in loadTestManager).
            const SCALAR_TOOL_FIELDS = [
              "target_url", "script_source", "script", "script_image", "script_entrypoint",
              "load_args", "image_pull_secret", "users", "spawn_rate", "duration_sec",
              "ramp_up_sec", "worker_count", "host_url", "rps_limit", "iterations",
              "env_vars", "properties", "thresholds",
            ] as const;
            const hasScalarToolField = SCALAR_TOOL_FIELDS.some((f) => b[f] != null);

            if (hasScalarToolField) {
              if (toolType == null) {
                throw new Error(
                  "tool_type is required to edit script/tunables/properties/thresholds/env_vars on update -- call harness_get first if you don't know the existing tool_type.",
                );
              }
              if (toolType !== "Locust" && toolType !== "K6" && toolType !== "JMeter") {
                throw new Error(`tool_type '${toolType}' must be 'Locust', 'K6', or 'JMeter'.`);
              }
              const targetUrl = (b.target_url ?? b.targetUrl) as string | undefined;
              const script = b.script as string | undefined;
              const scriptImage = (b.script_image ?? b.scriptImage) as string | undefined;
              const scriptSource =
                (b.script_source as string) ?? (scriptImage != null ? "image" : "inline");

              let toolBlock: Record<string, unknown>;
              if (toolType === "K6") {
                toolBlock = buildK6ToolConfig(b, { scriptSource, script, targetUrl });
              } else if (toolType === "Locust") {
                toolBlock = buildLocustToolConfig(b, { scriptSource, script, targetUrl });
              } else {
                toolBlock = buildJMeterToolConfig(b, { scriptSource, script });
              }
              // Mirrors create: variables live under toolConfig.<tool>.variables,
              // which ReconcileToolConfigVariables prefers over the top-level
              // field -- do not also set body.variables to avoid two sources.
              if (Array.isArray(b.variables)) {
                toolBlock.variables = b.variables;
              }
              body.toolConfig = { [toolType.toLowerCase()]: toolBlock };
            } else if (toolConfigEscapeHatch != null) {
              if (toolType != null) {
                const toolKey = toolType.toLowerCase();
                const inner =
                  (toolConfigEscapeHatch[toolKey] as Record<string, unknown> | undefined) ??
                  toolConfigEscapeHatch;
                body.toolConfig = { [toolKey]: inner };
              } else {
                // Back-compat: caller already sends the fully-wired { <tool>: {...} } shape.
                body.toolConfig = toolConfigEscapeHatch;
              }
              if (b.variables != null) body.variables = b.variables;
            } else if (b.variables != null) {
              // No toolConfig rebuild in this call -- variables-only update,
              // top-level field (server falls back to it when
              // toolConfig.<tool>.variables is empty).
              body.variables = b.variables;
            }

            return body;
          },
          responseExtractor: chaosLoadTestExtract,
          description: descUpdateLoadtest,
          bodySchema: {
            description: descUpdateLoadtest,
            fields: [
              { name: "name", type: "string", required: false, description: descLoadtestName },
              { name: "description", type: "string", required: false, description: descLoadtestDescription },
              { name: "tags", type: "array", required: false, description: descLoadtestTags },
              { name: "managed_infra", type: "boolean", required: false, description: descLoadtestManagedInfraUpdate },
              { name: "service_references", type: "array", required: false, description: "chaosService identity strings; a non-null slice must be non-empty." },
              { name: "environment_id", type: "string", required: false, description: descLoadtestEnvId },
              { name: "infra_id", type: "string", required: false, description: descLoadtestInfraId },
              { name: "target_type", type: "string", required: false, description: descLoadtestTargetType },
              { name: "max_duration_sec", type: "number", required: false, description: "Per-load-test hard cap on any run." },
              { name: "cleanup_policy", type: "string", required: false, description: descLoadtestCleanupPolicy },
              { name: "resources", type: "object", required: false, description: descLoadtestResources },
              { name: "tool_type", type: "string", required: false, description: descLoadtestType },
              { name: "target_url", type: "string", required: false, description: descLoadtestTargetUrl },
              { name: "script_source", type: "string", required: false, description: descLoadtestScriptSource },
              { name: "script", type: "string", required: false, description: descLoadtestScript },
              { name: "script_image", type: "string", required: false, description: descLoadtestScriptImage },
              { name: "script_entrypoint", type: "string", required: false, description: descLoadtestScriptEntrypoint },
              { name: "load_args", type: "string", required: false, description: descLoadtestLoadArgs },
              { name: "image_pull_secret", type: "string", required: false, description: descLoadtestImagePullSecret },
              { name: "users", type: "number", required: false, description: descLoadtestUsers },
              { name: "spawn_rate", type: "number", required: false, description: "Locust spawn rate (users/sec)." },
              { name: "duration_sec", type: "number", required: false, description: descLoadtestDurationSec },
              { name: "ramp_up_sec", type: "number", required: false, description: descLoadtestRampUpSec },
              { name: "worker_count", type: "number", required: false, description: descLoadtestWorkerCount },
              { name: "host_url", type: "string", required: false, description: descLoadtestHostUrl },
              { name: "rps_limit", type: "number", required: false, description: descLoadtestRpsLimit },
              { name: "iterations", type: "number", required: false, description: descLoadtestIterations },
              { name: "env_vars", type: "array", required: false, description: descLoadtestEnvVars },
              { name: "properties", type: "array", required: false, description: descLoadtestProperties },
              { name: "thresholds", type: "array", required: false, description: descLoadtestThresholds },
              { name: "tool_config", type: "object", required: false, description: "Advanced escape hatch to hand-construct toolConfig.<tool> directly (e.g. JMeter .zip bundles) instead of the scalar fields above. Pass 'tool_type' alongside it so MCP wraps/unwraps it consistently with create; without 'tool_type' it is sent to the API exactly as given (must already be the full '{ <tool>: {...} }' wire shape). Full replacement of toolConfig.<tool> either way -- null/omit to keep existing." },
              { name: "variables", type: "array", required: false, description: "Full replacement variables list; null to keep existing. When also editing script/tunables via the scalar fields above, this is nested into toolConfig.<tool>.variables instead of sent top-level (mirrors create)." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS_LOADTEST}/v1/load-tests/{loadtestId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { loadtest_id: "loadtestId" },
          responseExtractor: passthrough,
          description: descDeleteLoadtest,
        },
      },
      executeActions: {
        run: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/load-tests/{loadtestId}/runs`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          pathParams: { loadtest_id: "loadtestId" },
          // CreateLoadTestRunRequest.Identity is binding:"required" — send a UUID
          // when the caller doesn't supply one so ShouldBindJSON succeeds.
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const body: Record<string, unknown> = {
              identity: (b.run_identity as string) ?? randomUUID(),
            };
            if (b.run_name != null) body.name = b.run_name;
            if (b.values != null) body.values = b.values;
            if (b.runtime_values != null) body.runtimeValues = b.runtime_values;
            return body;
          },
          responseExtractor: passthrough,
          actionDescription: descRunLoadtest,
          bodySchema: {
            description: "Run parameters (all optional).",
            fields: [
              { name: "run_identity", type: "string", required: false, description: "Client-supplied identity for the run; a UUID is generated when omitted." },
              { name: "run_name", type: "string", required: false, description: "Optional display name for the run." },
              { name: "values", type: "array", required: false, description: "Runtime override values for load-test Variables (template.InputMinimum entries)." },
              { name: "runtime_values", type: "object", required: false, description: "Path-keyed runtime overrides for toolConfig '<+input>' leaves." },
            ],
          },
        },
        stop: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}/stop`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { run_id: "runId" },
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          actionDescription: descStopLoadtest,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        estimate_workers: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/load-tests/worker-estimate`,
          // Stateless: nothing is persisted, so retries are safe.
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          // Scope goes on the query string only; the body is just the estimate inputs.
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);

            // load_test_identity is a query param; accept it inside body, or as resource_id.
            if (input.load_test_identity === undefined) {
              const identity = b.load_test_identity ?? input.loadtest_id;
              if (identity !== undefined) input.load_test_identity = identity;
            }

            const toolType = normalizeLoadTestToolType(b.tool_type ?? b.toolType);

            const targetUsers = (b.target_users ?? b.targetUsers) as number | undefined;
            if (typeof targetUsers !== "number" || !Number.isFinite(targetUsers) || targetUsers <= 0) {
              throw new Error(`target_users must be greater than zero, got ${targetUsers}.`);
            }

            const targetRps = (b.target_rps ?? b.targetRps) as number | undefined;
            if (targetRps != null && (typeof targetRps !== "number" || !Number.isFinite(targetRps) || targetRps < 0)) {
              throw new Error(`target_rps must not be negative, got ${targetRps}.`);
            }

            // Omitted means the backend default (0.8).
            const headroom = b.headroom as number | undefined;
            if (headroom != null && (typeof headroom !== "number" || !(headroom > 0 && headroom <= 1))) {
              throw new Error(`headroom must be within (0, 1], got ${headroom}.`);
            }

            const body: Record<string, unknown> = { toolType, targetUsers };
            if (targetRps != null) body.targetRps = targetRps;
            if (b.resources != null) body.resources = b.resources;
            if (headroom != null) body.headroom = headroom;
            return withRequiredFieldAliases(body, { tool_type: toolType, target_users: targetUsers });
          },
          responseExtractor: passthrough,
          actionDescription: descEstimateWorkers,
          bodySchema: {
            description: descBodyEstimateWorkers,
            fields: [
              { name: "tool_type", type: "string", required: true, description: descEstimateToolType },
              { name: "target_users", type: "number", required: true, description: descEstimateTargetUsers },
              { name: "target_rps", type: "number", required: false, description: descEstimateTargetRps },
              { name: "resources", type: "object", required: false, description: descEstimateResources },
              { name: "headroom", type: "number", required: false, description: descEstimateHeadroom },
              { name: "load_test_identity", type: "string", required: false, description: descEstimateLoadTestIdentity },
            ],
          },
          paramsSchema: {
            fields: [
              { name: "load_test_identity", required: false, description: descEstimateLoadTestIdentity },
            ],
          } satisfies ParamsSchema,
        },

        // Stateless: generates a script and persists nothing.
        convert_har: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/load-tests/convert-har`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          // Scope is read from the query string; the body is only toolType + harContent.
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);

            const toolType = normalizeLoadTestToolType(b.tool_type ?? b.toolType);

            const harContent = encodeHarContent(b.har_content ?? b.harContent);

            return withRequiredFieldAliases({ toolType, harContent }, { tool_type: toolType, har_content: harContent });
          },
          responseExtractor: chaosHarConvertExtract,
          actionDescription: descConvertHar,
          bodySchema: {
            description: descBodyConvertHar,
            fields: [
              { name: "tool_type", type: "string", required: true, description: descConvertHarToolType },
              { name: "har_content", type: "string", required: true, description: descConvertHarContent },
            ],
          },
        },
      },
    },

    // ── Chaos Load Test Run (read-only view of a chaos_loadtest.run instance) ──
    // Runs are created/stopped via chaos_loadtest's own run/stop actions --
    // this resource exists to check a run's status and its AI insights.
    //   GET  /v1/load-tests/{identity}/runs        (list, scoped to one load test)
    //   GET  /v1/runs/{identity}                    (get)
    //   GET  /v1/runs/{identity}/ai-insights        (ai_insights action)
    //   POST /v1/runs/{identity}/ai-insights        (generate_ai_insights action)
    //   GET  /v1/runs/{identity}                    (status + live_metrics actions)
    //   GET  /v1/runs/{identity}/metrics/timeseries (live_metrics, series points)
    {
      resourceType: "chaos_loadtest_run",
      displayName: "Chaos Load Test Run",
      description: descChaosLoadtestRun,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["run_id"],
      compactItem: compactLoadTestRun,
      diagnosticHint:
        "generate_ai_insights 409s mean one of: insights already Ready (read them via ai_insights instead of retrying), insights already Generating (poll ai_insights instead of retrying), or the run has not finished (PreparingInfra/Pending/Running/Stopping -- Finished/Stopped/Failed all count as finished). A 501 means AI insights are not enabled for this deployment at all; do not retry either.",
      relatedResources: [
        {
          resourceType: "chaos_loadtest",
          relationship: "parent",
          description:
            "The load test this run belongs to -- its identity is loadtest_id, required on list. chaos_loadtest.run creates a run of it and returns the run's own identity to use here as run_id.",
        },
      ],
      listFilterFields: [
        { name: "loadtest_id", required: true, description: descRunLoadtestId },
        {
          name: "status",
          description: descRunStatusFilter,
          enum: ["PreparingInfra", "Pending", "Running", "Stopping", "Stopped", "Finished", "Failed"],
        },
        { name: "search", description: descRunSearch },
        {
          name: "sort_field",
          description: descSortField,
          enum: ["name", "createdAt", "updatedAt", "runSequence", "startedAt", "lastExecuted", "lastUpdated"],
        },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/load-tests/{loadtestId}/runs`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { loadtest_id: "loadtestId" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            status: "status",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
          },
          responseExtractor: chaosLoadTestRunListExtract,
          description: descListLoadtestRuns,
        },
        get: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { run_id: "runId" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          responseExtractor: chaosLoadTestRunExtract,
          description: descGetLoadtestRun,
        },
      },
      executeActions: {
        ai_insights: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}/ai-insights`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { run_id: "runId" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          // No request body; scope goes on the query string.
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: descGetRunAIInsights,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: {
            fields: [
              { name: "load_test_identity", required: false, description: descRunAIInsightsLoadTestIdentity },
            ],
          } satisfies ParamsSchema,
        },
        generate_ai_insights: {
          method: "POST",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}/ai-insights`,
          // A repeat request while generating or after Ready returns 409.
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { run_id: "runId" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          // No request body; scope goes on the query string.
          skipScopeBodyInjection: true,
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          actionDescription: descGenerateRunAIInsights,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: {
            fields: [
              { name: "load_test_identity", required: false, description: descRunAIInsightsLoadTestIdentity },
            ],
          } satisfies ParamsSchema,
        },
        status: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { run_id: "runId" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          // Compaction would drop most of the structured fields.
          skipCompact: true,
          responseExtractor: chaosLoadTestRunStatusExtract,
          actionDescription: descRunStatus,
          paramsSchema: {
            fields: [
              { name: "load_test_identity", required: false, description: descRunAIInsightsLoadTestIdentity },
            ],
          } satisfies ParamsSchema,
        },
        live_metrics: {
          method: "GET",
          path: `${CHAOS_LOADTEST}/v1/runs/{runId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { run_id: "runId" },
          queryParams: { load_test_identity: "loadTestIdentity" },
          skipCompact: true,
          // The run GET has the latest snapshot; the time series is fetched here
          // (best-effort) and filtered by `since` in the extractor, because the
          // endpoint's from/to filter does not match stored timestamps.
          preflight: async ({ client, input, registry, signal }) => {
            validateLiveMetricsInput(input);
            const runId = input.run_id;
            if (typeof runId !== "string" || runId === "") {
              throw new Error(
                'Missing required field "run_id" for chaos_loadtest_run.live_metrics. Pass the run identity returned by chaos_loadtest.run or chaos_loadtest_run list.',
              );
            }
            let fetched: LiveSeriesFetch;
            try {
              const raw = await client.request<unknown>({
                method: "GET",
                path: `${CHAOS_LOADTEST}/v1/runs/${encodePathSegment(runId)}/metrics/timeseries`,
                params: {
                  organizationIdentifier: (input.org_id as string | undefined) ?? registry.orgId,
                  projectIdentifier: (input.project_id as string | undefined) ?? registry.projectId,
                },
                retryPolicy: "safe",
                signal,
              });
              fetched = { ok: true, raw };
            } catch (err) {
              if (signal?.aborted) throw err;
              fetched = { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
            input[LIVE_SERIES_INPUT_KEY] = fetched;
          },
          responseExtractor: chaosLoadTestRunLiveMetricsExtract,
          actionDescription: descRunLiveMetrics,
          paramsSchema: {
            fields: [
              { name: "load_test_identity", required: false, description: descRunAIInsightsLoadTestIdentity },
              { name: "since", required: false, description: descRunLiveSince },
              { name: "max_points", required: false, description: descRunLiveMaxPoints },
              { name: "max_endpoints", required: false, description: descRunLiveMaxEndpoints },
            ],
          } satisfies ParamsSchema,
        },
      },
    },

    // ── Chaos Service (Service Management) ────────────────────────────
    // v3 REST endpoints under the chaos manager:
    //   GET    /v3/chaos-services
    //   GET    /v3/chaos-services/{identity}
    //   POST   /v3/chaos-services
    //   PUT    /v3/chaos-services/{identity}
    //   DELETE /v3/chaos-services/{identity}
    // List response envelope is
    //   { data: [...], correlationID, pagination: { totalItems, ... } }
    // (distinct from the load-test v1 envelope of { items, pagination }).
    // Create and update return the full ChaosServiceResponse. Update is a
    // full-replace on mutable fields plus desired-state reconcile of probes.
    // Delete soft-deletes the service and purges its probe mappings, returning
    //   { success, correlationID }.
    {
      resourceType: "chaos_service",
      displayName: "Chaos Service",
      description: descChaosService,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/risks/services/{identity}",
      listFilterFields: [
        { name: "environment_ids", description: descChaosServiceEnvironmentIds },
        { name: "infrastructure_ids", description: descChaosServiceInfrastructureIds },
        { name: "tags", description: descChaosServiceTags },
        { name: "include_all_scope", description: descChaosServiceIncludeAllScope, type: "boolean" },
        { name: "search", description: descChaosServiceSearch },
        { name: "probe_ids", description: descChaosServiceProbeIds },
        { name: "onboarding_id", description: descChaosServiceOnboardingIdFilter },
      ],
      relatedResources: [
        { resourceType: "discovered_agent", relationship: "prerequisite", description: "STEP 1 of create: pick the Service Discovery agent. Its 'identity' becomes agent_id, its environmentIdentifier becomes environment_id, and (for SD K8s) its identity is also the bare infrastructure_id. A code-repository service uses agent_id custom-discovery-agent and omits environment and infrastructure." },
        { resourceType: "discovered_namespace", relationship: "filters", description: "Optional STEP 2a: list namespaces for the chosen agent to narrow the discovered_service list before picking a service." },
        { resourceType: "discovered_service", relationship: "prerequisite", description: "STEP 2b of create: pick the runtime service to onboard. Its 'id' becomes external_service_id (the server derives serviceType/namespace from it)." },
        { resourceType: "custom_service", relationship: "prerequisite", description: "Code-repository create: pick or create the custom service. Its 'id' becomes external_service_id and agent_id is custom-discovery-agent. Omit environment_id and infrastructure_id." },
        { resourceType: "chaos_probe", relationship: "associates", description: "STEP 4 of create: optional health-check probes to attach. Source probe identities and their inputs[] schema here; fill each input value before adding to the create body's probes array." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/chaos-services`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            environment_ids: "environmentIds",
            infrastructure_ids: "infrastructureIds",
            tags: "tags",
            include_all_scope: "includeAllScope",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            probe_ids: "probeIds",
            onboarding_id: "onboardingId",
          },
          responseExtractor: chaosServiceListExtract,
          description: descListChaosServices,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/chaos-services/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descGetChaosService,
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/chaos-services/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descDeleteChaosService,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/chaos-services`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const externalServiceId = optionalText(b.external_service_id ?? b.externalServiceId);
            const agentId = optionalText(b.agent_id ?? b.agentId);
            const environmentId = optionalText(b.environment_id ?? b.environmentId);
            const infrastructureId = optionalText(b.infrastructure_id ?? b.infrastructureId);
            const infrastructureType = optionalText(b.infrastructure_type ?? b.infrastructureType);
            const onboardingId = optionalText(b.onboarding_id ?? b.onboardingId);
            const tags = stringList(b.tags);
            const linked = linkedDiscoveredServiceBody(b.linked_discovered_service ?? b.linkedDiscoveredService, false);
            assertChaosServiceInfrastructure(agentId, environmentId, infrastructureId);
            const probes = (b.probes as Array<Record<string, unknown>> | undefined)?.map((p) => ({
              probeId: p.probeId ?? p.probe_id,
              ...(p.inputs ? { inputs: p.inputs } : {}),
            }));
            return {
              identity: b.identity,
              name: b.name,
              ...(b.description ? { description: b.description } : {}),
              ...(tags ? { tags } : {}),
              externalServiceId,
              agentId,
              // Dual-write snake_case keys so registry required-field validation
              // (which checks bodySchema.fields names against this transformed
              // payload) sees the fields it expects. See getBodySchemaValidationPayload
              // in registry/index.ts. environment and infrastructure are omitted
              // only for a CodeRepository service (agent_id custom-discovery-agent).
              external_service_id: externalServiceId,
              agent_id: agentId,
              ...(environmentId ? { environmentId, environment_id: environmentId } : {}),
              ...(infrastructureId ? { infrastructureId, infrastructure_id: infrastructureId } : {}),
              ...(infrastructureType ? { infrastructureType } : {}),
              ...(onboardingId ? { onboardingId } : {}),
              ...linked,
              ...(probes && probes.length > 0 ? { probes } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descCreateChaosService,
          bodySchema: {
            description: descBodyChaosServiceCreate,
            fields: [
              { name: "identity", type: "string", required: true, description: descChaosServiceIdentity },
              { name: "name", type: "string", required: true, description: descChaosServiceName },
              { name: "external_service_id", type: "string", required: true, description: descChaosServiceExternalServiceId },
              { name: "agent_id", type: "string", required: true, description: descChaosServiceAgentId },
              { name: "environment_id", type: "string", required: false, description: descChaosServiceEnvironmentId },
              { name: "infrastructure_id", type: "string", required: false, description: descChaosServiceInfrastructureId },
              { name: "infrastructure_type", type: "string", required: false, description: descChaosServiceInfrastructureType },
              { name: "description", type: "string", required: false, description: descChaosServiceDescription },
              { name: "tags", type: "array", required: false, description: descChaosServiceTagsBody },
              { name: "onboarding_id", type: "string", required: false, description: descChaosServiceOnboardingId },
              { name: "probes", type: "array", required: false, description: descChaosServiceProbes },
              { name: "linked_discovered_service", type: "object", required: false, description: descChaosServiceLinkedDiscoveredService },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/chaos-services/{identity}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const externalServiceId = b.external_service_id ?? b.externalServiceId;
            const agentId = b.agent_id ?? b.agentId;
            const tags = stringList(b.tags);
            // A present linkedDiscoveredService is validated for a CodeRepository
            // service. An empty object is an unlink on every service type, so a
            // Kubernetes update must not send it. Only the custom discovery agent
            // may clear the link.
            const linked = linkedDiscoveredServiceBody(
              b.linked_discovered_service ?? b.linkedDiscoveredService,
              optionalText(agentId) === CUSTOM_DISCOVERY_AGENT,
            );
            // hce-saas stores the environment and infrastructure sent with an
            // unlink, so values resupplied from harness_get would keep the
            // workload's Kubernetes mapping on the code-repository service.
            const clearsLink = linked.linkedDiscoveredService !== undefined
              && Object.keys(linked.linkedDiscoveredService as object).length === 0;
            const environmentId = clearsLink ? undefined : optionalText(b.environment_id ?? b.environmentId);
            const infrastructureId = clearsLink ? undefined : optionalText(b.infrastructure_id ?? b.infrastructureId);
            const infrastructureType = clearsLink ? undefined : optionalText(b.infrastructure_type ?? b.infrastructureType);
            assertChaosServiceInfrastructure(optionalText(agentId), environmentId, infrastructureId);
            const probes = (b.probes as Array<Record<string, unknown>> | undefined)?.map((p) => ({
              probeId: p.probeId ?? p.probe_id,
              ...(p.inputs ? { inputs: p.inputs } : {}),
            }));
            return {
              name: b.name,
              ...(b.description !== undefined ? { description: b.description } : {}),
              ...(tags
                ? {
                    tags: Array.isArray(tags)
                      ? tags
                      : String(tags)
                          .split(",")
                          .map((t) => t.trim())
                          .filter(Boolean),
                  }
                : {}),
              externalServiceId,
              agentId,
              // Dual-write snake_case keys — see comment in create bodyBuilder above.
              // Empty environment and infrastructure are omitted only for a
              // CodeRepository service, so a normal update cannot clear its mapping.
              external_service_id: externalServiceId,
              agent_id: agentId,
              ...(environmentId ? { environmentId, environment_id: environmentId } : {}),
              ...(infrastructureId ? { infrastructureId, infrastructure_id: infrastructureId } : {}),
              ...(infrastructureType ? { infrastructureType } : {}),
              ...linked,
              // Full desired-state replace (hce-saas reconcileProbeMappings):
              // pass an explicit [] straight through (detach all) rather than
              // dropping it, but leave the key absent when the caller omitted it
              // so the required-field validation below rejects the request
              // instead of silently clearing every probe.
              ...(probes !== undefined ? { probes } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descUpdateChaosService,
          bodySchema: {
            description: descBodyChaosServiceUpdate,
            fields: [
              { name: "name", type: "string", required: true, description: descChaosServiceName },
              { name: "external_service_id", type: "string", required: true, description: descChaosServiceExternalServiceId },
              { name: "agent_id", type: "string", required: true, description: descChaosServiceAgentId },
              { name: "environment_id", type: "string", required: false, description: descChaosServiceEnvironmentId },
              { name: "infrastructure_id", type: "string", required: false, description: descChaosServiceInfrastructureId },
              { name: "infrastructure_type", type: "string", required: false, description: descChaosServiceInfrastructureType },
              { name: "description", type: "string", required: false, description: descChaosServiceDescription },
              { name: "tags", type: "array", required: false, description: descChaosServiceTagsBody },
              { name: "probes", type: "array", required: true, description: descChaosServiceProbesUpdate },
              { name: "linked_discovered_service", type: "object", required: false, description: descChaosServiceLinkedDiscoveredService },
            ],
          },
        },
      },
      executeActions: {
        list_experiment_runs: {
          method: "GET",
          path: `${CHAOS}/v3/chaos-services/{identity}/experiment-runs`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            include_all_scope: "includeAllScope",
            infra_ids: "infraIds",
            statuses: "statuses",
            step_types: "stepTypes",
          },
          responseExtractor: passthrough,
          actionDescription: descListChaosServiceExperimentRuns,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        list_load_tests: {
          method: "GET",
          path: `${CHAOS}/v3/chaos-services/{identity}/load-tests`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            include_all_scope: "includeAllScope",
            tool_type: "toolType",
            environment_ids: "environmentIds",
            infra_ids: "infraIds",
            tags: "tags",
          },
          responseExtractor: passthrough,
          actionDescription: descListChaosServiceLoadTests,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
      },
    },

    // ── Chaos Kubernetes Infrastructure ──────────────────────────────
    {
      resourceType: "chaos_k8s_infrastructure",
      displayName: "Chaos K8s Infrastructure",
      description: descChaosK8sInfrastructure,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      compactItem: compactK8sInfra,
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/infrastructures/{infraId}",
      diagnosticHint: "An infrastructure can only create chaos experiments when status is ACTIVE and isChaosEnabled is true. Filter out any infrastructure that does not meet both conditions.",
      relatedResources: [
        { resourceType: "chaos_environment", relationship: "scoped_by", description: "STEP 1 of create: pick the Harness environment. Its identifier becomes environment_id." },
        { resourceType: "infrastructure", relationship: "prerequisite", description: "STEP 2 of create: pick the backing CD Kubernetes infrastructure definition in that environment. Its identifier becomes infra_id (defaults to chaos identity when omitted)." },
        { resourceType: "chaos_enabled_infrastructure", relationship: "child", description: "After install completes, the registered infra appears here once status=ACTIVE and isChaosEnabled=true." },
      ],
      listFilterFields: [
        // OpenAPI marks environmentIdentifier optional on POST /rest/v2/infrastructures.
        // Chaos manager forwards it to k8s-ifs ListInfra, which always calls
        // harness.ListInfraURL. An empty environment returns "missing envID",
        // wrapped as HTTP 500 "failed to generate list harness infrastructure url,
        // missing envID". A list with no environment is chaos_enabled_infrastructure.
        { name: "environment_id", description: descEnvironmentId, required: true },
        { name: "status", description: descK8sInfraStatus, enum: ["ACTIVE", "INACTIVE", "PENDING", "All"] },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "include_legacy_infra", description: descIncludeLegacyInfra, type: "boolean" },
        { name: "search", description: descSearchK8sInfra },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${CHAOS}/rest/v2/infrastructures`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            environment_id: "environmentIdentifier",
            search: "search",
            search_term: "search",
            include_legacy_infra: "includeLegacyInfra",
          },
          bodyBuilder: (input) => {
            const filter: Record<string, unknown> = {};
            if (input.status && input.status !== "All") {
              filter.status = input.status;
            }
            if (input.infra_type) {
              filter.infraTypeFilter = input.infra_type;
            }
            return Object.keys(filter).length > 0 ? { filter } : {};
          },
          responseExtractor: chaosK8sInfraListExtract,
          description: descListK8sInfra,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/v2/infrastructure/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          // Path value is the row's identity. Create allows infraID to differ.
          // identity wins when both are set. infra_id is only a fallback when identity was not sent.
          pathParams: { identity: "identity" },
          pathBuilder: (input) => {
            const id = input.identity ?? input.infra_id;
            if (!id) {
              throw new Error(
                "Missing required field identity for chaos_k8s_infrastructure.get. " +
                "Pass the list row's identity as resource_id. Do not substitute infraID.",
              );
            }
            return `${CHAOS}/rest/v2/infrastructure/${encodePathSegment(String(id))}`;
          },
          queryParams: { environment_id: "environmentIdentifier" },
          paramsSchema: {
            fields: [
              { name: "environment_id", required: true, description: "environmentID from the same list row. Pass as params.environment_id." },
            ],
          } satisfies ParamsSchema,
          responseExtractor: passthrough,
          description: descGetK8sInfra,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/v2/infrastructure`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const identity = b.identity as string | undefined;
            const name = b.name as string | undefined;
            const environmentId = (b.environment_id ?? b.environmentId) as string | undefined;
            if (!identity) throw new Error("identity is required.");
            if (!name) throw new Error("name is required.");
            if (!environmentId) throw new Error("environment_id is required.");

            const infraId = (b.infra_id ?? b.infraId ?? identity) as string;
            const infraNamespace = (b.infra_namespace ?? b.infraNamespace ?? "hce") as string;
            const serviceAccount = (b.service_account ?? b.serviceAccount ?? "litmus") as string;
            const infraScope = ((b.infra_scope ?? b.infraScope ?? "CLUSTER") as string).toUpperCase();
            const infraType = ((b.infra_type ?? b.infraType ?? "KUBERNETES") as string).toUpperCase();
            const k8sConnectorId = (b.k8s_connector_id ?? b.k8sConnectorID ?? b.k8sConnectorId) as string | undefined;
            const discoveryAgentId = (b.discovery_agent_id ?? b.discoveryAgentID ?? b.discoveryAgentId) as string | undefined;
            const aiEnabled = parseBool(b.ai_enabled ?? b.aiEnabled);
            const rawTags = b.tags;
            const tags: string[] = Array.isArray(rawTags)
              ? (rawTags as string[])
              : typeof rawTags === "string"
                ? rawTags.split(",").map((t) => t.trim()).filter(Boolean)
                : [];

            return {
              identity,
              name,
              environmentID: environmentId,
              infraID: infraId,
              infraNamespace,
              serviceAccount,
              infraScope,
              infraType,
              ...(b.description ? { description: b.description } : {}),
              ...(tags.length > 0 ? { tags } : {}),
              ...(k8sConnectorId ? { k8sConnectorID: k8sConnectorId } : {}),
              ...(discoveryAgentId ? { discoveryAgentID: discoveryAgentId } : {}),
              aiEnabled,
              insecureSkipVerify: parseBool(b.insecure_skip_verify ?? b.insecureSkipVerify),
            };
          },
          responseExtractor: passthrough,
          description: descCreateK8sInfra,
          bodySchema: {
            description: descBodyK8sInfraCreate,
            fields: [
              { name: "identity", type: "string", required: true, description: descK8sInfraIdentityCreate },
              { name: "name", type: "string", required: true, description: descK8sInfraNameCreate },
              { name: "environmentID", type: "string", required: true, description: `${descK8sInfraEnvironmentIdCreate} environment_id is accepted.` },
              { name: "infraID", type: "string", required: false, description: `${descK8sInfraInfraIdCreate} infra_id is accepted.` },
              { name: "k8sConnectorID", type: "string", required: false, description: `${descK8sInfraConnectorIdCreate} k8s_connector_id is accepted.` },
              { name: "infraNamespace", type: "string", required: false, description: `${descK8sInfraNamespaceCreate} infra_namespace is accepted.` },
              { name: "serviceAccount", type: "string", required: false, description: `${descK8sInfraServiceAccountCreate} service_account is accepted.` },
              { name: "infraScope", type: "string", required: false, description: `${descK8sInfraScopeCreate} infra_scope is accepted.` },
              { name: "infraType", type: "string", required: false, description: `${descK8sInfraTypeCreate} infra_type is accepted.` },
              { name: "description", type: "string", required: false, description: "Optional description for the chaos server." },
              { name: "tags", type: "array", required: false, description: "Optional tags (array of strings or comma-separated string)." },
              { name: "aiEnabled", type: "boolean", required: false, description: `${descK8sInfraAiEnabledCreate} ai_enabled is accepted.` },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/v2/infrastructure`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const body = {
              ...b,
              environmentID: b.environmentID ?? b.environment_id,
              infraNamespace: b.infraNamespace ?? b.infra_namespace,
              serviceAccount: b.serviceAccount ?? b.service_account,
            };
            explainMissing(body, {
              identity: "chaos infrastructure slug.",
              name: "display name.",
              environmentID: "Harness environment id. environment_id is accepted.",
              infraNamespace: "Kubernetes namespace. infra_namespace is accepted.",
              serviceAccount: "Kubernetes service account. service_account is accepted.",
            });
            const tags = toTagList(b.tags);
            return {
              identity: b.identity,
              name: b.name,
              environmentID: body.environmentID,
              infraNamespace: body.infraNamespace,
              serviceAccount: body.serviceAccount,
              ...(b.description ? { description: b.description } : {}),
              ...(tags ? { tags } : {}),
              ...(b.infra_scope ? { infraScope: String(b.infra_scope).toUpperCase() } : {}),
              ...(b.infra_type ? { infraType: String(b.infra_type).toUpperCase() } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descUpdateK8sInfra,
          bodySchema: {
            description: descUpdateK8sInfra,
            fields: [
              { name: "identity", type: "string", required: true, description: descK8sInfraIdentityCreate },
              { name: "name", type: "string", required: true, description: descK8sInfraNameCreate },
              { name: "environmentID", type: "string", required: true, description: `${descK8sInfraEnvironmentIdCreate} environment_id is accepted.` },
              { name: "infraNamespace", type: "string", required: true, description: `${descK8sInfraNamespaceCreate} infra_namespace is accepted.` },
              { name: "serviceAccount", type: "string", required: true, description: `${descK8sInfraServiceAccountCreate} service_account is accepted.` },
              { name: "description", type: "string", required: false, description: "Optional description." },
              { name: "tags", type: "array", required: false, description: "Optional tags." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/v2/infrastructure/{environmentIdentifier}/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { environment_id: "environmentIdentifier", infra_id: "identity" },
          responseExtractor: passthrough,
          description: descDeleteK8sInfra,
        },
      },
      executeActions: {
        check_health: {
          method: "GET",
          // Published OpenAPI operationId testLegacyKubernetesChaosInfraConnection:
          // GET /rest/kubernetes/infra/{id}/health
          // (graphql/server/apidocs/all/openapi.yaml and rest_router.go
          // GET /kubernetes/infra/:id/health). There is no
          // /rest/kubernetes/infra/health/{id} route.
          // The segment is infraID. Create allows that to differ from identity.
          // harness_execute writes resource_id onto identity, so identity is the
          // fallback only when infra_id is omitted. When both are set, infraID wins.
          path: `${CHAOS}/rest/kubernetes/infra/{infraId}/health`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { infra_id: "infraId" },
          pathBuilder: (input) => {
            const id = optionalText(input.infra_id) ?? optionalText(input.identity);
            if (!id) {
              throw new Error(
                "Missing required field infra_id for chaos_k8s_infrastructure.check_health. " +
                "Pass the list row's infraID as infra_id. resource_id (identity) is used only when infra_id is omitted.",
              );
            }
            return `${CHAOS}/rest/kubernetes/infra/${encodePathSegment(id)}/health`;
          },
          responseExtractor: passthrough,
          actionDescription: descCheckK8sHealth,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        get_yaml: {
          method: "POST",
          path: `${CHAOS}/rest/v2/infrastructure/yaml`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const identity = b.identity ?? input.infra_id;
            const environmentID = b.environment_id ?? b.environmentID ?? input.environment_id;
            const infraNamespace = b.infra_namespace ?? b.infraNamespace;
            const serviceAccount = b.service_account ?? b.serviceAccount;
            explainMissing(
              { identity, environmentID, infraNamespace, serviceAccount },
              {
                identity: "chaos infrastructure slug.",
                environmentID: "Harness environment id. environment_id is accepted.",
                infraNamespace: "Kubernetes namespace. infra_namespace is accepted.",
                serviceAccount: "Kubernetes service account. service_account is accepted.",
              },
            );
            return {
              identity,
              environmentID,
              infraNamespace,
              serviceAccount,
            };
          },
          responseExtractor: passthrough,
          actionDescription: descGetK8sInfraYaml,
          bodySchema: {
            description: descGetK8sInfraYaml,
            fields: [
              { name: "identity", type: "string", required: true, description: descK8sInfraIdentityCreate },
              { name: "environmentID", type: "string", required: true, description: `${descK8sInfraEnvironmentIdCreate} environment_id is accepted.` },
              { name: "infraNamespace", type: "string", required: true, description: `${descK8sInfraNamespaceCreate} infra_namespace is accepted.` },
              { name: "serviceAccount", type: "string", required: true, description: `${descK8sInfraServiceAccountCreate} service_account is accepted.` },
            ],
          },
        },
        get_manifest: {
          method: "GET",
          path: `${CHAOS}/rest/kubernetes/infra/manifest/{id}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { infra_id: "id" },
          responseExtractor: passthrough,
          actionDescription: descK8sInfraById,
          bodySchema: { description: descK8sInfraById, fields: [] },
        },
        helm_command: {
          method: "GET",
          path: `${CHAOS}/rest/kubernetes/infra/helm-command/{id}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { infra_id: "id" },
          responseExtractor: passthrough,
          actionDescription: descK8sInfraById,
          bodySchema: { description: descK8sInfraById, fields: [] },
        },
      },
    },

    // ── Chaos-Enabled Infrastructure (ready to run experiments) ──────
    {
      resourceType: "chaos_enabled_infrastructure",
      displayName: "Chaos-Enabled Infrastructure",
      description: descChaosEnabledInfrastructure,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["infra_id"],
      compactItem: compactK8sInfra,
      diagnosticHint:
        "Returns only infrastructures that are ready to run chaos experiments (chaos-enabled AND ACTIVE). " +
        "Empty result usually means no chaos infrastructure is installed/connected for this project/environment yet — " +
        "register/connect one. chaos_k8s_infrastructure lists every status in one environment and requires filters.environment_id.",
      relatedResources: [
        {
          resourceType: "chaos_k8s_infrastructure",
          relationship: "alternative",
          description:
            "One environment, including infrastructures that are not ready to run an experiment, plus get and check_health. filters.environment_id is required: an empty environment returns HTTP 500 missing envID. This is not a project-wide inventory. Use chaos_enabled_infrastructure when no environment is known.",
        },
        {
          resourceType: "chaos_experiment",
          relationship: "used_by",
          description:
            "Launch uses environmentID/infraID from this list as infra_ref. A bare infraID is not enough.",
        },
      ],
      listFilterFields: [
        { name: "environment_id", description: descEnvironmentId },
        { name: "infra_type", description: descChaosEnabledInfraType, enum: ["Kubernetes", "KubernetesV2", "All"] },
        { name: "infra_scope", description: descInfraScope, enum: ["NAMESPACE", "CLUSTER"] },
        { name: "is_ai_enabled", description: descInfraAiEnabled, type: "boolean" },
        { name: "search", description: descSearchK8sInfra },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${CHAOS}/rest/v2/infrastructures/chaos-enabled`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            environment_id: "environmentIdentifier",
            search: "search",
            search_term: "search",
          },
          bodyBuilder: (input) => {
            const filter: Record<string, unknown> = {};
            if (input.infra_type) {
              filter.infraTypeFilter = String(input.infra_type).toUpperCase();
            }
            if (input.infra_scope) {
              filter.infraScope = input.infra_scope;
            }
            if (input.is_ai_enabled != null) {
              filter.isAIEnabled = input.is_ai_enabled;
            }
            return Object.keys(filter).length > 0 ? { filter } : {};
          },
          responseExtractor: chaosK8sInfraListExtract,
          description: descListChaosEnabledInfra,
        },
      },
    },

    // ── Chaos Hubs ──────────────────────────────────────────────────
    {
      resourceType: "chaos_hub",
      displayName: "Chaos Hub",
      description: descChaosHub,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["hub_id"],
      listFilterFields: [
        { name: "search", description: descHubSearch },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/hubs`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosHubListExtract,
          description: descListHubs,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/hubs/{hubId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { hub_id: "hubId" },
          responseExtractor: passthrough,
          description: descGetHub,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/hubs`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              identity: b.identity,
              name: b.name,
              ...(b.description ? { description: b.description } : {}),
              ...(b.tags ? { tags: (b.tags as string).split(",").map((t: string) => t.trim()).filter(Boolean) } : {}),
              ...(b.connector_ref ? { connectorRef: b.connector_ref } : {}),
              ...(b.repo_name ? { repoName: b.repo_name } : {}),
              ...(b.repo_branch ? { repoBranch: b.repo_branch } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descCreateHub,
          bodySchema: {
            description: "ChaosHub creation payload",
            fields: [
              { name: "identity", type: "string", required: true, description: descHubIdentityExact },
              { name: "name", type: "string", required: true, description: descHubName },
              { name: "description", type: "string", required: false, description: descHubDescription },
              { name: "tags", type: "string", required: false, description: descHubTags },
              { name: "connector_ref", type: "string", required: false, description: descConnectorRef },
              { name: "repo_name", type: "string", required: false, description: descRepoName },
              { name: "repo_branch", type: "string", required: false, description: descRepoBranch },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/hubs/{hubId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { hub_id: "hubId" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              name: b.name,
              ...(b.description !== undefined ? { description: b.description } : {}),
              ...(b.tags ? { tags: (b.tags as string).split(",").map((t: string) => t.trim()).filter(Boolean) } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descUpdateHub,
          bodySchema: {
            description: "ChaosHub update payload (replace-all model)",
            fields: [
              { name: "name", type: "string", required: true, description: descHubNameUpdate },
              { name: "description", type: "string", required: false, description: descHubDescriptionUpdate },
              { name: "tags", type: "string", required: false, description: descHubTagsReplace },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/hubs/{hubId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { hub_id: "hubId" },
          responseExtractor: passthrough,
          description: descDeleteHub,
        },
      },
      executeActions: {
        list_metadata: listMetadataAction(`${CHAOS}/v3/hubs/list-metadata`),
      },
    },

    // ── Chaos Faults ────────────────────────────────────────────────
    {
      resourceType: "chaos_fault",
      displayName: "Chaos Fault",
      description: descChaosFault,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["fault_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/faults/{identity}",
      listFilterFields: [
        { name: "search", description: descFaultSearch },
        { name: "type", description: descFaultListType },
        { name: "infrastructure_type", description: descFaultListInfraType },
        { name: "infrastructure", description: descFaultListInfrastructure },
        { name: "tags", description: descFaultListTags },
        { name: "category", description: descFaultListCategory },
        { name: "is_enterprise", description: descIsEnterpriseFilter, type: "boolean" },
        { name: "sort_field", description: descFaultListSortField, enum: ["name", "lastUpdated"] },
        { name: "sort_ascending", description: descFaultListSortAscending, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/faults`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            is_enterprise: "isEnterprise",
            type: "type",
            infrastructure_type: "infrastructureType",
            infrastructure: "infrastructure",
            tags: "tags",
            category: "category",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
          },
          responseExtractor: chaosPageExtract,
          description: descListFaults,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/faults/{faultId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { fault_id: "faultId" },
          queryParams: {
            is_enterprise: "isEnterprise",
          },
          responseExtractor: passthrough,
          description: descGetFault,
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/faults/{faultId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { fault_id: "faultId" },
          responseExtractor: passthrough,
          description: descDeleteFault,
        },
      },
      executeActions: {
        list_metadata: listMetadataAction(`${CHAOS}/v3/faults/list-metadata`),
        get_variables: {
          method: "GET",
          path: `${CHAOS}/rest/faults/{faultId}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { fault_id: "faultId" },
          queryParams: {
            is_enterprise: "isEnterprise",
          },
          responseExtractor: passthrough,
          actionDescription: descGetFaultVariables,
          bodySchema: {
            description: "No body required. fault_id is the path identifier (pass as resource_id). is_enterprise is a query parameter (pass via params, not body).",
            fields: [
              { name: "fault_id", type: "string", required: true, description: descFaultIdentityParam },
              { name: "is_enterprise", type: "boolean", required: false, description: descIsEnterpriseVars },
            ],
          },
        },
        get_yaml: {
          method: "GET",
          path: `${CHAOS}/rest/faults/{faultId}/yaml`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { fault_id: "faultId" },
          queryParams: {
            is_enterprise: "isEnterprise",
          },
          responseExtractor: passthrough,
          actionDescription: descGetFaultYaml,
          bodySchema: {
            description: "No body required. fault_id is the path identifier (pass as resource_id). is_enterprise is a query parameter (pass via params, not body).",
            fields: [
              { name: "fault_id", type: "string", required: true, description: descFaultIdentityParam },
              { name: "is_enterprise", type: "boolean", required: false, description: descIsEnterpriseYaml },
            ],
          },
        },
      },
    },

    // ── Chaos Fault Experiment Runs ──────────────────────────────────
    // NOTE: hce-saas backend bug: GetFaultIDsFromIdentity returns [] (not error)
    // when fault identity doesn't match, causing the runs query to match ALL runs.
    // An invalid/nonexistent fault_id will return the entire runs dataset.
    {
      resourceType: "chaos_fault_experiment_run",
      displayName: "Chaos Fault Experiment Run",
      description: descChaosFaultExperimentRun,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["fault_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/faults/{faultId}?tab=execution-history",
      listFilterFields: [
        { name: "fault_id", description: descFaultIdentityParam, required: true },
        { name: "is_enterprise", description: descIsEnterpriseRuns, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/faults/{faultId}/experimentruns`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { fault_id: "faultId" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            is_enterprise: "isEnterprise",
          },
          responseExtractor: chaosPageExtract,
          description: descListFaultExperimentRuns,
        },
      },
    },

    // ── Chaos Fault Templates ───────────────────────────────────────
    {
      resourceType: "chaos_fault_template",
      displayName: "Chaos Fault Template",
      description: descChaosFaultTemplate,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["template_identity"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/hubs/{hubRef}?tab=FAULTS",
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentity },
        { name: "search", description: descTemplateSearch },
        { name: "type", description: descFaultType },
        { name: "infrastructure_type", description: descInfraType },
        { name: "infrastructure", description: descInfrastructure },
        { name: "category", description: descFaultCategory },
        { name: "tags", description: descTags },
        { name: "permissions_required", description: descFaultPermissions },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
        { name: "is_enterprise", description: descFaultIsEnterprise, type: "boolean" },
        { name: "sort_field", description: descSortField, enum: ["name", "lastUpdated"] },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          // Backend limitations:
          // - is_enterprise: accepted but never used in List() query filter
          // - sort_field/sort_ascending: accepted but $sort stage missing from aggregation pipeline
          // - infrastructure_type: filters on infra_type field (expects "Kubernetes"), not infras array
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            hub_identity: "hubIdentity",
            type: "type",
            infrastructure_type: "infrastructureType",
            infrastructure: "infrastructure",
            search: "search",
            search_term: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            include_all_scope: "includeAllScope",
            is_enterprise: "isEnterprise",
            tags: "tags",
            category: "category",
            permissions_required: "permissionsRequired",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosPageExtract,
          description: descListFaultTemplates,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          description: descGetFaultTemplate,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/faulttemplates`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "fault"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Fault template name." },
              { name: "identity", type: "string", required: true, description: "Fault template identity." },
              { name: "type", type: "string", required: true, description: descFaultType },
              { name: "infraType", type: "string", required: true, description: descInfraType },
              { name: "spec", type: "object", required: true, description: "faulttemplate.Spec: { chaos: { faultName, params }, target? }. Copy spec from chaos_fault_template get. { faults: [] } is a ChaosGuard fault_spec and the API rejects it." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { template_identity: "templateIdentity" },
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "fault"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Fault template name." },
              { name: "identity", type: "string", required: true, description: "Fault template identity." },
              { name: "type", type: "string", required: true, description: descFaultType },
              { name: "infraType", type: "string", required: true, description: descInfraType },
              { name: "spec", type: "object", required: true, description: "faulttemplate.Spec: { chaos: { faultName, params }, target? }. Copy spec from chaos_fault_template get. { faults: [] } is a ChaosGuard fault_spec and the API rejects it." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: { hub_identity: "hubIdentity" },
          responseExtractor: passthrough,
          description: descDeleteFaultTemplate,
        },
      },
      executeActions: {
        list_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}/revisions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            page: "page",
            limit: "limit",
          },
          responseExtractor: passthrough,
          actionDescription: descListRevisions,
          bodySchema: {
            description: "No body required. Fault template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: false, description: descHubIdentity },
            ],
          },
        },
        get_variables: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          actionDescription: descGetVariables,
          bodySchema: {
            description: "No body required. Fault template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: true, description: descHubIdentity },
              { name: "revision", type: "string", required: false, description: descRevision },
            ],
          },
        },
        get_yaml: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}/yaml`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          actionDescription: descGetYaml,
          bodySchema: {
            description: "No body required. Fault template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: true, description: descHubIdentity },
              { name: "revision", type: "string", required: false, description: descRevision },
            ],
          },
        },
        compare_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/faulttemplates/{templateIdentity}/compare`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision1: "revision1",
            revision2: "revision2",
          },
          responseExtractor: passthrough,
          actionDescription: descCompareRevisions,
          bodySchema: {
            description: "No body required. Fault template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: true, description: descHubIdentity },
              { name: "revision1", type: "string", required: true, description: descRevision1 },
              { name: "revision2", type: "string", required: true, description: descRevision2 },
            ],
          },
        },
      },
    },

    // ── Chaos Probe Templates ────────────────────────────────────────
    {
      resourceType: "chaos_probe_template",
      displayName: "Chaos Probe Template",
      description: descChaosProbeTemplate,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["template_identity"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/hubs/{hubRef}?tab=PROBES",
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentity },
        { name: "search", description: descTemplateSearch },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "entity_type", description: descEntityTypeProbe, enum: ["httpProbe", "cmdProbe", "promProbe", "k8sProbe", "sloProbe", "datadogProbe", "dynatraceProbe", "containerProbe", "apmProbe"] },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/templates/probes`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            hub_identity: "hubIdentity",
            search: "search",
            infra_type: "infraType",
            entity_type: "entityType",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosPageExtract,
          description: descListProbeTemplates,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/templates/probes/{templateIdentity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          description: descGetProbeTemplate,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/templates/probes`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "probe"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Probe template name." },
              { name: "identity", type: "string", required: true, description: "Probe template identity." },
              { name: "type", type: "string", required: true, description: descEntityTypeProbe },
              { name: "infrastructureType", type: "string", required: true, description: descInfraType },
              { name: "probeProperties", type: "object", required: true, description: "Exactly one of httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe. Copy probeProperties from chaos_probe_template get. probe_properties is accepted. Do not nest probeProperties inside that object, and do not send a flat map such as { probeTimeout }." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/templates/probes/{templateIdentity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { template_identity: "templateIdentity" },
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "probe"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Probe template name." },
              { name: "identity", type: "string", required: true, description: "Probe template identity." },
              { name: "type", type: "string", required: true, description: descEntityTypeProbe },
              { name: "infrastructureType", type: "string", required: true, description: descInfraType },
              { name: "probeProperties", type: "object", required: true, description: "Exactly one of httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe. Copy probeProperties from chaos_probe_template get. probe_properties is accepted. Do not nest probeProperties inside that object, and do not send a flat map such as { probeTimeout }." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/templates/probes/{templateIdentity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          description: descDeleteProbeTemplate,
        },
      },
      executeActions: {
        get_variables: {
          method: "GET",
          path: `${CHAOS}/rest/templates/probes/{templateIdentity}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          actionDescription: descGetProbeTemplateVariables,
          bodySchema: {
            description: "No body required. Probe template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: false, description: descHubIdentity },
              { name: "revision", type: "string", required: false, description: descRevision },
            ],
          },
        },
      },
    },

    // ── Chaos Action Templates ────────────────────────────────────────
    {
      resourceType: "chaos_action_template",
      displayName: "Chaos Action Template",
      description: descChaosActionTemplate,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["template_identity"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/hubs/{hubRef}?tab=ACTIONS",
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentity },
        { name: "search", description: descTemplateSearch },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "entity_type", description: descEntityTypeAction, enum: ["delay", "customScript", "container"] },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/templates/actions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            hub_identity: "hubIdentity",
            search: "search",
            infra_type: "infraType",
            entity_type: "entityType",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosPageExtract,
          description: descListActionTemplates,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          description: descGetActionTemplate,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/templates/actions`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "action"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Action template name." },
              { name: "identity", type: "string", required: true, description: "Action template identity." },
              { name: "type", type: "string", required: true, description: descEntityTypeAction },
              { name: "infrastructureType", type: "string", required: true, description: descInfraType },
              { name: "actionProperties", type: "object", required: true, description: "Action template properties. action_properties is accepted." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { template_identity: "templateIdentity" },
          queryParams: { hub_identity: "hubIdentity" },
          bodyBuilder: (input) => buildHubTemplateBody(input, "action"),
          responseExtractor: passthrough,
          description: descTemplateEntityWrite,
          bodySchema: {
            description: descTemplateEntityWrite,
            fields: [
              { name: "name", type: "string", required: true, description: "Action template name." },
              { name: "identity", type: "string", required: true, description: "Action template identity." },
              { name: "type", type: "string", required: true, description: descEntityTypeAction },
              { name: "infrastructureType", type: "string", required: true, description: descInfraType },
              { name: "actionProperties", type: "object", required: true, description: "Action template properties. action_properties is accepted." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          description: descDeleteActionTemplate,
        },
      },
      executeActions: {
        list_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}/revisions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            page: "page",
            limit: "limit",
            search: "search",
            infra_type: "infraType",
            entity_type: "entityType",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: passthrough,
          actionDescription: descListActionTemplateRevisions,
          bodySchema: {
            description: "No body required. Action template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: false, description: descHubIdentity },
            ],
          },
        },
        get_variables: {
          method: "GET",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}/variables`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
          },
          responseExtractor: passthrough,
          actionDescription: descGetActionTemplateVariables,
          bodySchema: {
            description: "No body required. Action template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: false, description: descHubIdentity },
              { name: "revision", type: "string", required: false, description: descRevision },
            ],
          },
        },
        compare_revisions: {
          method: "GET",
          path: `${CHAOS}/rest/templates/actions/{templateIdentity}/compare`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { template_identity: "templateIdentity" },
          queryParams: {
            hub_identity: "hubIdentity",
            revision: "revision",
            revision_to_compare: "revisionToCompare",
          },
          responseExtractor: passthrough,
          actionDescription: descCompareActionTemplateRevisions,
          bodySchema: {
            description: "No body required. Action template identified by path parameter.",
            fields: [
              { name: "template_identity", type: "string", required: true, description: descTemplateIdentity },
              { name: "hub_identity", type: "string", required: false, description: descHubIdentity },
              { name: "revision", type: "string", required: true, description: descRevision1 },
              { name: "revision_to_compare", type: "string", required: true, description: descRevisionToCompare },
            ],
          },
        },
      },
    },

    // ── Chaos Actions ─────────────────────────────────────────────────
    {
      resourceType: "chaos_action",
      displayName: "Chaos Action",
      description: descChaosAction,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["action_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/actions/{identity}",
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentityActions },
        { name: "search", description: descSearchActionsParam },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "entity_type", description: descEntityTypeAction, enum: ["delay", "customScript", "container"] },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/actions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            hub_identity: "hubIdentity",
            search: "search",
            infra_type: "infraType",
            entity_type: "entityType",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: chaosPageExtract,
          description: descListActions,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/actions/{actionId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { action_id: "actionId" },
          responseExtractor: passthrough,
          description: descGetAction,
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/rest/actions/{actionId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { action_id: "actionId" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            if (isBlank(b.type)) b.type = b.action_type ?? b.actionType;
            if (isBlank(b.infrastructure_type)) b.infrastructure_type = b.infrastructureType ?? b.infra_type;
            explainMissing(b, {
              name: "action name.",
              type: "delay, customScript, or container.",
              infrastructure_type: "Kubernetes, KubernetesV2, Linux, Windows, CloudFoundry, or Container.",
            });
            if (isBlank(input.action_id)) throw new Error("action_id is required.");
            const tags = toTagList(b.tags);
            const actionProperties = b.action_properties ?? b.actionProperties;
            return {
              name: b.name,
              type: b.type,
              infrastructureType: b.infrastructure_type,
              ...(b.identity ? { identity: b.identity } : {}),
              ...(b.description ? { description: b.description } : {}),
              ...(tags ? { tags } : {}),
              ...(actionProperties ? { actionProperties } : {}),
              ...(b.variables ? { variables: b.variables } : {}),
              ...(b.run_properties || b.runProperties ? { runProperties: b.run_properties ?? b.runProperties } : {}),
              ...(b.inputs ? { inputs: b.inputs } : {}),
            };
          },
          responseExtractor: chaosActionExtract,
          description: descUpdateAction,
          bodySchema: {
            description: descUpdateAction,
            fields: [
              { name: "name", type: "string", required: true, description: descActionName },
              { name: "type", type: "string", required: true, description: descActionEntityTypeCreate },
              { name: "infrastructureType", type: "string", required: true, description: `${descActionInfraTypeCreate} infrastructure_type is accepted.` },
              { name: "description", type: "string", required: false, description: descActionDescriptionCreate },
              { name: "tags", type: "array", required: false, description: descActionTagsCreate },
              { name: "actionProperties", type: "object", required: false, description: `${descActionPropertiesBody} action_properties is accepted.` },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/actions/{actionId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { action_id: "actionId" },
          responseExtractor: passthrough,
          description: descDeleteAction,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/actions`,
          operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const name = b.name;
            // UI derives identity from name; backend does NOT auto-generate it.
            const identity = b.identity ?? name;
            const type = b.type ?? b.action_type ?? b.actionType;
            const infrastructureType = b.infrastructure_type ?? b.infrastructureType ?? b.infra_type;
            const tags = b.tags;
            // delay shorthand: build delayAction from `duration` when action_properties absent
            let actionProperties = b.action_properties ?? b.actionProperties;
            const duration = b.duration;
            if (actionProperties == null && type === "delay" && duration != null) {
              actionProperties = { delayAction: { duration } };
            }
            const runProperties = b.run_properties ?? b.runProperties;
            return {
              ...(identity != null ? { identity } : {}),
              ...(name != null ? { name } : {}),
              ...(b.description != null ? { description: b.description } : {}),
              ...(tags != null
                ? { tags: Array.isArray(tags) ? tags : String(tags).split(",").map((t: string) => t.trim()).filter(Boolean) }
                : {}),
              ...(infrastructureType != null ? { infrastructureType } : {}),
              ...(type != null ? { type } : {}),
              ...(b.variables != null ? { variables: b.variables } : {}),
              ...(actionProperties != null ? { actionProperties } : {}),
              ...(runProperties != null ? { runProperties } : {}),
              inputs: Array.isArray(b.inputs) ? b.inputs : [],
            };
          },
          responseExtractor: chaosActionExtract,
          description: descCreateAction,
          bodySchema: {
            description: descBodyActionCreate,
            fields: [
              { name: "name", type: "string", required: true, description: descActionName },
              { name: "type", type: "string", required: true, description: descActionEntityTypeCreate },
              { name: "infrastructureType", type: "string", required: true, description: `${descActionInfraTypeCreate} infrastructure_type is accepted.` },
              { name: "actionProperties", type: "object", required: false, description: `${descActionPropertiesBody} action_properties is accepted.` },
              { name: "duration", type: "string", required: false, description: descActionDurationShorthand },
              { name: "identity", type: "string", required: false, description: descActionIdentityCreate },
              { name: "description", type: "string", required: false, description: descActionDescriptionCreate },
              { name: "tags", type: "array", required: false, description: descActionTagsCreate },
              { name: "variables", type: "array", required: false, description: descActionVariablesBody },
              { name: "run_properties", type: "object", required: false, description: descActionRunPropertiesBody },
              { name: "inputs", type: "array", required: false, description: descActionInputsBody },
            ],
          },
        },
      },
      executeActions: {
        list_metadata: listMetadataAction(`${CHAOS}/v3/actions/list-metadata`),
        get_manifest: {
          method: "GET",
          path: `${CHAOS}/rest/actions/manifest/{actionId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { action_id: "actionId" },
          responseExtractor: passthrough,
          actionDescription: descGetActionManifest,
          bodySchema: {
            description: "No body required. Action identified by path parameter.",
            fields: [
              { name: "action_id", type: "string", required: true, description: descActionIdentityParam },
            ],
          },
        },
      },
    },

    // ── Chaos Hub Faults ──────────────────────────────────────────────
    {
      resourceType: "chaos_hub_fault",
      displayName: "Chaos Hub Fault",
      description: descChaosHubFault,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: [],
      listFilterFields: [
        { name: "hub_identity", description: descHubIdentity },
        { name: "search", description: descTemplateSearch },
        { name: "infra_type", description: descInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows", "CloudFoundry", "Container"] },
        { name: "entity_type", description: descEntityTypeFault },
        { name: "permissions_required", description: descPermissionsRequiredEnum, enum: ["Basic", "Advanced"] },
        { name: "include_all_scope", description: descIncludeAllScope, type: "boolean" },
        { name: "only_templatised_faults", description: descOnlyTemplatisedFaults, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/hubs/faults`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            hub_identity: "hubIdentity",
            search: "search",
            infra_type: "infraType",
            entity_type: "entityType",
            permissions_required: "permissionsRequired",
            include_all_scope: "includeAllScope",
            only_templatised_faults: "onlyTemplatisedFaults",
          },
          defaultQueryParams: { includeAllScope: "false" },
          responseExtractor: passthrough,
          description: descListHubFaults,
        },
      },
    },

    // ── Chaos Environments ────────────────────────────────────────────
    {
      resourceType: "chaos_environment",
      displayName: "Chaos Environment",
      description: descChaosEnvironment,
      toolset: "chaos",
      scope: "project",
      identifierFields: [],
      listFilterFields: [
        { name: "search_term", description: descSearchTermEnv },
        { name: "sort", description: descSortEnv },
        { name: "environment_type", description: descEnvironmentType, enum: ["PreProduction", "Production"] },
      ],
      operations: {
        list: {
          method: "POST",
          path: `/ng/api/environmentsV2/listV2`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            size: "size",
            search_term: "searchTerm",
            sort: "sort",
          },
          defaultQueryParams: { sort: "lastModifiedAt,DESC" },
          bodyBuilder: (input) => ({
            filterType: "Environment",
            ...(input.environment_type ? { environmentTypes: [input.environment_type] } : {}),
          }),
          responseExtractor: chaosEnvironmentsListExtract,
          description: descListChaosEnvironments,
        },
      },
    },

    // ── Chaos Application Maps ──────────────────────────────────────
    {
      resourceType: "chaos_application_map",
      displayName: "Chaos Application Map",
      description: descChaosApplicationMap,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["map_id"],
      searchAliases: [
        "chaos_network_map",
        "application map", "app map",
        "network map", "chaos network map",
        "blast radius",
      ],
      listFilterFields: [
        { name: "search",         description: descAppMapSearch },
        { name: "environment_id", description: descAppMapEnvironmentId },
        { name: "infra_id",       description: descAppMapInfraId },
        { name: "all",            description: descAppMapAll,     type: "boolean" },
        { name: "minimal",        description: descAppMapMinimal, type: "boolean" },
      ],
      relatedResources: [
        { resourceType: "chaos_k8s_infrastructure", relationship: "scoped_by", description: "Application maps are scoped by (environment, infrastructure). Use chaos_k8s_infrastructure to discover valid infra_id values." },
        { resourceType: "chaos_environment",        relationship: "scoped_by", description: "Application maps are scoped by environment. Use chaos_environment to discover valid environment_id values." },
        { resourceType: "discovered_network_map",   relationship: "backed-by", description: "The chaos application map wraps an underlying service-discovery network map. Use discovered_network_map to inspect the raw per-agent inventory." },
        { resourceType: "chaos_experiment",         relationship: "scopes",    description: "Experiments bound to this application map auto-emit workload=<name> AND service=<name> system tags (one per workload/service in the manifest). GET /v3/experiments has no target_network_map_ids filter. Find them with tags=workload=<name> or tags=service=<name>." },
      ],
      operations: {
        list: {
          method: "POST",
          path: `${CHAOS}/rest/v2/applicationmaps`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            environment_id: "environmentIdentifier",
            infra_id: "infraId",
            all: "all",
            minimal: "minimal",
          },
          bodyBuilder: () => ({}),
          responseExtractor: chaosAppMapPageExtract,
          description: descListApplicationMaps,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/v2/applicationmaps/{mapId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { map_id: "mapId" },
          queryParams: {
            environment_id: "environmentIdentifier",
            infra_id: "infraId",
          },
          // The backend composes its Mongo lookup as {identity, infra_id,
          // environment_ref} (composite key). Missing environment_id or
          // infra_id yields HTTP 500 ("mongo: no documents in result")
          // instead of a clean 404. Validate locally so the agent gets a
          // clear, actionable error per the repo's fail-loud rule.
          // Mirrors the preflight on chaos_component_variable.get.
          preflight: async ({ input }) => {
            const missing: string[] = [];
            if (input.environment_id === undefined || input.environment_id === "") missing.push("environment_id");
            if (input.infra_id === undefined || input.infra_id === "") missing.push("infra_id");
            if (missing.length > 0) {
              throw new Error(
                `Missing required field(s) for get on chaos_application_map: ${missing.join(", ")}. ` +
                `Both 'environment_id' (Harness environment identifier) and 'infra_id' ` +
                `(chaos_k8s_infrastructure.identity) must be passed so the backend can resolve ` +
                `the composite {identity, infra_id, environment_ref} key.`,
              );
            }
          },
          responseExtractor: passthrough,
          description: descGetApplicationMap,
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/v2/applicationmaps/{mapId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { map_id: "mapId" },
          queryParams: {
            environment_id: "environmentIdentifier",
            infra_id: "infraId",
          },
          preflight: async ({ input }) => {
            const missing: string[] = [];
            if (input.map_id === undefined || input.map_id === "") missing.push("map_id");
            if (input.environment_id === undefined || input.environment_id === "") missing.push("environment_id");
            if (input.infra_id === undefined || input.infra_id === "") missing.push("infra_id");
            if (missing.length > 0) {
              throw new Error(
                `Missing required field(s) for delete on chaos_application_map: ${missing.join(", ")}. ` +
                `Pass map_id plus environment_id and infra_id. The backend deletes by {identity, infra_id, environment}.`,
              );
            }
          },
          responseExtractor: passthrough,
          description: descChaosApplicationMap,
        },
      },
    },

    // ── ChaosGuard Conditions ───────────────────────────────────────
    {
      resourceType: "chaos_guard_condition",
      displayName: "ChaosGuard Condition",
      description: descChaosGuardCondition,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["condition_id"],
      listFilterFields: [
        { name: "search", description: descGuardSearch },
        { name: "sort_field", description: descSortField, enum: ["name", "lastUpdated"] },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
        { name: "infrastructure_type", description: descGuardInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows"] },
        { name: "tags", description: descGuardTags },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/chaosguard-conditions`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            infrastructure_type: "infrastructureType",
            tags: "tags",
          },
          responseExtractor: chaosGuardConditionListExtract,
          description: descListGuardConditions,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/chaosguard-conditions/{conditionId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { condition_id: "conditionId" },
          responseExtractor: passthrough,
          description: descGetGuardCondition,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/chaosguard-conditions`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => buildGuardConditionBody(input),
          responseExtractor: passthrough,
          description: descGuardConditionWrite,
          bodySchema: {
            description: descGuardConditionWrite,
            fields: [
              { name: "conditionId", type: "string", required: true, description: "Condition id. condition_id is accepted." },
              { name: "name", type: "string", required: true, description: "Condition name." },
              { name: "infraType", type: "string", required: true, description: "Kubernetes, KubernetesV2, Linux, or Windows. infra_type is accepted." },
              { name: "faultSpec", type: "object", required: true, description: "{ operator: EQUAL_TO | NOT_EQUAL_TO, faults: [{ faultType, name }] }. fault_spec is accepted." },
              { name: "description", type: "string", required: false, description: "Optional description." },
              { name: "tags", type: "array", required: false, description: "Optional tags." },
              { name: "k8s_spec", type: "object", required: false, description: "Required when infra_type is Kubernetes or KubernetesV2. Field name stays k8s_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds }. infra_ids is sent as infraIds. Optional: applicationSpec, chaosServiceAccountSpec." },
              { name: "machine_spec", type: "object", required: false, description: "Required when infra_type is Linux or Windows. Field name stays machine_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds }. infra_ids is sent as infraIds. Optional: unverifiedProbe (ALLOWED or BLOCKED)." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/chaosguard-conditions/{conditionId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { condition_id: "conditionId" },
          bodyBuilder: (input) => buildGuardConditionBody(input),
          responseExtractor: passthrough,
          description: descGuardConditionWrite,
          bodySchema: {
            description: descGuardConditionWrite,
            fields: [
              { name: "conditionId", type: "string", required: true, description: "Condition id. Also the path id. condition_id is accepted." },
              { name: "name", type: "string", required: true, description: "Condition name." },
              { name: "infraType", type: "string", required: true, description: "Kubernetes, KubernetesV2, Linux, or Windows. infra_type is accepted." },
              { name: "faultSpec", type: "object", required: true, description: "{ operator: EQUAL_TO | NOT_EQUAL_TO, faults: [{ faultType: FAULT_NAME | FAULT_GROUP, name }] }. fault_spec is accepted." },
              { name: "k8s_spec", type: "object", required: false, description: "Required when infra_type is Kubernetes or KubernetesV2. Field name stays k8s_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds }. infra_ids is sent as infraIds. Optional: applicationSpec, chaosServiceAccountSpec." },
              { name: "machine_spec", type: "object", required: false, description: "Required when infra_type is Linux or Windows. Field name stays machine_spec. Inside it send infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds }. infra_ids is sent as infraIds. Optional: unverifiedProbe (ALLOWED or BLOCKED)." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/chaosguard-conditions/{conditionId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { condition_id: "conditionId" },
          responseExtractor: passthrough,
          description: descDeleteGuardCondition,
        },
      },
    },

    // ── ChaosGuard Rules ────────────────────────────────────────────
    {
      resourceType: "chaos_guard_rule",
      displayName: "ChaosGuard Rule",
      description: descChaosGuardRule,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["rule_id"],
      listFilterFields: [
        { name: "search", description: descGuardSearch },
        { name: "sort_field", description: descSortField, enum: ["name", "lastUpdated"] },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
        { name: "infrastructure_type", description: descGuardInfraType, enum: ["Kubernetes", "KubernetesV2", "Linux", "Windows"] },
        { name: "tags", description: descGuardTags },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/chaosguard-rules`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            infrastructure_type: "infrastructureType",
            tags: "tags",
          },
          responseExtractor: chaosGuardRuleListExtract,
          description: descListGuardRules,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/chaosguard-rules/{ruleId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { rule_id: "ruleId" },
          responseExtractor: passthrough,
          description: descGetGuardRule,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/chaosguard-rules`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => buildGuardRuleBody(input),
          responseExtractor: passthrough,
          description: descGuardRuleWrite,
          bodySchema: {
            description: descGuardRuleWrite,
            fields: [
              { name: "ruleId", type: "string", required: true, description: "Rule id. rule_id is accepted." },
              { name: "name", type: "string", required: true, description: "Rule name." },
              { name: "userGroupIds", type: "array", required: true, description: "User group ids allowed by this rule. user_group_ids is accepted." },
              { name: "conditionIds", type: "array", required: true, description: "Chaos guard condition ids. condition_ids is accepted." },
              { name: "timeWindows", type: "array", required: true, description: "Each item needs timeZone (IANA), startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Optional: endTime, duration, recurrence.spec.until, recurrence.spec.value. time_windows is accepted." },
              { name: "description", type: "string", required: false, description: "Optional description." },
              { name: "tags", type: "array", required: false, description: "Optional tags." },
              { name: "is_enabled", type: "boolean", required: false, description: "Omit and the API stores false on create and on update, so the rule is disabled. Send true to enable it, or call the enable action. On update, copy the current value from get if you are not changing it." },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/chaosguard-rules/{ruleId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { rule_id: "ruleId" },
          bodyBuilder: (input) => {
            if (isBlank(input.rule_id) && !isBlank((coerceBody(input)).rule_id)) input.rule_id = coerceBody(input).rule_id;
            return buildGuardRuleBody(input);
          },
          responseExtractor: passthrough,
          description: descGuardRuleWrite,
          bodySchema: {
            description: descGuardRuleWrite,
            fields: [
              { name: "ruleId", type: "string", required: true, description: "Rule id. Also the path id. rule_id is accepted." },
              { name: "name", type: "string", required: true, description: "Rule name." },
              { name: "userGroupIds", type: "array", required: true, description: "User group ids. user_group_ids is accepted." },
              { name: "conditionIds", type: "array", required: true, description: "Condition ids. condition_ids is accepted." },
              { name: "timeWindows", type: "array", required: true, description: "Each item needs timeZone, startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Copy timeWindows from get on update. time_windows is accepted." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/chaosguard-rules/{ruleId}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { rule_id: "ruleId" },
          responseExtractor: passthrough,
          description: descDeleteGuardRule,
        },
      },
      executeActions: {
        enable: {
          method: "PUT",
          path: `${CHAOS}/v3/chaosguard-rules/{ruleId}/enable`,
          operationPolicy: { risk: "low_write", retryPolicy: "safe" },
          pathParams: { rule_id: "ruleId" },
          queryParams: { enabled: "enabled" },
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          actionDescription: descEnableGuardRule,
          bodySchema: {
            description: "No body required. Rule identity and enabled flag are passed as path/query parameters.",
            fields: [
              { name: "rule_id", type: "string", required: true, description: `Identifier of the ChaosGuard rule to enable/disable.` },
              { name: "enabled", type: "boolean", required: true, description: descGuardEnabled },
            ],
          },
        },
      },
    },

    // ── Chaos Recommendations ───────────────────────────────────────
    {
      resourceType: "chaos_recommendation",
      displayName: "Chaos Recommendation",
      description: descChaosRecommendation,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["recommendation_id"],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/recommendations`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
          },
          responseExtractor: chaosPageExtract,
          description: descListRecommendations,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/recommendations/{recommendationId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { recommendation_id: "recommendationId" },
          responseExtractor: passthrough,
          description: descGetRecommendation,
        },
      },
    },

    // ── Chaos Risks ─────────────────────────────────────────────────
    {
      resourceType: "chaos_risk",
      displayName: "Chaos Risk",
      description: descChaosRisk,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["risk_id"],
      listFilterFields: [
        { name: "search", description: "Substring match on risk name and identity." },
        { name: "tags", description: "Comma-separated tags." },
        { name: "category", description: "Availability, Performance, Dependency, Resilience, or Config." },
        { name: "infrastructure", description: "One infrastructure type, such as Kubernetes or Linux." },
        { name: "include_all_scope", description: "When true, include risks from parent scopes.", type: "boolean" },
        { name: "sort_field", description: "name, lastUpdated, or createdAt." },
        { name: "sort_ascending", description: descSortAsc, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/risks`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            tags: "tags",
            category: "category",
            infrastructure: "infrastructure",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosPageExtract,
          description: descListRisks,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/risks/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { risk_id: "identity" },
          responseExtractor: passthrough,
          description: descGetRisk,
        },
      },
    },

    // ── Chaos DR Tests ────────────────────────────────────────────────
    {
      resourceType: "chaos_dr_test",
      displayName: "Chaos DR Test",
      description: descChaosDRTest,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["dr_test_id"],
      listFilterFields: [
        { name: "sort", description: descDRTestSort },
      ],
      diagnosticHint: "If the list returns empty, verify that: (1) pipelines exist in the project with tag module=drtest, (2) those pipelines contain at least one stage of type DRTest, and (3) the org/project identifiers are correct.",
      relatedResources: [
        {
          resourceType: "pipeline_summary",
          relationship: "backed-by",
          description: "Each DR test is backed by a Harness pipeline. Use harness_get with resource_type=pipeline_summary and pipeline_id=spec.pipeline.identity (from the DR test response) to fetch lightweight pipeline metadata (name, status, tags) — useful to verify the pipeline exists and is correctly tagged. For the full YAML definition, use resource_type=pipeline instead.",
        },
        {
          resourceType: "pipeline",
          relationship: "backed-by",
          description: "Each DR test is backed by a Harness pipeline. Use harness_get with resource_type=pipeline and pipeline_id=spec.pipeline.identity (from the DR test response) to fetch the full pipeline YAML definition — useful to inspect stages, chaos fault steps, or pipeline configuration.",
        },
        {
          resourceType: "pipeline",
          relationship: "backed-by",
          description: "To modify the pipeline backing a DR test: (1) fetch the current YAML with harness_get resource_type=pipeline, pipeline_id=spec.pipeline.identity; (2) apply only the user-requested changes to the fetched YAML — do NOT omit any existing fields since this is a full-replace PUT that will overwrite the entire pipeline; (3) call harness_execute resource_type=pipeline, action=update, pipeline_id=spec.pipeline.identity, store_type=INLINE (or REMOTE for Git-backed pipelines), body.yamlPipeline=<full updated YAML string>.",
        },
        {
          resourceType: "pipeline",
          relationship: "backed-by",
          description: "To run/execute the pipeline backing a DR test, use harness_execute with resource_type=pipeline, action=run, pipeline_id=spec.pipeline.identity (from the DR test response). Check required runtime inputs first with harness_get resource_type=runtime_input_template, resource_id=spec.pipeline.identity. Pass inputs as key-value pairs (e.g. {branch: 'main'}) or reference saved input sets via input_set_ids.",
        },
        {
          resourceType: "execution",
          relationship: "backed-by",
          description: "To interrupt a running DR test execution, use harness_execute with resource_type=execution, action=interrupt, resource_id=<planExecutionId from spec.pipeline.recentRuns>, interrupt_type=AbortAll or UserMarkedFailure. The active execution ID is available in spec.pipeline.recentRuns from the DR test response.",
        },
        {
          resourceType: "pipeline",
          relationship: "backed-by",
          description: "To delete the pipeline backing a DR test (which permanently removes the DR test), use harness_execute with resource_type=pipeline, action=delete, pipeline_id=spec.pipeline.identity (from the DR test response). This is irreversible — confirm with the user before proceeding.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/dr-tests`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            sort: "sort",
          },
          defaultQueryParams: {
            sort: "lastModified,DESC",
            limit: "15",
            page: "0",
          },
          responseExtractor: chaosDRTestListExtract,
          description: descListDRTests,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/dr-tests`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              name: b.name,
              identifier: b.identifier,
              ...(b.description ? { description: b.description } : {}),
              ...(b.objective ? { objective: b.objective } : {}),
              tags: (b.tags as Record<string, string>) ?? {},
            };
          },
          responseExtractor: passthrough,
          description: descCreateDRTest,
          bodySchema: {
            description: descBodyDRTestCreate,
            fields: [
              { name: "name", type: "string", required: true, description: descDRTestName },
              { name: "identifier", type: "string", required: true, description: descDRTestIdentifier },
              { name: "description", type: "string", required: false, description: descDRTestDescription },
              { name: "objective", type: "string", required: false, description: descDRTestObjective },
              { name: "tags", type: "object", required: false, description: descDRTestTags },
            ],
          },
        },
      },
    },

    // ── Custom services (service-discovery v2) ─────────────────────────
    // POST/GET /gateway/servicediscovery/api/v2/services. Creates are pinned
    // to the custom discovery agent; the API rejects any other agent.
    {
      resourceType: "custom_service",
      displayName: "Custom Service",
      description: descCustomService,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/discovery/custom-discovery-agent/custom-service/{identity}",
      searchAliases: [
        "custom service", "custom discovery service", "code repository service",
        "code repository", "repository service",
      ],
      listFilterFields: [
        { name: "type", description: descCustomServiceTypeFilter },
        { name: "category", description: descCustomServiceCategoryFilter },
        { name: "search", description: descChaosServiceSearch },
      ],
      relatedResources: [
        {
          resourceType: "chaos_service",
          relationship: "promoted_to",
          description: "Onboard the custom service as a chaos service. Pass this record's id as external_service_id and agent_id custom-discovery-agent. For type CodeRepository, omit environment_id and infrastructure_id.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${SD_V2}/services`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            size: "limit",
            search: "search",
            search_term: "search",
            type: "type",
            category: "category",
          },
          staticQueryParams: { agentIdentifier: CUSTOM_DISCOVERY_AGENT },
          responseExtractor: sdV2PageExtract,
          description: descListCustomServices,
        },
        get: {
          method: "GET",
          path: `${SD_V2}/services/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          staticQueryParams: { agentIdentifier: CUSTOM_DISCOVERY_AGENT },
          responseExtractor: passthrough,
          description: descGetCustomService,
        },
        create: {
          method: "POST",
          path: `${SD_V2}/services`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          staticQueryParams: { agentIdentifier: CUSTOM_DISCOVERY_AGENT },
          skipScopeBodyInjection: true,
          bodyBuilder: buildCustomServiceBody,
          responseExtractor: passthrough,
          description: descCreateCustomService,
          bodySchema: {
            description: descBodyCustomServiceCreate,
            fields: [
              { name: "identity", type: "string", required: true, description: descCustomServiceIdentity },
              { name: "name", type: "string", required: true, description: descCustomServiceName },
              { name: "type", type: "string", required: true, description: descCustomServiceType },
              { name: "repo_url", type: "string", required: false, description: descCustomServiceRepoURL },
              { name: "module", type: "string", required: false, description: descCustomServiceModule },
              { name: "spec", type: "object", required: false, description: descCustomServiceSpec },
              { name: "description", type: "string", required: false, description: descChaosServiceDescription },
              { name: "tags", type: "array", required: false, description: descChaosServiceTagsBody },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${SD_V2}/services/{identity}`,
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          staticQueryParams: { agentIdentifier: CUSTOM_DISCOVERY_AGENT },
          skipScopeBodyInjection: true,
          bodyBuilder: buildCustomServiceUpdateBody,
          responseExtractor: passthrough,
          description: descUpdateCustomService,
          bodySchema: {
            description: descBodyCustomServiceUpdate,
            fields: [
              { name: "name", type: "string", required: true, description: descCustomServiceName },
              { name: "type", type: "string", required: true, description: descCustomServiceType },
              { name: "repo_url", type: "string", required: false, description: descCustomServiceRepoURL },
              { name: "module", type: "string", required: false, description: descCustomServiceModule },
              { name: "spec", type: "object", required: false, description: descCustomServiceSpec },
              { name: "description", type: "string", required: false, description: descChaosServiceDescription },
              { name: "tags", type: "array", required: false, description: descChaosServiceTagsBody },
            ],
          },
        },
      },
    },

    // ── Service Discovery: Agents ──────────────────────────────────────
    // GET /gateway/servicediscovery/api/v1/agents (service-discovery repo).
    // Envelope matches the other SD list endpoints:
    //   { items, page: { totalItems, ... }, correlationID }
    // so we reuse sdPageExtract. The Go handler treats environmentIdentifier
    // as an optional narrowing filter even though swagger marks it required —
    // omit to enumerate agents across every environment in the current scope.
    {
      resourceType: "discovered_agent",
      displayName: "Discovered Agent",
      description: descDiscoveredAgent,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      compactItem: compactDiscoveredAgent,
      searchAliases: [
        "service discovery agent", "sd agent", "discovery agent",
        "chaos discovery agent",
      ],
      listFilterFields: [
        { name: "environment_id", description: descSDAgentListEnvironmentId },
        { name: "search", description: descDiscoveredAgentSearch },
        { name: "all", type: "boolean", description: descSDFetchAll },
      ],
      relatedResources: [
        {
          resourceType: "discovered_namespace",
          relationship: "produces",
          description: "The 'identity' field returned here is the value discovered_namespace / discovered_service / discovered_network_map take as agent_identity.",
        },
        {
          resourceType: "chaos_service",
          relationship: "referenced_by",
          description: "Use an agent's 'identity' as the agent_id field when creating or updating a chaos_service.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${SD}/agents`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            environment_id: "environmentIdentifier",
            search: "search",
            page: "page",
            size: "limit",   // SD uses `limit`, not `size`
            all: "all",
          },
          responseExtractor: sdPageExtract,
          description: descListDiscoveredAgents,
        },
      },
    },

    // ── Service Discovery: Namespaces ──────────────────────────────────
    {
      resourceType: "discovered_namespace",
      displayName: "Discovered Namespace",
      description: descDiscoveredNamespace,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["agent_identity"],
      searchAliases: ["namespace", "k8s namespace", "kubernetes namespace", "service discovery namespace"],
      listFilterFields: [
        { name: "agent_identity", description: descSDAgentIdentity, required: true },
        { name: "environment_id", description: descSDEnvironmentId, required: true },
        { name: "name", description: descSDNamespaceNameFilter },
        { name: "all", type: "boolean", description: descSDFetchAll },
      ],
      diagnosticHint: descSDAgentDiagnostic,
      relatedResources: [
        {
          resourceType: "discovered_service",
          relationship: "scopes",
          description: "Discovered services can be filtered by namespace; use this list to find valid namespace values for that filter.",
        },
        {
          resourceType: "discovered_network_map",
          relationship: "selected_by",
          description: "Network maps select a subset of discovered services from one or more namespaces. Use this resource as the next step after picking which namespaces to chaos-test.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${SD}/agents/{agentIdentity}/namespaces`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity" },
          queryParams: {
            environment_id: "environmentIdentifier",
            name: "name",
            page: "page",
            size: "limit",       // SD uses `limit`, not `size`
            all: "all",
          },
          responseExtractor: sdPageExtract,
          description: descListDiscoveredNamespaces,
        },
      },
    },

    // ── Service Discovery: Services ────────────────────────────────────
    {
      resourceType: "discovered_service",
      displayName: "Discovered Service",
      description: descDiscoveredService,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["agent_identity"],
      searchAliases: [
        "service discovery", "discovered service", "k8s service", "kubernetes service",
        "workload", "service map", "topology", "service relationship",
        "lambda", "ec2", "rds", "load balancer",
      ],
      listFilterFields: [
        { name: "agent_identity", description: descSDAgentIdentity, required: true },
        { name: "environment_id", description: descSDEnvironmentId, required: true },
        { name: "namespace", description: descSDNamespaceFilter },
        { name: "search", description: descSDSearchFilter },
        { name: "all", type: "boolean", description: descSDFetchAll },
      ],
      diagnosticHint: descSDAgentDiagnostic,
      relatedResources: [
        {
          resourceType: "discovered_namespace",
          relationship: "scoped_by",
          description: "Use discovered_namespace to discover valid namespace values before filtering services.",
        },
        {
          resourceType: "discovered_network_map",
          relationship: "selected_by",
          description: "Network maps reference discovered services as their resources. Inspect a network map to see which of these services are in scope for chaos.",
        },
        {
          resourceType: "chaos_application_map",
          relationship: "promoted_to",
          description: "Once selected into a network map and promoted to a chaos application map, the workloads behind these services become chaos targets and emit workload=<name> tags on experiments.",
        },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${SD}/agents/{agentIdentity}/discoveredservices`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity" },
          queryParams: {
            environment_id: "environmentIdentifier",
            namespace: "namespace",
            search: "search",
            page: "page",
            size: "limit",
            all: "all",
          },
          responseExtractor: sdPageExtract,
          description: descListDiscoveredServices,
        },
      },
      executeActions: {
        list_connections: {
          method: "GET",
          path: `${SD_V2}/agents/{agentIdentity}/discoveredserviceconnections`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity" },
          queryParams: {
            environment_id: "environmentIdentifier",
            limit: "limit",
            cursor: "cursor",
          },
          inputNormalizer: requireDiscoveredServiceEnvironment,
          paramsSchema: {
            fields: [
              sdEnvironmentParam,
              { name: "limit", required: false, description: "Traffic edges in this page. Default and maximum 5000; the complete legacy fallback ignores it." },
              { name: "cursor", required: false, description: "nextCursor from the previous response. Omit for the newest edges." },
            ],
          },
          responseExtractor: sdServiceConnectionsExtract,
          actionDescription: descListDiscoveredServiceConnections,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        list_dependencies: {
          method: "GET",
          path: `${SD_V2}/agents/{agentIdentity}/discoveredservices/{dsvcId}/dependencies`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity", service_id: "dsvcId" },
          queryParams: {
            environment_id: "environmentIdentifier",
            limit: "limit",
            direction: "direction",
            upstream_cursor: "upstreamCursor",
            downstream_cursor: "downstreamCursor",
          },
          inputNormalizer: requireDiscoveredServiceEnvironment,
          paramsSchema: {
            fields: [
              sdEnvironmentParam,
              { name: "service_id", required: true, description: "Discovered service id, not its name. resource_id fills this when omitted and does not replace agent_identity." },
              { name: "limit", required: false, description: "Edges per direction in this page. Default 1000, maximum 5000." },
              { name: "direction", required: false, description: "Query only upstream or downstream. Required when only one cursor is supplied and must match that cursor." },
              { name: "upstream_cursor", required: false, description: "nextUpstreamCursor from the previous response. With no downstream_cursor, also set direction to upstream." },
              { name: "downstream_cursor", required: false, description: "nextDownstreamCursor from the previous response. With no upstream_cursor, also set direction to downstream." },
            ],
          },
          responseExtractor: sdServiceDependenciesExtract,
          actionDescription: descListDiscoveredServiceDependencies,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        list_traffic: {
          method: "GET",
          path: `${SD_V2}/agents/{agentIdentity}/traffic`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity" },
          queryParams: {
            environment_id: "environmentIdentifier",
            limit: "limit",
            cursor: "cursor",
          },
          inputNormalizer: requireDiscoveredServiceEnvironment,
          paramsSchema: {
            fields: [
              sdEnvironmentParam,
              { name: "limit", required: false, description: "Edges in this page. Default 1000, maximum 5000." },
              { name: "cursor", required: false, description: "nextCursor from the previous response. Omit for the newest edges." },
            ],
          },
          responseExtractor: sdTrafficListExtract,
          actionDescription: descListDiscoveredServiceTraffic,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        get_fault_params: {
          method: "GET",
          path: `${SD_V2}/agents/{agentIdentity}/traffic/edges/{edgeID}/faultparams`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity", edge_id: "edgeID" },
          queryParams: {
            environment_id: "environmentIdentifier",
          },
          inputNormalizer: requireDiscoveredServiceEnvironment,
          paramsSchema: {
            fields: [
              sdEnvironmentParam,
              { name: "edge_id", required: true, description: "Traffic edge id from list_traffic. resource_id fills this when omitted and does not replace agent_identity." },
            ],
          },
          responseExtractor: passthrough,
          actionDescription: descGetTrafficEdgeFaultParams,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        list_buckets: {
          method: "GET",
          path: `${SD_V2}/agents/{agentIdentity}/traffic/edges/{edgeID}/buckets`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity", edge_id: "edgeID" },
          queryParams: {
            environment_id: "environmentIdentifier",
            from: "from",
            to: "to",
          },
          inputNormalizer: requireDiscoveredServiceEnvironment,
          responseExtractor: sdV2PageExtract,
          actionDescription: descListTrafficBuckets,
          paramsSchema: {
            fields: [
              sdEnvironmentParam,
              { name: "edge_id", required: true, description: "Traffic edge id from list_traffic. resource_id fills this when omitted and does not replace agent_identity." },
              { name: "from", required: false, description: "Window start, RFC3339. Defaults to 24 hours before to." },
              {
                name: "to",
                required: false,
                description: "Window end, RFC3339. Defaults to now. The window cannot exceed 30 days.",
              },
            ],
          },
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
      },
    },

    // ── Service Discovery: Network Maps ────────────────────────────────
    {
      resourceType: "discovered_network_map",
      displayName: "Discovered Network Map",
      description: descDiscoveredNetworkMap,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["agent_identity"],
      searchAliases: [
        "service discovery network map", "sd network map", "raw network map",
        "agent network map",
      ],
      listFilterFields: [
        { name: "agent_identity", description: descSDAgentIdentity, required: true },
        { name: "environment_id", description: descSDEnvironmentId, required: true },
        { name: "search",         description: descSDNetworkMapSearch },
        { name: "all", type: "boolean", description: descSDFetchAll },
      ],
      diagnosticHint: descSDAgentDiagnostic,
      relatedResources: [
        { resourceType: "chaos_application_map",  relationship: "promoted_to", description: "The chaos application map (chaos_application_map) is the project-scoped, chaos-augmented view of a discovered network map. Use chaos_application_map for blast-radius / experiment context." },
        { resourceType: "discovered_service",     relationship: "contains",    description: "Network maps reference discovered services as their resources. Use discovered_service to inspect each entry." },
        { resourceType: "discovered_namespace",   relationship: "scoped_by",   description: "Use discovered_namespace to discover valid namespace context for the agent." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${SD}/agents/{agentIdentity}/networkmaps`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { agent_identity: "agentIdentity" },
          queryParams: {
            environment_id: "environmentIdentifier",
            search: "search",
            page: "page",
            size: "limit",       // SD uses `limit`, not `size`
            all: "all",
          },
          responseExtractor: sdPageExtract,
          description: descListDiscoveredNetworkMaps,
        },
      },
    },

    // ── Scanned Risks (chaos-manager v3) ───────────────────────────────
    {
      resourceType: "scanned_risk",
      displayName: "Scanned Risk",
      description: descScannedRisk,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      searchAliases: ["risk finding", "detected risk", "scan finding", "scanned risk"],
      listFilterFields: [
        { name: "search", description: descRiskSearch },
        { name: "sort_field", description: descRiskSortField },
        { name: "sort_ascending", description: descRiskSortAscending, type: "boolean" },
        { name: "tags", description: descRiskTags },
        { name: "severity", description: descScannedRiskSeverity },
        { name: "risk_rule_id", description: descScannedRiskRuleId },
        { name: "validation_type", description: descScannedRiskValidationType, enum: ["Confirmed", "Passive"] },
        { name: "service_identity", description: descScannedRiskServiceIdentity },
        { name: "environment_identity", description: descRiskEnvironmentIdentity },
        { name: "agent_identity", description: descRiskAgentIdentity },
        { name: "start_time", description: descRiskStartTime, type: "number" },
        { name: "end_time", description: descRiskEndTime, type: "number" },
        { name: "include_all_scope", description: descRiskIncludeAllScope, type: "boolean" },
      ],
      relatedResources: [
        { resourceType: "chaos_risk_rule", relationship: "flagged_by", description: "Each scanned risk is flagged by a risk rule. Use chaos_risk_rule with the finding's riskRuleId to inspect the rule (severity, category, prompt)." },
        { resourceType: "chaos_risk_scan", relationship: "produced_by", description: "Scanned risks are produced by a risk scan. Use chaos_risk_scan to list scans and their status, or to fetch a full report of all findings." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/scanned-risks`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            tags: "tags",
            severity: "severity",
            risk_rule_id: "riskRuleId",
            validation_type: "validationType",
            service_identity: "serviceIdentity",
            environment_identity: "environmentIdentity",
            agent_identity: "agentIdentity",
            start_time: "startTime",
            end_time: "endTime",
            include_all_scope: "includeAllScope",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosPageExtract,
          description: descListScannedRisks,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/scanned-risks/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: chaosScannedRiskGetExtract,
          description: descGetScannedRisk,
        },
      },
      executeActions: {
        occurrences: {
          method: "GET",
          path: `${CHAOS}/v3/scanned-risks/{identity}/occurrences`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            scan_type: "scanType",
            start_time: "startTime",
            end_time: "endTime",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosPageExtract,
          actionDescription: descListScannedRiskOccurrences,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: {
            fields: [
              { name: "identity", required: true, description: "Identity of the scanned risk to list occurrences for." },
              { name: "page", required: false, description: "Page number (0-indexed). Default 0." },
              { name: "limit", required: false, description: "Page size. Default 15." },
              { name: "search", required: false, description: descRiskSearch },
              { name: "sort_field", required: false, description: descRiskSortField },
              { name: "sort_ascending", required: false, description: descRiskSortAscending },
              { name: "scan_type", required: false, description: descScannedRiskScanType },
              { name: "start_time", required: false, description: descRiskStartTime },
              { name: "end_time", required: false, description: descRiskEndTime },
            ],
          } satisfies ParamsSchema,
        },
        summary_by_service: {
          method: "POST",
          path: `${CHAOS}/v3/scanned-risks/summary`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            service_type: "serviceType",
            environment_identity: "environmentIdentity",
            agent_identity: "agentIdentity",
            start_time: "startTime",
            end_time: "endTime",
          },
          bodyBuilder: () => ({}),
          responseExtractor: chaosPageExtract,
          actionDescription: descSummarizeScannedRisksByService,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: {
            fields: [
              { name: "page", required: false, description: "Page number (0-indexed). Default 0." },
              { name: "limit", required: false, description: "Page size. Default 15." },
              { name: "sort_field", required: false, description: descRiskSortField },
              { name: "sort_ascending", required: false, description: descRiskSortAscending },
              { name: "service_type", required: false, description: "Filter by service type (e.g. Kubernetes)." },
              { name: "environment_identity", required: false, description: descRiskEnvironmentIdentity },
              { name: "agent_identity", required: false, description: descRiskAgentIdentity },
              { name: "start_time", required: false, description: descRiskStartTime },
              { name: "end_time", required: false, description: descRiskEndTime },
            ],
          } satisfies ParamsSchema,
        },
      },
    },

    // ── Chaos Risk Rules (chaos-manager v3) ────────────────────────────
    {
      resourceType: "chaos_risk_rule",
      displayName: "Chaos Risk Rule",
      description: descChaosRiskRule,
      toolset: "chaos",
      // Custom rules are stored on the account. Org and project must not be sent,
      // or the API stores and lists them as project rules.
      scope: "account",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      searchAliases: ["risk rule", "risk check", "manifest risk rule", "code risk rule", "source code risk rule", "umbrella risk rule"],
      listFilterFields: [
        { name: "search", description: descRiskSearch },
        { name: "sort_field", description: descRiskSortField },
        { name: "sort_ascending", description: descRiskSortAscending, type: "boolean" },
        { name: "tags", description: descRiskTags },
        { name: "is_system", description: descRiskRuleIsSystem, type: "boolean" },
        { name: "custom_only", description: descRiskRuleCustomOnly, type: "boolean" },
        { name: "data_source", description: descRiskRuleDataSource },
        { name: "include_in_passive_scan", description: descRiskRuleIncludeInPassiveScan, type: "boolean" },
      ],
      relatedResources: [
        { resourceType: "scanned_risk", relationship: "flags", description: "Risk rules flag scanned risks during a scan. Use scanned_risk with risk_rule_id=<this rule's identity> to find findings produced by this rule." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/risk-rules`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            tags: "tags",
            is_system: "isSystem",
            custom_only: "customOnly",
            data_source: "dataSource",
            include_in_passive_scan: "includeInPassiveScan",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosPageExtract,
          description: descListRiskRules,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/risk-rules/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descGetRiskRule,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/risk-rules`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            if (!b.identity) {
              throw new Error("Missing required field: identity. Use a lowercase slug, e.g. retry-without-backoff.");
            }
            if (typeof b.identity !== "string" || !RISK_RULE_IDENTITY_RE.test(b.identity)) {
              throw new Error(
                `identity must match ${RISK_RULE_IDENTITY_RE.source} (1-64 lowercase letters, digits and hyphens, starting and ending with a letter or digit, no required prefix), e.g. retry-without-backoff.`,
              );
            }
            return {
              identity: b.identity,
              ...buildRiskRuleBody(b, { defaultDataSource: true }),
              ...(b.confirmNewRule === true ? { confirmNewRule: true } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descCreateRiskRule,
          bodySchema: {
            description: descBodyRiskRuleCreate,
            fields: [
              { name: "identity", type: "string", required: true, description: descRiskRuleIdentity },
              { name: "confirmNewRule", type: "boolean", required: false, description: "Set true only after the user has seen a 409 matches list and still wants a new rule." },
              ...RISK_RULE_BODY_FIELDS,
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/risk-rules/{identity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: (input) => buildRiskRuleBody(coerceBody(input)),
          responseExtractor: passthrough,
          description: descUpdateRiskRule,
          bodySchema: {
            description: descBodyRiskRuleUpdate,
            fields: RISK_RULE_BODY_FIELDS,
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/risk-rules/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descDeleteRiskRule,
        },
      },
    },

    // ── Chaos Risk Scans (chaos-manager v3) ────────────────────────────
    {
      resourceType: "chaos_risk_scan",
      displayName: "Chaos Risk Scan",
      description: descChaosRiskScan,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      searchAliases: ["risk scan", "resilience risk scan", "manifest scan", "code scan", "code repository risk scan", "ci risk scan", "build scan"],
      listFilterFields: [
        { name: "search", description: descRiskSearch },
        { name: "sort_field", description: descRiskSortField },
        { name: "sort_ascending", description: descRiskSortAscending, type: "boolean" },
        { name: "tags", description: descRiskTags },
        { name: "scan_type", description: descScannedRiskScanType, enum: ["PipelineExecution", "DiscoveryAgent", "CodeRepository", "CIRiskScan"] },
        { name: "status", description: descRiskScanStatus, enum: ["QUEUED", "PENDING", "COLLECTING", "ANALYSING", "REPORTING", "COMPLETED", "ERRORED", "ABORTED"] },
        { name: "pipeline_identity", description: descRiskPipelineIdentity },
        { name: "agent_identity", description: descRiskAgentIdentity },
        { name: "environment_identity", description: descRiskEnvironmentIdentity },
        { name: "repo_url", description: descRiskRepoURL },
        { name: "start_time", description: descRiskStartTime, type: "number" },
        { name: "end_time", description: descRiskEndTime, type: "number" },
      ],
      relatedResources: [
        { resourceType: "scanned_risk", relationship: "produces", description: "A risk scan produces scanned risks. Use scanned_risk to list the findings, or the scan's 'report' execute action for the full findings report." },
        { resourceType: "chaos_risk_rule", relationship: "applies", description: "A risk scan applies risk rules to service manifests. Use chaos_risk_rule to inspect which rules can be applied." },
        { resourceType: "pipeline", relationship: "triggered_by", description: "PipelineExecution scans are triggered by a pipeline. Use resource_type=pipeline with the scan's source.pipeline.pipelineIdentity to inspect the pipeline." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/risk-scans`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            tags: "tags",
            scan_type: "scanType",
            status: "status",
            pipeline_identity: "pipelineIdentity",
            agent_identity: "agentIdentity",
            environment_identity: "environmentIdentity",
            repo_url: "repoURL",
            start_time: "startTime",
            end_time: "endTime",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosPageExtract,
          description: descListRiskScans,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/risk-scans/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descGetRiskScan,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/risk-scans`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            if (isBlank(b.scanType)) b.scanType = b.scan_type;
            explainMissing(b, {
              identity: "slug, unique in the project.",
              name: "display name.",
              scanType: descRiskScanType,
              source: descRiskScanSource,
            });
            const externalScan = b.scanType === "CodeRepository" || b.scanType === "CIRiskScan";
            const detectionMethod = b.detectionMethod ?? b.detection_method
              ?? (externalScan ? "External" : undefined);
            return {
              identity: b.identity,
              name: b.name,
              ...(b.description != null ? { description: b.description } : {}),
              ...(b.tags != null ? { tags: b.tags } : {}),
              scanType: b.scanType,
              ...(detectionMethod != null ? { detectionMethod } : {}),
              source: b.source,
            };
          },
          responseExtractor: passthrough,
          description: descCreateRiskScan,
          bodySchema: {
            description: descBodyRiskScanCreate,
            fields: [
              { name: "identity", type: "string", required: true, description: descRiskScanIdentity },
              { name: "name", type: "string", required: true, description: descRiskScanName },
              { name: "description", type: "string", required: false, description: descRiskScanDescription },
              { name: "tags", type: "array", required: false, itemType: "string", description: descRiskScanTags },
              { name: "scanType", type: "string", required: true, description: descRiskScanType },
              { name: "detectionMethod", type: "string", required: false, description: descRiskScanDetectionMethod },
              { name: "source", type: "object", required: true, description: descRiskScanSource },
            ],
          },
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/risk-scans/{identity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            return {
              ...(b.name !== undefined ? { name: b.name } : {}),
              ...(b.description !== undefined ? { description: b.description } : {}),
              ...(b.tags !== undefined ? { tags: b.tags } : {}),
              ...(b.source !== undefined ? { source: b.source } : {}),
              ...(b.status !== undefined ? { status: b.status } : {}),
              ...(b.errorMessage !== undefined ? { errorMessage: b.errorMessage } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descUpdateRiskScan,
          bodySchema: {
            description: descBodyRiskScanUpdate,
            fields: [
              { name: "name", type: "string", required: false, description: descRiskScanName },
              { name: "description", type: "string", required: false, description: descRiskScanDescription },
              { name: "tags", type: "array", required: false, itemType: "string", description: descRiskScanTags },
              { name: "source", type: "object", required: false, description: descRiskScanSource },
              { name: "status", type: "string", required: false, description: "New status. QUEUED moves to ANALYSING once the commit is known, or to ERRORED with errorMessage." },
              { name: "errorMessage", type: "string", required: false, description: "Reason stored when status is ERRORED." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/v3/risk-scans/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descDeleteRiskScan,
        },
      },
      executeActions: {
        retry: {
          method: "POST",
          path: `${CHAOS}/v3/risk-scans/{identity}/retry`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          actionDescription: descRetryRiskScan,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        abort: {
          method: "POST",
          path: `${CHAOS}/v3/risk-scans/{identity}/abort`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: () => ({}),
          responseExtractor: passthrough,
          actionDescription: descAbortRiskScan,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        submit_findings: {
          method: "POST",
          path: `${CHAOS}/v3/risk-scans/{identity}/findings`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { identity: "identity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const findings = b.findings;
            if (!Array.isArray(findings)) {
              throw new Error("Missing required field: findings (array). Submit an empty array to complete a scan with no findings.");
            }
            if (findings.length > MAX_RISK_SCAN_FINDINGS) {
              throw new Error(`Too many findings: ${findings.length}. At most ${MAX_RISK_SCAN_FINDINGS} findings can be submitted per scan; aggregate call sites into one finding per rule and module.`);
            }
            const commitSHA = optionalNonBlankString(b.commitSHA, "commitSHA");
            return {
              findings,
              ...(commitSHA !== undefined ? { commitSHA } : {}),
            };
          },
          responseExtractor: passthrough,
          actionDescription: descSubmitRiskScanFindings,
          bodySchema: {
            description: descBodySubmitRiskScanFindings,
            fields: [
              { name: "findings", type: "array", required: true, itemType: "object", description: descRiskScanFindings },
              { name: "commitSHA", type: "string", required: false, description: "HEAD SHA. Required when the scan was created without commitSHA." },
            ],
          },
        },
        report: {
          method: "GET",
          path: `${CHAOS}/v3/risk-scans/{identity}/report`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          actionDescription: descGetRiskScanReport,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        report_download: {
          method: "GET",
          path: `${CHAOS}/v3/risk-scans/{identity}/report/download`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          actionDescription: descGetRiskScanReportDownload,
          bodySchema: { description: descBodyNoBody, fields: [] },
        },
        heatmap: {
          method: "GET",
          path: `${CHAOS}/v3/risk-scans/{identity}/heatmap`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosHeatmapExtract,
          actionDescription: descGetRiskScanHeatmap,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: {
            fields: [
              { name: "identity", required: true, description: "Identity of the risk scan to get heatmap for." },
              { name: "page", required: false, description: "Page number (0-indexed). Default 0." },
              { name: "limit", required: false, description: "Page size. Default 15." },
              { name: "search", required: false, description: descHeatmapSearch },
            ],
          } satisfies ParamsSchema,
        },
      },
    },

    {
      resourceType: "chaos_onboarding",
      displayName: "Chaos Onboarding",
      description: descChaosOnboarding,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["onboarding_id"],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/onboarding/{onboardingID}",
      listFilterFields: [
        { name: "search", description: "Substring match on the onboarding session." },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/v2/onboarding`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { page: "page", limit: "limit", search: "search" },
          defaultQueryParams: { page: "0", limit: "10" },
          responseExtractor: chaosOnboardingListExtract,
          description: "GET /rest/v2/onboarding. The id to pass next is onboardingID. environmentRef on the item is the scoped environment id to reuse (keep an org. or account. prefix). Items also include infrastructureRef, status, and mode. The UI opens /onboarding/{onboardingID} or /guided-onboarding/{onboardingID}.",
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { onboarding_id: "onboardingid" },
          responseExtractor: passthrough,
          description: "GET /rest/v2/onboarding/{onboardingid}. Pass resource_id using onboardingID from list, or pass onboarding_id in params. The response environmentRef is the scoped environment id.",
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => buildOnboardingBody(input),
          responseExtractor: passthrough,
          description: descCreateOnboarding,
          bodySchema: {
            description: descCreateOnboarding,
            fields: [
              { name: "environmentRef", type: "string", required: true, description: "Scoped environment id: project id, org.<id>, or account.<id>. environment_id is accepted." },
              { name: "infrastructureRef", type: "string", required: true, description: "Harness CD infrastructure id in that environment. infra_id is accepted." },
              { name: "mode", type: "string", required: true, description: "Manual or Automatic." },
              { name: "serviceAccount", type: "string", required: false, description: "Kubernetes service account. service_account is accepted." },
              { name: "isAIEnabled", type: "boolean", required: false, description: "When true, AI is enabled for this session. is_ai_enabled is accepted." },
              { name: "manualMethod", type: "string", required: false, description: "NetworkMap or Service. Used when mode is Manual. manual_method is accepted." },
              { name: "discoveryAdvanceConfiguration", type: "object", required: false, description: "Discovery advanced settings (cron, delegate selectors). Use the API's camelCase keys." },
              { name: "chaosAdvanceConfiguration", type: "object", required: false, description: "Chaos infrastructure advanced settings, including resource limits. Use the API's camelCase keys." },
            ],
          },
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          responseExtractor: passthrough,
          description: "DELETE /rest/v2/onboarding/{onboardingid}. Pass resource_id using onboardingID from list, or pass onboarding_id in params.",
        },
      },
      executeActions: {
        stats: {
          method: "GET",
          path: `${CHAOS}/v3/onboarding-stats`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: passthrough,
          actionDescription: descGetOnboardingStats,
          bodySchema: { description: descGetOnboardingStats, fields: [] },
        },
        confirm_discovery: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-discovery/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-discovery/{onboardingid}. No body. Pass resource_id using onboardingID from list, or pass onboarding_id in params.",
          bodySchema: { description: "No body. Pass resource_id using onboardingID from list, or pass onboarding_id in params.", fields: [] },
        },
        onboard_services: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-onboard-services/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { onboarding_id: "onboardingid" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const ids = b.externalServiceIds ?? b.external_service_ids;
            if (!Array.isArray(ids) || ids.length === 0) {
              throw new Error("externalServiceIds is required. Pass the discovered service ids. external_service_ids is accepted. CHAOS_RT_SERVICES_ENABLED must be on or this route returns 403.");
            }
            return { externalServiceIds: ids };
          },
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-onboard-services/{onboardingid}. Body is { externalServiceIds }. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: {
            description: "Selected discovered services. Requires CHAOS_RT_SERVICES_ENABLED.",
            fields: [
              { name: "externalServiceIds", type: "array", required: true, description: "Discovered service ids. external_service_ids is accepted." },
            ],
          },
        },
        confirm_service_onboarding: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-service-onboarding/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-service-onboarding/{onboardingid}. No body. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: { description: "No body. Requires CHAOS_RT_SERVICES_ENABLED.", fields: [] },
        },
        trigger_risk_scan: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-trigger-risk-scan/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-trigger-risk-scan/{onboardingid}. Starts the session's service risk scan and stores scanIdentity on the session. This is not chaos_risk_scan create. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: { description: "No body. Requires CHAOS_RT_SERVICES_ENABLED.", fields: [] },
        },
        risk_scan: {
          method: "GET",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}/risk-scan`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { onboarding_id: "onboardingid" },
          responseExtractor: passthrough,
          actionDescription: "GET /rest/v2/onboarding/{onboardingid}/risk-scan. Reads the scan started by trigger_risk_scan. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: { description: "No body. Requires CHAOS_RT_SERVICES_ENABLED.", fields: [] },
        },
        confirm_risk_scan: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-risk-scan/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-risk-scan/{onboardingid}. No body. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: { description: "No body. Requires CHAOS_RT_SERVICES_ENABLED.", fields: [] },
        },
        list_services: {
          method: "GET",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}/services`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { onboarding_id: "onboardingid" },
          queryParams: { page: "page", limit: "limit", search: "search" },
          responseExtractor: passthrough,
          actionDescription: "GET /rest/v2/onboarding/{onboardingid}/services. Returns services and probes, not a data array. Requires CHAOS_RT_SERVICES_ENABLED or the route returns 403.",
          bodySchema: { description: "No body. Requires CHAOS_RT_SERVICES_ENABLED.", fields: [] },
        },
        confirm_network_map: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-networkmap/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { onboarding_id: "onboardingid" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const mode = b.mode;
            if (mode !== "Manual" && mode !== "Automatic") {
              throw new Error("mode is required. Manual or Automatic.");
            }
            return { mode };
          },
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-networkmap/{onboardingid}. Body is { mode: Manual | Automatic }.",
          bodySchema: {
            description: "Network map confirmation.",
            fields: [{ name: "mode", type: "string", required: true, description: "Manual or Automatic." }],
          },
        },
        confirm_experiment_creation: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-experiment-creation/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { onboarding_id: "onboardingid" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const mode = b.mode;
            if (mode !== "Basic" && mode !== "Intermediate" && mode !== "Advanced") {
              throw new Error("mode is required. Basic, Intermediate, or Advanced.");
            }
            return { mode };
          },
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-experiment-creation/{onboardingid}. Body is { mode: Basic | Intermediate | Advanced }.",
          bodySchema: {
            description: "Experiment creation confirmation.",
            fields: [{ name: "mode", type: "string", required: true, description: "Basic, Intermediate, or Advanced." }],
          },
        },
        confirm_experiment_run: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding-confirm-experiment-run/{onboardingid}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding-confirm-experiment-run/{onboardingid}. No body.",
          bodySchema: { description: "No body.", fields: [] },
        },
        skip: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}/skip`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding/{onboardingid}/skip. Marks unfinished steps skipped.",
          bodySchema: { description: "No body.", fields: [] },
        },
        stop: {
          method: "POST",
          path: `${CHAOS}/rest/v2/onboarding/{onboardingid}/stop`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { onboarding_id: "onboardingid" },
          skipScopeBodyInjection: true,
          responseExtractor: passthrough,
          actionDescription: "POST /rest/v2/onboarding/{onboardingid}/stop. Stops experiment runs started by this session.",
          bodySchema: { description: "No body.", fields: [] },
        },
      },
    },

    {
      resourceType: "chaos_pipeline_onboarding",
      displayName: "Chaos Pipeline Onboarding",
      description: descChaosPipelineOnboarding,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["pipeline_identity"],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/rest/pipeline-onboarding`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          responseExtractor: chaosPipelineOnboardingListExtract,
          description: "GET /rest/pipeline-onboarding. Rows are pipelineOnboardings. pipelineIdentity is the id for get, delete, and can_onboard.",
        },
        create: {
          method: "POST",
          path: `${CHAOS}/rest/pipeline-onboarding`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            if (isBlank(b.pipelineIdentity)) b.pipelineIdentity = b.pipeline_identity ?? input.pipeline_id;
            explainMissing(b, { pipelineIdentity: "pipeline identifier. pipeline_identity is accepted. Call can_onboard first." });
            const discovery = b.discoveryAdvanceConfiguration ?? b.discovery_advance_configuration;
            const chaosConfig = b.chaosAdvanceConfiguration ?? b.chaos_advance_configuration;
            return {
              pipelineIdentity: b.pipelineIdentity,
              ...(b.isAIEnabled != null || b.is_ai_enabled != null ? { isAIEnabled: parseBool(b.isAIEnabled ?? b.is_ai_enabled) } : {}),
              ...(discovery ? { discoveryAdvanceConfiguration: discovery } : {}),
              ...(chaosConfig ? { chaosAdvanceConfiguration: chaosConfig } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descChaosPipelineOnboarding,
          bodySchema: {
            description: descChaosPipelineOnboarding,
            fields: [
              { name: "pipelineIdentity", type: "string", required: true, description: "Pipeline identifier. pipeline_identity is accepted." },
              { name: "isAIEnabled", type: "boolean", required: false, description: "When true, AI is enabled. is_ai_enabled is accepted." },
              { name: "discoveryAdvanceConfiguration", type: "object", required: false, description: "Discovery advanced settings. Use camelCase keys." },
              { name: "chaosAdvanceConfiguration", type: "object", required: false, description: "Chaos infrastructure advanced settings. Use camelCase keys." },
            ],
          },
        },
        get: {
          method: "GET",
          path: `${CHAOS}/rest/pipeline-onboarding/{identity}/status`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { pipeline_identity: "identity" },
          responseExtractor: passthrough,
          description: "GET /rest/pipeline-onboarding/{identity}/status. Pass resource_id using pipelineIdentity from list, or pass pipeline_identity in params.",
        },
        delete: {
          method: "DELETE",
          path: `${CHAOS}/rest/pipeline-onboarding/{identity}`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { pipeline_identity: "identity" },
          responseExtractor: passthrough,
          description: "DELETE /rest/pipeline-onboarding/{identity}. Pass resource_id using pipelineIdentity from list, or pass pipeline_identity in params.",
        },
      },
      executeActions: {
        can_onboard: {
          method: "GET",
          path: `${CHAOS}/rest/pipeline-onboarding/{identity}/can-onboard-chaos`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { pipeline_identity: "identity" },
          responseExtractor: passthrough,
          actionDescription: "GET /rest/pipeline-onboarding/{identity}/can-onboard-chaos. Pass resource_id using pipelineIdentity from list, or pass pipeline_identity in params. check is true when the pipeline can be onboarded.",
          bodySchema: { description: "No body. Pass resource_id using pipelineIdentity from list, or pass pipeline_identity in params.", fields: [] },
        },
      },
    },

    // ── Chaos Dashboards (chaos-manager v3) ─────────────────────────
    {
      resourceType: "chaos_dashboard",
      displayName: "Chaos Dashboard",
      description: descChaosDashboard,
      toolset: "chaos",
      scope: "project",
      scopeParams: CHAOS_SCOPE,
      identifierFields: ["identity"],
      compactItem: compactDashboard,
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/chaos-dashboards",
      searchAliases: ["chaos dashboard", "resilience dashboard", "experiment dashboard"],
      listFilterFields: [
        { name: "search", description: descDashboardSearch },
        { name: "tags", description: descDashboardTags },
        {
          name: "category",
          description: descDashboardCategory,
          enum: ["Experiment Activity", "Experiment Outcomes & Scores", "Authoring and People", "Coverage & Gap Analysis"],
        },
        { name: "favourite", description: descDashboardFavourite, type: "boolean" },
        { name: "sort_field", description: descDashboardSortField, enum: DASHBOARD_SORT_FIELDS },
        { name: "sort_ascending", description: descMetadataSortAscending, type: "boolean" },
      ],
      operations: {
        list: {
          method: "GET",
          path: `${CHAOS}/v3/dashboards`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            limit: "limit",
            search: "search",
            sort_field: "sortField",
            sort_ascending: "sortAscending",
            tags: "tags",
            category: "category",
            favourite: "favourite",
          },
          defaultQueryParams: { page: "0", limit: "15" },
          responseExtractor: chaosDashboardListExtract,
          description: descListDashboards,
        },
        get: {
          method: "GET",
          path: `${CHAOS}/v3/dashboards/{identity}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { identity: "identity" },
          responseExtractor: passthrough,
          description: descGetDashboard,
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/dashboards/{identity}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          pathParams: { identity: "identity" },
          bodyBuilder: (input) => {
            const b = coerceBody(input);
            const tags = b.tags;
            // The API always $sets tags, so an omitted list clears them.
            if (tags === undefined) {
              throw new Error(
                "tags is required. Update replaces the tag list, including when you only change is_favourite. Get the dashboard and pass its current tags back.",
              );
            }
            const rawFavourite = b.is_favourite ?? b.isFavourite;
            return {
              tags: Array.isArray(tags)
                ? tags
                : String(tags).split(",").map((tag: string) => tag.trim()).filter(Boolean),
              ...(rawFavourite !== undefined ? { isFavourite: parseBool(rawFavourite) } : {}),
            };
          },
          responseExtractor: passthrough,
          description: descUpdateDashboard,
          bodySchema: {
            description: descBodyDashboardUpdate,
            fields: [
              { name: "tags", type: "array", required: true, itemType: "string", description: descDashboardTagsBody },
              { name: "is_favourite", type: "boolean", required: false, description: descDashboardIsFavourite },
            ],
          },
        },
      },
    },

    // ── Chaos Image Registry (chaos-manager v3, scope singleton) ────
    {
      resourceType: "chaos_image_registry",
      displayName: "Chaos Image Registry",
      description: descChaosImageRegistry,
      toolset: "chaos",
      scope: "project",
      supportedScopes: ["account", "org", "project"],
      scopeParams: CHAOS_SCOPE,
      identifierFields: [],
      deepLinkTemplate: "/ng/account/{accountId}/module/chaos/orgs/{orgIdentifier}/projects/{projectIdentifier}/settings/chaos/image-registry",
      searchAliases: ["image registry", "chaos image registry", "custom registry"],
      relatedResources: [
        {
          resourceType: "chaos_k8s_infrastructure",
          relationship: "scoped_by",
          description: "Pass that infrastructure's infra_id to read or write the infra-level registry. Omit infra_id for the account, org, or project singleton. Use resource_scope to choose account or org.",
        },
      ],
      operations: {
        get: {
          method: "GET",
          path: `${CHAOS}/v3/image-registries`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { infra_id: "infraID" },
          paramsSchema: imageRegistryInfraParams,
          responseExtractor: passthrough,
          description: descGetImageRegistry,
        },
        create: {
          method: "POST",
          path: `${CHAOS}/v3/image-registries`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { infra_id: "infraID" },
          paramsSchema: imageRegistryInfraParams,
          bodyBuilder: (input) => buildImageRegistryBody(input),
          responseExtractor: passthrough,
          description: descCreateImageRegistry,
          bodySchema: imageRegistryBodySchema,
        },
        update: {
          method: "PUT",
          path: `${CHAOS}/v3/image-registries`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          skipScopeBodyInjection: true,
          queryParams: { infra_id: "infraID" },
          paramsSchema: imageRegistryInfraParams,
          bodyBuilder: (input) => buildImageRegistryBody(input, "update"),
          responseExtractor: passthrough,
          description: descUpdateImageRegistry,
          bodySchema: imageRegistryUpdateSchema,
        },
      },
      executeActions: {
        resolve: {
          method: "GET",
          path: `${CHAOS}/v3/image-registries/resolve`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { infra_id: "infraID" },
          responseExtractor: passthrough,
          actionDescription: descResolveImageRegistry,
          bodySchema: { description: descBodyNoBody, fields: [] },
          paramsSchema: imageRegistryInfraParams,
        },
      },
    },
  ],
};
