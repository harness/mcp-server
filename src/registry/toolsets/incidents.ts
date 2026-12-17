import type { ToolsetDefinition, BodySchema, EndpointSpec, ParamsSchema, PreflightContext } from "../types.js";
import { buildBodyNormalized } from "../../utils/body-normalizer.js";
import {
  actionItemExtract,
  addRootCauseTheoryExtract,
  incidentGetExtract,
  keyEventExtract,
  offsetListExtract,
  passthrough,
  projectIncident,
  transcriptGetExtract,
  transcriptListExtract,
} from "../extractors.js";
import { MC_SCOPE } from "./scopes.js";
import { isRecord } from "../../utils/type-guards.js";

/**
 * Compact an incident list item. The list response carries the same multi-KB
 * keyEvents / rootCauseTheories arrays and narrative summary as the detail view;
 * the generic key whitelist would also drop the identifying `prettyId` (not an
 * *Id/Identifier suffix) and the `severity`/`impactedServices` fields an agent
 * needs. This keeps the identity and replaces the heavy timelines with counts.
 * Full timelines and summaries remain available via harness_get.
 */
function compactIncident(item: Record<string, unknown>): Record<string, unknown> {
  return projectIncident(item, false);
}

/**
 * The normalized body. An omitted body becomes {} so the registry still checks the bodySchema's required
 * fields locally; it only validates a body that exists, and would otherwise send the call without them.
 */
function buildIncidentBody(input: Record<string, unknown>): unknown {
  return buildBodyNormalized()(input) ?? {};
}

/** Merge-patch update: a null in customFields clears that field, so keep it. */
function buildIncidentUpdateBody(input: Record<string, unknown>): unknown {
  return buildBodyNormalized({ preserveFields: ["customFields"] })(input) ?? {};
}

/**
 * Body field names are camelCase to match the Jackson-mapped Java DTOs
 * (CreateIncidentRequest / UpdateIncidentRequest) — no @JsonProperty overrides,
 * so the wire format is the field name verbatim.
 */
const incidentCreateSchema: BodySchema = {
  description: "New incident details (CreateIncidentRequest)",
  fields: [
    {
      name: "templateShortId",
      type: "string",
      required: true,
      description: "Short ID of the incident template to instantiate from: an incident_type's shortId (harness_list(resource_type='incident_type'))",
    },
    { name: "title", type: "string", required: true, description: "Incident title" },
    { name: "summary", type: "string", required: false, description: "Free-text summary of the incident" },
    {
      name: "severity",
      type: "string",
      required: false,
      description: "Severity option id: 0 (SEV0: Critical), 1 (SEV1: Major), 2 (SEV2: Moderate), 3 (SEV3: Minor), 4 (SEV4: Cosmetic)",
    },
    { name: "impactedServices", type: "array", required: false, description: "Identifiers of impacted services", itemType: "string" },
    { name: "environments", type: "array", required: false, description: "Affected environments", itemType: "string" },
    { name: "commanderHarnessUserId", type: "string", required: false, description: "Harness user ID of the incident commander" },
    { name: "videoConferenceLink", type: "string", required: false, description: "URL to the incident video conference" },
    { name: "slackChannelUrl", type: "string", required: false, description: "URL to the incident Slack channel" },
    { name: "reportedAtTimestamp", type: "number", required: false, description: "Epoch-millis time the incident was reported" },
    {
      name: "customFields",
      type: "object",
      required: false,
      description:
        "Template fields without a typed property, keyed by field id. harness_get(resource_type='incident_type') lists each field's type, options, and whether it's required; every required custom field without a default must be set here, or the create fails listing the missing ones. A select takes an option id or label, a multi-select an array of them, and a person a Harness user id; other types take the value a read returns.",
    },
    {
      name: "cosmosSessionId",
      type: "string",
      required: false,
      description:
        "Your Cosmos session (agent) id, when your session declares the incident and will keep it current. AI SRE then leaves the incident's summary and root cause analysis to the session instead of generating its own. A session declares one incident: a repeat create with the same session returns the incident it already created instead of a second one. If that first create is still running, the repeat gets a 409; retry shortly.",
    },
    {
      name: "sourceActivityId",
      type: "string",
      required: false,
      description:
        "prettyId (e.g. INV_proj-12) of the activity in the same project the incident is declared from, such as an ad hoc investigation. The incident is linked to it.",
    },
  ],
};

const incidentUpdateSchema: BodySchema = {
  description: "Incident fields to update (UpdateIncidentRequest — merge-patch, all optional)",
  fields: [
    { name: "title", type: "string", required: false, description: "Incident title" },
    { name: "summary", type: "string", required: false, description: "Free-text summary of the incident" },
    {
      name: "severity",
      type: "string",
      required: false,
      description: "Severity option id: 0 (SEV0: Critical), 1 (SEV1: Major), 2 (SEV2: Moderate), 3 (SEV3: Minor), 4 (SEV4: Cosmetic)",
    },
    { name: "status", type: "string", required: false, description: "Incident status (new, investigating, fixing, monitoring, closed)" },
    { name: "impactedServices", type: "array", required: false, description: "Identifiers of impacted services", itemType: "string" },
    { name: "environments", type: "array", required: false, description: "Affected environments", itemType: "string" },
    { name: "commanderHarnessUserId", type: "string", required: false, description: "Harness user ID of the incident commander" },
    { name: "videoConferenceLink", type: "string", required: false, description: "URL to the incident video conference" },
    {
      name: "customFields",
      type: "object",
      required: false,
      description:
        "Per-key merge-patch over the incident type's fields without a typed property, keyed by field id (schema: harness_get(resource_type='incident_type')). Omitted keys are unchanged; null clears a field, except a required one. Values take the same shapes as create, including what a read returns.",
    },
    {
      name: "cosmosSessionId",
      type: "string",
      required: false,
      description:
        "Your Cosmos session (agent) id, to take a new incident that AI SRE offered your session (an incident.created webhook started it). AI SRE then leaves the incident's summary and root cause analysis to the session instead of generating its own. Only a pending offer can be taken, a session runs one incident, and an incident's session can't be changed or cleared. Repeating the session the incident already has is a no-op.",
    },
  ],
};

const theoryCitationFields: BodySchema["fields"] = [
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
      + "<repository identifier>#<PR number> for a repository in the incident's project's Harness Code "
      + "(e.g. checkout-service#42). Anything else, such as a pipeline execution, build, feature flag, "
      + "ticket or status page, by its web URL",
  },
];

const addRootCauseTheorySchema: BodySchema = {
  description: "Root-cause theory to add (AddRootCauseTheoryRequest)",
  fields: [
    { name: "message", type: "string", required: true, description: "The root-cause theory text" },
    {
      name: "status",
      type: "string",
      required: false,
      description: "Initial theory status: INVESTIGATING (default), CONFIRMED, or RULED_OUT",
    },
    {
      name: "confidence",
      type: "number",
      required: false,
      description:
        "Integer from 0 to 100. When omitted, CONFIRMED defaults to 95; INVESTIGATING and RULED_OUT default to 80",
    },
    {
      name: "relatedActivities",
      type: "array",
      required: false,
      description:
        "Items the theory cites, shown as links under it. Each is checked against the incident's project; "
        + "any that can't be found are returned in notLinked and the theory is still added. The items on a "
        + "CONFIRMED theory are recorded as the incident's cause.",
      itemType: "object",
      fields: theoryCitationFields,
    },
  ],
};

const updateRootCauseTheorySchema: BodySchema = {
  description:
    "Parts of the theory to change (UpdateRootCauseTheoryRequest). Omitted fields are unchanged; give at least "
    + "one of message, confidence, addRelatedActivities, removeRelatedActivities or clearRelatedActivities",
  fields: [
    { name: "message", type: "string", required: false, description: "The new theory text" },
    { name: "confidence", type: "number", required: false, description: "Integer from 0 to 100" },
    {
      name: "addRelatedActivities",
      type: "array",
      required: false,
      description:
        "Items to cite in addition to the current ones. Items that can't be found are returned in notLinked",
      itemType: "object",
      fields: theoryCitationFields,
    },
    {
      name: "removeRelatedActivities",
      type: "array",
      required: false,
      description:
        "Current citations to drop, each as the type and id of the theory's relatedActivities entry. Any the "
        + "theory doesn't cite are returned in notRemoved. An item can't be both added and removed",
      itemType: "object",
      fields: theoryCitationFields,
    },
    {
      name: "clearRelatedActivities",
      type: "boolean",
      required: false,
      description:
        "true to drop every current citation; with addRelatedActivities, replaces them. Can't be combined with "
        + "removeRelatedActivities",
    },
    { name: "reason", type: "string", required: false, description: "Why the theory is being changed" },
  ],
};

const removeRootCauseTheorySchema: BodySchema = {
  description: "Why the theory is being removed (RemoveRootCauseTheoryRequest)",
  fields: [
    { name: "reason", type: "string", required: true, description: "Why the theory no longer holds" },
  ],
};

const rootCauseTheoryParamsSchema: ParamsSchema = {
  fields: [
    { name: "theory_id", required: true, description: "Root-cause theory id (rootCauseTheories[].id from harness_get on the incident)" },
  ],
};

const transcriptGetParamsSchema: ParamsSchema = {
  fields: [
    { name: "incident_id", required: true, description: "Incident prettyId the meeting belongs to, e.g. INC-123" },
    { name: "cursor", required: false, description: "pagination.next_cursor from the previous page; omit for the first page" },
    { name: "size", required: false, description: "Sentences per page; the server caps it (100 by default)" },
  ],
};

const THEORY_EDIT_RULES =
  "Only an INVESTIGATING theory can be changed; CONFIRMED and RULED_OUT theories can't. When the caller's "
  + "credential is the project's bound Agent Account, only AI-generated theories can be changed. Theories "
  + "not named are left as they are.";

const rootCauseTheoryStatusSchema: BodySchema = {
  description: "Concurrency check for a root-cause theory status change (RootCauseTheoryStatusRequest)",
  fields: [
    {
      name: "expectedOldRcaSha",
      type: "string",
      required: true,
      description: "rootCauseTheoriesSha from the most recent harness_get on the incident",
    },
  ],
};

const DETECTORS_NOTE =
  "AI SRE's detectors already record key events and action items from the incident's conversation (Slack, "
  + "meeting transcripts), so add what they missed and fix what they got wrong rather than re-recording "
  + "what was said.";

const keyEventTimestampDescription = "Epoch-millis time it happened";

const addKeyEventSchema: BodySchema = {
  description: "Key event to add (AddKeyEventRequest)",
  fields: [
    { name: "details", type: "string", required: true, description: "What happened" },
    { name: "timestamp", type: "number", required: false, description: `${keyEventTimestampDescription}; defaults to now` },
  ],
};

const updateKeyEventSchema: BodySchema = {
  description:
    "Parts of the key event to change (UpdateKeyEventRequest). Omitted fields are unchanged; give at least one",
  fields: [
    { name: "details", type: "string", required: false, description: "What happened" },
    { name: "timestamp", type: "number", required: false, description: keyEventTimestampDescription },
  ],
};

const removeKeyEventSchema: BodySchema = {
  description: "Why the key event is being removed (RemoveKeyEventRequest)",
  fields: [
    { name: "reason", type: "string", required: true, description: "Why the key event is wrong" },
  ],
};

const keyEventParamsSchema: ParamsSchema = {
  fields: [
    { name: "key_event_id", required: true, description: "Key event id (keyEvents[].id from harness_get on the incident)" },
  ],
};

const KEY_EVENT_EDIT_RULES =
  "When the caller's credential is the project's bound Agent Account, only AI-generated key events "
  + "(aiGenerated) can be changed, not ones a person wrote.";

const addActionItemSchema: BodySchema = {
  description: "Action item to add (AddActionItemRequest)",
  fields: [
    { name: "value", type: "string", required: true, description: "What needs to be done" },
    { name: "details", type: "string", required: false, description: "More detail on the action item" },
    { name: "assigneeHarnessUserId", type: "string", required: false, description: "Harness user ID of the person to assign the action item to" },
    { name: "dueDate", type: "number", required: false, description: "Epoch-millis time the action item is due" },
  ],
};

const updateActionItemSchema: BodySchema = {
  description:
    "Parts of the action item to change (UpdateActionItemRequest). Omitted fields are unchanged; give at least one",
  fields: [
    { name: "value", type: "string", required: false, description: "What needs to be done" },
    { name: "details", type: "string", required: false, description: "More detail; an empty string clears it" },
    { name: "complete", type: "boolean", required: false, description: "Whether the action item is done" },
    { name: "assigneeHarnessUserId", type: "string", required: false, description: "Harness user ID of the person to assign the action item to; null unassigns it" },
    { name: "dueDate", type: "number", required: false, description: "Epoch-millis time the action item is due; null clears it" },
  ],
};

/** The normalized body, keeping an explicit null on the fields where null clears the value. */
function buildUpdateActionItemBody(input: Record<string, unknown>): unknown {
  return buildBodyNormalized({ preserveFields: ["assigneeHarnessUserId", "dueDate"] })(input) ?? {};
}

const removeActionItemSchema: BodySchema = {
  description: "Why the action item is being removed (RemoveActionItemRequest)",
  fields: [
    { name: "reason", type: "string", required: true, description: "Why the action item is wrong" },
  ],
};

const actionItemParamsSchema: ParamsSchema = {
  fields: [
    { name: "action_item_id", required: true, description: "Action item id (actionItems[].id from harness_get on the incident)" },
  ],
};

const CONFIRM_ENTRY_TEXT = "__confirmEntryText";
const CONFIRM_ENTRY_TEXT_MAX = 200;

/**
 * Approval prompt for deleting one entry (key event, action item or root-cause theory) from an incident.
 * Looks the entry up on the incident so the prompt says which one is going, and quotes the reason.
 */
function removeEntryConfirm(
  noun: string,
  listField: "keyEvents" | "actionItems" | "rootCauseTheories",
  idParam: string,
  textField: "details" | "value" | "message",
): Pick<EndpointSpec, "confirmPrefetch" | "confirmNote"> {
  return {
    confirmPrefetch: async (ctx: PreflightContext) => {
      const { input } = ctx;
      const entryId = input[idParam];
      if (typeof input.incident_id !== "string" || typeof entryId !== "string") return;
      const get: Record<string, unknown> = { incident_id: input.incident_id };
      for (const key of ["org_id", "project_id"]) if (input[key] !== undefined) get[key] = input[key];
      const incident = await ctx.registry.dispatch(ctx.client, "incident", "get", get, ctx.signal);
      const entries: unknown[] = isRecord(incident) && Array.isArray(incident[listField]) ? incident[listField] : [];
      const entry = entries.find((e) => isRecord(e) && e.id === entryId);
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
      return `Removes ${what} from incident ${String(input.incident_id)}.${because}`;
    },
  };
}

function rootCauseTheoryStatusAction(
  pathSuffix: "confirm" | "rule-out" | "undo",
  effect: string,
): EndpointSpec & { actionDescription: string } {
  return {
    method: "POST",
    path: `/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/root-cause-theories/{theoryId}/${pathSuffix}`,
    operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
    pathParams: { incident_id: "incidentId", theory_id: "theoryId" },
    paramsSchema: rootCauseTheoryParamsSchema,
    bodyBuilder: buildIncidentBody,
    bodySchema: rootCauseTheoryStatusSchema,
    responseExtractor: incidentGetExtract,
    actionDescription:
      `${effect} Pass theory_id via params and body.expectedOldRcaSha from the latest harness_get. `
      + "Fails if the incident's root-cause theories changed since that read: call harness_get again and retry "
      + "with the new rootCauseTheoriesSha. Returns the updated incident, including the new rootCauseTheoriesSha.",
  };
}

export const incidentsToolset: ToolsetDefinition = {
  name: "incidents",
  displayName: "AI-SRE Incidents",
  description: "Harness AI-SRE incident-management — list, inspect, create, update, and close incidents, manage their root-cause theories, and correct their key events and action items",
  resources: [
    {
      resourceType: "incident",
      displayName: "Incident",
      description: "AI-SRE incident-management entity. Supports list/get/create/update plus close and "
        + "root-cause theory actions (add, update, remove, confirm, rule out, undo), plus key event and action "
        + "item actions. "
        + "This entity carries current state only — the incident's history (runbook runs, pages, notes, status "
        + "changes) is a separate resource: harness_list(resource_type='activity_timeline', "
        + "filters={activity_id: <prettyId>}). An empty keyEvents here does not mean nothing happened.",
      toolset: "incidents",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["incident_id"],
      compactItem: compactIncident,
      relatedResources: [
        {
          resourceType: "activity_timeline",
          relationship: "child",
          description: "Chronological event stream for this incident; list it with filters.activity_id = the incident prettyId",
        },
        {
          resourceType: "incident_type",
          relationship: "parent",
          description: "The incident template an incident is created from; its shortId is create's templateShortId",
        },
        {
          resourceType: "incident_transcript",
          relationship: "child",
          description: "Meeting transcripts; incident get lists the newest 100 descriptors under `transcripts` ([] = no meetings) and the total under `transcriptCount`. If the field is absent, or transcriptCount exceeds the list, list them with harness_list(incident_transcript)",
        },
      ],
      listFilterFields: [
        { name: "status", description: "Filter by incident status (multi-value). Matching is case-insensitive, but responses return status uppercase (e.g. CLOSED) — compare case-insensitively when post-filtering results", enum: ["new", "investigating", "fixing", "monitoring", "closed"] },
        { name: "severity", description: "Filter by severity option id (multi-value). 0 is the most severe (SEV0: Critical) through 4 (SEV4: Cosmetic)", enum: ["0", "1", "2", "3", "4"] },
        { name: "impacted_service", description: "Filter by impacted service (multi-value). Validated against the project's registered services — an unrecognized value returns an error, not an empty list" },
        { name: "environment", description: "Filter by environment (multi-value). Validated against the project's registered environments, so it is not free text — an unrecognized value returns an error, not an empty list" },
        { name: "commander", description: "Filter by incident commander (multi-value). Validated against the project's users — an unrecognized value returns an error, not an empty list" },
        { name: "text", description: "Free-text search across incident fields" },
        { name: "reported_after", description: "Only incidents reported after this time (ISO-8601)" },
        { name: "reported_before", description: "Only incidents reported before this time (ISO-8601)" },
        { name: "sort_field", description: "Field to sort by", enum: ["REPORTED_AT", "SEVERITY", "STATUS"] },
        { name: "sort_direction", description: "Sort direction", enum: ["ASC", "DESC"] },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incidents",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            status: "status",
            severity: "severity",
            impacted_service: "impactedService",
            environment: "environment",
            commander: "commander",
            // harness_search and harness_list's top-level search_term both arrive as
            // `search_term`; without this mapping they were silently dropped and the
            // backend returned an unfiltered page that the caller read as matches.
            // Listed before `text` so an explicit text filter wins if both are set.
            search_term: "text",
            text: "text",
            reported_after: "reportedAfter",
            reported_before: "reportedBefore",
            sort_field: "sortField",
            sort_direction: "sortDirection",
            page: "page",
            size: "pageSize",
          },
          responseExtractor: offsetListExtract,
          description: "List incidents with filtering by status, severity, service, environment, commander, and text",
        },
        get: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { incident_id: "incidentId" },
          responseExtractor: incidentGetExtract,
          description: "Get incident details by ID",
        },
        create: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          bodyBuilder: buildIncidentBody,
          responseExtractor: incidentGetExtract,
          description: "Create a new incident from a template",
          bodySchema: incidentCreateSchema,
        },
        update: {
          method: "PATCH",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId" },
          bodyBuilder: buildIncidentUpdateBody,
          responseExtractor: incidentGetExtract,
          description: "Update an incident (merge-patch; only provided fields change)",
          bodySchema: incidentUpdateSchema,
        },
      },
      executeActions: {
        close: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/close",
          // low_write: bodyless, reversible state transition (status can be moved
          // back via update). Keeps it out of the "risky action requires bodySchema"
          // contract, which a no-body action cannot satisfy.
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId" },
          // No bodyBuilder — this is a bodyless POST. The dispatcher omits the
          // body entirely when bodyBuilder is absent.
          responseExtractor: incidentGetExtract,
          actionDescription: "Close an incident (transitions status to closed).",
        },
        add_root_cause_theory: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/root-cause-theories",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId" },
          bodyBuilder: buildIncidentBody,
          bodySchema: addRootCauseTheorySchema,
          responseExtractor: addRootCauseTheoryExtract,
          actionDescription:
            "Add a root-cause theory to an incident. Authorship is decided from the caller's Harness credential, "
            + "not a body field: the theory is AI-generated only when that credential is the project's bound "
            + "Agent Account service account. Every other caller, including another agent, is recorded as "
            + "human-authored. status applies to a theory being created. Sending RULED_OUT here does not rule "
            + "out a theory that already exists; use rule_out_root_cause_theory for that. If a theory with the "
            + "same message already exists, no duplicate is created: the cited items are added to the existing "
            + "theory, which is returned with created=false and its status and confidence left unchanged. Adding "
            + "items to that theory follows the same rules as update_root_cause_theory: it must be INVESTIGATING "
            + "and, for an Agent Account caller, AI-generated; re-sending items it already cites succeeds. Cited "
            + "items that weren't found are returned in notLinked and aren't linked; those that couldn't be "
            + "checked, have no activity in the incident's project, or whose URL isn't the cited type are "
            + "returned in unverified and are linked as cited. The response's theory.id identifies the theory "
            + "for later status changes. The response does not include rootCauseTheoriesSha, and an add that "
            + "changes the theories (a new theory, or new citations on an existing one) changes it, so call "
            + "harness_get before confirming, ruling out, or undoing a theory.",
        },
        update_root_cause_theory: {
          method: "PATCH",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/root-cause-theories/{theoryId}",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", theory_id: "theoryId" },
          paramsSchema: rootCauseTheoryParamsSchema,
          bodyBuilder: buildIncidentBody,
          bodySchema: updateRootCauseTheorySchema,
          responseExtractor: addRootCauseTheoryExtract,
          actionDescription:
            "Change a root-cause theory's message, confidence or cited items. Pass theory_id via params and only "
            + "the parts that change in the body. Citations not named in removeRelatedActivities are kept; name "
            + "one to remove by the type and id of its relatedActivities entry from harness_get. To confirm a "
            + "theory, use confirm_root_cause_theory. "
            + THEORY_EDIT_RULES
            + " Returns the theory as changed, with notLinked and unverified as for add_root_cause_theory, and "
            + "notRemoved for removeRelatedActivities items the theory doesn't cite.",
        },
        remove_root_cause_theory: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/root-cause-theories/{theoryId}/remove",
          // Deletes the theory with no undo, so it prompts (or needs confirm: true) like any delete.
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", theory_id: "theoryId" },
          paramsSchema: rootCauseTheoryParamsSchema,
          bodyBuilder: buildIncidentBody,
          bodySchema: removeRootCauseTheorySchema,
          ...removeEntryConfirm("root-cause theory", "rootCauseTheories", "theory_id", "message"),
          responseExtractor: incidentGetExtract,
          actionDescription:
            "Delete a root-cause theory that is wrong or superseded. Pass theory_id via params and body.reason. "
            + "To keep a theory on record as excluded, use rule_out_root_cause_theory instead. "
            + THEORY_EDIT_RULES
            + " Returns the updated incident.",
        },
        add_key_event: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/key-events",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId" },
          bodyBuilder: buildIncidentBody,
          bodySchema: addKeyEventSchema,
          responseExtractor: keyEventExtract,
          actionDescription:
            "Add a key event to an incident's timeline. " + DETECTORS_NOTE + " The key event is AI-generated "
            + "when the caller's credential is the project's bound Agent Account, and otherwise recorded as "
            + "written by the caller. Returns the key event with its id.",
        },
        update_key_event: {
          method: "PATCH",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/key-events/{keyEventId}",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", key_event_id: "keyEventId" },
          paramsSchema: keyEventParamsSchema,
          bodyBuilder: buildIncidentBody,
          bodySchema: updateKeyEventSchema,
          responseExtractor: keyEventExtract,
          actionDescription:
            "Change a key event's details or time. Pass key_event_id via params and only the parts that "
            + "change in the body. " + KEY_EVENT_EDIT_RULES + " Returns the key event as changed.",
        },
        remove_key_event: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/key-events/{keyEventId}/remove",
          // Deletes the key event with no undo, so it prompts (or needs confirm: true) like any delete.
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", key_event_id: "keyEventId" },
          paramsSchema: keyEventParamsSchema,
          bodyBuilder: buildIncidentBody,
          bodySchema: removeKeyEventSchema,
          ...removeEntryConfirm("key event", "keyEvents", "key_event_id", "details"),
          responseExtractor: incidentGetExtract,
          actionDescription:
            "Delete a wrong key event from an incident's timeline. Pass key_event_id via params and body.reason. "
            + KEY_EVENT_EDIT_RULES + " Returns the updated incident.",
        },
        add_action_item: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/action-items",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId" },
          bodyBuilder: buildIncidentBody,
          bodySchema: addActionItemSchema,
          responseExtractor: actionItemExtract,
          actionDescription:
            "Add an action item to an incident. " + DETECTORS_NOTE + " The action item is AI-generated when the "
            + "caller's credential is the project's bound Agent Account. Returns the action item with its id.",
        },
        update_action_item: {
          method: "PATCH",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/action-items/{actionItemId}",
          operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", action_item_id: "actionItemId" },
          paramsSchema: actionItemParamsSchema,
          bodyBuilder: buildUpdateActionItemBody,
          bodySchema: updateActionItemSchema,
          responseExtractor: actionItemExtract,
          actionDescription:
            "Change an action item's text, assignee or due date, or mark it complete or incomplete. Pass "
            + "action_item_id via params and only the parts that change in the body. Any caller can mark any action "
            + "item complete or incomplete, assign it, or set its due date. Action items from the incident's template "
            + "can only be marked complete or incomplete, and when the caller's credential is the project's bound "
            + "Agent Account, only AI-generated action items (aiGenerated) can have their text changed. Returns the "
            + "action item as changed.",
        },
        remove_action_item: {
          method: "POST",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/action-items/{actionItemId}/remove",
          // Deletes the action item with no undo, so it prompts (or needs confirm: true) like any delete.
          operationPolicy: { risk: "destructive", retryPolicy: "do_not_retry" },
          pathParams: { incident_id: "incidentId", action_item_id: "actionItemId" },
          paramsSchema: actionItemParamsSchema,
          bodyBuilder: buildIncidentBody,
          bodySchema: removeActionItemSchema,
          ...removeEntryConfirm("action item", "actionItems", "action_item_id", "value"),
          responseExtractor: incidentGetExtract,
          actionDescription:
            "Delete a wrong action item from an incident. Pass action_item_id via params and body.reason. "
            + "Action items from the incident's template can't be removed, and when the caller's credential is "
            + "the project's bound Agent Account, only AI-generated action items (aiGenerated) can. "
            + "Returns the updated incident.",
        },
        confirm_root_cause_theory: rootCauseTheoryStatusAction(
          "confirm",
          "Mark a root-cause theory as the confirmed root cause.",
        ),
        rule_out_root_cause_theory: rootCauseTheoryStatusAction(
          "rule-out",
          "Mark a root-cause theory as ruled out.",
        ),
        undo_root_cause_theory_status: rootCauseTheoryStatusAction(
          "undo",
          "Return a confirmed or ruled-out root-cause theory to INVESTIGATING.",
        ),
      },
    },
    {
      resourceType: "incident_type",
      displayName: "Incident Type",
      description: "An AI-SRE incident template. Its shortId is the templateShortId an incident create takes. "
        + "List the project's types to pick one; get a type for its field schema (severity options, custom fields "
        + "with their types, options, and which are required) before filling a create. Fields with custom: true are "
        + "the ones an incident's customFields holds.",
      toolset: "incidents",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["incident_type_id"],
      operations: {
        list: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incident-types",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          queryParams: {
            page: "page",
            size: "pageSize",
          },
          responseExtractor: offsetListExtract,
          description: "List the project's incident types (templates)",
        },
        get: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incident-types/{shortId}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { incident_type_id: "shortId" },
          responseExtractor: passthrough,
          description: "Get an incident type's field schema by its shortId",
        },
      },
    },
    {
      resourceType: "incident_transcript",
      displayName: "Incident Transcript",
      description:
        "A recorded meeting transcript attached to an incident (one per meeting); read-only, written by the meeting "
        + "recorder. harness_list (incident_id filter) returns metadata only, newest first: meeting id, URL, "
        + "provider, state, timestamps, sentence count. harness_get adds one page of sentences (params.cursor, params.size). "
        + "Sentence startTime/endTime are seconds from the start of the recording, not epoch times; createdAt "
        + "(epoch ms) + startTime*1000 approximates wall-clock time.",
      toolset: "incidents",
      scope: "project",
      scopeParams: MC_SCOPE,
      identifierFields: ["incident_id", "transcript_id"],
      searchAliases: ["meeting transcript", "incident call transcript", "incident meeting"],
      diagnosticHint:
        "List transcripts with harness_list(resource_type='incident_transcript', filters={incident_id:'INC-123'}), then "
        + "read one with harness_get(resource_type='incident_transcript', resource_id=<meetingId>, params={incident_id:'INC-123'}). "
        + "Follow pagination.next_cursor (pass it as params.cursor) until has_more is false; the server caps "
        + "params.size (100 by default), and a page can run slightly over it so sentences sharing a start time stay together. An unfinished meeting "
        + "(state IN_CALL) may have a partial transcript.",
      relatedResources: [
        { resourceType: "incident", relationship: "parent", description: "The incident the meeting belongs to" },
      ],
      listFilterFields: [
        { name: "incident_id", required: true, description: "Incident prettyId whose transcripts to list, e.g. INC-123" },
      ],
      operations: {
        list: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/transcripts",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { incident_id: "incidentId" },
          queryParams: { page: "page", size: "pageSize" },
          responseExtractor: transcriptListExtract,
          skipCompact: true,
          description: "List an incident's meeting transcripts, metadata only, newest first (requires incident_id)",
        },
        get: {
          method: "GET",
          path: "/gateway/ir/tp/api/v1/mc/incidents/{incidentId}/transcripts/{meetingId}",
          operationPolicy: { risk: "read", retryPolicy: "safe" },
          pathParams: { incident_id: "incidentId", transcript_id: "meetingId" },
          queryParams: { cursor: "cursor", size: "pageSize" },
          paramsSchema: transcriptGetParamsSchema,
          responseExtractor: transcriptGetExtract,
          description:
            "Get a transcript's metadata and one page of sentences ordered by start time. Pass incident_id via "
            + "params; use params.cursor / params.size to page.",
        },
      },
    },
  ],
};
