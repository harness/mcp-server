import { describe, expect, it } from "vitest";
import { METADATA_MAX_ITEMS, parseMetadataEntries } from "../../src/utils/har-metadata.js";

const entry = (key: string, value: string) => ({ key, value });

describe("parseMetadataEntries", () => {
  it("returns the entries of a valid body", () => {
    expect(parseMetadataEntries({ metadata: [entry("env", "prod"), entry("env", "qa"), entry("é/x", "a.b@c+d=e")] }))
      .toEqual({ entries: [entry("env", "prod"), entry("env", "qa"), entry("é/x", "a.b@c+d=e")] });
  });

  it("drops nothing and adds nothing to each entry", () => {
    const result = parseMetadataEntries({ metadata: [entry("k", "v")] });
    expect("entries" in result && Object.keys(result.entries[0])).toEqual(["key", "value"]);
  });

  it.each([
    ["no body", undefined, /body must be \{ metadata/],
    ["metadata not an array", { metadata: {} }, /body must be \{ metadata/],
    ["an unknown body field", { metadata: [entry("k", "v")], tags: [] }, /unknown body field\(s\) tags/],
    ["no entries", { metadata: [] }, /needs 1 to 49 entries; got 0/],
    ["too many entries", { metadata: Array.from({ length: METADATA_MAX_ITEMS + 1 }, (_, i) => entry(`k${i}`, "v")) }, /got 50/],
    ["a non-object entry", { metadata: ["env=prod"] }, /metadata\[0\] must be an object/],
    ["an unknown entry field", { metadata: [{ key: "k", value: "v", type: "MANUAL" }] }, /unknown field\(s\) type/],
    ["an empty key", { metadata: [entry("", "v")] }, /metadata\[0\]\.key must be a non-empty string of at most 128/],
    ["a long value", { metadata: [entry("k", "v".repeat(257))] }, /\.value must be a non-empty string of at most 256/],
    ["a space", { metadata: [entry("k", "a b")] }, /"a b" may only contain letters, digits/],
    ["a numeric value", { metadata: [{ key: "k", value: 1 }] }, /\.value must be a non-empty string/],
    ["a repeated pair", { metadata: [entry("k", "v"), entry("k", "v")] }, /metadata\[1\] repeats k=v/],
  ])("rejects %s", (_label, body, message) => {
    const result = parseMetadataEntries(body);
    expect("error" in result && result.error).toMatch(message);
  });
});
