/** Single source of truth for Belay identifiers, prefixes, and default paths. */
export interface BelayBranding {
  readonly id: string;
  readonly displayName: string;
  readonly cliBin: string;
  readonly toolPrefix: string;
  readonly dataDirName: string;
  readonly dbFileName: string;
  readonly workspaceSiblingDir: string;
  readonly refPrefix: string;
  readonly envPrefix: string;
  readonly commitIdentityName: string;
  readonly commitIdentityEmail: string;
  readonly defaultPresetDirs: readonly string[];
}

export const BELAY_BRANDING: BelayBranding = {
  id: "belay",
  displayName: "Belay",
  cliBin: "belay",
  toolPrefix: "belay_",
  dataDirName: ".belay",
  dbFileName: "belay.db",
  workspaceSiblingDir: ".belay-workspaces",
  refPrefix: "refs/belay",
  envPrefix: "BELAY_",
  commitIdentityName: "Belay Harness",
  commitIdentityEmail: "belay@example.invalid",
  defaultPresetDirs: [".belay", ".agents/belay"],
};
