/**
 * Artifact Registry metadata entry rules, matching the backend's ValidateMetadata, so a bad write
 * fails before it is sent instead of as a bare 400.
 */
import { isRecord } from "./type-guards.js";

/** ValidateMetadata rejects 50 or more items, one fewer than the spec's maxItems. */
export const METADATA_MAX_ITEMS = 49;
export const METADATA_MAX_KEY_LENGTH = 128;
export const METADATA_MAX_VALUE_LENGTH = 256;
/** Same character set as the backend's validMetadataRegex. */
const VALID_TEXT = /^[\p{L}\p{N}_./=+\-@]+$/u;
export const METADATA_TEXT_DESC = "letters, digits and _ . / = + - @ (no spaces)";

export interface MetadataEntry { key: string; value: string }

export type MetadataEntriesResult = { entries: MetadataEntry[] } | { error: string };

function textError(at: string, value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    return `${at} must be a non-empty string of at most ${max} characters.`;
  }
  if (!VALID_TEXT.test(value)) return `${at} "${value}" may only contain ${METADATA_TEXT_DESC}.`;
  return undefined;
}

/** Checks a `{ metadata: [{ key, value }] }` body and returns its entries, or why it is invalid. */
export function parseMetadataEntries(body: unknown): MetadataEntriesResult {
  if (!isRecord(body) || !Array.isArray(body.metadata)) {
    return { error: 'body must be { metadata: [{ key, value }] }, e.g. { metadata: [{ key: "env", value: "prod" }] }.' };
  }
  const extra = Object.keys(body).filter((k) => k !== "metadata");
  if (extra.length > 0) return { error: `unknown body field(s) ${extra.join(", ")}; only metadata is accepted.` };
  const items: unknown[] = body.metadata;
  if (items.length === 0 || items.length > METADATA_MAX_ITEMS) {
    return { error: `body.metadata needs 1 to ${METADATA_MAX_ITEMS} entries; got ${items.length}.` };
  }
  const seen = new Set<string>();
  const entries: MetadataEntry[] = [];
  for (const [i, item] of items.entries()) {
    const at = `body.metadata[${i}]`;
    if (!isRecord(item)) return { error: `${at} must be an object { key, value }.` };
    const unknown = Object.keys(item).filter((k) => k !== "key" && k !== "value");
    if (unknown.length > 0) return { error: `${at} has unknown field(s) ${unknown.join(", ")}; only key and value are accepted.` };
    const error = textError(`${at}.key`, item.key, METADATA_MAX_KEY_LENGTH) ?? textError(`${at}.value`, item.value, METADATA_MAX_VALUE_LENGTH);
    if (error) return { error };
    const key = item.key as string;
    const value = item.value as string;
    const pair = JSON.stringify([key, value]);
    if (seen.has(pair)) return { error: `${at} repeats ${key}=${value}.` };
    seen.add(pair);
    entries.push({ key, value });
  }
  return { entries };
}
