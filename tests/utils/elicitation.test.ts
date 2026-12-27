import { describe, it, expect, vi, afterEach } from "vitest";
import { clientSupportsElicitation, confirmationArgsHash, confirmViaElicitation, configureElicitation, describeElicitationFailure, describeBlockedAudit, isConfirmationPrompt } from "../../src/utils/elicitation.js";
import { isBlockingRisk, requiresConfirmation, shouldAutoApprove } from "../../src/registry/types.js";
import type { RiskLevel, AutoApproveRisk } from "../../src/registry/types.js";

const scriptedResponses = new WeakMap<object, unknown>();

/** Minimal stub of the Server class (only the methods we use). */
function makeServerStub(capabilities: unknown, elicitResult?: unknown) {
  const server = {
    getClientCapabilities: vi.fn().mockReturnValue(capabilities),
    elicitInput: vi.fn().mockResolvedValue(elicitResult),
  };
  const mcp = { server };
  if (elicitResult !== undefined) scriptedResponses.set(mcp, elicitResult);
  return mcp as any;
}

/** Feed a scripted elicitation answer in as the retried request's inputResponses. */
function confirm(args: Parameters<typeof confirmViaElicitation>[0]) {
  const scripted = scriptedResponses.get(args.server);
  const ctx = scripted === undefined ? args.ctx : {
    mcpReq: {
      method: "tools/call",
      inputResponses: { confirm: scripted },
      requestState: () => undefined,
    },
  };
  return confirmViaElicitation({ ...args, ctx: ctx as never });
}

describe("isBlockingRisk (deprecated)", () => {
  it.each<[RiskLevel, boolean]>([
    ["read", false],
    ["low_write", false],
    ["medium_write", false],
    ["high_write", true],
    ["destructive", true],
  ])("isBlockingRisk(%s) → %s", (risk, expected) => {
    expect(isBlockingRisk(risk)).toBe(expected);
  });
});

describe("requiresConfirmation", () => {
  it.each<[RiskLevel, boolean]>([
    ["read", false],
    ["low_write", false],
    ["medium_write", true],
    ["high_write", true],
    ["destructive", true],
  ])("requiresConfirmation(%s) → %s", (risk, expected) => {
    expect(requiresConfirmation(risk)).toBe(expected);
  });
});

describe("shouldAutoApprove", () => {
  it.each<[RiskLevel, AutoApproveRisk, boolean]>([
    ["read", "none", false],
    ["low_write", "none", false],
    ["destructive", "none", false],
    ["read", "low_write", true],
    ["low_write", "low_write", true],
    ["medium_write", "low_write", false],
    ["high_write", "low_write", false],
    ["read", "medium_write", true],
    ["low_write", "medium_write", true],
    ["medium_write", "medium_write", true],
    ["high_write", "medium_write", false],
    ["destructive", "medium_write", false],
    ["high_write", "high_write", true],
    ["destructive", "high_write", false],
    ["read", "all", true],
    ["destructive", "all", true],
  ])("shouldAutoApprove(%s, %s) → %s", (risk, threshold, expected) => {
    expect(shouldAutoApprove(risk, threshold)).toBe(expected);
  });
});

describe("clientSupportsElicitation", () => {
  it("returns false when capabilities are undefined", () => {
    const server = { getClientCapabilities: () => undefined } as any;
    expect(clientSupportsElicitation(server)).toBe(false);
  });

  it("returns false when elicitation is absent", () => {
    const server = { getClientCapabilities: () => ({}) } as any;
    expect(clientSupportsElicitation(server)).toBe(false);
  });

  it("returns true when elicitation is present as empty object (form is default)", () => {
    const server = { getClientCapabilities: () => ({ elicitation: {} }) } as any;
    expect(clientSupportsElicitation(server)).toBe(true);
  });

  it("returns true when elicitation.form is present", () => {
    const server = { getClientCapabilities: () => ({ elicitation: { form: {} } }) } as any;
    expect(clientSupportsElicitation(server)).toBe(true);
  });

  it("returns false for a URL-only declaration", () => {
    const server = { getClientCapabilities: () => ({ elicitation: { url: {} } }) } as any;
    expect(clientSupportsElicitation(server)).toBe(false);
  });

  it("returns true when both form and url are declared", () => {
    const server = { getClientCapabilities: () => ({ elicitation: { form: {}, url: {} } }) } as any;
    expect(clientSupportsElicitation(server)).toBe(true);
  });
});

describe("confirmViaElicitation", () => {
  afterEach(() => {
    configureElicitation({ autoApproveRisk: "none" });
  });

  it("proceeds when client does not support elicitation (low_write)", async () => {
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create pipeline?",
      risk: "low_write",
    });
    expect(result).toEqual({ proceed: true, method: "not_required" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("blocks when client does not support elicitation (destructive)", async () => {
    // No-capability blocked path returns reason:"cancelled" rather than
    // "declined" — no human declined; the client never surfaced a prompt.
    // method:"blocked" is the load-bearing signal; reason stays consistent
    // across every blocked branch.
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("blocks when client does not support elicitation (medium_write)", async () => {
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create repo rule?",
      risk: "medium_write",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("proceeds when user accepts (destructive risk surfaces a real prompt)", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: { confirm: true } },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete service?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: true, method: "elicited" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("does not call elicitInput for low_write even when client supports it", async () => {
    // Low-risk creates should not surface a prompt — confirmation is gated on
    // requiresConfirmation(risk), which kicks in at medium_write.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: { confirm: true } },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create service?",
      risk: "low_write",
    });
    expect(result).toEqual({ proceed: true, method: "not_required" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("returns declined when user declines", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "decline" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete connector?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: false, reason: "declined", method: "elicited" });
  });

  it("returns cancelled when user cancels", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "cancel" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_execute",
      message: "Run pipeline?",
      risk: "high_write",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "elicited" });
  });

  it("does not call elicitInput for low_write (no confirmation required)", async () => {
    // Low-risk operations short-circuit before calling elicitInput, so a
    // mocked failure should never be reached.
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    mcpServer.server.elicitInput.mockRejectedValue(new Error("not implemented"));
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create service?",
      risk: "low_write",
    });
    expect(result).toEqual({ proceed: true, method: "not_required" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("asks for confirmation when the client supports elicitation and no answer has arrived", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete service?",
      risk: "destructive",
    });
    expect(isConfirmationPrompt(result)).toBe(true);
  });

  it("asks for confirmation for medium_write when no answer has arrived", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create repo rule?",
      risk: "medium_write",
    });
    expect(isConfirmationPrompt(result)).toBe(true);
  });

  it("returns an in-band confirmation request with the message and schema", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline 'my-pipe'?",
      risk: "destructive",
    });
    expect(isConfirmationPrompt(result)).toBe(true);
    if (!isConfirmationPrompt(result)) return;
    const request = result.needsInput.inputRequests?.confirm as { params: { mode: string; message: string; requestedSchema: { required?: string[] } } };
    expect(request.params.mode).toBe("form");
    expect(request.params.message).toBe("Delete pipeline 'my-pipe'?");
    expect(request.params.requestedSchema.required).toEqual(["confirm"]);
  });

  it("blocks when elicitation accept includes confirm=false (user unchecked the box)", async () => {
    // confirm:false is an explicit user choice — the user accepted the
    // prompt but unchecked the confirmation box. Authoritative; not
    // bypassable by callerConfirmed.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: { confirm: false } },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: false, reason: "declined", method: "elicited" });
  });

  it("does NOT override accept with confirm=false even when callerConfirmed=true", async () => {
    // The model passing confirm:true must not bypass the human unchecking
    // the elicitation prompt's confirm box.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: { confirm: false } },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: false, reason: "declined", method: "elicited" });
  });

  it("blocks when an elicitation accept does not include confirm=true (treated as no usable prompt)", async () => {
    // A degenerate `accept` (no confirm field) is treated as the client
    // failing to surface a usable prompt — `method: "blocked"` routes the
    // caller to the "retry with confirm: true" recovery hint, matching the
    // documented contract for non-interactive automation.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: {} },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("auto-approves when risk is within AUTO_APPROVE_RISK threshold", async () => {
    configureElicitation({ autoApproveRisk: "all" });
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "decline" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
    });
    expect(result).toEqual({ proceed: true, method: "auto_approved" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("uses explicit autoApproveRisk before the module default", async () => {
    configureElicitation({ autoApproveRisk: "none" });
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      autoApproveRisk: "all",
    });
    expect(result).toEqual({ proceed: true, method: "auto_approved" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("auto-approves low_write when threshold is low_write", async () => {
    configureElicitation({ autoApproveRisk: "low_write" });
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create service?",
      risk: "low_write",
    });
    expect(result).toEqual({ proceed: true, method: "auto_approved" });
  });

  it("does not auto-approve high_write when threshold is low_write", async () => {
    configureElicitation({ autoApproveRisk: "low_write" });
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_execute",
      message: "Run pipeline?",
      risk: "high_write",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("skips elicitation for non-destructive ops when auto-approve is 'all'", async () => {
    configureElicitation({ autoApproveRisk: "all" });
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create service?",
      risk: "low_write",
    });
    expect(result).toEqual({ proceed: true, method: "auto_approved" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("proceeds with callerConfirmed when client lacks elicitation (destructive)", async () => {
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: true, method: "caller_confirmed" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("proceeds with callerConfirmed when client lacks elicitation (medium_write)", async () => {
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create repo rule?",
      risk: "medium_write",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: true, method: "caller_confirmed" });
  });

  it("still asks when callerConfirmed is set and no answer has arrived", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete service?",
      risk: "destructive",
      callerConfirmed: true,
    });
    expect(isConfirmationPrompt(result)).toBe(true);
  });

  it("still blocks without callerConfirmed when client lacks elicitation (destructive)", async () => {
    const mcpServer = makeServerStub(undefined);
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      callerConfirmed: false,
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("does NOT override an explicit decline even with callerConfirmed=true (destructive)", async () => {
    // A client that completed the elicitation handshake and replied "decline"
    // is authoritative — the LLM passing confirm:true must not bypass it.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "decline" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete connector?",
      risk: "destructive",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: false, reason: "declined", method: "elicited" });
    expect(mcpServer.server.elicitInput).not.toHaveBeenCalled();
  });

  it("does NOT override an explicit cancel even with callerConfirmed=true (high_write)", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "cancel" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_execute",
      message: "Run pipeline?",
      risk: "high_write",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "elicited" });
  });

  it("proceeds with callerConfirmed when elicitation accepts without confirm=true", async () => {
    // A non-interactive client that advertises elicitation but returns a
    // degenerate accept (no confirm field) is interpreted as not actually
    // surfacing a prompt — callerConfirmed is the explicit opt-in.
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: {} },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      callerConfirmed: true,
    });
    expect(result).toEqual({ proceed: true, method: "caller_confirmed" });
  });

  it("still returns declined without callerConfirmed when elicitation returns decline", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "decline" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete connector?",
      risk: "destructive",
      callerConfirmed: false,
    });
    expect(result).toEqual({ proceed: false, reason: "declined", method: "elicited" });
  });

  it("still returns cancelled without callerConfirmed when elicitation returns cancel", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "cancel" },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_execute",
      message: "Run pipeline?",
      risk: "high_write",
      callerConfirmed: false,
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "elicited" });
  });

  it("returns blocked (recoverable via confirm:true) on accept missing confirm=true with no callerConfirmed", async () => {
    const mcpServer = makeServerStub(
      { elicitation: { form: {} } },
      { action: "accept", content: {} },
    );
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete pipeline?",
      risk: "destructive",
      callerConfirmed: false,
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("still asks without callerConfirmed when no answer has arrived", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete service?",
      risk: "destructive",
      callerConfirmed: false,
    });
    expect(isConfirmationPrompt(result)).toBe(true);
  });

  it("blocks a confirmation whose bound arguments no longer match", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const ctx = {
      mcpReq: {
        method: "tools/call",
        inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
        requestState: () => ({ tool: "harness_delete", argsHash: "original" }),
      },
    } as Parameters<typeof confirmViaElicitation>[0]["ctx"];
    const result = await confirmViaElicitation({
      server: mcpServer,
      toolName: "harness_delete",
      message: "Delete service?",
      risk: "destructive",
      ctx,
      argsHash: "changed",
    });
    expect(result).toEqual({ proceed: false, reason: "cancelled", method: "blocked" });
  });

  it("blocks acceptance when the bound confirmation evidence changes", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const originalMessage = "Update config revision 4?";
    const ctx = {
      mcpReq: {
        method: "tools/call",
        inputResponses: { confirm: { action: "accept", content: { confirm: true } } },
        requestState: () => ({
          tool: "harness_update",
          argsHash: "same-args",
          evidenceHash: confirmationArgsHash(originalMessage),
        }),
      },
    } as Parameters<typeof confirmViaElicitation>[0]["ctx"];
    const unchanged = await confirmViaElicitation({
      server: mcpServer,
      toolName: "harness_update",
      message: originalMessage,
      risk: "medium_write",
      ctx,
      argsHash: "same-args",
      evidenceHash: confirmationArgsHash(originalMessage),
    });
    expect(unchanged).toEqual({ proceed: true, method: "elicited" });

    const stale = await confirmViaElicitation({
      server: mcpServer,
      toolName: "harness_update",
      message: "Update config revision 5?",
      risk: "medium_write",
      ctx,
      argsHash: "same-args",
      evidenceHash: confirmationArgsHash("Update config revision 5?"),
    });
    expect(stale).toEqual({ proceed: false, reason: "stale", method: "blocked" });
    expect(describeElicitationFailure(stale as never)).toContain("confirmation evidence changed");
  });

  it("still asks for medium_write when callerConfirmed is set and no answer has arrived", async () => {
    const mcpServer = makeServerStub({ elicitation: { form: {} } });
    const result = await confirm({
      server: mcpServer,
      toolName: "harness_create",
      message: "Create repo rule?",
      risk: "medium_write",
      callerConfirmed: true,
    });
    expect(isConfirmationPrompt(result)).toBe(true);
  });
});

describe("describeElicitationFailure attribution", () => {
  it("blocked path is attributed to the client, NOT the user", () => {
    const msg = describeElicitationFailure({ proceed: false, reason: "cancelled", method: "blocked" });
    expect(msg).toContain("Operation blocked");
    expect(msg).toContain("retry with confirm: true");
    // Critical: a client-side prompt failure must not be reported as
    // "Operation cancelled by user" — that misclassification is what this
    // test guards against (see Cursor review thread on PR #351).
    expect(msg).not.toContain("by user");
  });

  it("elicited decline is attributed to the user (authoritative)", () => {
    const msg = describeElicitationFailure({ proceed: false, reason: "declined", method: "elicited" });
    expect(msg).toContain("Operation declined by user");
    expect(msg).toContain("does not bypass an explicit decline");
  });

  it("elicited cancel is attributed to the user", () => {
    const msg = describeElicitationFailure({ proceed: false, reason: "cancelled", method: "elicited" });
    expect(msg).toContain("Operation cancelled by user");
  });
});

describe("describeBlockedAudit attribution", () => {
  it("blocked path produces a client-attributed audit reason (cancelled)", () => {
    const reason = describeBlockedAudit({ proceed: false, reason: "cancelled", method: "blocked" });
    expect(reason).toContain("blocked pre-dispatch");
    expect(reason).toContain("client could not surface");
    expect(reason).not.toContain("by user");
    // The internal `reason` token must not leak into the audit string —
    // it's set to "cancelled" or "declined" depending on which blocked
    // branch produced the result, and either token would falsely imply
    // a user action.
    expect(reason).not.toContain("(cancelled)");
    expect(reason).not.toContain("(declined)");
  });

  it("blocked path is reason-token agnostic — never echoes declined or cancelled", () => {
    // Defensive: even if a future caller passes a stale reason="declined"
    // on a blocked result (the legacy shape), the audit string must still
    // attribute correctly to the client.
    const reason = describeBlockedAudit({ proceed: false, reason: "declined", method: "blocked" });
    expect(reason).toContain("blocked pre-dispatch");
    expect(reason).toContain("client could not surface");
    expect(reason).not.toContain("declined");
    expect(reason).not.toContain("by user");
  });

  it("elicited path produces a user-attributed audit reason", () => {
    const reason = describeBlockedAudit({ proceed: false, reason: "declined", method: "elicited" });
    expect(reason).toBe("Operation declined by user (elicited)");
  });
});
