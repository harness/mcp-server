// ── Toolset ──────────────────────────────────────────────────────────

export const descToolsetChaos = `Harness Resilience Testing (Formerly known as Chaos Engineering) — controlled failure injection against Kubernetes/Linux workloads to measure and improve resilience.
IMPORTANT: If user refers to Chaos or Resilience Testing both are same, but use Resilience Testing in your responses for all kind of Chaos related questions & tools usage.

PRIMITIVES (the building blocks of every experiment):
- Fault — a single failure injection step (e.g. pod-delete, gcp-vm-kill, disk-fill, network-loss). Built-in or custom; lives in a chaos hub. Resource: chaos_fault.
- Action — a non-failure step used for setup/teardown (delay, customScript, container exec). Resource: chaos_action.
- Probe — a continuous health check that runs alongside the experiment (httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, apmProbe, etc.). Probe verdicts produce the resiliency score. Resource: chaos_probe. For connector-backed APM probes: pick a connector, then chaos_probe execute recommend_apm or list_apm_queries, then create_apm.
- Experiment — a manifest combining one or more faults + actions + probes, plus runtime variables. Resource: chaos_experiment. Supports run/stop. The same primitives have template forms (chaos_fault_template, chaos_action_template, chaos_probe_template, chaos_experiment_template) that live in chaos hubs (chaos_hub) and are instantiated via the create_from_template execute action.

INFRASTRUCTURE LAYER (where experiments execute):
- chaos_k8s_infrastructure — a chaos agent installed inside a Kubernetes cluster, scoped to one Harness environment. An experiment can only run when status=ACTIVE and isChaosEnabled=true.
- chaos_infrastructure — Linux/machine equivalent.
- chaos_environment — the Harness env scoping the infra.
- chaos_image_registry — one image registry per scope (account, org, project, or a single infra via infra_id). Use resolve to see which parent scope actually applies.

DASHBOARDS:
- chaos_dashboard — out-of-the-box project dashboards. List/get, and update tags or the favourite flag.

METADATA AND CRON:
- chaos_experiment, chaos_probe, chaos_fault, chaos_action, and chaos_hub each have a list_metadata execute action (POST /v3/<resource>/list-metadata) that returns only identity, name, description, and tags. For experiments that identity is the slug, not the experiment UUID.
- chaos_experiment.update_cron (POST /v3/experiments/update-cron) enables, disables, or changes the cron expression for up to 20 experiments. Pass experiment UUIDs from chaos_experiment list or get (experimentID). A list_metadata identity does not match.

SERVICE DISCOVERY (SD) — END-TO-END JOURNEY:
1. Customer installs an SD agent in a Kubernetes cluster (one agent per chaos_k8s_infrastructure).
2. SD agent uses eBPF to discover namespaces, services, workloads, and inter-service connections. Inspect via discovered_namespace, discovered_service.
3. Customer (or rules) selects a subset of services into an SD network map. Inspect via discovered_network_map (raw, per-agent inventory).
4. The SD network map is promoted into a chaos_application_map, scoped to one (environment, infrastructure) pair.
5. Experiments bound to that application map automatically tag themselves with workload=<name> AND service=<name> for each workload/service in the manifest — enabling blast-radius reporting and the workload=/service= filters (see system tags below).

SYSTEM TAGS auto-emitted by the backend on chaos_experiment create/update — use these as the primary filter for "find experiments that target X":
- fault=<faultName>       (ALWAYS attached, one per fault step) — tags=fault=pod-delete; tags=fault=gcp matches all gcp-* faults (substring).
- probe=<probeID>         (ALWAYS attached, one per probe reference) — tags=probe=<probeID>.
- workload=<workloadName> (ONLY when bound to chaos_application_map) — from manifest Targets.Selectors.Workloads. tags=workload=payments-api.
- service=<serviceName>   (ONLY when bound to chaos_application_map) — from the manifest's resolved service mapping. tags=service=payments-api.
Filter is AND substring match across the experiment's tag array. Combine: tags=fault=pod-delete,workload=payments-api.
Note: "workload" = Kubernetes Deployment/StatefulSet/DaemonSet (NOT a Pod). Chaos faults always target workloads; pods are ephemeral.

COMMON GOTCHAS:
- chaos_experiment list is GET /v3/experiments. Filter infrastructure with infra_ids and environment_id independently. There is no target_network_map_ids filter. Use tags=workload= or tags=service= for an application map.
- chaos_experiment list does not accept infra_name or infra_active. status, experiment_type, and is_cron_enabled are real v3 filters.
- chaos_application_map get treats environment_id + infra_id as de facto required: the backend's Mongo lookup is keyed on {identity, infra_id, environment_ref}, so missing either returns HTTP 500 with "mongo: no documents in result" (no validation error).
- discovered_namespace, discovered_service, and discovered_network_map require agent_identity AND environment_id from a discovered_agent list row (identity and environmentIdentifier). Use that row's identity; do not assume a chaos_k8s_infrastructure identity is an agent id.
- Chaos REST API uses organizationIdentifier (not orgIdentifier) — the registry handles this via scopeParams override; agents shouldn't notice.

REASONING PLAYBOOK — answering "list experiments for <high-level X>" (e.g. "Harness Payment Bank", "the payments service"):
X is rarely a chaos_experiment field directly. It's almost always a Harness project, a K8s service name, a workload name, or an application-map name. Resolve it before listing:

  Step 1. Identify scope. If the user names a project/org → set project_id/org_id. If they name an environment ("prod") → list chaos_environment with search_term=<env keyword>, then pass environment_id. If they name a cluster → list chaos_k8s_infrastructure and pass its id as infra_ids. The two filters are independent.

  Step 2. Resolve X to concrete tag values. Two sub-paths:
    (2a) Fast path — try tag-substring directly: chaos_experiment list with tags=workload=<keyword> (e.g. tags=workload=payment). The backend's substring match is forgiving. If the result count looks right, you're done.
    (2b) Discovery path — when X is fuzzy or you need to enumerate workloads first:
      (i)   chaos_application_map list filtered by env+infra → pick the map(s) matching X by name.
      (ii)  chaos_application_map get on each candidate → response.services[].name gives service names; response.<resources>[].name gives workload names; response.identity is the app-map ID.
      (iii) chaos_experiment list with tags=service=<name> or tags=workload=<name>. GET /v3/experiments has no application-map id filter.

  Step 3. If the customer wants raw inventory (not chaos-augmented), list discovered_agent first. Pass that row's identity as agent_identity and its environmentIdentifier as environment_id to discovered_network_map, then discovered_service. Use that identity; do not assume a chaos_k8s_infrastructure identity is an agent id.

  Step 4. Pass infra_ids and environment_id as separate filters. Do not pass infra_name or infra_active.

Common compound queries:
  - "experiments touching payments in prod"     → environment_id plus tags=workload=payment
  - "experiments running today on app map M"    → tags=workload=<name from the map>, start_time and end_time as unix millis
  - "my experiments, no automation noise"       → my_experiments=true, exclude_automation=true
  - "every pod-delete experiment account-wide"  → tags=fault=pod-delete (no env/infra needed)
  - "experiments using HTTP probe X"            → tags=probe=X`;

// ── Resource Descriptions ────────────────────────────────────────────

export const descChaosExperiment = `Chaos experiment definition — a saved, manifest-backed test that injects one or more faults against selected workloads.
Supports list, get, create, update, delete, and execute actions: run, stop, list_metadata, update_cron. List, get, create, update, delete, run, and stop all call /v3/experiments. Create requires name, identity (slug), manifest, infra_type, and infra_id. Update is PUT /v3/experiments/{identity} and replaces the stored experiment, so copy manifest and infra from get. Use chaos_experiment_variable list to discover required runtime inputs before running. Use list_metadata when you only need identity, name, description, and tags. list_metadata returns the identity slug. update_cron looks up experiment_id, so pass the UUID from list or get (experimentId), not that slug. A UUID passed as experiment_id sets is_identity to false.

System tags (auto-emitted by the backend on create/update — use these as the primary filter for "experiments that target X"):
- fault=<faultName> — ALWAYS attached, one per fault step in the manifest (e.g. fault=pod-delete, fault=gcp-vm-kill). Use tags=fault=<name> to find every experiment that runs a given fault. Substring matches, so tags=fault=gcp matches all gcp-* faults.
- probe=<probeID> — ALWAYS attached, one per probe reference in the manifest. Use tags=probe=<probeID> to find every experiment using a specific health-check probe.
- workload=<workloadName> — attached ONLY when the experiment is bound to a chaos_application_map (targetNetworkMapID is set on the experiment). Sourced from manifest Targets.Selectors.Workloads[].Names (V1) or TARGET_WORKLOAD_NAMES env (V2 enterprise faults). Use tags=workload=<name> to find every experiment that targets a specific Kubernetes workload (Deployment/StatefulSet/DaemonSet — NOT a Pod).
- service=<serviceName> — attached ALONGSIDE workload= ONLY when bound to a chaos_application_map. Sourced from the manifest's resolved service mapping. Use tags=service=<name> to find experiments targeting a specific Kubernetes Service (label-selector → pods).

Filter semantics: the tags filter is an AND substring match across the experiment's tag array. Pass multiple tags via comma-separated value (e.g. tags=fault=pod-delete,workload=payments-api).

TWO WAYS to find experiments targeting a workload/service X:
  (a) Tag filter — list with tags=workload=X (or tags=service=X). Works without knowing which app map X belongs to. Substring, so tags=workload=payment matches all payment-* workloads.
  (b) Resolve the map first with chaos_application_map get, then list experiments with tags=workload=<name> or tags=service=<name> from that map. GET /v3/experiments has no application-map id filter.
Approach (a) matches any tagged workload. (b) limits the tags to names on one map.

See descToolsetChaos REASONING PLAYBOOK for the full multi-step flow when the user query is high-level (e.g. "experiments for the Harness Payment Bank app").`;

export const descChaosExperimentRun = `Experiment run timeline — full snapshot of an ongoing or completed chaos experiment run.
Returns the execution pipeline with individual nodes (faults, probes, actions), each with status, timing, and chaos data.
Also returns experiment metadata, infra details, calculated resiliency score, manifest version, and run sequence.
This is a read-only endpoint — it does NOT start a run. To trigger a run, use chaos_experiment execute action: run.
Do not call get until you have both required values. Required: experiment_id (the experiment UUID, not the identity slug) and one of run_id or notify_id. If experiment_id is missing or you only have a slug, harness_list resource_type=chaos_experiment with search=<slug>. If run_id and notify_id are both missing, harness_get resource_type=chaos_experiment on that UUID and read experimentRunID or notifyID from its recent runs. Pass the run id in params.
Supports get.`;

export const descChaosProbe = `Chaos resilience probe — declarative health checker that monitors application health before, during, and after a fault and determines the fault outcome.
Types: HTTP, CMD, Prometheus, K8s, SLO, Datadog, Dynatrace, Container, APM. Infra: Kubernetes, Linux, Windows.
Must be disabled before deleting; default (system) probes cannot be deleted or disabled.
Supports list, get, create, delete, and execute actions: enable, verify, get_manifest, list_metadata, recommend_apm, list_apm_queries, create_apm, recommend_apm_comparator. Use list_metadata when you only need identity, name, description, and tags. Probe list_metadata search matches name, not probe_id; filter by id with identifiers.
For APM/connector probes, do not invent PromQL: ask the user to pick a connector, then recommend_apm (or list_apm_queries / a user-supplied query) and create_apm. Use recommend_apm_comparator to calculate a threshold for an existing APM probe without changing it.
Note: the v2 list caps page size at 50; values above 50 are silently clipped. list_metadata uses the v3 cap of 100.`;

export const descChaosExperimentTemplate = `Reusable, versioned chaos experiment template stored in a ChaosHub (Git-backed repository).
Templates are pre-configured experiment blueprints that standardize chaos practices across teams — they support version control, revision history, typed input variables, and rendered YAML.
Scopes: templates can be account-level (shared across all orgs/projects), org-level, or project-level.
Use harness_list with resource_type=chaos_hub to discover available hubs and their identities before filtering templates by hub_identity.
Do not call get or create_from_template until you have the template identity and hubIdentity. If hubIdentity is missing, harness_list resource_type=chaos_hub and use the row's identity. If the template identity is missing, harness_list resource_type=chaos_experiment_template (optional filter hub_identity). List itself has no required filter.
Workflow: list templates → get_variables to discover required inputs → create_from_template to launch an experiment.
Supports list, get, create, update, delete, plus execute actions: list_revisions, get_variables, get_yaml, compare_revisions, and create_from_template.
Create and update take hub_identity (which chaos hub owns the template) and manifest (the template body). Get the template first before update and send the full manifest back — update replaces it.`;

export const descChaosExperimentVariable = `Variables for a chaos experiment. List variables to discover required runtime inputs before running an experiment.`;

export const descChaosInfrastructure = `Linux or Windows machine infrastructure registered for chaos experiments and load testing. For Kubernetes infrastructure, use chaos_k8s_infrastructure.
Supports list, get, create, update, and delete. infra_type defaults to Linux on every call; pass Windows when the machine is Windows. List only returns Active infras unless status=All.
Create requires name and environment_id. Optional on create: description, tags, version, load_enabled, k8s_infra_reference. Update requires name and infra_id, and should also send description, tags, load_enabled, and k8s_infra_reference. version is create only. load_enabled is a bool: true or the string "true" enables load testing, and the string "false" is false. Omit it on update and the API stores false. Get the infra first and send the current values back.`;

export const descChaosService = `Chaos Service (Service Management) — a logical service onboarded into Harness Chaos Engineering with an associated Service Discovery agent and probe associations. Runtime services also carry an environment and infrastructure. A CodeRepository service is onboarded from a custom_service and does not require resilience-test infrastructure. Distinct from harness_service (CD service) and from chaos_loadtest. Supports list, get, create, update, and delete.`;

export const descChaosServiceEnvironmentIds = `Filter by one or more environment identifiers. Comma-separated string for multiple values (e.g. "prodEnv,stagingEnv"). Matches the chaos service's environmentId exactly.`;
export const descChaosServiceInfrastructureIds = `Filter by one or more chaos infrastructure identifiers, each in "<environment_id>/<infrastructure_id>" form. Comma-separated string for multiple values (e.g. "env1/infra1,env2/infra2"). IMPORTANT: the 'infrastructureId' field returned by chaos_service list/get is the BARE infra ID only (the environment prefix is stripped server-side before it is returned) — do NOT pass that value alone. Build the filter value by combining that same response's 'environmentId' + "/" + 'infrastructureId'.`;
export const descChaosServiceTags = `Filter by tags. Comma-separated string; matches services that carry ALL of the listed tags.`;
export const descChaosServiceIncludeAllScope = `When true, include chaos services from all descendant scopes (org + all projects when scoped at org, or account + all orgs/projects when scoped at account). Defaults to false (strict scope match).`;
export const descChaosServiceProbeIds = `Filter by one or more probe identities associated with the chaos service. Comma-separated string for multiple values.`;
export const descChaosServiceOnboardingIdFilter = `Filter by the onboarding batch identifier the chaos service was created under (set during bulk/discovery onboarding).`;
export const descChaosServiceIdentity = `Chaos service identity (slug). Use the 'identity' field returned by chaos_service list.`;
export const descChaosServiceSearch = `Search chaos services by name or identity (case-insensitive regex).`;

export const descListChaosServices = `List chaos services in the given account/org/project scope. Supports pagination (page, limit; default limit 15, max 100), search, sort (sortField: name|lastUpdated|experimentName|lastExecuted with sortAscending), tag filter, and filters by environmentIds / infrastructureIds. Set include_all_scope=true to include descendant scopes.`;
export const descGetChaosService = `Get a single chaos service by its identity slug within the given account/org/project scope.`;
export const descDeleteChaosService = `Delete a chaos service by its identity slug within the given account/org/project scope. Soft-deletes the service record and purges its probe mapping associations in a single transaction. Destructive and not reversible via API. Returns { success, correlationID } on 200; does not return the deleted resource.`;
export const descListChaosServiceExperimentRuns = `List the experiment runs in which this chaos service was executed (service→run linkage resolved via execution nodes). Supports pagination (page, limit), search, sort (sortField: name|lastUpdated with sortAscending), and filters by infra_ids / statuses / step_types. Set include_all_scope=true to include descendant scopes.`;
export const descListChaosServiceLoadTests = `List the load tests whose serviceReferences include this chaos service. Supports pagination (page, limit), search, sort, and filters by tool_type / environment_ids / infra_ids / tags. Set include_all_scope=true to include descendant scopes.`;
export const descCreateChaosService = `Onboard (create) a chaos service. This is a GUIDED, ORDERED workflow — do NOT skip ahead or invent identifiers; each step depends on the selection made in the previous one. Do NOT advance to the next step until the current step's selection is made, and NEVER call harness_create(chaos_service) until every step below is resolved and the user has confirmed.

STEP 1 — Select a Discovery Agent (REQUIRED FIRST; gate: do not continue without a chosen agent).
  Call harness_list(resource_type='discovered_agent', org_id, project_id). Show each agent's name, identity, serviceCount, and installationType. Ask the user to pick one.
  From the chosen agent capture: agent_id = agent.identity; environment_id = agent.environmentIdentifier. For SD Kubernetes agents set infrastructure_id = agent.identity (BARE, not env-prefixed) and infrastructure_type = "KubernetesV2".

STEP 2 — Select the Service to onboard (REQUIRED, only after STEP 1; gate: do not continue without a chosen service).
  2a. (Optional namespace narrowing) harness_list(resource_type='discovered_namespace', agent_identity=<agent.identity>, environment_id=<environment_id>, all=true). Ask the user to pick a namespace, or skip to list all services.
  2b. harness_list(resource_type='discovered_service', agent_identity=<agent.identity>, environment_id=<environment_id>, compact=false[, namespace=<picked namespace>]). For each service show: name; namespace = spec.kubernetes.namespace; IP = spec.kubernetes.service.clusterIP (fallback spec.ip[0]); port = spec.kubernetes.service.ports[0].port (fallback spec.port[0]). Ask the user to pick a service.
  Capture external_service_id = <selected discovered service>.id.

STEP 3 — Configure Metadata (REQUIRED, only after STEP 2).
  Ask the user for name (REQUIRED), description (optional), and tags (optional). Derive identity as a slug of name unless the user supplies one. identity must be unique in scope — create fails on a duplicate identity or a duplicate external_service_id.

STEP 4 — Associate Probes (REQUIRED DECISION, only after STEP 3).
  Explicitly ask the user: attach one or more health-check probes now, or create the service with no probes? Do not assume.
  - If none: probes = [].
  - If attaching: harness_list(resource_type='chaos_probe', infra_type='KubernetesV2'[, entity_type='httpProbe'|'cmdProbe'|'datadogProbe'|... to filter by probe type]). For EACH probe the user selects, read its inputs[] array (from the list item, or harness_get chaos_probe). For every input, prompt the user for a value — MANDATORY when required=true — and REPLACE the placeholder value "<+input>" with the user's value while keeping the rest of the input object (name, path, category, type, reference, ...) unchanged. Build probes = [{ probeId: <probe.identity>, inputs: [<full input objects with the user's values>] }, ...].

STEP 5 — Create. Only now call harness_create(resource_type='chaos_service', org_id, project_id, body={ identity, name, description?, tags?, external_service_id, agent_id, environment_id, infrastructure_id, infrastructure_type, probes }). The server re-resolves serviceType and namespace from external_service_id and stores infrastructureId as "<environment_id>/<infrastructure_id>". Returns the full ChaosServiceResponse on 200.

CODE REPOSITORY — when the service being onboarded is a custom service of type CodeRepository (resource_type custom_service, agent custom-discovery-agent):
  Skip the infrastructure capture in STEP 1. Omit environment_id, infrastructure_id, and infrastructure_type; the server accepts a code-repository chaos service with no resilience-test infrastructure.
  external_service_id is the custom service's id (the id returned by custom_service create or get), not its identity slug. agent_id is custom-discovery-agent.
  Optionally join a runtime workload with linked_discovered_service: { agent_id, environment_id, external_id }. external_id must be a discovered service whose identity is namespace:kind:name with kind Deployment, DaemonSet, or StatefulSet. Do not link a Kubernetes Service (namespace:Service:name); that produces no experiment recommendation. When the user names a service, pick the Deployment, then StatefulSet, then DaemonSet of that name. Those three fields identify the workload; they are not the code-repository service's own agent. When you set the link, also send that workload's infrastructure the same way STEP 1 does for a discovered-service chaos service: environment_id = agent.environmentIdentifier, infrastructure_id = agent.identity (bare), infrastructure_type = "KubernetesV2". The chaos service agent_id stays custom-discovery-agent. If infrastructure_id is omitted, the server fills those three from the linked agent.

Never fabricate external_service_id, agent_id, or probe inputs — always source them from the discovered_agent / discovered_service / custom_service / chaos_probe responses above.`;

export const descBodyChaosServiceCreate = `Chaos service create body. Required: identity, name, external_service_id, agent_id. environment_id and infrastructure_id are required for every service type except CodeRepository — omit both (and infrastructure_type) when onboarding a code-repository custom service. Optional: description, tags, infrastructure_type, onboarding_id, probes, linked_discovered_service.`;
export const descChaosServiceName = `Human-readable name for the chaos service. Required.`;
export const descChaosServiceDescription = `Optional free-form description for the chaos service.`;
export const descChaosServiceTagsBody = `Optional tags for the chaos service. Accepts a JSON array of strings or a comma-separated string; normalised to string[] before sending.`;
export const descChaosServiceExternalServiceId = `External service ID (maps to externalServiceId). Required. For a runtime service this is the 'id' field of the chosen record from discovered_service list (STEP 2 of create). For a code repository this is the 'id' field returned by custom_service create or get. It is NOT the service name or identity slug. The server treats it as authoritative and re-resolves the service type from it.`;
export const descChaosServiceAgentId = `Service Discovery agent identity (maps to agentId). Required. Use the 'identity' field of the agent chosen from discovered_agent list (STEP 1 of create). For a code-repository custom service this is custom-discovery-agent. For an SD Kubernetes agent, its environmentIdentifier becomes environment_id and its identity is also the bare infrastructure_id.`;
export const descChaosServiceEnvironmentId = `Harness environment identifier the service lives in (maps to environmentId). Required for every service type except CodeRepository. Omit it when onboarding a code-repository custom service.`;
export const descChaosServiceInfrastructureId = `Chaos infrastructure identifier (maps to infrastructureId). Required for every service type except CodeRepository; omit it for a code-repository custom service. Pass the BARE infra id (NOT env-prefixed) — for SD-onboarded Kubernetes this equals the Discovery agent's identity. The server stores a non-empty value as "<environment_id>/<infrastructure_id>", so do not pre-prefix it yourself.`;
export const descChaosServiceLinkedDiscoveredService = `Optional runtime discovered service to join onto a CodeRepository chaos service. Object { agent_id, environment_id, external_id }. external_id is the id of a discovered workload whose identity is namespace:kind:name with kind Deployment, DaemonSet, or StatefulSet (for example hce:Deployment:frontend). Do not pass a Kubernetes Service such as hce:Service:nginx; a Service produces no experiment recommendation. When the user names a service, choose the Deployment, then StatefulSet, then DaemonSet of that name. List discovered_service with compact:false. Ignored by the server unless the onboarded custom service type is CodeRepository. When set and infrastructure_id is omitted, the server stores the discovered service's infrastructure the same way a chaos service is created for that agent: environment_id = the agent's environment, infrastructure_id = the agent's identity, infrastructure_type = KubernetesV2. The chaos service agent_id stays custom-discovery-agent. On update, pass {} to remove the link and omit environment_id, infrastructure_id, and infrastructure_type. Omit the field to leave the current link unchanged.`;
export const descChaosServiceInfrastructureType = `Infrastructure type of the underlying chaos infra. Enum: Kubernetes | KubernetesV2 | Windows | Linux | CloudFoundry | Container. Use KubernetesV2 for Service Discovery agents (the modern SD-based Kubernetes chaos infrastructure) — this is the value for services onboarded via the discovered_agent/discovered_service flow. Optional; values are the canonical PascalCase forms.`;
export const descChaosServiceOnboardingId = `Optional onboarding batch identifier — set when this service is created as part of a multi-service onboarding flow so downstream tools can correlate the batch.`;
export const descCustomService = `Custom service registered on the custom discovery agent (service-discovery /api/v2/services). A CodeRepository custom service identifies a repository module and is the external service a code-repository chaos_service is created from. Supports list, get, create, and update. The create response id is the external_service_id for chaos_service create; agent_id is custom-discovery-agent.`;
export const descListCustomServices = `List custom services in the account/org/project. Filter with type=CodeRepository to see repository services. Supports pagination (page, limit) and search by name.`;
export const descGetCustomService = `Get one custom service by its identity slug. The returned id is what chaos_service create expects as external_service_id.`;
export const descCreateCustomService = `Create a custom service on the custom discovery agent. For a code repository pass type=CodeRepository, repo_url (any git URL; the server stores host/org/repo), and module (defaults to "." for the whole repository). One service covers every branch; branch and commit belong on the scan. Other custom types pass type plus the matching spec object. identity must be unique in the project. Returns the created service; use its id as external_service_id when creating the chaos service.`;
export const descBodyCustomServiceCreate = `Custom service create body. Required: identity, name, type. For type CodeRepository, repo_url is required and module defaults to ".". For every other type, spec is required and is sent through as the service spec. Optional: description, tags.`;
export const descUpdateCustomService = `Update a custom service by its identity slug (identity is not renameable and goes on the path, not in the body). This is a FULL REPLACE of name, description, tags, type and spec: resend every value you want to keep, taking the current ones from harness_get first. For a CodeRepository service pass type=CodeRepository, repo_url and module again, otherwise the stored module is overwritten. The service id is unchanged, so existing chaos services and scans that reference it keep working.`;
export const descBodyCustomServiceUpdate = `Custom service update body. Required: name, type. For type CodeRepository, repo_url is required and module is sent again from the current record (module defaults to "." when omitted). For every other type, spec is required and replaces the stored spec. Optional: description, tags; omitting them clears them. Do not include identity.`;
export const descCustomServiceIdentity = `Custom service identity slug, unique in the project.`;
export const descCustomServiceName = `Human-readable custom service name. Required.`;
export const descCustomServiceType = `Custom service type. Use CodeRepository for a repository module. Other accepted types include LinuxVM, LinuxVMProcess, WindowsVM, WindowsVMProcess, KubernetesService, KubernetesWorkload, KubernetesNode, and the Amazon* load balancer, EC2, Lambda, and RDS types.`;
export const descCustomServiceRepoURL = `Repository URL. Required when type is CodeRepository. A full git URL is accepted; the server stores host/org/repo with no scheme.`;
export const descCustomServiceModule = `Repository module path. Used when type is CodeRepository. Defaults to "." (the whole repository) when omitted.`;
export const descCustomServiceSpec = `Service spec object for a non-CodeRepository custom type. Sent through as spec. Not used when type is CodeRepository (pass repo_url and module instead).`;
export const descCustomServiceTypeFilter = `Filter custom services by type. Comma-separated. Use CodeRepository for repository services.`;
export const descCustomServiceCategoryFilter = `Filter custom services by category. Comma-separated. CodeRepository is the category for repository services.`;

export const descChaosServiceProbes = `Optional probe associations. Array of { probeId, inputs? }. probeId is the identity of an existing chaos probe (from chaos_probe list, filter infra_type='KubernetesV2'). inputs is the probe's own inputs[] array (read it from the chaos_probe list item or harness_get chaos_probe): pass each input object back intact (name, path, category, type, reference, required, ...) but REPLACE its placeholder value "<+input>" with the user-supplied value. Values for inputs marked required=true are mandatory. Do not fabricate or drop input objects — the backend uses each input's path/category to place the value.`;

export const descChaosServiceProbesUpdate = `Required — full replacement of every probe association (desired-state reconcile; any existing probe omitted here is removed). Array of { probeId, inputs? }, same shape as create's 'probes'. To keep current probes, call harness_get first and resupply its 'probes' array unchanged; pass [] to explicitly detach all probes.`;

export const descUpdateChaosService = `Update an existing chaos service, identified by the path 'identity' (identity is not renameable — do not put it in the body). This is a FULL REPLACE of the mutable fields (name, description, tags, external_service_id, agent_id, environment_id, infrastructure_id), not a partial patch: description and tags are overwritten with exactly what you send, including being cleared to empty if you omit them — there is no "leave unchanged" behavior for these two fields. To preserve the current description/tags, fetch the service first (harness_get) and re-supply its current values. Probes is a REQUIRED desired-state array: it is reconciled atomically with the field update, and any probe present on the service but not in the array is removed. To keep the current probes, harness_get first and resupply the 'probes' array unchanged; pass [] to intentionally detach every probe. For a CodeRepository service with no mapped discovered service, omit environment_id and infrastructure_id. To attach a runtime discovered service for experiment recommendation, pass linked_discovered_service { agent_id, environment_id, external_id } from a discovered_service the user picked; environment_id is that agent's environment and must not be empty. Also send that service's infrastructure the same way a chaos service is created for it: environment_id = agent.environmentIdentifier, infrastructure_id = agent.identity (bare), infrastructure_type = KubernetesV2. The chaos service agent_id stays custom-discovery-agent. Ask the user for the discovered service and probes before this update. To remove an existing link, pass linked_discovered_service as {} and omit environment_id, infrastructure_id, and infrastructure_type. Omitting the field leaves the current link unchanged. Returns the full ChaosServiceResponse on 200.`;
export const descBodyChaosServiceUpdate = `Chaos service update body. Required: name, external_service_id, agent_id, and probes (a full desired-state array — see below). environment_id and infrastructure_id are required for every service type except CodeRepository. Omit both when updating a code-repository service that has no mapped discovered service. When linked_discovered_service names a discovered workload (agent_id, environment_id, external_id), also send environment_id, infrastructure_id, and infrastructure_type for that discovered service (Kubernetes discovery agent: environment = agent environment, infrastructure_id = agent identity, infrastructure_type = KubernetesV2). Optional: description, tags, infrastructure_type, linked_discovered_service. Omitting description or tags CLEARS them server-side (full replace, no partial patch); re-supply the current value from a prior harness_get if you want it preserved. probes is required precisely because it is a full replace: supply the complete desired set (harness_get first to keep existing ones), or [] to detach all probes. linked_discovered_service attaches a runtime discovered service to a CodeRepository chaos service. Pass {} to remove that link and omit environment_id, infrastructure_id, and infrastructure_type; omit the field to leave it unchanged. Do NOT include 'identity' — pass it at the top level so it goes on the URL.`;

export const descChaosLoadtest = `Load test (Resilience Testing) instance. Supports list, get, create, delete; run/stop via execute actions. To create a script from a HAR recording, use the convert_har action.
Locust is supported on Linux VM and Kubernetes (script + image modes). K6 is genuinely Kubernetes-only at the backend. JMeter is restricted to Kubernetes by MCP for parity with the Harness UI (the backend itself does not enforce this for JMeter) — Linux VM supports Locust only; MCP rejects K6/JMeter with a Linux target_type at create time. JMeter accepts script/script_image scalars like Locust/K6 (plus properties/env_vars/thresholds/worker_count); 'tool_config' remains available as an advanced escape hatch (e.g. .zip bundles).
Execution infrastructure has three options: (1) Harness-managed Kubernetes (managed_infra=true, target_type='kubernetes' — no environment_id, infra_id, or service_references; Harness provisions a namespace per project), (2) Customer Kubernetes (chaos_enabled_infrastructure + chaos_service), or (3) Linux VM (chaos_infrastructure + chaos_service). When picking a customer Kubernetes infra, set target_type='kubernetes' explicitly; it is not derived from the infra you chose.

Response / read schema (what list/get returns — agents NEVER need to construct these on create; MCP builds them automatically):
- managedInfra: boolean (true when Harness provisions Kubernetes infrastructure per run)
- toolConfig.<tool> (canonical, per loadTestManager LocustSpec / K6Spec / JMeterSpec):
    mode: "script" | "image"
    script: { content? (base64), image?, entrypoint?, loadArgs?, imagePullSecret? }
    tunables: { targetUrl?, targetUsers?, spawnRate? (Locust), rampUpTimeSec? (Locust), durationSeconds? (Locust/K6), workerCount?, hostUrl? (K6), iterations? (K6), rpsLimit? (K6) }
    envVars?: [{key, value, secret?}] (K6/JMeter)
    variables?: template.VariableList (currently always empty; custom variables are a deferred feature)
    properties?: [{key, value, sendToEngines?}] (JMeter)
    thresholds?: [{metric, stat?, operator, value, abortOnFail?}] (JMeter)
- yaml: base64-encoded LoadTest manifest. Decoded shape:
    kind: LoadTest
    apiVersion: v1alpha1
    metadata:
      name: <name>
      description?: <string>
      tags?: [<string>]
      serviceReferences?: [<chaosService identity>]   # omitted for managedInfra
    spec:
      identity: <slug>
      toolType: Locust | K6 | JMeter
      infraType: kubernetes | linux           # derived from targetType
      targetType: kubernetes | machine-chaos-linux | linux-chaos
      cleanupPolicy: delete | retain
      managedInfra: true                      # present when managed_infra=true
      infraId: <id>                           # omitted when managed_infra=true
      envId: <id>                             # omitted when managed_infra=true
      toolConfig: { <tool>: { mode, script, tunables, ... } }
- Derived convenience scalars (read-side projection of toolConfig.<tool> by MCP, matching the create-side scalars):
    target_url, users, duration_sec, ramp_up_sec, worker_count, spawn_rate, host_url, iterations, rps_limit,
    script_image, script_entrypoint, load_args, image_pull_secret.`;

export const descChaosK8sInfrastructure = `Kubernetes chaos infrastructure (chaos server) available for running experiments.
Do not list until you have environment_id. If it is missing, harness_list resource_type=chaos_environment and use the row's identifier. Do not get until you also have identity and environmentID from a chaos_k8s_infrastructure list row.
Get passes the row's identity as resource_id. That is the path value for GET /rest/v2/infrastructure/{identity}. infraID can differ from identity; do not pass infraID as resource_id. Also pass that row's environmentID as params.environment_id.
check_health is the legacy V1 probe. Pass infraID as infra_id. resource_id (identity) is used only when infra_id is omitted. When both are set, infra_id is the path segment.
For create_from_template, infra_ref is environmentID/infraID.
IMPORTANT: Only infrastructures with status=ACTIVE AND isChaosEnabled=true can be used to create chaos experiments. Always check both fields before selecting an infrastructure.
Supports list, get, create, update, delete, plus execute actions: check_health, get_yaml, get_manifest, helm_command.
Update replaces the chaos-server registration (name, namespace, service account). It does not reinstall the agent. get_yaml previews the install YAML (identity, environment_id, infra_namespace, service_account). get_manifest and helm_command take infra_id. Delete needs both environment_id and infra_id.
Supports filtering by status (ACTIVE, INACTIVE, PENDING), search, and optional inclusion of legacy V1 infrastructures.
To list ONLY infrastructures that are ready to run experiments (chaos-enabled AND ACTIVE) with correct totals/pagination, use chaos_enabled_infrastructure instead.`;

export const descCreateK8sInfra = `Register a new Kubernetes chaos infrastructure (chaos server) in the given Harness project.

This registers the chaos agent/delegate metadata in Harness and returns an access token plus Helm/manifest instructions for installing the chaos server in your cluster.

GUIDED workflow — resolve each step before calling harness_create:

STEP 1 — Select environment (REQUIRED):
  harness_list resource_type=chaos_environment (or resource_type=environment). Ask the user to pick one.
  Capture environment_id = chosen environment identifier.

STEP 2 — Select backing CD infrastructure (REQUIRED for standard onboarding):
  harness_list resource_type=infrastructure with environment_id=<env from Step 1>.
  Ask the user which Kubernetes infrastructure definition to attach. Capture infra_id = infrastructure identifier.
  The backend validates this Harness CD infra exists in the selected environment.

STEP 3 — Configure chaos server metadata (REQUIRED):
  Ask for name and identity (slug). identity must be unique in scope; infra_id defaults to identity when omitted.
  Defaults (override only if user asks): infra_namespace=hce, service_account=litmus, infra_scope=CLUSTER, infra_type=KUBERNETES.

STEP 4 — Create:
  harness_create(resource_type='chaos_k8s_infrastructure', org_id, project_id, body={ identity, name, environment_id, infra_id?, k8s_connector_id?, infra_namespace?, service_account?, infra_scope?, infra_type?, description?, tags?, ai_enabled? })

Returns identity, name, token (for agent install), and uniqueId. After create, apply the returned manifest/Helm chart in the target cluster and wait for status=ACTIVE + isChaosEnabled=true before running experiments.`;

export const descBodyK8sInfraCreate = `Chaos K8s infrastructure (chaos server) registration body. Required: identity, name, environment_id. infra_id defaults to identity when omitted.`;

export const descK8sInfraIdentityCreate = `Unique slug for the chaos infrastructure. Also used as infraID when infra_id is omitted. Must be unique within the project scope.`;

export const descK8sInfraNameCreate = `Human-readable display name for the chaos server.`;

export const descK8sInfraEnvironmentIdCreate = `Harness environment identifier where the chaos server will run. Use chaos_environment or environment list to find valid IDs.`;

export const descK8sInfraInfraIdCreate = `Harness CD infrastructure definition identifier in the selected environment. Defaults to identity when omitted. The backend verifies this infra exists.`;

export const descK8sInfraConnectorIdCreate = `Optional Kubernetes connector identifier when required by your onboarding flow.`;

export const descK8sInfraNamespaceCreate = `Kubernetes namespace where chaos components are installed. Default: hce.`;

export const descK8sInfraServiceAccountCreate = `Kubernetes service account for the chaos server. Default: litmus.`;

export const descK8sInfraScopeCreate = `Installation scope. CLUSTER (default) or NAMESPACE.`;

export const descK8sInfraTypeCreate = `Infrastructure type. KUBERNETES (default) or KUBERNETESV2.`;

export const descK8sInfraAiEnabledCreate = `Enable AI recommendations for this infrastructure. Default: false.`;

export const descChaosHub = `ChaosHub — a Git-backed repository that provides version-controlled chaos fault, experiment, probe, and action templates.
Every project includes a default Enterprise ChaosHub with pre-built templates; custom hubs can be created to bring in organization-specific chaos artifacts.
Supports list, get, create, update, delete, and the list_metadata execute action. Use list_metadata when you only need identity, name, description, and tags.
Returns hub details including repository URL, branch, connector configuration, template counts, sync status, and metadata.
Templates stored in a hub are accessible via four resource types — filter any of them by hub_identity (the identity field from this hub) to scope results to a specific hub:
- chaos_experiment_template: reusable, versioned experiment blueprints
- chaos_fault_template: versioned fault definitions (e.g. pod-delete, network-loss, CPU stress)
- chaos_probe_template: reusable resilience probe configurations (HTTP, CMD, Prometheus, K8s, SLO, etc.)
- chaos_action_template: reusable workflow action steps (delay, customScript, container)
Typical workflow: harness_list resource_type=chaos_hub → pick a hub → harness_list resource_type=<template_type> with hub_identity to browse its templates.`;

export const descChaosFault = `Chaos fault definition (e.g. pod-delete, network-loss, CPU stress). Supports list, get, delete, plus get_variables, get_yaml, list_experiment_runs, and list_metadata execute actions. Use list_metadata when you only need identity, name, description, and tags.`;

export const descChaosApplicationMap = `Chaos application map — a project-scoped, chaos-augmented view of a service-discovery network map, scoped to one (environment, infrastructure) pair.

End-to-end lifecycle (an LLM should reason about this when answering "how do I run a chaos experiment against my services?"):
  1. Customer installs a Service Discovery (SD) agent into a Kubernetes cluster (one agent per chaos_k8s_infrastructure).
  2. SD agent uses eBPF to discover namespaces, services, workloads (Deployment/StatefulSet/DaemonSet — NOT pods), and inter-service connections. List these via discovered_namespace and discovered_service.
  3. Customer (or an automated rule) selects a subset of discovered services + connections into an SD network map. Inspect via discovered_network_map.
  4. The SD network map is "promoted" into a chaos application map (this resource), tied to one (environment, infrastructure). One application map per (env, infra, identity).
  5. Chaos experiments can then be created against this application map. The presence of an application map on an experiment unlocks workload=<name> AND service=<name> system tags — see chaos_experiment.

Returns name, identity, environmentRef, infrastructureId, status, agentIdentity, averageResiliencyScore, resiliencyCoverage, recentExperimentRunsDetails, totalExperimentCount; get adds eBPF-derived connections and per-service resiliency.
Supports list, get, and delete. Delete is destructive. It needs map_id plus the same environment_id and infra_id the get call uses — the backend looks the map up by {identity, infra_id, environment}. Missing either query param does not delete the map.`;

export const descChaosGuardCondition = `ChaosGuard condition — defines the infrastructure, fault, and application constraints that ChaosGuard rules evaluate against chaos experiments.
Returns name, description, infraType, faultSpec, associated rules, tags, and audit info.
Supports list, get, create, update, and delete. List supports filtering by infrastructure type, tags, search, and sorting.
Create and update require condition_id, name, infra_type (Kubernetes, KubernetesV2, Linux, or Windows), and fault_spec. fault_spec.operator is EQUAL_TO or NOT_EQUAL_TO. fault_spec.faults is a list of { faultType: FAULT_NAME or FAULT_GROUP, name }.
When infra_type is Kubernetes or KubernetesV2, k8s_spec is required. When it is Linux or Windows, machine_spec is required. The body field stays k8s_spec or machine_spec. Inside it the API reads infraSpec ({ operator: EQUAL_TO | NOT_EQUAL_TO, infraIds }). infra_ids is accepted and sent as infraIds. On k8s_spec you may also send applicationSpec and chaosServiceAccountSpec. A condition without the matching scope spec is rejected. List rows use conditionId. Update replaces the condition. Get it first and send fault_spec and the scope spec back.`;

export const descChaosGuardRule = `ChaosGuard governance rule — defines security policies that control when and how chaos experiments can run, including user group restrictions, time windows, and conditions.
Returns name, description, conditions, time windows, userGroupIds, isEnabled, and audit info.
Supports list, get, create, update, delete, and the enable action. List supports filtering by infrastructure type, tags, search, and sorting.
Create and update require rule_id, name, user_group_ids, condition_ids (chaos_guard_condition ids), and time_windows. The body field stays time_windows. Each item needs timeZone (IANA), startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Omitting is_enabled stores false on create and update. Update replaces the rule. Get it first and send condition_ids and time_windows back using timeZone and startTime.`;

export const descChaosRecommendation = `Chaos resilience recommendation produced from experiment results — a suggested experiment the user has not created yet.
Supports list and get.`;

export const descChaosRisk = `A named resilience risk (for example a missing probe or a single-replica workload) that can be attached to services and infrastructures.
Supports list and get on /v3/risks. List filters are search, tags, category, infrastructure, include_all_scope, and sort. Get takes risk_id, the identity slug.`;

export const descChaosFaultTemplate = `Versioned, structured chaos fault template stored in the database with full CRUD support.
Use harness_list with resource_type=chaos_hub to discover available hubs and their identities before filtering templates by hub_identity.
Supports list, get, create, update, delete, plus revision history, variables, YAML retrieval, and revision comparison via execute actions.
Create and update require hub_identity plus name, identity, type, infra_type, and spec. spec is faulttemplate.Spec: { chaos: { faultName, params }, target? }. Copy spec from get. A hand-built { faults: [] } is a ChaosGuard fault_spec and the API rejects it. Update replaces the template.
Used for modern flows: experiment template builder, ChaosHub fault listing, and creating custom faults.`;

export const descChaosProbeTemplate = `Versioned chaos probe template stored in a ChaosHub.
Probe templates define reusable resilience probe configurations (HTTP, CMD, Prometheus, K8s, SLO, Datadog, Dynatrace, Container, APM).
Use harness_list with resource_type=chaos_hub to discover available hubs and their identities before filtering templates by hub_identity.
Supports list, get, create, update, delete, and get_variables.
Create and update require hub_identity plus name, identity, type, infrastructure_type, and probe_properties. probe_properties is ProbeTemplateProperties: exactly one of httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe. Copy probeProperties from get on update. On create, put the probe body under that key. A flat map such as { probeTimeout } is stored empty and is rejected.
Returns identity, name, type, infrastructureType, revision, probeProperties, runProperties, and audit info.`;

export const descChaosActionTemplate = `Versioned chaos action template stored in a ChaosHub.
Action templates define reusable actions (delay, customScript, container) that can be embedded in experiment workflows.
Use harness_list with resource_type=chaos_hub to discover available hubs and their identities before filtering templates by hub_identity.
Supports list, get, create, update, delete, list_revisions, get_variables, and compare_revisions.
Create and update require hub_identity plus name, identity, type, infrastructure_type, and action_properties. Update replaces the template. Copy action_properties from get.
Returns identity, name, type, infrastructureType, revision, actionProperties, runProperties, and audit info.`;

export const descChaosHubFault = `Faults available in ChaosHubs.
Returns fault details including name, category, infrastructure type, permissions required, and platform support.
Also returns fault category counts for each infrastructure type.
Supports filtering by hub, infrastructure type, category, permissions, and search. Supports list only.
Used only for legacy infrastructure experiments. Deprecated — do not use for new features.`;

export const descChaosEnvironment = `Harness environment available for chaos experiments.
Returns identifier, name, type (Production/PreProduction), and timestamps.
Use the environment identifier with chaos_k8s_infrastructure list to find available infrastructure within that environment.
Supports search by name and sort by lastModifiedAt or name.`;

// ── Operation Descriptions ───────────────────────────────────────────

export const descListExperiments = `List experiments (GET /v3/experiments). harness_list calls this path.
Each item includes experimentId (the UUID update_cron needs), identity (the slug), name, description, tags, cronSyntax, experimentType, isCronEnabled, infra, and recent runs.
Filters, all optional: search (name and identity; harness_list search_term is the same filter), tags, experiment_ids (UUIDs), identities (slugs), infra_types, infra_ids, experiment_type (experiment, cronexperiment, or gameday), is_cron_enabled, my_experiments, exclude_automation, status, environment_id, start_time, end_time (unix millis), sort_field (name, lastUpdated, experimentName, lastExecuted, createdAt), sort_ascending. Page is 0-based. harness_list size is the page size and maps to limit. There is no experiment_name or target_network_map_ids filter.`;
export const descGetExperiment = `Get one experiment (GET /v3/experiments/{identity}). Pass the slug as experiment_id. A UUID from list (experimentId) also works: is_identity is set to false when the value looks like a UUID. Returns experimentId, identity, name, manifest, infra, tags, and recent runs.`;

export const descGetExperimentRun = `Get the full timeline of a chaos experiment run. This is a read-only endpoint — it does NOT trigger a run.
Do not call until you have both required values. Required: experiment_id (resource_id) = the experiment UUID, not the identity slug, and one of run_id or notify_id in params. If experiment_id is missing or you only have a slug, harness_list resource_type=chaos_experiment with search=<slug> and do not call this yet. If run_id and notify_id are both missing, harness_get resource_type=chaos_experiment on that UUID and read experimentRunID or notifyID from its recent runs.
Returns the execution pipeline: individual fault/probe/action nodes with status, timing, chaos data, and error details.
Also returns experiment name, infraID, resiliency score, run phase, manifest version, and template details.
To start a new run, use chaos_experiment execute action: run instead.`;

export const descListProbes = `List chaos probes with optional filtering.
Supports filtering by name, tags, date range, probe IDs, infrastructure type, probe entity type, and sorting.
Default page size is 50, max 50.`;

export const descGetProbe = `Get chaos probe details by ID.
Returns probe type, infrastructure type, enabled/verified status, tags, run properties, probe properties, recent runs, and reference count.`;

export const descSearchProbes = `Search probes by name (case-insensitive).`;
export const descProbeIds = `Comma-separated probe IDs for bulk lookup (e.g. "id1,id2,id3").`;
export const descProbeSortField = `Field to sort probe results by. Accepted values: NAME, TIME, ENABLED. Defaults to TIME server-side.`;

export const descCreateProbe = `Creates a new chaos resilience probe (POST /rest/v2/probes).

IMPORTANT: You MUST NOT auto-fill, assume, or pre-pick any value on behalf of the user.
At every step below, you MUST display the relevant options and wait for explicit user confirmation before proceeding.
NOTE: based on previous user activity still don't assume their org/project/infra/probe-type/values — they may want different choices every time.

ENUM FIELDS — use multi-option elicitation (NOT open-text prompts). When a field has a fixed set of valid values, present them as discrete clickable options (radio / button list / multi-choice) so the user picks rather than types. Apply this to:
  - infrastructure_type → Kubernetes | Linux | Windows
  - type (filtered per Step 1 matrix for the chosen infra)
  - operation (k8sProbe) → create | delete | present | absent
  - comparator.type → int | float | string
  - auth.type → Basic | Bearer (or "no auth" as a third choice)
  - method (httpProbe) → GET | POST
  - HTTP body source (POST) → body (inline) | bodyPath (file)
  - assertion target (httpProbe) → responseCode | responseBody
  - verbosity → info | debug
  - boolean fields (is_enabled, stopOnFailure, insecureSkipVerify, source.inheritInputs, source.hostNetwork, source.privileged, variable.required, etc.) → true | false
Free-text input is fine for naturally open fields (probe_id, name, URL, command, query, comparator.value, description, tags, etc.).

Required workflow — follow in order, pausing for user input after EACH step. Do NOT proceed to the next step until the current step is fully answered by the user:

Step 1 — Choose infrastructure_type, then probe type (REJECT invalid combinations):
  Ask the user to pick infrastructure_type from: Kubernetes | Linux | Windows.
  Then ask which probe type to create, restricted to the matrix below for the chosen infra:
    Kubernetes → httpProbe | cmdProbe | promProbe | k8sProbe | datadogProbe | dynatraceProbe | apmProbe | containerProbe
    Linux     → httpProbe | cmdProbe | datadogProbe | dynatraceProbe
    Windows   → httpProbe | cmdProbe
  These are the ONLY valid (infra, type) pairings — any other pairing must be rejected ("not supported on this infrastructure_type").
  Do NOT proceed until both infrastructure_type AND type are explicitly chosen by the user.

Step 2 — Collect identity:
  Ask the user for probe_id (slug, must match [a-z0-9-]+, unique within the project), name (only default to probe_id if the user explicitly accepts), description (optional — ask explicitly, don't skip silently), tags (optional, "key:value" pairs — ask explicitly).
  Do NOT generate or assume any of these.
  Strictly follow the order of steps and don't skip any step. Now move to Step 3.

Step 3 — Collect variables (optional):
  Ask the user whether they want to define probe-level variables. Do NOT skip this question.
  If yes: for each variable ask name, type (String | Number), value (literal, or "<+input>" for runtime), required (true/false), description (optional).
  If no: set variables: [].
  Strictly follow the order of steps and don't skip any step. Now move to Step 4.

Step 4 — Collect probeProperties (type-specific — ask each field one turn at a time):
  - httpProbe: URL, HTTP method (GET|POST), criteria operator + target (responseCode XOR responseBody), auth (Basic|Bearer, or omit for none), TLS (caFile/certFile/keyFile/insecureSkipVerify), headers (key/value pairs). If method=POST also: contentType (e.g. "application/json") + payload via body (inline) XOR bodyPath (file path).
  - cmdProbe: command (shell command), comparator (type=int|float|string + criteria + value), execution mode (inline = omit source; source pod = build spec object with image required + optional command/args/env/inheritInputs/hostNetwork/privileged/imagePullPolicy/imagePullSecrets/nodeSelector/tolerations/volumes/volumeMount/labels/annotations, then JSON.stringify it — source is a JSON-encoded STRING on the wire, NOT a JSON object), env vars (top-level cmdProbe.env for inline mode; inside source.env using corev1.EnvVar shape for source mode — top-level cmdProbe.env is ignored when source is set).
  - promProbe: endpoint (Prometheus base URL, e.g. "http://prometheus-server.monitoring.svc:9090"; probe appends /api/v1/query), PromQL source — exactly ONE of query (inline string) XOR queryPath (file path inside probe container); ASK which one and never set both. comparator: type MUST be "float" (PromQL is numeric — reject any other type), criteria from {== | != | >= | <= | > | <}, value as a numeric string (e.g. "0.05" for a 5% error-budget). Optional auth: type=Basic|Bearer + credentials (plain or "<+secrets.getValue('...')>"); omit auth entirely for unauthenticated in-cluster Prometheus. Optional tlsConfig: caFile, certFile, keyFile, insecureSkipVerify.
  - k8sProbe (Kubernetes infra ONLY): version (required, e.g. "v1"), resource (required, plural lowercase, e.g. "deployments"), operation (required, one of: "create" | "delete" | "present" | "absent"). Optional: group (e.g. "apps" for Deployments; omit for core resources like Pods/ConfigMaps), namespace, resourceNames (comma-separated specific names), fieldSelector (e.g. "metadata.name=checkout"), labelSelector (e.g. "app=checkout"). Prefer "present"/"absent" for steady-state liveness assertions; reserve "create"/"delete" for action probes.
  - datadogProbe (Kubernetes + Linux): datadogSite (required, host only — e.g. "us5.datadoghq.com", "datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com"; see https://docs.datadoghq.com/getting_started/site/), datadogCredentialsSecretName (REQUIRED on Kubernetes — name of k8s secret containing "dd-api-key" and "dd-app-key"; ignored on Linux). Source — EXACTLY ONE of metrics XOR syntheticsTest; ASK which one and never set both. metrics: query (Datadog metrics query string), timeFrame (relative range matching /^now-\\d+[smh]$/ — e.g. "now-1m", "now-5m", "now-1h"; plain "now" is INVALID), comparator (type MUST be "float", criteria from {== | != | >= | <= | > | <}, value as numeric string). syntheticsTest: testType ("api" | "browser") + publicId (Datadog Public ID of the test).
  - dynatraceProbe (Kubernetes + Linux infra; NOT Windows): endpoint (required, Dynatrace tenant URL — e.g. "https://abc.live.dynatrace.com" SaaS or "https://abc.dynatrace-managed.com/e/<env-id>" Managed), timeFrame (required, e.g. "now-1m" / "now-5m" / "now-1h" — Dynatrace expression syntax setting the aggregation window), metrics (required object with metricsSelector e.g. "builtin:host.cpu.usage" + entitySelector e.g. "type(HOST)"; both required), comparator (required: type MUST be "float" since Dynatrace metrics are numeric, criteria from {== | != | >= | <= | > | <}, value as a numeric string). Optional: apiTokenSecretName (Kubernetes secret holding the Dynatrace API token).
  - apmProbe (NOT promProbe): wraps an APM backend via a Harness CONNECTOR. If the user has only a Prometheus URL and no connector, redirect them to promProbe and stop.
    PREFERRED APM FLOW — do not assemble probe_properties.apmProbe yourself. Pause after each step:
      1. Connector: harness_list resource_type=connector with include_all_connectors_available_at_scope=true and type in {Prometheus, Dynatrace, AppDynamics, SignalFX, NewRelic, Datadog, Splunk} (or category=MONITORING). Show name, identifier, type, and scope. ASK the user to pick ONE. Scoped connectorRef is account.{id} (account), org.{id} (org), or the bare identifier (project). GCP Cloud Monitoring has no connector — collect gcp.serviceAccountKeyRef (+ optional projectId) instead.
      2. Query source — ASK which path: (a) recommend from a natural-language check, (b) browse the connector's query catalogue, or (c) the user supplies the query.
         (a) harness_execute chaos_probe action=recommend_apm with connector_ref (or gcp) and prompt (the check). Show rank, expression, reason, direction. ASK the user to pick ONE recommendation (or switch to b/c). Do not auto-pick.
         (b) harness_execute chaos_probe action=list_apm_queries with connector_ref. Show id/name/expression (responses are capped; if truncated, continue with offset=nextOffset). ASK the user to pick ONE.
         (c) Use the user's query string as-is. For AppDynamics also collect applicationName; for New Relic / Splunk Enterprise collect resultField; for Dynatrace optional aggregation (mean|max|min|last).
      3. Identity: ASK probe name (slug [a-z0-9-]+). Optional: description, tags, infrastructure_type (default Kubernetes), comparator (omit to let the server compute it), direction (send the recommendation's direction).
      4. Create: harness_execute chaos_probe action=create_apm with connector_ref (or gcp), query (the chosen expression), name, and vendor fields from the pick. Preview the payload and wait for explicit confirmation. Do NOT call harness_create for this path.
    FALLBACK (TLS, comparator lock-in, or the user insists on harness_create): Prometheus sub-type uses prometheusProbeInputs.connectorID (bare identifier) + query + optional tlsConfig { caCrt/clientCrt/key: { identifier: "secrets.getValue(\\"<secretId>\\")" }, insecureSkipVerify }. comparator.type is float. Other apm_type values remain passthrough (<camel(type)>ProbeInputs; SignalFX connector for SplunkObservability, Splunk connector for SplunkEnterprise).
  - Other types (sloProbe, containerProbe): supply the matching camelCase key under probe_properties per the Harness API. Walk the user through the relevant fields — do NOT pre-pick anything.
  Do NOT pre-pick ANY field, even ones with sensible defaults.
 Strictly follow the order of steps and don't skip any step. Now move to Step 5.

Step 5 — Collect runProperties (applies to ALL probes — ask each field):
  timeout (e.g. "10s"), interval (e.g. "2s"), attempt (integer), pollingInterval (e.g. "30s"), initialDelay (e.g. "5s"), stopOnFailure (true/false), verbosity (info | debug).
  Do NOT default any of these silently — even though server-side defaults exist, ASK each one.

Step 6 — PREVIEW + CONFIRM (MANDATORY gate before submit):
  Render the full assembled body to the user as a fenced JSON code block. STOP and wait for an EXPLICIT confirmation ("yes" / "create it" / "go" / "confirm"). Do NOT call harness_create until the user explicitly approves.
  If the user asks for changes, edit the body and re-show the updated preview — repeat until they approve.
  Strictly follow the order of steps and don't skip any step. Never submit unsolicited.

EXCEPTION — clone mode:
  If the user says "like <X>" / "similar to <X>" / "duplicate <X>" / "same as before <X>": call harness_get(resource_type=chaos_probe, probe_id=<X>) to fetch the source probe, copy its probe_properties + run_properties + variables + tags VERBATIM, then ASK only about fields the user wants to change (typically probe_id + name). Step 6 (PREVIEW + CONFIRM) still applies — show the assembled body and wait for explicit approval before submit.

Only after Steps 1–5 are completed AND Step 6 has explicit user approval should you call harness_create.

INPUT FIELDS:
  probe_id (string, required): unique probe identifier within the project, [a-z0-9-]+.
  name (string, required): human-readable probe name.
  type (string, required): probe type discriminator — see Step 1 for valid (infra, type) combinations.
  infrastructure_type (string, required): Kubernetes | Linux | Windows.
  description (string, optional): free-form description.
  tags (string[] | comma-separated string, optional): tags array, "key:value" each.
  is_enabled (boolean, optional): defaults to true server-side.
  probe_properties (object, required): exactly one inner key matching \`type\`.
  run_properties (object, optional): timeout, interval, attempt, pollingInterval, initialDelay, stopOnFailure, verbosity.
  variables (array, optional): probe-level template variables: [{ name, type, value, required, description }].
  inputs (array, optional): advanced template inputs. Usually [].

ERRORS:
  400: Missing required fields or invalid (infra, type) pairing.
  401: Unauthorized.
  500: Internal server error (e.g. for cmdProbe: "failed to convert cmd probe source to string" — means source was passed as a JSON object instead of a JSON-encoded string).`;

export const descBodyProbeCreate = `Body for chaos probe create.

Required: probe_id (slug), name, type, infrastructure_type, probe_properties.<typeKey>.
Optional: description, tags, is_enabled (default true server-side), run_properties, variables, inputs.

probe_properties contains exactly ONE inner key matching type. For type=httpProbe set probe_properties.httpProbe; for type=cmdProbe set probe_properties.cmdProbe; for type=promProbe set probe_properties.promProbe (raw Prometheus URL, no connector); for type=k8sProbe set probe_properties.k8sProbe; for type=datadogProbe set probe_properties.datadogProbe; for type=dynatraceProbe set probe_properties.dynatraceProbe; for type=apmProbe set probe_properties.apmProbe (DIFFERENT from promProbe — apmProbe wraps a Harness CONNECTOR; Prometheus sub-type fully documented below; AppDynamics/SplunkObservability/Dynatrace/NewRelic/GcpCloudMonitoring/Datadog/SplunkEnterprise sub-types pass through). Other types (sloProbe, containerProbe): supply the matching camelCase key per the Harness API — accepted as passthrough.

run_properties (all optional, server defaults): timeout, interval, attempt, pollingInterval, initialDelay, stopOnFailure, verbosity (info|debug).

For httpProbe, also ask the user about: response body assertion (responseBody — alternative to responseCode), auth (Basic|Bearer or omit), tlsConfig (mTLS / custom CA / insecureSkipVerify), headers. If method=POST: contentType (e.g. application/json) and payload via body XOR bodyPath.

For cmdProbe, also ask the user about: execution mode (inline if a generic shell will do; source pod when the command needs an app-specific image like redis-cli, psql, kubectl), source.image when sourced, source.inheritInputs (reuse experiment env/volumes), env vars (top-level cmdProbe.env for inline; source.env with full corev1.EnvVar shape supporting valueFrom.secretKeyRef / configMapKeyRef for source mode). WIRE FORMAT for source: a JSON-ENCODED STRING, NOT a JSON object. Build the source spec object then JSON.stringify() it. Backend rejects object payloads with "failed to convert cmd probe source to string".

For promProbe, also ask the user about: endpoint (in-cluster example "http://prometheus-server.monitoring.svc:9090"; the probe appends /api/v1/query), PromQL source via query (inline) XOR queryPath (file path inside the probe container) — exactly one, never both. comparator.type is locked to "float" (reject any other value); comparator.criteria from {== | != | >= | <= | > | <}; comparator.value is a numeric string. Optional auth (type=Basic|Bearer + credentials, or omit entirely). Optional tlsConfig (caFile/certFile/keyFile/insecureSkipVerify) for HTTPS / mTLS Prometheus. Common pattern: bound a golden signal (error rate, latency, saturation) during chaos.

For k8sProbe, also ask the user about: GVR triplet — group (optional, e.g. "apps" for Deployments; omit for core resources like Pods/ConfigMaps), version (required, e.g. "v1"), resource (required, plural lowercase). operation (required, one of "create" | "delete" | "present" | "absent" — prefer present/absent for steady-state liveness assertions). Selectors: namespace, resourceNames (comma-separated specific names), fieldSelector (e.g. "metadata.name=checkout"), labelSelector (e.g. "app=checkout"). Note: k8sProbe is Kubernetes infra only.

For datadogProbe, also ask the user about: datadogSite (host-only Datadog region identifier — e.g. "us5.datadoghq.com", "datadoghq.com", "datadoghq.eu"; see https://docs.datadoghq.com/getting_started/site/), datadogCredentialsSecretName (REQUIRED on Kubernetes — Kubernetes secret containing "dd-api-key" and "dd-app-key"; ignored on Linux). Which assertion source: metrics XOR syntheticsTest. metrics requires query (Datadog metrics query), timeFrame (relative range matching /^now-\\d+[smh]$/ — e.g. "now-1m"; plain "now" is INVALID), comparator (type locked to "float", numeric criteria, numeric-string value). syntheticsTest requires testType ("api" | "browser") + publicId (Datadog test Public ID). Common patterns: bound a Datadog metric (CPU/latency/error-rate) during chaos; verify a Datadog synthetic test still passes.

For dynatraceProbe, also ask the user about: endpoint (Dynatrace tenant URL — SaaS "https://abc.live.dynatrace.com" or Managed "https://abc.dynatrace-managed.com/e/<env-id>"), timeFrame (aggregation window in Dynatrace syntax, e.g. "now-1m" / "now-5m"), apiTokenSecretName (optional — Kubernetes secret holding the Dynatrace API token), metrics.metricsSelector (e.g. "builtin:host.cpu.usage", "builtin:service.errors.total.rate"), metrics.entitySelector (scopes the metric to specific entities, e.g. "type(HOST)", "type(SERVICE),tag(\\"env:prod\\")"). comparator.type is locked to "float" (Dynatrace metrics are numeric); comparator.criteria from {== | != | >= | <= | > | <}; comparator.value as a numeric string. Common pattern: bound a SaaS observability metric (CPU, latency, error count) during chaos.

For apmProbe (Prometheus sub-type), also ask the user about: apmProbe.type=Prometheus (discriminator). NOTE — apmProbe is NOT promProbe: apmProbe wraps a Harness Prometheus CONNECTOR (you pass connectorID); promProbe queries a Prometheus URL DIRECTLY (you pass endpoint). If the user has only a URL and no connector, switch them to promProbe. Inputs: prometheusProbeInputs.connectorID (Harness Prometheus connector identifier — discover via harness_list resource_type=connector type=Prometheus include_all_connectors_available_at_scope=true; pass the bare identifier, NOT a connectorRef expression and NOT a URL). prometheusProbeInputs.query (PromQL string). prometheusProbeInputs.tlsConfig (optional, shape DIFFERS from promProbe.tlsConfig) — caCrt/clientCrt/key each wrapped as { identifier: "secrets.getValue(\\"<secretId>\\")" } (discover secrets via harness_list resource_type=secret type=SecretText include_all_secrets_accessible_at_scope=true), plus insecureSkipVerify (boolean). comparator.type is locked to "float" (Prometheus metrics are numeric); criteria from {== | != | >= | <= | > | <}; value as a numeric string. Common pattern: bound a Prometheus metric (CPU, latency, error rate) during chaos via a managed Harness Prometheus connector.

Runtime: any value inside probe_properties or run_properties may be a Harness runtime expression like "<+input>" (resolved at experiment run time) — useful for parameterising probes via variables/inputs.

Minimal httpProbe body:
{"probe_id":"my-http-probe","name":"my-http-probe","type":"httpProbe","infrastructure_type":"Kubernetes","probe_properties":{"httpProbe":{"url":"https://example.com/health","method":{"get":{"criteria":"==","responseCode":"200"}}}}}

Minimal cmdProbe body (source MUST be a JSON-encoded string, not a JSON object):
{"probe_id":"my-cmd-probe","name":"my-cmd-probe","type":"cmdProbe","infrastructure_type":"Kubernetes","probe_properties":{"cmdProbe":{"command":"redis-cli -h redis ping","comparator":{"type":"string","criteria":"equal","value":"PONG"},"source":"{\\"image\\":\\"redis:7-alpine\\",\\"inheritInputs\\":true}"}}}

Minimal promProbe body (continuous 5xx-rate guard under 5%):
{"probe_id":"checkout-err-rate","name":"checkout-err-rate","type":"promProbe","infrastructure_type":"Kubernetes","probe_properties":{"promProbe":{"endpoint":"http://prometheus-server.monitoring.svc:9090","query":"sum(rate(http_requests_total{status=~\"5..\"}[1m])) / sum(rate(http_requests_total[1m]))","comparator":{"type":"float","criteria":"<","value":"0.05"}}}}

Minimal k8sProbe body (assert checkout Deployment is present during chaos):
{"probe_id":"checkout-deployment-present","name":"checkout-deployment-present","type":"k8sProbe","infrastructure_type":"Kubernetes","probe_properties":{"k8sProbe":{"group":"apps","version":"v1","resource":"deployments","namespace":"boutique","labelSelector":"app=checkout","operation":"present"}}}

Minimal datadogProbe body (Kubernetes — CPU stays below 80% during chaos):
{"probe_id":"checkout-cpu-bound","name":"checkout-cpu-bound","type":"datadogProbe","infrastructure_type":"Kubernetes","probe_properties":{"datadogProbe":{"datadogSite":"us5.datadoghq.com","datadogCredentialsSecretName":"datadog-creds","metrics":{"query":"avg:system.cpu.user{service:checkout}","timeFrame":"now-1m","comparator":{"type":"float","criteria":"<","value":"80"}}}}}

Minimal datadogProbe body (Kubernetes — synthetic browser test still passes during chaos):
{"probe_id":"checkout-synth-ok","name":"checkout-synth-ok","type":"datadogProbe","infrastructure_type":"Kubernetes","probe_properties":{"datadogProbe":{"datadogSite":"us5.datadoghq.com","datadogCredentialsSecretName":"datadog-creds","syntheticsTest":{"testType":"browser","publicId":"abc-123-xyz"}}}}

Minimal dynatraceProbe body (host CPU stays under 80% during chaos):
{"probe_id":"host-cpu-bound","name":"host-cpu-bound","type":"dynatraceProbe","infrastructure_type":"Kubernetes","probe_properties":{"dynatraceProbe":{"endpoint":"https://abc.live.dynatrace.com","timeFrame":"now-1m","apiTokenSecretName":"dynatrace-creds","metrics":{"metricsSelector":"builtin:host.cpu.usage","entitySelector":"type(HOST)"},"comparator":{"type":"float","criteria":"<","value":"80"}}}}

Minimal apmProbe body (Prometheus sub-type — uses a Harness Prometheus CONNECTOR; for a raw URL use promProbe instead):
{"probe_id":"my-apm-probe","name":"my-apm-probe","type":"apmProbe","infrastructure_type":"Kubernetes","probe_properties":{"apmProbe":{"comparator":{"type":"float","criteria":"==","value":"90"},"type":"Prometheus","prometheusProbeInputs":{"query":"up","connectorID":"gcpmgrpromconnector","tlsConfig":{"caCrt":{"identifier":"secrets.getValue(\\"ca-cert\\")"},"clientCrt":{"identifier":"secrets.getValue(\\"client-cert\\")"},"key":{"identifier":"secrets.getValue(\\"client-key\\")"},"insecureSkipVerify":true}}}}}`;

export const descProbeIdField = `Unique probe identifier. Lowercase alphanumeric + hyphen ([a-z0-9-]+). Must be unique within the project scope.`;
export const descProbeNameField = `Human-readable probe name. Defaults to probe_id when omitted.`;
export const descProbePropertiesField = `Type-specific probe configuration. Provide exactly one inner key matching the value of "type" (e.g. for type=dynatraceProbe set probe_properties.dynatraceProbe). promProbe and apmProbe are DIFFERENT — promProbe queries a Prometheus URL directly; apmProbe.type=Prometheus uses a managed Harness Prometheus connector. httpProbe, cmdProbe, promProbe, k8sProbe, datadogProbe, dynatraceProbe, and apmProbe (Prometheus sub-type only) are fully documented in this schema; other type shapes (sloProbe, containerProbe, and the remaining apmProbe sub-types — AppDynamics/SplunkObservability/Dynatrace/NewRelic/GcpCloudMonitoring/Datadog/SplunkEnterprise) are accepted as camelCase passthrough per the Harness API.`;
export const descRunPropertiesField = `Probe execution cadence and retry behavior. All fields optional with server-side defaults: timeout (e.g. "10s"), interval (e.g. "2s"), attempt (retry count), pollingInterval, initialDelay, stopOnFailure (boolean), verbosity ("info" | "debug").`;

export const descListExperimentTemplates = `List chaos experiment templates from chaos hubs.
Each row has identity and hubIdentity. On the next get or launch, pass identity as resource_id and that row's hubIdentity as params.hub_identity.
hub_identity is optional on this list. tags is a comma-separated string. Optional filters: infrastructure=KubernetesV2, infrastructure_type=Kubernetes.
Supports filtering by hub, infrastructure, tags, search, sort, and cross-scope inclusion.`;

export const descGetExperimentTemplate = `Get one chaos experiment template.
Do not call until you have both required values. Required: resource_id = identity, and params.hub_identity = hubIdentity. If either is missing, harness_list resource_type=chaos_experiment_template and do not call get yet. If you have no hub to filter that list, harness_list resource_type=chaos_hub first and use the hub row's identity as hub_identity.
Returns name, identity, description, tags, kind, apiVersion, revision, isDefault, and spec.
Optional: revision. Omit it for the latest revision.`;

export const descDeleteExperimentTemplate = `Delete a chaos experiment template by identity.
Requires hub_identity to identify which chaos hub owns the template.
Returns a success confirmation on completion.`;

export const descListExperimentVariables = `List variables for a chaos experiment (experiment-level and task-level). is_identity is auto-detected from the shape of experiment_id when omitted: a UUID (e.g. "ef9199b6-0248-4c0b-9d63-9176bf2b7123") defaults to is_identity=false; a human-readable slug (e.g. "exp-without-runtime") defaults to is_identity=true. Pass is_identity explicitly to override.`;

export const descListLinuxInfra = `List chaos Linux infrastructures (load runners)`;

export const descListLoadtests = `List load test instances.

Pagination: use the top-level harness_list 'page' / 'size' arguments (0-indexed page, size 1-100) -- NOT 'limit'; a top-level 'limit' argument is silently dropped and the default size (20) applies instead.
Filters (tool_type, environment_id, tags, sort_field, sort_ascending, search) must be passed inside harness_list's 'filters' object, e.g. filters: { tool_type: "Locust" }.
KNOWN LIMITATION: 'search' matches only the load test's display name (case-insensitive substring) -- it does NOT match identity/slug, and is not fuzzy or prefix-tolerant. Use an exact or partial name substring, not an identity-style term.
compact:true (the harness_list default) strips toolType/targetType/scriptSource/toolConfig/recentRuns from each item to keep responses lean -- pass compact:false, or call harness_get on a specific loadtest_id, for full tool config and run history.`;
export const descGetLoadtest = `Get load test instance details`;

// Shared, tool-agnostic map of scalar body fields -> toolConfig.<tool>.* wire paths.
// Referenced verbatim by both descCreateLoadtest (Step 6 taxonomy) and
// descUpdateLoadtest (scalar-edit path 1). The mapping is identical on create
// and update -- callers pass the same scalars either way; MCP builds
// toolConfig.<tool> from them via buildLocustToolConfig / buildK6ToolConfig /
// buildJMeterToolConfig.
export const descLoadtestFieldTaxonomy = `  (a) Script file / Custom image -> script | script_image (+script_entrypoint, load_args, image_pull_secret) -> toolConfig.<tool>.script.{content|image|entrypoint|loadArgs|imagePullSecret}. ALL tools; script_image is the only mandatory field in Custom Image mode; script_entrypoint, load_args and image_pull_secret are optional (image_pull_secret only for Private registries; the backend falls back to a tool-specific default entrypoint when omitted).
  (b) Host / Target URL -> target_url (fixed|<+input>) -> toolConfig.<tool>.tunables.targetUrl. LOCUST + K6 ONLY (not exposed for JMeter -- see JMeter step notes), optional. K6 additionally derives tunables.hostUrl from the URL's origin (feeds the script as __ENV.HOST_URL); leave blank if the script/locustfile declares its own host.
  (c) Users -> users (fixed|<+input>) -> toolConfig.<tool>.tunables.targetUsers. LOCUST + K6 ONLY (not exposed for JMeter -- see JMeter step notes).
  (d) Duration (seconds) -> duration_sec (fixed|<+input>) -> toolConfig.<tool>.tunables.durationSeconds. LOCUST + K6 ONLY (not exposed for JMeter -- see JMeter step notes).
  (e) Ramp Up Duration (seconds) -> ramp_up_sec (fixed|<+input>) -> toolConfig.<tool>.tunables.rampUpTimeSec. LOCUST ONLY (no Ramp Up field in the K6 UI form or for JMeter). Must not exceed Duration when both are fixed values.
  (f) Iterations (cap) -> iterations (fixed|<+input>) -> toolConfig.k6.tunables.iterations. K6 ONLY. Duration takes precedence when both are set.
  (g) RPS Limit -> rps_limit (fixed|<+input>) -> toolConfig.k6.tunables.rpsLimit. K6 ONLY. Global cap, split evenly across replicas; always applies (unlike (c)/(d)/(f), which k6 ignores once the script declares its own scenarios/stages).
  (h) Worker Count / Replicas -> worker_count (fixed|<+input>) -> toolConfig.<tool>.tunables.workerCount. LOCUST + K6 + JMETER, Kubernetes only (VM always runs a single worker/pod -- skip entirely for target_type='machine-chaos-linux'). Locust: Users are DISTRIBUTED across workers, not multiplied. K6: <=1 = single pod; higher values fan out to multiple runner pods via --execution-segment. JMeter: workers MULTIPLY load -- each injector runs the FULL uploaded plan unchanged; thread counts inside the file are NOT sliced across workers.
      Ask the user for a fixed worker_count, or offer to estimate it. If they want an estimate or have no preference, call harness_execute(resource_type='chaos_loadtest', action='estimate_workers', body={ tool_type, target_users: <(c) Users for Locust/K6; for JMeter ask for the total concurrency the plan/image simulates>, resources: <Step 7b resources, if set> }) and use recommendedWorkers as worker_count. Show usersPerWorker, bindingConstraint, and warnings so the user knows it is an estimate. Do NOT leave worker_count unset just because the user had no number in mind.
  (i) Environment Variables -> env_vars -> toolConfig.<tool>.envVars[]. K6 + JMETER. Structured array; each entry is a literal {key, value}, a runtime {key, value: "<+input>"}, or a secret reference {key, secret_id, secret_scope?}. See the env_vars field's own description (descLoadtestEnvVars) for the full validator, reserved-name list, and secret_scope discovery flow (harness_list resource_type=secret type=SecretText) -- not repeated here. K6 additionally rejects HOST_URL/K6_VUS/K6_DURATION/K6_ITERATIONS/K6_STAGES/K6_RPS (tool-specific reserved names on top of the shared list).
  (j) Property Overrides -> properties -> toolConfig.jmeter.properties[]. JMETER ONLY. Array of {key, value, send_to_engines?}; injects/overrides JMeter properties at run time without editing the uploaded plan -- reference as \${__P(NAME)} inside the plan. send_to_engines (-G) controls whether the property also reaches remote workers in Distributed Execution; omit for controller-only properties.
  (k) Thresholds -> thresholds -> toolConfig.jmeter.thresholds[]. JMETER ONLY. Array of {metric, stat?, operator, value, abort_on_fail?}; pass/fail criteria evaluated against the run's .jtl results AFTER the test (the uploaded plan's own Assertions still apply per-request during the run). metric one of response_time_ms|error_rate_pct|throughput_rps|latency_ms; operator one of < <= > >= == !=; stat (e.g. p95/p99/avg/median/max) is REQUIRED when metric is response_time_ms or latency_ms.`;

export const descCreateLoadtest = `Creates a Locust load test (Resilience Testing) on a Linux VM or Kubernetes load-runner infrastructure.
IMPORTANT: You MUST NOT auto-select, assume, or pre-fill any value on behalf of the user.
At every step below, present the options / ask for the value and wait for explicit user confirmation before proceeding.
Do NOT assume org/project/infrastructure/script/URL based on previous activity — the user may choose differently each time.
Locust (Python), K6 (JavaScript), and JMeter (Java) are supported. K6 and JMeter are Kubernetes-only; Linux VM supports Locust only. All three tools support "Upload script", "Upload HAR" (converted to a script via convert_har), and "Using Custom Image" via scalar inputs (script, script_image, script_entrypoint, load_args, image_pull_secret) plus tool-specific extras (properties/thresholds for JMeter; env_vars for K6/JMeter). The 'tool_config' body field remains available as an advanced escape hatch (e.g. JMeter .zip bundles pre-base64'd into tool_config.jmeter.script.content). For K6, "Define test via UI" is deferred.
Required workflow -- follow in order, pausing for user input after each step.
COMMON STEPS (identical for Locust, K6, and JMeter):
Each step below shows the slice of the canonical stored LoadTest YAML that its inputs populate (what the user sees in the Harness UI YAML view). You NEVER hand-write this YAML -- MCP synthesizes it from the scalars/objects you pass to harness_create; the slices exist only so you can reason about which of your inputs affects which YAML path and echo an accurate preview back to the user.
Two paths of the stored YAML are set from top-level body fields rather than the MCP-built manifest itself and are merged by the backend: metadata.serviceReferences (from body.service_references) and spec.cleanupPolicy (from body.cleanup_policy). All other YAML paths below correspond 1:1 to what MCP writes into body.yaml.

Step 1 -- Name / description / tags:
  Ask for a name (any non-empty string) -> name. identity is auto-derived from name by stripping non-alphanumerics unless the user supplies one (letters / numbers / underscores).
  description and tags are optional -- ask, but do not require them.
  YAML populated after this step:
    kind: LoadTest
    apiVersion: v1alpha1
    metadata:
      name: <name>
      description: <description>        # omitted when empty
      tags:                             # omitted when empty
        - <tag>
    spec:
      identity: <identity>              # auto-derived slug from name unless user supplies one

Step 2 -- Execution infrastructure mode & target type:
  Offer all three infrastructure options and wait for the user to choose:
    (a) Harness-managed Kubernetes (managed_infra=true, target_type='kubernetes') -- zero-setup infrastructure provisioned by Harness per run. Supports Locust, K6, or JMeter. The target URL must be reachable from Harness clusters (typically public).
    (b) Customer Kubernetes (managed_infra=false, target_type='kubernetes') -- run on your own Kubernetes chaos infrastructure. Supports Locust, K6, or JMeter.
    (c) Linux VM (managed_infra=false, target_type='machine-chaos-linux') -- run on your own Linux VM load-runner infrastructure. Supports Locust only.
  YAML populated after this step (delta only):
    spec:
      targetType: kubernetes | machine-chaos-linux
      infraType:  kubernetes | linux    # derived from targetType, not user-supplied
      managedInfra: true                # present ONLY when managed_infra=true

Step 3 -- Load-runner infrastructure (SKIP when managed_infra=true; see chaos_loadtest.relatedResources for user-owned guidance):
  If managed_infra=true: skip Step 3 AND Step 4 completely (do NOT pass environment_id, infra_id, or service_references; Harness provisions infrastructure automatically). Proceed directly to Step 5.
  If managed_infra=false (or omitted):
    Linux VM   -> harness_list resource_type=chaos_infrastructure           (loadEnabled + ACTIVE only).
    Kubernetes -> harness_list resource_type=chaos_enabled_infrastructure   (already ACTIVE + chaos-enabled).
    From the chosen row: environmentID -> environment_id, infraID -> infra_id. Do NOT choose an infra yourself.
    If NO eligible infra is returned (empty list, or every row fails the eligibility filter above), STOP and tell the user no eligible load-runner infra exists in the current scope. Ask them to (a) switch org/project scope, (b) switch to Harness-managed Kubernetes (if enabled) or a different target type at Step 2, or (c) exit/stop. Do NOT fall back to an ineligible infra and do NOT proceed to Step 4 -- a user-owned load test cannot be created without an eligible infra.
    YAML populated after this step (delta only):
      spec:
        infraId: <infraID from the chosen infra row>
        envId:   <environmentID from the chosen infra row>

Step 4 -- Resilience Testing Services (SKIP when managed_infra=true):
  If managed_infra=true: skip (managed tests cannot link chaos_service references).
  Otherwise: call harness_list resource_type=chaos_service with infrastructure_ids='<environment_id>/<infra_id>'. Show the list to the user.
  The user may (a) pick one or more identities from the list, OR (b) onboard a brand-new service via chaos_service's create flow -- offer BOTH options regardless of whether the list is empty. Pass the chosen identity/identities as service_references.
  YAML populated after this step (delta only):
    metadata:
      serviceReferences:                # merged in by backend from the top-level service_references body field
        - <chaos_service identity>
        - ...
  Passed on the wire as body.service_references (snake_case scalar), NOT as part of the yaml manifest MCP builds -- the backend writes it into the stored YAML at metadata.serviceReferences.

Step 5 -- Tool type:
  Linux VM: Locust only. Kubernetes: ask Locust / K6 / JMeter.
  Pass tool_type='Locust' | 'K6' | 'JMeter'. K6 and JMeter with a non-Kubernetes target_type will be rejected by MCP.
  YAML populated after this step (delta only):
    spec:
      toolType: Locust | K6 | JMeter
      cleanupPolicy: delete             # default; see Step 7a to override or add spec.resources (Step 7b)
      toolConfig:
        <lowercase(toolType)>:          # e.g. locust / k6 / jmeter
          mode: script | image          # tool_config detail filled in Step 6
          script:
            content: ""                 # base64 on the wire, decoded plain-text in the YAML view; filled in Step 6
          tunables:                     # filled in Step 8 (load configuration)
            targetUsers: <int>
            durationSeconds: <int>
            rampUpTimeSec: <int>
            workerCount: <int>          # Kubernetes only
  Notes:
   - All three tools (Locust / K6 / JMeter) populate toolConfig.<tool> from Step-6 scalars -- no hand-built tool_config needed for standard flows. JMeter's tool_config remains available only as an advanced escape hatch (e.g. pre-base64'd .zip bundles).
   - JMeter has no target_url / users / duration / ramp_up scalar surface -- load shape is baked into the uploaded plan (script mode) or the container image (custom image mode). Server defaults 100/600/30 for missing tunables on save.

Step 6 -- Tool-specific configuration (branch on tool_type from Step 5):
Every tool type supports three authoring options:
  (a) Upload script (script_source='inline', mode='script') -- paste the raw script; MCP base64-encodes it into toolConfig.<tool>.script.content.
  (b) Upload HAR (script_source='inline', mode='script') -- ask for a HAR recording, call harness_execute(resource_type='chaos_loadtest', action='convert_har', body={ tool_type, har_content }), and show the generated script to the user for review. Then follow the <Tool>Script branch below with the returned script as (a) Script file.
  (c) Using Custom Image (script_source='image', mode='image') -- point at a prebuilt container image; no script is uploaded.
Ask the user which of the three to use.
Mode lives at toolConfig.<tool>.mode; script_source on the wire body mirrors it ('inline' <-> 'script', 'image' <-> 'image').
Fields marked (*) in a branch below are MANDATORY for that branch -- the UI (and MCP validation) reject creation with any '*' field empty. Unmarked fields are OPTIONAL.
Fixed vs runtime input: fields noted "(fixed|<+input>)" below accept EITHER a concrete value NOW, OR the literal string '<+input>' meaning "prompt for this value at run time". Pass the placeholder verbatim -- MCP forwards it as-is into the tunables and into the base64 YAML manifest.
Shared field taxonomy -- each branch below references these by letter instead of restating them:
${descLoadtestFieldTaxonomy}

Step 6.LocustScript -- Locust + Upload Python script (mode='script'):

  Ask, in order: (*)(a) Script file, (b) Host URL, (*)(c) Users, (*)(d) Duration, (*)(e) Ramp Up, (h) Worker Count [Kubernetes only].
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        locust:
          mode: script
          script:
            content: |                        # plain text in YAML view; base64 on wire
              <the Python locust script>
          tunables:                           # omit keys the user left blank
            targetUrl: http://www.example.com
            targetUsers: 100
            durationSeconds: 600
            rampUpTimeSec: 120
            workerCount: 1                    # Kubernetes only

Step 6.LocustImage -- Locust + Using Custom Image (mode='image'):
  Kubernetes only (script_source=image, or inferred when script_image is set). VM is always inline.
  Ask, in order:
    (b) Host URL                 -> target_url          (optional; Locust --host; leave blank if the locustfile sets host in code)
    (a) Load Test Image*         -> script_image        (required; container image, e.g. my-registry/my-load-test:latest)
    (a) Entrypoint               -> script_entrypoint   (optional; path inside the image, e.g. /scripts/locustfile.py; passed to locust -f; backend falls back to a default when omitted)
    (a) Load args                -> load_args           (optional; semicolon-separated k=v pairs, e.g. "tags=smoke,fast;headless=true" -- NOT bare CLI flags)
    (a) Image Registry Type      -> Public: omit image_pull_secret
                                    Private: image_pull_secret (name of the Kubernetes image-pull secret)
    (c) Users*                   -> users
    (d) Duration*                -> duration_sec
    (e) Ramp Up*                 -> ramp_up_sec
    (h) Worker Count             -> worker_count        (K8s; see (h) -- offer an estimate)
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        locust:
          mode: image
          script:
            image: my-registry/my-load-test:latest
            entrypoint: /scripts/locustfile.py
            loadArgs: tags=smoke                     # omit when blank
            imagePullSecret: my-pull-secret          # omit when Public
          tunables:                                  # omit keys the user left blank
            targetUrl: https://www.google.com
            targetUsers: 100
            durationSeconds: 600
            rampUpTimeSec: 120
            workerCount: 1

Step 6.K6Script -- K6 + Upload K6 script (mode='script'):
  Kubernetes-only: MCP rejects K6 with target_type='machine-chaos-linux' at create time.
  Ask, in order: (*)(a) Script file [MANDATORY: script MUST contain 'export default function ...' -- reject before calling MCP if missing, matching Harness UI validateScriptContent], (b) Host URL, (c) Users, (d) Duration, (f) Iterations, (g) RPS Limit, (i) Environment Variables, (h) Replicas.
  Load-profile semantics reminder: (c)/(d)/(f) are ignored by k6 once the script declares its own scenarios/stages -- leave them blank for scripted scenarios. (g) RPS Limit always applies.
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        k6:
          mode: script
          script:
            content: |                        # plain text in YAML view; base64 on wire
              <the K6 JavaScript source>
          tunables:                           # omit keys the user left blank
            targetUrl: https://www.examplek6.com
            targetUsers: <+input>
            durationSeconds: <+input>
            iterations: <+input>
            workerCount: 1
            rpsLimit: 100
          envVars:                            # omit entirely when no env vars are set
            - { key: env_var_1, value: some_val_1, secret: false }
            - { key: env_var_2, value: <+input>, secret: false }
            - { key: somekey, value: secrets.getValue("account.gcp-ca-cert"), secret: true }   # scope prefix per env_vars docs: account./org./none for project

Step 6.K6Image -- K6 + Using Custom Image (mode='image'):
  Kubernetes only (script_source=image, or inferred when script_image is set).
  Ask, in order:
    (b) Host URL                 -> target_url          (optional; MCP derives toolConfig.k6.tunables.hostUrl from its origin)
    (a) Load Test Image*         -> script_image        (required; container image, e.g. my-registry/my-load-test:latest)
    (a) Entrypoint               -> script_entrypoint   (optional; path inside the image, e.g. /script.js; backend falls back to a default when omitted)
    (a) Load args                -> load_args           (optional; semicolon-separated k=v pairs, e.g. "tags=smoke,fast;headless=true" -- NOT bare CLI flags)
    (a) Image Registry Type      -> Public: omit image_pull_secret
                                    Private: image_pull_secret (name of the Kubernetes image-pull secret)
    (h) Worker Count             -> worker_count        (K8s; see (h) -- offer an estimate; ask for the concurrency the image simulates)
    (g) RPS Limit                -> rps_limit           (optional; toolConfig.k6.tunables.rpsLimit when > 0)
    (i) Environment Variables    -> env_vars            (see Step 4c)
  Note: Users/Duration/Iterations tunables are meaningless for image mode -- the bundled script controls its own scenarios/stages. Do not ask for them here.
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        k6:
          mode: image
          script:
            image: my-registry/my-load-test:latest   # or <+input>
            entrypoint: /script.js                   # or <+input>
            loadArgs: tags=smoke                     # omit when blank
            imagePullSecret: my-pull-secret          # omit when Public
          tunables:
            workerCount: 1
            rpsLimit: 100                            # omit when rps_limit is unset
          envVars:                                   # omit entirely when no env vars are set
            - { key: someKey, value: someValue, secret: false }

Step 6.JMeterScript -- JMeter + Upload JMX / XML / ZIP (mode='script'):
  Kubernetes-only: MCP rejects JMeter with target_type='machine-chaos-linux' at create time.
  Ask, in order: (*)(a) Test Plan file [.jmx/.xml -- raw plan text, verbatim; do NOT parse, modify, or pre-encode. A .zip bundle (plan + CSV data/dependencies) is also accepted but must be supplied pre-base64'd via tool_config.jmeter.script.content instead of the scalar 'script' field], (j) Property Overrides, (i) Environment Variables, (k) Thresholds, (h) Workers.
  Notes: (b)/(c)/(d)/(e)/(f)/(g) do not apply to JMeter -- thread count, ramp-up, and duration live inside the uploaded plan's ThreadGroup elements, not as separate MCP inputs. If the user wants to change load shape, tell them to edit the .jmx and re-upload (or use tool_config.jmeter.tunables.{targetUsers,durationSeconds,rampUpTimeSec} as an advanced override -- backend-accepted but not exposed as a scalar here since the Harness UI does not expose it either).
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        jmeter:
          mode: script
          script:
            content: |                        # plain text in YAML view; base64 on wire
              <the .jmx/.xml plan>
          tunables:
            workerCount: 1                    # Kubernetes only
          properties:                         # omit entirely when no property overrides are set
            - { key: someProperty, value: someValue, sendToEngines: true }
          envVars:                            # omit entirely when no env vars are set
            - { key: secretKeyAtProject, value: secrets.getValue("datat-api"), secret: true }
            - { key: fixedKey, value: fixedValue }
            - { key: RuntimeKey, value: <+input> }
          thresholds:                         # omit entirely when no thresholds are set
            - { metric: response_time_ms, stat: p95, operator: <, value: 5000, abortOnFail: false }

Step 6.JMeterImage -- JMeter + Using Custom Image (mode='image'):
  Kubernetes-only (script_source=image, or inferred when script_image is set). Custom Image does NOT slice load -- each worker runs the full command independently, so total load ~= plan threads * injectors. Users/Duration/Ramp-up are baked into the image's plan and are NOT asked here (server defaults 100/600/30 when omitted; do not surface them).
  Ask, in order:
    (a) Load Test Image*         -> script_image        (required; cluster-reachable container image, e.g. my-registry/jmeter:5.6; may be '<+input>')
    (a) Entrypoint               -> script_entrypoint   (optional; path to the .jmx/.xml test plan inside the image, e.g. /test/plan.jmx; may be '<+input>'; backend falls back to a default plan-file name when omitted)
    (a) Load args                -> load_args           (optional; JMeter GNU-style long options as semicolon-separated key=value pairs OR bare flags, e.g. "proxyHost=10.0.0.1;forceDeleteResultFile". Each becomes --key=value. Do NOT put JMeter properties (jmeter.save.saveservice.* or \${__P(...)} vars) here -- those go in Property Overrides / -J / -G. Keys must be non-empty, contain no whitespace, and must NOT start with '-')
    (a) Image Registry Type      -> Public: omit image_pull_secret
                                    Private: image_pull_secret (name of the Kubernetes image-pull secret)
    (j) Property Overrides       -> properties          (optional; array of {key, value, send_to_engines?}. send_to_engines=true adds -G so the property reaches remote workers in Distributed Execution)
    (i) Environment Variables    -> env_vars            (optional; fixed / '<+input>' runtime / secret via {secret_id, secret_scope?}. See descLoadtestEnvVars for the full reserved-name list and secret discovery flow)
    (k) Thresholds               -> thresholds          (optional; array of {metric, stat?, operator, value, abort_on_fail?}. metric one of response_time_ms|error_rate_pct|throughput_rps|latency_ms; operator one of < <= > >= == !=; stat REQUIRED for response_time_ms / latency_ms. value is a number -- runtime '<+input>' is NOT supported for thresholds)
    (h) Workers                  -> worker_count        (optional; number of load injectors. Each injector runs the FULL plan unchanged -- workers MULTIPLY load. See (h) -- offer an estimate; ask for the concurrency the plan simulates)
  YAML populated after this step (delta only):
    spec:
      toolConfig:
        jmeter:
          mode: image
          script:
            image: my-registry/jmeter:5.6              # or <+input>
            entrypoint: /test/plan.jmx                 # or <+input>
            loadArgs: proxyHost=10.0.0.1               # omit when blank
            imagePullSecret: my-pull-secret            # omit when Public
          tunables:
            workerCount: 1                             # omit when 0/unset
          properties:                                  # omit entirely when no property overrides are set
            - { key: threads1, value: "100", sendToEngines: true }
            - { key: someProperty, value: "200", sendToEngines: false }
          envVars:                                     # omit entirely when no env vars are set
            - { key: somekey, value: secrets.getValue("datat-api"), secret: true }
            - { key: runtime, value: <+input> }
            - { key: fixed, value: somefixed }
          thresholds:                                  # omit entirely when no thresholds are set
            - { metric: response_time_ms, stat: p95, operator: <, value: 5000, abortOnFail: false }
            - { metric: error_rate_pct, stat: avg, operator: <=, value: 50, abortOnFail: true }
            - { metric: throughput_rps, stat: p99, operator: '>', value: 5000, abortOnFail: false }

Step 7 -- Advanced Options (all tool types; identical for Locust/K6/JMeter):

Step 7a -- Cleanup Policy:
  Ask whether to keep the default -> cleanup_policy='delete' (removes run pods/configmaps/secrets after each execution), or retain them for debugging -> cleanup_policy='retain'. Maps to spec.cleanupPolicy. Mirrors the UI's Advanced Options "Clean-up Load Resources" toggle (ON = delete, OFF = retain).

Step 7b -- Resource Requirements (Kubernetes only; OFF by default -- skip unless the user opts in):
  If the user wants to set CPU/memory limits and requests, ask for any of: limits.cpu, limits.memory, requests.cpu, requests.memory (all optional individually). Pass resources={ limits?: {cpu?, memory?}, requests?: {cpu?, memory?} }. cpu is cores/millicores (e.g. "100m", "0.5", "2"); memory is a whole-byte quantity (e.g. "128Mi", "1Gi", "134217728"). Per resource, requests must not exceed limits. Maps to spec.resources. If the user declines, omit 'resources' entirely.
  YAML populated after Step 7 (delta only):
    spec:
      cleanupPolicy: retain              # 'delete' when omitted/unset
      resources:                         # omitted entirely when the user declines Step 7b
        limits:
          cpu: "0.5"
          memory: 1Gi
        requests:
          cpu: 100m
          memory: 128Mi
Only after the user confirms all of the above (across Steps 1-7) should you call harness_create resource_type=chaos_loadtest. The full input-field reference lives on each field's own description (bodySchema.fields) -- do NOT restate it here.
Returns the created load test, including the full toolConfig echo (script/tunables/options/envVars as stored), serviceReferences, cleanupPolicy, resources, the base64 canonical yaml, createdAt/updatedAt, and an openInHarness deep link.`;
export const descDeleteLoadtest = `Delete a load test instance`;

export const descUpdateLoadtest = `Update fields on an existing load test (PUT -- partial by field, full-replace within a field). Omit a field entirely to leave it unchanged.

- name / description / tags / environment_id / infra_id / target_type / max_duration_sec: simple scalar replace when supplied.
- managed_infra: boolean (optional). Set true to switch to Harness-managed Kubernetes infrastructure (automatically sets target_type='kubernetes', clears stored environment_id/infra_id/service_references, and requires omitting environment_id, infra_id, and non-empty service_references). Set false to switch back to user-owned infrastructure (supply environment_id and infra_id when switching from a managed test). Omit to leave unchanged.
- service_references / variables: replace the ENTIRE list when non-null (a non-null service_references must still be non-empty); there is no per-item merge.
- cleanup_policy / resources: identical top-level spec fields to create -- see their own field descriptions (descLoadtestCleanupPolicy / descLoadtestResources). Not repeated here.
- Editing the script, image, tunables, properties, thresholds, or env vars (toolConfig.<tool>) requires resupplying the FULL desired sub-object -- the backend overwrites toolConfig.<tool> wholesale on any non-null write (no per-field merge server-side, except variables and JMeter's masked-.zip workspace preservation). You have two ways to do this:
  1. Scalar fields (recommended, mirrors create): supply 'tool_type' (Locust/K6/JMeter -- required, NOT itself sent to the API since tool_type is immutable after creation; used only so MCP picks the right builder) plus any of the same scalar fields create accepts (target_url, script_source, script, script_image, script_entrypoint, load_args, image_pull_secret, users, spawn_rate, duration_sec, ramp_up_sec, worker_count, host_url, rps_limit, iterations, env_vars, properties, thresholds). MCP rebuilds the complete toolConfig.<tool> object from these exactly as it does on create -- you must resupply every scalar that should remain set, not just the ones changing. Field-to-path mapping:

${descLoadtestFieldTaxonomy}
  2. 'tool_config' escape hatch: hand-construct the object yourself (e.g. to preserve a JMeter .zip workspace or other advanced shape not covered by scalars). Pass 'tool_type' alongside it so MCP wraps/unwraps consistently with create; omitting 'tool_type' falls back to legacy behavior where 'tool_config' is sent to the API completely as-is (must already be the full \`{ <tool>: {...} }\` wire shape).
- No 'yaml' manifest is sent on update (unlike create) -- the typed JSON fields above (cleanupPolicy, resources, toolConfig) are authoritative since the backend falls back to them whenever no yaml body is supplied.

Returns the updated load test (same shape as harness_get resource_type=chaos_loadtest).`;

export const descListK8sInfra = `List Kubernetes chaos infrastructures in one environment.
Do not call until you have the required filter. Required: filters.environment_id. OpenAPI marks environmentIdentifier optional, but k8s-ifs ListInfra always calls harness.ListInfraURL. An empty environment returns "missing envID", wrapped as HTTP 500 "failed to generate list harness infrastructure url, missing envID". If environment_id is missing, harness_list resource_type=chaos_environment and use the row's identifier. This list is not a project-wide inventory. Infrastructures that can run an experiment, with no environment, are chaos_enabled_infrastructure.
Each row includes identity, environmentID, and infraID. The get path value is the row's identity. infraID can differ from identity. For get, pass identity as resource_id and environmentID as params.environment_id. For create_from_template, infra_ref is environmentID/infraID.
IMPORTANT: Only infrastructures with status=ACTIVE AND isChaosEnabled=true can be used to create chaos experiments.
Supports filtering by status (ACTIVE, INACTIVE, PENDING) and optional inclusion of legacy V1 infrastructures.`;
export const descGetK8sInfra = `Get one Kubernetes chaos infrastructure.
Do not call until you have both required values. Required: resource_id = the row's identity. That is the path value for GET /rest/v2/infrastructure/{identity}. infraID can differ from identity; do not pass infraID as resource_id. Also required: params.environment_id = environmentID. This get reads a v2 record; a legacy row from include_legacy_infra is not returned here. If either value is missing, harness_list resource_type=chaos_k8s_infrastructure. That list requires filters.environment_id because an empty environment returns HTTP 500 "failed to generate list harness infrastructure url, missing envID". Get the environment from harness_list resource_type=chaos_environment.`;

export const descChaosEnabledInfrastructure = `Kubernetes chaos infrastructures that are READY to run experiments — i.e. chaos-enabled AND status=ACTIVE. Every result has isChaosEnabled=true and status=ACTIVE, so no post-filtering is needed.
Backed by a dedicated endpoint (POST /rest/v2/infrastructures/chaos-enabled) that queries the chaos infrastructure store directly, so pagination and total counts reflect ONLY ready-to-use infra (correct totals).
Returns infrastructure details including identity, infraID, name, environmentID, status, infraType, infraScope, and isChaosEnabled. For create_from_template, infra_ref is environmentID/infraID, not infraID alone.
Use chaos_environment list first to get an environmentId, then pass it here to scope to that environment.
WHEN TO USE THIS vs chaos_k8s_infrastructure:
- Use chaos_enabled_infrastructure when the goal is to PICK an infrastructure to run a chaos experiment, or to count/list ONLY infra that can actually run experiments (correct totals).
- Use chaos_k8s_infrastructure for one environment, including infrastructures that are not ready to run an experiment. filters.environment_id is required there: an empty environment returns HTTP 500 "failed to generate list harness infrastructure url, missing envID". That list also has get and check_health. It is not a project-wide inventory. A list with no environment is chaos_enabled_infrastructure.
Supports list only. Filter by environment_id, infra_type (KubernetesV2/All query the V2 chaos store; Kubernetes returns legacy V1), infra_scope, is_ai_enabled, and search. There is no status filter because results are always ACTIVE.`;

export const descListChaosEnabledInfra = `List Kubernetes chaos infrastructures that are ready to run experiments (chaos-enabled AND status=ACTIVE).
chaos_k8s_infrastructure lists one environment and requires filters.environment_id. This list returns only ready-to-use infra, and environment_id is optional.
Returns identity, infraID, name, description, tags, environmentID, status (always ACTIVE), infraType, infraScope, and isChaosEnabled. For create_from_template, infra_ref is environmentID/infraID.
Filter by environment_id, infra_type, infra_scope, is_ai_enabled, and search.`;

export const descChaosEnabledInfraType = `Filter by Kubernetes infrastructure type. 'KubernetesV2' and 'All' query the V2 chaos store; 'Kubernetes' returns legacy V1 infrastructures instead. Omit to return all chaos-enabled V2 infrastructures.`;

export const descInfraScope = `Filter by infrastructure scope: 'NAMESPACE' (chaos limited to a single namespace) or 'CLUSTER' (cluster-wide chaos).`;

export const descInfraAiEnabled = `When true, return only AI-enabled chaos infrastructures; when false, only non-AI-enabled ones.`;

export const descListHubs = `List ChaosHubs (Git-connected repositories containing fault, experiment, probe, and action templates).
Each row's identity is the hub_identity later template calls need. Do not pass the hub name.
The list defaults to the current project. If it is empty, call again with filters.include_all_scope=true. Account and org hubs are hidden otherwise.
Supports search, pagination, and cross-scope inclusion.`;

export const descGetHub = `Get a ChaosHub by its identity.
resource_id is the identity from chaos_hub list, not the display name.
Returns full hub details including repository URL, branch, connector info, template counts, sync status, and metadata.`;

export const descCreateHub = `Create a new ChaosHub in the given Harness scope (account, org, project).
The hub record stores a Git repo and connector reference that provides chaos fault, experiment, probe, and action templates.
connectorRef, repoName, and repoBranch are optional at creation but must be configured (via harness_update) before template operations can be performed on the hub.
The hub identity cannot be 'enterprise-chaoshub' as that is reserved for the default hub.
The target Git repository should contain experiments/ and faults/ directories for template storage.
Returns the created hub details including identity, name, repository info, connector configuration, and template counts.`;

export const descUpdateHub = `Update the editable fields of a ChaosHub (name, description, tags) by its identity.
IMPORTANT: The API uses a replace-all model — all fields are fully replaced, not merged.
Omitted or empty values will overwrite and clear existing data.
To preserve existing description or tags when changing only some fields, fetch the current hub via harness_get first and pass through the values you want to keep.
Returns the updated hub details including identity, name, repository info, and template counts.`;

export const descDeleteHub = `Delete a ChaosHub by its identity.
The hub must have no fault templates, action templates, or probe templates — remove them before deleting.
At least one hub must remain after deletion. The default Enterprise ChaosHub cannot be deleted.
Returns a success message on completion.`;

export const descListFaults = `List chaos faults`;
export const descGetFault = `Get chaos fault details`;

export const descListFaultTemplates = `List chaos fault templates from chaos hubs.
Returns a paginated list of fault templates with identity, name, description, tags, revision, type, infrastructure, hub identity, and audit info.
Supports filtering by hub, type, infrastructure, category, tags, search, sort, enterprise flag, and cross-scope inclusion.`;

export const descGetFaultTemplate = `Get detailed info about a chaos fault template by identity.
Returns full template including name, identity, description, tags, type, infrastructure, revision, spec, and variable definitions.
Requires hub_identity (chaos hub that owns the template). Optional: revision (specific version; omit for latest).`;

export const descDeleteFaultTemplate = `Delete a chaos fault template by identity.
Requires hub_identity to identify which chaos hub owns the template.
Returns a success confirmation on completion.`;

export const descListApplicationMaps = `List chaos application maps in the project.
Returns a paginated list with name, identity, environmentRef, infrastructureId, status, resiliency scores, recent experiment runs, and audit info.
Supports filtering by environment_id, infra_id, search (name substring), and the boolean toggles all (include archived) and minimal (lightweight projection).`;

export const descGetApplicationMap = `Get a single chaos application map by identity.
environment_id and infra_id MUST be passed via params — the backend composes its Mongo lookup as {identity, infra_id, environment_ref} (composite key); missing either yields HTTP 500 with a "mongo: no documents in result" message (de facto required, not validation-enforced).
Returns the application map plus its eBPF-derived connections and per-service resiliency metadata (averageResiliencyScore, resiliencyCoverage).`;

export const descAppMapSearch        = `Substring match on application-map name (case-insensitive). Optional.`;
export const descAppMapEnvironmentId = `Harness environment identifier scoping the map. Optional for list (filters results); required for get.`;
export const descAppMapInfraId       = `Chaos infrastructure identifier (chaos_k8s_infrastructure.identity) scoping the map. Optional for list (filters results); required for get.`;
export const descAppMapAll           = `When true, include archived/soft-deleted application maps. Default: false.`;
export const descAppMapMinimal       = `When true, return a lightweight projection (omit heavy fields like recent runs / resiliency arrays). Default: false.`;

export const descListGuardConditions = `List ChaosGuard conditions.
Conditions define the infrastructure, fault, and application constraints that ChaosGuard rules evaluate against chaos experiments.
Returns a paginated list. Each row's conditionId is the id to pass as condition_id on get and as condition_ids on a chaos_guard_rule. Rows also include name, description, infraType, faultSpec, associated rules, tags, and audit info.
Supports filtering by infrastructure type, tags, search, sorting, and pagination.`;
export const descGetGuardCondition = `Get a ChaosGuard condition by its identifier.
Returns the full condition details including infrastructure type, fault specifications, K8s/machine specs, associated rules, and tags.`;
export const descDeleteGuardCondition = `Delete (soft-delete) a ChaosGuard condition by its identifier.
The condition is marked as removed and will no longer appear in listings or be evaluated by rules.
Returns a JSON object with success status and message.`;

export const descListGuardRules = `List ChaosGuard governance rules.
ChaosGuard rules define security policies that control when and how chaos experiments can run, including user group restrictions, time windows, and conditions.
Returns a paginated list. Each row's ruleId is the id for get and update. Rows also include name, description, conditions, time windows, userGroupIds, isEnabled, and audit info.
Supports filtering by infrastructure type, tags, search, sorting, and pagination.`;
export const descGetGuardRule = `Get a ChaosGuard rule by its identifier.
Returns the full rule details including name, description, conditions, time windows, user group restrictions, and enabled status.`;
export const descDeleteGuardRule = `Delete (soft-delete) a ChaosGuard rule by its identifier.
The rule is marked as removed and will no longer appear in listings or be enforced.
Returns a JSON object with success status and message.`;

export const descListProbeTemplates = `List chaos probe templates.
Returns a paginated list of templates with identity, name, type, infrastructureType, revision, probeProperties, runProperties, and audit info.
Supports filtering by hub, infrastructure type, probe entity type, search, and pagination.`;
export const descGetProbeTemplate = `Get detailed info about a chaos probe template by identity.
Returns the template data including type, probeProperties, runProperties, variables, revision, and audit info.
IMPORTANT: When fetching templates from the Enterprise ChaosHub (hub_identity = "enterprise-chaoshub"), you MUST omit the hub_identity parameter entirely (do not pass it, or pass it as empty string). The backend resolves Enterprise ChaosHub templates automatically when hub_identity is absent. Passing "enterprise-chaoshub" explicitly will return an error. This applies only to the Enterprise ChaosHub; for custom user-created hubs, hub_identity must be provided.
If a GET request for a template unexpectedly returns "no documents in result" and you provided hub_identity, retry the same request without hub_identity.`;

export const descDeleteProbeTemplate = `Delete a chaos probe template by its identity. Requires hub_identity.
When revision is 0 or not provided, all revisions are deleted.
Cannot delete from the Enterprise ChaosHub. The template must not be referenced by any experiment templates.
Returns {"deleted":true} or {"deleted":false} on success.`;

export const descListActionTemplates = `List chaos action templates.
Returns a paginated list of templates with identity, name, type, infrastructureType, revision, actionProperties, runProperties, and audit info.
Supports filtering by hub, infrastructure type, action entity type, search, and pagination.`;
export const descGetActionTemplate = `Get detailed info about a chaos action template by identity.
Returns the template data including type, actionProperties, runProperties, variables, revision, and audit info.
IMPORTANT: When fetching templates from the Enterprise ChaosHub (hub_identity = "enterprise-chaoshub"), you MUST omit the hub_identity parameter entirely (do not pass it, or pass it as empty string). The backend resolves Enterprise ChaosHub templates automatically when hub_identity is absent. Passing "enterprise-chaoshub" explicitly will return an error. This applies only to the Enterprise ChaosHub; for custom user-created hubs, hub_identity must be provided.
If a GET request for a template unexpectedly returns "no documents in result" and you provided hub_identity, retry the same request without hub_identity.`;
export const descDeleteActionTemplate = `Delete a chaos action template by its identity. Requires hub_identity.
When revision is 0 or not provided, all revisions are deleted.
The template must not be referenced by any experiment templates. Cannot delete the default revision when targeting a specific revision.
Returns {"deleted":true} or {"deleted":false} on success.`;

export const descListHubFaults = `List faults available in ChaosHubs.
Returns fault details including name, category, infrastructure type, permissions required, and platform support.
Also returns fault category counts for each infrastructure type.
Supports filtering by hub, infrastructure type, category, permissions, and search.`;

export const descListChaosEnvironments = `List Harness environments available for chaos experiments.
Returns a paginated list of environments with their identifier, name, type (Production/PreProduction), and timestamps.
Use the environment identifier with chaos_k8s_infrastructure list to find available infrastructure within that environment.
Supports search by name and sort by lastModifiedAt or name.`;

export const descListRecommendations = `List chaos recommendations`;
export const descGetRecommendation = `Get chaos recommendation details`;

export const descListRisks = `List risks (GET /v3/risks). Optional filters: search (name and identity), tags, category (Availability, Performance, Dependency, Resilience, Config), infrastructure (one infrastructure type), include_all_scope, sort_field (name, lastUpdated, createdAt), sort_ascending. Page is 0-based, limit defaults to 15. Items include identity, name, category, and supportedInfra.`;
export const descGetRisk = `Get one risk by risk_id (GET /v3/risks/{identity}). Returns identity, name, description, tags, category, supportedInfra, and isDefault.`;

// ── Scanned Risks / Risk Rules / Risk Scans (chaos-manager v3) ────────

export const descScannedRisk = `A risk finding detected by a chaos risk scan against a service's application manifest.
Read-only: scanned risks are produced by the risk-scan analysis pipeline (written by the rt-agent), not created manually via this API.
Each scanned risk records the offending risk rule, severity (Critical/High/Medium/Low), validation type (Confirmed/Passive), the target service, and a fingerprint that de-duplicates the same risk across scans.
Supports list and get, plus execute actions: 'occurrences' (per-scan detection history for one scanned risk) and 'summary_by_service' (aggregated risk counts per target service).
Use chaos_risk_scan to discover scans that produce these findings, and chaos_risk_rule to inspect the rule (via riskRuleId) that flagged each finding.`;

export const descChaosRiskRule = `A chaos risk rule: a check that flags a resilience risk a chaos experiment can prove.
Each rule carries a severity, category, data source (ApplicationManifest or SourceCode), a prompt spec (do/dont/outcome), and the chaos faults (spec.faults) that prove the risk for SourceCode and ApplicationManifest rules.
System rules (isSystem=true) are synced from the ChaosHub and cannot be modified. Custom rules are account-scoped for SourceCode and ApplicationManifest, and support create, update and delete. Do not pass org or project; the rule is stored with the account id and empty org and project.
Custom rule identities are a slug of lowercase letters, digits and hyphens (1-64 characters, starting and ending with a letter or digit) with no required prefix for either data source, naming a generic failure mode, never a repo, file or service (e.g. retry-without-backoff). An account can hold at most 100 custom rules per data source.
spec.includeInPassiveScan opts a custom rule into passive scans. Omit it or set false to store the rule without using it there. System rules ignore the flag.
Supports list and get for every rule. Use the rule identity as riskRuleId when filtering scanned_risk findings.`;

export const descChaosRiskScan = `A chaos risk scan: an analysis run that inspects services (from a pipeline execution, a service-discovery agent, or a source code repository) and produces risk findings (scanned_risk).
Supports full CRUD (create, get, list, update, delete) plus execute actions: 'retry' (re-run an errored scan), 'abort' (stop a running scan), 'report' (full findings report), 'report_download' (signed PDF URL), 'heatmap' (services vs risk-rules matrix), and 'submit_findings' (submit externally analysed CodeRepository or CIRiskScan findings).
scanType is PipelineExecution, DiscoveryAgent, CodeRepository, or CIRiskScan. The matching source must be supplied on create. DiscoveryAgent is an infrastructure scan. PipelineExecution is a pipeline scan. A service-onboarding scan is chaos_onboarding trigger_risk_scan, not this create. CodeRepository and CIRiskScan scans use detectionMethod External and complete when their findings are submitted.`;

// Scanned Risk operation descriptions
export const descListScannedRisks = `List risk findings detected by chaos risk scans. Supports filtering by severity, risk rule, validation type, target service, environment/agent, tags, time range, and free-text search.`;
export const descGetScannedRisk = `Get a single scanned risk finding by its identity.`;
export const descListScannedRiskOccurrences = `List all occurrences (per-scan detections) of a single scanned risk. Each occurrence carries evidence, remediation, resilience-testing recommendations, and the scan that detected it. Keyed by the scanned risk identity.`;
export const descSummarizeScannedRisksByService = `Aggregate scanned-risk counts (total, critical, high, medium, low) per target service. Not keyed by a single risk — returns a paginated list of services with their risk breakdown. Supports service-type, environment/agent, and time-range filters.`;

// Risk Rule operation descriptions
export const descListRiskRules = `List chaos risk rules for the account. Supports the filters data_source, is_system, custom_only, include_in_passive_scan, tags, and search (free text). custom_only=true returns this account's custom rules. A list without custom_only also includes system rules. include_in_passive_scan=true with is_system=true returns every system rule. With custom_only=true it returns only custom rules that opted into the passive scan. Alone it returns every system rule plus this account's opted-in custom rules.`;
export const descGetRiskRule = `Get a single chaos risk rule by its identity.`;
export const descCreateRiskRule = `Create an account-scoped custom risk rule for SourceCode or ApplicationManifest. Requires identity, name, severity, category and spec {dataSource, faults, prompt {do, dont, outcome}}. identity is a lowercase slug (1-64 characters, no leading or trailing hyphen) with no required prefix for either data source. dataSource defaults to ["SourceCode"] when omitted; set ["ApplicationManifest"] for a manifest rule. spec.includeInPassiveScan defaults to false; set it true to use the rule in passive scans. The account id is stored on the rule; org and project stay empty. Fails when the account already holds 100 custom rules for that data source. A 409 whose body has matches means an existing custom or system rule already covers this failure mode: show the matches and their reasons, and create again with confirmNewRule true only if the user wants a separate rule.`;
export const descUpdateRiskRule = `Replace the mutable fields of a custom risk rule (name, description, tags, severity, category, spec). This is a full replace: omitting description or tags clears them, and spec is stored exactly as sent, so omitting spec.includeInPassiveScan sets it to false and takes the rule out of passive scans. Omitting spec.dataSource is rejected. Call harness_get first and resupply the current description, tags, spec.dataSource and spec.includeInPassiveScan to keep them. System rules cannot be updated.`;
export const descDeleteRiskRule = `Delete a custom risk rule by its identity. System rules cannot be deleted.`;

// Risk Rule create/update body descriptions
export const descBodyRiskRuleCreate = `Custom risk rule payload. identity, name, severity, category and spec are required.`;
export const descBodyRiskRuleUpdate = `Custom risk rule payload. Replaces name, description, tags, severity, category and spec; all of name, severity, category and spec are required. Omitting description or tags clears them. Omitting spec.dataSource is rejected. Omitting spec.includeInPassiveScan sets it to false, which removes the rule from passive scans; resupply the current spec.dataSource and spec.includeInPassiveScan from harness_get to keep them.`;
export const descRiskRuleIdentity = `Rule identity: a slug of lowercase letters, digits and hyphens, 1-64 characters, starting and ending with a letter or digit, with no required prefix for SourceCode or ApplicationManifest (e.g. retry-without-backoff).`;
export const descRiskRuleName = `Human-readable rule name (at most 128 characters).`;
export const descRiskRuleDescription = `What the failure mode is and why it hurts resilience (at most 2000 characters).`;
export const descRiskRuleTags = `Optional tags (at most 10).`;
export const descRiskRuleSeverity = `One of: Critical, High, Medium, Low. Critical is reserved for failures that take a whole service down on a single dependency fault.`;
export const descRiskRuleCategory = `One of: Availability, Performance, Dependency, Resilience, Config.`;
export const descRiskRuleSpec = `Rule spec: { dataSource: ["SourceCode"] or ["ApplicationManifest"], includeInPassiveScan: false, faults: [allowlisted chaos fault ids such as pod-network-latency, pod-http-status-code, pod-delete], prompt: { do: [signals], dont: [mitigations that make a signal a non-finding], outcome: [hypothesis with fault and probe signal] } }. On create, dataSource defaults to ["SourceCode"]. Update requires spec.dataSource; omitting it is rejected. includeInPassiveScan defaults to false: the rule is stored and left out of passive scans. Set it true when a scan creates the rule so findings for it can be submitted. System rules ignore the flag. faults, prompt.do and prompt.outcome must be non-empty; prompt.dont is optional. Each prompt list holds at most 10 entries of at most 500 characters.`;
export const descRiskRuleCustomOnly = `When true, return only this account's custom risk rules. System rules are omitted.`;
export const descRiskRuleIncludeInPassiveScan = `When true, a custom rule is returned only if its spec.includeInPassiveScan is true; a rule stored with false or without the flag is left out. With is_system, system rules are unchanged. With custom_only, only opted-in custom rules are returned. Alone, every system rule plus this account's opted-in custom rules.`;

// Risk Scan operation descriptions
export const descListRiskScans = `List chaos risk scans. Supports filtering by scan type, status, pipeline/agent/environment identity, repo_url (CodeRepository and CIRiskScan), tags, time range, and free-text search. For a CIRiskScan baseline, pass filters scan_type CIRiskScan and repo_url. Skip and baseline are per source.codeRepository.scope (branch, commit, pullRequest). A commit or pullRequest scan is never the baseline for a branch scan. A pullRequest skip matches PR number, head SHA, and base SHA.`;
export const descGetRiskScan = `Get a single chaos risk scan by its identity.`;
export const descCreateRiskScan = `Create a chaos risk scan. Requires identity, name, scanType, and source.
scanType DiscoveryAgent with source.discoveryAgent { agentIdentity, environmentIdentity } is an infrastructure scan. It moves chaos_onboarding stats.infrastructureScans.
scanType PipelineExecution with source.pipeline { pipelineIdentity, pipelineExecutionID } is a pipeline scan. Onboarding a pipeline so it can be scanned is chaos_pipeline_onboarding, not this call.
scanType CodeRepository uses source.codeRepository { repoURL, commitSHA, branch, provider, linkedServices }. Those scans are created with detectionMethod External and wait for submit_findings. An on-demand code scan may omit commitSHA; it is stored QUEUED until update sets ANALYSING and the commit.
scanType CIRiskScan uses the same source.codeRepository object. scope pullRequest also requires pullRequestNumber, targetBranch, and baseSHA (the merge-base of the target branch and HEAD). CIRiskScan may omit commitSHA until submit_findings. Tag each finding ciRange:pullRequest. detectionMethod defaults to External.
This does not advance a chaos_onboarding service step. That scan is trigger_risk_scan.`;
export const descSubmitRiskScanFindings = `Submit externally analysed findings for a CodeRepository or CIRiskScan risk scan and complete it. The scan must already be ANALYSING. Each finding references a SourceCode risk rule; severity, category and rule name are taken from the rule. At most 100 findings per scan. Include commitSHA when the scan was created without one. A CI pull request scan tags findings ciRange:pullRequest. An empty findings array plus commitSHA records a skip.`;
export const descBodySubmitRiskScanFindings = `Findings payload: { findings: [{ riskRuleId, riskName, description, impact, module, evidence: [..], remediation: [..], resilienceTestingRec: [.. must name a fault from the rule ..], codeLocations: [{ file, startLine, endLine, snippet }] (1-5), tags?: ciRange:commit|pullRequest }], commitSHA? }. commitSHA is the HEAD SHA, required when the scan was created without one.`;
export const descRiskScanFindings = `Array of findings. Each needs riskRuleId, riskName, evidence, remediation, resilienceTestingRec and 1-5 codeLocations with a verbatim snippet at the scanned commit. module is the repository-relative module path ('.' for the root).`;
export const descRiskScanDetectionMethod = `Detection method. AI (default) for PipelineExecution and DiscoveryAgent scans; External for CodeRepository and CIRiskScan scans (the default for both).`;
export const descUpdateRiskScan = `Update a chaos risk scan's name, description, tags, source, status, or errorMessage. On a QUEUED or ANALYSING External CodeRepository or CIRiskScan, source may fill codeRepository (repoURL, branch, commitSHA, scope, pullRequestNumber, targetBranch, baseSHA) and status may move QUEUED to ANALYSING, or either status to ERRORED with errorMessage.`;
export const descDeleteRiskScan = `Delete a chaos risk scan by its identity.`;
export const descRetryRiskScan = `Retry an errored chaos risk scan by its identity.`;
export const descAbortRiskScan = `Abort a running chaos risk scan by its identity.`;
export const descGetRiskScanReport = `Get a comprehensive report for a risk scan: scan details plus all scanned risks with embedded occurrences and a summary. Keyed by scan identity.`;
export const descGetRiskScanReportDownload = `Get a signed URL to download the risk scan report PDF. Keyed by scan identity.`;
export const descGetRiskScanHeatmap = `Get the risk-detection heatmap for a scan: a matrix of services vs risk rules showing which risks were detected, with severity and status per cell. Supports search and pagination. Keyed by scan identity.`;

// Risk Scan create body descriptions
export const descBodyRiskScanCreate = `Risk scan creation payload. Provide identity, name, scanType, and the source object matching the scanType.`;
export const descBodyRiskScanUpdate = `Risk scan update payload. All fields optional; only provided fields are changed. On a QUEUED or ANALYSING External CodeRepository or CIRiskScan, source may patch codeRepository fields (repoURL, commitSHA, scope, pullRequestNumber, targetBranch, baseSHA, branch) in place. status moves QUEUED to ANALYSING, or QUEUED or ANALYSING to ERRORED. errorMessage is the reason stored with ERRORED.`;
export const descRiskScanIdentity = `Unique identifier (slug) for the risk scan.`;
export const descRiskScanName = `Human-readable name of the risk scan.`;
export const descRiskScanDescription = `Optional description of the risk scan.`;
export const descRiskScanTags = `Optional list of tags for the risk scan.`;
export const descRiskScanType = `Origin of the scan. One of: PipelineExecution, DiscoveryAgent, CodeRepository, CIRiskScan.`;
export const descRiskScanSource = `Source object identifying what triggered the scan. Use { pipeline: { pipelineIdentity, pipelineExecutionID } } for PipelineExecution, { discoveryAgent: { agentIdentity, environmentIdentity } } for DiscoveryAgent, or { codeRepository: { repoURL (host/org/repo), commitSHA, branch, provider, scope, pullRequestNumber, targetBranch, baseSHA, linkedServices: [{ module, chaosServiceIdentity }] } } for CodeRepository and CIRiskScan. An on-demand CodeRepository scan and a CIRiskScan may omit commitSHA until update or submit_findings. CIRiskScan with scope pullRequest also sets pullRequestNumber, targetBranch, and baseSHA. A code scan stores both branch and commitSHA once they are known. The next scan of that repo and branch diffs from that commit instead of reading the whole tree.`;

// Scanned Risk / Risk Scan filter field descriptions
export const descScannedRiskSeverity = `Filter by severity. Comma-separated. Values: Critical, High, Medium, Low.`;
export const descScannedRiskRuleId = `Filter by the risk rule identity that flagged the finding.`;
export const descScannedRiskValidationType = `Filter by validation type. Values: Confirmed, Passive.`;
export const descScannedRiskServiceIdentity = `Filter by target service identity. Comma-separated.`;
export const descScannedRiskScanType = `Filter by scan type of the detecting scan.`;
export const descRiskEnvironmentIdentity = `Filter by environment identity.`;
export const descRiskAgentIdentity = `Filter by service-discovery agent identity.`;
export const descRiskPipelineIdentity = `Filter by pipeline identity.`;
export const descRiskRepoURL = `Filter CodeRepository and CIRiskScan by normalised repository URL (host/org/repo, no scheme).`;
export const descRiskScanStatus = `Filter by scan status. Values: QUEUED, PENDING, COLLECTING, ANALYSING, REPORTING, COMPLETED, ERRORED, ABORTED. Pass the value as status; queued is accepted and sent as QUEUED.`;
export const descRiskSearch = `Free-text search by name.`;
export const descRiskSortField = `Field to sort by.`;
export const descRiskSortAscending = `Sort ascending when true, descending when false.`;
export const descRiskTags = `Filter by tags. Comma-separated.`;
export const descRiskIncludeAllScope = `Include entities from all scopes (account/org/project) accessible to the caller.`;
export const descRiskStartTime = `Filter by start of a time window (epoch millis).`;
export const descRiskEndTime = `Filter by end of a time window (epoch millis).`;
export const descRiskRuleDataSource = `Filter risk rules by data source: ApplicationManifest or SourceCode.`;
export const descRiskRuleIsSystem = `When true, return only system (built-in) risk rules.`;
export const descHeatmapSearch = `Free-text search to filter services shown in the heatmap.`;

// ── Action Descriptions ──────────────────────────────────────────────

export const descRunExperiment = `Trigger a new chaos experiment run. This is an action — it starts execution.
Returns notifyId, experimentRunId, experimentId, and experimentName.

Step 0 — Inspect the action contract FIRST:
  Call harness_describe with resource_type=chaos_experiment and look at the run execute action. It lists every accepted input field (inputset_identity, runtime_inputs, experiment_variables, tasks, is_identity) with type and description. Do NOT skip this step — it is the source of truth for what the action accepts, and is how you discover knobs like is_identity (controls slug vs UUID lookup for experiment_id).

IMPORTANT: You MUST follow this workflow before triggering a run. Do NOT skip steps or auto-fill values.

Step 1 — Discover runtime variables:
  Call harness_list resource_type=chaos_experiment_variable with resource_id=<experiment_id> to list the experiment's runtime inputs.
  If no variables are returned, the experiment needs no overrides — skip to Step 4.
  If variables exist, show them to the user (name, type, default value) and proceed to Step 2.

Step 2 — Check for saved input sets:
  Call harness_list resource_type=chaos_input_set with experiment_id=<experiment_id>.
  If input sets exist, present them to the user as reusable presets (show identity, name, description).
  If none exist, skip to Step 3.

Step 3 — User chooses how to provide runtime values (one of four paths):

  (a) Use a saved input set as-is:
      User selects an input set from Step 2.
      Pass inputset_identity=<selected identity> in the request body. Do NOT pass runtime_inputs.
      The backend fetches the stored values and applies them.

  (b) Use a saved input set as a starting point, then modify some values:
      Fetch the selected input set via harness_get resource_type=chaos_input_set (with experiment_id and inputset_id).
      Parse its spec field — format: { experiment: [{name, value}], tasks: { taskName: [{name, value}] } }.
      Show the values to the user and let them change the ones they want to override.
      Send the MERGED result as experiment_variables/tasks (or runtime_inputs) in the request body.
      Do NOT pass inputset_identity — the backend ignores it when runtime_inputs is present.

  (c) Provide all values manually:
      User supplies values for each variable from Step 1.
      Pass them via experiment_variables and/or tasks (or runtime_inputs). Do NOT pass inputset_identity.

  (d) No overrides needed:
      User confirms they want to run with defaults. Send an empty body {}.

PRIORITY RULE: runtime_inputs (or experiment_variables/tasks) and inputset_identity are MUTUALLY EXCLUSIVE.
If runtime_inputs is present in the body, inputset_identity is silently ignored by the backend — there is no merge.
Never pass both. If the user wants to start from an input set but change some values, use path (b) above.

Step 4 — Trigger the run:
  Call harness_execute resource_type=chaos_experiment action=run with the experiment_id and chosen body.

Step 5 — Poll for results:
  Use chaos_experiment_run get with the returned experimentRunId to check status and resiliency score.
  Poll periodically until phase is Completed, Completed_With_Error, Stopped, or Error.`;
export const descEnableProbe = `Enable or disable a chaos probe. Pass is_enabled=true to enable, false to disable.
Use is_bulk_update=true to enable/disable across all experiments that reference this probe.
Default (system) probes cannot be enabled or disabled.`;
export const descVerifyProbe = `Mark a chaos probe as verified or unverified. Verified probes are trusted and validated for use in experiments.
Pass verify=true to verify, false to unverify. Default (system) probes cannot be verified or unverified.`;

export const descRecommendApmProbe = `Recommend APM queries for a chaos apmProbe from a natural-language check (POST /v3/probes/apm/recommendations). This is a read: it does not create a probe.

Required workflow — pause after each step; never auto-pick:
1. ASK the user to pick an APM connector. harness_list resource_type=connector include_all_connectors_available_at_scope=true with type in {Prometheus, Dynatrace, AppDynamics, SignalFX, NewRelic, Datadog, Splunk} (or category=MONITORING). Show name, identifier, type, scope. Scoped connector_ref: account.{id} | org.{id} | project bare id. GCP Cloud Monitoring: send gcp.service_account_key_ref (+ optional gcp.project_id) instead of a connector.
2. ASK for the check as prompt (e.g. "checkout error rate stays under 1% for five minutes"). Optional: service_id (chaos_service identity) so ranking can filter to that workload; top_k 1-10 (default 3); connector_refs[].queries to rank a named subset.
3. Call this action. Show each result's rank, expression, reason, direction (and aggregation / resultField / query.applicationName when present). ASK the user to pick ONE (or to list_apm_queries / supply their own query).
4. Create with action=create_apm using connector_ref (or gcp), query=the pick's expression, name, direction, and vendor fields from the pick.

Do not invent queries. 405 means APM recommendations are disabled for the account.`;

export const descListApmProbeQueries = `List the metrics/queries an APM connector exposes (POST /v3/probes/apm/queries). No prompt and no ranking.

ASK the user to pick a connector first (same picker as recommend_apm). Then call with connector_ref or connector_refs (1-5). Show id, name, expression, kind. Responses cap queries per connector (default 50, max 200 via limit); truncated=true means continue with offset=nextOffset until all pages are read. ASK the user to pick a query, or accept a user-supplied query, then create_apm.`;

export const descRecommendApmComparator = `Sample an existing connector-backed APM probe and recommend a comparator without changing the probe. Requires the account's APM recommendations feature and SRM sampling. Show the operator, threshold, source (llm, baseline, or input), and reasoning or fallback. If the result is <+input>, explain that no fixed threshold was calculated. A 405 means APM recommendations are disabled for the account.`;

export const descCreateApmProbe = `Create apmProbe(s) from a chosen APM query (POST /v3/probes/apm/create). Prefer this over harness_create when the user picked a connector.

Required: connector_ref (or gcp) + query + name (slug [a-z0-9-]+). query is the recommendation expression, a catalogue expression, or a user-supplied query in the vendor language (PromQL, DQL, NRQL, Datadog metrics, SPL, AppDynamics path).
Send back from a recommendation when present: direction, aggregation (Dynatrace mean|max|min|last), resultField (New Relic / Splunk Enterprise), applicationName (AppDynamics). Optional: probe_id (defaults to name), description, tags, lookback, duration_in_min, infrastructure_type (default Kubernetes), comparator (omit to let the server compute it from recent values), run_properties.
Preview the payload and wait for explicit confirmation. Body may be one probe object or probes: []. Max 25 per call.`;

export const descBodyRecommendApm = `APM query recommendation body. Scope is the query string only (do not send accountId/orgId/projectId).`;
export const descBodyListApmQueries = `APM query catalogue body. Scope is the query string only.`;
export const descBodyRecommendApmComparator = `Existing APM probe and optional sampling lookback. Scope is the query string only.`;
export const descApmComparatorProbeId = `Existing APM probe identifier (probe_id is also accepted). Discover via harness_list resource_type=chaos_probe with entity_type=apmProbe.`;
export const descBodyCreateApm = `APM probe create body. One probe object or { probes: [...] }. Scope is the query string only.`;
export const descApmConnectorRef = `Scoped Harness connector id: account.{identifier}, org.{identifier}, or the project-level identifier. Discover via harness_list resource_type=connector include_all_connectors_available_at_scope=true.`;
export const descApmConnectorRefs = `1-5 connectors. Each entry is a string connector_ref or { connector_ref, queries? } (queries filters the catalogue to those metric/query names). Send either connector_ref or connector_refs, not both.`;
export const descApmListConnectorRefs = `1-5 connector references as strings. Send either connector_ref or connector_refs, not both.`;
export const descApmPrompt = `Natural-language check the probe should enforce, e.g. "checkout error rate stays under 1% for five minutes".`;
export const descApmTopK = `How many recommendations to return per connector (1-10, default 3).`;
export const descApmServiceId = `Optional chaos_service identity. The server loads discovery spec so ranking can filter to that workload.`;
export const descApmGcp = `GCP Cloud Monitoring target when there is no Harness connector. { service_account_key_ref (required), project_id? }.`;
export const descApmQueryLimit = `Max queries to return per connector after listing (default 50, max 200). totalQueries is the full catalogue size.`;
export const descApmQueryOffset = `Zero-based query offset per connector (default 0). When truncated=true, pass the result's nextOffset to retrieve the next page.`;
export const descApmQuery = `Vendor query to put on the probe: recommendation expression, catalogue expression, or a user-supplied PromQL/DQL/NRQL/Datadog/SPL/AppDynamics path.`;
export const descApmProbeName = `Probe name/slug: lowercase letters, digits, hyphens ([a-z0-9-]+).`;
export const descApmProbeId = `Probe identity. Defaults to name.`;
export const descApmDirection = `upper (must stay at or below — errors, latency, CPU) or lower (must stay at or above — throughput, availability). Send the recommendation's direction.`;
export const descApmAggregation = `Dynatrace only: mean (default), max, min, or last.`;
export const descApmResultField = `Required for New Relic (queryMetric) and Splunk Enterprise (fieldToFetch). Use the recommendation's resultField.`;
export const descApmApplicationName = `Required for AppDynamics. Use the recommendation's query.applicationName.`;
export const descApmLookback = `Sampling window as a duration, e.g. "1h" (server default, usually 1h; range 5m-24h and at least the probe's metric window).`;
export const descApmDurationInMin = `Lookback minutes for vendors that take one (default 5).`;
export const descApmComparator = `Optional ComparatorTemplate { type, criteria, value }. Omit to let the server compute it.`;
export const descApmCreateProbes = `Optional array of probe objects when creating more than one. Each item has the same fields as a single-probe body.`;

export const descCreateFromTemplate = `Creates and launches a new chaos experiment from an existing experiment template.

Do not call until you have every required field. Required: template_id, params.hub_identity, name, identity, and infra_ref as environmentID/infraID (or infra_id plus environment_id). If template_id or hub_identity is missing, harness_list resource_type=chaos_experiment_template (hub_identity comes from harness_list resource_type=chaos_hub). If environment_id is missing, harness_list resource_type=chaos_environment. If infra_id or infra_ref is missing, harness_list resource_type=chaos_k8s_infrastructure with that environment_id. name and identity come from the user. Do not call this action until all of these are set.

IMPORTANT: You MUST NOT auto-select, assume, or pre-fill any value on behalf of the user.
At every step below, you MUST display the available options and wait for explicit user confirmation before proceeding.
NOTE: based on your previous user activies still don't assume their org/project/hub/template etc, they might would want to chose a different everytime. 

Required workflow — follow in order, pausing for user input after each step:

Step 1 — Select a hub:
  If the user has already specified a hub_identity, confirm before proceeding.
  Otherwise call harness_list resource_type=chaos_hub, show the list, and wait for them to pick one.

Step 2 — Select an experiment template:
  If the user has already specified a template_id, confirm before proceeding.
  Otherwise call harness_list resource_type=chaos_experiment_template filtered by hub_identity from Step 1,
  show the list, and wait for them to pick one. Note the template's infraType.

Step 2.5 — Discover template inputs (optional but recommended):
  Call harness_execute resource_type=chaos_experiment_template action=get_variables to surface required runtime inputs.

Step 3 — Select an environment:
  Call harness_list resource_type=chaos_environment. Show the full list and wait for the user to pick one.
  Do NOT choose an environment yourself even if only one exists.

Step 4 — Select an infrastructure:
  Call harness_list resource_type=chaos_k8s_infrastructure with filters: { environment_id: "<environmentId from Step 3>" }.
  environment_id is required on that list. Optionally filter by infraType from Step 2. Show the list and wait for the user to pick one.
  Only infrastructures where status=ACTIVE AND isChaosEnabled=true are valid.
  If the user picks one that is inactive or has isChaosEnabled=false, tell them it cannot be used and ask them to choose again.
  Do NOT choose an infrastructure yourself.

Step 5 — Collect experiment details:
  Ask the user for a name and identity for the new experiment.
  Do NOT generate or assume a name without asking.
  Both must match ^[a-z][a-z0-9-]*[a-z0-9]$.

Only after all five steps are confirmed by the user should you call harness_execute action=create_from_template.
The infraId is automatically prefixed with environmentId if needed (pass infra_id + environment_id separately).
Use import_type to control linking: 'LOCAL' (copy into project, default) or 'REFERENCE' (keep live link to hub).
Returns the created experiment details including id, identity, name, infraType, infraId, and manifest.

INPUT FIELDS (pass via body or top-level params):
  template_id (string, required): Template identity to launch from (path param).
  hub_identity (string, required): ChaosHub identity from the template list row's hubIdentity. Pass it as params.hub_identity.
  revision (string): Template revision (e.g. "v1"). Omit for default revision.
  account_id (string): Harness account identifier. Filled from the configured account when omitted. Pass it only to override that account.
  org_id (string): Organization identifier. If provided, must match query param scope.
  project_id (string): Project identifier. If provided, must match query param scope.
  name (string, required): Display name for the new experiment.
  identity (string, required): Unique identity for the new experiment (not the template).
  infra_ref (string, required): Infrastructure ref as "environmentId/infraId". Or pass infra_id + environment_id separately.
  infra_id (string): Infrastructure ID. Combined with environment_id into environmentID/infraID. A bare infra_id is rejected.
  environment_id (string): Environment ID — required with infra_id when infra_ref is not already environmentID/infraID.
  import_type (string, required): "LOCAL" (copy, default) or "REFERENCE" (linked to hub template).
  description (string): Experiment description.
  tags (string[]): Experiment tags.

ERRORS:
  400: Missing required fields (account_id, identity, infra_ref, import_type) or scope identifier mismatch between query params and body.
  401: Unauthorized — invalid user or insufficient permissions.
  500: Internal server error.

NOTES:
  - The "identity" field is for the NEW experiment being created, not the template (template is identified by template_id).
  - Scope query params and the body account, org, and project are filled from the configured scope when omitted. Pass hub_identity as params.hub_identity. Pass infra_ref as environmentID/infraID, or pass infra_id and environment_id and they are joined.
  
 Note: If user wants to create an experiment from scratch (without using a template), use the create_experiment action on chaos_experiment. 
  `;

export const descListRevisions = `List revision history for a template.
Returns all revisions with their identifiers, timestamps, and change descriptions. Use to track template evolution or find a specific revision for comparison.
Pass via params (NOT body): template_id (path — template identity, required), hub_identity (query — optional; pass it when the list row has hubIdentity).`;

export const descListExperimentTemplateRevisions = `List revision history for an experiment template.
Returns all revisions with their identifiers, timestamps, and change descriptions. Use to track template evolution or find a specific revision for comparison.
Pass via params (NOT body): template_id (path — template identity, required), hub_identity (query — optional; pass it when the list row has hubIdentity).`;

export const descGetVariables = `Get the input variables defined in a template.
Returns variable definitions including names, types, default values, and descriptions. Use before create_from_template to discover required inputs.
Pass via params (NOT body): template_id (path — template identity, required), hub_identity (query — hub the template belongs to, required), revision (query — specific version, optional; omit for default/latest).`;

export const descGetYaml = `Get the full YAML representation of a template.
Returns the rendered YAML for inspection or export.
Pass via params (NOT body): template_id (path — template identity, required), hub_identity (query — hub the template belongs to, required), revision (query — specific version, optional; omit for default/latest).`;

export const descCompareRevisions = `Compare two revisions of a template.
Returns a diff showing what changed between revision1 and revision2. Use list_revisions to discover available revisions.
Pass via params (NOT body): template_id (path — template identity, required), hub_identity (query — hub the template belongs to, required), revision1 (query — required), revision2 (query — required).`;

export const descRunLoadtest = `Run a load test instance. Returns the run identity (run_identity if supplied, otherwise a generated UUID) and its initial status; the run executes asynchronously.
Managed-infra runs start in PreparingInfra while Harness provisions the delegate and project namespace (first run in a project can take several minutes; subsequent runs on warm infra advance within ~10s; preparation timeout is 900s).
Managed-infra quota/error codes (E2017-E2021): E2017 MANAGED_INFRA_UNAVAILABLE (no cluster/agent capacity or tearing down), E2018 MANAGED_INFRA_DELEGATE_NOT_CONNECTED, E2019 MANAGED_INFRA_LIMIT_REACHED (caps vary by account size S/M/L — e.g. 1000-5000 VUs/run, up to 20 workers/run, 10000s duration, 5 runs/project, 20 runs/account, 100 active workers/account, 10 projects/account), E2020 MANAGED_INFRA_PROVISIONING_FAILED, E2021 MANAGED_INFRA_PREPARATION_TIMEOUT.
Track progress with chaos_loadtest_run status or live_metrics. Once the run is Finished, Stopped, or Failed, offer the user its AI insights via chaos_loadtest_run ai_insights (run_id = this run's identity). Use generate_ai_insights only if ai_insights returns NotGenerated, Failed, or Skipped.`;
export const descStopLoadtest = `Stop a running or preparing load test. Stopping a PreparingInfra run transitions it directly to Stopped without waiting for infrastructure provisioning.`;
export const descEstimateWorkers = `Estimate the number of workers (load generator pods) needed for a target concurrency, based on per-worker cpu/memory. Returns recommendedWorkers along with usersPerWorker, bindingConstraint, and warnings.
Nothing is saved; to apply the result, set worker_count on chaos_loadtest create/update. Pass load_test_identity to calibrate per-user cost from that load test's recent runs instead of the tool defaults (the response includes 'calibration' when used). For JMeter, usersPerWorker is also the thread count the plan should declare, since each worker runs the full plan.
Use this in the Worker Count step of chaos_loadtest create/update when the user asks for an estimate or has no preference. Only tool_type and target_users are required.`;
export const descBodyEstimateWorkers = `Tool type, target concurrency, and optional per-worker resources, rps cap, and headroom.`;
export const descEstimateToolType = `Load test tool type: "Locust", "JMeter", or "K6" (case-insensitive).`;
export const descEstimateTargetUsers = `Total concurrent users across all workers. Must be greater than zero.`;
export const descEstimateTargetRps = `Optional rps cap across all workers. Must not be negative.`;
export const descEstimateResources = `Per-worker cpu/memory, same shape as chaos_loadtest.resources: { limits?: { cpu?, memory? }, requests?: { cpu?, memory? } }. Omit to use the defaults (1 core / 2Gi); 'inputs.cpuAssumed' / 'inputs.memoryAssumed' in the response show when defaults were used.`;
export const descEstimateHeadroom = `Target utilisation per worker, within (0, 1]. Defaults to 0.8.`;
export const descEstimateLoadTestIdentity = `Optional. Identity of an existing chaos_loadtest to calibrate from. Falls back to tool defaults if it has fewer than 2 usable recent runs.`;

export const descConvertHar = `Convert a HAR recording (exported from browser DevTools or a proxy) into a load test script for K6, JMeter, or Locust. Nothing is saved; this only generates a script.
Returns { toolType, fileName, script }. 'script' is plain text: show it to the user for review, then pass it as 'script' to chaos_loadtest create/update with the same tool_type. The generated script has no load shape (users, duration, thresholds); those are set in the create flow.
Limits (defaults, configurable per deployment): HAR up to 50 MiB, conversion within 60s (504 otherwise; retry with a shorter recording). A malformed or empty HAR, or an unsupported tool_type, returns 400.`;
export const descBodyConvertHar = `Target tool type and the HAR recording to convert.`;
export const descConvertHarToolType = `Target tool type: "Locust", "JMeter", or "K6" (case-insensitive). Use the same value as tool_type on chaos_loadtest create.`;
export const descConvertHarContent = `The HAR file content, as JSON text or a parsed object (base64 is also accepted). Pass the full file unchanged; a truncated or edited HAR is rejected.`;

export const descChaosLoadtestRun = `A single run of a chaos_loadtest, started via chaos_loadtest run. Read-only; run and stop stay on chaos_loadtest.
Use it to check run status, poll a run in progress (status, live_metrics), and read or generate AI insights.
Run status: (PreparingInfra ->) Pending -> Running -> (Stopping ->) Stopped | Finished | Failed. Stopped, Finished, and Failed are terminal.
Managed-infra runs carry managedInfra=true and infraPreparation { state: PROVISIONING | READY | TEARING_DOWN | FAILED, stage, requestedAt, readyAt?, errorCode?, errorMessage? }; failures use E2017-E2021.
AI insights status: NotGenerated -> Pending/Generating -> Ready | Failed | Skipped. Insights are generated automatically when a run finishes.
list requires loadtest_id (from chaos_loadtest list/get). run_id comes from this resource's list or from the identity returned by chaos_loadtest run.`;

export const descListLoadtestRuns = `List runs of a load test. loadtest_id is required.
Each item's aiInsights is trimmed to { status, verdict, headline }; use get or ai_insights on a run_id for the full analysis.`;

export const descGetLoadtestRun = `Get a load test run, including full AI insights when Ready.
load_test_identity (optional) restricts the lookup to that load test; returns 404 if that load test is not found.`;

export const descGetRunAIInsights = `Get the AI performance analysis of a run: verdict, headline, summary, findings, recommendations, and caveats. Read-only.
Always returns a 'status'. Pending/Generating: poll again (do not call generate_ai_insights). Ready, Failed, Skipped: final. Failed or Skipped can be retried with generate_ai_insights.`;

export const descGenerateRunAIInsights = `Generate AI insights for a finished run that has none, or whose analysis Failed or was Skipped. Asynchronous: returns status=Generating; poll ai_insights on the same run_id until it changes.
Returns 409 if insights are already Ready or Generating, or if the run has not finished (Pending/Running/Stopping). Returns 501 if AI insights are disabled for the deployment; do not retry.`;

export const descRunLoadtestId = `Identity of the parent chaos_loadtest. Required.`;
export const descRunStatusFilter = `Filter by run status.`;
export const descRunSearch = `Search by run name.`;
export const descRunId = `Identity of the load test run, as returned by chaos_loadtest run or the run_id on chaos_loadtest_run list/get items.`;
export const descRunAIInsightsLoadTestIdentity = `Optional. Identity of the load test this run belongs to; returns 404 if that load test is not found.`;

export const descRunStatus = `Get the current status of a run: status, phase, elapsed/total/remaining time, progress, current vs target users, worker counts, and infra_preparation (for managed-infra runs). Returns JSON plus a 'markdown' summary that can be shown as-is.
is_terminal is true for Stopped, Finished, and Failed. Poll every poll.recommended_interval_sec (5s) until is_terminal is true.
During PreparingInfra (phase='preparing_infra'), Harness is provisioning managed Kubernetes infrastructure; infra_preparation reports { state, stage, requested_at, ready_at, error_code, error_message }.
Before metrics arrive, values are null (not zero) and data_available is false. 'warnings' flags infrastructure preparation, partial ramp-up data, workers not running, and stale metrics. workers.active is null when the infrastructure does not report per-pod data (for example, Linux VM).`;

export const descRunLiveMetrics = `Get live metrics for a running or finished run. Returns JSON plus a 'markdown' summary (status, latency, throughput, errors, workers, endpoints) that can be shown as-is.
Fields: latency_ms {p50,p90,p95,p99,max,avg}; throughput {current_rps,total_requests}; errors {total_failures,error_rate_pct,top_failing_endpoints,run_errors}; saturation (workers, users, per-worker cpu/memory); endpoints[]; thresholds[]; series; warnings[]; poll.
Not available from the backend: p90 (always null), per-endpoint p95/p99 for Locust, and an HTTP status breakdown. 'not_reported' lists what is missing for the run.
For incremental polling, pass 'since' = the previous response's next_since to get only newer series points. Snapshot values (latency, totals, endpoints, workers) are always the latest. Poll every poll.recommended_interval_sec (5s) until poll.stop_polling is true.
While a run is starting, metrics are null with a 'metrics_not_available' warning. If only the time series fails to load, the snapshot is still returned with a 'series_unavailable' warning.`;

export const descRunLiveSince = `Return only series points newer than this. Use next_since from the previous response (ISO-8601) or an epoch time in ms or s. Omit on the first call.`;
export const descRunLiveMaxPoints = `Maximum series points to return (default 60, max 500). The most recent points are kept.`;
export const descRunLiveMaxEndpoints = `Maximum endpoints to return, by request count (default 20, max 200).`;
export const descCheckK8sHealth = `Check connectivity of a legacy (V1) Kubernetes chaos infrastructure. Published route (operationId testLegacyKubernetesChaosInfraConnection): GET /chaos/manager/api/rest/kubernetes/infra/{id}/health. Pass infraID as infra_id. infraID can differ from identity. resource_id (identity) is used only when infra_id is omitted. When both are set, infra_id is the path segment. For a current infrastructure record, use chaos_k8s_infrastructure get.`;

export const descEnableGuardRule = `Enable or disable a ChaosGuard rule.
When enabled, the rule actively enforces its governance conditions on chaos experiments.
When disabled, the rule is inactive and does not affect experiment execution.
Returns a success message on completion.`;

export const descGetProbeTemplateVariables = `Get the runtime input variables for a chaos probe template.
Returns variables grouped into: variables, probeProperties, and probeRunProperty.
Each variable includes name, value, path, category, type, description, required flag, and allowed values.
IMPORTANT: When fetching templates from the Enterprise ChaosHub (hub_identity = "enterprise-chaoshub"), you MUST omit the hub_identity parameter entirely (do not pass it, or pass it as empty string). The backend resolves Enterprise ChaosHub templates automatically when hub_identity is absent. Passing "enterprise-chaoshub" explicitly will return an error. This applies only to the Enterprise ChaosHub; for custom user-created hubs, hub_identity must be provided.
If a GET request for a template unexpectedly returns "no documents in result" and you provided hub_identity, retry the same request without hub_identity.`;

export const descListActionTemplateRevisions = `List all revisions of a chaos action template by its identity.
Returns a paginated list of revisions with identity, name, type, revision, isDefault, and audit info.
Supports pagination and search.`;

export const descGetActionTemplateVariables = `Get the runtime input variables for a chaos action template.
Returns variables grouped into: variables, actionProperties, and actionRunProperty.
Each variable includes name, value, path, category, type, description, required flag, and allowed values.
IMPORTANT: When fetching templates from the Enterprise ChaosHub (hub_identity = "enterprise-chaoshub"), you MUST omit the hub_identity parameter entirely (do not pass it, or pass it as empty string). The backend resolves Enterprise ChaosHub templates automatically when hub_identity is absent. Passing "enterprise-chaoshub" explicitly will return an error. This applies only to the Enterprise ChaosHub; for custom user-created hubs, hub_identity must be provided.
If a GET request for a template unexpectedly returns "no documents in result" and you provided hub_identity, retry the same request without hub_identity.`;

export const descCompareActionTemplateRevisions = `Compare two revisions of a chaos action template side by side.
Returns a paginated list containing the two requested revisions for diff comparison.
Requires the template identity, hub identity, and two revision numbers.`;

// ── Body Schema Descriptions ─────────────────────────────────────────

export const descBodyExperimentRun = `Optional runtime inputs for the chaos experiment. Use chaos_experiment_variable list to discover required variables first.`;
export const descBodyNoBody = `No body required. Resource identified by path parameter.`;
export const descBodyCreateFromTemplate = `Chaos experiment from template`;
export const descBodyLoadtestDefinition = `Load test definition (Locust / K6 / JMeter). Required: name, plus either managed_infra=true (Harness-managed Kubernetes) OR environment_id + infra_id (user-owned infra). Mode: 'inline' (upload raw script, default) or 'image' (Custom Image via script_image; Kubernetes only).
MCP translates your scalars into the canonical toolConfig.<tool> wire shape automatically:
  - users / duration_sec / ramp_up_sec / worker_count / target_url
      → toolConfig.<tool>.tunables.{targetUsers, durationSeconds, rampUpTimeSec, workerCount, targetUrl}
  - script (raw Python/JS/JMX)          → toolConfig.<tool>.script.content (base64)
  - script_image / script_entrypoint / load_args / image_pull_secret (image mode)
      → toolConfig.<tool>.script.{image, entrypoint, loadArgs, imagePullSecret}
  - K6 host_url / iterations            → toolConfig.k6.tunables.{hostUrl, iterations}
  - K6 rps_limit                        → toolConfig.k6.tunables.rpsLimit
  - env_vars (K6/JMeter)                → toolConfig.<tool>.envVars
  - A canonical LoadTest YAML manifest is built and base64-encoded into a 'yaml' field.
You never construct toolConfig, script.content base64, or the yaml field — pass scalars only.`;

// ── Field Descriptions ───────────────────────────────────────────────

export const descInputsetIdentity = `Optional inputset identity to use for the experiment run`;
export const descRuntimeInputs = `Runtime input variables: { experiment: [{name, value}], tasks: { taskName: [{name, value}] } }`;
export const descInfraType = `Filter by infrastructure type (e.g. Kubernetes, KubernetesV2, Linux, Windows, CloudFoundry, Container)`;
export const descExperimentName = `Experiment name`;
export const descExperimentIdentity = `Experiment identity (auto-generated from name if omitted)`;
export const descInfraRef = `Infrastructure reference as environmentID/infraID. A bare infra id is rejected. Use chaos_environment list for the environment, then chaos_k8s_infrastructure or chaos_enabled_infrastructure for environmentID and infraID.`;
export const descExperimentId = `Chaos experiment identifier. Accepts either the internal UUID (default, with is_identity=false) or the human-readable identity slug (set is_identity=true). Use harness_list with resource_type=chaos_experiment to find experiment IDs.`;
export const descInfraStatus = `Filter by infra status: Active (default) or All`;
export const descLoadtestName = `Display name for the load test. Any non-empty string (e.g. "My Load Test", "locust-1"). The slug-safe identifier rule applies to 'identity' (auto-derived from name) — not to name.`;
export const descLoadtestType = `Load test tool type: "Locust" (default; Python on Linux VM or Kubernetes), "K6" (JavaScript, Kubernetes only), or "JMeter" (Java, Kubernetes only in MCP/UI; not a backend restriction). All three support "Upload script" (script mode) and "Using Custom Image" (image mode) as first-class scalar flows; "Define test via UI" is deferred for K6/Locust and does not apply to JMeter.`;
export const descLoadtestIdentity = `Stable identifier (letters, numbers and underscores). Auto-derived from name by stripping non-alphanumerics when omitted.`;
export const descLoadtestDescription = `Optional human-readable description. Defaults to "".`;
export const descLoadtestTags = `Optional tags (array of strings, or comma-separated string). Defaults to [].`;
export const descLoadtestEnvId = `Environment identifier of the load-runner infrastructure. On create: required unless managed_infra=true. On update: omit to leave unchanged, or supply when switching managed_infra=false from a managed test. MUST be omitted when managed_infra=true. Use 'environmentID' from chaos_infrastructure (Linux VM) or chaos_enabled_infrastructure (Kubernetes).`;
export const descLoadtestInfraId = `Load-runner infrastructure identifier. On create: required unless managed_infra=true. On update: omit to leave unchanged, or supply when switching managed_infra=false from a managed test. MUST be omitted when managed_infra=true. Use 'infraID' from chaos_infrastructure (Linux VM) or chaos_enabled_infrastructure (Kubernetes).`;
export const descLoadtestManagedInfra = `Use Harness-managed Kubernetes infrastructure (requires CHAOS_LOAD_MANAGED_INFRA_ENABLED on the account) instead of user-owned infrastructure. When true: MCP sends managedInfra=true and targetType='kubernetes', and rejects/omits environment_id, infra_id, and service_references. See run action description for managed-infra quotas and E2017-E2021 error codes.`;
export const descLoadtestManagedInfraUpdate = `Switch between Harness-managed Kubernetes infrastructure (true) and user-owned infrastructure (false); omit to leave unchanged. When true: sets target_type='kubernetes', clears stored environment_id/infra_id/service_references, and rejects conflicting owned-infra inputs. When false: sends managedInfra=false explicitly (supply environment_id and infra_id when switching from a managed test).`;
export const descLoadtestTargetType = `Execution environment target type: "machine-chaos-linux" (Linux VM, default when managed_infra is false/omitted), "linux-chaos", or "kubernetes" (default and only allowed value when managed_infra=true). "workerCount" is only honoured for "kubernetes".`;
export const descLoadtestTargetUrl = `Base URL of the application under test (e.g. https://www.google.com). Maps to toolConfig.<tool>.tunables.targetUrl. For Locust it is passed as --host; leave blank if the locustfile sets host in code.`;
export const descLoadtestScript = `Raw script contents for inline mode (script_source=inline). Locust expects Python (locustfile.py); K6 expects JavaScript and MUST contain 'export default function ...' (mandatory — MCP rejects scripts without it); JMeter expects the raw .jmx/.xml test plan text (verbatim; for a .zip bundle use tool_config.jmeter.script.content with a pre-computed base64 string instead). MCP base64-encodes onto the wire — do NOT pre-encode. Lands at toolConfig.<tool>.script.content for all three tools. Required for inline mode; omit for Custom Image mode.`;
export const descLoadtestScriptSource = `Test definition source: "inline" (default — upload a raw script via 'script') or "image" (use a prebuilt container image via 'script_image'). "image" is K8s-only; VM is always "inline". Inferred as "image" when script_image is set, otherwise "inline".`;
export const descLoadtestScriptImage = `Custom Image mode (Locust/K6/JMeter, Kubernetes only): prebuilt container image used as the load test source, e.g. "my-registry/my-load-test:latest". Required when script_source=image. Maps to toolConfig.<tool>.script.image.`;
export const descLoadtestScriptEntrypoint = `Custom Image mode: entrypoint file inside the image. Locust: locustfile path (optional; passed to locust -f), e.g. "locustfile.py". K6: script path (optional; passed to k6 run), e.g. "/script.js". JMeter: path to the .jmx/.xml test plan (optional; backend uses a default plan-file name when omitted), e.g. "/test/plan.jmx". Runtime placeholder '<+input>' is accepted verbatim. Maps to toolConfig.<tool>.script.entrypoint.`;
export const descLoadtestLoadArgs = `Custom Image mode (optional): container args as semicolon-separated key=value pairs (commas allowed inside a value). Keys must be non-empty, contain no whitespace, and must NOT start with '-' (bare CLI flags like "--headless" are rejected -- mirrors loadTestManager ValidateLoadArgs). Locust/K6: passed to the tool as CLI args (e.g. "tags=smoke,fast;headless=true"). JMeter: GNU-style long options -- each pair becomes --key=value (e.g. "proxyHost=10.0.0.1;forceDeleteResultFile"). Do NOT put JMeter properties (jmeter.save.saveservice.* or \${__P(...)} plan variables) here -- use 'properties' (which become -J/-G). Maps to toolConfig.<tool>.script.loadArgs.`;
export const descLoadtestImagePullSecret = `Custom Image mode (Kubernetes, private registry only): name of the Kubernetes image-pull secret used to pull script_image. Maps to toolConfig.<tool>.script.imagePullSecret. Omit for public images (UI "Image Registry Type = Public"); there is no separate Public/Private field on the wire — presence of this scalar is the private signal.`;
export const descLoadtestUsers = `Number of simulated users. Default: 100. Maps to toolConfig.<tool>.tunables.targetUsers.`;
export const descLoadtestDurationSec = `Total test duration in seconds. Default: 600. Maps to toolConfig.<tool>.tunables.durationSeconds.`;
export const descLoadtestRampUpSec = `Ramp-up duration in seconds. Default: 120. Maps to toolConfig.<tool>.tunables.rampUpTimeSec.`;
export const descLoadtestWorkerCount = `K8s: agent must ask; default 0 (0 = standalone). VM: N/A (ignored for Linux target types). Goes to toolConfig.<tool>.tunables.workerCount. Semantics differ per tool: Locust DISTRIBUTES users across workers (load not multiplied); K6 <=1 is a single pod and higher values fan out via --execution-segment; JMeter MULTIPLIES load -- each worker runs the full uploaded plan unchanged.`;
export const descLoadtestHostUrl = `K6 only: host origin (protocol+host with no path, e.g. https://api.example.com). Defaults to the origin parsed from target_url when omitted. Goes into toolConfig.hostUrl.`;
export const descLoadtestRpsLimit = `K6 only: requests-per-second cap. Goes into toolConfig.k6.tunables.rpsLimit when > 0. Omitted from the wire when unset or 0.`;
export const descLoadtestIterations = `K6 only: total iteration cap. Goes into toolConfig.iterations when > 0. Omitted from the wire when unset or 0.`;
export const descLoadtestEnvVars = `K6 and JMeter only: environment variables for the runner. Array of entries — each sets EITHER {key, value} for a literal OR {key, secret_id, secret_scope?: "account"|"org"|"project"} for a Harness secret (default secret_scope = "project"). MCP builds the wire 'secrets.getValue("<prefix><id>")' string and sets secret: true automatically — do NOT construct that string yourself. Discover secrets via harness_list resource_type=secret type=SecretText and read each item's secret.{identifier, orgIdentifier?, projectIdentifier?} to derive scope. Key pattern: /^[A-Za-z_][A-Za-z0-9_]*$/. Reserved names (case-insensitive), rejected for BOTH tools: RUN_ID, LOAD_TEST_ID, TARGET_USERS, SPAWN_RATE, SCRIPT_CONTENT_BASE64, TARGET_URL, ACCOUNT_ID, ORG_ID, PROJECT_ID, ENV_ID, DURATION_SECONDS, CONTROL_PLANE_URL, CONTROL_PLANE_TOKEN, HARNESS_CUSTOM_VAR_NAMES, METRICS_PUSH_INTERVAL, INFRA_ID, ACCESS_KEY, TENANT_ID, PYTHONPATH, PATH, HOME, USER, SHELL, LANG, TERM, HOSTNAME, PWD, LD_LIBRARY_PATH, LD_PRELOAD, TMPDIR, TMP, TEMP. K6 ALSO rejects: HOST_URL, K6_VUS, K6_DURATION, K6_ITERATIONS, K6_STAGES, K6_RPS.`;

export const descLoadtestCleanupPolicy = `'delete' (default) or 'retain' -- controls whether run resources (pods, configmaps, secrets) are removed after each execution. Choose 'retain' to keep them around for debugging. Maps to spec.cleanupPolicy. Identical field for Locust/K6/JMeter. Mirrors the UI's Advanced Options "Clean-up Load Resources" toggle (ON = delete, OFF = retain).`;
export const descLoadtestResources = `Kubernetes-only per-pod resource limits and requests (UI: Advanced Options > Resource Requirements; OFF by default -- omit entirely unless the user opts in). Object shape: { limits?: { cpu?, memory? }, requests?: { cpu?, memory? } }. cpu is cores/millicores (e.g. "100m", "0.5", "2"); memory is a whole-byte quantity (e.g. "128Mi", "1Gi", "134217728"). Only 'cpu' and 'memory' keys are allowed in each section. Per resource, requests must not exceed limits. Maps to spec.resources. Identical field for Locust/K6/JMeter.`;

export const descLoadtestProperties = "JMeter only: runtime property overrides injected into the plan without editing the uploaded file -- reference as ${__P(NAME)} in the .jmx. Array of {key, value, send_to_engines?}. send_to_engines (maps to sendToEngines / the JMeter -G flag) controls whether the property also reaches remote Distributed Execution workers; omit (false) for controller-only properties.";
export const descLoadtestThresholds = "JMeter only: pass/fail criteria evaluated against the run's .jtl results after the test completes (the uploaded plan's own Assertions still apply per-request during the run). Array of {metric, stat?, operator, value, abort_on_fail?}. metric: one of response_time_ms | error_rate_pct | throughput_rps | latency_ms. operator: one of < | <= | > | >= | == | !=. stat (e.g. p95, p99, avg, median, max) is REQUIRED when metric is response_time_ms or latency_ms. abort_on_fail (maps to abortOnFail) marks the threshold as run-aborting on failure.";

export const descHubIdentityExact = `The unique identity of the ChaosHub. Use harness_list with resource_type=chaos_hub to find hub identities.`;
export const descHubName = `Display name for the ChaosHub.`;
export const descHubNameUpdate = `Updated display name for the ChaosHub.`;
export const descHubDescription = `Description of the ChaosHub.`;
export const descHubDescriptionUpdate = `Updated description. If omitted/empty, existing description is cleared. Pass current value from harness_get to preserve.`;
export const descHubTags = `Comma-separated list of tags for the ChaosHub.`;
export const descHubTagsReplace = `Comma-separated list of tags. Replaces all existing tags; omit to remove all. Pass current values from harness_get to preserve.`;
export const descConnectorRef = `Harness Git connector reference for repository authentication (e.g. 'account.myGitHubConnector'). Supports GitHub, GitLab, and Bitbucket connectors. Optional at creation, required before template operations.`;
export const descRepoName = `Name of the Git repository. Optional at creation, required before template operations.`;
export const descRepoBranch = `Git branch for the ChaosHub. Optional at creation, required before template operations.`;
export const descHubSearch = `Search hubs by name (case-insensitive).`;

// Shared template fields

export const descHubIdentity = `Unique identifier for the chaos hub that owns the template. Use harness_list with resource_type=chaos_hub to find hub identities.`;
export const descTemplateSearch = `Search Templates by name or identity.`;
export const descTemplateIdentity = `Unique identifier for the template. Use harness_list to find template identities.`;
export const descRevision = `Specific revision of the template. If omitted, the latest revision is returned.`;
export const descRevision1 = `First revision identifier for comparison.`;
export const descRevision2 = `Second revision identifier for comparison.`;
export const descRevisionToCompare = `Second revision identifier for comparison (action templates use this param name).`;
export const descSortField = `Field to sort results by.`;
export const descSortAsc = `When true, sort in ascending order. Defaults to false (descending).`;
export const descTags = `Comma-separated list of tag substrings to filter by (AND match — each tag must appear as a substring in at least one of the resource's tags).
For chaos_experiment specifically, the backend auto-emits these system tags you can filter on:
  - fault=<faultName>     (always present): tags=fault=pod-delete, tags=fault=gcp (matches all gcp-* faults)
  - probe=<probeID>       (always present): tags=probe=<probeID>
  - workload=<workloadName> (only on app-map-bound experiments): tags=workload=payments-api
  - service=<serviceName>   (only on app-map-bound experiments): tags=service=payments-api
Combine: tags=fault=pod-delete,workload=payments-api → experiments that pod-delete the payments-api workload.`;
export const descIncludeAllScope = `Controls scope filtering for list queries. false (default): Returns only templates matching the exact organizationIdentifier and projectIdentifier provided. If both are empty, returns only account-level and Enterprise ChaosHub (global) templates. true: Returns templates across all organizations and projects in the account, plus Enterprise ChaosHub (global) templates. Use this when you need a combined view of built-in enterprise templates and custom templates across scopes, or when the user's org/project context is unknown.`;
export const descInfrastructure = `Infrastructure filter (e.g. KubernetesV2).`;

// Fault template specific fields

export const descFaultType = `Fault type filter.`;
export const descFaultCategory = `Comma-separated list of categories to filter by (e.g. Kubernetes,AWS,Linux).`;
export const descFaultPermissions = `Filter by permissions required field.`;
export const descFaultIsEnterprise = `When true, filter for enterprise faults only.`;

// Create-from-template fields

export const descImportType = `How to link the experiment to its template: 'LOCAL' copies into project (default), 'REFERENCE' keeps live reference to hub template.`;
export const descExperimentDescription = `Optional description for the experiment.`;
export const descExperimentTags = `Optional tags for the experiment as an array of strings.`;

// Probe/action template fields

export const descEntityTypeProbe = `Probe entity type filter. Accepts a comma-separated list (e.g. "httpProbe,cmdProbe"). Common values: httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, containerProbe, apmProbe.`;
export const descEntityTypeAction = `Action entity type filter (e.g. delay, customScript, container).`;

// Hub faults fields

export const descEntityTypeFault = `Fault entity type filter.`;
export const descPermissionsRequiredEnum = `Filter by permissions required: 'Basic' or 'Advanced'.`;
export const descOnlyTemplatisedFaults = `When true, return only faults that have associated templates. Defaults to false.`;

// Experiment list filter fields

export const descSearchExperiments = `Search experiments by name (case-insensitive).`;
// export const descExperimentStatus = `Filter by last run status. Values: Running, Completed, Completed_With_Error, Completed_With_Probe_Failure, Stopped, Skipped, Error, Timeout, NA, Queued, Blocked.`;
export const descExperimentInfraId = `Filter experiments by infrastructure ID. IMPORTANT: Must be used together with environment_id — the backend requires both to filter. Using infra_id alone has no effect.`;
// export const descExperimentInfraActive = `Filter by infrastructure active state: true = active infra only, false = inactive only.`;
export const descExperimentIds = `Comma-separated experiment IDs for bulk lookup (e.g. "id1,id2,id3").`;
export const descExperimentStartDate = `Filter by start date (Unix milliseconds, e.g. "1711324800000"). Must be used together with end_date.`;
export const descExperimentEndDate = `Filter by end date (Unix milliseconds, e.g. "1711324800000"). Must be used together with start_date.`;

export const descExperimentTargetNetworkMapIds = `Comma-separated chaos_application_map identities; returns experiments bound to any of these app maps. Useful when you already have an app map and want every experiment that targets workloads inside it. Bypasses the tag-substring approach (no tags=workload= needed).`;

export const descExperimentMyExperiments = `When true, return only experiments created or updated by the calling user. Default: false.`;

export const descExperimentExcludeAutomation = `When true, exclude experiments that were triggered by pipeline automation (e.g. via DR-test pipelines). Default: false.`;

// K8s infrastructure fields

export const descEnvironmentId = `Environment identifier. Use chaos_environment list to find available environment IDs.`;
export const descExperimentEnvironmentId = `Environment identifier for filtering experiments. IMPORTANT: Must be used together with infra_id — the backend requires both to filter. Using environment_id alone has no effect. Use chaos_environment list to find available environment IDs.`;
export const descK8sInfraStatus = `Filter by infrastructure status. Use 'ACTIVE' (default), 'INACTIVE', 'PENDING', or 'All' for no filter.`;
export const descIncludeLegacyInfra = `When true, also includes V1 (legacy) Kubernetes infrastructures alongside V2 ones. Defaults to false.`;
export const descSearchK8sInfra = `Search infrastructures by name (case-insensitive).`;

// Chaos environment fields

export const descSearchTermEnv = `Search environments by name (case-insensitive).`;
export const descSortEnv = `Sort field and direction as a combined string (e.g. "lastModifiedAt,DESC" or "name,ASC"). Defaults to lastModifiedAt,DESC.`;
export const descEnvironmentType = `Filter environments by type: 'PreProduction' or 'Production'. Leave empty to return all types.`;

// ChaosGuard fields

export const descGuardSearch = `Search conditions/rules by name (case-insensitive).`;
export const descGuardInfraType = `Filter by infrastructure type (e.g. Kubernetes, KubernetesV2, Linux, Windows).`;
export const descGuardTags = `Comma-separated list of tags to filter conditions/rules by.`;
export const descGuardEnabled = `Set to true to enable the rule, false to disable it. Required.`;

// ── Chaos Action Resource ────────────────────────────────────────────

export const descChaosAction = `Chaos action — a reusable step (delay, custom script, container) that can be embedded in chaos experiment workflows.
Supports list, get, create, update, delete, and execute actions: get_manifest, list_metadata. Use list_metadata when you only need identity, name, description, and tags.
Update is PUT /rest/actions/{action_id}. Required: name, type (delay, customScript, or container), and infrastructure_type. action_id is the path id from list or get, not a body field. Optional: description, tags, action_properties, variables, run_properties, inputs. For a delay action, action_properties.delayAction.duration is the wait. Get the action before update and send the fields you want to keep.
Returns identity, name, type, infrastructureType, actionProperties, variables, and audit info.`;

export const descChaosProbeInRun = `Probe execution results within one or more chaos experiment runs — the primary way to check which probes ran and whether they passed or failed.
Returns per-probe: probeId, name, type, mode, status (verdict), experimentId, experimentRunId, notifyId, experimentName, faultName, nodeName, isExperimentLevelProbe, probeDetails, and probeYaml.
Provide experiment_run_ids OR notify_ids (or both). If both are provided, results are the AND intersection — only runs matching both.
Supports list (POST) only.`;

// ── New Operation Descriptions ───────────────────────────────────────

export const descDeleteExperiment = `Permanently delete a chaos experiment and all its associated data.

IRREVERSIBLE: deletes run history, resiliency scores, probes, schedules, and input sets. Cannot be undone.

REQUIRED pre-call workflow:
1. Fetch the experiment via harness_get and display: name, identity, total runs, last run status, and last run date.
2. Ask the user: "Are you sure you want to permanently delete experiment '[name]'? This cannot be undone."
3. Do NOT proceed unless the user explicitly confirms using the experiment name (not just "yes").
4. If the user seems unsure, suggest archiving or disabling instead of deleting.

Returns experimentId, experimentName, isDeleted. Like get, this endpoint requires the internal UUID (experimentID); the UI slug will not work — list first if you only have the slug.`;

export const descStopExperiment = `Stop a chaos experiment run.
Pass experiment_id via resource_id. Pass experiment_run_id, notify_id, force via params (not inputs).
If notify_id is set, the run is found by notify_id and scope; otherwise by experiment_run_id and scope.
If both are omitted, all runs for the experiment with phase 'Running' are stopped.
force=true immediately marks the run as Stopped in the database; false (default) requests stop on cluster/machine.
Returns isStopped, experimentId, and experimentName. Requires the internal UUID (experimentID); the UI slug will not work — list first if you only have the slug.`;

export const descGetProbeManifest = `Get the YAML manifest for a chaos probe by its ID (compatible with chaos engine).
Returns a JSON object with a 'manifest' field containing the raw YAML string.
Use when you need the engine-compatible YAML definition; use get for structured JSON with parsed fields.`;

export const descDeleteProbe = `Permanently delete a chaos probe by its ID.

IRREVERSIBLE: deletes the probe definition, all execution history, and reference data. Cannot be undone.

PREREQUISITES:
- The probe must be disabled first — use chaos_probe execute action: enable with is_enabled=false and is_bulk_update=true to also remove it from all experiment manifests.
- The probe must not be referenced by any experiment. Default (system) probes cannot be deleted.
- The delete call itself takes no extra parameters beyond probe_id.

REQUIRED pre-call workflow:
1. Fetch the probe via harness_get and display: name, ID, type, infrastructure type, enabled status, verified status, and reference count.
2. If the probe is still enabled, disable it first (chaos_probe execute action: enable with is_enabled=false, is_bulk_update=true).
3. Ask the user: "Are you sure you want to permanently delete probe '[name]'? This cannot be undone."
4. Do NOT proceed unless the user explicitly confirms using the probe name (not just "yes").
5. If the user seems unsure, suggest disabling instead of deleting.

Returns {"response": true} on success.`;

export const descListProbesInRun = `Get probe execution results for one or more experiment runs.
Provide experiment_run_ids OR notify_ids. If only one field is given, matches any ID in that list (OR within).
If both fields are given, results are the AND intersection — only runs matching both a notify ID and a run ID.
Neither provided returns 400 Bad Request.
Returns per-probe: probeId, name, type, mode, status, faultName, experimentName, probeDetails, and probeYaml.`;

export const descGetFaultVariables = `Get the list of inputs and variables for a chaos fault by its identity.
Returns four groups: variables, faultAuthentication, faultTargets, and faultTunable — each containing name, value, type, description, and whether it is required.`;

export const descGetFaultYaml = `Get the fault template YAML for a chaos fault by its identity.
Returns a JSON object with a 'template' field containing the raw YAML string.
Use when you need the raw YAML definition; use get for structured JSON with parsed fields.`;

export const descListFaultExperimentRuns = `List experiment runs that used a specific chaos fault.
Returns a paginated list of runs with experimentRunID, experimentID, experimentName, resiliencyScore, phase, faultIDs, runSequence, and timestamps.`;

export const descChaosFaultExperimentRun = `Experiment runs associated with a specific chaos fault.
Requires fault_id (the fault identity). Returns paginated runs with experimentRunID, experimentID, experimentName, resiliencyScore, phase, faultIDs, runSequence, and timestamps.`;

export const descDeleteFault = `Delete a chaos fault by its identity (soft delete).
The fault must not be in use by any experiment, otherwise the delete will be rejected.
Returns an empty object on success.`;

export const descListActions = `List chaos actions with optional filtering by name, infrastructure type, and action type.
Actions are reusable steps (delay, custom script, container) that can be added to chaos experiments.
Returns a paginated list of actions with identity, name, type, infrastructureType, variables, actionReferenceCount, and timestamps.`;

export const descGetAction = `Get details of a chaos action by its identity.
Returns the action configuration including identity, name, type, infrastructureType, actionProperties, runProperties, variables, and recentExecutions.
Use when you need structured JSON fields; use get_manifest for the raw YAML manifest.`;

export const descGetActionManifest = `Get the YAML manifest for a chaos action by its identity.
Returns a JSON object with a 'manifest' field containing the raw YAML string.
Use when you need the raw YAML definition; use get for structured JSON with parsed fields.`;

export const descDeleteAction = `Delete a chaos action by its identity (soft delete).
The action must not be in use by any experiment, otherwise the delete will be rejected.
Returns {"deleted": true} on success.`;

// ── New Body Schema Descriptions ─────────────────────────────────────

export const descBodyProbeEnable = `Probe enable/disable request body.`;
export const descBodyProbeVerify = `Probe verify/unverify request body.`;
export const descBodyProbesInRun = `Probe execution results request body. Provide experiment_run_ids OR notify_ids (or both).
If both are provided, only runs matching both conditions are returned (AND intersection).`;

// ── New Field Descriptions ───────────────────────────────────────────

export const descExperimentRunIdStop = `Unique identifier of the experiment run to stop. If omitted, the stop request may apply to the latest or all relevant runs depending on backend behavior.`;
export const descNotifyId = `Notification or callback identifier associated with the experiment run; used to correlate the stop request with the run.`;
export const descForce = `When true, immediately marks the run as Stopped in the database. When false (default), only requests stop on cluster/machine.`;
export const descIsEnabledFlag = `True to enable the probe, false to disable.`;
export const descIsBulkUpdate = `When true, enable/disable the probe across all experiments that use it. Defaults to false.`;
export const descVerifyFlag = `True to verify the probe, false to unverify. Default probes cannot be verified or unverified.`;
export const descExperimentRunIds = `List of experiment run IDs to fetch probe details for. Matches any run ID in the list (OR within).`;
export const descNotifyIds = `List of notify IDs (pipeline-triggered run identifiers) to fetch probe details for. Matches any notify ID in the list (OR within).`;
export const descFaultIdentityParam = `Unique identity of the fault. Use chaos_fault list to find fault identities.`;
export const descIsEnterpriseFilter = `When true, filter for enterprise faults only. Defaults to false.`;
export const descFaultSearch = `Search faults by name (case-insensitive substring match).`;
export const descFaultListType = `Filter faults by type (exact match on the fault's type field).`;
export const descFaultListInfraType = `Filter faults by infrastructure type. Backend currently supports "Kubernetes".`;
export const descFaultListInfrastructure = `Filter faults by specific infrastructure (e.g. "KubernetesV2"). Matches faults whose infras array includes this value.`;
export const descFaultListTags = `Comma-separated list of tags. Returns only faults that have ALL specified tags (AND match).`;
export const descFaultListCategory = `Comma-separated list of categories. Returns only faults whose categories include ALL specified values (AND match).`;
export const descFaultListSortField = `Field to sort by. Backend honors only "name" and "lastUpdated"; other values fall through to the default (no sort).`;
export const descFaultListSortAscending = `When true, sort ascending. Defaults to false (descending).`;
export const descIsEnterpriseGet = `When true, get an enterprise fault. Defaults to false.`;
export const descIsEnterpriseYaml = `When true, get YAML for an enterprise fault. Defaults to false.`;
export const descIsEnterpriseVars = `When true, get variables for an enterprise fault. Defaults to false.`;
export const descIsEnterpriseRuns = `When true, list runs for an enterprise fault. Defaults to false.`;
export const descActionIdentityParam = `Unique identity of the action. Use chaos_action list to find action identities.`;
export const descSearchActionsParam = `Filter actions by name.`;
export const descHubIdentityActions = `Filter actions by chaos hub identity.`;
export const descCreateAction = `Create a chaos action (POST /rest/actions). A chaos action is a reusable step embedded in chaos experiment workflows.
There are exactly 3 kinds, set via 'type': "delay" | "customScript" | "container". If the user has not said which kind, ASK them before calling — do not guess.
Also ask which infrastructure_type to use before creating — delay and customScript support Kubernetes, Windows, or Linux; container is always Kubernetes.
Required: name, type, infrastructure_type, and the matching action_properties sub-object for the chosen type. identity defaults to name when omitted (must be unique in the project).
action_properties shape by type:
  - delay:        { "delayAction": { "duration": "5s" } }   (or use the 'duration' shorthand)
  - customScript: { "customScriptAction": { "command": "...", "args": ["..."], "env": [{ "name": "...", "value": "..." }] } }
  - container:    { "containerAction": { "image": "<required>", "command": ["..."], "args": "...", "env": [{ "name": "...", "value": "..." }], "namespace": "...", "imagePullPolicy": "IfNotPresent" } }
For container: image is REQUIRED, command is a string ARRAY, args is a single STRING (opposite of customScript), namespace is optional (inherits from the experiment when omitted). Advanced container fields (volumes, volumeMounts, resources, nodeSelector, tolerations, affinity, security contexts, etc.) are also accepted under containerAction.
customScript and container actions also accept run_properties { timeout, interval, initialDelay, maxRetries, iterations, stopOnFailure, verbosity }; delay ignores run_properties.`;
export const descBodyActionCreate = `Body for creating a chaos action. Provide name, type, infrastructure_type, and action_properties (matching the type). For delay actions you may pass 'duration' instead of action_properties.`;
export const descActionName = `Display name of the action (required). Also used as the default identity when identity is omitted.`;
export const descActionIdentityCreate = `Unique action identifier within the project. Optional — defaults to name when omitted. Must be unique (create fails with "action identifier ... already exists" otherwise).`;
export const descActionEntityTypeCreate = `Kind of action to create. One of: delay, customScript, container. If unspecified by the user, ask which kind before creating.`;
export const descActionInfraTypeCreate = `Infrastructure the action runs on. delay and customScript actions support: Kubernetes, Windows, Linux. container actions support: Kubernetes only. ALWAYS ask the user which infrastructure they want before creating (except container, which is always Kubernetes) — do not assume.`;
export const descActionPropertiesBody = `Action configuration object keyed by type. delay: { delayAction: { duration } }. customScript: { customScriptAction: { command (string), args (string[]), env [{name,value}] } }. container: { containerAction: { image (required), command (string[]), args (string), env [{name,value}], namespace, imagePullPolicy ("Always"|"IfNotPresent"|"Never") } }. Required unless 'duration' is provided for a delay action. Note command/args are swapped between customScript and container.`;
export const descActionDurationShorthand = `Shorthand for delay actions only: the delay duration (e.g. "5s", "1m"). When provided and action_properties is omitted, builds action_properties.delayAction.duration.`;
export const descActionDescriptionCreate = `Optional description for the action.`;
export const descActionTagsCreate = `Optional tags as an array of strings (e.g. ["op:tag1","op:tag2"]). A comma-separated string is also accepted and split.`;
export const descActionVariablesBody = `Optional variables array. Each item: { name, type ("String"|"Number"), value, description?, required? }.`;
export const descActionRunPropertiesBody = `Optional run properties for customScript and container actions (camelCase keys; durations like "10s"): timeout, interval, initialDelay, maxRetries, iterations, stopOnFailure, verbosity. Ignored for delay actions.`;
export const descActionInputsBody = `Optional inputs array (template inputs). Defaults to [] when omitted.`;
export const descExperimentVariablesParam = `Optional experiment variables as an array of objects where each object has a name and value.`;
export const descTasksParam = `Optional task-level variables as an object where each key is a task name and the value is an object with variable name-value pairs.`;
export const descEnvironmentIdCreate = `Unique identifier for an environment. Use chaos_environment list to find environment IDs.`;
export const descInfraIdCreate = `Unique identifier for an infrastructure. Use chaos_k8s_infrastructure or chaos_infrastructure list to find infra IDs.`;

export const descAccountIdBody = `Harness account identifier. Required in body — must match the account scope.`;
export const descOrgIdBody = `Organization identifier for the new experiment. If provided, must match the query param scope.`;
export const descProjectIdBody = `Project identifier for the new experiment. If provided, must match the query param scope.`;

// ── DR Test Descriptions ─────────────────────────────────────────────

export const descChaosDRTest = `Chaos DR Test (Disaster Recovery Test) — a DRTest-type stage inside a Harness pipeline used to validate disaster recovery readiness through chaos fault injection. Supports list and create.

Key concepts:
- A DR Test is NOT a standalone entity — it is a stage (type: DRTest) inside a Harness Pipeline tagged module=drtest. The pipeline is a transparent container; API consumers only see the stage.
- Creating a DR Test creates a pipeline skeleton with one empty DRTest stage (steps: []). Chaos steps are added later via the Pipeline Service.
- The identifier you pass becomes the stageIdentifier. The pipeline gets identifier + "_pipeline" as its pipelineIdentifier.
- The API automatically sets both discovery markers — you never pass them in the request: pipeline-level tag module=drtest (used by LIST to filter pipelines) and stage-level type=DRTest (used to extract stages).
- All three scope params are required: accountIdentifier, organizationIdentifier, projectIdentifier. The API is strictly project-scoped.

List response fields: name, identity (stage ID), description, tags (key-value map), objective (DR goal statement), and spec.pipeline containing the parent pipeline name, identity, recentRuns (executionId, status, startTs, endTs, executorInfo), and lastModified timestamp.

Pipeline access: Each DR Test is backed by a Harness pipeline (pipelineIdentifier = dr_test_id + "_pipeline", also available as spec.pipeline.identity in the DR test response). Use pipeline_id=spec.pipeline.identity as the identifier for both endpoints below.
- resource_type=pipeline_summary (harness_get): Returns lightweight pipeline metadata — name, status, tags, store type, last modified. Call this to quickly check whether the backing pipeline exists, is enabled, or has the expected module=drtest tag. Does not include the pipeline YAML.
- resource_type=pipeline (harness_get): Returns the full pipeline YAML definition. Call this when you need to inspect or reason about the pipeline's stages, steps, fault injections, or full configuration — for example to see what chaos faults are configured inside the DRTest stage.
- resource_type=pipeline (harness_execute, action=update): Replaces the full pipeline YAML. ALWAYS fetch the current YAML first (harness_get resource_type=pipeline), apply only the user-requested edits, and send back the complete YAML — omitting any field will erase it since this is a full-replace PUT.
- resource_type=pipeline (harness_execute, action=run): Triggers a pipeline execution. Check required inputs first with harness_get resource_type=runtime_input_template, resource_id=spec.pipeline.identity. Pass runtime inputs as key-value pairs (e.g. {branch: 'main'}) or use input_set_ids to reference saved input sets.
- resource_type=execution (harness_execute, action=interrupt): Interrupts a running DR test execution. Pass resource_id as the planExecutionId from spec.pipeline.recentRuns (in the DR test response). Set interrupt_type to AbortAll or UserMarkedFailure.
- resource_type=pipeline (harness_execute, action=delete): Permanently deletes the pipeline backing the DR test, which also removes the DR test itself. Use pipeline_id=spec.pipeline.identity. This is irreversible — always confirm with the user before proceeding.`;

export const descListDRTests = `List all DR Tests (disaster recovery test stages) from pipelines tagged with module=drtest.
Returns each DR Test's identity, name, description, objective, tags, and parent pipeline info with recent run statuses.
Supports pagination (page, limit) and sorting (sort).

Constraints:
- Pagination and sort apply to the underlying pipeline list, not individual DR Test stages — a page of N pipelines may yield more or fewer DR Tests since one pipeline can contain multiple DRTest stages.
- The response includes server-side pagination metadata (totalItems, totalPages) in a pagination object.
- recentRuns are at the pipeline level — all DRTest stages from the same pipeline share the same recent execution history.
- Only pipelines tagged module=drtest are returned; this filter is hardcoded and not user-configurable.
- The search parameter is accepted without error but has no effect — it is inherited from a shared query type but not wired in the backend.`;

export const descDRTestSort = `Sort field and direction for the underlying pipeline list. Format: {field},{DIRECTION}.
Valid sort fields: name (pipeline name, alphabetical), lastModified (pipeline last modification timestamp), lastExecution (pipeline most recent execution timestamp).
Valid directions: ASC, DESC.
Valid combinations: name,ASC | name,DESC | lastModified,ASC | lastModified,DESC | lastExecution,ASC | lastExecution,DESC.
Default (when omitted): lastModified,DESC.`;

export const descCreateDRTest = `Create a new DR Test by scaffolding a Harness Pipeline with a single DRTest-typed stage (steps: []).

What gets created:
- A Harness Pipeline named "<name> Pipeline" with identifier "<identifier>_pipeline". The API automatically sets the pipeline tag module=drtest and the stage type=DRTest — you never pass these in the request body.
- A single DRTest stage inside it with identifier = <identifier>, description, objective, and tags as provided.
- The pipeline starts empty (steps: []). Add chaos steps later via the Pipeline Service.

Identifier convention:
- stageIdentifier = identifier (what you pass)
- pipelineIdentifier = identifier + "_pipeline"

All three scope params are required: accountIdentifier, organizationIdentifier, projectIdentifier.`;

export const descDRTestName = `Display name for the DR Test. Becomes the stage name and '<name> Pipeline' as the pipeline name.`;

export const descDRTestIdentifier = `Unique slug within the project. Becomes stageIdentifier; pipelineIdentifier is set to identifier + '_pipeline'.
Must match Harness identifier rules: starts with a letter or underscore, followed by letters, digits, underscores, or $. Max 128 characters. No spaces, hyphens, or dots.
Pattern: ^[a-zA-Z_][a-zA-Z0-9_$]{0,127}$
Valid: payment_db_failover, MyDRTest, _dr_test_1. Invalid: my-dr-test, 1_dr_test, dr test.`;

export const descDRTestDescription = `Optional human-readable description of the DR Test scenario.`;

export const descDRTestObjective = `DR goal statement, e.g. 'Validate failover to secondary region within 30s'.`;

export const descDRTestTags = `Key-value metadata map applied to the DRTest stage, e.g. { team: 'infra', env: 'prod' }.`;

export const descBodyDRTestCreate = `Request body for creating a DR Test pipeline scaffold. name and identifier are required; all others are optional.

Example:
{
  "name": "Payment DB Failover",
  "identifier": "payment_db_failover",
  "description": "Tests if payment service survives primary DB failure",
  "objective": "Validate that payment service fails over to replica DB within 30 seconds",
  "tags": {
    "team": "platform",
    "env": "production",
    "owner": "john"
  }
}`;

// ── Chaos Input Sets ───────────────────────────────────────────────

export const descChaosInputSet = `Chaos experiment input set — a saved collection of runtime variable overrides for a chaos experiment. Supports list, get, create, update, delete. Each input set belongs to a specific experiment (identified by experiment_id). By default experiment_id is the internal UUID; pass is_identity=true to use the human-readable identity slug instead. Use chaos_experiment_variable list to discover available variables, then create an input set to save reusable configurations. Pass the input set identity to the experiment run action via inputset_identity.`;

export const descListInputSets = `List input sets for a chaos experiment. Requires experiment_id (internal UUID by default; pass is_identity=true to use identity slug instead). Returns paginated results. Use page/limit for pagination (default limit 15, max 100).`;

export const descGetInputSet = `Get a single input set by experiment_id and inputset_id. Returns the full input set including spec (JSON string of variable overrides).`;

export const descCreateInputSet = `Create a new input set for a chaos experiment. Requires experiment_id (path), identity (unique slug), and spec (JSON string of ChaosExperimentInputset shape). Name and description are optional.`;

export const descUpdateInputSet = `Update an existing input set. Requires experiment_id and inputset_id. Spec is required; name and description are optional.`;

export const descDeleteInputSet = `Delete an input set by experiment_id and inputset_id. This is irreversible.`;

export const descInputSetIdentityField = `Unique human-readable identifier (slug) for the input set. Required on create; must be unique within the experiment.`;

export const descInputSetName = `Display name for the input set. Optional.`;

export const descInputSetDescription = `Description of the input set. Optional.`;

export const descInputSetSpec = `JSON string containing the input set variable overrides (ChaosExperimentInputset shape). Required for create and update. Use chaos_experiment_variable list to discover available variables and their expected format.`;

export const descInputSetId = `Input set ID. Use harness_list with resource_type=chaos_input_set to find input set IDs.`;

export const descIsIdentity = `Controls how experiment_id is interpreted by the backend. Pass is_identity=true to use the human-readable identity slug (e.g. "exp-without-runtime" from the UI URL). Pass is_identity=false to use the internal UUID (e.g. "ef9199b6-0248-4c0b-9d63-9176bf2b7123"). Only applies where the backend honors the toggle: chaos_experiment.run, chaos_experiment_variable.list, and chaos_input_set.{list,get,create,update,delete}.
Auto-detected when omitted for chaos_experiment.run and chaos_experiment_variable.list: if experiment_id looks like a UUID, is_identity defaults to false; otherwise it defaults to true (slug). chaos_input_set operations always default to false (UUID) regardless of shape. Pass is_identity explicitly to override the auto-detected/default value.
If the call still fails with "no documents in result", the experiment may predate the identity field, or the ID's shape may not match what was auto-detected — retry the same call with the opposite is_identity value, or use harness_list(resource_type=chaos_experiment) to find the correct UUID.`;

// ── Chaos Component Variables (unified v3 endpoint) ─────────────────

export const descChaosComponentVariable = `Runtime-configurable input variables for a chaos component (Fault, Probe, or Action). This is a unified v3 endpoint that retrieves variables for any component type via the type and identifier query params. Each variable describes a runtime input: its name, current/default value, data type, category, path in the component manifest, whether it is required, and allowed values. A value of '<+input>' means the variable is an unresolved runtime placeholder that must be supplied before execution. Supports get only (always returns exactly one component). Use harness_get with resource_type=chaos_component_variable, type=<Fault|Probe|Action>, identifier=<component-identity>.`;

export const descGetComponentVariable = `Get runtime input variables for a specific chaos component. Requires type (Fault, Probe, or Action) and identifier (the component's identity/name). Returns the component name and its list of variables with metadata: name, value, path, category, type, required flag, allowed values, default, and validator regex.`;

export const descComponentType = `Component type to retrieve variables for. One of: Fault, Probe, Action.`;

export const descComponentIdentifier = `Identity (name/slug) of the chaos component whose variables to retrieve (e.g. 'my-http-probe', 'pod-delete-fault').`;

export const descComponentHubReference = `Optional ChaosHub reference for hub-imported components. Omit for project-scoped components.`;

// ── Chaos Experiment Create ─────────────────────────────────────────

export const descCreateExperiment = `Create an experiment (POST /v3/experiments). This does not update an existing experiment. Use update for that.
Required: name, identity (slug, unique in the project), manifest (the experiment JSON or YAML string), infra_type, and infra_id. infra_type is Kubernetes, KubernetesV2, Linux, or Windows. infra_id is the chaos infrastructure id; for Kubernetes it is usually environmentId/infraId.
Optional: experiment_id (UUID; the server generates one when omitted), description, tags, cron_syntax, is_single_run_cron (true runs the cron once), experiment_type (experiment, cronexperiment, or gameday), validate_manifest.
Do not use the identity from list_metadata as experiment_id. Those are different fields. To create from a template, use create_from_template on chaos_experiment_template.`;

export const descUpdateExperiment = `Replace an experiment (PUT /v3/experiments/{identity}). experiment_id is the path. A slug uses is_identity true. A UUID from list sets is_identity to false.
Required body: name, manifest, infra_type, and infra_id. Get the experiment first and send the current manifest and infra back. Omitting manifest stores it empty.
Optional: description, tags, cron_syntax, is_single_run_cron, experiment_type (experiment, cronexperiment, or gameday), validate_manifest.`;

export const descBodyExperimentCreate = `Request body for creating or updating a chaos experiment (upsert — id match triggers update).

Required fields: name, manifest, infra_id, infra_type.
Optional: description, tags, cron_syntax, experiment_type.
identity: optional for create (auto-generated from name if omitted), required for edit (use existing identity — immutable, never regenerate).

Validation rules:
- identity: ^[a-z0-9-]*$, no leading/trailing dash, max 47 chars, unique in project
- name: must be unique within account/org/project
- manifest: valid JSON string with apiVersion (litmuschaos.io/v1beta1); K8s v1beta1 needs >= 1 fault
- infra_id + infra_type: both required, must be provided together
- infra_id: always composite format '{environmentIdentifier}/{infrastructureIdentifier}' (e.g. 'demo/qaauto1') — applies to ALL infra types
- infra_type (case-sensitive enum): Kubernetes | KubernetesV2 | Linux | Windows | windows (backward-compat alias) | CloudFoundry | Container

Field derivation:
- id: from spec.experimentId in the manifest (UUID v4, generate new for create)
- identity: from experiment name — lowercase, strip all non [a-z0-9] chars, max 47 chars (e.g. 'try-exp-creation-01' -> 'tryexpcreation01')
- manifest: experiment YAML parsed to JSON object, then serialized to a compact JSON string
- tags: user tags + auto-generated 'fault=<faultRef.identity>' and 'probe=<probeRef.identity>' for each unique fault/probe

Example — KubernetesV2 experiment YAML (fault + probe + action):
apiVersion: litmuschaos.io/v1beta1
kind: ChaosExperiment
metadata:
  name: try-exp-creation-01
  namespace: hce
spec:
  actionRef:
    - continueOnCompletion: false
      identity: test-action-008
      infraId: qaauto1
      name: test-action-008-86c
      values:
        - name: DURATION
          value: <+input>
        - name: VARIABLES_0_variable1
          value: <+input>
  cleanupPolicy: delete
  experimentId: 218b1053-e0d6-40d6-bf00-1fecc0fc0faf
  experimentRunId: ""
  faultRef:
    - authEnabled: false
      identity: gcp-vm-service-kill
      infraId: qaauto1
      isEnterprise: true
      name: gcp-vm-service-kill-acu
      values:
        - name: TOTAL_CHAOS_DURATION
          value: 90
        - name: NODE_LABEL
          value: Node_Some_Vlaue
        - name: VM_INSTANCE_NAME
          value: <+input>
        - name: SERVICE_NAME
          value: <+input>
        - name: VM_USERNAME
          value: <+input>
        - name: ZONE
          value: <+input>
        - name: GCP_PROJECT_ID
          value: <+input>
  infraId: demo/qaauto1
  infraType: KubernetesV2
  probeRef:
    - duration: 30s
      identity: new-cmd-probe-source-826
      infraId: qaauto1
      name: new-cmd-probe-source-ot6-0xd
      values:
        - name: COMPARATOR_VALUE
          value: <+input>
      weightage: 10
  serviceAccountName: litmus
  vertices:
    - name: v-ae8
      start:
        faults:
          - name: gcp-vm-service-kill-acu
    - end:
        faults:
          - name: gcp-vm-service-kill-acu
      name: v-0z5
      start:
        probes:
          - name: new-cmd-probe-source-ot6-0xd
    - end:
        probes:
          - name: new-cmd-probe-source-ot6-0xd
      name: v-886
      start:
        actions:
          - name: test-action-008-86c
    - end:
        actions:
          - name: test-action-008-86c
      name: v-end

harness_create body for above (snake_case keys — manifest is the above YAML as a compact JSON string):
{"id":"218b1053-e0d6-40d6-bf00-1fecc0fc0faf","identity":"tryexpcreation01","name":"try-exp-creation-01","manifest":"{\\"apiVersion\\":\\"litmuschaos.io/v1beta1\\",\\"kind\\":\\"ChaosExperiment\\",\\"metadata\\":{\\"name\\":\\"try-exp-creation-01\\",\\"namespace\\":\\"hce\\"},\\"spec\\":{\\"actionRef\\":[{\\"continueOnCompletion\\":false,\\"identity\\":\\"test-action-008\\",\\"infraId\\":\\"qaauto1\\",\\"name\\":\\"test-action-008-86c\\",\\"values\\":[{\\"name\\":\\"DURATION\\",\\"value\\":\\"<+input>\\"},{\\"name\\":\\"VARIABLES_0_variable1\\",\\"value\\":\\"<+input>\\"}]}],\\"cleanupPolicy\\":\\"delete\\",\\"experimentId\\":\\"218b1053-e0d6-40d6-bf00-1fecc0fc0faf\\",\\"experimentRunId\\":\\"\\",\\"faultRef\\":[{\\"authEnabled\\":false,\\"identity\\":\\"gcp-vm-service-kill\\",\\"infraId\\":\\"qaauto1\\",\\"isEnterprise\\":true,\\"name\\":\\"gcp-vm-service-kill-acu\\",\\"values\\":[{\\"name\\":\\"TOTAL_CHAOS_DURATION\\",\\"value\\":90},{\\"name\\":\\"NODE_LABEL\\",\\"value\\":\\"Node_Some_Vlaue\\"},{\\"name\\":\\"VM_INSTANCE_NAME\\",\\"value\\":\\"<+input>\\"},{\\"name\\":\\"SERVICE_NAME\\",\\"value\\":\\"<+input>\\"},{\\"name\\":\\"VM_USERNAME\\",\\"value\\":\\"<+input>\\"},{\\"name\\":\\"ZONE\\",\\"value\\":\\"<+input>\\"},{\\"name\\":\\"GCP_PROJECT_ID\\",\\"value\\":\\"<+input>\\"}]}],\\"infraId\\":\\"demo/qaauto1\\",\\"infraType\\":\\"KubernetesV2\\",\\"probeRef\\":[{\\"duration\\":\\"30s\\",\\"identity\\":\\"new-cmd-probe-source-826\\",\\"infraId\\":\\"qaauto1\\",\\"name\\":\\"new-cmd-probe-source-ot6-0xd\\",\\"values\\":[{\\"name\\":\\"COMPARATOR_VALUE\\",\\"value\\":\\"<+input>\\"}],\\"weightage\\":10}],\\"serviceAccountName\\":\\"litmus\\",\\"vertices\\":[{\\"name\\":\\"v-ae8\\",\\"start\\":{\\"faults\\":[{\\"name\\":\\"gcp-vm-service-kill-acu\\"}]}},{\\"end\\":{\\"faults\\":[{\\"name\\":\\"gcp-vm-service-kill-acu\\"}]},\\"name\\":\\"v-0z5\\",\\"start\\":{\\"probes\\":[{\\"name\\":\\"new-cmd-probe-source-ot6-0xd\\"}]}},{\\"end\\":{\\"probes\\":[{\\"name\\":\\"new-cmd-probe-source-ot6-0xd\\"}]},\\"name\\":\\"v-886\\",\\"start\\":{\\"actions\\":[{\\"name\\":\\"test-action-008-86c\\"}]}},{\\"end\\":{\\"actions\\":[{\\"name\\":\\"test-action-008-86c\\"}]},\\"name\\":\\"v-end\\"}]}}","infra_id":"demo/qaauto1","infra_type":"KubernetesV2","description":"description for experiment","is_single_run_cron":false,"tags":["tag:1","tag:2","fault=gcp-vm-service-kill","probe=new-cmd-probe-source-826"]}

Linux/Windows manifest differences (infra_id body field is always composite for all types):
- metadata.namespace: absent (K8s only)
- spec.serviceAccountName: absent (K8s only)
- spec.experimentRunId: absent (K8s only, set to "" initially)
- spec.infraId: UUID alone (K8s uses composite envId/infraId)
- spec.infraType: 'Linux' or 'Windows' instead of 'KubernetesV2'
- faultRef/probeRef/actionRef infraId: same UUID as spec.infraId (K8s uses short ID e.g. 'qaauto1')`;

export const descExperimentManifest = `Full experiment specification as a JSON string. Must contain a valid apiVersion field with suffix /v1alpha1, /v1alpha2, or /v1beta1. For Kubernetes v1beta1 experiments, spec.faultRef must contain at least one fault — empty faultRef array is rejected. Empty string or invalid JSON will fail.`;

export const descExperimentInfraType = `Infrastructure type for the experiment. Required — no default value; empty/invalid errors with 'infra type is not supported'.
Valid values (case-sensitive string enum):
- "Kubernetes" — Legacy Kubernetes infrastructure (v1)
- "KubernetesV2" — New Kubernetes infrastructure (v2, recommended)
- "Linux" — Linux machine-based infrastructure
- "Windows" — Windows machine-based infrastructure
- "windows" — Lowercase alias kept for backward compatibility (prefer "Windows")
- "CloudFoundry" — Cloud Foundry infrastructure
- "Container" — Container-based infrastructure
Must be provided together with infra_id — both are required.`;

export const descExperimentInfraIdCreate = `Target infrastructure reference. Must be provided together with infra_type — both are required.
Composite format: "{environmentIdentifier}/{infrastructureIdentifier}" (e.g. "demo/qaauto1"). Applies to ALL infra types.

If infra_id is not already known, discover it:
  Step 1 — List environments: call harness_list resource_type=chaos_environment. Present environment names and identifiers to the user and let them pick one.
  Step 2 — List infrastructures: call harness_list resource_type=chaos_k8s_infrastructure (for Kubernetes/KubernetesV2) or chaos_infrastructure (for Linux/Windows/Container/CloudFoundry) with environment_id=<selected env>. Only infrastructures where status=ACTIVE AND isChaosEnabled=true are valid — exclude all others. Present only valid infras to the user. If none are valid, do not proceed.
  Step 3 — Build infra_id: combine as "{environmentIdentifier}/{infraID}" (e.g. environment "demo" + infra "qaauto1" = "demo/qaauto1").`;

export const descExperimentCronSyntax = `Optional cron expression for scheduling recurring experiment runs (e.g. '0 0 * * *' for daily). When provided, the experiment type is automatically set to CronExperimentV2. NOT validated at save time — invalid cron will fail when the schedule is actually enabled. Omit for one-time experiments.`;

// ── Service Discovery ───────────────────────────────────────────────────
//
// Service Discovery (SD) is a Chaos sub-feature. An SD agent runs in a
// Kubernetes cluster and continuously inventories the cluster using the
// Kubernetes API plus eBPF (kprobe) for real-time network traffic. The
// inventory is persisted to the Harness `servicediscovery` backend and
// consumed by Chaos Engineering to pick targets, fault types, and
// validations. All read endpoints return read-only snapshots from the
// agent's last sync.

// Shared filter / behavior descriptions
export const descSDAgentIdentity = `Service Discovery agent identity — the path segment shown in the SD UI URL (e.g. 'chaosinfra'). Each agent is bound to one Harness environment and one Kubernetes cluster.`;

export const descSDEnvironmentId = `Harness environment identifier the SD agent is bound to (e.g. 'dev'). Required by SD's AgentAccessCheck middleware to resolve the agent — the same agent identity may exist in multiple environments.`;

export const descSDAgentListEnvironmentId = `Optional narrowing filter — the LIST agents endpoint does not require it (unlike discovered_namespace/discovered_service/discovered_network_map, which use AgentAccessCheck and require both agent_identity + environment_id). Omit to list agents across every environment in scope.`;

export const descSDFetchAll = `When true, fetch every result and ignore page/limit (the API returns the full unpaginated list). Useful for small/medium clusters; avoid on very large clusters.`;

export const descSDAgentDiagnostic = `404 from SD endpoints almost always means agent_identity or environment_id is wrong — both are required for AgentAccessCheck to resolve the agent. Both can be confirmed from the SD UI URL or via discovered_agent list.`;

// discovered_agent
export const descDiscoveredAgent = `Service Discovery agent — one SD deployment running inside a customer's Kubernetes cluster, bound to a single Harness environment. Its 'identity' field is the value other resources take as 'agent_identity' (discovered_namespace / discovered_service / discovered_network_map) and as 'agent_id' (chaos_service create/update). Soft-deleted agents are hidden from list results. The token field is never returned.`;

export const descListDiscoveredAgents = `List Service Discovery agents in the given account/org/project scope. Call this before discovered_namespace, discovered_service, or discovered_network_map. Use the row's identity as agent_identity and its environmentIdentifier as environment_id. Use that identity; do not assume a chaos_k8s_infrastructure identity is an agent id. Optional environment_id narrows to one environment; omit to list agents across all environments in scope. Optional search does a case-insensitive regex match on the agent name. Supports page/limit pagination or all=true to fetch everything (all=true also skips per-agent installation/service/network-map count enrichment, so responses are lighter).`;

export const descDiscoveredAgentSearch = `Case-insensitive substring match against the SD agent name field.`;

// discovered_namespace
export const descDiscoveredNamespace = `Read-only snapshot of a Kubernetes Namespace recorded by a Service Discovery agent — includes the namespace name, UID, resource version, labels, annotations, owner references, and the full corev1.NamespaceSpec/Status from the cluster's last sync. Use namespaces as the scope boundary when listing discovered_service or future discovered_workload/discovered_connection resources for the same agent.`;

export const descListDiscoveredNamespaces = `List Kubernetes namespaces snapshotted by a Service Discovery agent.
Do not call until agent_identity and environment_id are set. If either is missing, harness_list resource_type=discovered_agent and use that row's identity and environmentIdentifier. Use that identity; do not assume a chaos_k8s_infrastructure identity is an agent id.
Returns live namespaces only. Optional name filter is an exact case-sensitive match. Supports page/limit pagination or all=true to fetch everything.`;

export const descSDNamespaceNameFilter = `Filter namespaces by name — EXACT case-sensitive equality match against the Kubernetes namespace name (the SD backend wraps this in a Mongo equality filter, not a regex). For partial/fuzzy lookup, list all namespaces (use 'all=true') and filter client-side. Note: this differs from discovered_service's 'search' param, which IS case-insensitive substring.`;

// discovered_service
export const descDiscoveredService = `Read-only snapshot of a logical 'service' discovered by an SD agent. NOT limited to Kubernetes Services — the same resource type covers K8s Services / Workloads / Nodes, AWS load balancers (ALB/NLB/CLB), EC2 instances, Lambda functions, RDS, Linux/Windows VMs, Linux/Windows VM processes, and a generic 'Other' catch-all. The 'type' field discriminates which 'spec.*' block is populated. For Kubernetes services, 'spec.kubernetes' carries the K8s Service (cluster IPs, ports, type, external name) plus backing workloads (Deployment/StatefulSet/DaemonSet/Job/CronJob/RC) and pod replicas with phase, plus an optional cross-link to a Harness CD service.`;

export const descListDiscoveredServices = `List logical services discovered by an SD agent — covers Kubernetes Services/Workloads, AWS resources (ALB/NLB/CLB, EC2, Lambda, RDS), VMs, and VM processes.
Do not call until agent_identity and environment_id are set. If either is missing, harness_list resource_type=discovered_agent and use that row's identity and environmentIdentifier. Use that identity; do not assume a chaos_k8s_infrastructure identity is an agent id.
Optional namespace filter applies an equality match on spec.kubernetes.namespace (useful for K8s-typed records). Optional search applies a case-insensitive regex on the service name. For L4 traffic use the discovered_service execute actions: list_connections (the graph the UI draws), list_traffic (raw edges), list_dependencies (one service), get_fault_params (one edge) and list_buckets (hourly counters for one edge).

IMPORTANT — pass compact: false on this call. The actionable payload lives inside spec.kubernetes.* (backing workloads with kind/uid, pod replicas with phase, service ports, cluster IPs, GKE NEG annotations) which the default compact mode strips because spec is not in the generic whitelist. The compacted view will silently drop these fields without indicating they exist.`;

export const descSDNamespaceFilter = `Filter discovered services by Kubernetes namespace (exact match on spec.kubernetes.namespace). Only meaningful for records with a Kubernetes-typed spec; non-K8s records (Lambda, EC2, VMs) won't match.`;

export const descSDSearchFilter = `Case-insensitive substring search on the discovered service's name field.`;

// discovered_network_map
export const descDiscoveredNetworkMap = `Service-discovery network map — the raw, per-agent inventory of services + connections discovered by an SD agent inside a single Kubernetes cluster.

This is step 3 of the chaos onboarding journey (see chaos_application_map for the full lifecycle):
  SD agent installed → discovers namespaces/services/workloads → user selects subset into an SD network map (this resource) → promoted into a chaos_application_map → experiments can target workloads inside it.

Use this resource to inspect what an SD agent has discovered BEFORE it is grouped/promoted into a chaos_application_map (e.g. to debug "why is my service missing from the application map?").

Returns name, identity, description, tags, environmentIdentifier, agentID, rules, resources (NetworkMapEntity[] — services in the map, each with kubernetes namespace + kind + hasWorkload metadata), and connections (eBPF-derived).`;

export const descListDiscoveredNetworkMaps = `List service-discovery network maps for a specific SD agent and environment.
Do not call until agent_identity and environment_id are set. If either is missing, harness_list resource_type=discovered_agent and use that row's identity and environmentIdentifier. Use that identity; do not assume a chaos_k8s_infrastructure identity is an agent id.
Supports search (name substring) and the all toggle (default false → server returns paginated chunk; true → server returns full list and skips the user-name enrichment loop).`;

export const descSDNetworkMapSearch = `Case-insensitive substring match on network-map name. Optional.`;

// discovered_service execute actions
export const descListDiscoveredServiceConnections = `List every service-to-service L4 connection seen by one SD agent: the service graph the SD UI draws.
Params: agent_identity and environment_id (required, same as discovered_service list); limit (optional, caps this traffic page, default and maximum 5000); cursor (optional, the nextCursor from the previous response). Omit cursor for the newest edges. The server returns nextCursor when more traffic edges exist; pass it as cursor to read the next slice. The connection fallback (source connection) is unpaged and uncapped, returns the complete legacy result in one response, ignores limit and cursor, and leaves nextCursor empty.
The result 'source' says where the rows came from. traffic: aggregated edges from the node collector; rows add sourceType/destinationType (discoveredService, node, external, unknown), destinationHostname, counters (connections, closed, failed, bytesToServer, bytesToClient, durationMsTotal), observedBy, firstSeenAt and lastSeenAt, and sourceID or destinationID is empty when that end is not a discovered service. connection: the older records with only service ids, names, namespaces, IP and port. The server returns traffic when traffic discovery is on for the account and the agent has edges.`;

export const descListDiscoveredServiceDependencies = `List one discovered service's traffic edges: upstream (its callers) and downstream (what it calls).
Params: agent_identity and environment_id (required); service_id (required, the discovered_service 'id', not its name); limit (optional, edges per direction, default 1000, maximum 5000); direction (optional, upstream or downstream, to query only that direction); upstream_cursor and downstream_cursor (optional, the nextUpstreamCursor and nextDownstreamCursor from the previous response). resource_id fills service_id when that field is omitted and does not replace agent_identity. A direction that returns its next cursor has more edges; pass that cursor back to read them. In an unfiltered response, a direction without a next cursor is complete. When an unfiltered response has only one next cursor, set direction to that direction and pass only its cursor; the completed direction returns empty. A direction excluded by a direction filter was not queried and must not be treated as complete. A lone cursor without its matching direction is rejected. When both directions have next cursors, omit direction and pass both to continue together.
Each row has direction (upstream or downstream), the source and destination peers, protocol, port, counters, observedBy, firstSeenAt and lastSeenAt. The result also reports upstream and downstream counts. Only traffic edges are returned, so the list is empty when traffic discovery is off; list_connections still covers that case.`;

export const descListDiscoveredServiceTraffic = `List the raw L4 traffic edges stored for one SD agent (serviceTrafficEdge), not the connection fallback the UI uses.
Params: agent_identity and environment_id (required); limit (optional, default 1000, maximum 5000); cursor (optional, the nextCursor from the previous response). Omit cursor for the newest edges. The server returns nextCursor when more edges exist; pass it as cursor to read the next slice. An edge id from any page can be passed to get_fault_params and list_buckets.
Each edge has id, source and destination peers (type is discoveredService, node, external or unknown, plus name, namespace, hostname, ip), port, protocol, observedBy (client, server or both), counters (connections, closed, failed, bytesToServer, bytesToClient, durationMsTotal), entryPoint, firstSeenAt and lastSeenAt. Empty when traffic discovery is off or the agent has not pushed edges. Take an edge id from here for get_fault_params and list_buckets.`;

export const descGetTrafficEdgeFaultParams = `Return the inputs a network fault needs to disrupt one traffic edge: run it on the source, filtered to the destination.
Params: agent_identity and environment_id (required); edge_id (required, the edge id from list_traffic). resource_id fills edge_id when that field is omitted and does not replace agent_identity.
Returns edgeID, target (the source peer), destinationHosts, destinationIPs and destinationPorts. 404 when the edge does not belong to the agent. 422 when the destination is a discovered service with no service IP and no live pod IP, so there is no address to filter on.`;

export const descListTrafficBuckets = `List the hourly client and server counters stored for one traffic edge.
Params: agent_identity and environment_id (required); edge_id (required, the edge id from list_traffic); from and to (optional RFC3339 instants). resource_id fills edge_id when that field is omitted and does not replace agent_identity. Omit both for the last 24 hours. from must be before to, and the window cannot exceed 30 days.
Each item has bucketStart plus client and server counters (connections, closed, failed, bytesToServer, bytesToClient, durationMsTotal). Hours with no traffic are absent. 400 for a bad window, 404 when the edge does not belong to the agent.`;

export const descExperimentIdUUID = `Experiment UUID (v4). Optional for create — the server auto-generates a UUID when omitted; only pass an id if you need to control it explicitly. For update, pass the exact id from harness_get to avoid creating a duplicate.`;

export const descListMetadata = `List lightweight metadata (identity, name, description, tags) via the chaos-manager v3 list-metadata API. Faster than the full list when you only need to pick an identity. Optional body.identifiers limits the result to those identities. Search, tags, sort, and include_all_scope are query params. For experiments the identity is the slug, not the experiment UUID — update_cron needs the UUID from chaos_experiment list or get.`;

export const descBodyListMetadata = `Optional. Pass identifiers to restrict the metadata list to those identities. Omit the body to list metadata in the current scope.`;

export const descMetadataIdentifiers = `Identities to include. Array of strings, or a comma-separated string. Omit to list metadata for the scope.`;

export const descMetadataSearch = `Case-insensitive search on name and identity. Probe documents store the id in probe_id, so searching by probe id does not match; pass identifiers to filter probes by id. Name search still works.`;

export const descMetadataSortField = `Sort field the v3 API accepts: name, lastUpdated, experimentName, lastExecuted, createdAt. experimentName and lastExecuted only order experiments. Probes, faults, actions, and hubs do not store those fields, so sorting by them does not change their order.`;

export const descMetadataSortAscending = `When true, sort ascending. Default false (descending).`;

export const descMetadataTags = `Comma-separated tags. Matched the same way as other chaos v3 tag filters.`;

export const descUpdateExperimentCron = `Enable, disable, or replace the cron expression for up to 20 experiments. POST /v3/experiments/update-cron. action is Enable, Disable, or Update. Update requires cronSyntax (cron_syntax is accepted). Enable fails for an experiment that has no cron expression yet (that id is returned in failedIDs). Pass experiment UUIDs from chaos_experiment list or get (experimentID). list_metadata returns the identity slug, which this lookup does not match: the call then returns empty successIDs and failedIDs and changes nothing.`;

export const descBodyUpdateExperimentCron = `Send experimentIDs (1-20 experiment UUIDs from chaos_experiment list or get) and action (Enable, Disable, or Update). experiment_ids is accepted. cronSyntax is required when action is Update; cron_syntax is accepted. Do not send the list_metadata identity slug.`;

export const descCronExperimentIds = `Field name: experimentIDs; experiment_ids is accepted. Experiment UUIDs from chaos_experiment list or get (the experimentID value). Not the identity slug from list_metadata. Array of strings, or one comma-separated string. Maximum 20.`;

export const descCronAction = `Enable turns an existing cron schedule on. Disable turns it off. Update replaces cronSyntax (required for Update).`;

export const descCronSyntax = `Field name: cronSyntax; cron_syntax is accepted. Cron expression. Required when action is Update; that call is rejected without it. Enable and Disable do not use it, so the schema does not mark it required on every call.`;

export const descChaosDashboard = `An out-of-the-box Resilience Testing dashboard seeded into every project. You cannot create or delete these. The catalog sets name, description, category, and dashboardID. Users only change tags and whether it is a favourite.
Categories are Experiment Activity, Experiment Outcomes & Scores, Authoring and People, and Coverage & Gap Analysis. Identities include experiments-by-target, experiment-outcomes-summary, resilience-score-trend-per-experiment, resilience-score-trend-per-service-target, resilience-regression-detection-post-deploy, experiment-creation-trend-by-user, and service-test-coverage. List them rather than guessing. dashboardID is the embedded dashboard id and may still be a placeholder until the backend catalog is filled in. Listing and tagging still work.
Supports list, get, and update.`;

export const descListDashboards = `List the project's dashboards. Each item has identity, name, description, tags, category, isFavourite, and dashboardID.
Optional filters: search (name), tags, category (one of the four catalog categories), favourite (true = only favourites, false = only the rest, omit = both), sort_field (name, lastUpdated, or createdAt), sort_ascending. Page is 0-based, limit defaults to 15.
The response also includes counts for the whole project, ignoring the current filter: counts.all, counts.favourites, counts.categories, and counts.tags. Use counts to render the sidebar. Do not sort by experimentName or lastExecuted — dashboards do not store those fields.`;

export const descGetDashboard = `Get one dashboard by identity (for example experiments-by-target). Returns the same fields as list, plus createdBy and updatedBy. Use this before update so you can send the current tags back.`;

export const descUpdateDashboard = `Update a dashboard's tags and, optionally, its favourite flag. Name, description, and category cannot be changed. tags is required on every update because the API replaces the tag list — omitting it clears existing tags, including when you only want to change is_favourite. Get the dashboard first and pass its current tags back.`;

export const descBodyDashboardUpdate = `tags is required and replaces the dashboard's tag list. is_favourite is optional; omit it to leave the favourite flag unchanged.`;

export const descDashboardSearch = `Case-insensitive search on dashboard name.`;

export const descDashboardCategory = `Category filter. Valid: "Experiment Activity", "Experiment Outcomes & Scores", "Authoring and People", "Coverage & Gap Analysis".`;

export const descDashboardFavourite = `When true, only favourited dashboards. When false, only dashboards that are not favourited. Omit to return both.`;

export const descDashboardTags = `Comma-separated tags to filter on.`;

export const descDashboardSortField = `Sort field. Valid: name, lastUpdated, createdAt. Dashboards do not store experimentName or lastExecuted, so those sorts do not change order.`;

export const descDashboardIsFavourite = `Set or clear the favourite flag for this user-facing dashboard.`;

export const descDashboardTagsBody = `Replacement tag list. Required on every update, even a favourite-only change. Array of strings, or a comma-separated string. Pass [] to clear tags.`;

export const descChaosImageRegistry = `Image registry singleton for a Harness scope. One document per account, org, project, or infrastructure (pass infra_id for the infra-level registry). Default scope is the project. Pass resource_scope=account or resource_scope=org to read or write a higher scope. Do not pass resource_id — scope plus optional infra_id is the identity. Pass infra_id on get, create, update, and resolve; get and resolve read it from the query, create and update also write it on the body. Use the resolve execute action to see which scope's registry actually applies, including when a parent blocks child overrides. Update replaces the whole document: get first and send every field back. isDefault cannot be combined with infra_id; is_default is accepted.`;

export const descGetImageRegistry = `Get the image registry for the current scope. There is no resource_id. Scope is the account, org, or project (resource_scope; default is the project). Pass infra_id only for the registry stored on one chaos infrastructure.
A missing document does not 404. The API returns the platform default with isDefault=true, registryServer, and registryAccount filled from server config. A saved document also returns isPrivate, secretName, allowChildOverride, useCustomImages, customImages, artifactType, connectorRef, and connectorSpec.`;

export const descCreateImageRegistry = `Create the image registry for this scope. One document per scope. If one already exists, create fails — use update, which upserts.
Two ways to set it:
- Legacy: registry_server (host, such as docker.io) and registry_account (account or namespace). Do not set artifact_type.
- Connector: artifact_type plus connector_ref. artifact_type is DockerRegistry, Ecr, GoogleArtifactRegistry, or Har. Ecr also needs connector_spec.region. GoogleArtifactRegistry also needs connector_spec.registry_hostname, connector_spec.project, and connector_spec.repository. DockerRegistry and Har do not need connector_spec.
Optional: infra_id (infra-level registry; omit for the scope singleton), is_private, secret_name (the pull secret, required in practice when is_private is true), is_default, allow_child_override, use_custom_images, custom_images.
Do not send is_default together with infra_id. The API drops the infra id and writes the scope singleton instead.`;

export const descUpdateImageRegistry = `Replace the image registry for the current scope. The API writes every field, so omitted flags become false and omitted custom images are cleared. Get the registry first and send the current document back. Required body fields: isPrivate, isDefault, allowChildOverride, useCustomImages, customImages (use {} when there are none), and artifactType. is_private, is_default, allow_child_override, use_custom_images, custom_images, and artifact_type are accepted. secret_name is required when isPrivate is true. artifactType must be copied from get; send "" only when get had no connector. When artifactType is DockerRegistry, Ecr, GoogleArtifactRegistry, or Har, also send connector_ref, and send connector_spec when that type needs it (Ecr: region; GoogleArtifactRegistry: registryHostname, project, repository). registry_server and registry_account are required when artifactType is "". Do not combine isDefault with infra_id. Creates the document when none exists.`;

export const descResolveImageRegistry = `Read the image registry that actually applies at this scope (GET /v3/image-registries/resolve). Nothing is saved.
The API walks account, then org, then project, then infra (when you pass infra_id). A parent with allowChildOverride=false stops the walk. A missing parent also stops it — someone at that scope has to allow overrides before a child can have its own registry.
Returns effectiveConfig (the registry fields that will be used) and blockedByScope (account, org, or project) when a parent blocks the child. Use this before telling the user which registry their experiments will pull from. Get returns only the document stored at the scope you asked for, which may not be the one that applies.`;

export const descBodyImageRegistry = `Create body. Legacy mode: registry_server and registry_account. Connector mode: artifact_type (DockerRegistry, Ecr, GoogleArtifactRegistry, Har) and connector_ref. Ecr also needs connector_spec.region. GoogleArtifactRegistry also needs connector_spec.registryHostname, project, and repository. Optional: infra_id, is_private, secret_name, is_default, allow_child_override, use_custom_images, custom_images. Do not set is_default together with infra_id.`;

export const descBodyImageRegistryUpdate = `Full replace. Field names: isPrivate, isDefault, allowChildOverride, useCustomImages, customImages, and artifactType are required. is_private, is_default, allow_child_override, use_custom_images, custom_images, and artifact_type are accepted. customImages may be {}. artifactType is the value from get, or "" when get had no connector. secret_name is required when isPrivate is true. When artifactType is "", registry_server and registry_account are required. When artifactType is a connector type, connector_ref is required, and connector_spec is required for Ecr and GoogleArtifactRegistry. Do not set isDefault together with infra_id.`;

export const descImageRegistryServer = `Registry host. Required in legacy mode (no artifact_type). Example: docker.io or a private registry hostname.`;

export const descImageRegistryAccount = `Registry account or namespace. Required in legacy mode (no artifact_type).`;

export const descImageRegistryInfraId = `Infrastructure id. Omit for the account, org, or project singleton. Set it to read or write the registry stored on that infrastructure. Pass it as a param on get, create, update, and resolve so the same document is addressed. Cannot be combined with is_default: the API drops infra id when storing the platform default.`;

export const descImageRegistryPrivate = `When true, pulls use secret_name.`;

export const descImageRegistrySecretName = `Kubernetes image-pull secret name. Used when is_private is true.`;

export const descImageRegistryDefault = `When true, store the platform default registry for this scope. Do not combine with infra_id: the API builds a new request that has an empty infra id, so the write hits the account, org, or project singleton and leaves the infrastructure document unchanged. The API validator still requires registry_server and registry_account when artifact_type is omitted; those values are replaced by the platform default.`;

export const descImageRegistryAllowOverride = `When true, child scopes (org, project, infra) may override this registry. When false, resolve reports this scope as blockedByScope for children.`;

export const descImageRegistryUseCustomImages = `When true, chaos components use custom_images instead of the default image names.`;

export const descImageRegistryCustomImages = `Image overrides. Optional on create. Keys: log_watcher, ddcr, ddcr_lib, ddcr_fault, load_test_runner.`;

export const descImageRegistryPrivateUpdate = `Field name: isPrivate; is_private is accepted. When true, pulls use secret_name.`;

export const descImageRegistryDefaultUpdate = `Field name: isDefault; is_default is accepted. When true, store the platform default registry for this scope. Do not combine with infra_id.`;

export const descImageRegistryAllowOverrideUpdate = `Field name: allowChildOverride; allow_child_override is accepted. When true, child scopes may override this registry. When false, resolve reports this scope as blockedByScope for children.`;

export const descImageRegistryUseCustomImagesUpdate = `Field name: useCustomImages; use_custom_images is accepted. When true, chaos components use customImages instead of the default image names. custom_images is accepted.`;

export const descImageRegistryCustomImagesUpdate = `Field name: customImages; custom_images is accepted. Required on every update. Send the object from get, or {} when there are none. Omitting it clears stored images. Keys: logWatcher, ddcr, ddcrLib, ddcrFault, loadTestRunner. log_watcher, ddcr_lib, ddcr_fault, and load_test_runner are accepted.`;

export const descImageRegistryArtifactTypeUpdate = `Field name: artifactType; artifact_type is accepted. Required on every update. Copy it from get. Send "" when get had no connector. Omitting the field clears connector mode. Valid connector values: DockerRegistry, Ecr, GoogleArtifactRegistry, Har. When one of those is set, connector_ref is required.`;

export const descImageRegistryConnectorSpecUpdate = `Field name: connector_spec. Required when artifactType is Ecr (region) or GoogleArtifactRegistry (registryHostname, project, repository). artifact_type and registry_hostname are accepted. Copy it from get when that document has a connector spec. DockerRegistry and Har do not need it.`;

export const descListExperimentsV3 = `Same as chaos_experiment list: GET /v3/experiments. harness_list calls this path.
Each item includes experimentId (the UUID update_cron needs), identity (the slug), name, description, tags, cronSyntax, experimentType, isCronEnabled, infra, and recent runs.
Filters, all optional: search (name and identity; harness_list search_term is the same filter), tags, experiment_ids (UUIDs), identities (slugs), infra_types, infra_ids, experiment_type (experiment, cronexperiment, or gameday), is_cron_enabled, my_experiments, exclude_automation, status, environment_id, start_time, end_time (unix millis), sort_field (name, lastUpdated, experimentName, lastExecuted, createdAt), sort_ascending. Page is 0-based. harness_list size is the page size and maps to limit. There is no experiment_name or target_network_map_ids filter.`;

export const descCreateExperimentV3 = `Same as chaos_experiment create: POST /v3/experiments. harness_create calls this path.
Required: name, identity (slug, unique in the project), manifest (the experiment JSON or YAML string), infra_type, and infra_id. infra_type is Kubernetes, KubernetesV2, Linux, or Windows. infra_id is the chaos infrastructure id; for Kubernetes it is usually environmentId/infraId.
Optional: experiment_id (UUID; the server generates one when omitted), description, tags, cron_syntax, is_single_run_cron (true runs the cron once), experiment_type, validate_manifest (true asks the API to validate the manifest before save).
Do not use the identity from list_metadata as experiment_id. Those are different fields.`;

export const descBodyExperimentTemplateWrite = `Create or replace an experiment template inside a chaos hub.
Required: hub_identity (the hub from chaos_hub list; sent as a query param) and manifest (the full template body as a string). Update also needs template_id, the template identity from list or get.
Update replaces the manifest. Get the template, change the manifest, and send the whole thing back. A partial manifest overwrites the stored template.`;

export const descUpdateAction = `Replace an existing chaos action (PUT /rest/actions/{action_id}).
Required: action_id (path, from list or get), name, type, and infrastructure_type. type is delay, customScript, or container. infrastructure_type is Kubernetes, KubernetesV2, Linux, Windows, CloudFoundry, or Container.
Optional: description, tags, action_properties, variables, run_properties, inputs. For type=delay, action_properties is { delayAction: { duration } } (a duration string such as 30s). The API stores the body you send. Get the action first and include action_properties when the action has them, or the stored properties are cleared.`;

export const descTemplateEntityWrite = `Create or replace a fault, probe, or action template in a chaos hub. hub_identity is required on every call (query param, from chaos_hub list).
All three require name and identity. Then:
- Fault template: type (fault name, such as pod-delete), infra_type, and spec. spec is faulttemplate.Spec: { chaos: { faultName, params }, target? }. Copy spec from chaos_fault_template get. A hand-built spec fails validation. { faults: [] } is a ChaosGuard fault_spec, not this object.
- Probe template: type (httpProbe, cmdProbe, promProbe, k8sProbe, sloProbe, datadogProbe, dynatraceProbe, apmProbe, or containerProbe), infrastructure_type, and probe_properties. probe_properties holds exactly one of those keys, and the probe body goes under it (probe_properties.httpProbe for an HTTP probe). Copy probeProperties from chaos_probe_template get on update. Do not nest probeProperties inside probe_properties, and do not send a flat map such as { probeTimeout }.
- Action template: type (delay, customScript, or container), infrastructure_type, and action_properties. For delay this is { delayAction: { duration } }. Copy actionProperties from chaos_action_template get on update.
Update also needs template_identity and replaces the stored template. runProperties, variables, and inputs are optional and use the camelCase names the get response returns.`;

export const descUpdateK8sInfra = `Update a Kubernetes chaos infrastructure registration (PUT /rest/v2/infrastructure). This changes the Harness record (name, namespace, service account). It does not reinstall the agent in the cluster.
Required: identity (the chaos infra slug), name, environment_id, infra_namespace (default in the product is hce), and service_account (default is litmus).
Optional: description, tags, infra_scope (CLUSTER or NAMESPACE), infra_type (KUBERNETES or KUBERNETESV2). Send the values from get. The API writes the fields you pass.`;

export const descDeleteK8sInfra = `Delete a Kubernetes chaos infrastructure registration. Path is /rest/v2/infrastructure/{environment_id}/{infra_id}. Both environment_id and infra_id are required. This removes the Harness record. It does not uninstall the agent from the cluster. Destructive.`;

export const descGetK8sInfraYaml = `Preview the install YAML for a Kubernetes chaos infrastructure (POST /rest/v2/infrastructure/yaml). Nothing is saved.
Required: identity, environment_id, infra_namespace, and service_account. Use the same values you would pass to create or update. The response is the YAML the user applies in the cluster.`;

export const descK8sInfraById = `Operates on one Kubernetes chaos infrastructure. Pass infra_id (the chaos infra identity). No body.
get_manifest returns the installed manifest. helm_command returns the helm install command.`;

export const descMachineInfraWrite = `Register or update a Linux or Windows machine chaos infrastructure. infra_type is a query param and defaults to Linux. Pass Windows for a Windows machine. Do not use this for Kubernetes — that is chaos_k8s_infrastructure.
Create requires name and environment_id. Optional: description, tags, version (create only; update does not store version), load_enabled, k8s_infra_reference (the Kubernetes infra this machine is linked to for remote runs).
Update requires name and infra_id. Also send description, tags, load_enabled, and k8s_infra_reference from get unless you mean to change them. load_enabled is a bool. true or the string "true" enables load testing. The string "false" is false. Omit load_enabled and the API stores false, which turns load testing off.
Get and delete take infra_id. Delete is destructive.`;

export const descChaosOnboarding = `Guided resilience-testing onboarding session. Create also registers a chaos infrastructure for the chosen environment and CD infrastructure.
List, get, create, and delete use /rest/v2/onboarding. There is no update. The id on each list item is onboardingID. environmentRef on that item is the scoped environment id to reuse.
environmentRef is scope-qualified: a project environment is the id, an org environment is org.<id>, an account environment is account.<id>. Keep the prefix. A bare id is looked up in the project.
After create, the UI steps are execute actions: confirm_discovery, onboard_services, confirm_service_onboarding, trigger_risk_scan, risk_scan, confirm_risk_scan, list_services, confirm_network_map, confirm_experiment_creation, confirm_experiment_run, skip, and stop.
onboard_services, confirm_service_onboarding, trigger_risk_scan, risk_scan, confirm_risk_scan, and list_services return 403 unless the account feature flag CHAOS_RT_SERVICES_ENABLED is on.
stats (GET /v3/onboarding-stats) only counts progress. infrastructureScans moves when you create a chaos_risk_scan with scanType DiscoveryAgent. pipelineScans moves when you create chaos_pipeline_onboarding. The service scan on this session is trigger_risk_scan, not chaos_risk_scan.`;

export const descCreateOnboarding = `Start an onboarding session (POST /rest/v2/onboarding). This also registers a chaos infrastructure.
Required: environmentRef, infrastructureRef, and mode (Manual or Automatic). environment_id and infra_id are accepted and sent as environmentRef and infrastructureRef.
environmentRef is the scoped environment id: project id, org.<id>, or account.<id>. Keep that prefix.
Optional: serviceAccount, isAIEnabled, manualMethod (NetworkMap or Service when mode is Manual), discoveryAdvanceConfiguration, and chaosAdvanceConfiguration. Those two objects are the discovery and chaos advanced settings the product dialog sends (cron, delegate selectors, resource limits). Send them with the API's camelCase keys.
The API checks that the CD infrastructure exists in that environment.`;

export const descGetOnboardingStats = `Project onboarding progress (GET /v3/onboarding-stats). No body. This does not start a scan.
data.infrastructures, data.infrastructureScans, and data.pipelineScans are { available, onboarded }. data.chaosExperiments and data.loadTests are { onboarded }. A step is complete when onboarded is greater than zero.
To move infrastructureScans, create chaos_risk_scan with scanType DiscoveryAgent and source.discoveryAgent. To move pipelineScans, create chaos_pipeline_onboarding. To advance a service-onboarding session, use chaos_onboarding trigger_risk_scan.`;

export const descChaosPipelineOnboarding = `Turns a pipeline's CD infrastructure into a chaos target and then scans it. This is what moves stats.pipelineScans. It is not chaos_onboarding and not chaos_risk_scan.
List and create use /rest/pipeline-onboarding. get is the status for one pipeline. delete removes the onboarding record. can_onboard checks whether the pipeline can be onboarded before create.
Create requires pipelineIdentity. Optional: isAIEnabled, chaosAdvanceConfiguration, discoveryAdvanceConfiguration.`;

export const descGuardConditionWrite = `Create or replace a ChaosGuard condition. A condition says which faults, on which infrastructure, a rule is allowed to match.
Required body fields, and these are the names to send: condition_id, name, infra_type, fault_spec. infra_type is Kubernetes, KubernetesV2, Linux, or Windows. fault_spec.operator is EQUAL_TO or NOT_EQUAL_TO. fault_spec.faults is [{ faultType: FAULT_NAME or FAULT_GROUP, name }]. Fault names come from chaos_fault list.
When infra_type is Kubernetes or KubernetesV2, k8s_spec is required. When it is Linux or Windows, machine_spec is required. Do not rename those fields to k8sSpec or machineSpec. Inside the object the API reads infraSpec: { operator: EQUAL_TO | NOT_EQUAL_TO, infraIds: string[] }. infra_ids is accepted and sent as infraIds. A missing infraIds list is rejected because the API would store an empty infra set. On k8s_spec you may also send applicationSpec ({ operator, workloads }) and chaosServiceAccountSpec ({ operator, serviceAccounts }). On machine_spec you may send unverifiedProbe (ALLOWED or BLOCKED). A Kubernetes condition with only fault_spec is rejected.
Optional: description, tags. Update replaces the condition. Get it first and send fault_spec and k8s_spec or machine_spec back.`;

export const descGuardRuleWrite = `Create or replace a ChaosGuard rule. A rule binds user groups, conditions, and a time window. Experiments that hit the rule are allowed only inside that window.
Required body fields: rule_id, name, user_group_ids (Harness user group ids), condition_ids (from chaos_guard_condition list), and time_windows. The field name stays time_windows. Each item must use timeZone (IANA name, such as America/Los_Angeles), startTime (non-zero unix millis), and recurrence.type (Yearly, Monthly, Daily, Weekly, or None). Optional on each window: endTime, duration, recurrence.spec.until, recurrence.spec.value. time_zone and start_time are accepted and rewritten to timeZone and startTime. A window without startTime is rejected because the API would store 0.
is_enabled is optional. Omit it and the API stores false on both create and update, so the rule is disabled. Send true to enable it, or call the enable action afterwards. On update, copy the current is_enabled from get when you are not changing it.
Update replaces the rule. Get it first and send condition_ids and time_windows back.`;

export const descImageRegistryArtifactType = `Connector-backed registry type. Valid: DockerRegistry, Ecr, GoogleArtifactRegistry, Har. When set, connector_ref is required and registry_server/registry_account are not.`;

export const descImageRegistryConnectorRef = `Harness connector identifier. Required when artifact_type is set.`;

export const descImageRegistryConnectorSpec = `Artifact-specific coordinates. Ecr: { region }. GoogleArtifactRegistry: { registryHostname, project, repository }. DockerRegistry and Har do not need a spec.`;