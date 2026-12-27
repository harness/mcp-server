import { describe, it, expect, vi } from "vitest";
import { resolveConfirmNote, withConfirmNote, withConfirmNoteFirst, resolveConfirmNoteAsync } from "../../src/utils/confirm-note.js";

describe("resolveConfirmNote", () => {
  it("no confirmNote, or no spec: no note, and the message is unchanged", () => {
    expect(resolveConfirmNote(undefined, {})).toBeUndefined();
    expect(resolveConfirmNote({}, {})).toBeUndefined();
    expect(withConfirmNote("Create x?\n\n{}", undefined)).toBe("Create x?\n\n{}");
  });

  it("a string note is used as is, on the line under the question", () => {
    expect(withConfirmNote("Delete x?", resolveConfirmNote({ confirmNote: "Archives it." }, {}))).toBe("Delete x?\nArchives it.");
  });

  it("a function note reads the input but gets a copy, so it cannot change what is sent", () => {
    const input = { org_id: "acme", body: { categories: [{ category: "security" }] } };
    const note = resolveConfirmNote(
      {
        confirmNote: (i) => {
          (i.body as { categories: unknown[] }).categories.length = 0;
          i.org_id = "other";
          return "Sets the gate of org acme.";
        },
      },
      input,
    );
    expect(note).toBe("Sets the gate of org acme.");
    expect(input).toEqual({ org_id: "acme", body: { categories: [{ category: "security" }] } });
  });

  it("a note that throws or comes back blank is dropped, never failing the call", () => {
    const boom = () => {
      throw new Error("boom");
    };
    expect(resolveConfirmNote({ confirmNote: boom }, {})).toBeUndefined();
    expect(resolveConfirmNote({ confirmNote: () => "  " }, {})).toBeUndefined();
    expect(resolveConfirmNote({ confirmNote: () => undefined }, {})).toBeUndefined();
    expect(resolveConfirmNote({ confirmNote: "" }, {})).toBeUndefined();
  });
});

describe("withConfirmNoteFirst", () => {
  it("puts the note between the title and the body, so a folded prompt still shows it", () => {
    expect(withConfirmNoteFirst("Create x?", "{\n}", "Note.")).toBe("Create x?\nNote.\n\n{\n}");
  });
  it("no note: title, blank line, body, as before", () => {
    expect(withConfirmNoteFirst("Create x?", "{\n}", undefined)).toBe("Create x?\n\n{\n}");
  });
});

describe("resolveConfirmNoteAsync", () => {
  const deps = { client: {} as never, registry: {} as never };
  const note = (i: Record<string, unknown>) => (i.name ? `For ${String(i.name)}` : "For it");

  it("no prefetch: same as resolveConfirmNote", async () => {
    expect(await resolveConfirmNoteAsync({ confirmNote: note }, { name: "a" }, deps)).toBe("For a");
    expect(await resolveConfirmNoteAsync(undefined, {}, deps)).toBeUndefined();
  });

  it("the prefetch fills a copy of the input; the caller's input is left alone", async () => {
    const input: Record<string, unknown> = {};
    const confirmPrefetch = async (ctx: { input: Record<string, unknown> }) => {
      ctx.input.name = "found";
    };
    expect(await resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch }, input, deps)).toBe("For found");
    expect(input).toEqual({});
  });

  it("a failing prefetch only drops what it would have added", async () => {
    const confirmPrefetch = async () => {
      throw new Error("boom");
    };
    expect(await resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch }, {}, deps)).toBe("For it");
  });

  it("a prefetch that hangs is dropped after 3s", async () => {
    vi.useFakeTimers();
    try {
      const confirmPrefetch = () => new Promise<void>(() => {});
      const pending = resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch }, {}, deps);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await pending).toBe("For it");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a required prefetch failure blocks the prompt", async () => {
    const confirmPrefetch = async () => { throw new Error("lookup failed"); };
    await expect(resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch, confirmPrefetchRequired: true }, {}, deps)).rejects.toThrow("lookup failed");
  });

  it("a required prefetch timeout blocks the prompt", async () => {
    vi.useFakeTimers();
    try {
      const confirmPrefetch = () => new Promise<void>(() => {});
      const pending = resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch, confirmPrefetchRequired: true }, {}, deps);
      const rejection = expect(pending).rejects.toThrow("Confirmation context lookup timed out");
      await vi.advanceTimersByTimeAsync(3_000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("the 3s timeout aborts the prefetch's signal, so its requests are cancelled", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const confirmPrefetch = (ctx: { signal?: AbortSignal }) => {
        signal = ctx.signal;
        return new Promise<void>(() => {});
      };
      const pending = resolveConfirmNoteAsync({ confirmNote: note, confirmPrefetch }, {}, deps);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      await pending;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies only declared binding evidence into the dispatch input", async () => {
    const input: Record<string, unknown> = {};
    const confirmPrefetch = async (ctx: { input: Record<string, unknown> }) => {
      ctx.input.name = "found";
      ctx.input.expected = { revision: 4 };
    };
    expect(await resolveConfirmNoteAsync({
      confirmNote: note,
      confirmPrefetch,
      confirmPrefetchRequired: true,
      confirmPrefetchEvidence: "expected",
    }, input, deps)).toBe("For found");
    expect(input).toEqual({ expected: { revision: 4 } });
  });

  it("allows a larger operation-specific prefetch budget", async () => {
    vi.useFakeTimers();
    try {
      const confirmPrefetch = () => new Promise<void>(resolve => setTimeout(resolve, 5_000));
      const pending = resolveConfirmNoteAsync({
        confirmNote: note,
        confirmPrefetch,
        confirmPrefetchRequired: true,
        confirmPrefetchTimeoutMs: 6_000,
      }, {}, deps);
      let settled = false;
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(pending).resolves.toBe("For it");
    } finally {
      vi.useRealTimers();
    }
  });
});
