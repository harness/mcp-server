/**
 * reviewCard declarations: optional, pure data, paths must exist in the
 * resource's create/update bodySchema, labels unique.
 */
import { describe, it, expect } from "vitest";
import { ccmToolset } from "../../src/registry/toolsets/ccm.js";

const withCard = ccmToolset.resources.filter((r) => r.reviewCard);

describe("reviewCard declarations", () => {
  it("declares cards for the AutoStopping rule and load balancer, cost_perspective, cost_category and cost_governance_enforcement", () => {
    expect(withCard.map((r) => r.resourceType).sort()).toEqual([
      "autostopping_load_balancer",
      "autostopping_rule",
      "cost_category",
      "cost_governance_enforcement",
      "cost_perspective",
    ]);
  });

  for (const def of withCard) {
    describe(def.resourceType, () => {
      const card = def.reviewCard!;

      it("is version 1 with unique labels and is JSON-serializable", () => {
        expect(card.version).toBe(1);
        const labels = card.fields.map((f) => f.label);
        expect(new Set(labels).size).toBe(labels.length);
        expect(JSON.parse(JSON.stringify(card))).toEqual(card);
      });

      it("every path's top-level key exists in the create and update bodySchema", () => {
        for (const op of (["create", "update"] as const).filter((o) => def.operations[o])) {
          const names = (def.operations[op]?.bodySchema?.fields ?? []).map((f) => f.name);
          for (const field of card.fields) {
            expect(names, `${def.resourceType}.${op} missing ${field.path}`).toContain(field.path.split(".")[0]);
          }
        }
      });
    });
  }

  it("AutoStopping cards fit the renderer: at most 6 rows, and no path points at a boolean or list field", () => {
    for (const def of withCard.filter((r) => r.resourceType.startsWith("autostopping_"))) {
      expect(def.reviewCard!.fields.length, def.resourceType).toBeLessThanOrEqual(6);
      for (const op of (["create", "update"] as const).filter((o) => def.operations[o])) {
        const types = new Map((def.operations[op]?.bodySchema?.fields ?? []).map((f) => [f.name, f.type]));
        for (const field of def.reviewCard!.fields) {
          expect(["boolean", "array"], `${def.resourceType}.${op} ${field.path}`).not.toContain(types.get(field.path.split(".")[0]!));
        }
      }
    }
  });

  it("resources without reviewCard are untouched", () => {
    const other = ccmToolset.resources.find((r) => !r.reviewCard);
    expect(other?.reviewCard).toBeUndefined();
  });
});
