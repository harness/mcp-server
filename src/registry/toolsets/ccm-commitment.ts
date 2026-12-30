/**
 * CCM Commitment Orchestrator resources backed by Lightwing `/lw/co/api` routes.
 * Exported as part of the ccm toolset; the five resources group capabilities rather than REST routes.
 * Setup changes and recommendation approvals can lead to cloud commitment purchases, so those writes
 * require high-risk confirmation and are never retried automatically.
 */
import { encodePathSegment } from "../../utils/path.js";
import type { BodySchema, EndpointSpec, FilterFieldSpec, ParamsSchema, PathBuilderConfig, ResourceDefinition } from "../types.js";
import { lwActionExtract, lwEventListExtract, lwPaginatedExtract, lwResponseExtract } from "../extractors.js";

type Input = Record<string, unknown>;
type Body = Record<string, unknown>;
type Action = EndpointSpec & { actionDescription: string };

const DEEP_LINK = "/ng/account/{accountId}/ce/commitment-orchestration";
const DEFAULT_SERVICE = "Amazon Elastic Compute Cloud - Compute";
const SERVICES = [
  DEFAULT_SERVICE,
  "Amazon Relational Database Service",
  "Amazon ElastiCache",
  "Amazon OpenSearch Service",
  "VirtualMachines",
];
const ORCHESTRATION_SERVICES = SERVICES.slice(0, 4);
const READ_POLICY = { risk: "read", retryPolicy: "safe" } as const;
const WRITE_POLICY = { risk: "high_write", retryPolicy: "do_not_retry" } as const;

function isObject(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bodyOf(input: Input): Body {
  return isObject(input.body) ? input.body : {};
}

function requireText(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
  return value.trim();
}

function accountBase(config: PathBuilderConfig): string {
  const accountId = config.HARNESS_ACCOUNT_ID;
  if (!accountId) throw new Error("Harness account ID is required for commitment APIs");
  return `/lw/co/api/accounts/${encodePathSegment(accountId)}`;
}

function staticPath(suffix: string) {
  return (_input: Input, config: PathBuilderConfig): string => `${accountBase(config)}${suffix}`;
}

function cloudAccountID(input: Input): string {
  return requireText(input.cloud_account_id, "cloud_account_id is required");
}

function cloudAccountPath(suffix = "") {
  return (input: Input, config: PathBuilderConfig): string =>
    `${accountBase(config)}/v1/setup/${encodePathSegment(cloudAccountID(input))}${suffix}`;
}

function commitmentType(input: Input): "ri" | "sp" {
  const value = requireText(input.commitment_type, "commitment_type is required (ri or sp)").toLowerCase();
  if (value !== "ri" && value !== "sp") throw new Error("commitment_type must be ri or sp");
  return value;
}

function inventoryPath(suffix: string) {
  return (input: Input, config: PathBuilderConfig): string =>
    `${accountBase(config)}/v2/inventory/${commitmentType(input)}${suffix}`;
}

function compactFields(item: Body, fields: readonly string[]): Body {
  return Object.fromEntries(fields.filter((field) => item[field] !== undefined).map((field) => [field, item[field]]));
}

function copyPresent(target: Body, input: Input, fields: readonly string[]): void {
  for (const field of fields) {
    if (input[field] !== undefined) target[field] = input[field];
  }
}

function positiveInteger(value: unknown, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || !Number.isInteger(number) || number < 1) {
    throw new Error("Pagination page/limit must be a positive integer");
  }
  return number;
}

function oneIndexedPage(value: unknown, fallback = 1): number {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < 0) {
    throw new Error("page must be a non-negative integer");
  }
  return number + 1;
}

function commitmentFilterBody(input: Input): Body {
  const body = { ...bodyOf(input) };
  if (body.Service === undefined && body.service === undefined) body.Service = DEFAULT_SERVICE;
  return body;
}

function emptyBody(): Body {
  return {};
}

const DATE_PARAMS: ParamsSchema["fields"] = [
  { name: "start_date", required: true, description: "Start date in YYYY-MM-DD format" },
  { name: "end_date", required: true, description: "End date in YYYY-MM-DD format" },
];
const OPTIONAL_DATE_PARAMS = DATE_PARAMS.map((field) => ({ ...field, required: false }));
const COMMITMENT_TYPE_PARAM = { name: "commitment_type", required: true, description: "Commitment kind: ri or sp" };

const FILTER_BODY_FIELDS: BodySchema["fields"] = [
  { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2", enum: SERVICES },
  { name: "instance_families", type: "array", required: false, description: "Instance families to include", itemType: "string" },
  { name: "regions", type: "array", required: false, description: "Cloud regions to include", itemType: "string" },
  { name: "account_ids", type: "array", required: false, description: "Provider account IDs", itemType: "string" },
  { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
  { name: "excluded_cloud_accounts", type: "array", required: false, description: "Cloud account IDs to exclude", itemType: "string" },
  { name: "instance_types", type: "array", required: false, description: "Instance types to include", itemType: "string" },
  { name: "group_by", type: "string", required: false, description: "Optional coverage/spend grouping", enum: ["COMMITMENT TYPE", "REGIONS", "INSTANCE FAMILY"] },
  { name: "is_harness_managed", type: "boolean", required: false, description: "Filter by Harness-managed commitments; false is preserved" },
  { name: "net_amortized", type: "boolean", required: false, description: "Use net amortized cost" },
  { name: "is_hour", type: "boolean", required: false, description: "Return hourly coverage data" },
  { name: "sort_by", type: "string", required: false, description: "Coverage detail sort field" },
  { name: "sort_order", type: "string", required: false, description: "Coverage detail sort direction", enum: ["asc", "desc"] },
  { name: "pagination", type: "object", required: false, description: "Optional coverage detail pagination: { page: number (1-based), limit: number }" },
];
const FILTER_BODY_SCHEMA: BodySchema = {
  description: "Lightwing AutoCudAPIFilter. All fields are optional; dates are query parameters.",
  fields: FILTER_BODY_FIELDS,
};

const SETUP_CONFIG_FIELDS: BodySchema["fields"] = [
  { name: "billing_data_connector_id", type: "string", required: false, description: "Connector containing billing export data" },
  { name: "azure", type: "object", required: false, description: "Azure billing scope: { billing_scope: { agreement_type, billing_account_id, scope_id, billing_subscription_id, scope_key } }" },
  { name: "exclusion_list", type: "array", required: false, description: "Excluded instance combinations", itemType: "{ instance_type, region, tenancy, platform }" },
  { name: "excluded_cloud_accounts", type: "array", required: false, description: "Linked cloud account IDs to exclude", itemType: "string" },
  { name: "excluded_regions", type: "array", required: false, description: "Regions to exclude", itemType: "string" },
  { name: "savings_plans_coverage", type: "number", required: false, description: "Target Savings Plans coverage fraction" },
  { name: "reserved_instances_coverage", type: "number", required: false, description: "Target Reserved Instance coverage fraction" },
  { name: "total_coverage", type: "number", required: true, description: "Total target coverage fraction, greater than 0 and at most 1" },
  { name: "seed_config", type: "object", required: false, description: "EC2 seed settings: { start_with: seed_auto_discovery|purchase_new_seed, monthly_purchase_enabled, purchase_terms?: seconds[] }" },
  { name: "payment_option", type: "string", required: false, description: "Commitment payment option", enum: ["No Upfront", "Partial Upfront", "All Upfront"] },
  { name: "savings_plan_renewal_rate", type: "number", required: false, description: "SP renewal fraction from 0 through 1; null disables roll-down" },
  { name: "savings_plan_layering", type: "object", required: false, description: "SP layering: { enabled: boolean, aggressiveness?: slow|balanced|aggressive }" },
  { name: "max_sp_hourly_commitment", type: "number", required: false, description: "Maximum SP hourly commitment; 0 disables the cap" },
  { name: "preferred_commitment_mode", type: "string", required: false, description: "Preferred commitment engine", enum: ["ri_preferred", "sp_preferred"] },
];
const SETUP_BODY_SCHEMA: BodySchema = {
  description: "AutoCUDSetup. Update sends the full desired configuration; server-owned id/account/timestamps are omitted.",
  fields: [
    { name: "cloud_account_id", type: "string", required: true, description: "Harness cloud connector ID; update must match the path identifier" },
    { name: "cloud_account_name", type: "string", required: false, description: "Display name for the cloud account" },
    { name: "config", type: "object", required: true, description: "Commitment orchestration configuration", fields: SETUP_CONFIG_FIELDS },
    { name: "enabled", type: "boolean", required: false, description: "Enable orchestration" },
    { name: "dry_run_mode", type: "boolean", required: false, description: "Evaluate without making live purchases" },
    { name: "approval_mode", type: "string", required: false, description: "Create defaults to manual; update should retain a valid mode", enum: ["auto", "manual"] },
    { name: "service", type: "string", required: false, description: "Service to configure; defaults to EC2", enum: SERVICES },
    {
      name: "notification",
      type: "object",
      required: false,
      description: "Optional notification settings",
      fields: [
        { name: "email_list", type: "array", required: false, description: "Notification recipients", itemType: "string" },
        { name: "timezone", type: "string", required: false, description: "IANA timezone" },
        { name: "sp_notif_range", type: "number", required: false, description: "SP expiry notification days, 0–30" },
        { name: "schedule_time", type: "string", required: false, description: "24-hour HH:MM schedule" },
        { name: "purchase_notifications_enabled", type: "boolean", required: false, description: "Send purchase notifications" },
        { name: "recommendations_notifications_enabled", type: "boolean", required: false, description: "Send recommendation notifications" },
        { name: "service", type: "string", required: false, description: "Optional notification service override", enum: SERVICES },
      ],
    },
  ],
};

function validateSetupWriteInput(input: Readonly<Input>, requireService: boolean): void {
  const body = isObject(input.body) ? input.body : {};
  const fromParams = input.cloud_account_id;
  const fromBody = body.cloud_account_id;
  if (fromParams === undefined && fromBody === undefined) throw new Error("cloud_account_id is required");
  if (fromParams !== undefined && fromBody !== undefined && fromParams !== fromBody) {
    throw new Error("cloud_account_id in params and body must match");
  }
  if (input.service !== undefined && body.service !== undefined && input.service !== body.service) {
    throw new Error("service in params and body must match");
  }
  if (requireService && input.service === undefined && body.service === undefined) {
    throw new Error("service is required for setup update");
  }
}

function setupWriteBody(input: Input): Body {
  validateSetupWriteInput(input, false);
  const body = { ...bodyOf(input) };
  for (const field of ["id", "account_id", "created_at", "updated_at"]) delete body[field];
  body.cloud_account_id = cloudAccountID({ cloud_account_id: input.cloud_account_id ?? body.cloud_account_id });
  if (body.service === undefined && input.service !== undefined) body.service = input.service;
  return body;
}

const SETUP_UPDATE_BODY_SCHEMA: BodySchema = {
  ...SETUP_BODY_SCHEMA,
  description: "Full AutoCUDSetup replacement. approval_mode is required by the update API; service is required in body.service or params.service; server-owned fields are omitted.",
  fields: SETUP_BODY_SCHEMA.fields.map((field) => {
    if (field.name === "approval_mode") return { ...field, required: true };
    if (field.name === "service") {
      return { ...field, description: "Service to update; required in body.service or params.service, with no update default; must match when both are provided" };
    }
    return field;
  }),
};

const INSTANCE_TYPES_BODY_SCHEMA: BodySchema = {
  description: "Filters for instance-type discovery; start_date and end_date are required query parameters.",
  fields: [
    { name: "regions", type: "array", required: false, description: "Regions to inspect", itemType: "string" },
    { name: "instance_families", type: "array", required: false, description: "Instance families to inspect", itemType: "string" },
    { name: "excluded_cloud_accounts", type: "array", required: false, description: "Linked accounts to exclude", itemType: "string" },
    { name: "service", type: "string", required: false, description: "Orchestration service", enum: ORCHESTRATION_SERVICES },
  ],
};

const COST_COVERAGE_BODY_SCHEMA: BodySchema = {
  description: "Setup preview dimensions for cost and coverage calculation.",
  fields: [
    { name: "instance_types", type: "array", required: false, description: "Instance types to include", itemType: "string" },
    { name: "linked_accounts", type: "array", required: false, description: "Linked cloud account IDs", itemType: "string" },
    { name: "regions", type: "array", required: false, description: "Regions to include", itemType: "string" },
    { name: "service", type: "string", required: false, description: "Service; defaults to EC2", enum: SERVICES },
  ],
};

const INVENTORY_FILTER_FIELDS = [
  "account_ids",
  "cloud_account_ids",
  "instance_types",
  "instance_families",
  "platforms",
  "tenancy",
  "payment_options",
  "terms",
  "plan_types",
  "status",
  "is_harness_managed",
  "service",
  "regions",
] as const;

const INVENTORY_FILTER_SCHEMA_FIELDS: BodySchema["fields"] = [
  { name: "account_ids", type: "array", required: false, description: "Provider account IDs", itemType: "string" },
  { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
  { name: "instance_types", type: "array", required: false, description: "RI only: instance types", itemType: "string" },
  { name: "instance_families", type: "array", required: false, description: "Instance families", itemType: "string" },
  { name: "platforms", type: "array", required: false, description: "RI only: platforms", itemType: "string" },
  { name: "tenancy", type: "array", required: false, description: "RI only: tenancy values", itemType: "string" },
  { name: "payment_options", type: "array", required: false, description: "Payment options", itemType: "No Upfront | Partial Upfront | All Upfront" },
  { name: "terms", type: "array", required: false, description: "Commitment terms in years", itemType: "1 | 3" },
  { name: "plan_types", type: "array", required: false, description: "RI: Standard|Convertible; SP: ComputeSavingsPlans|EC2InstanceSavingsPlans|SageMakerSavingsPlans|DatabaseSavingsPlans|AzureComputeSavingsPlans", itemType: "string" },
  { name: "status", type: "array", required: false, description: "Commitment states", itemType: "active | expired | expiring_soon | cancelled" },
  { name: "is_harness_managed", type: "boolean", required: false, description: "Filter by Harness management; false is preserved" },
  { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2", enum: SERVICES },
  { name: "regions", type: "array", required: false, description: "Cloud regions", itemType: "string" },
  { name: "query", type: "string", required: false, description: "Inventory text search" },
];
const INVENTORY_FILTER_SCHEMA: BodySchema = {
  description: "RI or SP inventory filters. commitment_type selects the corresponding contract.",
  fields: INVENTORY_FILTER_SCHEMA_FIELDS,
};
const INVENTORY_LIST_SCHEMA: BodySchema = {
  description: "Inventory list request with nested filters and 1-based backend pagination.",
  fields: [
    { name: "pagination", type: "object", required: false, description: "{ page: number (1-based), limit: number }; harness_list page/size populate this" },
    { name: "filters", type: "object", required: false, description: "Inventory filters", fields: INVENTORY_FILTER_SCHEMA_FIELDS },
    { name: "sort_by", type: "string", required: false, description: "Inventory sort field" },
    { name: "sort_order", type: "string", required: false, description: "Inventory sort direction", enum: ["asc", "desc"] },
  ],
};
const INVENTORY_LIST_FILTERS: FilterFieldSpec[] = [
  { name: "commitment_type", description: "Commitment kind", enum: ["ri", "sp"], required: true },
  { name: "search_term", description: "Text search mapped to filters.query" },
  ...INVENTORY_FILTER_SCHEMA_FIELDS.filter((field) => field.name !== "query").map((field) => ({
    name: field.name,
    description: field.description,
  })),
  { name: "sort_by", description: "Inventory sort field" },
  { name: "sort_order", description: "Inventory sort direction", enum: ["asc", "desc"] },
];

function inventoryOverviewBody(input: Input): Body {
  const body = { ...bodyOf(input) };
  copyPresent(body, input, INVENTORY_FILTER_FIELDS);
  if (input.search_term !== undefined) body.query = input.search_term;
  return body;
}

function inventoryListBody(input: Input): Body {
  const body = { ...bodyOf(input) };
  const filters = isObject(body.filters) ? { ...body.filters } : {};
  copyPresent(filters, input, INVENTORY_FILTER_FIELDS);
  if (input.search_term !== undefined) filters.query = input.search_term;
  body.filters = filters;
  const pagination = isObject(body.pagination) ? { ...body.pagination } : {};
  pagination.page = input.page !== undefined ? oneIndexedPage(input.page) : positiveInteger(pagination.page, 1);
  pagination.limit = positiveInteger(input.size ?? input.limit, positiveInteger(pagination.limit, 20));
  body.pagination = pagination;
  copyPresent(body, input, ["sort_by", "sort_order"]);
  return body;
}

const APPROVAL_FIELDS = ["statuses", "cloud_account_ids", "event_types", "regions", "service"] as const;
const APPROVAL_LIST_SCHEMA: BodySchema = {
  description: "ApprovalsListRequestV2. Pagination uses backend 1-based pages; start/end dates are optional query parameters.",
  fields: [
    { name: "pagination", type: "object", required: false, description: "{ page: number (1-based), limit: number }; harness_list page/size populate this" },
    { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2", enum: SERVICES },
    { name: "statuses", type: "array", required: false, description: "Recommendation statuses such as APPROVAL_PENDING", itemType: "string" },
    { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
    { name: "event_types", type: "array", required: false, description: "Recommendation event categories", itemType: "string" },
    { name: "regions", type: "array", required: false, description: "Cloud regions", itemType: "string" },
  ],
};

function approvalListBody(input: Input): Body {
  const body = { ...bodyOf(input) };
  copyPresent(body, input, APPROVAL_FIELDS);
  const pagination = isObject(body.pagination) ? { ...body.pagination } : {};
  pagination.page = input.page !== undefined ? oneIndexedPage(input.page) : positiveInteger(pagination.page, 1);
  pagination.limit = positiveInteger(input.size ?? input.limit, positiveInteger(pagination.limit, 20));
  body.pagination = pagination;
  return body;
}

const APPROVAL_UPDATE_SCHEMA: BodySchema = {
  description: "Batch approval decisions. Approval can initiate a commitment purchase; rejection cancels the proposed action.",
  fields: [
    {
      name: "actions",
      type: "array",
      required: true,
      description: "Decisions: id is the recommendation event ID; status is APPROVED or REJECTED; optional SP selection uses term_seconds and payment_option",
      itemType: "{ id: number, status: 'APPROVED'|'REJECTED', term_seconds?: 31536000|94608000, payment_option?: 'No Upfront'|'Partial Upfront'|'All Upfront' }",
    },
  ],
};

function eventLogsBody(input: Input): Body {
  const body = { ...bodyOf(input) };
  body.page = input.page !== undefined ? oneIndexedPage(input.page) : positiveInteger(body.page, 1);
  body.limit = positiveInteger(input.size ?? input.limit, positiveInteger(body.limit, 20));
  return body;
}

const RENEWAL_EVENTS_SCHEMA: BodySchema = {
  description: "Renewal event filters. Dates default to the last 30 days when omitted.",
  fields: [
    { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
    { name: "start_date", type: "string", required: false, description: "Start date in YYYY-MM-DD format" },
    { name: "end_date", type: "string", required: false, description: "End date in YYYY-MM-DD format" },
    { name: "regions", type: "array", required: false, description: "Cloud regions", itemType: "string" },
    { name: "service", type: "string", required: false, description: "Cloud service", enum: SERVICES },
  ],
};

const COMMITMENT_ASPECTS = new Set([
  "coverage", "savings", "utilisation", "analysis", "coverage_overview", "coverage_detail",
  "coverage_savingsplans", "coverage_reservedinstances", "savings_overview", "savings_detail",
  "spend_overview", "utilisation_overview",
]);

function validateCommitmentAspect(input: Readonly<Input>): void {
  const aspect = (input.aspect as string) || "coverage";
  if (!COMMITMENT_ASPECTS.has(aspect)) {
    throw new Error(`Unsupported aspect "${aspect}". Valid aspects: ${[...COMMITMENT_ASPECTS].join(", ")}`);
  }
}

const commitmentResource: ResourceDefinition = {
  resourceType: "cost_commitment",
  displayName: "Cost Commitment",
  description: "Commitment coverage, savings, spend and utilisation analytics. Use harness_get with an aspect and date range, or the landing action for account summaries.",
  toolset: "ccm",
  scope: "account",
  identifierFields: ["aspect"],
  deepLinkTemplate: DEEP_LINK,
  searchAliases: ["commitment orchestrator", "reserved instance coverage", "savings plan savings"],
  relatedResources: [
    { resourceType: "cost_commitment_inventory", relationship: "related", description: "RI and SP inventory rows and details" },
    { resourceType: "cost_commitment_recommendation", relationship: "related", description: "Pending commitment recommendations and approvals" },
  ],
  operations: {
    get: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/detail/compute_coverage",
      pathBuilder: (input, config) => {
        const base = accountBase(config);
        const aspect = (input.aspect as string) || "coverage";
        switch (aspect) {
          case "coverage": return `${base}/v1/detail/compute_coverage`;
          case "savings": return `${base}/v1/detail/savings`;
          case "utilisation": return `${base}/v1/detail/commitment_utilisation`;
          case "analysis": return `${base}/v2/spend/detail`;
          case "coverage_overview": return `${base}/v2/coverage/overview`;
          case "coverage_detail": return `${base}/v2/coverage/detail`;
          case "coverage_savingsplans": return `${base}/v2/coverage/details/savingsplans`;
          case "coverage_reservedinstances": return `${base}/v2/coverage/details/reservedinstances`;
          case "savings_overview": return `${base}/v2/savings/overview`;
          case "savings_detail": return `${base}/v2/savings/detail`;
          case "spend_overview": return `${base}/v2/spend/overview`;
          case "utilisation_overview": return `${base}/v2/utilisation/overview`;
          default: return `${base}/v1/detail/compute_coverage`;
        }
      },
      operationPolicy: READ_POLICY,
      validateInput: validateCommitmentAspect,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: commitmentFilterBody,
      bodySchema: FILTER_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      description: "Get commitment analytics by aspect. New overview/detail aspects use the v2 coverage, savings, spend and utilisation routes.",
      paramsSchema: {
        fields: [
          {
            name: "aspect",
            required: false,
            description: "coverage|savings|utilisation|analysis|coverage_overview|coverage_detail|coverage_savingsplans|coverage_reservedinstances|savings_overview|savings_detail|spend_overview|utilisation_overview",
          },
          ...DATE_PARAMS,
        ],
      },
    },
  },
  executeActions: {
    landing: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v2/landing",
      pathBuilder: staticPath("/v2/landing"),
      operationPolicy: READ_POLICY,
      responseExtractor: lwActionExtract,
      actionDescription: "Get commitment accounts, services, coverage, savings and pending-action counts",
      description: "Get the Commitment Orchestrator landing summary for the last 30 days",
    },
  },
};

const setupResource: ResourceDefinition = {
  resourceType: "cost_commitment_setup",
  displayName: "Cost Commitment Setup",
  description: "Commitment Orchestrator configuration for a cloud connector and service. Setup create/update are high-risk because they can enable automated commitment purchases.",
  toolset: "ccm",
  scope: "account",
  identifierFields: ["service", "cloud_account_id"],
  deepLinkTemplate: DEEP_LINK,
  searchAliases: ["commitment setup", "autocud setup", "commitment configuration"],
  relatedResources: [{ resourceType: "cost_commitment", relationship: "related", description: "Coverage and savings produced by the setup" }],
  operations: {
    get: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v1/setup/{cloudAccountID}",
      pathBuilder: cloudAccountPath(),
      operationPolicy: READ_POLICY,
      queryParams: { service: "service" },
      responseExtractor: lwResponseExtract,
      description: "Get an existing setup for edit/prefill",
      paramsSchema: {
        fields: [
          { name: "cloud_account_id", required: true, description: "Harness cloud connector ID" },
          { name: "service", required: true, description: `Configured service: ${SERVICES.join(" | ")}` },
        ],
      },
    },
    create: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/setup",
      pathBuilder: staticPath("/v1/setup"),
      operationPolicy: WRITE_POLICY,
      validateInput: (input) => validateSetupWriteInput(input, false),
      skipScopeBodyInjection: true,
      bodyBuilder: setupWriteBody,
      bodySchema: SETUP_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      confirmNote: "This creates or enables Commitment Orchestrator automation and can lead to cloud commitment purchases.",
      description: "Create a Commitment Orchestrator setup",
    },
    update: {
      method: "PUT",
      path: "/lw/co/api/accounts/{accountId}/v1/setup/{cloudAccountID}",
      pathBuilder: cloudAccountPath(),
      operationPolicy: WRITE_POLICY,
      validateInput: (input) => validateSetupWriteInput(input, true),
      skipScopeBodyInjection: true,
      bodyBuilder: setupWriteBody,
      bodySchema: SETUP_UPDATE_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      confirmNote: "This changes Commitment Orchestrator automation and can lead to cloud commitment purchases.",
      description: "Update a full setup; cloud_account_id must match in params and body",
      paramsSchema: {
        fields: [
          { name: "cloud_account_id", required: true, description: "Harness cloud connector ID to update" },
          { name: "service", required: false, description: "Service to update; required in params.service or body.service, with no update default; must match when both are provided" },
        ],
      },
    },
  },
  executeActions: {
    config: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v1/setup/config",
      pathBuilder: staticPath("/v1/setup/config"),
      operationPolicy: READ_POLICY,
      responseExtractor: lwActionExtract,
      actionDescription: "Check orchestrator availability and connector configuration",
    },
    list_master_accounts: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/setup/listMasterAccounts",
      pathBuilder: staticPath("/v1/setup/listMasterAccounts"),
      operationPolicy: READ_POLICY,
      skipScopeBodyInjection: true,
      bodyBuilder: emptyBody,
      bodySchema: { description: "Empty JSON object; this endpoint has no request fields.", fields: [] },
      responseExtractor: lwActionExtract,
      actionDescription: "List eligible AWS master-account connectors for setup",
    },
    instance_types: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/setup/{cloudAccountID}/instance_types",
      pathBuilder: cloudAccountPath("/instance_types"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({ ...bodyOf(input) }),
      bodySchema: INSTANCE_TYPES_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "List instance types available for exclusion settings",
      paramsSchema: {
        fields: [{ name: "cloud_account_id", required: true, description: "Harness cloud connector ID" }, ...DATE_PARAMS],
      },
    },
    filters: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/filters",
      pathBuilder: staticPath("/v1/filters"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date", service: "service" },
      skipScopeBodyInjection: true,
      bodyBuilder: emptyBody,
      bodySchema: { description: "Empty JSON object; filters are supplied as query parameters.", fields: [] },
      responseExtractor: lwActionExtract,
      actionDescription: "Get region, instance-family and provider-account setup filter choices",
      paramsSchema: {
        fields: [...OPTIONAL_DATE_PARAMS, { name: "service", required: false, description: `Optional service: ${SERVICES.join(" | ")}` }],
      },
    },
    cost_coverage: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/setup/{cloudAccountID}/cost_coverage",
      pathBuilder: (input, config) => `${accountBase(config)}/v2/setup/${encodePathSegment(cloudAccountID(input))}/cost_coverage`,
      operationPolicy: READ_POLICY,
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({ ...bodyOf(input) }),
      bodySchema: COST_COVERAGE_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "Calculate cost and coverage for a setup preview",
      paramsSchema: { fields: [{ name: "cloud_account_id", required: true, description: "Harness cloud connector ID" }] },
    },
  },
};

const inventoryResource: ResourceDefinition = {
  resourceType: "cost_commitment_inventory",
  displayName: "Cost Commitment Inventory",
  description: "Reserved Instance and Savings Plan inventory. Set commitment_type=ri or sp for list/get and the overview/filters actions.",
  toolset: "ccm",
  scope: "account",
  identifierFields: ["commitment_type", "commitment_id"],
  deepLinkTemplate: DEEP_LINK,
  searchAliases: ["reserved instance inventory", "savings plan inventory", "RI inventory", "SP inventory"],
  listFilterFields: INVENTORY_LIST_FILTERS,
  compactItem: (item) => compactFields(item, [
    "id", "type", "count", "scope", "availability_zone", "instance_family", "region", "commitment",
    "start_date", "expires_on", "term", "avg_utilization", "status", "is_harness_managed", "is_seed_ri",
    "payment_option", "plan_type", "upfront_fee",
  ]),
  operations: {
    list: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/inventory/ri/list",
      pathBuilder: inventoryPath("/list"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: inventoryListBody,
      bodySchema: INVENTORY_LIST_SCHEMA,
      responseExtractor: lwPaginatedExtract,
      description: "List RI or SP inventory with filters, text search, sorting and pagination",
      paramsSchema: { fields: [COMMITMENT_TYPE_PARAM, ...OPTIONAL_DATE_PARAMS] },
    },
    get: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v2/inventory/ri/{riId}/detail",
      pathBuilder: (input, config) => {
        const id = requireText(input.commitment_id, "commitment_id is required");
        return `${accountBase(config)}/v2/inventory/${commitmentType(input)}/${encodePathSegment(id)}/detail`;
      },
      operationPolicy: READ_POLICY,
      responseExtractor: lwResponseExtract,
      description: "Get one RI or SP inventory detail",
      paramsSchema: {
        fields: [COMMITMENT_TYPE_PARAM, { name: "commitment_id", required: true, description: "RI inventory ID or SP inventory UUID; when list returns a full SP ARN, pass only its trailing UUID" }],
      },
    },
  },
  executeActions: {
    overview: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/inventory/ri/overview",
      pathBuilder: inventoryPath("/overview"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: inventoryOverviewBody,
      bodySchema: INVENTORY_FILTER_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "Get RI or SP inventory summary metrics",
      paramsSchema: { fields: [COMMITMENT_TYPE_PARAM, ...OPTIONAL_DATE_PARAMS] },
    },
    filters: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v2/filters/ri",
      pathBuilder: (input, config) => `${accountBase(config)}/v2/filters/${commitmentType(input)}`,
      operationPolicy: READ_POLICY,
      queryParams: { service: "service" },
      responseExtractor: lwActionExtract,
      actionDescription: "Get filter choices for RI or SP inventory and coverage views",
      paramsSchema: {
        fields: [COMMITMENT_TYPE_PARAM, { name: "service", required: false, description: `Optional service: ${SERVICES.join(" | ")}` }],
      },
    },
  },
};

function approvalConfirmNote(input: Input): string {
  const actions = bodyOf(input).actions;
  if (!Array.isArray(actions) || actions.length === 0) {
    return "Approving a recommendation can initiate a cloud commitment purchase; rejection cancels the proposed action.";
  }
  const previews = actions.slice(0, 5).map((action) => {
    if (!isObject(action)) return "invalid action";
    const details = [String(action.status ?? "UNKNOWN")];
    if (action.term_seconds !== undefined) details.push(`term_seconds=${String(action.term_seconds)}`);
    if (action.payment_option !== undefined) details.push(`payment_option=${String(action.payment_option)}`);
    return `event ${String(action.id ?? "unknown")}: ${details.join(", ")}`;
  });
  const remainder = actions.length > previews.length ? `; and ${actions.length - previews.length} more` : "";
  return `Review ${actions.length} recommendation action(s): ${previews.join("; ")}${remainder}. Approval can initiate a cloud commitment purchase; rejection cancels the proposed action.`;
}

const recommendationResource: ResourceDefinition = {
  resourceType: "cost_commitment_recommendation",
  displayName: "Cost Commitment Recommendation",
  description: "Commitment purchase recommendations and approval decisions. Approval updates are high-risk and may initiate cloud purchases.",
  toolset: "ccm",
  scope: "account",
  identifierFields: ["cloud_account_id", "event_id"],
  deepLinkTemplate: DEEP_LINK,
  searchAliases: ["commitment approval", "pending actions", "purchase recommendation"],
  compactItem: (item) => compactFields(item, [
    "id", "category", "cloud_account_id", "cloud_account_name", "evaluated_at", "status",
    "potential_savings", "potential_spend", "name",
  ]),
  listFilterFields: [
    { name: "statuses", description: "Recommendation statuses such as APPROVAL_PENDING" },
    { name: "cloud_account_ids", description: "Harness cloud connector IDs" },
    { name: "event_types", description: "Recommendation event categories" },
    { name: "regions", description: "Cloud regions" },
    { name: "service", description: "Cloud service", enum: SERVICES },
  ],
  operations: {
    list: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/approvals/list",
      pathBuilder: staticPath("/v2/approvals/list"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: approvalListBody,
      bodySchema: APPROVAL_LIST_SCHEMA,
      responseExtractor: lwEventListExtract,
      description: "List commitment recommendations and approval actions",
      paramsSchema: { fields: OPTIONAL_DATE_PARAMS },
    },
    get: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v1/approvals/usage/{eventId}",
      pathBuilder: (input, config) => {
        const eventId = requireText(String(input.event_id ?? ""), "event_id is required");
        return `${accountBase(config)}/v1/approvals/usage/${encodePathSegment(eventId)}`;
      },
      operationPolicy: READ_POLICY,
      queryParams: { cloud_account_id: "cloud_account_id" },
      responseExtractor: lwActionExtract,
      description: "Get linked-account usage associated with a recommendation",
      paramsSchema: {
        fields: [
          { name: "event_id", required: true, description: "Recommendation event ID" },
          { name: "cloud_account_id", required: true, description: "Harness cloud connector ID" },
        ],
      },
    },
  },
  executeActions: {
    update: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/approvals/update",
      pathBuilder: staticPath("/v1/approvals/update"),
      operationPolicy: WRITE_POLICY,
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({ ...bodyOf(input) }),
      bodySchema: APPROVAL_UPDATE_SCHEMA,
      responseExtractor: lwActionExtract,
      confirmNote: approvalConfirmNote,
      actionDescription: "Approve or reject recommendation event IDs, optionally selecting SP term and payment option",
    },
    overview: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/approvals/overview",
      pathBuilder: staticPath("/v2/approvals/overview"),
      operationPolicy: READ_POLICY,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: commitmentFilterBody,
      bodySchema: FILTER_BODY_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "Get pending-action and approval summary cards",
      paramsSchema: { fields: DATE_PARAMS },
    },
  },
};

const eventResource: ResourceDefinition = {
  resourceType: "cost_commitment_event",
  displayName: "Cost Commitment Event",
  description: "Commitment-engine activity logs, renewal events and RI recommendation schedule metadata.",
  toolset: "ccm",
  scope: "account",
  identifierFields: ["event_id"],
  deepLinkTemplate: DEEP_LINK,
  searchAliases: ["commitment activity log", "renewal events", "recommendation cooldown"],
  compactItem: (item) => compactFields(item, [
    "id", "cloud_account_id", "transaction_id", "event_type", "region", "category", "status",
    "created_at", "updated_at", "description", "savings_computation_completed",
  ]),
  listFilterFields: [
    { name: "cloud_account_id", description: "Harness cloud connector ID" },
    { name: "event_type", description: "Commitment event category" },
    { name: "service", description: "Cloud service", enum: SERVICES },
  ],
  operations: {
    list: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/events/logs",
      pathBuilder: staticPath("/v1/events/logs"),
      operationPolicy: READ_POLICY,
      queryParams: {
        cloud_account_id: "cloud_account_id",
        start_date: "start_date",
        end_date: "end_date",
        event_type: "event_type",
        service: "service",
      },
      skipScopeBodyInjection: true,
      bodyBuilder: eventLogsBody,
      bodySchema: {
        description: "Root-level Lightwing pagination; page is 1-based on the backend.",
        fields: [
          { name: "page", type: "number", required: false, description: "1-based backend page; harness_list converts its 0-based page" },
          { name: "limit", type: "number", required: false, description: "Page size populated from harness_list size" },
        ],
      },
      responseExtractor: lwEventListExtract,
      description: "List commitment-engine event logs for table or CSV export",
      paramsSchema: {
        fields: [
          { name: "cloud_account_id", required: false, description: "Harness cloud connector ID" },
          ...OPTIONAL_DATE_PARAMS,
          { name: "event_type", required: false, description: "Commitment event category" },
          { name: "service", required: false, description: `Cloud service: ${SERVICES.join(" | ")}` },
        ],
      },
    },
  },
  executeActions: {
    renewal_events: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/events/renewal_events",
      pathBuilder: staticPath("/v1/events/renewal_events"),
      operationPolicy: READ_POLICY,
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({ ...bodyOf(input) }),
      bodySchema: RENEWAL_EVENTS_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "Get commitment renewal events for tables and charts",
    },
    ri_recommendation_schedule: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v1/events/ri_recommendation_schedule",
      pathBuilder: staticPath("/v1/events/ri_recommendation_schedule"),
      operationPolicy: READ_POLICY,
      queryParams: { service: "service" },
      responseExtractor: lwActionExtract,
      actionDescription: "Get RI recommendation schedule and cooldown metadata",
      paramsSchema: {
        fields: [{ name: "service", required: false, description: `Orchestration service: ${ORCHESTRATION_SERVICES.join(" | ")}` }],
      },
    },
  },
};

export const ccmCommitmentResources: ResourceDefinition[] = [
  commitmentResource,
  setupResource,
  inventoryResource,
  recommendationResource,
  eventResource,
];
