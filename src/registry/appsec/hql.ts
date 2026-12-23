/** HQL support for AppSec fraud detection events. */
import { isRecord } from "../../utils/type-guards.js";
import { hqlRunExtract } from "../extractors/domain.js";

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

interface DetectionRequest {
  startMs: number;
  endMs: number;
  filterBy: AppSecFilter[];
  groupByFields: string[];
  limit: number;
  offset: number;
}

const TOTAL = "total";

function quote(value: string): string {
  if (value.endsWith("\\")) {
    throw new Error(`Filter value must not end with a backslash: ${value}`);
  }
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  throw new Error(`Filter value must not contain both single and double quotes: ${value}`);
}

function literal(value: unknown): string {
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : quote(String(value));
}

function literals(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).map(literal);
}

function condition(column: string, { operator, value }: Omit<AppSecFilter, "key">): string {
  switch (operator) {
    case "EQUALS":
      return `${column} = ${literal(value)}`;
    case "NOT_EQUALS":
      return value === null
        ? `${column} is not null`
        : `(${column} is null or ${column} != ${literal(value)})`;
    case "IN":
      return `${column} in [${literals(value).join(", ")}]`;
    case "NOT_IN":
      return `(${column} is null or ${column} !in [${literals(value).join(", ")}])`;
    default:
      throw new Error(`Unsupported detection-event filter operator: ${operator}`);
  }
}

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

const DETECTION_EVENT_COLUMNS: Record<string, string> = {
  id: "detection_event_id",
  type: "fraud_category",
  name: "fraud_policy_name",
  timestamp: "detection_time_millis",
  policyId: "fraud_policy_id",
  policyName: "fraud_policy_name",
  policyDescription: "fraud_policy_description",
  ruleId: "fraud_rule_id",
  apiId: "target",
  apiName: "primary_entity_name",
  endpointType: "target_type",
  entityId: "primary_entity_id",
  entityName: "primary_entity_name",
  entityType: "primary_entity_type",
  securityScore: "fraud_risk_score",
  securityScoreCategory: "fraud_risk_severity",
};

function detectionColumn(key: string): string {
  return DETECTION_EVENT_COLUMNS[key] ?? snakeCase(key);
}

export function buildDetectionEventHql(request: DetectionRequest): HqlQuery {
  const { groupByFields } = request;
  const columns = groupByFields.map(detectionColumn);
  const aliases = columns.map((_, index) => `f${index}`);
  return {
    query: pipeline(
      `find event "traceable:fraud_detection_events"`,
      filterBy([
        `detection_time_ms >= ${request.startMs}`,
        `detection_time_ms < ${request.endMs}`,
        ...request.filterBy.map((filter) => condition(detectionColumn(filter.key), filter)),
      ]),
      `select {${[
        ...columns.map((column, index) => `${column} as ${aliases[index]!}`),
        "count() as count_id",
        `count() over () as ${TOTAL}`,
      ].join(", ")}}`,
      `group_by ${columns.join(", ")}`,
      `order_by count_id desc, ${aliases.join(", ")}`,
      `limit ${request.limit} | offset ${request.offset}`,
    ),
    columns: [...groupByFields, "count_id", TOTAL],
    offset: request.offset,
  };
}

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
  total?: number;
}

/** Read an executeQuery response into keyed rows. */
export function readHqlRows(raw: unknown, columns: string[], offset = 0): HqlRows {
  const { rows: rawRows } = hqlRunExtract(raw) as { rows: unknown[] };
  const rows = rawRows.map((row) => {
    const values = isRecord(row) ? row.values : row;
    const cells = Array.isArray(values) ? values : [];
    return Object.fromEntries(columns.map((key, index) => [key, cell(key, cells[index] ?? null)]));
  });
  if (rows.length === 0 && offset > 0) return { rows };
  const total = Number(rows[0]?.[TOTAL] ?? 0);
  for (const row of rows) delete row[TOTAL];
  return { rows, total };
}
