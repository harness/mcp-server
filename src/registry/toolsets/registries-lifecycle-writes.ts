/**
 * Body validation and safety checks for lifecycle rule writes (create, update, enable, disable).
 *
 * A rule deletes versions only when all three hold: action is DELETE, it is enabled, and it has a
 * schedule. The backend enables every new rule and gives no way to create one disabled, so:
 *  - create rejects a DELETE rule that has a schedule (it would run before anyone dry-ran it);
 *  - a write that turns on either switch of a DELETE rule (enabled, or a schedule) needs a successful
 *    dry run of the rule since it last changed, and may not change what the rule selects in the same
 *    call;
 *  - an enabled, scheduled DELETE rule must be disabled before what it selects can change.
 *
 * The PATCH has no conditional-update parameter, so the checks above run on a snapshot that a
 * concurrent write can change before this one lands. The preflight therefore sends the PATCH itself
 * and checks the rule it produced: if that rule deletes on a schedule but its selection is not the
 * one the checks (and the dry run) saw, the rule is disabled at once and the call fails. Every write
 * checks the state it produced, so the last write to land always leaves a checked state.
 *
 * Only the scope that owns a rule can change it. From a child scope the backend applies only `applyTo`
 * (that scope's registries), ignores the other fields and does not bump `updatedAt`, so a dry run
 * cannot tell such a change happened; those calls fail here.
 */
import type { BodyFieldSpec, BodySchema, PreflightContext } from "../types.js";
import { isRecord } from "../../utils/type-guards.js";
import { encodePathSegment } from "../../utils/path.js";
import { re2SubsetError } from "../../utils/re2-subset.js";

export const LIFECYCLE_ACTIONS = ["DELETE", "PROTECT"];
const APPLY_TO_MODES = ["EXPLICIT", "ALL_IN_SCOPE"];
const CRITERIA_TYPES = ["KEEP_LAST_N", "AGE_BASED", "UNUSED_FOR"];
const CRITERIA_UNITS = ["DAYS", "MONTHS", "YEARS"];
const MAX_RULE_NAME_LENGTH = 256;
const RULES_PATH = "/har/api/v3/lifecycle/rules";
const DRY_RUN_LOOKUP_SIZE = 100;
/** Executions are listed newest first; stop paging after this many pages and treat the dry run as missing. */
const DRY_RUN_LOOKUP_MAX_PAGES = 10;
/** A successful dry run older than this does not count when activating a DELETE rule. */
export const DRY_RUN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const RULE_FIELDS = ["name", "description", "action", "applyTo", "criteria", "filterConfig", "packageType", "schedule"];
/** Fields that change which versions a rule selects. */
const SELECTION_FIELDS = ["action", "applyTo", "criteria", "filterConfig", "packageType"];
/** Filter keys across the DOCKER, MAVEN, HUGGINGFACE and generic LifecycleRuleFilterConfigV3 variants. */
const FILTER_PATTERN_KEYS = [
  "packageNameAllowedPattern", "versionNameAllowedPattern", "tagNameAllowedPattern",
  "groupIdAllowedPattern", "modelAllowedPattern", "datasetAllowedPattern",
];

type Op = "create" | "update" | "enable" | "disable";
type Json = Record<string, unknown>;

function fail(op: Op, message: string): never {
  throw new Error(`lifecycle_rule ${op}: ${message}`);
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const hasSchedule = (schedule: unknown): boolean => isRecord(schedule) && nonEmpty(schedule.expression) !== undefined;

const deletesOnSchedule = (action: unknown, enabled: unknown, schedule: unknown): boolean =>
  action === "DELETE" && enabled === true && hasSchedule(schedule);

function checkStringList(op: Op, field: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => nonEmpty(v) === undefined)) {
    fail(op, `${field} must be an array of non-empty strings.`);
  }
  return value as string[];
}

function checkKeys(op: Op, field: string, value: Json, allowed: string[]): void {
  const unknown = Object.keys(value).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) fail(op, `${field} has unknown field(s) ${unknown.join(", ")}. Allowed: ${allowed.join(", ")}.`);
}

function checkApplyTo(op: Op, value: unknown): void {
  if (!isRecord(value)) fail(op, "applyTo must be an object { mode, registries }.");
  checkKeys(op, "applyTo", value, ["mode", "registries"]);
  if (typeof value.mode !== "string" || !APPLY_TO_MODES.includes(value.mode)) {
    fail(op, `applyTo.mode must be one of ${APPLY_TO_MODES.join(", ")}.`);
  }
  const registries = value.registries === undefined ? [] : checkStringList(op, "applyTo.registries", value.registries);
  if (value.mode === "EXPLICIT" && registries.length === 0) {
    fail(op, "applyTo.mode EXPLICIT needs at least one registry identifier in applyTo.registries.");
  }
  if (value.mode === "ALL_IN_SCOPE" && registries.length > 0) {
    fail(op, "applyTo.registries must be empty when applyTo.mode is ALL_IN_SCOPE.");
  }
}

function checkCriteria(op: Op, value: unknown): void {
  if (!isRecord(value)) fail(op, "criteria must be an object { match, rules }.");
  checkKeys(op, "criteria", value, ["match", "rules"]);
  if (value.match !== "ALL") fail(op, 'criteria.match must be "ALL", the only supported mode.');
  if (!Array.isArray(value.rules) || value.rules.length === 0) {
    fail(op, "criteria.rules needs at least one { type, config } entry.");
  }
  value.rules.forEach((rule: unknown, i: number) => {
    const at = `criteria.rules[${i}]`;
    if (!isRecord(rule) || typeof rule.type !== "string" || !CRITERIA_TYPES.includes(rule.type)) {
      fail(op, `${at}.type must be one of ${CRITERIA_TYPES.join(", ")}.`);
    }
    const config = rule.config;
    if (!isRecord(config)) fail(op, `${at}.config must be an object { value, unit }.`);
    if (typeof config.value !== "number" || !Number.isInteger(config.value) || config.value < 1) {
      fail(op, `${at}.config.value must be a positive integer.`);
    }
    // The cleanup processor skips AGE_BASED / UNUSED_FOR criteria without a unit, which would widen a DELETE rule.
    if (rule.type !== "KEEP_LAST_N" && (typeof config.unit !== "string" || !CRITERIA_UNITS.includes(config.unit))) {
      fail(op, `${at}.config.unit is required for ${rule.type}: one of ${CRITERIA_UNITS.join(", ")}.`);
    }
  });
}

/**
 * The backend matches filter patterns with Go regexp.MatchString and treats a pattern that does not
 * compile as matching nothing, which silently empties a PROTECT rule.
 */
function checkPattern(op: Op, key: string, pattern: string): void {
  const reason = re2SubsetError(pattern);
  if (reason !== undefined) {
    fail(
      op,
      `filterConfig.${key} pattern ${JSON.stringify(pattern)} is not accepted (${reason}). Use RE2 syntax: literals, ., ` +
      "[...] classes, (...) groups, |, * + ? {n,m}, ^ $, \\d \\w \\s \\b and escaped punctuation such as \\.",
    );
  }
}

function checkFilterConfig(op: Op, value: unknown): void {
  if (!isRecord(value)) fail(op, "filterConfig must be an object.");
  // Unknown keys are dropped by the backend, so a misspelled pattern would silently widen the rule.
  checkKeys(op, "filterConfig", value, ["packageType", "semverOnly", ...FILTER_PATTERN_KEYS]);
  if (nonEmpty(value.packageType) === undefined) fail(op, "filterConfig.packageType is required, e.g. DOCKER or MAVEN.");
  for (const key of FILTER_PATTERN_KEYS) {
    if (value[key] === undefined) continue;
    for (const pattern of checkStringList(op, `filterConfig.${key}`, value[key])) checkPattern(op, key, pattern);
  }
  if (value.semverOnly !== undefined && typeof value.semverOnly !== "boolean") {
    fail(op, "filterConfig.semverOnly must be a boolean.");
  }
}

function checkSchedule(op: Op, value: unknown): void {
  if (!isRecord(value)) fail(op, "schedule must be an object { expression, timezone }.");
  checkKeys(op, "schedule", value, ["expression", "timezone"]);
  if (typeof value.expression !== "string") {
    fail(op, 'schedule.expression must be a cron string; "" removes the schedule.');
  }
  if (typeof value.timezone !== "string") fail(op, "schedule.timezone must be an IANA timezone name, e.g. UTC.");
}

/**
 * Validates and copies the rule fields from `input.body`. Create needs name, action and applyTo;
 * update is a partial change, so every field is optional but at least one is required.
 */
export function lifecycleRuleBody(op: "create" | "update", input: Json): Json {
  const body = input.body;
  if (!isRecord(body)) fail(op, "body must be an object with the rule fields (see harness_describe).");
  const unknown = Object.keys(body).filter((k) => !RULE_FIELDS.includes(k));
  if (unknown.length > 0) {
    const hint = unknown.includes("enabled") ? " Use the enable or disable action to turn a rule on or off." : "";
    fail(op, `unknown field(s) ${unknown.join(", ")}. Allowed: ${RULE_FIELDS.join(", ")}.${hint}`);
  }

  const out: Json = {};
  for (const key of RULE_FIELDS) if (body[key] !== undefined) out[key] = body[key];

  if (op === "create") {
    for (const key of ["name", "action", "applyTo"]) if (out[key] === undefined) fail(op, `${key} is required.`);
  } else if (Object.keys(out).length === 0) {
    fail(op, "pass at least one field to change.");
  }

  if (out.name !== undefined && (nonEmpty(out.name) === undefined || (out.name as string).length > MAX_RULE_NAME_LENGTH)) {
    fail(op, `name must be a non-empty string of at most ${MAX_RULE_NAME_LENGTH} characters.`);
  }
  if (out.description !== undefined && typeof out.description !== "string") fail(op, "description must be a string.");
  if (out.action !== undefined && (typeof out.action !== "string" || !LIFECYCLE_ACTIONS.includes(out.action))) {
    fail(op, `action must be one of ${LIFECYCLE_ACTIONS.join(", ")}.`);
  }
  if (out.packageType !== undefined && nonEmpty(out.packageType) === undefined) {
    fail(op, "packageType must be a non-empty string.");
  }
  if (out.applyTo !== undefined) checkApplyTo(op, out.applyTo);
  if (out.criteria !== undefined) checkCriteria(op, out.criteria);
  if (out.filterConfig !== undefined) checkFilterConfig(op, out.filterConfig);
  if (out.schedule !== undefined) checkSchedule(op, out.schedule);

  if (op === "create") {
    if (out.action === "PROTECT" && out.criteria !== undefined) {
      fail(op, "PROTECT rules do not use criteria; choose the versions to protect with applyTo and filterConfig.");
    }
    if (out.action === "DELETE") {
      if (out.criteria === undefined) {
        fail(op, "a DELETE rule needs criteria; without them it selects every version in its registries.");
      }
      if (hasSchedule(out.schedule)) {
        fail(
          op,
          "create a DELETE rule without a schedule. New rules are enabled at once, so a schedule would start deleting " +
          "before a dry run. Create it, run the dry_run action, then add the schedule with harness_update.",
        );
      }
    }
  }
  return out;
}

function requireRuleId(op: Op, value: unknown): string {
  const id = nonEmpty(value);
  if (id === undefined) fail(op, "needs rule_id (resource_id), the lifecycle rule ID from lifecycle_rule list.");
  return id.trim();
}

/** Scope fields forwarded to the lookups so they read at the same scope as the write. */
function scopeInput(input: Json): Json {
  const out: Json = {};
  for (const key of ["org_id", "project_id", "resource_scope"]) if (input[key] !== undefined) out[key] = input[key];
  return out;
}

/**
 * Org/project the write is sent at, mirroring Registry scope resolution for this project-default
 * resource: an explicit resource_scope treats "" as unset, the default path only falls back when absent.
 */
function requestScope(ctx: PreflightContext): { org?: string; project?: string } {
  const { input, registry } = ctx;
  const requested = input.resource_scope;
  const explicit = requested !== undefined && requested !== "";
  const scope = requested === "account" || requested === "org" ? requested : "project";
  const pick = (value: unknown, fallback: string | undefined): string | undefined =>
    nonEmpty(explicit ? nonEmpty(value) ?? fallback : typeof value === "string" ? value : fallback);
  return {
    org: scope === "account" ? undefined : pick(input.org_id, registry.orgId),
    project: scope === "project" ? pick(input.project_id, registry.projectId) : undefined,
  };
}

/** Owner scope from the rule response, or undefined when the backend could not resolve it. */
function ownerScope(rule: Json): { org?: string; project?: string } | undefined {
  if (!("orgIdentifier" in rule) && !("projectIdentifier" in rule)) return undefined;
  return { org: nonEmpty(rule.orgIdentifier), project: nonEmpty(rule.projectIdentifier) };
}

function ownerScopeHint(owner: { org?: string; project?: string }): string {
  if (owner.project) return `org_id="${owner.org}", project_id="${owner.project}"`;
  if (owner.org) return `resource_scope="org", org_id="${owner.org}"`;
  return 'resource_scope="account"';
}

/**
 * Looks for a successful dry run of the rule triggered after its last change. The list can only be
 * narrowed by rule name and status, and is ordered newest first, so it pages until it reaches
 * executions created before the change.
 */
async function hasRecentDryRun(ctx: PreflightContext, op: Op, rule: Json, ruleId: string): Promise<boolean> {
  const changedAt = rule.updatedAt;
  if (typeof changedAt !== "number" || !Number.isFinite(changedAt) || changedAt <= 0) {
    fail(op, `could not tell when lifecycle rule ${ruleId} last changed (no updatedAt), so no dry run can be matched to it.`);
  }
  const now = Date.now();
  for (let page = 0; page < DRY_RUN_LOOKUP_MAX_PAGES; page++) {
    const listed = await ctx.registry.dispatch(
      ctx.client,
      "lifecycle_execution",
      "list",
      { ...scopeInput(ctx.input), search_term: rule.name, status: "SUCCESS", page, size: DRY_RUN_LOOKUP_SIZE },
      ctx.signal,
    );
    const items: unknown[] = isRecord(listed) && Array.isArray(listed.items) ? listed.items : [];
    const found = items.some((e) =>
      isRecord(e)
      && e.policyId === ruleId
      && e.triggerType === "DRY_RUN"
      && e.status === "SUCCESS"
      // Triggered after the last change, so it evaluated the rule as it is now.
      && typeof e.createdAt === "number" && e.createdAt >= changedAt
      && typeof e.completedAt === "number" && now - e.completedAt <= DRY_RUN_MAX_AGE_MS,
    );
    if (found) return true;
    const last = items[items.length - 1];
    const reachedOlder = isRecord(last) && typeof last.createdAt === "number" && last.createdAt < changedAt;
    const morePages = isRecord(listed) && listed.hasMore === true && items.length > 0;
    if (reachedOlder || !morePages) return false;
  }
  return false;
}

interface CheckedPatch {
  ruleId: string;
  /** The rule as the checks read it. */
  rule: Json;
  scope: Scope;
  /** Whether the checks allow the rule to end up enabled and scheduled with its current selection. */
  mayDelete: boolean;
}

type Scope = { org?: string; project?: string };

/**
 * Checks a PATCH against the rule as it is now: rejects a non-owner scope, and a change that would
 * start or alter scheduled deletion without a matching dry run.
 */
async function checkPatch(ctx: PreflightContext, op: Op, patch: Json): Promise<CheckedPatch> {
  const ruleId = requireRuleId(op, ctx.input.rule_id);
  const fetched = await ctx.registry.dispatch(
    ctx.client, "lifecycle_rule", "get", { ...scopeInput(ctx.input), rule_id: ruleId }, ctx.signal,
  );
  if (!isRecord(fetched)) fail(op, `could not read lifecycle rule ${ruleId}.`);
  const rule = fetched;

  const owner = ownerScope(rule);
  const scope = requestScope(ctx);
  if (owner !== undefined && (owner.org !== scope.org || owner.project !== scope.project)) {
    fail(op, `rule ${ruleId} is owned by another scope, and only its owner scope can change it. Retry with ${ownerScopeHint(owner)}.`);
  }

  const action = patch.action ?? rule.action;
  if (action === "PROTECT" && patch.criteria !== undefined) {
    fail(op, "PROTECT rules do not use criteria; choose the versions to protect with applyTo and filterConfig.");
  }
  const hasStoredCriteria = isRecord(rule.criteria) && Array.isArray(rule.criteria.rules) && rule.criteria.rules.length > 0;
  if (patch.action === "DELETE" && rule.action !== "DELETE" && patch.criteria === undefined && !hasStoredCriteria) {
    fail(op, "a DELETE rule needs criteria; without them it selects every version in its registries. Pass criteria.");
  }

  const selectionChanges = SELECTION_FIELDS.filter((k) => patch[k] !== undefined);
  if (deletesOnSchedule(rule.action, rule.enabled, rule.schedule)) {
    const willDelete = deletesOnSchedule(action, patch.enabled ?? rule.enabled, patch.schedule ?? rule.schedule);
    if (willDelete && selectionChanges.length > 0) {
      fail(
        op,
        `rule ${ruleId} is an enabled, scheduled DELETE rule, so changing ${selectionChanges.join(", ")} would apply ` +
        "on its next run without a dry run. Disable it first, make the change, dry-run it, then enable it.",
      );
    }
    return { ruleId, rule, scope, mayDelete: selectionChanges.length === 0 };
  }

  const enables = patch.enabled === true && rule.enabled !== true;
  const schedules = patch.schedule !== undefined && hasSchedule(patch.schedule);
  const becomesDelete = patch.action === "DELETE" && rule.action !== "DELETE"
    && ((patch.enabled ?? rule.enabled) === true || hasSchedule(patch.schedule ?? rule.schedule));
  if (!(action === "DELETE" && (enables || schedules || becomesDelete))) return { ruleId, rule, scope, mayDelete: false };

  if (selectionChanges.length > 0) {
    fail(
      op,
      `do not change ${selectionChanges.join(", ")} in the same call that enables or schedules a DELETE rule. Make ` +
      "the change while the rule is disabled and unscheduled, dry-run it, then enable or schedule it in a separate call.",
    );
  }
  if (!(await hasRecentDryRun(ctx, op, rule, ruleId))) {
    const hint = ownerScopeHint(scope);
    fail(
      op,
      `rule ${ruleId} is a DELETE rule, and enabling or scheduling it needs a successful dry run since it last changed, ` +
      `in the past 24 hours. Run harness_execute(resource_type="lifecycle_rule", action="dry_run", ` +
      `resource_id="${ruleId}", ${hint}), wait for status SUCCESS, review lifecycle_execution items with ` +
      `params.status=WOULD_BE_DELETED (same ${hint}), then retry.`,
    );
  }
  return { ruleId, rule, scope, mayDelete: true };
}

/** Sends PATCH /lifecycle/rules/{id} at the scope the checks read the rule at, as the dispatcher would. */
function sendPatch(ctx: PreflightContext, checked: CheckedPatch, body: Json): Promise<unknown> {
  const params: Record<string, string> = { account_identifier: ctx.accountId ?? ctx.client.account };
  if (checked.scope.org) params.org_identifier = checked.scope.org;
  if (checked.scope.project) params.project_identifier = checked.scope.project;
  return ctx.client.request({
    method: "PATCH",
    path: `${RULES_PATH}/${encodePathSegment(checked.ruleId)}`,
    params,
    body,
    retryPolicy: "do_not_retry",
    signal: ctx.signal,
  });
}

/** Key-order independent form of a value, with null and absent treated alike and registries sorted. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value ?? null;
  const out: Json = {};
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v === undefined || v === null) continue;
    out[key] = key === "registries" && Array.isArray(v) ? [...v].map(String).sort() : canonical(v);
  }
  return out;
}

const selectionOf = (rule: Json): string =>
  JSON.stringify(canonical(Object.fromEntries(SELECTION_FIELDS.map((k) => [k, rule[k]]))));

/**
 * Checks the rule a PATCH produced. If it deletes on a schedule but its selection is not the one the
 * checks and the dry run saw (a concurrent write landed in between), disables it and fails the call.
 */
async function checkWrittenRule(ctx: PreflightContext, op: Op, checked: CheckedPatch, written: unknown): Promise<void> {
  const rule = isRecord(written) && "action" in written && "enabled" in written
    ? written
    : await ctx.registry.dispatch(
      ctx.client, "lifecycle_rule", "get", { ...scopeInput(ctx.input), rule_id: checked.ruleId }, ctx.signal,
    );
  if (!isRecord(rule)) fail(op, `the change was sent, but lifecycle rule ${checked.ruleId} could not be read back to check it.`);
  if (!deletesOnSchedule(rule.action, rule.enabled, rule.schedule)) return;
  if (checked.mayDelete && selectionOf(rule) === selectionOf(checked.rule)) return;

  const retry = `harness_execute(resource_type="lifecycle_rule", action="disable", resource_id="${checked.ruleId}", ` +
    `${ownerScopeHint(checked.scope)})`;
  let disabled: unknown;
  try {
    disabled = await sendPatch(ctx, checked, { enabled: false });
  } catch (err) {
    fail(
      op,
      `lifecycle rule ${checked.ruleId} changed while this call was applied and is now an enabled, scheduled DELETE ` +
      `rule whose selection has not been dry-run. Disabling it failed (${err instanceof Error ? err.message : String(err)}); ` +
      `disable it now with ${retry}.`,
    );
  }
  const stillOn = isRecord(disabled) && "enabled" in disabled && disabled.enabled !== false;
  fail(
    op,
    `lifecycle rule ${checked.ruleId} changed while this call was applied: another write landed between the checks and ` +
    "this one, leaving an enabled, scheduled DELETE rule whose selection has not been dry-run. " +
    (stillOn
      ? `Disabling it did not take effect; disable it now with ${retry}.`
      : "It has been disabled. Review the rule, dry-run it, then enable it again."),
  );
}

/** Checks, sends and re-checks one PATCH; the dispatcher does not send the request itself. */
async function patchRule(ctx: PreflightContext, op: Op, patch: Json): Promise<{ result: unknown }> {
  const checked = await checkPatch(ctx, op, patch);
  const result = await sendPatch(ctx, checked, patch);
  await checkWrittenRule(ctx, op, checked, result);
  return { result };
}

export const updatePreflight = (ctx: PreflightContext): Promise<{ result: unknown }> =>
  patchRule(ctx, "update", lifecycleRuleBody("update", ctx.input));

export const enablePreflight = (ctx: PreflightContext): Promise<{ result: unknown }> =>
  patchRule(ctx, "enable", { enabled: true });

export const disablePreflight = (ctx: PreflightContext): Promise<{ result: unknown }> =>
  patchRule(ctx, "disable", { enabled: false });

const ruleFields = (required: boolean): BodyFieldSpec[] => [
  { name: "name", type: "string", required, description: `Rule name, at most ${MAX_RULE_NAME_LENGTH} characters` },
  { name: "action", type: "string", required, description: "DELETE (cleanup) or PROTECT" },
  {
    name: "applyTo",
    type: "object",
    required,
    description: "Registries in this scope the rule applies to",
    fields: [
      { name: "mode", type: "string", required: true, description: "EXPLICIT or ALL_IN_SCOPE" },
      { name: "registries", type: "array", required: false, itemType: "string", description: "Registry identifiers; required for EXPLICIT" },
    ],
  },
  {
    name: "criteria",
    type: "object",
    required: false,
    description:
      'DELETE rules only (required there): { match: "ALL", rules: [{ type, config: { value, unit } }] }. type is ' +
      "KEEP_LAST_N, AGE_BASED or UNUSED_FOR; value is a positive integer; unit (DAYS, MONTHS, YEARS) is required for " +
      "AGE_BASED and UNUSED_FOR",
  },
  {
    name: "filterConfig",
    type: "object",
    required: false,
    description:
      "{ packageType, ...pattern arrays }: packageNameAllowedPattern, versionNameAllowedPattern, " +
      "tagNameAllowedPattern (DOCKER), groupIdAllowedPattern (MAVEN), modelAllowedPattern / datasetAllowedPattern " +
      '(HUGGINGFACE); semverOnly for DELETE rules. Patterns are RE2 regular expressions, not globs, and match ' +
      'anywhere in the name: "-SNAPSHOT$", "^my-app$". Supported: literals, ., [...], (...), (?:...), (?P<name>...), ' +
      "(?i) flags, |, * + ? {n,m}, ^ $, \\d \\w \\s \\b and escaped punctuation. Not supported: \\p{...}, \\x{...}, " +
      "octal, \\Q...\\E, [[:alpha:]] and (?<name>...)",
  },
  { name: "packageType", type: "string", required: false, description: "Package type the rule targets, e.g. DOCKER" },
  {
    name: "schedule",
    type: "object",
    required: false,
    description: '{ expression: cron, at most once a day; timezone: IANA name }. expression "" removes it',
  },
  { name: "description", type: "string", required: false, description: "Free-text description" },
];

export const lifecycleRuleCreateSchema: BodySchema = {
  description:
    "New lifecycle rule. The backend enables it at once, so a DELETE rule is created without a schedule; " +
    "dry-run it, then add the schedule with harness_update.",
  fields: ruleFields(true),
};

export const lifecycleRuleUpdateSchema: BodySchema = {
  description: "Fields to change; omitted fields keep their value. Use the enable / disable actions to turn a rule on or off.",
  fields: ruleFields(false),
};
