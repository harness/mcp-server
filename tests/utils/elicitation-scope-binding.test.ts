import { describe, it, expect, vi } from "vitest";
import {
  confirmViaElicitation,
  confirmationArgsHash,
  confirmationRequestStateVerifier,
  requestPrincipalBinding,
} from "../../src/utils/elicitation.js";
import { runWithHarnessRequestCredentials } from "../../src/client/request-credentials.js";

// Synthetic scopes only; no network and no Harness account is contacted.
const base = { accountId: "acct-synthetic", apiKey: "pat.synthetic.key.value" };
const server = { server: { getClientCapabilities: () => ({ elicitation: { form: {} } }), elicitInput: vi.fn() } } as never;
const args = { resource_type: "pipeline", resource_id: "p1" };

function ctxWith(requestState?: string) {
  return {
    mcpReq: {
      method: "tools/call",
      inputResponses: requestState ? { confirm: { action: "accept", content: { confirm: true } } } : undefined,
      requestState: () => undefined,
      __state: requestState,
    },
  } as never;
}

async function mint(scope: { defaultOrg?: string; defaultProject?: string }): Promise<string> {
  return runWithHarnessRequestCredentials({ ...base, ...scope }, async () => {
    const r = await confirmViaElicitation({
      server, ctx: ctxWith(), toolName: "harness_delete", message: "Delete?", risk: "destructive",
      argsHash: confirmationArgsHash(args),
    });
    return (r as { needsInput: { requestState: string } }).needsInput.requestState;
  });
}

function verify(state: string, scope: { defaultOrg?: string; defaultProject?: string }) {
  return runWithHarnessRequestCredentials({ ...base, ...scope }, () =>
    confirmationRequestStateVerifier().verify(state, ctxWith(state)));
}

describe("confirmation binding to effective default org/project", () => {
  it("redeems under the same default scope", async () => {
    const state = await mint({ defaultOrg: "org-a", defaultProject: "proj-a" });
    await expect(verify(state, { defaultOrg: "org-a", defaultProject: "proj-a" })).resolves.toMatchObject({ tool: "harness_delete" });
  });

  it("rejects redemption after the default org changes", async () => {
    const state = await mint({ defaultOrg: "org-a", defaultProject: "proj-a" });
    await expect(verify(state, { defaultOrg: "org-b", defaultProject: "proj-a" })).rejects.toThrow("bind");
  });

  it("rejects redemption after the default project changes", async () => {
    const state = await mint({ defaultOrg: "org-a", defaultProject: "proj-a" });
    await expect(verify(state, { defaultOrg: "org-a", defaultProject: "proj-b" })).rejects.toThrow("bind");
  });

  it("rejects redemption when a default appears or disappears", async () => {
    const state = await mint({});
    await expect(verify(state, { defaultOrg: "org-a" })).rejects.toThrow("bind");
    const scoped = await mint({ defaultOrg: "org-a" });
    await expect(verify(scoped, {})).rejects.toThrow("bind");
  });

  it("keeps account-scoped (no default) confirmations redeemable", async () => {
    const state = await mint({});
    await expect(verify(state, {})).resolves.toMatchObject({ tool: "harness_delete" });
  });

  it("does not confuse org/project field boundaries", () => {
    const bind = (defaultOrg: string, defaultProject: string) =>
      runWithHarnessRequestCredentials({ ...base, defaultOrg, defaultProject }, () => requestPrincipalBinding(ctxWith()));
    expect(bind("ab", "c")).not.toBe(bind("a", "bc"));
  });

  it("keeps concurrent requests isolated", async () => {
    const scopes = Array.from({ length: 8 }, (_, i) => ({ defaultOrg: `org-${i}`, defaultProject: `proj-${i}` }));
    const states = await Promise.all(scopes.map((s) => mint(s)));
    const results = await Promise.all(states.flatMap((state, i) => scopes.map(async (s, j) => ({
      same: i === j,
      ok: await verify(state, s).then(() => true, () => false),
    }))));
    for (const r of results) expect(r.ok).toBe(r.same);
  });
});
