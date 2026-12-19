import { useMemo, useRef } from "react";

/**
 * Stable positional keys for editable lists (prevents input remounts on edit).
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
