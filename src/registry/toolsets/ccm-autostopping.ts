/**
 * CCM AutoStopping resources — `/lw/api/accounts/{accountId}/...` on lightwing.
 *
 * Documented helper file: it exports resource definitions that `ccm.ts` spreads into the `ccm`
 * toolset (so AutoStopping ships with the rest of Cloud Cost Management and needs no new toolset).
 *
 * Resource types: `autostopping_rule`, `autostopping_load_balancer`, `autostopping_schedule`.
 *
 * Scope: configuration CRUD, lifecycle actions and the pickers a caller needs to build a rule. There is no `list`:
 * listing, search and analytics (inventory, status, savings) are exposed to the knowledge-graph toolset as HQL
 * types (`ccm:autostop_rule`, `ccm:autostop_proxy`, `ccm:autostop_schedule`, `ccm:autostop_savings_record`).
 *
 * Exposure rule: only endpoints that lightwing protects with an RBAC permission (`config/rbac.yml`) are exposed.
 * Warmup, cooldown, sessions, bulk requests, recommendations, proxy onboarding and internal routes are left out.
 *
 * Safety model:
 *  - Rules are created in dry-run (`opts.dry_run=true`) unless the caller sends `dry_run=false` explicitly.
 *  - Turning dry run off (`disable_dry_run`) and enabling a rule are `high_write`; turning it on and disabling are `medium_write`.
 *  - Fields only the server may set (id, account, creator, status, timestamps, metadata) are stripped.
 */
import { encodePathSegment } from "../../utils/path.js";
import type { BodySchema, EndpointSpec, ParamsSchema, PathBuilderConfig, ResourceDefinition } from "../types.js";
import { lwResponseExtract } from "../extractors.js";

const KG_HINT =
  "for listing, search, status and savings analytics use the knowledge-graph toolset (HQL types ccm:autostop_rule, ccm:autostop_proxy, ccm:autostop_schedule, ccm:autostop_savings_record).";
const RULE_RES_TYPE = "autostop_rule";
const MAX_PAGE = 100;

type Input = Record<string, unknown>;
type Body = Record<string, unknown>;
type Action = EndpointSpec & { actionDescription: string };

// ---------------------------------------------------------------------------
// Input and path helpers
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bodyOf(input: Input): Body {
  return isObject(input.body) ? input.body : {};
}

function toText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function toBool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function toInt(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function dropUndefined(obj: Body): Body {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

function omitKeys(obj: Body, keys: readonly string[]): Body {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
}

function requireText(value: unknown, message: string): string {
  const text = toText(value);
  if (!text) throw new Error(message);
  return text;
}

const NUMERIC_IDS = new Set(["rule_id", "schedule_id"]);

/** `{name}` placeholders are filled from the input; rule and schedule ids must be numeric. */
function lwPath(template: string) {
  return (input: Input, config: PathBuilderConfig): string => {
    const accountId = config.HARNESS_ACCOUNT_ID;
    if (!accountId) throw new Error("Harness account ID is required for AutoStopping APIs");
    const path = template.replace(/\{(\w+)\}/g, (_match, key: string) => {
      const value = requireText(input[key], `${key} is required.`);
      if (NUMERIC_IDS.has(key) && !/^\d+$/.test(value)) throw new Error(`${key} must be a number (got "${value}").`);
      return encodePathSegment(value);
    });
    return `/lw/api/accounts/${encodePathSegment(accountId)}${path}`;
  };
}

const PARAM_DESCRIPTIONS: Record<string, string> = {
  rule_id: "AutoStopping rule id (also resource_id)",
  load_balancer_id: "Load balancer id (also resource_id)",
  cloud_account_id: "Cloud connector identifier the rule or load balancer uses",
  type: "Resource type to discover: all, instance, scale_group or database (default all)",
  text: "Optional TOML filter, e.g. name = \"web\" or regions = [\"us-east-1\"] (keys: name, id, tags, regions, resource_groups, vpc_id, zones, subnet_id, security_group_ids, security_group_names, public_ips, private_ips)",
  region: "Cloud region",
  zone: "Availability zone",
  vpc: "VPC / virtual network",
  vpc_id: "VPC id",
  subnet: "Subnet",
  subnet_id: "Subnet id",
  resource_group_name: "Azure resource group name",
  cluster: "Container cluster name",
  cluster_name: "Container cluster name",
  service: "Container service name",
  service_name: "Container service name",
  kind: "Load balancer kind: alb, app_gateway, autostopping_proxy or envoy",
  filter: "Tag filter",
  app_gateway_id: "Azure application gateway id",
  domain: "Domain to find hosted zones for",
  lb_id: "Cloud load balancer id",
  listener_id: "Load balancer listener id",
  tg_id: "Target group id",
};

interface PickerOptions {
  path: string;
  query: string[];
  required: string[];
  description: string;
  /** POST pickers send the optional `text` param as the request body `{ Text }`. */
  textBody?: boolean;
}

/** Read-only discovery call on lightwing; `required` lists path and query inputs that must be present. */
function picker({ path, query, required, description, textBody }: PickerOptions): Action {
  const pathVars = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  const fields = [...pathVars, ...query, ...(textBody ? ["text"] : [])];
  return {
    method: textBody ? "POST" : "GET",
    path,
    pathBuilder: lwPath(path),
    operationPolicy: { risk: "read", retryPolicy: "safe" },
    queryParams: Object.fromEntries(query.map((q) => [q, q])),
    ...(textBody ? { bodyBuilder: (input: Input) => ({ Text: toText(input.text) ?? "" }), bodySchema: NO_BODY_SCHEMA } : {}),
    paramsSchema: {
      fields: fields.map((name) => ({
        name,
        required: required.includes(name) || pathVars.includes(name),
        description: PARAM_DESCRIPTIONS[name] ?? name,
      })),
    } satisfies ParamsSchema,
    responseExtractor: lwResponseExtract,
    actionDescription: description,
  };
}

const NO_BODY_SCHEMA: BodySchema = {
  description: "No body needed: the target is resource_id (and params where the action description says so).",
  fields: [],
};

// ---------------------------------------------------------------------------
// autostopping_rule
// ---------------------------------------------------------------------------

/** Server-owned fields of a rule; the server sets them from the path, the session or its own state. */
const RULE_OMIT = ["id", "account_identifier", "created_by", "metadata", "status", "created_at", "updated_at"];

function ruleServiceOf(input: Input): Body {
  const service = bodyOf(input).service;
  return isObject(service) ? service : {};
}

function ruleBody(input: Input): { service: Body; deps?: unknown } {
  const body = bodyOf(input);
  if (!isObject(body.service)) {
    throw new Error("body.service is required: send { service: {...}, deps?: [...] }, the same shape harness_get returns.");
  }
  return { service: omitKeys(body.service, RULE_OMIT), deps: body.deps };
}

function ruleNote(defaultDryRun: boolean) {
  return (input: Input): string => {
    const service = ruleServiceOf(input);
    const opts = isObject(service.opts) ? service.opts : {};
    const dryRun = typeof opts.dry_run === "boolean" ? opts.dry_run : defaultDryRun;
    const name = toText(service.name) ?? "the rule";
    if (dryRun) {
      return `Dry-run rule "${name}": AutoStopping records what it would do and does not stop real resources.`;
    }
    return `LIVE rule "${name}" (opts.dry_run=false): after ${String(service.idle_time_mins ?? "?")} idle minutes AutoStopping will STOP its real resources and start them again on traffic.`;
  };
}

const RULE_BODY_SCHEMA: BodySchema = {
  description:
    "The shape harness_get returns: { service, deps? }. Edit a fetched rule and send it back. Server-owned fields (id, account_identifier, created_by, metadata, status, timestamps) are stripped. " +
    "service requires name, kind, cloud_account_id, idle_time_mins (minutes, 5-1440) and routing; fulfilment (on_demand | spot) is for kind instance; disabled must be false.",
  fields: [
    {
      name: "service",
      type: "object",
      required: true,
      description:
        "Rule definition: name, kind (instance | k8s | containers | database | clusters), cloud_account_id, idle_time_mins, fulfilment, custom_domains, match_all_subdomains, " +
        "routing (keys by kind: instance, lb, k8s, database, ports, container_svc, custom_domain_providers, override_dns_record, source_filters, http, tcp), health_check, " +
        "opts (preserve_private_ip, delete_cloud_resources, always_use_private_ip, access_details, hide_progress_page, dry_run, progress_page, cooldown_option, idle_time_for_state_sync), access_point_id. " +
        "Copy routing and health_check from an existing rule of the same kind (harness_get) instead of writing them from scratch.",
    },
    { name: "deps", type: "array", required: false, description: "Dependencies on other rules: [{ dep_id, delay_secs }]", itemType: "object" },
  ],
};

const IMPORT_BODY_SCHEMA: BodySchema = {
  description: "Existing cloud load balancer rules to import as an AutoStopping rule.",
  fields: [
    { name: "cloud_account_id", type: "string", required: true, description: "Cloud connector identifier" },
    { name: "region", type: "string", required: true, description: "Region of the load balancer" },
    { name: "rule_ids", type: "array", required: true, description: "Cloud load balancer rule ids to import", itemType: "string" },
    { name: "name", type: "string", required: false, description: "Rule name (import only)" },
    { name: "idle_time_mins", type: "number", required: false, description: "Idle time in minutes (import only)" },
    { name: "deps", type: "array", required: false, description: "Dependencies on other rules (import only)", itemType: "object" },
    { name: "usergroups", type: "array", required: false, description: "User groups (import only)", itemType: "string" },
    { name: "access_token", type: "string", required: false, description: "Harness API token; only needed when the import onboards the load balancer as a new access point. import_validate reports when it is." },
  ],
};

const DNS_BODY_SCHEMA: BodySchema = {
  description: "Check that custom domains resolve to the load balancer.",
  fields: [
    { name: "custom_domains", type: "array", required: true, description: "Domains to check", itemType: "string" },
    { name: "cloud_account_id", type: "string", required: false, description: "Cloud connector identifier" },
    { name: "access_point_id", type: "string", required: false, description: "Load balancer id" },
    { name: "custom_domain_providers", type: "object", required: false, description: "DNS provider details keyed by provider" },
    { name: "exclude_list", type: "array", required: false, description: "Domains to skip", itemType: "string" },
  ],
};

function ruleAction(
  method: "GET" | "POST" | "PUT",
  suffix: string,
  risk: "read" | "medium_write" | "high_write",
  actionDescription: string,
  extra: Partial<Action> = {},
): Action {
  const path = `/autostopping/rules/{rule_id}${suffix}`;
  return {
    method,
    path,
    pathBuilder: lwPath(path),
    operationPolicy: { risk, retryPolicy: risk === "read" ? "safe" : "do_not_retry" },
    responseExtractor: lwResponseExtract,
    bodySchema: NO_BODY_SCHEMA,
    actionDescription,
    ...extra,
  };
}

function logsBody(input: Input): Body {
  const page = toInt(input.page);
  const limit = toInt(input.limit);
  if (page !== undefined && (page < 1 || page > MAX_PAGE)) throw new Error(`page must be between 1 and ${MAX_PAGE} (got ${page}).`);
  if (limit !== undefined && (limit < 1 || limit > MAX_PAGE)) throw new Error(`limit must be between 1 and ${MAX_PAGE} (got ${limit}).`);
  return dropUndefined({ page, limit });
}

const DRY_RUN_TOGGLE_NOTE = "Ends the rule's current session and triggers a forced warm-up.";

const ruleResource: ResourceDefinition = {
  resourceType: "autostopping_rule",
  displayName: "AutoStopping Rule",
  description:
    `AutoStopping rule: stops idle cloud resources (VMs, Kubernetes workloads, ECS services, databases, instance groups) and starts them on traffic. get/create/update/delete plus lifecycle, observability, import and discovery-picker actions (see executeActions); there is no list: ${KG_HINT}`,
  toolset: "ccm",
  scope: "account",
  identifierFields: ["rule_id"],
  searchAliases: ["autostopping", "autostop", "auto stopping", "idle shutdown", "autostopping rule"],
  diagnosticHint:
    "Rule not stopping or starting resources? Check `health` and `diagnostics`, then `logs` and `recent_requests`. A rule in dry run only records what it would do: `get` shows opts.dry_run.",
  executeHint:
    "Authoring flow: use the discovery pickers (regions, zones, subnets, resources, ...) to choose targets, copy routing/health_check from a same-kind rule, create (defaults to dry run), watch `logs`, then `disable_dry_run` to go live.",
  relatedResources: [
    { resourceType: "autostopping_load_balancer", relationship: "parent", description: "Load balancer a rule routes through (access_point_id)" },
    { resourceType: "autostopping_schedule", relationship: "child", description: "Fixed uptime/downtime windows attached to a rule" },
  ],
  reviewCard: {
    version: 1,
    label: "AutoStopping rule",
    fields: [
      { label: "Name", path: "service.name" },
      {
        label: "Resource kind",
        path: "service.kind",
        labels: { instance: "VM instances", k8s: "Kubernetes workload", containers: "ECS service", database: "RDS database", clusters: "Instance group" },
      },
      {
        label: "Cloud connector",
        path: "service.cloud_account_id",
        lookup: { resourceType: "connector", match: "identifier", display: "name" },
      },
      { label: "Idle time (min)", path: "service.idle_time_mins" },
    ],
  },
  operations: {
    get: {
      method: "GET",
      path: "/autostopping/v2/rules/{rule_id}",
      pathBuilder: lwPath("/autostopping/v2/rules/{rule_id}"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      responseExtractor: lwResponseExtract,
      description: "Get one rule as { service, deps }. This is the shape create and update accept, so a fetched rule can be edited and sent straight back.",
    },
    create: {
      method: "POST",
      path: "/autostopping/v2/rules",
      pathBuilder: lwPath("/autostopping/v2/rules"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      validateInputBody: true,
      bodyBuilder: (input) => {
        const { service, deps } = ruleBody(input);
        const opts = isObject(service.opts) ? service.opts : {};
        return dropUndefined({ service: { ...service, opts: { ...opts, dry_run: opts.dry_run === false ? false : true } }, deps });
      },
      bodySchema: RULE_BODY_SCHEMA,
      confirmNote: ruleNote(true),
      responseExtractor: lwResponseExtract,
      description: "Create a rule. opts.dry_run defaults to TRUE; set opts.dry_run=false only to make the rule act on resources.",
    },
    update: {
      method: "PUT",
      path: "/autostopping/v2/rules/{rule_id}",
      pathBuilder: lwPath("/autostopping/v2/rules/{rule_id}"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      validateInputBody: true,
      bodyBuilder: (input) => {
        const body = ruleBody(input);
        const opts = isObject(body.service.opts) ? body.service.opts : {};
        if (typeof opts.dry_run !== "boolean") {
          throw new Error(
            "service.opts.dry_run is required on update (true = report only, false = LIVE): the backend treats a missing value as LIVE. harness_get the rule, change fields, and send the whole service back.",
          );
        }
        return dropUndefined(body);
      },
      bodySchema: RULE_BODY_SCHEMA,
      confirmNote: ruleNote(false),
      responseExtractor: lwResponseExtract,
      description: "Replace a rule: harness_get it, change fields, send { service, deps } back. service.opts.dry_run is required (a missing value would be LIVE in the backend).",
    },
    delete: {
      method: "DELETE",
      path: "/autostopping/rules/{rule_id}",
      pathBuilder: lwPath("/autostopping/rules/{rule_id}"),
      operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
      confirmNote: "Deletes the rule. Cloud resources AutoStopping created for it are also deleted when the rule's opts.delete_cloud_resources is true.",
      responseExtractor: lwResponseExtract,
      description: "Delete a rule.",
    },
  },
  executeActions: {
    enable: ruleAction("PUT", "/toggle_state", "high_write", "Enable a disabled rule so it acts on its resources again.", {
      staticQueryParams: { disable: "false" },
    }),
    disable: ruleAction("PUT", "/toggle_state", "medium_write", "Disable a rule so it stops acting on its resources.", {
      staticQueryParams: { disable: "true" },
    }),
    enable_dry_run: ruleAction("POST", "/dry_run", "medium_write", "Turn dry run ON: the rule stops acting on real resources and only records what it would do.", {
      staticQueryParams: { action: "enable" },
      confirmNote: `Turns dry run ON: the rule stops acting on real resources. ${DRY_RUN_TOGGLE_NOTE}`,
    }),
    disable_dry_run: ruleAction("POST", "/dry_run", "high_write", "Turn dry run OFF: the rule goes LIVE and starts and stops real resources.", {
      staticQueryParams: { action: "disable" },
      confirmNote: `Turns dry run OFF: the rule becomes LIVE and will start and stop its real resources. ${DRY_RUN_TOGGLE_NOTE}`,
    }),
    health: ruleAction("GET", "/health", "read", "Health of the rule's resources and routing."),
    diagnostics: ruleAction("GET", "/diagnostics", "read", "Diagnostic checks for why a rule is not behaving as expected."),
    resources: ruleAction("GET", "/resources", "read", "Cloud resources the rule manages."),
    stats: ruleAction("GET", "/stats", "read", "Usage statistics of the rule."),
    recent_requests: ruleAction("GET", "/requests", "read", "The rule's 25 most recent usage records."),
    logs: ruleAction("POST", "/logs/v2", "read", "Rule activity log, newest first. Params: page (1-based, max 100) and limit (default 50, max 100).", {
      bodyBuilder: logsBody,
      paramsSchema: {
        fields: [
          { name: "page", required: false, description: `Page number, 1-${MAX_PAGE} (default 1)` },
          { name: "limit", required: false, description: `Rows per page, 1-${MAX_PAGE} (default 50)` },
        ],
      },
    }),
    validate_custom_domain: {
      method: "POST",
      path: "/autostopping/rules/validate_custom_domain",
      pathBuilder: lwPath("/autostopping/rules/validate_custom_domain"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      skipScopeBodyInjection: true,
      bodyBuilder: bodyOf,
      bodySchema: DNS_BODY_SCHEMA,
      responseExtractor: lwResponseExtract,
      actionDescription: "Check that custom domains resolve to the load balancer before putting them on a rule.",
    },
    import_validate: {
      method: "POST",
      path: "/autostopping/v2/rules/import/validate",
      pathBuilder: lwPath("/autostopping/v2/rules/import/validate"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      skipScopeBodyInjection: true,
      bodyBuilder: bodyOf,
      bodySchema: IMPORT_BODY_SCHEMA,
      responseExtractor: lwResponseExtract,
      actionDescription: "Check whether cloud load balancer rules can be imported, and whether the import needs an access_token.",
    },
    import: {
      method: "POST",
      path: "/autostopping/v2/rules/import",
      pathBuilder: lwPath("/autostopping/v2/rules/import"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: bodyOf,
      bodySchema: IMPORT_BODY_SCHEMA,
      responseExtractor: lwResponseExtract,
      actionDescription: "Import existing cloud load balancer rules as an AutoStopping rule. Run import_validate first.",
    },
    resource_search: picker({
      path: "/resources",
      query: ["cloud_account_id", "type"],
      required: ["cloud_account_id"],
      textBody: true,
      description: "Find cloud resources a rule can target (VMs, scale groups, databases), optionally filtered by `text`.",
    }),
    scaling_groups: picker({
      path: "/scaling_groups",
      query: ["cloud_account_id"],
      required: ["cloud_account_id"],
      textBody: true,
      description: "Find scaling groups a rule can target, optionally filtered by `text`.",
    }),
    container_clusters: picker({
      path: "/container_services/clusters",
      query: ["cloud_account_id"],
      required: ["cloud_account_id"],
      description: "List container clusters.",
    }),
    container_services: picker({
      path: "/container_services/clusters/{cluster_name}/services",
      query: ["cloud_account_id", "region"],
      required: ["cloud_account_id", "region"],
      description: "List the services of a container cluster.",
    }),
    container_service: picker({
      path: "/container_services/clusters/{cluster_name}/services/{service_name}",
      query: ["cloud_account_id", "region"],
      required: ["cloud_account_id", "region"],
      description: "Get one container service.",
    }),
    regions: picker({
      path: "/regions",
      query: ["cloud_account_id"],
      required: ["cloud_account_id"],
      description: "List regions available to the connector.",
    }),
    zones: picker({
      path: "/zones",
      query: ["cloud_account_id", "region"],
      required: ["cloud_account_id", "region"],
      description: "List availability zones in a region.",
    }),
    subnets: picker({
      path: "/subnets",
      query: ["cloud_account_id", "region", "resource_group_name", "vpc"],
      required: ["cloud_account_id", "region"],
      description: "List subnets in a region.",
    }),
    virtual_networks: picker({
      path: "/virtual_networks",
      query: ["cloud_account_id", "region", "resource_group_name"],
      required: ["cloud_account_id", "region"],
      description: "List VPCs / virtual networks in a region.",
    }),
    network_security_groups: picker({
      path: "/network_security_groups",
      query: ["cloud_account_id", "resource_group_name", "region", "vpc_id"],
      required: ["cloud_account_id"],
      description: "List network security groups.",
    }),
    machine_types: picker({
      path: "/machine_types",
      query: ["cloud_account_id", "zone", "region", "subnet_id"],
      required: ["cloud_account_id"],
      description: "List machine types.",
    }),
    tags: picker({
      path: "/tags",
      query: ["cloud_account_id", "filter"],
      required: ["cloud_account_id"],
      description: "List resource tags, optionally filtered.",
    }),
  },
};

// ---------------------------------------------------------------------------
// autostopping_load_balancer
// ---------------------------------------------------------------------------

/** Server-owned fields of a load balancer. */
const LB_OMIT = ["account_id", "status", "status_msg", "created_at", "updated_at"];

const LB_BODY_FIELDS: BodySchema["fields"] = [
  { name: "name", type: "string", required: true, description: "Load balancer name" },
  { name: "cloud_account_id", type: "string", required: true, description: "Cloud connector identifier (cannot change after creation)" },
  { name: "region", type: "string", required: true, description: "Region" },
  { name: "vpc", type: "string", required: true, description: "VPC / virtual network" },
  { name: "type", type: "string", required: true, description: "aws | azure | gcp (cannot change after creation)" },
  { name: "kind", type: "string", required: false, description: "alb | app_gateway | autostopping_proxy | envoy; defaults from the connector's cloud (aws=alb, azure=app_gateway, gcp=envoy)" },
  { name: "host_name", type: "string", required: false, description: "Host name only (no scheme, port or path)" },
  { name: "metadata", type: "object", required: false, description: "Kind-specific settings; required on update, copy it from harness_get" },
  { name: "access_token", type: "string", required: false, description: "Harness API token, write-only and never returned. Required on create for kind alb and app_gateway." },
];

const LB_BODY_SCHEMA = (extra: BodySchema["fields"]): BodySchema => ({
  description: "Load balancer definition. Server-owned fields (account_id, status, status_msg, timestamps) are stripped.",
  fields: [...extra, ...LB_BODY_FIELDS],
});

const DNS_MAP_BODY_SCHEMA: BodySchema = {
  description: "Map the load balancer to a custom domain at a DNS provider.",
  fields: [
    { name: "dns_provider", type: "string", required: true, description: "DNS provider key" },
    { name: "details", type: "object", required: true, description: "Provider-specific details" },
  ],
};

const lbResource: ResourceDefinition = {
  resourceType: "autostopping_load_balancer",
  displayName: "AutoStopping Load Balancer",
  description:
    `Load balancer / proxy that AutoStopping rules route through. get/create/update/delete plus rules, map_dns, supported_resources and discovery-picker actions. Create and update run as background jobs that change cloud resources; there is no list: ${KG_HINT}`,
  toolset: "ccm",
  scope: "account",
  identifierFields: ["load_balancer_id"],
  searchAliases: ["autostopping load balancer", "autostopping proxy", "access point", "autostopping alb"],
  relatedResources: [{ resourceType: "autostopping_rule", relationship: "child", description: "Rules routed through this load balancer" }],
  reviewCard: {
    version: 1,
    label: "Load balancer",
    fields: [
      { label: "Kind", path: "kind" },
      {
        label: "Cloud connector",
        path: "cloud_account_id",
        lookup: { resourceType: "connector", match: "identifier", display: "name" },
      },
      { label: "Region", path: "region" },
      { label: "VPC / network", path: "vpc" },
    ],
  },
  operations: {
    get: {
      method: "GET",
      path: "/autostopping/loadbalancers/{load_balancer_id}",
      pathBuilder: lwPath("/autostopping/loadbalancers/{load_balancer_id}"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      responseExtractor: lwResponseExtract,
      description: "Get one load balancer. This is the shape update accepts.",
    },
    create: {
      method: "POST",
      path: "/autostopping/loadbalancers",
      pathBuilder: lwPath("/autostopping/loadbalancers"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => omitKeys(bodyOf(input), [...LB_OMIT, "id"]),
      bodySchema: LB_BODY_SCHEMA([]),
      responseExtractor: lwResponseExtract,
      description: "Create a load balancer. Cloud resources are created by a background job; poll harness_get for status.",
    },
    update: {
      method: "PUT",
      path: "/autostopping/loadbalancers",
      pathBuilder: lwPath("/autostopping/loadbalancers"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => {
        const entity = omitKeys(bodyOf(input), LB_OMIT);
        return { ...entity, id: toText(entity.id) ?? requireText(input.load_balancer_id, "load_balancer_id is required (pass it as resource_id).") };
      },
      bodySchema: LB_BODY_SCHEMA([{ name: "id", type: "string", required: false, description: "Load balancer id (defaults to resource_id)" }]),
      responseExtractor: lwResponseExtract,
      description: "Edit a load balancer: harness_get it, change fields, send it back. The change is applied by a background job.",
    },
    delete: {
      method: "DELETE",
      path: "/autostopping/loadbalancers",
      pathBuilder: lwPath("/autostopping/loadbalancers"),
      operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({
        ids: [requireText(input.load_balancer_id, "load_balancer_id is required (pass it as resource_id).")],
        with_resources: toBool(input.with_resources) ?? false,
      }),
      confirmNote: (input) =>
        toBool(input.with_resources) === true
          ? "with_resources=true: runs the full load balancer deletion job, which also removes its cloud resources."
          : "with_resources=false: removes the load balancer from AutoStopping and cleans up the Harness-owned components only.",
      responseExtractor: lwResponseExtract,
      description: "Delete a load balancer. Pass params.with_resources=true to also delete its cloud resources (default false).",
    },
  },
  executeActions: {
    rules: {
      method: "GET",
      path: "/autostopping/loadbalancers/{load_balancer_id}/rules",
      pathBuilder: lwPath("/autostopping/loadbalancers/{load_balancer_id}/rules"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      bodySchema: NO_BODY_SCHEMA,
      responseExtractor: lwResponseExtract,
      actionDescription: "Rules routed through the load balancer.",
    },
    map_dns: {
      method: "POST",
      path: "/autostopping/loadbalancers/{load_balancer_id}/map_dns",
      pathBuilder: lwPath("/autostopping/loadbalancers/{load_balancer_id}/map_dns"),
      operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: bodyOf,
      bodySchema: DNS_MAP_BODY_SCHEMA,
      responseExtractor: lwResponseExtract,
      actionDescription: "Create the DNS mapping from a custom domain to the load balancer at the given DNS provider.",
    },
    supported_resources: picker({
      path: "/autostopping/loadbalancers/supported_resources",
      query: ["cloud_account_id", "region", "kind", "subnet", "resource_group_name", "cluster", "service"],
      required: ["cloud_account_id"],
      description: "Resources a load balancer of the given kind can front.",
    }),
    certificates: picker({
      path: "/certificates",
      query: ["cloud_account_id", "region", "app_gateway_id"],
      required: ["cloud_account_id", "region"],
      description: "List certificates available in a region.",
    }),
    hosted_zones: picker({
      path: "/hosted_zones",
      query: ["cloud_account_id", "region", "domain"],
      required: ["cloud_account_id", "region"],
      description: "List DNS hosted zones.",
    }),
    resource_groups: picker({
      path: "/resource_groups",
      query: ["cloud_account_id"],
      required: ["cloud_account_id"],
      description: "List Azure resource groups.",
    }),
    lb: picker({
      path: "/lb",
      query: ["cloud_account_id", "lb_id"],
      required: ["cloud_account_id", "lb_id"],
      description: "Get a cloud load balancer.",
    }),
    lb_listeners: picker({
      path: "/lb_listeners",
      query: ["cloud_account_id", "lb_id"],
      required: ["cloud_account_id", "lb_id"],
      description: "List the listeners of a cloud load balancer.",
    }),
    lb_rules: picker({
      path: "/lb_rules",
      query: ["cloud_account_id", "listener_id"],
      required: ["cloud_account_id", "listener_id"],
      description: "List the rules of a load balancer listener.",
    }),
    target_group: picker({
      path: "/target_group",
      query: ["cloud_account_id", "tg_id"],
      required: ["cloud_account_id", "tg_id"],
      description: "Get a target group.",
    }),
  },
};

// ---------------------------------------------------------------------------
// autostopping_schedule
// ---------------------------------------------------------------------------

/** Server-owned fields of a schedule. */
const SCHEDULE_OMIT = ["account_id", "created_by", "created_at", "updated_at", "synced_with_cron_provider_at"];

/** Saving is one endpoint: a schedule without an id is created, with an id it is updated. */
function scheduleBody(input: Input, update: boolean): Body {
  const body = bodyOf(input);
  const entity = omitKeys(isObject(body.schedule) ? body.schedule : body, update ? SCHEDULE_OMIT : [...SCHEDULE_OMIT, "id"]);
  const resources = entity.resources;
  const wrongType = (r: unknown): boolean =>
    !isObject(r) || String(r.type ?? r.Type).toLowerCase() !== RULE_RES_TYPE || !toText(String(r.id ?? r.ID ?? ""));
  if (!Array.isArray(resources) || resources.length === 0 || resources.some(wrongType)) {
    throw new Error(`resources must be a non-empty list of { id: "<rule id>", type: "${RULE_RES_TYPE}" }.`);
  }
  if (!update) return { schedule: entity };
  const id = toInt(input.schedule_id);
  if (id === undefined) throw new Error("schedule_id is required (pass it as resource_id).");
  return { schedule: { ...entity, id } };
}

function scheduleNote(input: Input): string {
  const body = bodyOf(input);
  const entity = isObject(body.schedule) ? body.schedule : body;
  const details = isObject(entity.details) ? entity.details : {};
  const kind = isObject(details.downtime) ? "downtime" : isObject(details.uptime) ? "uptime" : "uptime/downtime";
  const rules = Array.isArray(entity.resources) ? entity.resources.map((r) => (isObject(r) ? String(r.id ?? r.ID ?? "?") : "?")).join(", ") : "?";
  return `Schedule "${toText(entity.name) ?? "?"}" sets ${kind} (timezone ${toText(details.timezone) ?? "?"}) for AutoStopping rule(s) ${rules}: AutoStopping will start and stop their resources on this schedule.`;
}

const SCHEDULE_BODY_SCHEMA: BodySchema = {
  description:
    "The schedule as harness_get returns it (a { schedule: {...} } wrapper is also accepted). Server-owned fields (account_id, created_by, timestamps) are stripped.",
  fields: [
    { name: "name", type: "string", required: true, description: "Schedule name" },
    {
      name: "details",
      type: "object",
      required: true,
      description:
        "{ timezone (IANA, required), and exactly one of uptime or downtime }. uptime/downtime is { period: { start, end } } for a one-off window and/or " +
        "{ days: { days: [0-6, Sunday=0], all_day, start_time: { hour, min }, end_time: { hour, min } } } for a weekly one.",
    },
    { name: "resources", type: "array", required: true, description: `Rules the schedule applies to: [{ id: "<rule id>", type: "${RULE_RES_TYPE}" }]`, itemType: "object" },
    { name: "priority", type: "number", required: false, description: "Priority, 0 or greater" },
    { name: "disabled", type: "boolean", required: false, description: "Create the schedule disabled" },
  ],
};

const scheduleResource: ResourceDefinition = {
  resourceType: "autostopping_schedule",
  displayName: "AutoStopping Schedule",
  description:
    `Fixed uptime or downtime window for AutoStopping rules. get/create/delete; edit with the update action (not harness_update); for_rule lists the schedules attached to a rule. There is no list: ${KG_HINT}`,
  toolset: "ccm",
  scope: "account",
  identifierFields: ["schedule_id"],
  searchAliases: ["autostopping schedule", "uptime schedule", "downtime schedule", "static schedule"],
  relatedResources: [{ resourceType: "autostopping_rule", relationship: "parent", description: "Rules a schedule applies to" }],
  operations: {
    get: {
      method: "GET",
      path: "/schedules/{schedule_id}",
      pathBuilder: lwPath("/schedules/{schedule_id}"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      responseExtractor: lwResponseExtract,
      description: "Get one schedule. To find the schedules of a rule use the for_rule action.",
    },
    create: {
      method: "POST",
      path: "/schedules",
      pathBuilder: lwPath("/schedules"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => scheduleBody(input, false),
      bodyWrapperKey: "schedule",
      bodySchema: SCHEDULE_BODY_SCHEMA,
      confirmNote: scheduleNote,
      responseExtractor: lwResponseExtract,
      description: "Create a schedule for one or more rules.",
    },
    delete: {
      method: "DELETE",
      path: "/schedules/{schedule_id}",
      pathBuilder: lwPath("/schedules/{schedule_id}"),
      operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
      responseExtractor: lwResponseExtract,
      description: "Delete a schedule.",
    },
  },
  executeActions: {
    // Lightwing saves schedules with a POST upsert, which the registry does not allow on an `update` operation.
    update: {
      method: "POST",
      path: "/schedules",
      pathBuilder: lwPath("/schedules"),
      operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => scheduleBody(input, true),
      bodyWrapperKey: "schedule",
      bodySchema: SCHEDULE_BODY_SCHEMA,
      confirmNote: scheduleNote,
      responseExtractor: lwResponseExtract,
      actionDescription: "Replace a schedule: harness_get it, change fields, send it back. resource_id is the schedule id.",
    },
    for_rule: {
      method: "GET",
      path: "/schedules",
      pathBuilder: lwPath("/schedules"),
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      queryParams: { rule_id: "res_id" },
      staticQueryParams: { res_type: RULE_RES_TYPE },
      paramsSchema: { fields: [{ name: "rule_id", required: true, description: PARAM_DESCRIPTIONS.rule_id! }] },
      responseExtractor: lwResponseExtract,
      actionDescription: "List the schedules attached to a rule. Pass the rule as params.rule_id.",
    },
  },
};

export const ccmAutostoppingResources: ResourceDefinition[] = [ruleResource, lbResource, scheduleResource];
