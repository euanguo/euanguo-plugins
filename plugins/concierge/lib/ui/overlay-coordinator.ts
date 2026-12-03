import { useCallback, useSyncExternalStore } from "react";

export interface OverlayState {
  readonly activeHoverId: string | null;
  readonly activeMenuId: string | null;
  readonly activeDialogCount: number;
}

export interface OverlayCoordinator {
  getSnapshot: () => OverlayState;
  subscribe: (listener: () => void) => () => void;
  canOpenHover: () => boolean;
  openHover: (id: string) => boolean;
  closeHover: (id?: string) => void;
  openMenu: (id: string) => void;
  closeMenu: (id?: string) => void;
  openDialog: () => void;
  closeDialog: () => void;
  reset: () => void;
}

const INITIAL_STATE: OverlayState = {
  activeHoverId: null,
  activeMenuId: null,
  activeDialogCount: 0,
};

export function createOverlayCoordinator(): OverlayCoordinator {
  let state: OverlayState = INITIAL_STATE;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const canOpenHover = (): boolean =>
    state.activeMenuId === null && state.activeDialogCount === 0;

  const openHover = (id: string): boolean => {
    if (!canOpenHover()) return false;
    if (state.activeHoverId === id) return true;
    state = { ...state, activeHoverId: id };
    notify();
    return true;
  };

  const closeHover = (id?: string): void => {
    if (state.activeHoverId === null) return;
    if (id !== undefined && state.activeHoverId !== id) return;
    state = { ...state, activeHoverId: null };
    notify();
  };

  const openMenu = (id: string): void => {
    if (state.activeMenuId === id && state.activeHoverId === null) return;
    state = {
      ...state,
      activeHoverId: null,
      activeMenuId: id,
    };
    notify();
  };

  const closeMenu = (id?: string): void => {
    if (state.activeMenuId === null) return;
    if (id !== undefined && state.activeMenuId !== id) return;
    state = { ...state, activeMenuId: null };
    notify();
  };

  const openDialog = (): void => {
    state = {
      activeHoverId: null,
      activeMenuId: null,
      activeDialogCount: state.activeDialogCount + 1,
    };
    notify();
  };

  const closeDialog = (): void => {
    if (state.activeDialogCount === 0) return;
    state = {
      ...state,
      activeDialogCount: Math.max(0, state.activeDialogCount - 1),
    };
    notify();
  };

  const reset = (): void => {
    if (
      state.activeHoverId === null &&
      state.activeMenuId === null &&
      state.activeDialogCount === 0
    ) {
      return;
    }
    state = INITIAL_STATE;
    notify();
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    canOpenHover,
    openHover,
    closeHover,
    openMenu,
    closeMenu,
    openDialog,
    closeDialog,
    reset,
  };
}

export const conciergeOverlayCoordinator = createOverlayCoordinator();

export function useConciergeOverlayState(): OverlayState {
  return useSyncExternalStore(
    useCallback((l) => conciergeOverlayCoordinator.subscribe(l), []),
    () => conciergeOverlayCoordinator.getSnapshot(),
    () => INITIAL_STATE,
  );
}
