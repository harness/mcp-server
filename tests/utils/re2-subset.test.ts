import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { re2SubsetError } from "../../src/utils/re2-subset.js";

const verdicts = JSON.parse(
  readFileSync(new URL("../fixtures/re2-go-verdicts.json", import.meta.url), "utf8"),
) as { goRejects: string[]; goAccepts: string[] };

describe("re2SubsetError", () => {
  it.each([
    "-SNAPSHOT$", "^my-app$", "(?i)^rc-\\d+$", "(?P<major>\\d+)\\.x", "(?s:a.b)", "(?i-s:x)", "(?U)a+",
    "[]a]", "[^]a]", "[\\]]", "[a\\-z]", "\\.", "\\z", "\\A", "a|", "()", "", "x{3,}", "(a{333}){3}", "café|😀+",
  ])("accepts %j", (pattern) => {
    expect(re2SubsetError(pattern)).toBeUndefined();
  });

  it.each([
    ["\\q", /unsupported escape \\q/],
    ["*-SNAPSHOT", /nothing to repeat/],
    ["a**", /nested repetition/],
    ["a{2}{3}", /nested repetition/],
    ["(a{500}){3}", /repeat count/],
    ["a{1001}", /repeat count/],
    ["x{3,2}", /out of order/],
    ["(v1", /missing "\)"/],
    ["^(?!prod)", /unsupported group syntax/],
    ["(a)\\1", /unsupported escape \\1/],
    ["[z-a]", /range/],
    ["[a-\\d]", /range/],
    ["[[:alpha:]]", /POSIX/],
    ["(?P<n>a)(?P<n>b)", /duplicate group name/],
    ["\\b*", /nothing to repeat/],
    ["a".repeat(1001), /longer than/],
  ])("rejects %j", (pattern, message) => {
    expect(re2SubsetError(pattern)).toMatch(message);
  });

  it("refuses every pattern Go's regexp.Compile rejects", () => {
    const accepted = verdicts.goRejects.filter((p) => re2SubsetError(p) === undefined);
    expect(accepted).toEqual([]);
    expect(verdicts.goRejects.length).toBeGreaterThan(500);
  });

  it("allows the sampled patterns Go accepts", () => {
    expect(verdicts.goAccepts.filter((p) => re2SubsetError(p) !== undefined)).toEqual([]);
  });
});
