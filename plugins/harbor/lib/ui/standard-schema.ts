import type { StandardSchemaV1 } from "@get-bb/plugin-sdk/app";
import type { defineRpcContract as SdkDefineRpcContract } from "@get-bb/plugin-sdk";

export const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

export type SchemaParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

/**
 * Zero-dependency `StandardSchemaV1` adapter for browser-side RPC contracts so
 * frontend cross-plugin queries never pull `zod` into `dist/app.js`.
 */
export function standardSchema<Output, Input = Output>(
  parse: (value: unknown) => SchemaParseResult<Output>,
): StandardSchemaV1<Input, Output> {
  return {
    "~standard": {
      version: 1,
      vendor: "harbor",
      validate(value) {
        const result = parse(value);
        return result.ok
          ? { value: result.value }
          : { issues: [{ message: result.message }] };
      },
    },
  };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !Object.hasOwn(value, "__proto__")
  );
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
