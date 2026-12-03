import type {
  EvolveSettingsDto,
  ProjectActivationMode,
  ProjectSummary,
} from "../schemas/evolve.ts";

export type ProjectActivationSettings = Pick<
  EvolveSettingsDto,
  "activationMode" | "enabledProjectKeys" | "disabledProjectKeys"
>;

export const DEFAULT_PROJECT_ACTIVATION_SETTINGS: ProjectActivationSettings = {
  activationMode: "all_except_excluded",
  enabledProjectKeys: [],
  disabledProjectKeys: [],
};

function dedupeKeys(keys: readonly string[]): string[] {
  return Array.from(
    new Set(keys.map((k) => k.trim()).filter((k) => k.length > 0)),
  );
}

/**
 * Resolves whether Evolve is active for a given canonical `projectKey`.
 * - `"all_except_excluded"` (default): active unless listed in `disabledProjectKeys`.
 * - `"allowlist"`: active only when explicitly listed in `enabledProjectKeys`.
 */
export function isProjectEnabled(
  projectKey: string | null | undefined,
  settings: ProjectActivationSettings,
): boolean {
  if (!projectKey) {
    return settings.activationMode === "all_except_excluded";
  }
  if (settings.activationMode === "allowlist") {
    return settings.enabledProjectKeys.includes(projectKey);
  }
  return !settings.disabledProjectKeys.includes(projectKey);
}

export function toggleProjectActivation(
  settings: ProjectActivationSettings,
  projectKey: string,
  enabled: boolean,
): ProjectActivationSettings {
  const key = projectKey.trim();
  if (!key) return settings;

  const enabledSet = new Set(dedupeKeys(settings.enabledProjectKeys));
  const disabledSet = new Set(dedupeKeys(settings.disabledProjectKeys));

  if (enabled) {
    disabledSet.delete(key);
    if (settings.activationMode === "allowlist" || enabledSet.size > 0) {
      enabledSet.add(key);
    }
  } else {
    enabledSet.delete(key);
    if (settings.activationMode === "all_except_excluded") {
      disabledSet.add(key);
    }
  }

  return {
    activationMode: settings.activationMode,
    enabledProjectKeys: Array.from(enabledSet),
    disabledProjectKeys: Array.from(disabledSet),
  };
}

export function switchActivationMode(
  settings: ProjectActivationSettings,
  nextMode: ProjectActivationMode,
  knownProjectKeys: readonly string[],
): ProjectActivationSettings {
  if (settings.activationMode === nextMode) return settings;

  if (nextMode === "allowlist") {
    // Preserve all currently active known projects so switching modes never surprises the user.
    const currentlyEnabled =
      settings.enabledProjectKeys.length > 0
        ? dedupeKeys(settings.enabledProjectKeys)
        : knownProjectKeys.filter((k) => isProjectEnabled(k, settings));
    return {
      activationMode: "allowlist",
      enabledProjectKeys: dedupeKeys(currentlyEnabled),
      disabledProjectKeys: [],
    };
  }

  // Switching back to all_except_excluded: exclude known projects that were NOT enabled.
  const enabledSet = new Set(dedupeKeys(settings.enabledProjectKeys));
  const nextDisabled =
    enabledSet.size > 0
      ? knownProjectKeys.filter((k) => !enabledSet.has(k))
      : dedupeKeys(settings.disabledProjectKeys);
  return {
    activationMode: "all_except_excluded",
    enabledProjectKeys: dedupeKeys(settings.enabledProjectKeys),
    disabledProjectKeys: dedupeKeys(nextDisabled),
  };
}

export function setBulkProjectsActivation(
  settings: ProjectActivationSettings,
  knownProjectKeys: readonly string[],
  enableAll: boolean,
): ProjectActivationSettings {
  const cleanKeys = dedupeKeys(knownProjectKeys);
  if (enableAll) {
    return {
      activationMode: settings.activationMode,
      enabledProjectKeys:
        settings.activationMode === "allowlist"
          ? cleanKeys
          : dedupeKeys(settings.enabledProjectKeys),
      disabledProjectKeys: [],
    };
  }
  return {
    activationMode: settings.activationMode,
    enabledProjectKeys: [],
    disabledProjectKeys:
      settings.activationMode === "all_except_excluded" ? cleanKeys : [],
  };
}

export function countEnabledProjects(
  projects: readonly Pick<ProjectSummary, "enabled">[],
): number {
  return projects.filter((p) => p.enabled).length;
}
