/**
 * Deterministic JSON serialization.
 *
 * Graph versions are hashed, presets are compared, and policy snapshots are
 * frozen by value. `JSON.stringify` is insertion-order dependent, so two
 * semantically identical objects would hash differently. This serializer sorts
 * object keys, keeps array order, and rejects values JSON cannot round-trip
 * (functions, symbols, non-finite numbers, cycles) instead of silently
 * dropping them.
 *
 * `lib/` may not import Node, the BB SDK, SQLite, or React; this file uses
 * nothing at all.
 */

function fail(message: string): never {
  throw new TypeError(`canonicalJsonStringify: ${message}`);
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function encode(value: unknown, stack: Set<object>): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) fail("non-finite numbers are not JSON");
      return JSON.stringify(value);
    case "object":
      break;
    default:
      return fail(`unsupported ${typeof value} value`);
  }

  const object = value as object;
  if (stack.has(object)) fail("circular reference");
  stack.add(object);

  try {
    if (Array.isArray(object)) {
      const items = object.map((item) => encode(item, stack));
      return `[${items.join(",")}]`;
    }

    if (!isPlainObject(object)) {
      fail(`unsupported object type ${object.constructor?.name ?? "unknown"}`);
    }

    const record = object as Record<string, unknown>;
    const keys = Object.keys(record).sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const members: string[] = [];
    for (const key of keys) {
      const member = record[key];
      if (member === undefined) continue;
      members.push(`${JSON.stringify(key)}:${encode(member, stack)}`);
    }
    return `{${members.join(",")}}`;
  } finally {
    stack.delete(object);
  }
}

/**
 * Serialize any JSON-compatible value with lexicographically sorted object keys.
 *
 * Throws `TypeError` for values that cannot round-trip through JSON; callers
 * that hash a config want that failure, not a silently lossy digest.
 */
export function canonicalJsonStringify(value: unknown): string {
  return encode(value, new Set<object>());
}

/** JSON value that survives a round trip through `canonicalJsonStringify`. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
