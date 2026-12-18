/**
 * Action-level errors and tiny object helpers shared by the dispatcher and the
 * node-pack actions.
 *
 * Kept apart so `action-router.ts` and `node-pack-actions.ts` can both use them
 * without importing each other.
 */

export class WorkflowActionError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = "WorkflowActionError";
    this.code = code;
  }
}

/** Optional-property spread without an `undefined` value under exactOptionalPropertyTypes. */
export function maybe<T>(value: T | undefined, key: string): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

/** `CODE: message` is the plugin's refusal grammar; anything else is opaque. */
const CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,63}): ([\s\S]*)$/u;

/** Keep a refusal code on the action error; a raw parse error stays one message. */
export function toActionError(error: unknown): WorkflowActionError {
  if (error instanceof WorkflowActionError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const match = CODE_PREFIX.exec(message);
  return new WorkflowActionError(match?.[1] ?? "ACTION_FAILED", match?.[2] ?? message);
}
