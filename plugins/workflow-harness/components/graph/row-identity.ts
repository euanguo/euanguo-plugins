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
