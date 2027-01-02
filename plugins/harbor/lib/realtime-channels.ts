/**
 * Consolidated realtime channels published by Harbor server and subscribed to
 * by the frontend singleton store. Three coarse-grained domain channels replace
 * eleven fine-grained channels while preserving selective slice refresh via
 * optional `scopes`.
 */

export type SidebarRealtimeScope =
  | "groups"
  | "order"
  | "pinned"
  | "lifecycle"
  | "colors"
  | "icons"
  | "captain";

export type ConfigRealtimeScope =
  | "appearance"
  | "viewPreferences"
  | "presets"
  | "agentAccess"
  | "nestMigration";

export const SIDEBAR_CHANNEL = "harbor:sidebar";
export const CONFIG_CHANNEL = "harbor:config";
export const FEATURES_CHANNEL = "harbor:features";
