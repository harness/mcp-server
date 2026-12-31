/**
 * CCM Commitment Orchestrator resources backed by Lightwing `/lw/co/api` routes.
 * Exported as part of the ccm toolset; the five resources group capabilities rather than REST routes.
 * Setup changes and recommendation approvals can lead to cloud commitment purchases, so those writes
 * require high-risk confirmation and are never retried automatically.
 */
import { encodePathSegment } from "../../utils/path.js";
import type { BodySchema, EndpointSpec, FilterFieldSpec, ParamsSchema, PathBuilderConfig, PreflightContext, ResourceDefinition } from "../types.js";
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
const PAYMENT_OPTIONS = ["No Upfront", "Partial Upfront", "All Upfront"] as const;
const COMMITMENT_STATUSES = ["active", "expired", "expiring_soon", "cancelled"] as const;
const RI_PLAN_TYPES = ["Standard", "Convertible"] as const;
const SP_PLAN_TYPES = ["ComputeSavingsPlans", "EC2InstanceSavingsPlans", "SageMakerSavingsPlans", "DatabaseSavingsPlans", "AzureComputeSavingsPlans"] as const;
const EVENT_TYPES = ["RI Event", "Data Collection", "Errors/Exceptions", "Savings Plan Event", "Seed Discovery"] as const;
const RI_SORT_FIELDS = ["type", "count", "scope", "availability_zone", "start_date", "expires_on", "term", "avg_utilization", "status"] as const;
const SP_SORT_FIELDS = ["type", "instance_family", "region", "commitment", "payment_option", "start_date", "expires_on", "status"] as const;
const PURCHASE_TERMS = [31536000, 94608000] as const;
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
  if (typeof number !== "number" || !Number.isFinite(number) || !Number.isInteger(number) || number < 1) throw new Error("Pagination page/limit must be a positive integer");
  return number;
}

function oneIndexedPage(value: unknown, fallback = 1): number {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < 0) throw new Error("page must be a non-negative integer");
  return number + 1;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SCHEDULE_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function validateDate(value: unknown, field: string): void {
  const text = requireText(value, `${field} is required in YYYY-MM-DD format`);
  if (!DATE_PATTERN.test(text)) throw new Error(`${field} must use YYYY-MM-DD format`);
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) throw new Error(`${field} must be a real calendar date in YYYY-MM-DD format`);
}

function validateDateRange(input: Readonly<Input>, mode: "required" | "optional" | "paired" = "optional"): void {
  const start = input.start_date;
  const end = input.end_date;
  if (mode === "required" && (start === undefined || end === undefined)) throw new Error("start_date and end_date are required in YYYY-MM-DD format");
  if (mode === "paired" && (start === undefined) !== (end === undefined)) throw new Error("start_date and end_date must be supplied together");
  if (start !== undefined) validateDate(start, "start_date");
  if (end !== undefined) validateDate(end, "end_date");
  if (typeof start === "string" && typeof end === "string" && start > end) throw new Error("start_date must be on or before end_date");
}

function validateService(value: unknown, allowed: readonly string[] = SERVICES): void {
  if (value === undefined) return;
  const service = requireText(value, "service must be a non-empty string");
  if (!allowed.includes(service)) throw new Error(`Invalid service "${service}". Valid services: ${allowed.join(" | ")}`);
}

function validateServiceLocations(input: Readonly<Input>, body: Readonly<Body>, allowed: readonly string[] = SERVICES): void {
  const values = [input.service, body.service, body.Service];
  for (const value of values) validateService(value, allowed);
  const provided = values.filter((value) => value !== undefined);
  if (provided.some((value) => value !== provided[0])) {
    throw new Error("service in params, body.service, and body.Service must match when more than one is provided");
  }
}

function validateStringArray(value: unknown, field: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of strings`);
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) throw new Error(`${field} must contain only non-empty strings`);
  }
}

function validateEnumArray(value: unknown, field: string, allowed: readonly string[]): void {
  validateStringArray(value, field);
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (!allowed.includes(item)) throw new Error(`Invalid ${field} value "${item}". Valid values: ${allowed.join(" | ")}`);
  }
}

function validateBoolean(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} must be a finite number`);
  return value;
}

function validatePagination(value: unknown, maxLimit?: number): void {
  if (value === undefined) return;
  if (!isObject(value)) throw new Error("pagination must be an object");
  if (value.page !== undefined) positiveInteger(value.page, 1);
  if (value.limit !== undefined) {
    const limit = positiveInteger(value.limit, 1);
    if (maxLimit !== undefined && limit > maxLimit) throw new Error(`pagination.limit must be at most ${maxLimit}`);
  }
}

function validateFilterBody(body: Readonly<Body>): void {
  validateServiceLocations({}, body);
  for (const field of ["instance_families", "regions", "account_ids", "cloud_account_ids", "excluded_cloud_accounts", "instance_types"]) validateStringArray(body[field], field);
  for (const field of ["is_harness_managed", "net_amortized", "is_hour"]) validateBoolean(body[field], field);
  if (body.group_by !== undefined && !["COMMITMENT TYPE", "REGIONS", "INSTANCE FAMILY"].includes(String(body.group_by))) throw new Error("group_by must be COMMITMENT TYPE, REGIONS, or INSTANCE FAMILY");
  if (body.sort_order !== undefined && body.sort_order !== "asc" && body.sort_order !== "desc") throw new Error("sort_order must be asc or desc");
  validatePagination(body.pagination);
}

function canonicalServiceFields(body: Readonly<Body>): Body {
  const canonical = { ...body };
  if (canonical.service === undefined && canonical.Service !== undefined) canonical.service = canonical.Service;
  delete canonical.Service;
  return canonical;
}

function canonicalServiceBody(input: Input): Body {
  return canonicalServiceFields(bodyOf(input));
}

function commitmentFilterBody(input: Input): Body {
  const body = canonicalServiceBody(input);
  if (body.service === undefined) body.service = DEFAULT_SERVICE;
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
  { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2. Legacy Service input is normalized to service; conflicting service locations are rejected", enum: SERVICES },
  { name: "instance_families", type: "array", required: false, description: "Instance families to include", itemType: "string" },
  { name: "regions", type: "array", required: false, description: "Cloud regions to include", itemType: "string" },
  { name: "account_ids", type: "array", required: false, description: "Provider account IDs", itemType: "string" },
  { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
  { name: "excluded_cloud_accounts", type: "array", required: false, description: "Cloud account IDs to exclude", itemType: "string" },
  { name: "instance_types", type: "array", required: false, description: "Instance types to include", itemType: "string" },
  { name: "group_by", type: "string", required: false, description: "Optional coverage/spend grouping", enum: ["COMMITMENT TYPE", "REGIONS", "INSTANCE FAMILY"] },
  { name: "is_harness_managed", type: "boolean", required: false, description: "Filter by Harness-managed commitments; false is preserved" },
  { name: "net_amortized", type: "boolean", required: false, description: "Spend overview/detail only: use net amortized cost" },
  { name: "is_hour", type: "boolean", required: false, description: "Coverage overview only: return hourly coverage data" },
  { name: "sort_by", type: "string", required: false, description: "SP/RI coverage-row sort field; allowed values depend on the selected aspect" },
  { name: "sort_order", type: "string", required: false, description: "SP/RI coverage-row sort direction", enum: ["asc", "desc"] },
  { name: "pagination", type: "object", required: false, description: "SP/RI coverage rows only: { page: number (1-based), limit: number }" },
];
const FILTER_BODY_SCHEMA: BodySchema = {
  description: "Lightwing AutoCudAPIFilter. All fields are optional; dates are query parameters.",
  fields: FILTER_BODY_FIELDS,
};

const SETUP_CONFIG_FIELDS: BodySchema["fields"] = [
  { name: "billing_data_connector_id", type: "string", required: false, description: "Connector containing billing export data" },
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
  { name: "max_sp_hourly_commitment", type: "number", required: false, description: "Maximum SP hourly commitment; 0 disables the cap, otherwise at least 0.10" },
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
  if (fromParams !== undefined && fromBody !== undefined && fromParams !== fromBody) throw new Error("cloud_account_id in params and body must match");
  cloudAccountID({ cloud_account_id: fromParams ?? fromBody });
  validateServiceLocations(input, body);
  const service = input.service ?? body.service ?? body.Service;
  if (requireService && service === undefined) throw new Error("service is required for setup update");
  if (requireService && body.approval_mode === undefined) throw new Error("approval_mode is required for setup update");
  if (body.approval_mode !== undefined && body.approval_mode !== "auto" && body.approval_mode !== "manual") throw new Error("approval_mode must be auto or manual");
  if (!isObject(body.config)) throw new Error("config is required and must be an object");
  const config = body.config;
  if (config.azure !== undefined) throw new Error("config.azure is not supported by Lightwing; use billing_data_connector_id for Azure setup");
  const coverage = finiteNumber(config.total_coverage, "config.total_coverage");
  if (coverage <= 0 || coverage > 1) throw new Error("config.total_coverage must be greater than 0 and at most 1");
  if (config.payment_option !== undefined && !PAYMENT_OPTIONS.includes(config.payment_option as typeof PAYMENT_OPTIONS[number])) throw new Error(`config.payment_option must be ${PAYMENT_OPTIONS.join(" | ")}`);
  if (config.preferred_commitment_mode !== undefined && config.preferred_commitment_mode !== "" && !["ri_preferred", "sp_preferred"].includes(String(config.preferred_commitment_mode))) throw new Error("config.preferred_commitment_mode must be ri_preferred or sp_preferred");
  if (config.max_sp_hourly_commitment !== undefined) {
    const maximum = finiteNumber(config.max_sp_hourly_commitment, "config.max_sp_hourly_commitment");
    if (maximum < 0 || (maximum > 0 && maximum < 0.10)) throw new Error("config.max_sp_hourly_commitment must be 0 or at least 0.10");
  }
  if (config.savings_plan_renewal_rate !== undefined && config.savings_plan_renewal_rate !== null) {
    const rate = finiteNumber(config.savings_plan_renewal_rate, "config.savings_plan_renewal_rate");
    if (rate < 0 || rate > 1) throw new Error("config.savings_plan_renewal_rate must be between 0 and 1");
  }
  if (config.savings_plan_layering !== undefined) {
    if (!isObject(config.savings_plan_layering)) throw new Error("config.savings_plan_layering must be an object");
    validateBoolean(config.savings_plan_layering.enabled, "config.savings_plan_layering.enabled");
    const aggressiveness = config.savings_plan_layering.aggressiveness;
    if (aggressiveness !== undefined && aggressiveness !== "" && !["slow", "balanced", "aggressive"].includes(String(aggressiveness))) throw new Error("config.savings_plan_layering.aggressiveness must be slow, balanced, or aggressive");
  }
  for (const field of ["excluded_cloud_accounts", "excluded_regions"]) validateStringArray(config[field], `config.${field}`);
  if (config.seed_config !== undefined) {
    if (!isObject(config.seed_config)) throw new Error("config.seed_config must be an object");
    const seed = config.seed_config;
    if (seed.start_with !== undefined && seed.start_with !== "" && !["seed_auto_discovery", "purchase_new_seed"].includes(String(seed.start_with))) throw new Error("config.seed_config.start_with must be seed_auto_discovery or purchase_new_seed");
    validateBoolean(seed.monthly_purchase_enabled, "config.seed_config.monthly_purchase_enabled");
    if (seed.monthly_purchase_enabled === true) {
      if (!Array.isArray(seed.purchase_terms) || seed.purchase_terms.length === 0) throw new Error("config.seed_config.purchase_terms is required when monthly seed purchase is enabled");
      for (const term of seed.purchase_terms) {
        if (!PURCHASE_TERMS.includes(term as typeof PURCHASE_TERMS[number])) throw new Error("config.seed_config.purchase_terms supports only 31536000 or 94608000 seconds");
      }
    }
  }
  if (body.notification !== undefined) {
    if (!isObject(body.notification)) throw new Error("notification must be an object");
    const notification = body.notification;
    validateStringArray(notification.email_list, "notification.email_list");
    validateBoolean(notification.purchase_notifications_enabled, "notification.purchase_notifications_enabled");
    validateBoolean(notification.recommendations_notifications_enabled, "notification.recommendations_notifications_enabled");
    validateServiceLocations({}, notification);
    if (notification.sp_notif_range !== undefined) {
      const range = finiteNumber(notification.sp_notif_range, "notification.sp_notif_range");
      if (!Number.isInteger(range) || range < 0 || range > 30) throw new Error("notification.sp_notif_range must be an integer from 0 through 30");
    }
    if (notification.schedule_time !== undefined && !SCHEDULE_TIME_PATTERN.test(String(notification.schedule_time))) throw new Error("notification.schedule_time must use 24-hour HH:MM format");
    if (notification.purchase_notifications_enabled === true || notification.recommendations_notifications_enabled === true) {
      if (!Array.isArray(notification.email_list) || notification.email_list.length === 0) throw new Error("notification.email_list is required when notifications are enabled");
      if (notification.email_list.length > 50) throw new Error("notification.email_list cannot contain more than 50 recipients");
      for (const email of notification.email_list) {
        if (!EMAIL_PATTERN.test(email)) throw new Error(`Invalid notification email: ${email}`);
      }
      const timezone = requireText(notification.timezone, "notification.timezone is required when notifications are enabled");
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
      } catch {
        throw new Error(`Invalid notification timezone: ${timezone}`);
      }
      requireText(notification.schedule_time, "notification.schedule_time is required when notifications are enabled");
    }
  }
}

function setupWriteBody(input: Input): Body {
  validateSetupWriteInput(input, false);
  const body = canonicalServiceBody(input);
  for (const field of ["id", "account_id", "created_at", "updated_at"]) delete body[field];
  body.cloud_account_id = cloudAccountID({ cloud_account_id: input.cloud_account_id ?? body.cloud_account_id });
  if (body.service === undefined && input.service !== undefined) body.service = input.service;
  if (isObject(body.notification)) body.notification = canonicalServiceFields(body.notification);
  return body;
}

const SETUP_UPDATE_BODY_SCHEMA: BodySchema = {
  ...SETUP_BODY_SCHEMA,
  description: "Full AutoCUDSetup replacement. approval_mode is required; service is required in body.service or params.service; server-owned fields are omitted. Omit notification to leave it unchanged; supplying both notification toggles as false can remove purchase/recommendation notification schedules.",
  fields: SETUP_BODY_SCHEMA.fields.map((field) => {
    if (field.name === "approval_mode") return { ...field, required: true };
    if (field.name === "service") return { ...field, description: "Service to update; required in body.service or params.service, with no update default; must match when both are provided" };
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
    { name: "service", type: "string", required: false, description: "AWS orchestration service; defaults to EC2", enum: ORCHESTRATION_SERVICES },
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
  { name: "terms", type: "array", required: false, description: "Commitment terms in years; numeric 1 or 3", itemType: "number" },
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
    { name: "sort_by", type: "string", required: false, description: "RI: type|count|scope|availability_zone|start_date|expires_on|term|avg_utilization|status. SP: type|instance_family|region|commitment|payment_option|start_date|expires_on|status" },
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
  { name: "sort_by", description: "RI: type|count|scope|availability_zone|start_date|expires_on|term|avg_utilization|status. SP: type|instance_family|region|commitment|payment_option|start_date|expires_on|status" },
  { name: "sort_order", description: "Inventory sort direction", enum: ["asc", "desc"] },
];

function inventoryOverviewBody(input: Input): Body {
  const body = canonicalServiceBody(input);
  copyPresent(body, input, INVENTORY_FILTER_FIELDS);
  if (input.search_term !== undefined) body.query = input.search_term;
  return body;
}

function inventoryListBody(input: Input): Body {
  const body = canonicalServiceBody(input);
  const filters = isObject(body.filters) ? canonicalServiceFields(body.filters) : {};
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

function validateInventoryFilters(filters: Readonly<Body>, type: "ri" | "sp"): void {
  if (type === "sp") {
    for (const field of ["instance_types", "platforms", "tenancy"]) {
      if (filters[field] !== undefined) throw new Error(`${field} is supported only for RI inventory`);
    }
  }
  for (const field of ["account_ids", "cloud_account_ids", "instance_families", "regions"]) validateStringArray(filters[field], field);
  if (type === "ri") {
    for (const field of ["instance_types", "platforms", "tenancy"]) validateStringArray(filters[field], field);
    validateEnumArray(filters.plan_types, "plan_types", RI_PLAN_TYPES);
  } else {
    validateEnumArray(filters.plan_types, "plan_types", SP_PLAN_TYPES);
  }
  validateEnumArray(filters.payment_options, "payment_options", PAYMENT_OPTIONS);
  validateEnumArray(filters.status, "status", COMMITMENT_STATUSES);
  if (filters.terms !== undefined) {
    if (!Array.isArray(filters.terms)) throw new Error("terms must be an array containing numeric 1 or 3");
    for (const term of filters.terms) {
      if (term !== 1 && term !== 3) throw new Error("terms must contain only numeric 1 or 3 (years)");
    }
  }
  validateBoolean(filters.is_harness_managed, "is_harness_managed");
  validateServiceLocations({}, filters);
  if (filters.query !== undefined && typeof filters.query !== "string") throw new Error("query must be a string");
}

function validateInventoryInput(input: Readonly<Input>): void {
  const type = commitmentType(input as Input);
  validateDateRange(input);
  const body = bodyOf(input as Input);
  validateServiceLocations(input, body);
  validateInventoryFilters(body, type);
  if (body.filters !== undefined) {
    if (!isObject(body.filters)) throw new Error("filters must be an object");
    validateServiceLocations({ service: input.service ?? body.service ?? body.Service }, body.filters);
    validateInventoryFilters(body.filters, type);
  }
  const direct: Body = {};
  copyPresent(direct, input as Input, INVENTORY_FILTER_FIELDS);
  if (input.search_term !== undefined) direct.query = input.search_term;
  validateInventoryFilters(direct, type);
  const sortBy = input.sort_by ?? body.sort_by;
  const sortOrder = input.sort_order ?? body.sort_order;
  const allowedSort: readonly string[] = type === "ri" ? RI_SORT_FIELDS : SP_SORT_FIELDS;
  if (sortBy !== undefined && !allowedSort.includes(String(sortBy))) throw new Error(`Invalid ${type.toUpperCase()} sort_by. Valid values: ${allowedSort.join(" | ")}`);
  if (sortOrder !== undefined && sortOrder !== "asc" && sortOrder !== "desc") throw new Error("sort_order must be asc or desc");
  validatePagination(body.pagination);
}

function validateInventoryFilterAction(input: Readonly<Input>): void {
  commitmentType(input as Input);
  validateService(input.service);
}

const APPROVAL_FIELDS = ["statuses", "cloud_account_ids", "event_types", "regions", "service"] as const;
const APPROVAL_LIST_SCHEMA: BodySchema = {
  description: "ApprovalsListRequestV2. Pagination uses backend 1-based pages; start/end dates are optional query parameters.",
  fields: [
    { name: "pagination", type: "object", required: false, description: "{ page: number (1-based), limit: number }; harness_list page/size populate this" },
    { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2. Legacy Service input is normalized to service; params.service, body.service, and body.Service must match", enum: SERVICES },
    { name: "statuses", type: "array", required: false, description: "Recommendation statuses such as APPROVAL_PENDING", itemType: "string" },
    { name: "cloud_account_ids", type: "array", required: false, description: "Harness cloud connector IDs", itemType: "string" },
    { name: "event_types", type: "array", required: false, description: "Recommendation event categories", itemType: "string" },
    { name: "regions", type: "array", required: false, description: "Cloud regions", itemType: "string" },
  ],
};

function approvalListBody(input: Input): Body {
  const body = canonicalServiceBody(input);
  copyPresent(body, input, APPROVAL_FIELDS);
  const pagination = isObject(body.pagination) ? { ...body.pagination } : {};
  pagination.page = input.page !== undefined ? oneIndexedPage(input.page) : positiveInteger(pagination.page, 1);
  pagination.limit = positiveInteger(input.size ?? input.limit, positiveInteger(pagination.limit, 20));
  body.pagination = pagination;
  return body;
}

const APPROVAL_UPDATE_SCHEMA: BodySchema = {
  description: "Non-atomic batch approval decisions. For a net-new Compute SP override, list with compact=false and map metadata.purchase_options[].term_seconds to term_seconds and payment_plan to payment_option; either override may use the recommendation's existing other value. Omit both to keep the recommended selection.",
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
    { name: "service", type: "string", required: false, description: "Cloud service; defaults to EC2", enum: SERVICES },
  ],
};

const COMMITMENT_ASPECTS = new Set([
  "coverage", "savings", "utilisation", "analysis", "coverage_overview", "coverage_detail",
  "coverage_savingsplans", "coverage_reservedinstances", "savings_overview", "savings_detail",
  "spend_overview", "utilisation_overview",
]);

function validateCommitmentAspect(input: Readonly<Input>): void {
  const aspect = (input.aspect as string) || "coverage";
  if (!COMMITMENT_ASPECTS.has(aspect)) throw new Error(`Unsupported aspect "${aspect}". Valid aspects: ${[...COMMITMENT_ASPECTS].join(", ")}`);
  validateDateRange(input, "required");
  const body = bodyOf(input as Input);
  validateFilterBody(body);
  const rowAspect = aspect === "coverage_savingsplans" || aspect === "coverage_reservedinstances";
  if (!rowAspect && (body.pagination !== undefined || body.sort_by !== undefined || body.sort_order !== undefined)) throw new Error("pagination, sort_by, and sort_order apply only to coverage_savingsplans and coverage_reservedinstances");
  if (body.is_hour === true && aspect !== "coverage_overview") throw new Error("is_hour=true applies only to coverage_overview");
  if (body.net_amortized === true && aspect !== "analysis" && aspect !== "spend_overview") throw new Error("net_amortized applies only to analysis and spend_overview");
  const sortFields = aspect === "coverage_savingsplans"
    ? ["sp_covered_spend", "on_demand_spend", "coverage_percentage"]
    : ["average_coverage", "reservation_covered_hrs", "on_demand_hrs", "total_running_hrs", "on_demand_cost"];
  if (rowAspect && body.sort_by !== undefined && !sortFields.includes(String(body.sort_by))) throw new Error(`Invalid sort_by for ${aspect}. Valid values: ${sortFields.join(" | ")}`);
}

function validateSetupGetInput(input: Readonly<Input>): void {
  cloudAccountID(input as Input);
  validateService(input.service);
}

function validateInstanceTypesInput(input: Readonly<Input>): void {
  cloudAccountID(input as Input);
  validateDateRange(input, "required");
  const body = bodyOf(input as Input);
  for (const field of ["regions", "instance_families", "excluded_cloud_accounts"]) validateStringArray(body[field], field);
  validateServiceLocations({}, body, ORCHESTRATION_SERVICES);
}

function validateSetupFiltersInput(input: Readonly<Input>): void {
  validateDateRange(input);
  validateService(input.service);
}

function validateCostCoverageInput(input: Readonly<Input>): void {
  cloudAccountID(input as Input);
  const body = bodyOf(input as Input);
  for (const field of ["instance_types", "linked_accounts", "regions"]) validateStringArray(body[field], field);
  validateServiceLocations({}, body, ORCHESTRATION_SERVICES);
}

const commitmentResource: ResourceDefinition = {
  resourceType: "cost_commitment",
  displayName: "Cost Commitment",
  description: "Commitment coverage, savings, spend and utilisation analytics. Use harness_get with an aspect and ordered YYYY-MM-DD range; omitted aspect defaults to legacy coverage. Prefer V2 aspects for current views and landing for the fixed last-30-days account summary.",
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
      description: "Get analytics by aspect. analysis means spend detail. Pass AutoCudAPIFilter filters as params.body. Pagination and sorting apply only to SP/RI coverage rows; is_hour applies to coverage_overview; net_amortized applies to spend views.",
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
  description: "Commitment Orchestrator configuration for a cloud connector and service. Create/update are high-risk for AWS because they can enable purchases. VirtualMachines is coverage-only and forced enabled. Update sends the full desired configuration; fetch the existing setup first.",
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
      validateInput: validateSetupGetInput,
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
      validateInput: validateInstanceTypesInput,
      queryParams: { start_date: "start_date", end_date: "end_date" },
      skipScopeBodyInjection: true,
      bodyBuilder: canonicalServiceBody,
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
      validateInput: validateSetupFiltersInput,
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
      validateInput: validateCostCoverageInput,
      skipScopeBodyInjection: true,
      bodyBuilder: canonicalServiceBody,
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
      validateInput: validateInventoryInput,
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
        fields: [COMMITMENT_TYPE_PARAM, { name: "commitment_id", required: true, description: "Exact RI inventory ID returned by list, not a full ARN. For SP, pass the trailing UUID; if list returns a full SP ARN or ARM resource path, pass only its final segment. The server does not normalize identifiers." }],
      },
    },
  },
  executeActions: {
    overview: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/inventory/ri/overview",
      pathBuilder: inventoryPath("/overview"),
      operationPolicy: READ_POLICY,
      validateInput: validateInventoryInput,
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
      validateInput: validateInventoryFilterAction,
      queryParams: { service: "service" },
      responseExtractor: lwActionExtract,
      actionDescription: "Get filter choices for RI or SP inventory and coverage views",
      paramsSchema: {
        fields: [COMMITMENT_TYPE_PARAM, { name: "service", required: false, description: `Optional service: ${SERVICES.join(" | ")}` }],
      },
    },
  },
};

function validateApprovalListInput(input: Readonly<Input>): void {
  validateDateRange(input);
  const body = bodyOf(input as Input);
  validateServiceLocations(input, body);
  for (const field of ["statuses", "cloud_account_ids", "event_types", "regions"]) {
    validateStringArray(body[field], field);
    validateStringArray(input[field], field);
  }
  for (const value of [input.size, input.limit]) {
    if (value !== undefined && positiveInteger(value, 1) > 500) throw new Error("Approval list size/limit must be at most 500");
  }
  validatePagination(body.pagination, 500);
}

function validateRecommendationUsageInput(input: Readonly<Input>): void {
  const eventId = input.event_id;
  if ((typeof eventId !== "number" && typeof eventId !== "string") || !/^\d+$/.test(String(eventId)) || Number(eventId) < 1) throw new Error("event_id must be a positive integer");
  cloudAccountID(input as Input);
}

function validateApprovalUpdateInput(input: Readonly<Input>): void {
  const actions = bodyOf(input as Input).actions;
  if (!Array.isArray(actions) || actions.length === 0) throw new Error("actions must be a non-empty array");
  const ids = new Set<number>();
  for (const action of actions) {
    if (!isObject(action)) throw new Error("Each approval action must be an object");
    if (typeof action.id !== "number" || !Number.isInteger(action.id) || action.id < 1) throw new Error("Approval action id must be a positive integer");
    if (ids.has(action.id)) throw new Error(`Duplicate approval action id ${action.id}`);
    ids.add(action.id);
    if (action.status !== "APPROVED" && action.status !== "REJECTED") throw new Error("Approval action status must be APPROVED or REJECTED");
    if (action.term_seconds !== undefined && !PURCHASE_TERMS.includes(action.term_seconds as typeof PURCHASE_TERMS[number])) throw new Error("term_seconds must be 31536000 or 94608000");
    if (action.payment_option !== undefined && !PAYMENT_OPTIONS.includes(action.payment_option as typeof PAYMENT_OPTIONS[number])) throw new Error(`payment_option must be ${PAYMENT_OPTIONS.join(" | ")}`);
    if (action.status === "REJECTED" && (action.term_seconds !== undefined || action.payment_option !== undefined)) throw new Error("Savings Plan purchase options are allowed only for APPROVED actions");
  }
}

function validateApprovalOverviewInput(input: Readonly<Input>): void {
  validateDateRange(input, "required");
  validateFilterBody(bodyOf(input as Input));
}

const CONFIRM_APPROVAL_DETAILS = "_confirmApprovalDetails";

function approvalMetadataSummary(event: Readonly<Body>): string[] {
  if (!isObject(event.metadata)) return [];
  const metadata = event.metadata;
  const sources: Body[] = [metadata];
  for (const field of ["target_ri", "target_reserved_node"]) {
    if (isObject(metadata[field])) sources.unshift(metadata[field]);
  }
  const labels: Record<string, string> = {
    "savings plan type": "plan_type", "aws service": "service", "hourly spend": "hourly_spend", hourly_cost: "hourly_cost",
    "purchase term year": "purchase_term_years", "payment option": "payment_option", payment_option: "payment_option",
    "discount percentage": "discount_percentage", instance_type: "instance_type", "instance type": "instance_type",
    region: "region", platform: "platform", engine_type: "engine_type", tenancy: "tenancy", deployment_option: "deployment_option",
    instances: "instances", instance_count: "instance_count", node_type: "node_type", node_count: "node_count",
    cache_engine: "cache_engine", offering_type: "offering_type",
  };
  const details: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const [key, label] of Object.entries(labels)) {
      const value = source[key];
      if ((typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") || value === "" || seen.has(label)) continue;
      seen.add(label);
      details.push(`${label}=${String(value)}`);
    }
  }
  return details;
}

async function approvalConfirmPrefetch(ctx: PreflightContext): Promise<void> {
  delete ctx.input[CONFIRM_APPROVAL_DETAILS];
  const actions = bodyOf(ctx.input).actions;
  if (!Array.isArray(actions)) return;
  const wanted = new Set(actions.filter(isObject).map((action) => String(action.id)));
  if (wanted.size === 0) return;
  const details: Record<string, Body> = {};
  await Promise.all(SERVICES.map(async (service) => {
    try {
      const result = await ctx.registry.dispatch(ctx.client, "cost_commitment_recommendation", "list", { service, page: 0, size: 500 }, ctx.signal);
      if (!isObject(result) || !Array.isArray(result.items)) return;
      for (const event of result.items) {
        if (!isObject(event)) continue;
        const id = String(event.id);
        if (wanted.has(id) && details[id] === undefined) details[id] = event;
      }
    } catch {
      // Confirmation prefetch is best-effort; other services can still supply details.
    }
  }));
  ctx.input[CONFIRM_APPROVAL_DETAILS] = details;
}

function approvalConfirmNote(input: Input): string {
  const actions = bodyOf(input).actions;
  if (!Array.isArray(actions) || actions.length === 0) return "Approving a recommendation can initiate a cloud commitment purchase; rejection cancels the proposed action.";
  const events = isObject(input[CONFIRM_APPROVAL_DETAILS]) ? input[CONFIRM_APPROVAL_DETAILS] : {};
  const previews = actions.map((action, index) => {
    if (!isObject(action)) return `${index + 1}. invalid action`;
    const id = String(action.id ?? "unknown");
    const details = [String(action.status ?? "UNKNOWN")];
    const event = isObject(events[id]) ? events[id] : undefined;
    if (event) {
      if (typeof event.name === "string" && event.name) details.push(event.name);
      if (typeof event.category === "string" && event.category && event.category !== event.name) details.push(event.category);
      const connector = event.cloud_account_name ?? event.cloud_account_id;
      if (connector !== undefined) details.push(`connector=${String(connector)}`);
      for (const field of ["potential_spend", "potential_savings"]) {
        if (typeof event[field] === "number") details.push(`${field}=${String(event[field])}`);
      }
      details.push(...approvalMetadataSummary(event));
    } else {
      details.push("recommendation details unavailable; verify the event is still pending");
    }
    if (action.term_seconds !== undefined) details.push(`selected term_seconds=${String(action.term_seconds)}`);
    if (action.payment_option !== undefined) details.push(`selected payment_option=${String(action.payment_option)}`);
    return `${index + 1}. event ${id}: ${details.join(", ")}`;
  });
  return `Review ${actions.length} recommendation action(s):\n${previews.join("\n")}\nApproval can initiate a cloud commitment purchase; rejection cancels the proposed action. Batch updates are sequential and not atomic.`;
}

const recommendationResource: ResourceDefinition = {
  resourceType: "cost_commitment_recommendation",
  displayName: "Cost Commitment Recommendation",
  description: "Commitment purchase recommendations and approval decisions. List with compact=false to inspect metadata.purchase_options before Compute SP overrides. Approval updates are high-risk, sequential, non-atomic, and may initiate cloud purchases.",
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
      validateInput: validateApprovalListInput,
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
      validateInput: validateRecommendationUsageInput,
      queryParams: { cloud_account_id: "cloud_account_id" },
      responseExtractor: lwActionExtract,
      description: "Get matching RDS RI usage for a recommendation over the fixed last-30-days window ending yesterday; other event types may return no usage",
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
      validateInput: validateApprovalUpdateInput,
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => ({ ...bodyOf(input) }),
      bodySchema: APPROVAL_UPDATE_SCHEMA,
      responseExtractor: lwActionExtract,
      confirmPrefetch: approvalConfirmPrefetch,
      confirmNote: approvalConfirmNote,
      actionDescription: "Approve or reject recommendation event IDs with full SP/RI details in the confirmation; optionally override a net-new Compute SP term or payment option",
    },
    overview: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v2/approvals/overview",
      pathBuilder: staticPath("/v2/approvals/overview"),
      operationPolicy: READ_POLICY,
      validateInput: validateApprovalOverviewInput,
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

function validateEventLogsInput(input: Readonly<Input>): void {
  validateDateRange(input, "paired");
  validateService(input.service);
  if (input.event_type !== undefined && !EVENT_TYPES.includes(input.event_type as typeof EVENT_TYPES[number])) throw new Error(`event_type must be ${EVENT_TYPES.join(" | ")}`);
}

function validateRenewalEventsInput(input: Readonly<Input>): void {
  const body = bodyOf(input as Input);
  validateDateRange(body);
  validateStringArray(body.cloud_account_ids, "cloud_account_ids");
  validateStringArray(body.regions, "regions");
  validateServiceLocations({}, body);
}

function validateRecommendationScheduleInput(input: Readonly<Input>): void {
  validateService(input.service, ORCHESTRATION_SERVICES);
}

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
    { name: "event_type", description: "Commitment event category", enum: [...EVENT_TYPES] },
    { name: "service", description: "Cloud service", enum: SERVICES },
  ],
  operations: {
    list: {
      method: "POST",
      path: "/lw/co/api/accounts/{accountId}/v1/events/logs",
      pathBuilder: staticPath("/v1/events/logs"),
      operationPolicy: READ_POLICY,
      validateInput: validateEventLogsInput,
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
          { name: "service", required: false, description: `Cloud service; defaults to EC2: ${SERVICES.join(" | ")}` },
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
      validateInput: validateRenewalEventsInput,
      skipScopeBodyInjection: true,
      bodyBuilder: canonicalServiceBody,
      bodySchema: RENEWAL_EVENTS_SCHEMA,
      responseExtractor: lwActionExtract,
      actionDescription: "Get commitment renewal events for tables and charts",
    },
    ri_recommendation_schedule: {
      method: "GET",
      path: "/lw/co/api/accounts/{accountId}/v1/events/ri_recommendation_schedule",
      pathBuilder: staticPath("/v1/events/ri_recommendation_schedule"),
      operationPolicy: READ_POLICY,
      validateInput: validateRecommendationScheduleInput,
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
