import { useMemo, useRef } from "react";

/**
 * Row identity for editable lists.
 *
 * A list of inputs is positional, but React keys must not be the array index:
 * renaming a row would remount its input and drop the cursor. These ids are
 * minted once per position and reused while the row count is stable.
 */

let sequence = 0;

export function useRowIds(count: number): readonly string[] {
  const pool = useRef<string[]>([]);
  return useMemo(() => {
    while (pool.current.length < count) {
      sequence += 1;
      pool.current.push(`wh-row-${sequence}`);
    }
    return pool.current.slice(0, count);
  }, [count]);
}

/** Content-derived keys for a display-only list of labels. */
export function keyedLabels(
  values: readonly string[],
): readonly { readonly key: string; readonly label: string }[] {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const count = (seen.get(value) ?? 0) + 1;
    seen.set(value, count);
    return { key: count === 1 ? value : `${value}#${count}`, label: value };
  });
}
