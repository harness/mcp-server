/**
 * Read-only mode rejection — one definition shared by the registry gates and
 * the write-tool handlers, so the message and the machine-readable code cannot
 * drift between call sites.
 *
 * Read-only can come from the process-wide `HARNESS_READ_ONLY` setting or from
 * a per-call `readOnlyResolver` supplied to the Registry (see
 * `Registry.isReadOnly()`), so the message does not name the env var.
 */
import type { ToolResult } from "./response-formatter.js";

/** Stable, machine-detectable code carried by every read-only rejection. */
export const READ_ONLY_ERROR_CODE = "READ_ONLY_MODE" as const;

/**
 * Message for a blocked write. Pass `action` for `harness_execute` actions and
 * only `operation` for create/update/delete. It starts with "Read-only mode is
 * enabled" and tells the caller not to retry a deterministic rejection.
 */
export function readOnlyMessage(operation: string, action?: string): string {
  const blocked = action !== undefined ? `Execute action "${action}" is not allowed.` : `"${operation}" operations are not allowed.`;
  return `Read-only mode is enabled. ${blocked} This session is read-only: do not retry, and tell the user that changes cannot be made in this mode.`;
}

/**
 * Thrown by the Registry when a write is attempted while read-only. It is a
 * plain `Error` subclass, so `isUserError()` still classifies it as a
 * user-fixable error; write handlers map it to `readOnlyResult()` so the code
 * survives.
 */
export class ReadOnlyModeError extends Error {
  readonly code = READ_ONLY_ERROR_CODE;

  constructor(
    readonly operation: string,
    readonly action?: string,
  ) {
    super(readOnlyMessage(operation, action));
    this.name = "ReadOnlyModeError";
  }
}

/** Tool-level error result (`isError: true`) carrying the stable code. */
export function readOnlyResult(message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message, code: READ_ONLY_ERROR_CODE }) }],
    isError: true,
  };
}
