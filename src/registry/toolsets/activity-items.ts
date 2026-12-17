import type { BodySchema } from "../types.js";

/**
 * Body schemas shared by AI-SRE activities that carry the same backend DTOs: incidents
 * (root-cause theories, action items) and ad hoc investigations (hypotheses, next actions).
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
      + "<repository identifier>#<PR number> for a repository in the project's Harness Code "
      + "(e.g. checkout-service#42). Anything else, such as a pipeline execution, build, feature flag, "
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

/** AddActionItemRequest: an incident's action item or an ad hoc investigation's next action. */
export const addActionItemSchema: BodySchema = {
  description: "Item to add (AddActionItemRequest)",
  fields: [
    { name: "value", type: "string", required: true, description: "What needs to be done, as a short imperative sentence" },
    { name: "details", type: "string", required: false, description: "More detail on the item" },
    { name: "assigneeHarnessUserId", type: "string", required: false, description: "Harness user id of the person to assign it to" },
    { name: "dueDate", type: "number", required: false, description: "Epoch milliseconds when it's due" },
  ],
};

/** UpdateActionItemRequest: an incident's action item or an ad hoc investigation's next action. */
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
