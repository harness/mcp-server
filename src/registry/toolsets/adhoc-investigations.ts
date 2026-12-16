import type { ToolsetDefinition, BodySchema, EndpointSpec, ParamsSchema } from "../types.js";
import { buildBodyNormalized } from "../../utils/body-normalizer.js";
import {
  actionItemExtract,
  addRootCauseTheoryExtract,
  adhocInvestigationGetExtract,
  offsetListExtract,
  projectAdhocInvestigation,
  sessionSubscriptionExtract,
  slackThreadReplyExtract,
} from "../extractors.js";
import { MC_SCOPE } from "./scopes.js";
import {
  ACTION_ITEM_NULLABLE_FIELDS,
  addActionItemSchema,
  removeReasonSchema,
  theoryCitationFields,
  updateActionItemSchema,
} from "./incidents.js";

const BASE = "/gateway/ir/tp/api/v1/mc/adhoc-investigations";

/** Body field names are camelCase to match the Jackson-mapped Java DTOs. */
const startSchema: BodySchema = {
  description: "The investigation to start (StartAdhocInvestigationRequest)",
  fields: [
    { name: "question", type: "string", required: true, description: "The question to investigate, in the asker's words" },
    {
      name: "cosmosSessionId",
      type: "string",
      required: false,
      description: "Id of the Cosmos session that will work the investigation. Omit, with no slackThread, to hand "
        + "the investigation to the project's Cosmos agent",
    },
    {
      name: "slackThread",
      type: "object",
      required: false,
      description: "The Slack thread being answered. A thread has at most one investigation, so starting one for a "
        + "thread that has one returns it (created=false)",
      fields: [
        { name: "teamId", type: "string", required: true, description: "Slack team (workspace) id, e.g. T0123ABCD" },
        { name: "channelId", type: "string", required: true, description: "Slack channel id, e.g. C0123ABCD" },
        {
          name: "threadTs",
          type: "string",
          required: true,
          description: "ts of the thread's root message; for a top-level mention, the message's own ts",
        },
        { name: "permalink", type: "string", required: false, description: "https permalink to the thread's root message" },
      ],
    },
    {
      name: "startCosmosSession",
      type: "boolean",
      required: false,
      description: "false when the caller is an agent outside Cosmos that will work the investigation itself, so the "
        + "project's Cosmos agent isn't started for it. Defaults to true. Can't be false with a cosmosSessionId or "
        + "slackThread",
    },
  ],
};

const updateSchema: BodySchema = {
  description: "Fields to change (UpdateAdhocInvestigationRequest); omitted fields are unchanged, give at least one",
  fields: [
    {
      name: "findings",
      type: "string",
      required: false,
      description: "Markdown that replaces the whole findings: what's been established so far, with evidence links",
    },
    {
      name: "summary",
      type: "string",
      required: false,
      description: "Markdown that replaces the whole summary: the conclusion, for someone who skips the thread",
    },
    {
      name: "status",
      type: "string",
      required: false,
      description: "open or concluded. Concluding needs a summary, set before or in the same request",
    },
    {
      name: "cosmosSessionId",
      type: "string",
      required: false,
      description: "Id of the Cosmos session working the investigation; replaces any linked session",
    },
  ],
};

const addHypothesisSchema: BodySchema = {
  description: "Hypothesis to add (AddRootCauseTheoryRequest)",
  fields: [
    { name: "message", type: "string", required: true, description: "The candidate explanation" },
    {
      name: "status",
      type: "string",
      required: false,
      description: "Initial status: INVESTIGATING (default), CONFIRMED, or RULED_OUT",
    },
    {
      name: "confidence",
      type: "number",
      required: false,
      description: "Integer from 0 to 100. When omitted, CONFIRMED defaults to 95; INVESTIGATING and RULED_OUT default to 80",
    },
    {
      name: "relatedActivities",
      type: "array",
      required: false,
      description: "The deploys, PRs, alerts and other items the hypothesis rests on, shown as links under it. Any that "
        + "can't be found are returned in notLinked and the hypothesis is still added",
      itemType: "object",
      fields: theoryCitationFields,
    },
  ],
};

const updateHypothesisSchema: BodySchema = {
  description: "Parts of the hypothesis to change (UpdateRootCauseTheoryRequest). Omitted fields are unchanged; give at "
    + "least one of message, confidence, addRelatedActivities, removeRelatedActivities or clearRelatedActivities",
  fields: [
    { name: "message", type: "string", required: false, description: "The new hypothesis text" },
    { name: "confidence", type: "number", required: false, description: "Integer from 0 to 100" },
    {
      name: "addRelatedActivities",
      type: "array",
      required: false,
      description: "Items to cite in addition to the current ones. Items that can't be found are returned in notLinked",
      itemType: "object",
      fields: theoryCitationFields,
    },
    {
      name: "removeRelatedActivities",
      type: "array",
      required: false,
      description: "Current citations to drop, each as the type and id of the hypothesis's relatedActivities entry. Any "
        + "it doesn't cite are returned in notRemoved. An item can't be both added and removed",
      itemType: "object",
      fields: theoryCitationFields,
    },
    {
      name: "clearRelatedActivities",
      type: "boolean",
      required: false,
      description: "true to drop every current citation; with addRelatedActivities, replaces them. Can't be combined "
        + "with removeRelatedActivities",
    },
    { name: "reason", type: "string", required: false, description: "Why the hypothesis is being changed, in one sentence" },
  ],
};

const hypothesisStatusSchema: BodySchema = {
  description: "Concurrency check for a hypothesis status change (RootCauseTheoryStatusRequest)",
  fields: [
    {
      name: "expectedOldRcaSha",
      type: "string",
      required: true,
      description: "hypothesesSha from the most recent harness_get on the investigation",
    },
  ],
};

const slackReplySchema: BodySchema = {
  description: "The reply (PostSlackThreadReplyRequest)",
  fields: [
    { name: "text", type: "string", required: true, description: "Markdown reply. User mentions like <@U0123ABCD> work" },
  ],
};

const hypothesisParamsSchema: ParamsSchema = {
  fields: [
    { name: "theory_id", required: true, description: "Hypothesis id (hypotheses[].id from harness_get on the investigation)" },
  ],
};

const nextActionParamsSchema: ParamsSchema = {
  fields: [
    {
      name: "next_action_id",
      required: true,
      description: "Next action id (nextActions[].id from harness_get on the investigation)",
    },
  ],
};

const sessionSubscriptionParamsSchema: ParamsSchema = {
  fields: [
    { name: "cosmos_session_id", required: true, description: "The Cosmos session (agent) id" },
  ],
};

const AGENT_ACCOUNT_AUTHORSHIP =
  "Recorded as AI-generated only when the caller's credential is the project's bound Agent Account.";

const HYPOTHESIS_EDIT_RULES =
  "Only an INVESTIGATING hypothesis can be changed; when the caller's credential is the project's bound Agent "
  + "Account, only AI-generated ones.";

function hypothesisStatusAction(
  pathSuffix: "confirm" | "rule-out" | "undo",
  effect: string,
): EndpointSpec & { actionDescription: string } {
  return {
    method: "POST",
    path: `${BASE}/{investigationId}/hypotheses/{theoryId}/${pathSuffix}`,
    operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
    pathParams: { investigation_id: "investigationId", theory_id: "theoryId" },
    paramsSchema: hypothesisParamsSchema,
    bodyBuilder: buildBodyNormalized(),
    bodySchema: hypothesisStatusSchema,
    responseExtractor: adhocInvestigationGetExtract,
    actionDescription:
      `${effect} Pass theory_id via params and body.expectedOldRcaSha (hypothesesSha from the latest harness_get). `
      + "Fails if the hypotheses changed since that read: call harness_get again and retry with the new hypothesesSha. "
      + "Returns the updated investigation, including the new hypothesesSha.",
  };
}

const DESCRIPTION =
  "An AI SRE ad hoc investigation: an agent's record of answering a question, from a Slack thread or started in "
  + "AI SRE. People who weren't in the thread read the record, so keep it current as you work: findings (harness_update), "
  + "every cause you put forward as a hypothesis, every check you suggest a human take as a next action, and a summary "
  + "with status=concluded once the question is answered (status=open again if it picks up). Gated per account "
  + "on the ad hoc investigations feature.";

const DIAGNOSTIC_HINT =
  "Starting: from a Slack thread, harness_create with the question, slackThread and your cosmosSessionId; calling it "
  + "again for the same thread returns the same record (created=false), so call it for each new message. Without a "
  + "thread every create makes a new record, so create once and harness_get it afterwards. A record someone started in "
  + "AI SRE already exists: harness_get it by the publicId from the webhook, then harness_update cosmosSessionId to "
  + "your session id; nothing else links it to your session. To find your session's record, harness_list with "
  + "filters.cosmos_session_id. "
  + "Keeping it: findings and summary are replaced whole on each update. Add each candidate cause with "
  + "add_hypothesis, citing what it rests on; confirm or rule it out once the evidence settles it (ruled-out "
  + "hypotheses tell readers what was eliminated). Add each suggested check or fix with add_next_action; don't carry "
  + "out remediation yourself. If the thread continues after a gap, harness_get first: people may have changed the "
  + "record in AI SRE. "
  + "Slack: reply in the investigation's thread only with post_slack_reply, never another Slack tool, so the thread "
  + "hears from one bot; replies end with a link to the record. If a post fails, keep the answer on the record. "
  + "Incidents: when users are affected and the user agrees to an incident, call get_session_subscription and "
  + "subscribe before declaring, then add the standing hypotheses to the incident as root-cause theories and "
  + "conclude the investigation with a summary that names the incident.";

export const adhocInvestigationsToolset: ToolsetDefinition = {
  name: "adhoc_investigations",
  displayName: "AI-SRE Ad Hoc Investigations",
  description: "Harness AI-SRE ad hoc investigations — start, read, and keep an investigation's record: findings, "
    + "hypotheses, next actions, summary, and replies in its Slack thread",
  resources: [
    {
      resourceType: "adhoc_investigation",
      displayName: "Ad Hoc Investigation",
      description: DESCRIPTION,
      toolset: "adhoc_investigations",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["investigation_id"],
      searchAliases: ["investigation", "ad hoc investigation", "adhoc investigation", "slack investigation"],
      diagnosticHint: DIAGNOSTIC_HINT,
      compactItem: (item) => projectAdhocInvestigation(item, false),
      relatedResources: [
        {
          resourceType: "incident",
          relationship: "sibling",
          description: "Declare an incident once the user agrees one is warranted; it becomes the record from then on",
        },
      ],
      listFilterFields: [
        { name: "status", description: "Filter by status (multi-value)", enum: ["open", "concluded"] },
        { name: "cosmos_session_id", description: "Only the investigation linked to this Cosmos session id" },
        { name: "text", description: "Free-text search across the investigation's fields" },
        { name: "sort_direction", description: "Sort direction on creation time; defaults to DESC (newest first)", enum: ["ASC", "DESC"] },
      ],
      operations: {
        list: {
          method: "GET",
          path: BASE,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            status: "status",
            cosmos_session_id: "cosmosSessionId",
            // Listed before `text` so an explicit text filter wins if both are set.
            search_term: "text",
            text: "text",
            sort_direction: "sortDirection",
            page: "page",
            size: "pageSize",
          },
          responseExtractor: offsetListExtract,
          description: "List the project's ad hoc investigations, newest first. Items omit findings, hypotheses and "
            + "next actions; harness_get one for them",
        },
        get: {
          method: "GET",
          path: `${BASE}/{investigationId}`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { investigation_id: "investigationId" },
          responseExtractor: adhocInvestigationGetExtract,
          description: "Get an investigation by publicId, with its hypotheses, hypothesesSha and next actions",
        },
        create: {
          method: "POST",
          path: BASE,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: buildBodyNormalized(),
          bodySchema: startSchema,
          responseExtractor: adhocInvestigationGetExtract,
          description: "Start an investigation of a question. With a slackThread, returns the thread's investigation if it "
            + "has one (created=false), linking it to cosmosSessionId if given. Without one, every call creates an "
            + "investigation: for cosmosSessionId if given, for the caller to work itself if startCosmosSession is "
            + "false, or else handed to the project's Cosmos agent, which needs the project's Cosmos ad hoc "
            + "investigation integration",
        },
        update: {
          method: "PATCH",
          path: `${BASE}/{investigationId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId" },
          bodyBuilder: buildBodyNormalized(),
          bodySchema: updateSchema,
          responseExtractor: adhocInvestigationGetExtract,
          description: "Change an investigation's findings, summary, status or Cosmos session (merge-patch; each text "
            + "replaces the field's whole value). A summary from the project's Agent Account is recorded as AI-generated",
        },
      },
      executeActions: {
        add_hypothesis: {
          method: "POST",
          path: `${BASE}/{investigationId}/hypotheses`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId" },
          bodyBuilder: buildBodyNormalized(),
          bodySchema: addHypothesisSchema,
          responseExtractor: addRootCauseTheoryExtract,
          actionDescription:
            "Add a hypothesis (candidate explanation) to the investigation. "
            + AGENT_ACCOUNT_AUTHORSHIP
            + " If one with the same message exists, its citations are added to it instead (created=false), under the "
            + "same rules as update_hypothesis. Cited items that weren't found are returned in notLinked; those that "
            + "couldn't be checked in unverified, linked as cited. The response's theory.id identifies the hypothesis. "
            + "It doesn't include hypothesesSha, which the add changes, so harness_get before confirming, ruling out, "
            + "or undoing one.",
        },
        update_hypothesis: {
          method: "PATCH",
          path: `${BASE}/{investigationId}/hypotheses/{theoryId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId", theory_id: "theoryId" },
          paramsSchema: hypothesisParamsSchema,
          bodyBuilder: buildBodyNormalized(),
          bodySchema: updateHypothesisSchema,
          responseExtractor: addRootCauseTheoryExtract,
          actionDescription:
            "Change a hypothesis's message, confidence or cited items. Pass theory_id via params and only the parts "
            + "that change in the body. Citations not named in removeRelatedActivities are kept. To confirm or rule it "
            + "out, use confirm_hypothesis or rule_out_hypothesis. "
            + HYPOTHESIS_EDIT_RULES
            + " Returns the hypothesis as changed, with notLinked, unverified and notRemoved.",
        },
        remove_hypothesis: {
          method: "POST",
          path: `${BASE}/{investigationId}/hypotheses/{theoryId}/remove`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId", theory_id: "theoryId" },
          paramsSchema: hypothesisParamsSchema,
          bodyBuilder: buildBodyNormalized(),
          bodySchema: removeReasonSchema,
          responseExtractor: adhocInvestigationGetExtract,
          actionDescription:
            "Delete a hypothesis that is a duplicate or a mistake. Pass theory_id via params and body.reason. To keep "
            + "it on the record as excluded, use rule_out_hypothesis instead. "
            + HYPOTHESIS_EDIT_RULES
            + " Returns the updated investigation.",
        },
        confirm_hypothesis: hypothesisStatusAction("confirm", "Mark a hypothesis as confirmed."),
        rule_out_hypothesis: hypothesisStatusAction("rule-out", "Mark a hypothesis as ruled out."),
        undo_hypothesis_status: hypothesisStatusAction(
          "undo",
          "Return a confirmed or ruled-out hypothesis to INVESTIGATING.",
        ),
        add_next_action: {
          method: "POST",
          path: `${BASE}/{investigationId}/next-actions`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId" },
          bodyBuilder: buildBodyNormalized(),
          bodySchema: addActionItemSchema,
          responseExtractor: actionItemExtract,
          actionDescription:
            "Add a next action for the people following the investigation: a check to run or a fix to consider. "
            + AGENT_ACCOUNT_AUTHORSHIP
            + " Returns the next action with its id.",
        },
        update_next_action: {
          method: "PATCH",
          path: `${BASE}/{investigationId}/next-actions/{nextActionId}`,
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId", next_action_id: "nextActionId" },
          paramsSchema: nextActionParamsSchema,
          bodyBuilder: buildBodyNormalized({ keepNullFields: ACTION_ITEM_NULLABLE_FIELDS }),
          bodySchema: updateActionItemSchema,
          responseExtractor: actionItemExtract,
          actionDescription:
            "Change a next action's text, assignee or due date, or mark it complete or incomplete. Pass "
            + "next_action_id via params and only the parts that change in the body; a null assigneeHarnessUserId "
            + "or dueDate clears it. When the caller's credential is the project's bound Agent Account, it can "
            + "complete, assign or set the due date of any next action but change the text only of AI-generated "
            + "ones. Returns the next action as changed.",
        },
        remove_next_action: {
          method: "POST",
          path: `${BASE}/{investigationId}/next-actions/{nextActionId}/remove`,
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId", next_action_id: "nextActionId" },
          paramsSchema: nextActionParamsSchema,
          bodyBuilder: buildBodyNormalized(),
          bodySchema: removeReasonSchema,
          responseExtractor: adhocInvestigationGetExtract,
          actionDescription:
            "Delete a next action. Pass next_action_id via params and body.reason. When the caller's credential is the "
            + "project's bound Agent Account, only AI-generated ones can be removed. Returns the updated investigation.",
        },
        post_slack_reply: {
          method: "POST",
          path: `${BASE}/{investigationId}/slack-thread/replies`,
          // Visible to people outside AI SRE, so it prompts unless auto-approved.
          operationPolicy: { risk: "medium_write", retryPolicy: "do_not_retry" },
          pathParams: { investigation_id: "investigationId" },
          bodyBuilder: buildBodyNormalized(),
          bodySchema: slackReplySchema,
          responseExtractor: slackThreadReplyExtract,
          actionDescription:
            "Post a reply in the investigation's own Slack thread as Harness AI SRE, the bot the thread was started "
            + "with. Use only this to reply in the thread, never another Slack tool, so the thread hears from one bot. "
            + "The reply ends with a link to the investigation. Fails for an investigation with no Slack thread. "
            + "Returns the reply's ts and permalink, and truncated=true when it was too long for one Slack message.",
        },
        get_session_subscription: {
          method: "GET",
          path: `${BASE}/session-subscription`,
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: { cosmos_session_id: "cosmosSessionId" },
          paramsSchema: sessionSubscriptionParamsSchema,
          responseExtractor: sessionSubscriptionExtract,
          actionDescription:
            "Get the webhook subscription that sends changes to an incident your Cosmos session commands back to the "
            + "session: what people change, and key events AI SRE detects. Your own writes aren't sent. Subscribe "
            + "once, before declaring the incident, so no early update is missed. Pass cosmos_session_id via params; "
            + "no resource_id. Returns webhookId and a JSON Logic filter. 404s when the project has no Cosmos ad hoc "
            + "investigation integration, so the incident's updates won't reach the session.",
        },
      },
    },
  ],
};
