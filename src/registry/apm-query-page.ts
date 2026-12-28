export function optionalApmInteger(raw: unknown, min: number, max: number, message: string): number | undefined {
  if (raw == null) return undefined;
  const value = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(message);
  }
  return value;
}

export function apmQueryPage(body: Record<string, unknown>) {
  return {
    offset: optionalApmInteger(body.offset, 0, Number.MAX_SAFE_INTEGER, "offset must be a non-negative integer.") ?? 0,
    limit: optionalApmInteger(body.limit, 1, 200, "limit must be an integer from 1 to 200.") ?? 50,
  };
}
