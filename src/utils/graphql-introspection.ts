/**
 * GraphQL schema discovery over standard introspection.
 *
 * The CCM GraphQL endpoint is code-first and serves introspection, so the schema reaches the agent as JSON — no SDL
 * parser and no extra dependency. This module holds the introspection query, a normaliser into a small model, and
 * bounded "views" (list queries / one query / one type) so the whole schema is never dumped into the context window.
 */

/**
 * Trimmed introspection query: names, descriptions, types, defaults and union/interface members only. TypeRef depth 4
 * covers `[X!]!`. Fields counted toward the backend complexity limit stay far below it (~125).
 */
export const INTROSPECTION_QUERY = `query CcmSchemaIntrospection {
  __schema {
    queryType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: true) {
        name
        description
        isDeprecated
        args { name description defaultValue type { ...TypeRef } }
        type { ...TypeRef }
      }
      inputFields { name description defaultValue type { ...TypeRef } }
      enumValues(includeDeprecated: true) { name description }
      possibleTypes { name }
    }
  }
}
fragment TypeRef on __Type {
  kind
  name
  ofType { kind name ofType { kind name ofType { kind name } } }
}`;

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

export interface SchemaArg {
  name: string;
  description?: string;
  type: string;
  required: boolean;
  defaultValue?: string;
}

export interface SchemaField {
  name: string;
  description?: string;
  type: string;
  args: SchemaArg[];
  deprecated?: boolean;
  /** Input fields only: a non-null type without a default must be supplied. */
  required?: boolean;
  /** Input fields only: the schema default, which is why a `T!` field can still be omitted. */
  defaultValue?: string;
}

export interface SchemaEnumValue {
  name: string;
  description?: string;
}

export type SchemaTypeKind = "OBJECT" | "INPUT_OBJECT" | "ENUM" | "SCALAR" | "INTERFACE" | "UNION";

export interface SchemaType {
  kind: SchemaTypeKind;
  name: string;
  description?: string;
  fields: SchemaField[];
  enumValues: SchemaEnumValue[];
  /** Concrete members of a union or implementers of an interface. */
  possibleTypes: string[];
}

export interface SchemaModel {
  queryType: string;
  types: Map<string, SchemaType>;
}

interface RawTypeRef {
  kind?: string;
  name?: string | null;
  ofType?: RawTypeRef | null;
}

interface RawInputValue {
  name: string;
  description?: string | null;
  defaultValue?: string | null;
  type: RawTypeRef;
}

interface RawField {
  name: string;
  description?: string | null;
  isDeprecated?: boolean;
  args?: RawInputValue[] | null;
  type: RawTypeRef;
}

interface RawType {
  kind: string;
  name: string;
  description?: string | null;
  fields?: RawField[] | null;
  inputFields?: RawInputValue[] | null;
  enumValues?: Array<{ name: string; description?: string | null }> | null;
  possibleTypes?: Array<{ name?: string | null }> | null;
}

export class IntrospectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntrospectionError";
  }
}

/** Render a TypeRef as SDL-style text, e.g. `[QLCEViewFilterWrapperInput]!`. */
export function typeRefToString(ref: RawTypeRef | null | undefined): string {
  if (!ref) return "Unknown";
  if (ref.kind === "NON_NULL") return `${typeRefToString(ref.ofType)}!`;
  if (ref.kind === "LIST") return `[${typeRefToString(ref.ofType)}]`;
  return ref.name ?? "Unknown";
}

function toArg(v: RawInputValue): SchemaArg {
  const type = typeRefToString(v.type);
  return {
    name: v.name,
    type,
    required: type.endsWith("!") && (v.defaultValue === null || v.defaultValue === undefined),
    ...(v.description ? { description: v.description } : {}),
    ...(v.defaultValue !== null && v.defaultValue !== undefined ? { defaultValue: v.defaultValue } : {}),
  };
}

/** Normalise a raw introspection response (`{ data: { __schema } }` or the bare `__schema`). */
export function parseIntrospection(raw: unknown): SchemaModel {
  const root = raw as { data?: { __schema?: unknown }; errors?: Array<{ message?: string }>; __schema?: unknown };
  // Any error fails the load, even with `data` present: a partial result (e.g. one failed `fields` selection) would
  // otherwise be cached as a complete schema with silently empty types.
  if (root?.errors?.length) {
    throw new IntrospectionError(`GraphQL introspection failed: ${root.errors.map((e) => e.message).join("; ")}`);
  }
  const schema = (root?.data?.__schema ?? root?.__schema) as
    | { queryType?: { name?: string }; types?: RawType[] }
    | undefined;
  if (!schema || !Array.isArray(schema.types)) {
    throw new IntrospectionError("Response did not contain a GraphQL __schema");
  }

  const types = new Map<string, SchemaType>();
  for (const t of schema.types) {
    if (!t?.name || t.name.startsWith("__")) continue;
    const fields: SchemaField[] = [];
    for (const f of t.fields ?? []) {
      fields.push({
        name: f.name,
        type: typeRefToString(f.type),
        args: (f.args ?? []).map(toArg),
        ...(f.description ? { description: f.description } : {}),
        ...(f.isDeprecated ? { deprecated: true } : {}),
      });
    }
    for (const f of t.inputFields ?? []) {
      const a = toArg(f);
      fields.push({
        name: a.name,
        type: a.type,
        args: [],
        required: a.required,
        ...(a.description ? { description: a.description } : {}),
        ...(a.defaultValue !== undefined ? { defaultValue: a.defaultValue } : {}),
      });
    }
    types.set(t.name, {
      kind: t.kind as SchemaTypeKind,
      name: t.name,
      fields,
      enumValues: (t.enumValues ?? []).map((e) => ({
        name: e.name,
        ...(e.description ? { description: e.description } : {}),
      })),
      possibleTypes: (t.possibleTypes ?? []).flatMap((p) => (p?.name ? [p.name] : [])),
      ...(t.description ? { description: t.description } : {}),
    });
  }
  return { queryType: schema.queryType?.name ?? "Query", types };
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** Maximum items returned in one view before it is truncated with a pointer to narrow the request. */
export const MAX_VIEW_ITEMS = 60;
/** Descriptions longer than this are cut (ends with "…") so one verbose field cannot dominate a response. */
export const MAX_DESCRIPTION_CHARS = 800;

function clip(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.length > MAX_DESCRIPTION_CHARS ? `${text.slice(0, MAX_DESCRIPTION_CHARS)}…` : text;
}

function firstSentence(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const line = text.split("\n")[0]!.trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(line);
  const sentence = m ? m[1]! : line;
  return sentence.length > 200 ? `${sentence.slice(0, 200)}…` : sentence;
}

/** Strip `[`, `]`, `!` to get the named type. */
export function namedType(typeText: string): string {
  return typeText.replace(/[[\]!]/g, "");
}

/**
 * Things agents ask about that are NOT in CCM GraphQL; point at the resource that does serve them. Keys are matched
 * as lowercase substrings of the lookup name.
 */
export const REDIRECTS: ReadonlyArray<{ match: RegExp; resource: string; note: string }> = [
  { match: /commitment|savings.?plan|reserved|coverage|utili[sz]ation/i, resource: "cost_commitment", note: "Commitment coverage, utilization and savings are not in CCM GraphQL." },
  { match: /anomal/i, resource: "cost_anomaly", note: "Cost anomalies are served over REST, not GraphQL." },
  { match: /category|bucket|business.?context/i, resource: "cost_category", note: "Cost categories are served over REST, not GraphQL." },
  { match: /ai.?budget|llm|lightwing/i, resource: "ai_budget", note: "AI/LLM spend budgets are not in CCM GraphQL." },
];

function redirectFor(name: string): { resource: string; note: string } | undefined {
  const hit = REDIRECTS.find((r) => r.match.test(name));
  return hit ? { resource: hit.resource, note: hit.note } : undefined;
}

/**
 * Cap on names echoed back for entries cut by {@link MAX_VIEW_ITEMS}. Names are cheap; every one still resolves on its
 * own (`path=<query>` or `path=<Type>.<member>`), so nothing the cap hides is unreachable.
 */
export const MAX_OMITTED_NAMES = 300;

function omitted(names: string[]): { names: string[]; unlisted?: number } {
  return {
    names: names.slice(0, MAX_OMITTED_NAMES),
    ...(names.length > MAX_OMITTED_NAMES ? { unlisted: names.length - MAX_OMITTED_NAMES } : {}),
  };
}

export interface ListView {
  total: number;
  queries: Array<{ name: string; description?: string; args: string[]; returns: string }>;
  truncated?: boolean;
  /** Names of the queries cut by the cap; each resolves with `path=<name>`. */
  more_queries?: string[];
  /** Queries beyond `more_queries`, only when the schema is far larger than expected. */
  more_queries_unlisted?: number;
  /** Topics that are not in CCM GraphQL, with the resource that serves them. */
  not_in_graphql: Array<{ resource: string; note: string }>;
  hint: string;
}

/** Root queries as a compact list: name, first sentence, argument names (`!` = required), return type. */
export function listQueries(model: SchemaModel): ListView {
  const all = model.types.get(model.queryType)?.fields ?? [];
  const shown = all.slice(0, MAX_VIEW_ITEMS);
  const view: ListView = {
    total: all.length,
    queries: shown.map((f) => ({
      name: f.name,
      ...(firstSentence(f.description) ? { description: firstSentence(f.description) } : {}),
      args: f.args.map((a) => (a.required ? `${a.name}!` : a.name)),
      returns: f.type,
    })),
    not_in_graphql: REDIRECTS.map((r) => ({ resource: r.resource, note: r.note })),
    hint: 'Pass path=<query name> for typed arguments and return fields, then path=<type name> to expand an argument or return type. Args marked ! are required. Queries whose description starts with "WRITE:" change data.',
  };
  if (all.length > shown.length) {
    const rest = omitted(all.slice(shown.length).map((f) => f.name));
    view.truncated = true;
    view.more_queries = rest.names;
    if (rest.unlisted) view.more_queries_unlisted = rest.unlisted;
    view.hint +=
      " more_queries names the queries not shown; pass path=<name> for any of them." +
      (view.more_queries_unlisted ? " For the rest, filter by name prefix with path=<prefix>*." : "");
  }
  return view;
}

export interface ArgView {
  name: string;
  type: string;
  required: boolean;
  defaultValue?: string;
}

export interface FieldView {
  name: string;
  type: string;
  description?: string;
  /** Input fields only: must be supplied (non-null with no default). */
  required?: boolean;
  defaultValue?: string;
  /** Output fields only: arguments the field takes. A required one must be passed when selecting the field. */
  args?: ArgView[];
  deprecated?: boolean;
}

export interface TypeView {
  kind: "query" | "type" | "field" | "matches";
  name: string;
  typeKind?: SchemaTypeKind;
  description?: string;
  returns?: string;
  args?: SchemaArg[];
  fields?: FieldView[];
  values?: SchemaEnumValue[];
  /** Union members or interface implementers; select them with inline fragments (`... on Member { }`). */
  possibleTypes?: string[];
  truncated?: boolean;
  /** Names cut by the cap; each resolves with `path=<Type>.<name>`. */
  omitted_fields?: string[];
  omitted_values?: string[];
  /** Entries beyond the omitted lists, only for very large types. */
  omitted_unlisted?: number;
  deprecated?: boolean;
  required?: boolean;
  defaultValue?: string;
  /** `matches` only: how many members matched the pattern before the cap. */
  matched?: number;
  hint?: string;
  next: string[];
}

function argView(a: SchemaArg): ArgView {
  return {
    name: a.name,
    type: a.type,
    required: a.required,
    ...(a.defaultValue !== undefined ? { defaultValue: a.defaultValue } : {}),
  };
}

function fieldView(f: SchemaField, isInput: boolean): FieldView {
  return {
    name: f.name,
    type: f.type,
    ...(clip(f.description) ? { description: clip(f.description) } : {}),
    ...(isInput && f.required ? { required: true } : {}),
    ...(f.defaultValue !== undefined ? { defaultValue: f.defaultValue } : {}),
    ...(f.args.length ? { args: f.args.map(argView) } : {}),
    ...(f.deprecated ? { deprecated: true } : {}),
  };
}

/** Type names worth expanding next: those of the given fields, their arguments, and any extra type texts. */
function nextTypes(model: SchemaModel, fields: SchemaField[], extra: string[] = []): string[] {
  const out = new Set<string>();
  const texts = [...extra, ...fields.flatMap((f) => [f.type, ...f.args.map((a) => a.type)])];
  for (const t of texts) {
    const n = namedType(t);
    const def = model.types.get(n);
    if (def && def.kind !== "SCALAR") out.add(n);
  }
  return [...out];
}

function fieldList(
  fields: SchemaField[],
  isInput: boolean,
): { shown: SchemaField[]; view: Pick<TypeView, "fields" | "truncated" | "omitted_fields" | "omitted_unlisted"> } {
  const shown = fields.slice(0, MAX_VIEW_ITEMS);
  const view: Pick<TypeView, "fields" | "truncated" | "omitted_fields" | "omitted_unlisted"> = {};
  if (shown.length) view.fields = shown.map((f) => fieldView(f, isInput));
  if (fields.length > shown.length) {
    const rest = omitted(fields.slice(shown.length).map((f) => f.name));
    view.truncated = true;
    view.omitted_fields = rest.names;
    if (rest.unlisted) view.omitted_unlisted = rest.unlisted;
  }
  return { shown, view };
}

/** One member of a type: `Type.field` (output or input field) or `Enum.VALUE`. */
function getMember(model: SchemaModel, type: SchemaType, member: string): TypeView | undefined {
  const field = type.fields.find((f) => f.name === member);
  if (field) {
    const isInput = type.kind === "INPUT_OBJECT";
    return {
      kind: "field",
      name: `${type.name}.${field.name}`,
      typeKind: type.kind,
      returns: field.type,
      ...(clip(field.description) ? { description: clip(field.description) } : {}),
      ...(field.args.length
        ? { args: field.args.map((a) => ({ ...a, ...(clip(a.description) ? { description: clip(a.description) } : {}) })) }
        : {}),
      ...(isInput && field.required ? { required: true } : {}),
      ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
      ...(field.deprecated ? { deprecated: true } : {}),
      next: nextTypes(model, [field]),
    };
  }
  const value = type.enumValues.find((v) => v.name === member);
  if (value) {
    return {
      kind: "field",
      name: `${type.name}.${value.name}`,
      typeKind: type.kind,
      ...(clip(value.description) ? { description: clip(value.description) } : {}),
      next: [],
    };
  }
  return undefined;
}

/** Hint appended whenever a view could not name every omitted entry. */
const FILTER_HINT =
  "Filter by name with path=<Type>.<prefix>* (or path=<prefix>* for root queries); *<text>* matches anywhere. A longer prefix always narrows the result.";

/**
 * `<Type>.<pattern>` (members of a type, including the root query type) or `<pattern>` (root queries), where the
 * pattern ends and/or starts with `*`. Prefix match by default, substring when it also starts with `*`; case-insensitive.
 * Makes every entry reachable even when a type is too large to list, without a new tool parameter.
 */
function filterMembers(model: SchemaModel, name: string): TypeView | { error: string; hint: string } | undefined {
  if (!name.endsWith("*")) return undefined;
  const dot = name.indexOf(".");
  const ownerName = dot > 0 ? name.slice(0, dot) : model.queryType;
  const rawPattern = dot > 0 ? name.slice(dot + 1) : name;
  const contains = rawPattern.startsWith("*");
  const needle = rawPattern.replace(/^\*/, "").replace(/\*$/, "").toLowerCase();
  if (!needle) {
    return { error: `Empty filter "${name}".`, hint: FILTER_HINT };
  }
  const owner = model.types.get(ownerName);
  if (!owner) return undefined;
  const hit = (n: string) => (contains ? n.toLowerCase().includes(needle) : n.toLowerCase().startsWith(needle));

  const isInput = owner.kind === "INPUT_OBJECT";
  const fields = owner.fields.filter((f) => hit(f.name));
  const values = owner.enumValues.filter((v) => hit(v.name));
  const total = fields.length + values.length;
  if (total === 0) {
    return {
      error: `No member of "${owner.name}" matches "${rawPattern}".`,
      hint: `Pass path=${owner.name} to list its members.`,
    };
  }
  const { shown, view: list } = fieldList(fields, isInput);
  const shownValues = values.slice(0, MAX_VIEW_ITEMS).map((v) => ({
    name: v.name,
    ...(clip(v.description) ? { description: clip(v.description) } : {}),
  }));
  const view: TypeView = {
    kind: "matches",
    name: `${owner.name}.${rawPattern}`,
    typeKind: owner.kind,
    matched: total,
    ...list,
    ...(shownValues.length ? { values: shownValues } : {}),
    next: nextTypes(model, shown),
  };
  if (values.length > shownValues.length) {
    const rest = omitted(values.slice(shownValues.length).map((v) => v.name));
    view.truncated = true;
    view.omitted_values = rest.names;
    if (rest.unlisted) view.omitted_unlisted = (view.omitted_unlisted ?? 0) + rest.unlisted;
  }
  if (view.truncated) view.hint = "Narrow the pattern with a longer prefix to reach the omitted entries.";
  return view;
}

/**
 * Resolve a lookup name to a root query (preferred), a named type, or a `Type.member`, returning a bounded view.
 * Returns an object with `error` and a redirect/hint when nothing matches.
 */
export function getSchemaItem(model: SchemaModel, name: string): TypeView | { error: string; hint: string } {
  const filtered = filterMembers(model, name);
  if (filtered) return filtered;

  const root = model.types.get(model.queryType);
  const query = root?.fields.find((f) => f.name === name);
  if (query) {
    const returnType = model.types.get(namedType(query.type));
    const { shown, view: list } = fieldList(returnType?.fields ?? [], false);
    const possible = returnType?.possibleTypes ?? [];
    const view: TypeView = {
      kind: "query",
      name: query.name,
      returns: query.type,
      args: query.args.map((a) => ({ ...a, ...(clip(a.description) ? { description: clip(a.description) } : {}) })),
      ...list,
      ...(possible.length ? { possibleTypes: possible } : {}),
      ...(clip(query.description) ? { description: clip(query.description) } : {}),
      next: [
        ...new Set([
          ...nextTypes(model, shown, query.args.map((a) => a.type)),
          ...possible.filter((p) => model.types.has(p)),
        ]),
      ],
    };
    if (view.omitted_unlisted) view.hint = FILTER_HINT;
    return view;
  }

  const type = model.types.get(name);
  if (type) {
    const isInput = type.kind === "INPUT_OBJECT";
    const { shown, view: list } = fieldList(type.fields, isInput);
    const allValues = type.enumValues;
    const values = allValues.slice(0, MAX_VIEW_ITEMS).map((v) => ({
      name: v.name,
      ...(clip(v.description) ? { description: clip(v.description) } : {}),
    }));
    const view: TypeView = {
      kind: "type",
      name: type.name,
      typeKind: type.kind,
      ...(clip(type.description) ? { description: clip(type.description) } : {}),
      ...list,
      ...(values.length ? { values } : {}),
      ...(type.possibleTypes.length ? { possibleTypes: type.possibleTypes } : {}),
      next: [
        ...new Set([...nextTypes(model, shown), ...type.possibleTypes.filter((p) => model.types.has(p))]),
      ],
    };
    if (allValues.length > values.length) {
      const rest = omitted(allValues.slice(values.length).map((v) => v.name));
      view.truncated = true;
      view.omitted_values = rest.names;
      if (rest.unlisted) view.omitted_unlisted = (view.omitted_unlisted ?? 0) + rest.unlisted;
    }
    if (view.omitted_unlisted) view.hint = FILTER_HINT;
    return view;
  }

  const dot = name.indexOf(".");
  if (dot > 0) {
    const owner = model.types.get(name.slice(0, dot));
    if (owner) {
      const member = getMember(model, owner, name.slice(dot + 1));
      if (member) return member;
      return {
        error: `Type "${owner.name}" has no field or value "${name.slice(dot + 1)}".`,
        hint: `Pass path=${owner.name} to list its members.`,
      };
    }
  }

  const redirect = redirectFor(name);
  return {
    error: `No GraphQL query or type named "${name}".`,
    hint: redirect
      ? `${redirect.note} Use resource_type=${redirect.resource} instead.`
      : 'Call harness_schema with resource_type="cost_graphql" and no path to list the available queries.',
  };
}
