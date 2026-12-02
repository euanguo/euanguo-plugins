export const REALTIME_COALESCE_MS = 150;

export type CoalesceDecision =
  | { readonly kind: "run-now" }
  | { readonly kind: "schedule"; readonly delayMs: number }
  | { readonly kind: "swallow" };

export function coalesceDecision(input: {
  now: number;
  lastRunAt: number;
  windowMs: number;
  trailingScheduled: boolean;
}): CoalesceDecision {
  const { now, lastRunAt, windowMs, trailingScheduled } = input;
  if (windowMs <= 0) return { kind: "run-now" };
  const elapsed = now - lastRunAt;
  if (lastRunAt === 0 || elapsed >= windowMs) return { kind: "run-now" };
  if (trailingScheduled) return { kind: "swallow" };
  return { kind: "schedule", delayMs: windowMs - elapsed };
}
