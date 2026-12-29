/**
 * idp_tech_doc list: semantic search results must survive harness_list's default compact=true.
 */
import { describe, it, expect, vi } from "vitest";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import { idpTechDocListExtract } from "../../src/registry/extractors.js";

function makeConfig(): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_LOG_UNSAFE_BODIES: false,
    HARNESS_AUDIT_WEBHOOK_BATCH_SIZE: 10,
    HARNESS_AUDIT_WEBHOOK_FLUSH_MS: 5000,
  } as Config;
}

const DOCS = [
  { entity_id: "svc-a", content: "Restart the workflow from the IDP console.", score: 0.91 },
  { entity_id: "svc-b", content: "Install steps for the service.", score: 0.72 },
];

function makeClient(response: unknown) {
  const request = vi.fn().mockResolvedValue(response);
  return { client: { request, account: "test-account" } as unknown as HarnessClient, request };
}

describe("idp_tech_doc list", () => {
  it("opts out of generic compaction so document content is preserved", async () => {
    const registry = new Registry(makeConfig());
    const { client, request } = makeClient(DOCS);

    const result = (await registry.dispatch(client, "idp_tech_doc", "list", {
      query: "how to debug a failing workflow",
    })) as { items: unknown[]; total: number; __skipCompact?: boolean };

    expect(result.__skipCompact).toBe(true);
    expect(result.items).toEqual(DOCS);
    expect(result.total).toBe(2);

    const call = request.mock.calls[0][0] as { method: string; path: string; body: unknown; params: Record<string, unknown> };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/v1/tech-docs/semantic-search");
    expect(call.body).toEqual({ query: "how to debug a failing workflow" });
    expect(call.params).not.toHaveProperty("compact");
  });

  it("keeps the skipCompact marker when the API wraps documents in an object", async () => {
    const registry = new Registry(makeConfig());
    const { client } = makeClient({ documents: DOCS });

    const result = (await registry.dispatch(client, "idp_tech_doc", "list", {
      search_term: "install",
    })) as { items: unknown[]; __skipCompact?: boolean };

    expect(result.__skipCompact).toBe(true);
    expect(result.items).toEqual(DOCS);
  });
});

describe("idpTechDocListExtract", () => {
  it("normalizes arrays and wrapped payloads, passes other shapes through", () => {
    expect(idpTechDocListExtract(DOCS)).toEqual({ items: DOCS, total: 2 });
    expect(idpTechDocListExtract({ results: DOCS, total: 9 })).toMatchObject({ items: DOCS, total: 9 });
    expect(idpTechDocListExtract({ message: "none" })).toEqual({ message: "none" });
    expect(idpTechDocListExtract(null)).toBeNull();
  });
});
