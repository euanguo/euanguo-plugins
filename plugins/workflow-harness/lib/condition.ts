import { z } from "zod";
import { canonicalJsonStringify } from "./canonical-json.ts";
import { NodeIdSchema, type NodeId } from "./ids.ts";

/** Total, eval-free condition AST with prototype-chain path guards. */
export const FindingSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = { P0: 0, P1: 1, P2: 2 };
const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export class UnsafeConditionPathError extends Error {
  readonly path: string;
  readonly segment: string;
  constructor(path: string, segment: string) {
    super(`condition path ${JSON.stringify(path)} contains forbidden segment ${JSON.stringify(segment)}`);
    this.name = "UnsafeConditionPathError";
    this.path = path;
    this.segment = segment;
  }
}

function splitConditionPath(path: string): readonly string[] {
  if (path.length === 0) throw new UnsafeConditionPathError(path, "");
  const segments = path.split(".");
  for (const segment of segments) {
    if (segment.length === 0 || segment.trim() !== segment || FORBIDDEN_PATH_SEGMENTS.has(segment.toLowerCase())) {
      throw new UnsafeConditionPathError(path, segment);
    }
  }
  return segments;
}

export function isSafeConditionPath(path: string): boolean {
  try { splitConditionPath(path); return true; } catch { return false; }
}

/** Walk a dotted path using `Object.hasOwn` only (never prototype chain). */
export function readConditionPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of splitConditionPath(path)) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export const ConditionPathSchema = z.string().min(1).max(256).refine(isSafeConditionPath, {
  message: "condition path must be dot-separated and may not contain __proto__, constructor, or prototype",
});

export const CmpOperatorSchema = z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "in", "empty"]);
export type CmpOperator = z.infer<typeof CmpOperatorSchema>;

export type Condition =
  | { readonly kind: "allOf"; readonly items: readonly Condition[] }
  | { readonly kind: "anyOf"; readonly items: readonly Condition[] }
  | { readonly kind: "not"; readonly item: Condition }
  | { readonly kind: "cmp"; readonly path: string; readonly op: CmpOperator; readonly value?: unknown }
  | { readonly kind: "has_open_findings"; readonly minSeverity: FindingSeverity }
  | { readonly kind: "node_passed"; readonly nodeId: NodeId }
  | { readonly kind: "all_items_passed"; readonly nodeId: NodeId };

const nestedCondition = z.lazy(() => ConditionSchema);
const CmpConditionSchema = z.strictObject({
  kind: z.literal("cmp"), path: ConditionPathSchema, op: CmpOperatorSchema, value: z.unknown().optional(),
}).superRefine((condition, context) => {
  if (condition.op === "in" && !Array.isArray(condition.value)) {
    context.addIssue({ code: "custom", path: ["value"], message: 'cmp op "in" requires an array value' });
  }
  if ((condition.op === "gt" || condition.op === "gte" || condition.op === "lt" || condition.op === "lte") &&
    typeof condition.value !== "number") {
    context.addIssue({ code: "custom", path: ["value"], message: `cmp op "${condition.op}" requires a number value` });
  }
});

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("allOf"), items: z.array(nestedCondition).max(32) }),
    z.strictObject({ kind: z.literal("anyOf"), items: z.array(nestedCondition).max(32) }),
    z.strictObject({ kind: z.literal("not"), item: nestedCondition }),
    CmpConditionSchema,
    z.strictObject({ kind: z.literal("has_open_findings"), minSeverity: FindingSeveritySchema }),
    z.strictObject({ kind: z.literal("node_passed"), nodeId: NodeIdSchema }),
    z.strictObject({ kind: z.literal("all_items_passed"), nodeId: NodeIdSchema }),
  ]),
);

export const ALWAYS_CONDITION: Condition = { kind: "allOf", items: [] };

export interface ConditionFinding {
  readonly severity: FindingSeverity;
  readonly status?: "open" | "waived" | "closed";
}
export interface ConditionNodeResult {
  readonly status: string;
  readonly items?: readonly { readonly status: string }[];
}
export interface ConditionContext {
  readonly values?: Readonly<Record<string, unknown>>;
  readonly openFindings?: readonly ConditionFinding[];
  readonly nodes?: Readonly<Record<string, ConditionNodeResult>>;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  try { return canonicalJsonStringify(left) === canonicalJsonStringify(right); } catch { return false; }
}

function compareNumbers(left: unknown, right: unknown, accept: (a: number, b: number) => boolean): boolean {
  return typeof left === "number" && typeof right === "number" &&
    Number.isFinite(left) && Number.isFinite(right) && accept(left, right);
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && Object.keys(value).length === 0;
}

function evaluateComparison(
  condition: { readonly path: string; readonly op: CmpOperator; readonly value?: unknown },
  context: ConditionContext,
): boolean {
  const resolved = readConditionPath(context.values ?? {}, condition.path);
  switch (condition.op) {
    case "eq": return valuesEqual(resolved, condition.value);
    case "neq": return !valuesEqual(resolved, condition.value);
    case "gt": return compareNumbers(resolved, condition.value, (a, b) => a > b);
    case "gte": return compareNumbers(resolved, condition.value, (a, b) => a >= b);
    case "lt": return compareNumbers(resolved, condition.value, (a, b) => a < b);
    case "lte": return compareNumbers(resolved, condition.value, (a, b) => a <= b);
    case "in": return Array.isArray(condition.value) && condition.value.some((c) => valuesEqual(resolved, c));
    case "empty": return isEmptyValue(resolved);
    default: return false;
  }
}

export function evaluateCondition(condition: Condition, context: ConditionContext = {}): boolean {
  switch (condition.kind) {
    case "allOf": return condition.items.every((item) => evaluateCondition(item, context));
    case "anyOf": return condition.items.some((item) => evaluateCondition(item, context));
    case "not": return !evaluateCondition(condition.item, context);
    case "cmp": return evaluateComparison(condition, context);
    case "has_open_findings": {
      const threshold = SEVERITY_RANK[condition.minSeverity];
      return (context.openFindings ?? []).some(
        (f) => (f.status === undefined || f.status === "open") && SEVERITY_RANK[f.severity] <= threshold,
      );
    }
    case "node_passed": return context.nodes?.[condition.nodeId]?.status === "passed";
    case "all_items_passed": {
      const items = context.nodes?.[condition.nodeId]?.items;
      return Boolean(items && items.length > 0 && items.every((item) => item.status === "passed"));
    }
    default: return false;
  }
}

export function collectConditionNodeIds(condition: Condition): readonly NodeId[] {
  switch (condition.kind) {
    case "allOf":
    case "anyOf": return condition.items.flatMap((item) => collectConditionNodeIds(item));
    case "not": return collectConditionNodeIds(condition.item);
    case "node_passed":
    case "all_items_passed": return [condition.nodeId];
    default: return [];
  }
}
