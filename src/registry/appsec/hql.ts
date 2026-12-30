/** HQL (Harness Query Language) queries for the AppSec resources that have Knowledge Graph types. */
import { isRecord } from "../../utils/type-guards.js";
import { hqlRunExtract } from "../extractors/domain.js";
import { ONE_DAY_MS } from "./queries.js";

export interface HqlQuery {
  query: string;
  /** Result keys in select order. Rows are read by position. */
  columns: string[];
  offset?: number;
}

export interface AppSecFilter {
  key: string;
  operator: string;
  value: unknown;
}

interface QueryRequest {
  startMs: number;
  endMs: number;
  filterBy: AppSecFilter[];
  limit: number;
  offset: number;
}

export interface EntitiesRequest extends QueryRequest {
  scope: string;
  attributes: readonly string[];
  /** Attribute to sort by, descending. */
  orderBy?: string;
  includeInactive: boolean;
}

export interface ExploreRequest extends QueryRequest {
  scope: string;
  groupByFields: string[];
}

export interface ThreatActivityRequest extends QueryRequest {
  groupByKey?: string;
}

const TOTAL = "total";

// ---------------------------------------------------------------------------
// HQL text helpers
// ---------------------------------------------------------------------------

/**
 * Quote a string literal. The HQL parser strips the outer quotes but does not
 * unescape the content, so pick a delimiter that the value does not contain. A
 * trailing backslash would escape the closing quote.
 */
function quote(value: string): string {
  if (value.endsWith("\\")) {
    throw new Error(`Filter value must not end with a backslash: ${value}`);
  }
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  throw new Error(
    `Filter value must not contain both single and double quotes: ${value}`,
  );
}

function literal(value: unknown): string {
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : quote(String(value));
}

function literals(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).map(literal);
}

function condition(
  column: string,
  { operator, value }: Omit<AppSecFilter, "key">,
  isList = false,
): string {
  switch (operator) {
    case "EQUALS":
      return `${column} = ${literal(value)}`;
    case "NOT_EQUALS":
      return value === null
        ? `${column} is not null`
        : `(${column} is null or ${column} != ${literal(value)})`;
    case "IN":
      return isList
        ? `(${literals(value)
            .map((item) => `array_contains(${column}, ${item})`)
            .join(" or ")})`
        : `${column} in [${literals(value).join(", ")}]`;
    case "NOT_IN":
      return `(${column} is null or ${column} !in [${literals(value).join(", ")}])`;
    case "GREATER_THAN":
      return `${column} > ${literal(value)}`;
    case "LIKE":
      // Traceable LIKE is a case-insensitive regex search.
      return `${column} =~ ${quote(`(?i)${String(value)}`)}`;
    default:
      throw new Error(`Unsupported AppSec filter operator: ${operator}`);
  }
}

/** Column names cannot be quoted in HQL, so only plain identifiers may reach the query text. */
function snakeCase(key: string): string {
  if (!/^\w+$/.test(key)) {
    throw new Error(`Invalid AppSec attribute key: ${key}`);
  }
  return key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

function pipeline(...operations: Array<string | undefined>): string {
  return operations.filter(Boolean).join(" | ");
}

function filterBy(conditions: string[]): string | undefined {
  return conditions.length > 0 ? `filter ${conditions.join(", ")}` : undefined;
}

function page({ limit, offset }: { limit: number; offset: number }): string {
  return `limit ${limit} | offset ${offset}`;
}

/** Epoch-millis columns take numbers; Iceberg views are partitioned by a UTC timestamp column. */
function timeRange(
  column: string,
  startMs: number,
  endMs: number,
  type: "long" | "timestamp" = "long",
): string[] {
  const bound = (ms: number) =>
    type === "long"
      ? String(ms)
      : `cast('${new Date(ms).toISOString().replace("T", " ").replace("Z", "")}' as timestamp)`;
  return [`${column} >= ${bound(startMs)}`, `${column} < ${bound(endMs)}`];
}

// ---------------------------------------------------------------------------
// appsec_api, appsec_entity
// ---------------------------------------------------------------------------

const ENTITY_TYPES: Record<string, string> = {
  API: "traceable:api",
  SERVICE: "traceable:service",
  BACKEND: "traceable:backend",
  BACKEND_API: "traceable:backend_api",
  DOMAIN: "traceable:domain",
  ACTOR: "traceable:actor",
  APPLICATION_ASSET: "traceable:application_asset",
  APPLICATION_GROUP: "traceable:application_group",
  MCP_SERVER: "traceable:mcp_server",
  MCP_TOOL: "traceable:mcp_tool",
  MCP_PROMPT: "traceable:mcp_prompt",
  MCP_RESOURCE: "traceable:mcp_resource",
};

const COMMON_ENTITY_COLUMNS: Record<string, string> = {
  id: "id",
  createdTime: "created_time",
  lastUpdateTime: "last_update_time",
};

/** Attributes that are not stored as `attributes_<snake_case key>`. */
const ENTITY_COLUMNS: Record<string, Record<string, string>> = {
  API: { lastCalledTime: "attributes_last_called_millis" },
  SERVICE: { name: "name" },
  BACKEND: { name: "name" },
  BACKEND_API: { name: "attributes_api_name" },
  DOMAIN: { name: "name" },
  ACTOR: { name: "entity_name" },
  APPLICATION_ASSET: { name: "name" },
  APPLICATION_GROUP: { name: "name" },
  MCP_SERVER: { host: "host" },
  MCP_TOOL: { name: "name" },
  MCP_PROMPT: { name: "name" },
  MCP_RESOURCE: { name: "name" },
};

const LIST_ATTRIBUTES = new Set([
  "applicationGroupIds",
  "dataTypeIds",
  "genAiTypes",
]);

const TRAFFIC_COLUMNS: Record<string, string> = {
  numCalls: "coalesce(t.num_calls, 0)",
  errorCount: "coalesce(t.error_count, 0)",
};

function entityType(scope: string): string {
  const type = ENTITY_TYPES[scope];
  if (!type) {
    throw new Error(
      `Unknown AppSec entity scope "${scope}". Use one of: ${Object.keys(ENTITY_TYPES).join(", ")}.`,
    );
  }
  return type;
}

function entityColumn(scope: string, key: string): string {
  return (
    ENTITY_COLUMNS[scope]?.[key] ??
    COMMON_ENTITY_COLUMNS[key] ??
    `attributes_${snakeCase(key)}`
  );
}

export function buildEntitiesHql(request: EntitiesRequest): HqlQuery {
  const { scope, startMs, endMs } = request;
  const type = entityType(scope);
  const isApi = scope === "API";

  const column = (key: string) =>
    (isApi ? TRAFFIC_COLUMNS[key] : undefined) ?? `a.${entityColumn(scope, key)}`;

  const ctes: string[] = [];
  if (isApi) {
    ctes.push(
      `traffic as (${pipeline(
        `find event "traceable:raw_service_view"`,
        filterBy([...timeRange("start_time_millis", startMs, endMs), "api_id is not null"]),
        "select {api_id, sum(num_calls) as num_calls, sum(error_count) as error_count}",
        "group_by api_id",
      )})`,
    );
  }

  const conditions = request.filterBy.map((filter) => {
    const { key } = filter;
    if (scope === "BACKEND" && key === "sensitivity") {
      // Sensitivity is recorded on the APIs of a backend, not on the backend.
      ctes.push(
        `sensitive_backends as (${pipeline(
          `find entity "traceable:backend_api"`,
          filterBy([condition("attributes_sensitivity", filter)]),
          "select {attributes_backend_id}",
        )})`,
      );
      return "a.id in sensitive_backends";
    }
    return condition(column(key), filter, LIST_ATTRIBUTES.has(key));
  });
  if (!request.includeInactive && scope === "ACTOR") {
    conditions.push(...timeRange("a.attributes_last_activity", startMs, endMs));
  }

  const keys = [...new Set([...request.attributes, ...(isApi ? Object.keys(TRAFFIC_COLUMNS) : [])])];
  const orderBy = request.orderBy ? [`${column(request.orderBy)} desc`] : [];

  return {
    query: pipeline(
      `${ctes.length > 0 ? `with ${ctes.join(", ")} ` : ""}find entity "${type}" a`,
      isApi ? "left join traffic t on t.api_id = a.id" : undefined,
      filterBy(conditions),
      `select {${[
        "a.id as entity_id",
        ...keys.map((key, index) => `${column(key)} as f${index}`),
        `count() over () as ${TOTAL}`,
      ].join(", ")}}`,
      `order_by ${[...orderBy, "a.id asc"].join(", ")}`,
      page(request),
    ),
    columns: ["entityId", ...keys, TOTAL],
    offset: request.offset,
  };
}

// ---------------------------------------------------------------------------
// appsec_api_spec, appsec_api_span
// ---------------------------------------------------------------------------

export function buildApiSpecHql(apiId: string): HqlQuery {
  return {
    query: pipeline(
      `find entity "${ENTITY_TYPES.API}"`,
      filterBy([`id = ${quote(apiId)}`]),
      "select {attributes_api_definition}",
      "limit 1",
    ),
    columns: ["definition"],
  };
}

/** Binary IDs become hex and maps become JSON text. */
const SPAN_COLUMNS: Record<string, string> = {
  id: "lower(hex(span_id))",
  traceId: "lower(hex(trace_id))",
  apiId: "api_id",
  apiName: "api_name",
  serviceName: "service_name",
  statusCode: "status_code",
  ipAddress: "ip_address",
  userIdentifier: "user_identifier",
  sessionId: "session_id",
  spanRequestHeaders: "cast(request_headers as json)",
  spanRequestBody: "request_body",
  spanRequestCookies: "cast(request_cookies as json)",
  spanResponseHeaders: "cast(response_headers as json)",
  spanResponseBody: "response_body",
  spanResponseCookies: "cast(response_cookies as json)",
  spanTags: "cast(tags as json)",
  dataClassificationMatches: "cast(data_classification_matches as json)",
};

export function buildApiSpansHql(request: {
  apiId: string;
  startMs: number;
  endMs: number;
  limit: number;
}): HqlQuery {
  return {
    query: pipeline(
      `find event "traceable:span_event_view"`,
      filterBy([
        ...timeRange("start_time_millis_ts", request.startMs, request.endMs, "timestamp"),
        `api_id = ${quote(request.apiId)}`,
      ]),
      `select {${Object.values(SPAN_COLUMNS)
        .map((column, index) => `${column} as f${index}`)
        .join(", ")}}`,
      `limit ${request.limit}`,
    ),
    columns: Object.keys(SPAN_COLUMNS),
  };
}

// ---------------------------------------------------------------------------
// appsec_threat_activity: one activity is all domain events with the same threat_activity_id
// ---------------------------------------------------------------------------

const DOMAIN_EVENTS = `find event "traceable:domain_event_view"`;

/** Same value on every event of an activity. */
const ACTIVITY_COLUMNS: Record<string, string> = {
  BEHAVIOUR: "event_name",
  EVENT_CATEGORY: "event_category",
  SEVERITY_LEVEL: "security_event_score_category",
  ACTIVITY_STATUS: "event_status",
};

/** Can differ between the events of an activity. */
const ACTIVITY_LIST_COLUMNS: Record<string, string> = {
  ACTOR_ENTITY_IDS: "actor_entity_id",
  API_IDS: "api_id",
  API_NAMES: "api_name",
  SERVICE_IDS: "service_id",
  SERVICE_NAMES: "service_name",
  DOMAIN_IDS: "domain_id",
  DOMAIN_NAMES: "domain_name",
  ANOMALOUS_ATTRIBUTES: "anomalous_attribute",
};

export function buildThreatActivityHql(request: ThreatActivityRequest): HqlQuery {
  const { startMs, endMs, groupByKey } = request;
  const conditions = [
    ...timeRange("event_time_millis", startMs, endMs),
    "threat_activity_id is not null",
    "threat_activity_id !in ['', 'null']",
  ];
  const listConditions: string[] = [];
  for (const filter of request.filterBy) {
    const { key } = filter;
    if (key === "ID") {
      conditions.push(condition("threat_activity_id", filter));
    } else if (key in ACTIVITY_LIST_COLUMNS) {
      listConditions.push(condition(ACTIVITY_LIST_COLUMNS[key]!, filter));
    } else if (key === "ACTIVITY_STATUS") {
      const value = (filter.value as string[]).map((status) => status.toUpperCase());
      conditions.push(condition(ACTIVITY_COLUMNS[key]!, { ...filter, value }));
    } else if (key === "SEVERITY_LEVEL") {
      conditions.push(condition(`upper(${ACTIVITY_COLUMNS[key]!})`, filter));
    } else {
      conditions.push(condition(ACTIVITY_COLUMNS[key]!, filter));
    }
  }

  // Match activities first: each filter may match a different event of the activity,
  // and the counts and lists must still cover all of its events.
  let withClause = "";
  if (listConditions.length > 0) {
    withClause = `with matching as (${pipeline(
      DOMAIN_EVENTS,
      filterBy(conditions),
      "select {threat_activity_id}",
      "group_by threat_activity_id",
      `having ${listConditions.map((match) => `sum(case when ${match} then 1 else 0 end) > 0`).join(", ")}`,
    )}) `;
    conditions.push("threat_activity_id in matching");
  }

  if (groupByKey) {
    const column = ACTIVITY_COLUMNS[groupByKey] ?? ACTIVITY_LIST_COLUMNS[groupByKey];
    if (!column) throw new Error(`Unsupported threat activity group_by: ${groupByKey}`);
    return {
      query: pipeline(
        `${withClause}${DOMAIN_EVENTS}`,
        filterBy(conditions),
        `select {${column}, distinct_count(threat_activity_id) as threat_count, count() over () as ${TOTAL}}`,
        `group_by ${column}`,
        `order_by threat_count desc, ${column} asc`,
        page(request),
      ),
      columns: [groupByKey, "THREAT_COUNT", TOTAL],
      offset: request.offset,
    };
  }

  const aggregates: Array<[string, string]> = [
    ...Object.entries(ACTIVITY_COLUMNS).map(([key, column]): [string, string] => [key, `max(${column})`]),
    ...Object.entries(ACTIVITY_LIST_COLUMNS).map(([key, column]): [string, string] => [
      key,
      `array_agg(distinct ${column})`,
    ]),
    ["START_TIME_MILLIS", "min(event_time_millis)"],
    ["LAST_SEEN_MILLIS", "max(event_time_millis)"],
    ["EVENTS_COUNT", "count()"],
  ];
  return {
    query: pipeline(
      `${withClause}${DOMAIN_EVENTS}`,
      filterBy(conditions),
      `select {threat_activity_id, ${aggregates
        .map(([key, expression]) => `${expression} as ${key.toLowerCase()}`)
        .join(", ")}, count() over () as ${TOTAL}}`,
      "group_by threat_activity_id",
      "order_by last_seen_millis desc, threat_activity_id asc",
      page(request),
    ),
    columns: ["ID", ...aggregates.map(([key]) => key), TOTAL],
    offset: request.offset,
  };
}

// ---------------------------------------------------------------------------
// appsec_security_event
// ---------------------------------------------------------------------------

interface ExploreSource {
  find: string;
  column: (key: string) => string;
  timeRange: (startMs: number, endMs: number) => string[];
}

/** Attributes whose column is not the snake_case key. */
const DOMAIN_EVENT_COLUMNS: Record<string, string> = {
  id: "event_id",
  type: "event_type",
  name: "event_name",
  timestamp: "event_time_millis",
  spanType: "span_kind",
  actorId: "user_id",
  actorName: "user_name",
  actorStatus: "user_status",
  actorIpAddress: "user_ip_address",
  actorCountry: "user_country",
  actorCountryIsoCode: "user_country_iso_code",
  actorState: "user_state",
  actorCity: "user_city",
  actorDevice: "user_device",
  actorScore: "user_score",
  actorScoreCategory: "user_score_category",
  ipAddress: "user_ip_address",
  device: "user_device",
  securityScore: "security_event_score",
  securityScoreCategory: "security_event_score_category",
  securitySeverityScore: "security_event_severity_score",
  statusCode: "response_status_code",
  statusMessage: "response_status_message",
  endpointType: "api_type",
  entityId: "primary_entity_id",
  entityName: "primary_entity_name",
  entityType: "primary_entity_type",
  isApiExternal: "api_is_external",
  apiIsAuthenticated: "is_api_authenticated",
  apiIsEncrypted: "is_api_encrypted",
};

const SPAN_EVENT_COLUMNS: Record<string, string> = {
  id: "span_id",
  type: "span_kind",
  startTime: "start_time_millis",
  endTime: "end_time_millis",
  duration: "duration_millis",
  endpointType: "api_type",
  apiIsAuthenticated: "is_api_authenticated",
  apiIsEncrypted: "is_api_encrypted",
};

function mappedColumn(columns: Record<string, string>) {
  return (key: string) => columns[key] ?? snakeCase(key);
}

const EXPLORE_SOURCES: Record<string, ExploreSource> = {
  DOMAIN_EVENT: {
    find: DOMAIN_EVENTS,
    column: mappedColumn(DOMAIN_EVENT_COLUMNS),
    timeRange: (start, end) => timeRange("event_time_millis", start, end),
  },
  PROTECTION_SPAN: {
    find: `find event "traceable:domain_event_span_view"`,
    column: mappedColumn(SPAN_EVENT_COLUMNS),
    timeRange: (start, end) => timeRange("start_time_millis", start, end),
  },
  SPAN: {
    find: `find event "traceable:span_event_view"`,
    column: mappedColumn(SPAN_EVENT_COLUMNS),
    timeRange: (start, end) =>
      timeRange("start_time_millis_ts", start, end, "timestamp"),
  },
  APPLICATION_ASSET: {
    find: `find entity "${ENTITY_TYPES.APPLICATION_ASSET}"`,
    column: (key) => entityColumn("APPLICATION_ASSET", key),
    // Current-state inventory: there is no event time to filter on.
    timeRange: () => [],
  },
};

export function buildExploreHql(request: ExploreRequest): HqlQuery {
  const { scope, groupByFields } = request;
  const source = EXPLORE_SOURCES[scope];
  if (!source) {
    throw new Error(
      `Unknown AppSec explorer scope "${scope}". Use one of: ${Object.keys(EXPLORE_SOURCES).join(", ")}.`,
    );
  }
  const columns = groupByFields.map(source.column);
  const aliases = columns.map((_, index) => `f${index}`);
  return {
    query: pipeline(
      source.find,
      filterBy([
        ...source.timeRange(request.startMs, request.endMs),
        ...request.filterBy.map((filter) => condition(source.column(filter.key), filter)),
      ]),
      `select {${[
        ...columns.map((column, index) => `${column} as ${aliases[index]!}`),
        "count() as count_id",
        `count() over () as ${TOTAL}`,
      ].join(", ")}}`,
      `group_by ${columns.join(", ")}`,
      `order_by count_id desc, ${aliases.join(", ")}`,
      page(request),
    ),
    columns: [...groupByFields, "count_id", TOTAL],
    offset: request.offset,
  };
}

// ---------------------------------------------------------------------------
// appsec_inventory_trend: the preflight reads the current count, this reads the daily changes
// ---------------------------------------------------------------------------

const API_DISCOVERED =
  "activity_event_type = 'API_INTELLIGENCE_CHANGE' and api_current_state = 'API_STATE_LEARNT' and api_previous_state = 'API_STATE_LEARNING'";
const API_REMOVED =
  "activity_event_type = 'API_DEFINITION_CHANGE' and api_change_type = 'REMOVE' and is_learnt = true and api_discovery_state in ['DISCOVERED', 'UNDER_DISCOVERY']";
const VULNERABILITY_OPENED =
  "vulnerability_current_status in ['OPEN', 'REOPENED']";
const VULNERABILITY_CLOSED =
  "vulnerability_current_status in ['FIXED', 'NOT_A_VULNERABILITY', 'ACCEPTED_RISK']";

export function buildInventoryTrendHql(request: {
  isVuln: boolean;
  startMs: number;
  endMs: number;
  severities: string[];
  applicationGroupIds: string[];
}): HqlQuery {
  const [opened, closed] = request.isVuln
    ? [VULNERABILITY_OPENED, VULNERABILITY_CLOSED]
    : [API_DISCOVERED, API_REMOVED];
  const conditions = timeRange("event_time_millis_ts", request.startMs, request.endMs, "timestamp");
  if (request.isVuln) {
    conditions.push("activity_event_type = 'VULNERABILITY_CHANGE'");
    if (request.severities.length > 0) {
      const value = request.severities.map((s) => s.toUpperCase().replace(/^VULNERABILITY_SEVERITY_/, ""));
      conditions.push(condition("vulnerability_severity", { operator: "IN", value }));
    }
  } else {
    conditions.push(`((${opened}) or (${closed}))`);
    if (request.applicationGroupIds.length > 0) {
      const value = request.applicationGroupIds;
      conditions.push(condition("application_group_ids", { operator: "IN", value }, true));
    }
  }

  const day = `event_time_millis / ${ONE_DAY_MS}`;
  return {
    query: pipeline(
      `find event "traceable:activity_change_event"`,
      filterBy(conditions),
      `select {${day} as utc_day, sum(case when ${opened} then 1 else 0 end) as opened, sum(case when ${closed} then 1 else 0 end) as closed}`,
      `group_by ${day}`,
    ),
    columns: ["utcDay", "opened", "closed"],
  };
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

const EPOCH_KEY = /(Time|Timestamp|Millis|MILLIS|lastCalled)$/;

/** query-service returns SQL NULL as "NA" for strings and 0 for numbers. */
function cell(key: string, value: unknown): unknown {
  if (value === "NA") return null;
  if (value === 0 && EPOCH_KEY.test(key)) return null;
  if (Array.isArray(value)) {
    return value.filter((item) => item !== null && item !== "NA");
  }
  return value;
}

export interface HqlRows {
  rows: Record<string, unknown>[];
  truncated?: boolean;
  /** Matches across all pages. Unknown for an empty page after the first, because rows carry the count. */
  total?: number;
}

/** Read an executeQuery response into keyed rows. */
export function readHqlRows(raw: unknown, columns: string[], offset = 0): HqlRows {
  // hqlRunExtract shares the rows, but truncated lives on the outer result envelope.
  const outer = isRecord(raw) ? raw : {};
  const envelope = isRecord(outer.result) ? outer.result : isRecord(outer.data) ? outer.data : outer;
  const query = { truncated: envelope.truncated === true };
  const { rows: rawRows } = hqlRunExtract(raw) as { rows: unknown[] };
  const rows = rawRows.map((row) => {
    const values = isRecord(row) ? row.values : row;
    const cells = Array.isArray(values) ? values : [];
    return Object.fromEntries(columns.map((key, index) => [key, cell(key, cells[index] ?? null)]));
  });
  if (rows.length === 0 && offset > 0) return { rows, ...query };
  const total = Number(rows[0]?.[TOTAL] ?? 0);
  for (const row of rows) delete row[TOTAL];
  return { rows, total, ...query };
}
