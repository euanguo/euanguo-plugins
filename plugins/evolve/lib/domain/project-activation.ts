import type {
  ActivationReason,
  EvolveSettingsDto,
  ProjectActivationMode,
  ProjectSummary,
  WorkspaceTopology,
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
 * - Explicit exclusions always win.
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
  if (settings.disabledProjectKeys.includes(projectKey)) {
    return false;
  }
  if (settings.activationMode === "allowlist") {
    return settings.enabledProjectKeys.includes(projectKey);
  }
  return true;
}

/**
 * Resolves effective activation for both standalone repositories and multi-repo
 * composite workspaces.
 *
 * Precedence:
 * 1. `explicit-disabled` (`disabledProjectKeys`)
 * 2. `explicit-enabled` (`enabledProjectKeys`)
 * 3. `inherited-member` (composite workspaces activate if any active non-muted member is enabled)
 * 4. `default-mode`
 */
export function resolveProjectActivation(
  projectKey: string | null | undefined,
  settings: ProjectActivationSettings,
  options?: {
    readonly topology?: WorkspaceTopology;
    readonly memberProjectKeys?: readonly string[];
  },
): {
  readonly enabled: boolean;
  readonly reason: ActivationReason;
} {
  if (!projectKey) {
    return {
      enabled: settings.activationMode === "all_except_excluded",
      reason: "default-mode",
    };
  }
  if (settings.disabledProjectKeys.includes(projectKey)) {
    return { enabled: false, reason: "explicit-disabled" };
  }
  if (settings.enabledProjectKeys.includes(projectKey)) {
    return { enabled: true, reason: "explicit-enabled" };
  }
  if (
    options?.topology === "composite-workspace" &&
    options.memberProjectKeys &&
    options.memberProjectKeys.length > 0
  ) {
    const anyMemberEnabled = options.memberProjectKeys.some((memberKey) =>
      isProjectEnabled(memberKey, settings),
    );
    return { enabled: anyMemberEnabled, reason: "inherited-member" };
  }
  return {
    enabled: isProjectEnabled(projectKey, settings),
    reason: "default-mode",
  };
}

export function toggleProjectActivation(
  settings: ProjectActivationSettings,
  projectKey: string,
  enabled: boolean,
  options?: { readonly isComposite?: boolean },
): ProjectActivationSettings {
  const key = projectKey.trim();
  if (!key) return settings;

  const enabledSet = new Set(dedupeKeys(settings.enabledProjectKeys));
  const disabledSet = new Set(dedupeKeys(settings.disabledProjectKeys));

  if (enabled) {
    disabledSet.delete(key);
    if (
      settings.activationMode === "allowlist" ||
      enabledSet.size > 0 ||
      options?.isComposite
    ) {
      enabledSet.add(key);
    }
  } else {
    enabledSet.delete(key);
    // Composite workspaces must also record explicit disable overrides in allowlist
    // mode so inherited-member activation never silently turns them back on.
    if (
      settings.activationMode === "all_except_excluded" ||
      options?.isComposite
    ) {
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
  options?: { readonly compositeProjectKeys?: readonly string[] },
): ProjectActivationSettings {
  if (settings.activationMode === nextMode) return settings;
  const compositeSet = new Set(options?.compositeProjectKeys ?? []);

  if (nextMode === "allowlist") {
    // Preserve all currently active known projects so switching modes never surprises the user,
    // while retaining explicit composite-workspace exclusions so inherited activation cannot override them.
    const currentlyEnabled =
      settings.enabledProjectKeys.length > 0
        ? dedupeKeys(settings.enabledProjectKeys)
        : knownProjectKeys.filter((k) => isProjectEnabled(k, settings));
    const preservedDisabled = dedupeKeys(settings.disabledProjectKeys).filter(
      (k) => compositeSet.has(k),
    );
    return {
      activationMode: "allowlist",
      enabledProjectKeys: dedupeKeys(currentlyEnabled),
      disabledProjectKeys: preservedDisabled,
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

const EPHEMERAL_DRAFT_NAME_PATTERN = /^(?:draft|scratch|tmp|temp)(?:[-_][a-z0-9-]+)?$/iu;
const EPHEMERAL_COMPOSITE_NAME_PATTERN = /^(?:draft|scratch|tmp|temp|f|feat|desk)-[a-z0-9-]+$/iu;

/**
 * Identifies transient Harbor/scratch workspaces (e.g. `draft-*`, `f-*`, `feat-*`, `desk-*`)
 * that live as directory-identified plain or composite workspaces without their own Git identity.
 * Real `single-repo` / `bb-project` (`Personal`) entries are never flagged as ephemeral.
 */
export function isEphemeralWorkspace(args: {
  readonly displayName: string;
  readonly identitySource: string;
  readonly topology: WorkspaceTopology;
  readonly normalizedRemote?: string | null;
  readonly commonDir?: string | null;
}): boolean {
  if (args.identitySource !== "directory") return false;
  if (args.normalizedRemote || args.commonDir) return false;
  const name = args.displayName.trim();
  if (!name) return false;
  if (args.topology === "composite-workspace") {
    return EPHEMERAL_COMPOSITE_NAME_PATTERN.test(name);
  }
  if (args.topology === "plain-directory") {
    return EPHEMERAL_DRAFT_NAME_PATTERN.test(name);
  }
  return false;
}
