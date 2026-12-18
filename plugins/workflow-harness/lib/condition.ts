import { z } from "zod";
import { canonicalJsonStringify } from "./canonical-json.ts";
import { NodeIdSchema, type NodeId } from "./ids.ts";

/**
 * The one and only condition type.
 *
 * There is no expression string, so there is no grammar to mis-type and no
 * `eval` to escape: every condition is a discriminated union the UI can render
 * as a chip and the kernel can evaluate in a handful of lines.
 */

export const FindingSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

/** Prototype-chain keys that a data path may never walk through. */
const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export class UnsafeConditionPathError extends Error {
  readonly path: string;
  readonly segment: string;

  constructor(path: string, segment: string) {
    super(
      `condition path ${JSON.stringify(path)} contains forbidden segment ${JSON.stringify(segment)}`,
    );
    this.name = "UnsafeConditionPathError";
    this.path = path;
    this.segment = segment;
  }
}

function splitConditionPath(path: string): readonly string[] {
  if (path.length === 0) throw new UnsafeConditionPathError(path, "");
  const segments = path.split(".");
  for (const segment of segments) {
    if (segment.length === 0) throw new UnsafeConditionPathError(path, segment);
    if (segment.trim() !== segment) {
      throw new UnsafeConditionPathError(path, segment);
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(segment.toLowerCase())) {
      throw new UnsafeConditionPathError(path, segment);
    }
  }
  return segments;
}

/** True when a dotted data path is safe to walk. */
export function isSafeConditionPath(path: string): boolean {
  try {
    splitConditionPath(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk a dotted path with `Object.hasOwn` only.
 *
 * Missing keys resolve to `undefined`; inherited properties, accessors on the
 * prototype chain, and the three prototype-poisoning keys are never followed.
 */
export function readConditionPath(source: unknown, path: string): unknown {
  const segments = splitConditionPath(path);
  let current: unknown = source;

  for (const segment of segments) {
    if (current === null || typeof current !== "object") return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

export const ConditionPathSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(isSafeConditionPath, {
    message:
      "condition path must be dot-separated and may not contain __proto__, constructor, or prototype",
  });

export const CmpOperatorSchema = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "empty",
]);

export type CmpOperator = z.infer<typeof CmpOperatorSchema>;

export type Condition =
  | { readonly kind: "allOf"; readonly items: readonly Condition[] }
  | { readonly kind: "anyOf"; readonly items: readonly Condition[] }
  | { readonly kind: "not"; readonly item: Condition }
  | {
      readonly kind: "cmp";
      readonly path: string;
      readonly op: CmpOperator;
      readonly value?: unknown;
    }
  | {
      readonly kind: "has_open_findings";
      readonly minSeverity: FindingSeverity;
    }
  | { readonly kind: "node_passed"; readonly nodeId: NodeId }
  | { readonly kind: "all_items_passed"; readonly nodeId: NodeId };

const nestedCondition = z.lazy(() => ConditionSchema);

const AllOfConditionSchema = z.strictObject({
  kind: z.literal("allOf"),
  items: z.array(nestedCondition).max(32),
});

const AnyOfConditionSchema = z.strictObject({
  kind: z.literal("anyOf"),
  items: z.array(nestedCondition).max(32),
});

const NotConditionSchema = z.strictObject({
  kind: z.literal("not"),
  item: nestedCondition,
});

const CmpConditionSchema = z
  .strictObject({
    kind: z.literal("cmp"),
    path: ConditionPathSchema,
    op: CmpOperatorSchema,
    value: z.unknown().optional(),
  })
  .superRefine((condition, context) => {
    if (condition.op === "in" && !Array.isArray(condition.value)) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: 'cmp op "in" requires an array value',
      });
    }
    const numeric = condition.op === "gt" || condition.op === "gte" ||
      condition.op === "lt" || condition.op === "lte";
    if (numeric && typeof condition.value !== "number") {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: `cmp op "${condition.op}" requires a number value`,
      });
    }
  });

const HasOpenFindingsConditionSchema = z.strictObject({
  kind: z.literal("has_open_findings"),
  minSeverity: FindingSeveritySchema,
});

const NodePassedConditionSchema = z.strictObject({
  kind: z.literal("node_passed"),
  nodeId: NodeIdSchema,
});

const AllItemsPassedConditionSchema = z.strictObject({
  kind: z.literal("all_items_passed"),
  nodeId: NodeIdSchema,
});

/** The recursive, strongly typed condition schema. */
export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    AllOfConditionSchema,
    AnyOfConditionSchema,
    NotConditionSchema,
    CmpConditionSchema,
    HasOpenFindingsConditionSchema,
    NodePassedConditionSchema,
    AllItemsPassedConditionSchema,
  ]),
);

/** Always-true condition (`allOf` of nothing), used for synthetic routes. */
export const ALWAYS_CONDITION: Condition = { kind: "allOf", items: [] };

export interface ConditionFinding {
  readonly severity: FindingSeverity;
  /** Optional status; findings not marked `open` are ignored. */
  readonly status?: "open" | "waived" | "closed";
}

export interface ConditionNodeResult {
  /** A `NodeExecStatus` value; `"passed"` is the only passing status. */
  readonly status: string;
  readonly items?: readonly { readonly status: string }[];
}

export interface ConditionContext {
  /** Run values and node outputs, addressed by the condition's dotted path. */
  readonly values?: Readonly<Record<string, unknown>>;
  /** Findings already reduced by the kernel; only open ones count. */
  readonly openFindings?: readonly ConditionFinding[];
  readonly nodes?: Readonly<Record<string, ConditionNodeResult>>;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null) return false;
  if (typeof left !== "object" || typeof right !== "object") return false;
  try {
    return canonicalJsonStringify(left) === canonicalJsonStringify(right);
  } catch {
    return false;
  }
}

function compareNumbers(
  left: unknown,
  right: unknown,
  accept: (a: number, b: number) => boolean,
): boolean {
  if (typeof left !== "number" || typeof right !== "number") return false;
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return accept(left, right);
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

function evaluateComparison(condition: {
  readonly path: string;
  readonly op: CmpOperator;
  readonly value?: unknown;
}, context: ConditionContext): boolean {
  const resolved = readConditionPath(context.values ?? {}, condition.path);

  switch (condition.op) {
    case "eq":
      return valuesEqual(resolved, condition.value);
    case "neq":
      return !valuesEqual(resolved, condition.value);
    case "gt":
      return compareNumbers(resolved, condition.value, (a, b) => a > b);
    case "gte":
      return compareNumbers(resolved, condition.value, (a, b) => a >= b);
    case "lt":
      return compareNumbers(resolved, condition.value, (a, b) => a < b);
    case "lte":
      return compareNumbers(resolved, condition.value, (a, b) => a <= b);
    case "in": {
      const allowed = condition.value;
      if (!Array.isArray(allowed)) return false;
      return allowed.some((candidate) => valuesEqual(resolved, candidate));
    }
    case "empty":
      return isEmptyValue(resolved);
    default:
      return false;
  }
}

/** Severity at or above `minSeverity` is open for `P0` and `P1` thresholds. */
function hasOpenFindingAtLeast(
  findings: readonly ConditionFinding[] | undefined,
  minSeverity: FindingSeverity,
): boolean {
  if (!findings) return false;
  const threshold = SEVERITY_RANK[minSeverity];
  return findings.some((finding) => {
    if (finding.status !== undefined && finding.status !== "open") return false;
    return SEVERITY_RANK[finding.severity] <= threshold;
  });
}

/**
 * Evaluate a condition against a read-only context.
 *
 * Pure and total for well-formed conditions. Unsafe paths throw
 * `UnsafeConditionPathError` instead of walking the prototype chain; the schema
 * rejects those paths before they ever reach a run.
 */
export function evaluateCondition(
  condition: Condition,
  context: ConditionContext = {},
): boolean {
  switch (condition.kind) {
    case "allOf":
      return condition.items.every((item) => evaluateCondition(item, context));
    case "anyOf":
      return condition.items.some((item) => evaluateCondition(item, context));
    case "not":
      return !evaluateCondition(condition.item, context);
    case "cmp":
      return evaluateComparison(condition, context);
    case "has_open_findings":
      return hasOpenFindingAtLeast(context.openFindings, condition.minSeverity);
    case "node_passed":
      return context.nodes?.[condition.nodeId]?.status === "passed";
    case "all_items_passed": {
      const node = context.nodes?.[condition.nodeId];
      if (!node?.items || node.items.length === 0) return false;
      return node.items.every((item) => item.status === "passed");
    }
    default:
      return false;
  }
}

/** Every node id a condition reads, for dangling-reference validation. */
export function collectConditionNodeIds(condition: Condition): readonly NodeId[] {
  switch (condition.kind) {
    case "allOf":
    case "anyOf":
      return condition.items.flatMap((item) => collectConditionNodeIds(item));
    case "not":
      return collectConditionNodeIds(condition.item);
    case "node_passed":
    case "all_items_passed":
      return [condition.nodeId];
    default:
      return [];
  }
}
