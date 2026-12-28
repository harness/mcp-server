import type { BodySchema, EndpointSpec, ParamsSchema, PreflightContext } from "../types.js";
import { requireIdParam } from "../../utils/body-normalizer.js";
import { isRecord } from "../../utils/type-guards.js";

/**
 * Body schemas shared by AI-SRE activities that carry the same backend DTOs: incidents
 * (root-cause theories, action items) and investigations (hypotheses, next actions).
 */

export const theoryCitationFields: BodySchema["fields"] = [
  {
    name: "type",
    type: "string",
    required: true,
    description: "DEPLOY, PR, INCIDENT, ALERT, CHANGE, BUILD, FF, FLAG_CHANGE, TICKET or LINK. For an item "
      + "cited by web URL the type is a hint: the URL decides how it's stored",
  },
  {
    name: "id",
    type: "string",
    required: true,
    description: "The item's public ID (e.g. DEPL-12). For a PR, its web URL or "
      + "<repository identifier>#<PR number> for a Harness Code repository in the project, its organization "
      + "or the account (e.g. checkout-service#42), or <org>/<project>/<repository identifier>#<PR number> "
      + "for one in another project. If several levels have that identifier, the nearest wins; a web URL "
      + "names one exactly. Anything else, such as a pipeline execution, build, feature flag, "
      + "ticket or status page, by its web URL",
  },
];

/** Why a key event, action item or next action is being removed (Remove*Request). */
export const removeReasonSchema: BodySchema = {
  description: "Why the item is being removed",
  fields: [
    { name: "reason", type: "string", required: true, description: "Why the item is wrong or no longer needed" },
  ],
};

/** AddActionItemRequest: an incident's action item or an investigation's next action. */
export const addActionItemSchema: BodySchema = {
  description: "Item to add (AddActionItemRequest)",
  fields: [
    { name: "value", type: "string", required: true, description: "What needs to be done, as a short imperative sentence" },
    { name: "details", type: "string", required: false, description: "More detail on the item" },
    { name: "assigneeHarnessUserId", type: "string", required: false, description: "Harness user id of the person to assign it to" },
    { name: "dueDate", type: "number", required: false, description: "Epoch milliseconds when it's due" },
  ],
};

/** UpdateActionItemRequest: an incident's action item or an investigation's next action. */
export const updateActionItemSchema: BodySchema = {
  description: "Parts of the item to change (UpdateActionItemRequest); omitted fields are unchanged",
  fields: [
    { name: "value", type: "string", required: false, description: "What needs to be done" },
    { name: "details", type: "string", required: false, description: "More detail on the item; an empty string clears it" },
    { name: "complete", type: "boolean", required: false, description: "Whether the item is done" },
    {
      name: "assigneeHarnessUserId",
      type: "string",
      required: false,
      description: "Harness user id of the person to assign it to; null unassigns it",
    },
    { name: "dueDate", type: "number", required: false, description: "Epoch milliseconds when it's due; null clears it" },
  ],
};

/** null clears these fields on an action item / next action update. */
export const ACTION_ITEM_NULLABLE_FIELDS = ["assigneeHarnessUserId", "dueDate"] as const;

/**
 * Checks for the entry ids an activity item's path carries. A missing, blank or non-string id fails
 * before the approval prompt and the request, and an accepted one is trimmed before it reaches the path.
 */
export function requiredPathIds(schema: ParamsSchema): Pick<EndpointSpec, "validateInput" | "inputNormalizer"> {
  const ids = schema.fields
    .filter((f) => f.required)
    .map((f) => ({ key: f.name, hint: f.description.charAt(0).toLowerCase() + f.description.slice(1) }));
  return {
    validateInput: (input) => {
      for (const { key, hint } of ids) requireIdParam(input, key, hint);
    },
    inputNormalizer: (input) => {
      for (const { key, hint } of ids) input[key] = requireIdParam(input, key, hint);
    },
  };
}

const CONFIRM_ENTRY_TEXT = "__confirmEntryText";
const CONFIRM_ENTRY_TEXT_MAX = 200;

/** The activity an entry belongs to: the resource to harness_get it from and the id param naming it. */
export interface EntryOwner {
  resourceType: "incident" | "investigation";
  idParam: "incident_id" | "investigation_id";
}

/**
 * Approval prompt for deleting one entry (a key event, action item, root-cause theory, hypothesis or next
 * action) from an incident or investigation. Looks the entry up on its owner so the prompt quotes the
 * server's text for it rather than the caller's, and quotes the reason.
 */
export function removeEntryConfirm(
  owner: EntryOwner,
  noun: string,
  listField: string,
  idParam: string,
  textField: string,
): Pick<EndpointSpec, "confirmPrefetch" | "confirmNote"> {
  return {
    confirmPrefetch: async (ctx: PreflightContext) => {
      const { input } = ctx;
      const ownerId = input[owner.idParam];
      const entryId = input[idParam];
      if (typeof ownerId !== "string" || typeof entryId !== "string") return;
      const get: Record<string, unknown> = { [owner.idParam]: ownerId };
      for (const key of ["org_id", "project_id"]) if (input[key] !== undefined) get[key] = input[key];
      const record = await ctx.registry.dispatch(ctx.client, owner.resourceType, "get", get, ctx.signal);
      const entries: unknown[] = isRecord(record) && Array.isArray(record[listField]) ? record[listField] : [];
      const entry = entries.find((e) => isRecord(e) && e.id === entryId.trim());
      const text = isRecord(entry) ? entry[textField] : undefined;
      if (typeof text === "string" && text.trim()) input[CONFIRM_ENTRY_TEXT] = text.trim();
    },
    confirmNote: (input) => {
      const text = input[CONFIRM_ENTRY_TEXT];
      const what = typeof text === "string"
        ? `${noun} "${text.length > CONFIRM_ENTRY_TEXT_MAX ? `${text.slice(0, CONFIRM_ENTRY_TEXT_MAX)}…` : text}"`
        : `${noun} ${String(input[idParam])}`;
      const reason = isRecord(input.body) ? input.body.reason : undefined;
      const because = typeof reason === "string" && reason.trim() ? ` Reason: ${reason.trim()}` : "";
      return `Removes ${what} from ${owner.resourceType} ${String(input[owner.idParam])}.${because}`;
    },
  };
}
