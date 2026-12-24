/**
 * Documented helper file: exports the `cost_query` resource that `ccm.ts` adds to the `ccm`
 * toolset. The resource is one composed GraphQL document, so it has no ToolsetDefinition of its own.
 */
import type { ResourceDefinition } from "../types.js";
import { costQueryExtract } from "../extractors.js";

const MAX_QUERY_CHARS = 32_768;
const WRITE_ROOT_FIELD = "changeRecommendationState";
const ACCOUNT_VARIABLES = new Set(["accountIdentifier", "accountId", "account_id", "account_identifier"]);

type OperationKind = "query" | "mutation" | "subscription";

interface Operation {
  kind: OperationKind;
  rootFields: string[];
}

/**
 * Fail closed on any document whose root fields cannot be named. CCM exposes
 * changeRecommendationState as a root Query, so the field name — not the alias —
 * is what decides. Fragments at the root can hide that name, so they are rejected.
 */
export function assertSafeCostQuery(source: string): void {
  if (source.length > MAX_QUERY_CHARS) {
    throw new Error(`GraphQL query is ${source.length} characters. Send one shorter query.`);
  }
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  let ops: Operation[];
  try {
    ops = parseOperations(text);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Name the root fields")) throw err;
    throw new Error("Could not read a GraphQL query. Send one query operation.");
  }
  if (ops.length === 0) {
    throw new Error("Could not read a GraphQL query. Send one query operation.");
  }
  for (const op of ops) {
    if (op.rootFields.includes(WRITE_ROOT_FIELD)) {
      throw new Error(
        "changeRecommendationState changes stored data. Use harness_execute on cost_recommendation with action update_state.",
      );
    }
  }
  if (ops.some((op) => op.kind !== "query")) {
    throw new Error("Only a read-only GraphQL query is allowed.");
  }
  if (ops.length !== 1) {
    throw new Error("Send one GraphQL operation per call.");
  }
  const fields = ops[0]!.rootFields;
  if (fields.length === 0) {
    throw new Error("Could not identify the query's root fields. Name them in the selection set.");
  }
  if (fields.some((field) => field.startsWith("__"))) {
    throw new Error("Introspection belongs on harness_schema with resource_type cost_graphql.");
  }
}

function assertCostQueryInput(input: Record<string, unknown>): void {
  const body = readBody(input);
  if (typeof body.query !== "string" || body.query.trim() === "") {
    throw new Error("body.query is required. Discover fields with harness_schema resource_type cost_graphql.");
  }
  if (body.variables !== undefined && !isPlainObject(body.variables)) {
    throw new Error("body.variables must be an object.");
  }
  assertSafeCostQuery(body.query);
}

function buildCostQueryBody(input: Record<string, unknown>): { query: string; variables?: Record<string, unknown> } {
  const body = readBody(input);
  const query = body.query;
  if (typeof query !== "string") {
    throw new Error("body.query is required. Discover fields with harness_schema resource_type cost_graphql.");
  }
  if (!isPlainObject(body.variables)) return { query };
  const variables: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body.variables)) {
    if (ACCOUNT_VARIABLES.has(key)) continue;
    variables[key] = value;
  }
  return Object.keys(variables).length > 0 ? { query, variables } : { query };
}

function readBody(input: Record<string, unknown>): Record<string, unknown> {
  const body = input.body;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function parseOperations(source: string): Operation[] {
  const s = source;
  let i = 0;

  // graphql-java 16.2 ends a comment at CR as well as LF, and CR is whitespace.
  // A field after `#\r` is a real root field, so the comment must stop there too.
  const skipComment = (): void => {
    while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
  };

  const skip = (): void => {
    while (i < s.length) {
      const c = s[i]!;
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === ",") {
        i++;
        continue;
      }
      if (c === "#") {
        skipComment();
        continue;
      }
      return;
    }
  };

  const skipString = (): void => {
    i++;
    while (i < s.length) {
      if (s[i] === "\\") {
        i += 2;
        continue;
      }
      if (s[i] === '"') {
        i++;
        return;
      }
      if (s[i] === "\n") throw new Error("unterminated string");
      i++;
    }
    throw new Error("unterminated string");
  };

  const skipBlockString = (): void => {
    i += 3;
    while (i < s.length) {
      if (s[i] === "\\" && s.startsWith('"""', i + 1)) {
        i += 4;
        continue;
      }
      if (s.startsWith('"""', i)) {
        i += 3;
        return;
      }
      i++;
    }
    throw new Error("unterminated string");
  };

  const skipBalanced = (open: string, close: string): void => {
    if (s[i] !== open) throw new Error("unbalanced");
    let depth = 0;
    while (i < s.length) {
      if (s.startsWith('"""', i)) {
        skipBlockString();
        continue;
      }
      const c = s[i]!;
      if (c === '"') {
        skipString();
        continue;
      }
      if (c === "#") {
        skipComment();
        continue;
      }
      if (c === "'") throw new Error("unexpected quote");
      i++;
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return;
      }
    }
    throw new Error("unbalanced");
  };

  const readName = (): string | undefined => {
    skip();
    const startChar = s[i];
    if (!startChar || !/[_A-Za-z]/.test(startChar)) return undefined;
    const start = i;
    i++;
    while (i < s.length && /[_0-9A-Za-z]/.test(s[i]!)) i++;
    return s.slice(start, i);
  };

  const skipArguments = (): void => {
    skip();
    if (s[i] === "(") skipBalanced("(", ")");
  };

  const skipDirectives = (): void => {
    for (;;) {
      skip();
      if (s[i] !== "@") return;
      i++;
      if (!readName()) throw new Error("directive");
      skipArguments();
    }
  };

  const parseSelection = (collect: boolean): string[] => {
    skip();
    if (s[i] !== "{") throw new Error("selection");
    i++;
    const fields: string[] = [];
    for (;;) {
      skip();
      if (i >= s.length) throw new Error("selection");
      if (s[i] === "}") {
        i++;
        return fields;
      }
      if (s.startsWith("...", i)) {
        if (collect) {
          throw new Error("Name the root fields in the query. Root fragment spreads are not allowed.");
        }
        i += 3;
        const name = readName();
        if (!name) throw new Error("fragment");
        if (name === "on") {
          if (!readName()) throw new Error("fragment");
          skipDirectives();
          parseSelection(false);
        } else {
          skipDirectives();
        }
        continue;
      }
      const first = readName();
      if (!first) throw new Error("field");
      skip();
      let field = first;
      if (s[i] === ":") {
        i++;
        const actual = readName();
        if (!actual) throw new Error("alias");
        field = actual;
      }
      if (collect) fields.push(field);
      skipArguments();
      skipDirectives();
      skip();
      if (s[i] === "{") parseSelection(false);
    }
  };

  const ops: Operation[] = [];
  skip();
  while (i < s.length) {
    if (s[i] === "{") {
      ops.push({ kind: "query", rootFields: parseSelection(true) });
      skip();
      continue;
    }
    const keyword = readName();
    if (!keyword) throw new Error("operation");
    if (keyword === "fragment") {
      if (!readName()) throw new Error("fragment");
      if (readName() !== "on") throw new Error("fragment");
      if (!readName()) throw new Error("fragment");
      skipDirectives();
      parseSelection(false);
      skip();
      continue;
    }
    if (keyword === "query" || keyword === "mutation" || keyword === "subscription") {
      skip();
      if (s[i] !== "(" && s[i] !== "@" && s[i] !== "{") {
        if (!readName()) throw new Error("operation name");
      }
      skipArguments();
      skipDirectives();
      ops.push({ kind: keyword, rootFields: parseSelection(true) });
      skip();
      continue;
    }
    throw new Error("operation");
  }
  return ops;
}

export const costQueryResource: ResourceDefinition = {
  resourceType: "cost_query",
  displayName: "Cost Query",
  description:
    "Run one read-only CCM GraphQL query when cost_breakdown, cost_timeseries, or cost_summary cannot express it. " +
    "Discover fields with harness_schema resource_type cost_graphql. Savings plans, anomalies, cost categories, " +
    "and AI budgets stay on their own resources.",
  toolset: "ccm",
  scope: "account",
  identifierFields: [],
  searchAliases: ["ccm graphql"],
  executeHint:
    "Discover fields with harness_schema(resource_type='cost_graphql'), then " +
    "harness_execute(resource_type='cost_query', action='run', body={query, variables}). " +
    "Prefer cost_breakdown, cost_timeseries, and cost_summary for ordinary cost questions.",
  relatedResources: [
    {
      resourceType: "cost_breakdown",
      relationship: "prefer-for-grouped-totals",
      description: "Grouped cost totals. Use this before composing a GraphQL query.",
    },
    {
      resourceType: "cost_timeseries",
      relationship: "prefer-for-trend",
      description: "Cost over time. Use this before composing a GraphQL query.",
    },
    {
      resourceType: "cost_summary",
      relationship: "prefer-for-total",
      description: "A single cost total. Use this before composing a GraphQL query.",
    },
  ],
  operations: {},
  executeActions: {
    run: {
      method: "POST",
      path: "/ccm/api/graphql",
      operationPolicy: { risk: "read", retryPolicy: "safe" },
      validateInput: assertCostQueryInput,
      validateInputBody: true,
      skipScopeBodyInjection: true,
      skipDeepLink: true,
      bodyBuilder: buildCostQueryBody,
      responseExtractor: costQueryExtract,
      actionDescription:
        "Run one read-only query. body.query is the document; body.variables is optional. " +
        "The account is the client account. Introspection and changeRecommendationState are rejected.",
      description: "Run one read-only CCM GraphQL query",
      bodySchema: {
        description: "One GraphQL query document and its variables",
        fields: [
          {
            name: "query",
            type: "string",
            required: true,
            description: "One read-only GraphQL query. Discover fields with harness_schema resource_type cost_graphql.",
          },
          {
            name: "variables",
            type: "object",
            required: false,
            description: "GraphQL variables. Do not send an account id; the client account is used.",
          },
        ],
      },
    },
  },
};
