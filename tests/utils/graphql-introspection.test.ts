import { describe, it, expect } from "vitest";
import {
  INTROSPECTION_QUERY,
  IntrospectionError,
  MAX_DESCRIPTION_CHARS,
  MAX_OMITTED_NAMES,
  MAX_VIEW_ITEMS,
  getSchemaItem,
  listQueries,
  parseIntrospection,
  typeRefToString,
  type TypeView,
} from "../../src/utils/graphql-introspection.js";

const named = (name: string) => ({ kind: "OBJECT", name });
const scalar = (name: string) => ({ kind: "SCALAR", name });
const nonNull = (t: unknown) => ({ kind: "NON_NULL", name: null, ofType: t });
const list = (t: unknown) => ({ kind: "LIST", name: null, ofType: t });
const input = (n: string) => ({ kind: "INPUT_OBJECT", name: n });

function fixture(extra: unknown[] = [], queryFields?: unknown[]) {
  return {
    data: {
      __schema: {
        queryType: { name: "Query" },
        types: [
          {
            kind: "OBJECT",
            name: "Query",
            fields: queryFields ?? [
              {
                name: "perspectiveGrid",
                description: "Cost grid for a perspective. Use groupBy to pivot.\nSecond line.",
                args: [
                  { name: "filters", description: "Filters.", type: list(input("QLCEViewFilterWrapperInput")) },
                  { name: "groupBy", type: list(input("QLCEViewGroupByInput")) },
                  { name: "limit", type: nonNull(scalar("Int")) },
                  { name: "offset", defaultValue: "0", type: nonNull(scalar("Int")) },
                ],
                type: nonNull(named("PerspectiveData")),
              },
              {
                name: "changeRecommendationState",
                description: "Writes.",
                args: [],
                type: scalar("Boolean"),
              },
            ],
          },
          {
            kind: "OBJECT",
            name: "PerspectiveData",
            fields: [
              { name: "data", args: [], type: list(named("GridRow")) },
              { name: "total", args: [], isDeprecated: true, type: scalar("Int") },
            ],
          },
          { kind: "INPUT_OBJECT", name: "QLCEViewFilterWrapperInput", inputFields: [{ name: "idFilter", type: scalar("String") }] },
          { kind: "OBJECT", name: "GridRow", fields: [{ name: "id", args: [], type: scalar("String") }] },
          {
            kind: "INPUT_OBJECT",
            name: "QLCEViewGroupByInput",
            description: "Group by.",
            inputFields: [
              { name: "fieldId", type: nonNull(scalar("String")) },
              { name: "identifier", description: "Which source.", type: nonNull({ kind: "ENUM", name: "Source" }) },
              { name: "label", type: scalar("String") },
            ],
          },
          {
            kind: "ENUM",
            name: "Source",
            enumValues: [{ name: "AWS", description: "Amazon." }, { name: "GCP" }],
          },
          { kind: "OBJECT", name: "__Schema", fields: [] },
          ...extra,
        ],
      },
    },
  };
}

describe("INTROSPECTION_QUERY", () => {
  it("is a read-only query that stays small", () => {
    expect(INTROSPECTION_QUERY.trimStart().startsWith("query")).toBe(true);
    expect(INTROSPECTION_QUERY).not.toMatch(/mutation|subscription/);
    // Backend complexity cap is 1000; every field counts once. Keep a wide margin.
    const fieldish = INTROSPECTION_QUERY.match(/\b[a-zA-Z_]+\b(?=\s*[{(\n}])/g) ?? [];
    expect(fieldish.length).toBeLessThan(200);
  });
});

describe("typeRefToString", () => {
  it("renders lists and non-null wrappers", () => {
    expect(typeRefToString(nonNull(list(nonNull(scalar("Int")))))).toBe("[Int!]!");
    expect(typeRefToString(list(input("X")))).toBe("[X]");
    expect(typeRefToString(undefined)).toBe("Unknown");
  });
});

describe("parseIntrospection", () => {
  it("normalises types, skips introspection types, and marks required args", () => {
    const model = parseIntrospection(fixture());
    expect(model.queryType).toBe("Query");
    expect(model.types.has("__Schema")).toBe(false);
    const grid = model.types.get("Query")!.fields[0]!;
    const byName = Object.fromEntries(grid.args.map((a) => [a.name, a]));
    expect(byName.limit!.required).toBe(true);
    expect(byName.offset!.required).toBe(false); // has a default
    expect(byName.offset!.defaultValue).toBe("0");
    expect(byName.filters!.required).toBe(false);
    expect(grid.type).toBe("PerspectiveData!");
  });

  it("rejects a partial response: errors alongside data are not a complete schema", () => {
    const partial = { ...fixture(), errors: [{ message: "Cannot resolve fields on QLCEView" }] };
    expect(() => parseIntrospection(partial)).toThrow(IntrospectionError);
    expect(() => parseIntrospection(partial)).toThrow(/Cannot resolve fields/);
  });

  it("keeps input-field defaults and only marks non-null fields without one as required", () => {
    const m = parseIntrospection(
      fixture([
        {
          kind: "INPUT_OBJECT",
          name: "PageInput",
          inputFields: [
            { name: "limit", defaultValue: "25", type: nonNull(scalar("Int")) },
            { name: "cursor", type: nonNull(scalar("String")) },
            { name: "tag", type: scalar("String") },
          ],
        },
      ]),
    );
    const byName = Object.fromEntries(m.types.get("PageInput")!.fields.map((f) => [f.name, f]));
    expect(byName.limit).toMatchObject({ required: false, defaultValue: "25" });
    expect(byName.cursor).toMatchObject({ required: true });
    expect(byName.tag).toMatchObject({ required: false });
  });

  it("records the members of unions and interfaces", () => {
    const m = parseIntrospection(
      fixture([{ kind: "UNION", name: "Result", possibleTypes: [{ name: "GridRow" }, { name: "PerspectiveData" }] }]),
    );
    expect(m.types.get("Result")!.possibleTypes).toEqual(["GridRow", "PerspectiveData"]);
    expect(m.types.get("GridRow")!.possibleTypes).toEqual([]);
  });

  it("accepts the bare __schema object", () => {
    const model = parseIntrospection({ __schema: fixture().data.__schema });
    expect(model.types.has("Query")).toBe(true);
  });

  it("throws a readable error for GraphQL errors and bad shapes", () => {
    expect(() => parseIntrospection({ errors: [{ message: "denied" }] })).toThrow(IntrospectionError);
    expect(() => parseIntrospection({ errors: [{ message: "denied" }] })).toThrow(/denied/);
    expect(() => parseIntrospection({ data: {} })).toThrow(/__schema/);
    expect(() => parseIntrospection(null)).toThrow(IntrospectionError);
  });
});

describe("listQueries", () => {
  const model = parseIntrospection(fixture());

  it("lists queries with first-sentence descriptions and required markers", () => {
    const view = listQueries(model);
    expect(view.total).toBe(2);
    const grid = view.queries.find((q) => q.name === "perspectiveGrid")!;
    expect(grid.description).toBe("Cost grid for a perspective.");
    expect(grid.args).toEqual(["filters", "groupBy", "limit!", "offset"]);
    expect(grid.returns).toBe("PerspectiveData!");
  });

  it("lists what is not in GraphQL with the resource that serves it", () => {
    const view = listQueries(model);
    expect(view.not_in_graphql.map((r) => r.resource)).toEqual(
      expect.arrayContaining(["cost_commitment", "cost_anomaly", "cost_category", "ai_budget"]),
    );
    expect(view.hint).toContain("WRITE:");
  });

  it("truncates beyond the cap and says so", () => {
    const many = Array.from({ length: MAX_VIEW_ITEMS + 5 }, (_, i) => ({
      name: `q${i}`,
      args: [],
      type: scalar("Int"),
    }));
    const view = listQueries(parseIntrospection(fixture([], many)));
    expect(view.queries).toHaveLength(MAX_VIEW_ITEMS);
    expect(view.total).toBe(MAX_VIEW_ITEMS + 5);
    expect(view.truncated).toBe(true);
  });
});

describe("getSchemaItem", () => {
  const model = parseIntrospection(fixture());

  it("describes a root query with args, return fields, and what to expand next", () => {
    const view = getSchemaItem(model, "perspectiveGrid") as TypeView;
    expect(view.kind).toBe("query");
    expect(view.args!.map((a) => a.name)).toEqual(["filters", "groupBy", "limit", "offset"]);
    expect(view.fields!.map((f) => f.name)).toEqual(["data", "total"]);
    expect(view.fields![1]!.deprecated).toBe(true);
    expect(view.next).toEqual(expect.arrayContaining(["QLCEViewFilterWrapperInput", "QLCEViewGroupByInput", "GridRow"]));
    expect(view.next).not.toContain("Int");
  });

  it("describes an input type with required flags", () => {
    const view = getSchemaItem(model, "QLCEViewGroupByInput") as TypeView;
    expect(view.typeKind).toBe("INPUT_OBJECT");
    const req = Object.fromEntries(view.fields!.map((f) => [f.name, f.required ?? false]));
    expect(req).toEqual({ fieldId: true, identifier: true, label: false });
    expect(view.next).toEqual(["Source"]);
  });

  it("lists enum values with descriptions", () => {
    const view = getSchemaItem(model, "Source") as TypeView;
    expect(view.values).toEqual([{ name: "AWS", description: "Amazon." }, { name: "GCP" }]);
  });

  it("clips very long descriptions", () => {
    const long = "x".repeat(MAX_DESCRIPTION_CHARS + 50);
    const m = parseIntrospection(fixture([{ kind: "ENUM", name: "Big", description: long, enumValues: [] }]));
    const view = getSchemaItem(m, "Big") as TypeView;
    expect(view.description!.length).toBe(MAX_DESCRIPTION_CHARS + 1);
    expect(view.description!.endsWith("…")).toBe(true);
  });

  it("reports truncation for types with many fields", () => {
    const fields = Array.from({ length: MAX_VIEW_ITEMS + 3 }, (_, i) => ({ name: `f${i}`, args: [], type: scalar("Int") }));
    const m = parseIntrospection(fixture([{ kind: "OBJECT", name: "Wide", fields }]));
    const view = getSchemaItem(m, "Wide") as TypeView;
    expect(view.fields).toHaveLength(MAX_VIEW_ITEMS);
    expect(view.truncated).toBe(true);
  });

  it("returns an error with a redirect for things not in GraphQL", () => {
    const miss = getSchemaItem(model, "commitmentCoverage") as { error: string; hint: string };
    expect(miss.error).toContain("commitmentCoverage");
    expect(miss.hint).toContain("cost_commitment");
    const plain = getSchemaItem(model, "nope") as { error: string; hint: string };
    expect(plain.hint).toContain("harness_schema");
    expect(plain.hint).toContain("cost_graphql");
  });
});

describe("introspection query", () => {
  it("asks for union and interface members", () => {
    expect(INTROSPECTION_QUERY).toContain("possibleTypes { name }");
  });
});

describe("input fields with defaults", () => {
  const m = parseIntrospection(
    fixture([
      {
        kind: "INPUT_OBJECT",
        name: "PageInput",
        inputFields: [
          { name: "limit", defaultValue: "25", type: nonNull(scalar("Int")) },
          { name: "cursor", type: nonNull(scalar("String")) },
        ],
      },
    ]),
  );

  it("does not tell agents to supply a defaulted non-null field, and shows the default", () => {
    const view = getSchemaItem(m, "PageInput") as TypeView;
    const byName = Object.fromEntries(view.fields!.map((f) => [f.name, f]));
    expect(byName.limit).toEqual({ name: "limit", type: "Int!", defaultValue: "25" });
    expect(byName.cursor).toEqual({ name: "cursor", type: "String!", required: true });
  });
});

describe("arguments on nested fields", () => {
  const rowTypes = [
    {
      kind: "OBJECT",
      name: "Row",
      fields: [
        {
          name: "cost",
          args: [
            { name: "currency", type: nonNull(scalar("String")) },
            { name: "precision", defaultValue: "2", type: nonNull(scalar("Int")) },
            { name: "filter", type: input("RowFilter") },
          ],
          type: scalar("Float"),
        },
        { name: "id", args: [], type: scalar("String") },
      ],
    },
    { kind: "INPUT_OBJECT", name: "RowFilter", inputFields: [{ name: "q", type: scalar("String") }] },
  ];
  const m = parseIntrospection(fixture(rowTypes, [{ name: "rows", args: [], type: list(named("Row")) }]));

  it("keeps them on a type's fields, with required flags and defaults", () => {
    const view = getSchemaItem(m, "Row") as TypeView;
    const cost = view.fields!.find((f) => f.name === "cost")!;
    expect(cost.args).toEqual([
      { name: "currency", type: "String!", required: true },
      { name: "precision", type: "Int!", required: false, defaultValue: "2" },
      { name: "filter", type: "RowFilter", required: false },
    ]);
    expect(view.fields!.find((f) => f.name === "id")!.args).toBeUndefined();
    expect(view.next).toEqual(["RowFilter"]);
  });

  it("keeps them on the return fields of a query, and offers their input types next", () => {
    const view = getSchemaItem(m, "rows") as TypeView;
    expect(view.fields!.find((f) => f.name === "cost")!.args!.map((a) => a.name)).toEqual([
      "currency",
      "precision",
      "filter",
    ]);
    expect(view.next).toContain("RowFilter");
  });
});

describe("unions and interfaces", () => {
  const m = parseIntrospection(
    fixture(
      [
        { kind: "UNION", name: "Result", possibleTypes: [{ name: "GridRow" }, { name: "PerspectiveData" }] },
        { kind: "INTERFACE", name: "Node", fields: [{ name: "id", args: [], type: scalar("ID") }], possibleTypes: [{ name: "GridRow" }] },
      ],
      [{ name: "search", args: [], type: list({ kind: "UNION", name: "Result" }) }],
    ),
  );

  it("lists the members of a union so inline fragments can be built", () => {
    const view = getSchemaItem(m, "Result") as TypeView;
    expect(view.typeKind).toBe("UNION");
    expect(view.possibleTypes).toEqual(["GridRow", "PerspectiveData"]);
    expect(view.next).toEqual(["GridRow", "PerspectiveData"]);
  });

  it("shows the implementers of an interface next to its fields", () => {
    const view = getSchemaItem(m, "Node") as TypeView;
    expect(view.fields!.map((f) => f.name)).toEqual(["id"]);
    expect(view.possibleTypes).toEqual(["GridRow"]);
  });

  it("shows the members when a query returns a union", () => {
    const view = getSchemaItem(m, "search") as TypeView;
    expect(view.possibleTypes).toEqual(["GridRow", "PerspectiveData"]);
    expect(view.next).toEqual(expect.arrayContaining(["GridRow", "PerspectiveData"]));
  });
});

describe("capped entries stay reachable", () => {
  const names = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

  it("names the queries cut by the cap, and each resolves by name", () => {
    const many = names(MAX_VIEW_ITEMS + 5, "q").map((name) => ({ name, args: [], type: scalar("Int") }));
    const m = parseIntrospection(fixture([], many));
    const view = listQueries(m);
    expect(view.more_queries).toEqual(names(MAX_VIEW_ITEMS + 5, "q").slice(MAX_VIEW_ITEMS));
    expect(view.hint).toContain("more_queries");
    expect(getSchemaItem(m, view.more_queries![0]!)).toMatchObject({ kind: "query", name: `q${MAX_VIEW_ITEMS}` });
  });

  it("does not add more_queries when nothing was cut", () => {
    expect(listQueries(parseIntrospection(fixture())).more_queries).toBeUndefined();
  });

  it("names the fields cut from a type, and Type.field resolves each", () => {
    const fields = names(MAX_VIEW_ITEMS + 3, "f").map((name) => ({
      name,
      args: [{ name: "n", type: nonNull(scalar("Int")) }],
      type: scalar("Int"),
    }));
    const m = parseIntrospection(fixture([{ kind: "OBJECT", name: "Wide", fields }]));
    const view = getSchemaItem(m, "Wide") as TypeView;
    expect(view.omitted_fields).toEqual([`f${MAX_VIEW_ITEMS}`, `f${MAX_VIEW_ITEMS + 1}`, `f${MAX_VIEW_ITEMS + 2}`]);

    const one = getSchemaItem(m, `Wide.f${MAX_VIEW_ITEMS + 2}`) as TypeView;
    expect(one).toMatchObject({ kind: "field", name: `Wide.f${MAX_VIEW_ITEMS + 2}`, returns: "Int" });
    expect(one.args!.map((a) => [a.name, a.required])).toEqual([["n", true]]);
  });

  it("names the enum values cut from an enum, and Enum.VALUE resolves each", () => {
    const enumValues = names(MAX_VIEW_ITEMS + 2, "V").map((name) => ({ name, description: `d ${name}` }));
    const m = parseIntrospection(fixture([{ kind: "ENUM", name: "Big", enumValues }]));
    const view = getSchemaItem(m, "Big") as TypeView;
    expect(view.values).toHaveLength(MAX_VIEW_ITEMS);
    expect(view.omitted_values).toEqual([`V${MAX_VIEW_ITEMS}`, `V${MAX_VIEW_ITEMS + 1}`]);
    expect(getSchemaItem(m, `Big.V${MAX_VIEW_ITEMS + 1}`)).toMatchObject({
      kind: "field",
      description: `d V${MAX_VIEW_ITEMS + 1}`,
    });
  });

  it("names the fields cut from a query's return type", () => {
    const fields = names(MAX_VIEW_ITEMS + 1, "c").map((name) => ({ name, args: [], type: scalar("Int") }));
    const m = parseIntrospection(
      fixture([{ kind: "OBJECT", name: "Huge", fields }], [{ name: "huge", args: [], type: named("Huge") }]),
    );
    const view = getSchemaItem(m, "huge") as TypeView;
    expect(view.truncated).toBe(true);
    expect(view.omitted_fields).toEqual([`c${MAX_VIEW_ITEMS}`]);
  });

  it("bounds the echoed names and says how many are left", () => {
    const total = MAX_VIEW_ITEMS + MAX_OMITTED_NAMES + 7;
    const many = names(total, "q").map((name) => ({ name, args: [], type: scalar("Int") }));
    const view = listQueries(parseIntrospection(fixture([], many)));
    expect(view.more_queries).toHaveLength(MAX_OMITTED_NAMES);
    expect(view.more_queries_unlisted).toBe(7);
  });

  it("reports an unknown member of a known type with a pointer to the type", () => {
    const miss = getSchemaItem(parseIntrospection(fixture()), "GridRow.nope") as { error: string; hint: string };
    expect(miss.error).toContain('"GridRow"');
    expect(miss.hint).toContain("path=GridRow");
  });
});

describe("name filters reach entries past every cap", () => {
  const total = MAX_VIEW_ITEMS + MAX_OMITTED_NAMES + 40;
  const fieldNames = Array.from({ length: total }, (_, i) => `field${String(i).padStart(4, "0")}`);
  const m = parseIntrospection(
    fixture(
      [
        {
          kind: "OBJECT",
          name: "Vast",
          fields: fieldNames.map((name) => ({
            name,
            args: [{ name: "n", type: nonNull(scalar("Int")) }],
            type: scalar("Int"),
          })),
        },
        {
          kind: "ENUM",
          name: "Kinds",
          enumValues: [{ name: "AWS_COST" }, { name: "GCP_COST" }, { name: "AWS_USAGE" }],
        },
      ],
      Array.from({ length: total }, (_, i) => ({ name: `query${String(i).padStart(4, "0")}`, args: [], type: scalar("Int") })),
    ),
  );

  it("says how to filter when a type is larger than the listed names", () => {
    const view = getSchemaItem(m, "Vast") as TypeView;
    expect(view.omitted_fields).toHaveLength(MAX_OMITTED_NAMES);
    expect(view.omitted_unlisted).toBe(40);
    expect(view.hint).toContain("path=<Type>.<prefix>*");
  });

  it("returns members of a type by prefix, with their arguments", () => {
    const view = getSchemaItem(m, `Vast.field0399`) as TypeView;
    expect(view.kind).toBe("field");
    const last = getSchemaItem(m, `Vast.${fieldNames[total - 1]}*`) as TypeView;
    expect(last.kind).toBe("matches");
    expect(last.matched).toBe(1);
    expect(last.fields![0]).toMatchObject({ name: fieldNames[total - 1], args: [{ name: "n", required: true }] });
  });

  it("reaches an entry that is neither listed nor named, by narrowing the prefix", () => {
    const unreachableBefore = fieldNames[total - 1]!;
    const wide = getSchemaItem(m, "Vast.field*") as TypeView;
    expect(wide.matched).toBe(total);
    expect(wide.fields).toHaveLength(MAX_VIEW_ITEMS);
    expect(wide.hint).toContain("longer prefix");
    expect([...wide.fields!.map((f) => f.name), ...wide.omitted_fields!]).not.toContain(unreachableBefore);

    const narrowed = getSchemaItem(m, `Vast.${unreachableBefore.slice(0, 8)}*`) as TypeView;
    expect(narrowed.fields!.map((f) => f.name)).toContain(unreachableBefore);
  });

  it("filters root queries with a bare prefix", () => {
    const view = getSchemaItem(m, "query0399*") as TypeView;
    expect(view.matched).toBe(1);
    expect(view.fields![0]!.name).toBe("query0399");
    expect(listQueries(m).hint).toContain("path=<prefix>*");
  });

  it("matches anywhere with a leading *, ignoring case, and filters enum values", () => {
    const view = getSchemaItem(m, "Kinds.*cost*") as TypeView;
    expect(view.values!.map((v) => v.name)).toEqual(["AWS_COST", "GCP_COST"]);
    expect(view.matched).toBe(2);
    expect((getSchemaItem(m, "Kinds.aws*") as TypeView).values!.map((v) => v.name)).toEqual(["AWS_COST", "AWS_USAGE"]);
  });

  it("explains an empty filter and a filter with no matches", () => {
    expect(getSchemaItem(m, "*")).toMatchObject({ error: expect.stringContaining("Empty filter") });
    const none = getSchemaItem(m, "Kinds.zzz*") as { error: string; hint: string };
    expect(none.error).toContain('"Kinds"');
    expect(none.hint).toContain("path=Kinds");
  });
});
