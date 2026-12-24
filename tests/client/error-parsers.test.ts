import { describe, it, expect } from "vitest";
import {
  ERROR_PARSERS,
  fmeAttributeErrorParser,
  fmeSdkApiKeyErrorParser,
  fmeChangeRequestErrorParser,
  fmeUnprocessableEntityParser,
  isFmeSdkApiKeyPath,
  MAX_FME_ERRORS_CHARS,
  MAX_FME_MESSAGE_CHARS,
  runErrorParsers,
  type ErrorParser,
} from "../../src/client/error-parsers.js";

const fme422 = { path: "/fme/api/v4/feature-flags", status: 422 };

describe("fmeUnprocessableEntityParser.match", () => {
  it("matches 422 on /fme/ paths", () => {
    expect(fmeUnprocessableEntityParser.match(fme422)).toBe(true);
  });
  it.each([400, 401, 403, 404, 409, 429, 500, 503])("does not match status %i", (status) => {
    expect(fmeUnprocessableEntityParser.match({ path: "/fme/api/v4/feature-flags", status })).toBe(false);
  });
  it.each(["/ng/api/connectors", "/pipeline/api/pipelines", "/gateway/fme", "fme/api"])(
    "does not match path %s",
    (path) => {
      expect(fmeUnprocessableEntityParser.match({ path, status: 422 })).toBe(false);
    },
  );
});

describe("fmeUnprocessableEntityParser.parse", () => {
  const parse = (body: Record<string, unknown>) => fmeUnprocessableEntityParser.parse(body, fme422);

  it("returns message from detail and policy lines from errors[]", () => {
    expect(parse({
      title: "Governance Policy Violation",
      detail: "Governance error",
      errors: [{ title: "Policy", detail: "denied" }],
    })).toEqual({ message: "Governance error", detail: "Policy: denied" });
  });

  it("joins multiple entries with '; '", () => {
    expect(parse({ detail: "d", errors: [{ title: "A", detail: "a" }, { title: "B", detail: "b" }] })?.detail)
      .toBe("A: a; B: b");
  });

  it("prefers detail, then title, and never reads body.message", () => {
    expect(parse({ message: "m", detail: "d", title: "t" })?.message).toBe("d");
    expect(parse({ message: "m" })).toBeUndefined();
    expect(parse({ detail: "d", title: "t" })?.message).toBe("d");
    expect(parse({ detail: " ", title: "t" })?.message).toBe("t");
  });

  it("handles title-only, detail-only, message-field and string entries", () => {
    expect(parse({ detail: "d", errors: [{ title: "T" }, { detail: "D" }, { message: "M" }, "S"] })?.detail)
      .toBe("T; D; M; S");
  });

  it("collapses entries whose title equals detail", () => {
    expect(parse({ detail: "d", errors: [{ title: "Same", detail: "Same" }] })?.detail).toBe("Same");
  });

  it("skips blank, empty and non-object entries", () => {
    expect(parse({ detail: "d", errors: [{}, { title: " " }, "  ", null, 7] })).toEqual({
      message: "d",
      detail: undefined,
    });
  });

  it("ignores errors when not an array", () => {
    expect(parse({ detail: "d", errors: { title: "x" } })).toEqual({ message: "d", detail: undefined });
  });

  it("returns undefined when there is nothing usable", () => {
    expect(parse({})).toBeUndefined();
    expect(parse({ errors: [] })).toBeUndefined();
    expect(parse({ detail: 5, title: null })).toBeUndefined();
  });

  it("returns only detail when there is no message-like field but errors exist", () => {
    expect(parse({ errors: [{ title: "P", detail: "D" }] })).toEqual({ message: undefined, detail: "P: D" });
  });

  it("caps an oversized message at 400 chars plus an ellipsis", () => {
    const message = parse({ detail: "m".repeat(5000) })?.message ?? "";
    expect(message.length).toBe(MAX_FME_MESSAGE_CHARS + 1);
    expect(message.endsWith("…")).toBe(true);
  });

  it("does not split a surrogate pair when truncating", () => {
    const detail = parse({ detail: "a".repeat(MAX_FME_MESSAGE_CHARS - 1) + "😀😀" })?.message ?? "";
    expect(detail).toBe("a".repeat(MAX_FME_MESSAGE_CHARS - 1) + "…");
  });

  it("caps oversized policy text at 2000 chars plus an ellipsis", () => {
    const detail = parse({ detail: "d", errors: [{ title: "P", detail: "y".repeat(5000) }] })?.detail ?? "";
    expect(detail.length).toBe(2001);
    expect(detail.endsWith("…")).toBe(true);
  });
});

describe("isFmeSdkApiKeyPath", () => {
  it.each(["/fme/api/v4/sdk-api-keys", "/fme/api/v4/sdk-api-keys/checkout", "/fme/api/v4/sdk-api-keys/legacy/name"])(
    "matches SDK-key path %s",
    (path) => expect(isFmeSdkApiKeyPath(path)).toBe(true),
  );

  it.each(["/fme/api/v4/sdk-api-keys-extra", "/fme/api/v4/feature-flags", "/ng/api/connectors"])(
    "does not match path %s",
    (path) => expect(isFmeSdkApiKeyPath(path)).toBe(false),
  );
});

describe("fmeSdkApiKeyErrorParser", () => {
  const context = { path: "/fme/api/v4/sdk-api-keys", status: 402 };

  it("matches 400, 402, and 409 only on SDK-key paths", () => {
    for (const status of [400, 402, 409]) {
      expect(fmeSdkApiKeyErrorParser.match({ ...context, status })).toBe(true);
      expect(fmeSdkApiKeyErrorParser.match({ ...context, status, path: "/fme/api/v4/sdk-api-keys/legacy/name" })).toBe(true);
    }
    expect(fmeSdkApiKeyErrorParser.match({ ...context, path: "/fme/api/v4/feature-flags" })).toBe(false);
    expect(fmeSdkApiKeyErrorParser.match({ ...context, path: "/fme/api/v4/sdk-api-keys-extra" })).toBe(false);
    expect(fmeSdkApiKeyErrorParser.match({ ...context, path: "/ng/api/connectors" })).toBe(false);
    for (const status of [401, 403, 404, 422, 500]) {
      expect(fmeSdkApiKeyErrorParser.match({ ...context, status })).toBe(false);
    }
  });

  it("uses detail, then title, with status, errorType, and the FME message cap", () => {
    expect(fmeSdkApiKeyErrorParser.parse({ detail: "read-only", title: "Payment Required", errorType: "paymentRequired" }, context))
      .toEqual({ message: "HTTP 402 paymentRequired: read-only" });
    expect(fmeSdkApiKeyErrorParser.parse({ detail: " ", title: "Payment Required" }, context))
      .toEqual({ message: "HTTP 402: Payment Required" });
    expect(fmeSdkApiKeyErrorParser.parse(
      { detail: "Resource already exists", errorType: "resourceAlreadyExists" },
      { ...context, status: 409 },
    )).toEqual({ message: "HTTP 409 resourceAlreadyExists: Resource already exists" });
    expect(fmeSdkApiKeyErrorParser.parse({}, context)).toBeUndefined();
    const message = fmeSdkApiKeyErrorParser.parse({ detail: "x".repeat(1000) }, context)?.message ?? "";
    expect(message).toHaveLength("HTTP 402: ".length + MAX_FME_MESSAGE_CHARS + 1);
    expect(message.endsWith("…")).toBe(true);
  });
});

describe("fmeChangeRequestErrorParser", () => {
  const path = "/fme/api/v4/change-requests/cr1/reject";

  it.each([400, 402, 403, 404, 409])("matches %i on change request paths", (status) => {
    expect(fmeChangeRequestErrorParser.match({ path, status })).toBe(true);
  });
  it.each([401, 422, 429, 500])("does not match status %i", (status) => {
    expect(fmeChangeRequestErrorParser.match({ path, status })).toBe(false);
  });
  it("does not match other FME paths", () => {
    expect(fmeChangeRequestErrorParser.match({ path: "/fme/api/v4/feature-flags", status: 403 })).toBe(false);
  });

  it("prefixes status and errorType to the detail", () => {
    expect(
      fmeChangeRequestErrorParser.parse(
        { title: "Invalid State", errorType: "invalidState", detail: "not REQUESTED" },
        { path, status: 409 },
      ),
    ).toEqual({ message: "HTTP 409 invalidState: not REQUESTED" });
  });

  it("appends blockingChangeRequestId so the agent can get or withdraw the blocker", () => {
    expect(
      fmeChangeRequestErrorParser.parse(
        { errorType: "pendingChangeConflict", detail: "An open change request already exists", blockingChangeRequestId: "cr-abc123" },
        { path: "/fme/api/v4/change-requests", status: 409 },
      ),
    ).toEqual({ message: "HTTP 409 pendingChangeConflict: An open change request already exists (blocking change request: cr-abc123)" });
  });

  it("keeps errorType and blockingChangeRequestId when the body has no detail or title", () => {
    const submit = { path: "/fme/api/v4/change-requests", status: 409 };
    expect(
      fmeChangeRequestErrorParser.parse({ errorType: "pendingChangeConflict", blockingChangeRequestId: "cr-abc123" }, submit),
    ).toEqual({ message: "HTTP 409 pendingChangeConflict (blocking change request: cr-abc123)" });
    expect(fmeChangeRequestErrorParser.parse({ errorType: "invalidState" }, { path, status: 409 })).toEqual({
      message: "HTTP 409 invalidState",
    });
  });

  it("keeps errorType and the errors[] detail when the body has only errors[]", () => {
    expect(
      fmeChangeRequestErrorParser.parse(
        { errorType: "validationError", errors: [{ title: "title", detail: "too long" }] },
        { path: "/fme/api/v4/change-requests", status: 400 },
      ),
    ).toEqual({ message: "HTTP 400 validationError", detail: "title: too long" });
  });

  it("ignores a whitespace-only errorType", () => {
    expect(fmeChangeRequestErrorParser.parse({ errorType: "  ", detail: "nope" }, { path, status: 403 })).toEqual({
      message: "HTTP 403: nope",
    });
  });

  it("leaves 422 submit errors to the fme-422 parser", () => {
    const submit422 = { path: "/fme/api/v4/change-requests", status: 422 };
    expect(fmeChangeRequestErrorParser.match(submit422)).toBe(false);
    expect(fmeUnprocessableEntityParser.match(submit422)).toBe(true);
    expect(
      runErrorParsers(
        { errorType: "approversRequired", detail: "Environment 'Production' requires approval. Supply at least one approver." },
        submit422,
      )?.message,
    ).toBe("Environment 'Production' requires approval. Supply at least one approver.");
  });

  it("omits errorType when absent and falls back to title", () => {
    expect(fmeChangeRequestErrorParser.parse({ title: "Forbidden" }, { path, status: 403 })).toEqual({
      message: "HTTP 403: Forbidden",
    });
  });

  it("returns undefined when the body has no detail, title or errors", () => {
    expect(fmeChangeRequestErrorParser.parse({}, { path, status: 404 })).toBeUndefined();
  });
});

describe("fmeAttributeErrorParser", () => {
  const collection = "/fme/api/v4/attributes";
  const item = "/fme/api/v4/attributes/plan_tier";
  const validation = {
    type: "https://developer.harness.io/docs/api-reference/errors#validation-error",
    status: 400,
    title: "Validation Error",
    errorType: "validationError",
    detail: "One or more fields failed validation",
    errors: [
      { errorType: "invalidFormat", title: "Invalid format", detail: "must match ^[A-Za-z][-_A-Za-z0-9]*$", field: "id" },
      { errorType: "requiredField", title: "Required field missing", detail: "Field 'trafficType' is required", field: "trafficType" },
    ],
  };
  const duplicate = {
    type: "https://developer.harness.io/docs/api-reference/errors#resource-already-exists",
    status: 409,
    title: "Resource Already Exists",
    errorType: "resourceAlreadyExists",
    detail: "Resource already exists",
  };

  it.each([400, 402, 403, 404, 409, 415])("matches %i on the collection and one-item paths", (status) => {
    expect(fmeAttributeErrorParser.match({ path: collection, status })).toBe(true);
    expect(fmeAttributeErrorParser.match({ path: item, status })).toBe(true);
  });

  it.each([401, 422, 429, 500, 503])("does not match status %i", (status) => {
    expect(fmeAttributeErrorParser.match({ path: collection, status })).toBe(false);
    expect(fmeAttributeErrorParser.match({ path: item, status })).toBe(false);
  });

  it.each([
    "/fme/api/v4/traffic-types",
    "/fme/api/v4/segments/s1",
    "/fme/api/v4/attributes-extra",
    "/fme/api/v4/attributes-extra/a",
    "/fme/api/v4/attributes/a/b",
    "/fme/api/v4/attributes/",
    "fme/api/v4/attributes",
    "fme/api/v4/attributes/a",
    "/ng/api/v4/attributes",
  ])("does not match path %s", (path) => {
    expect(fmeAttributeErrorParser.match({ path, status: 400 })).toBe(false);
  });

  it("keeps status, errorType, detail, and field-aware errors[] for a 400 through the default registry", () => {
    expect(runErrorParsers(validation, { path: collection, status: 400 })).toEqual({
      message: "HTTP 400 validationError: One or more fields failed validation",
      detail: "id: Invalid format: must match ^[A-Za-z][-_A-Za-z0-9]*$; Required field missing: Field 'trafficType' is required",
    });
  });

  it("falls back to title when detail is blank", () => {
    expect(runErrorParsers({ ...validation, detail: " ", errors: undefined }, { path: item, status: 400 })).toEqual({
      message: "HTTP 400 validationError: Validation Error",
    });
  });

  it("keeps resourceAlreadyExists and detail for the exact backend 409 body without a message property", () => {
    expect("message" in duplicate).toBe(false);
    const parsed = runErrorParsers(duplicate, { path: collection, status: 409 });
    expect(parsed).toEqual({ message: "HTTP 409 resourceAlreadyExists: Resource already exists" });
    expect(parsed?.detail).toBeUndefined();
  });

  it("keeps errorType when the body has no detail, title, or errors", () => {
    expect(fmeAttributeErrorParser.parse({ errorType: "notFound" }, { path: item, status: 404 })).toEqual({
      message: "HTTP 404 notFound",
    });
    expect(fmeAttributeErrorParser.parse(
      { errorType: "validationError", errors: [{ field: "isSearchable", detail: "must not be null" }] },
      { path: item, status: 400 },
    )).toEqual({ message: "HTTP 400 validationError", detail: "isSearchable: must not be null" });
  });

  it("omits a blank errorType and keeps the status", () => {
    expect(fmeAttributeErrorParser.parse({ errorType: "  ", detail: "Forbidden" }, { path: collection, status: 403 })).toEqual({
      message: "HTTP 403: Forbidden",
    });
  });

  it("handles string and object errors[] entries, including field-only entries", () => {
    expect(fmeAttributeErrorParser.parse(
      {
        detail: "d",
        errors: ["Plain message", { field: "suggestedValues", detail: "at most 100 values" }, { field: "dataType" }, {}, null, 7],
      },
      { path: collection, status: 400 },
    )).toEqual({ message: "HTTP 400: d", detail: "Plain message; suggestedValues: at most 100 values; dataType" });
  });

  it("returns undefined for an empty or unusable body so generic parsing runs", () => {
    expect(fmeAttributeErrorParser.parse({}, { path: collection, status: 400 })).toBeUndefined();
    expect(fmeAttributeErrorParser.parse({ errorType: " ", errors: [] }, { path: item, status: 404 })).toBeUndefined();
    expect(runErrorParsers({}, { path: item, status: 415 })).toBeUndefined();
  });

  it("caps the message and errors[] detail with the FME limits", () => {
    const parsed = fmeAttributeErrorParser.parse(
      { errorType: "validationError", detail: "m".repeat(5000), errors: [{ title: "T", detail: "y".repeat(5000) }] },
      { path: collection, status: 400 },
    );
    expect(parsed?.message).toHaveLength("HTTP 400 validationError: ".length + MAX_FME_MESSAGE_CHARS + 1);
    expect(parsed?.message?.endsWith("…")).toBe(true);
    expect(parsed?.detail).toHaveLength(MAX_FME_ERRORS_CHARS + 1);
    expect(parsed?.detail?.endsWith("…")).toBe(true);
  });

  it("is registered and does not change parsing for other paths or statuses", () => {
    expect(ERROR_PARSERS).toContain(fmeAttributeErrorParser);
    expect(runErrorParsers(validation, { path: "/fme/api/v4/traffic-types", status: 400 })).toBeUndefined();
    expect(runErrorParsers(validation, { path: "/fme/api/v4/attributes-extra", status: 400 })).toBeUndefined();
    expect(runErrorParsers(validation, { path: "/fme/api/v4/attributes/a/b", status: 400 })).toBeUndefined();
    expect(runErrorParsers(validation, { path: collection, status: 401 })).toBeUndefined();
    expect(runErrorParsers(validation, { path: item, status: 500 })).toBeUndefined();
    expect(runErrorParsers(validation, { path: "/fme/api/v4/change-requests", status: 400 })).toEqual({
      message: "HTTP 400 validationError: One or more fields failed validation",
      detail: "Invalid format: must match ^[A-Za-z][-_A-Za-z0-9]*$; Required field missing: Field 'trafficType' is required",
    });
    expect(runErrorParsers(duplicate, { path: "/fme/api/v4/sdk-api-keys", status: 409 })).toEqual({
      message: "HTTP 409 resourceAlreadyExists: Resource already exists",
    });
    expect(runErrorParsers(validation, { path: "/fme/api/v4/attributes", status: 422 })).toEqual({
      message: "One or more fields failed validation",
      detail: "Invalid format: must match ^[A-Za-z][-_A-Za-z0-9]*$; Required field missing: Field 'trafficType' is required",
    });
  });
});

describe("runErrorParsers", () => {
  const body = { detail: "d", errors: [{ title: "P", detail: "D" }] };

  it("uses the FME parser from the default registry", () => {
    expect(ERROR_PARSERS).toContain(fmeUnprocessableEntityParser);
    expect(runErrorParsers(body, fme422)).toEqual({ message: "d", detail: "P: D" });
  });

  it("preserves the change request parser's status and type for 400s", () => {
    expect(runErrorParsers(
      { errorType: "validationError", detail: "Invalid approver" },
      { path: "/fme/api/v4/change-requests", status: 400 },
    )?.message).toBe("HTTP 400 validationError: Invalid approver");
  });

  it("includes field context for flag definition validation errors only", () => {
    const path = "/fme/api/v4/feature-flag-definitions/child";
    const problem = {
      errorType: "validationError",
      detail: "One or more fields failed validation",
      errors: [
        { field: "flagName", title: "Required field missing" },
        { field: "defaultRule", title: "defaultRule is required" },
        { field: "acceptedTreatments" },
      ],
    };
    expect(runErrorParsers(problem, { path, status: 400 })).toEqual({
      message: problem.detail,
      detail: "flagName: Required field missing; defaultRule is required; acceptedTreatments",
    });
    expect(runErrorParsers(problem, { path, status: 422 })?.detail).toBe("Required field missing; defaultRule is required");
    expect(runErrorParsers(problem, { path: path + "/kill", status: 400 })).toBeUndefined();
  });

  it("returns undefined when no parser matches", () => {
    expect(runErrorParsers(body, { path: "/ng/api/x", status: 422 })).toBeUndefined();
    expect(runErrorParsers(body, { path: "/fme/api/x", status: 400 })).toBeUndefined();
  });

  it("returns undefined when the matching parser yields nothing", () => {
    expect(runErrorParsers({}, fme422)).toBeUndefined();
  });

  it("picks the first matching parser that returns a result", () => {
    const skip: ErrorParser = { name: "skip", match: () => true, parse: () => undefined };
    const first: ErrorParser = { name: "first", match: () => true, parse: () => ({ message: "first" }) };
    const second: ErrorParser = { name: "second", match: () => true, parse: () => ({ message: "second" }) };
    expect(runErrorParsers({}, fme422, [skip, first, second])).toEqual({ message: "first" });
  });

  it("does not call parse on parsers that do not match", () => {
    let called = false;
    const p: ErrorParser = { name: "p", match: () => false, parse: () => { called = true; return { message: "x" }; } };
    runErrorParsers({}, fme422, [p]);
    expect(called).toBe(false);
  });
});
