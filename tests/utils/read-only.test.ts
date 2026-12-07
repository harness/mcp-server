import { describe, it, expect } from "vitest";
import { isUserError } from "../../src/utils/errors.js";
import { errorResult } from "../../src/utils/response-formatter.js";
import { READ_ONLY_ERROR_CODE, ReadOnlyModeError, readOnlyMessage, readOnlyResult } from "../../src/utils/read-only.js";

describe("read-only rejection helpers", () => {
  it("exposes a stable code", () => {
    expect(READ_ONLY_ERROR_CODE).toBe("READ_ONLY_MODE");
  });

  it("readOnlyMessage names the operation and does not blame the env var", () => {
    const msg = readOnlyMessage("create");
    expect(msg).toMatch(/^Read-only mode is enabled\./);
    expect(msg).toContain('"create" operations are not allowed');
    expect(msg).toContain("do not retry");
    expect(msg).not.toContain("HARNESS_READ_ONLY");
  });

  it("readOnlyMessage names the action for execute", () => {
    expect(readOnlyMessage("execute", "run")).toContain('Execute action "run" is not allowed');
  });

  it("ReadOnlyModeError carries the code, operation, action and message", () => {
    const err = new ReadOnlyModeError("execute", "run");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ReadOnlyModeError");
    expect(err.code).toBe("READ_ONLY_MODE");
    expect(err.operation).toBe("execute");
    expect(err.action).toBe("run");
    expect(err.message).toBe(readOnlyMessage("execute", "run"));
  });

  it("ReadOnlyModeError is still classified as a user error", () => {
    expect(isUserError(new ReadOnlyModeError("create"))).toBe(true);
  });

  it("readOnlyResult is a tool-level error whose body carries error and code", () => {
    const result = readOnlyResult("nope");
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({ error: "nope", code: "READ_ONLY_MODE" });
  });

  it("errorResult stays code-free so other errors are unchanged", () => {
    expect(JSON.parse(errorResult("x").content[0]!.text)).toEqual({ error: "x" });
  });
});
