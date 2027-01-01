import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";

export type ComposerInsertTarget = Pick<PluginComposerApi, "insert" | "focus">;

export interface PotetoGuideState {
  open: boolean;
  focusSkillId: string | null;
  openerComposer: ComposerInsertTarget | null;
  nonce: number;
}

type GuideListener = (state: PotetoGuideState) => void;

let state: PotetoGuideState = {
  open: false,
  focusSkillId: null,
  openerComposer: null,
  nonce: 0,
};

const listeners = new Set<GuideListener>();

function emit(): void {
  const snapshot = { ...state };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function getPotetoGuideState(): PotetoGuideState {
  return state;
}

export function subscribePotetoGuide(listener: GuideListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openPotetoGuide(options?: {
  skillId?: string | null;
  composer?: ComposerInsertTarget | null;
}): void {
  state = {
    open: true,
    focusSkillId: options?.skillId ?? null,
    openerComposer: options?.composer ?? null,
    nonce: state.nonce + 1,
  };
  emit();
}

export function closePotetoGuide(): void {
  if (!state.open) return;
  state = {
    ...state,
    open: false,
    openerComposer: null,
    nonce: state.nonce + 1,
  };
  emit();
}

export function setPotetoGuideOpen(open: boolean): void {
  if (open) {
    openPotetoGuide();
  } else {
    closePotetoGuide();
  }
}
