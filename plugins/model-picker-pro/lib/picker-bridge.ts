export interface ComposerSelectionSnapshot {
  providerId?: string;
  model?: string;
  reasoningLevel?: string;
  serviceTier?: string;
}

export interface ComposerBridge {
  getSelection(): ComposerSelectionSnapshot | null;
  setSelection(selection: ComposerSelectionSnapshot): Promise<unknown>;
}

export const BRIDGE_ATTR = "data-bb-mpp-bridge";

export interface BridgeHostNode extends HTMLElement {
  __bbModelPickerPro?: ComposerBridge;
}

let fallbackBridge: ComposerBridge | null = null;

export function setFallbackComposerBridge(bridge: ComposerBridge | null): void {
  fallbackBridge = bridge;
}

export function getFallbackComposerBridge(): ComposerBridge | null {
  return fallbackBridge;
}
