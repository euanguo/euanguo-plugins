import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";

/**
 * Copies text via BB's clipboard API and tracks a temporary `copiedId` feedback
 * state with automatic timer cleanup on rapid re-copy or component unmount.
 */
export function useClipboardCopy(resetMs = 1500) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingTimer();
    };
  }, [clearPendingTimer]);

  const reset = useCallback(() => {
    clearPendingTimer();
    if (mountedRef.current) {
      setCopiedId(null);
    }
  }, [clearPendingTimer]);

  const isCopied = useCallback((id: string) => copiedId === id, [copiedId]);

  const copy = useCallback(
    async (id: string, text: string): Promise<boolean> => {
      const ok = await experimental_copyToClipboard({ text });
      if (!ok || !mountedRef.current) {
        return false;
      }
      clearPendingTimer();
      setCopiedId(id);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) {
          setCopiedId((prev) => (prev === id ? null : prev));
        }
      }, resetMs);
      return true;
    },
    [clearPendingTimer, resetMs],
  );

  return { copiedId, isCopied, copy, reset } as const;
}
