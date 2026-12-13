import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";

export interface AsyncActionOptions<T> {
  readonly fallbackMessage?: string;
  readonly silentToast?: boolean;
  readonly onSuccess?: (result: T) => void | Promise<void>;
  readonly onError?: (error: unknown, message: string) => void;
  readonly guardConcurrent?: boolean;
}

/**
 * Extracts a concise human-readable error message from unknown thrown values.
 */
export function formatActionError(
  error: unknown,
  fallback = "Operation failed",
): string {
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (error && typeof error === "object" && "message" in error) {
    const raw = (error as { readonly message?: unknown }).message;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : fallback;
    }
  }
  return fallback;
}

/**
 * Coordinates one-shot async mutations with double-submit guard, unmount safety,
 * generation protection, optional error toast, and local `error` state.
 */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearError = useCallback(() => {
    if (mountedRef.current) {
      setError(null);
    }
  }, []);

  const run = useCallback(
    async <T>(
      task: () => Promise<T>,
      options?: AsyncActionOptions<T>,
    ): Promise<T | undefined> => {
      const guardConcurrent = options?.guardConcurrent !== false;
      if (guardConcurrent && inFlightRef.current) {
        return undefined;
      }

      const generation = ++generationRef.current;
      inFlightRef.current = true;
      if (mountedRef.current) {
        setBusy(true);
        setError(null);
      }

      let succeeded = false;
      let result: T | undefined;
      try {
        result = await task();
        succeeded = true;
      } catch (err) {
        const message = formatActionError(err, options?.fallbackMessage);
        if (mountedRef.current && generation === generationRef.current) {
          setError(message);
        }
        options?.onError?.(err, message);
        if (options?.fallbackMessage && !options?.silentToast) {
          experimental_showErrorToast({
            error: err,
            fallbackMessage: options.fallbackMessage,
          });
        }
      } finally {
        if (generation === generationRef.current) {
          inFlightRef.current = false;
          if (mountedRef.current) {
            setBusy(false);
          }
        }
      }

      if (succeeded) {
        await options?.onSuccess?.(result as T);
        return result;
      }
      return undefined;
    },
    [],
  );

  return { busy, error, setError, clearError, run };
}

/**
 * Coordinates per-row / per-item async mutations keyed by a string identifier.
 */
export function useKeyedAsyncAction<K extends string = string>() {
  const [busyKey, setBusyKey] = useState<K | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activeKeyRef = useRef<K | null>(null);
  const generationRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearError = useCallback(() => {
    if (mountedRef.current) {
      setError(null);
    }
  }, []);

  const isBusy = useCallback((key: K) => busyKey === key, [busyKey]);

  const run = useCallback(
    async <T>(
      key: K,
      task: () => Promise<T>,
      options?: AsyncActionOptions<T>,
    ): Promise<T | undefined> => {
      const guardConcurrent = options?.guardConcurrent !== false;
      if (guardConcurrent && activeKeyRef.current !== null) {
        return undefined;
      }

      const generation = ++generationRef.current;
      activeKeyRef.current = key;
      if (mountedRef.current) {
        setBusyKey(key);
        setError(null);
      }

      let succeeded = false;
      let result: T | undefined;
      try {
        result = await task();
        succeeded = true;
      } catch (err) {
        const message = formatActionError(err, options?.fallbackMessage);
        if (mountedRef.current && generation === generationRef.current) {
          setError(message);
        }
        options?.onError?.(err, message);
        if (options?.fallbackMessage && !options?.silentToast) {
          experimental_showErrorToast({
            error: err,
            fallbackMessage: options.fallbackMessage,
          });
        }
      } finally {
        if (generation === generationRef.current) {
          activeKeyRef.current = null;
          if (mountedRef.current) {
            setBusyKey(null);
          }
        }
      }

      if (succeeded) {
        await options?.onSuccess?.(result as T);
        return result;
      }
      return undefined;
    },
    [],
  );

  return {
    busyKey,
    anyBusy: busyKey !== null,
    isBusy,
    error,
    setError,
    clearError,
    run,
  };
}
