import { useCallback, useEffect, useRef, useState } from "react";

const DRAFT_PREFIX = "concierge.draft.v4.";

export function getBrowserStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage unavailability in non-browser or restricted environments
  }
  return null;
}

export function readStorageString(
  key: string,
  storage: Storage | null = getBrowserStorage(),
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageString(
  key: string,
  value: string | null,
  storage: Storage | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    if (value === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, value);
    }
  } catch {
    // Ignore quota / security errors
  }
}

export function readStorageJson<T>(
  key: string,
  fallback: T,
  storage: Storage | null = getBrowserStorage(),
  deserialize: (raw: string) => T = (raw) => JSON.parse(raw) as T,
): T {
  const raw = readStorageString(key, storage);
  if (raw === null) return fallback;
  try {
    return deserialize(raw);
  } catch {
    return fallback;
  }
}

export function writeStorageJson<T>(
  key: string,
  value: T,
  storage: Storage | null = getBrowserStorage(),
  serialize: (val: T) => string = (val) => JSON.stringify(val),
): void {
  try {
    writeStorageString(key, serialize(value), storage);
  } catch {
    // Ignore serialization / quota failures
  }
}

export interface UseLocalStorageOptions<T> {
  readonly serialize?: (value: T) => string;
  readonly deserialize?: (raw: string) => T;
}

/**
 * Persists JSON-serializable React state in `localStorage` with graceful
 * SSR/quota fallbacks and key-change resynchronization.
 */
export function useLocalStorageState<T>(
  key: string | null,
  defaultValue: T,
  options?: UseLocalStorageOptions<T>,
): readonly [T, (next: T | ((prev: T) => T)) => void, () => void] {
  const defaultValueRef = useRef(defaultValue);
  defaultValueRef.current = defaultValue;
  const serializeRef = useRef(options?.serialize);
  serializeRef.current = options?.serialize;
  const deserializeRef = useRef(options?.deserialize);
  deserializeRef.current = options?.deserialize;

  const [value, setValueState] = useState<T>(() =>
    key
      ? readStorageJson(
          key,
          defaultValue,
          getBrowserStorage(),
          options?.deserialize,
        )
      : defaultValue,
  );

  useEffect(() => {
    setValueState(
      key
        ? readStorageJson(
            key,
            defaultValueRef.current,
            getBrowserStorage(),
            deserializeRef.current,
          )
        : defaultValueRef.current,
    );
  }, [key]);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValueState((prev) => {
        const resolved =
          typeof next === "function"
            ? (next as (previous: T) => T)(prev)
            : next;
        if (key) {
          writeStorageJson(
            key,
            resolved,
            getBrowserStorage(),
            serializeRef.current,
          );
        }
        return resolved;
      });
    },
    [key],
  );

  const remove = useCallback(() => {
    if (key) {
      writeStorageString(key, null);
    }
    setValueState(defaultValueRef.current);
  }, [key]);

  return [value, setValue, remove] as const;
}

/**
 * Persists composer draft text across mobile route switches and tab reloads.
 */
export function usePersistedDraft(
  draftKey: string | null,
): readonly [
  string,
  (next: string | ((prev: string) => string)) => void,
  () => void,
] {
  const storageKey = draftKey ? `${DRAFT_PREFIX}${draftKey}` : null;
  const [value, setValueState] = useState<string>(() =>
    storageKey ? (readStorageString(storageKey) ?? "") : "",
  );

  useEffect(() => {
    setValueState(storageKey ? (readStorageString(storageKey) ?? "") : "");
  }, [storageKey]);

  const setValue = useCallback(
    (next: string | ((prev: string) => string)) => {
      setValueState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (storageKey) {
          writeStorageString(storageKey, resolved.length > 0 ? resolved : null);
        }
        return resolved;
      });
    },
    [storageKey],
  );

  const clear = useCallback(() => {
    setValueState("");
    if (storageKey) {
      writeStorageString(storageKey, null);
    }
  }, [storageKey]);

  return [value, setValue, clear] as const;
}
