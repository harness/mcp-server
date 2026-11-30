/**
 * Metadata writes for registries, packages, versions and files: upsert (harness_create), replace
 * (the `replace` action) and delete of one entry.
 *
 * The backend writes only MANUAL entries: upsert and replace leave system-generated (AUTO) entries
 * alone, and deleting an AUTO entry returns success without removing it. `DELETE /metadata/{id}`
 * also takes any entry id in the account, so delete first checks that the entry is a MANUAL entry
 * of the registry, package, version or file the call names.
 */
import type { BodySchema, EndpointSpec, PreflightContext } from "../types.js";
import { harV3DataArrayUnwrap, passthrough } from "../extractors.js";
import { isRecord } from "../../utils/type-guards.js";

/** ValidateMetadata rejects 50 or more items, one fewer than the spec's maxItems. */
const MAX_ITEMS = 49;
const MAX_KEY_LENGTH = 128;
const MAX_VALUE_LENGTH = 256;
/** Same character set as the backend's validMetadataRegex. */
const VALID_TEXT = /^[\p{L}\p{N}_./=+\-@]+$/u;
const VALID_TEXT_DESC = "letters, digits and _ . / = + - @ (no spaces)";

export interface MetadataOwner {
  /** The `*_metadata` resource type. */
  resourceType: string;
  /** Identifier field of that resource (`registry_id`, `package_id`, ...). */
  idField: string;
  /** What the metadata is attached to, for messages: registry, package, version, file. */
  noun: string;
  /** Path of the owner's metadata, e.g. `/har/api/v3/registries/{id}/metadata`. */
  path: string;
}

type Op = "create" | "replace" | "delete";
type Json = Record<string, unknown>;

function fail(owner: MetadataOwner, op: Op, message: string): never {
  throw new Error(`${owner.resourceType} ${op}: ${message}`);
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

function checkText(owner: MetadataOwner, op: Op, at: string, value: unknown, max: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    fail(owner, op, `${at} must be a non-empty string of at most ${max} characters.`);
  }
  if (!VALID_TEXT.test(value)) fail(owner, op, `${at} "${value}" may only contain ${VALID_TEXT_DESC}.`);
  return value;
}

/** Validates `body.metadata` and returns `{ metadata: [{ key, value }] }` as the backend expects. */
export function metadataBody(owner: MetadataOwner, op: "create" | "replace", input: Json): Json {
  const body = input.body;
  if (!isRecord(body) || !Array.isArray(body.metadata)) {
    fail(owner, op, 'body must be { metadata: [{ key, value }] }, e.g. { metadata: [{ key: "env", value: "prod" }] }.');
  }
  const extra = Object.keys(body).filter((k) => k !== "metadata");
  if (extra.length > 0) fail(owner, op, `unknown body field(s) ${extra.join(", ")}; only metadata is accepted.`);
  const items = body.metadata;
  if (items.length === 0 || items.length > MAX_ITEMS) {
    fail(owner, op, `body.metadata needs 1 to ${MAX_ITEMS} entries; got ${items.length}.`);
  }
  const seen = new Set<string>();
  const metadata = items.map((item: unknown, i: number) => {
    const at = `body.metadata[${i}]`;
    if (!isRecord(item)) fail(owner, op, `${at} must be an object { key, value }.`);
    const unknown = Object.keys(item).filter((k) => k !== "key" && k !== "value");
    if (unknown.length > 0) fail(owner, op, `${at} has unknown field(s) ${unknown.join(", ")}; only key and value are accepted.`);
    const key = checkText(owner, op, `${at}.key`, item.key, MAX_KEY_LENGTH);
    const value = checkText(owner, op, `${at}.value`, item.value, MAX_VALUE_LENGTH);
    const pair = JSON.stringify([key, value]);
    if (seen.has(pair)) fail(owner, op, `${at} repeats ${key}=${value}.`);
    seen.add(pair);
    return { key, value };
  });
  return { metadata };
}

function requireOwnerId(owner: MetadataOwner, op: Op, input: Json): string {
  const id = nonEmpty(input[owner.idField]);
  if (id === undefined) {
    const where = op === "create" ? `params.${owner.idField}` : `resource_id (${owner.idField})`;
    fail(owner, op, `needs ${where}, the ${owner.noun} ID.`);
  }
  return id;
}

function requireMetadataId(owner: MetadataOwner, input: Json): string {
  const id = nonEmpty(input.metadata_id);
  if (id === undefined) {
    fail(
      owner,
      "delete",
      `needs params.metadata_id, the entry id from harness_get(resource_type="${owner.resourceType}", resource_id=<${owner.noun} ID>).`,
    );
  }
  return id;
}

/**
 * Where confirmPrefetch puts the entry it read, for the delete note. The prefetch clears any value the
 * caller sent, and preflight rejects a call that sends one, so the note never names an unverified entry.
 */
const PREFETCHED_ENTRY = "_prefetched_metadata_entry";
const NOTE_ENTRIES = 5;

/** `key=value, ...` for the approval prompt, which shows no body for execute actions. */
function describeEntries(input: Json): string {
  const items = isRecord(input.body) && Array.isArray(input.body.metadata) ? input.body.metadata : [];
  const shown = items.slice(0, NOTE_ENTRIES).map((e: unknown) => (isRecord(e) ? `${String(e.key)}=${String(e.value)}` : "?"));
  const more = items.length > NOTE_ENTRIES ? ` and ${items.length - NOTE_ENTRIES} more` : "";
  return `${shown.join(", ")}${more} (${items.length} ${items.length === 1 ? "entry" : "entries"})`;
}

async function findEntry(owner: MetadataOwner, ctx: PreflightContext, ownerId: string, metadataId: string): Promise<Json | undefined> {
  const got = await ctx.registry.dispatch(ctx.client, owner.resourceType, "get", { [owner.idField]: ownerId }, ctx.signal);
  const items = isRecord(got) && Array.isArray(got.items) ? got.items : [];
  return items.find((e: unknown): e is Json => isRecord(e) && e.id === metadataId);
}

const metadataBodySchema = (owner: MetadataOwner, description: string): BodySchema => ({
  description,
  fields: [
    {
      name: "metadata",
      type: "array",
      required: true,
      itemType: "object",
      description:
        `1-${MAX_ITEMS} { key, value } entries for this ${owner.noun}. key at most ${MAX_KEY_LENGTH} characters, value at ` +
        `most ${MAX_VALUE_LENGTH}; both ${VALID_TEXT_DESC}. A key may hold several values.`,
    },
  ],
});

/** `create` (upsert) and `delete` operations for a `*_metadata` resource. */
export function metadataWriteOperations(owner: MetadataOwner): { create: EndpointSpec; delete: EndpointSpec } {
  return {
    create: {
      method: "POST",
      path: owner.path,
      pathParams: { [owner.idField]: "id" },
      operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
      skipScopeBodyInjection: true,
      bodyBuilder: (input) => {
        requireOwnerId(owner, "create", input);
        return metadataBody(owner, "create", input);
      },
      responseExtractor: harV3DataArrayUnwrap,
      confirmNote: (input) =>
        `Sets ${describeEntries(input)} on ${owner.noun} ${String(input[owner.idField])}. A key already set loses its old values.`,
      description:
        `Add manual metadata to a ${owner.noun} (params.${owner.idField}). A key already set gets the new value(s) in place of its ` +
        "old ones; other keys are kept. Returns the full metadata list.",
      bodySchema: metadataBodySchema(owner, `Entries to add or overwrite on the ${owner.noun}.`),
    },
    delete: {
      method: "DELETE",
      path: "/har/api/v3/metadata/{id}",
      pathParams: { metadata_id: "id" },
      operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
      preflight: async (ctx) => {
        if (ctx.input[PREFETCHED_ENTRY] !== undefined) fail(owner, "delete", `${PREFETCHED_ENTRY} is set by the server; do not pass it.`);
        const ownerId = requireOwnerId(owner, "delete", ctx.input);
        const metadataId = requireMetadataId(owner, ctx.input);
        const entry = await findEntry(owner, ctx, ownerId, metadataId);
        if (entry === undefined) {
          fail(
            owner,
            "delete",
            `metadata entry ${metadataId} is not on ${owner.noun} ${ownerId}. List its entries with ` +
            `harness_get(resource_type="${owner.resourceType}", resource_id="${ownerId}").`,
          );
        }
        if (entry.type !== "MANUAL") {
          fail(owner, "delete", `metadata entry ${metadataId} (${String(entry.key)}) is system-generated and cannot be deleted.`);
        }
      },
      confirmPrefetch: async (ctx) => {
        delete ctx.input[PREFETCHED_ENTRY];
        const ownerId = nonEmpty(ctx.input[owner.idField]);
        const metadataId = nonEmpty(ctx.input.metadata_id);
        if (ownerId === undefined || metadataId === undefined) return;
        const entry = await findEntry(owner, ctx, ownerId, metadataId);
        if (entry !== undefined) ctx.input[PREFETCHED_ENTRY] = `${String(entry.key)}=${String(entry.value)}`;
      },
      confirmNote: (input) => {
        const target = `${owner.noun} ${String(input[owner.idField])}`;
        const entry = input[PREFETCHED_ENTRY];
        return typeof entry === "string"
          ? `Removes metadata ${entry} (entry ${String(input.metadata_id)}) from ${target}.`
          : `Removes metadata entry ${String(input.metadata_id)} from ${target}. Its key and value could not be read.`;
      },
      responseExtractor: passthrough,
      description:
        `Delete one manual metadata entry: resource_id = ${owner.noun} ID, params.metadata_id = entry id from get. ` +
        "System-generated entries cannot be deleted.",
    },
  };
}

/** The `replace` action (full replace of manual metadata) for a `*_metadata` resource. */
export function metadataReplaceAction(owner: MetadataOwner): EndpointSpec & { actionDescription: string } {
  return {
    method: "PUT",
    path: owner.path,
    pathParams: { [owner.idField]: "id" },
    operationPolicy: { risk: "high_write", retryPolicy: "do_not_retry" },
    skipScopeBodyInjection: true,
    bodyBuilder: (input) => {
      requireOwnerId(owner, "replace", input);
      return metadataBody(owner, "replace", input);
    },
    responseExtractor: harV3DataArrayUnwrap,
    confirmNote: (input) =>
      `Sets the manual metadata of ${owner.noun} ${String(input[owner.idField])} to exactly ${describeEntries(input)}. ` +
      "Manual entries not listed are removed; system-generated entries are kept.",
    actionDescription:
      `Set the ${owner.noun}'s (resource_id) manual metadata to exactly body.metadata: entries not listed are removed. ` +
      "Use harness_create to add or change keys without removing others.",
    bodySchema: metadataBodySchema(owner, `The complete manual metadata the ${owner.noun} should have.`),
  };
}
