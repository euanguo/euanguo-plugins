import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { BadgeSwatch } from "@/components/ui/badge-swatch";
import { Button } from "@bb-ui/button";
import { Icon, type IconName } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import {
  type SettingsSetter,
  SettingsRowLabel,
  SettingsToggle,
} from "@/components/ui/settings-row";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useFeatureGitMutations, useFeaturePresets } from "@/hooks/use-feature-git";
import { errorMessage } from "@/lib/domain/rpc-error";
import {
  canonicalPresetName,
  type FeaturePreset,
  validPresetName,
} from "@/lib/domain/feature-presets";
import { featureRootParent } from "@/lib/domain/feature-root";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import {
  ALL_FEATURE_ROW_ICONS_PATCH,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  FEATURE_ROW_ICON_ITEMS,
  featureRowIconPatch,
  type HarborPreferences,
  normalizeFeatureBranchTemplate,
  normalizeFeatureDefaultBase,
  visibleFeatureRowIconCount,
} from "@/lib/domain/preferences";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import { type AgentAccessTier, toolsForAccessTier } from "@/lib/domain/agent-access";
import { automaticProjectColor } from "@/lib/domain/project-colors";
import { cn, formatHomePathForDisplay } from "@/lib/ui/utils";

export type { AgentAccessTier };

const LazyCaptainSettingsSection = lazy(() =>
  import("@/components/captain/captain-settings-section").then((m) => ({
    default: m.CaptainSettingsSection,
  })),
);

export interface AgentAccessSectionProps {
  tier: AgentAccessTier;
  busy?: boolean;
  error?: string | null;
  onChangeTier: (tier: AgentAccessTier) => void;
}

const TIER_OPTIONS: readonly {
  readonly value: AgentAccessTier;
  readonly label: string;
  readonly description: string;
  readonly badgeText: string;
  readonly badgeVariant: "secondary" | "outline";
  readonly icon: IconName;
}[] = [
  {
    value: "off",
    label: "Off",
    description: "Agents receive no Harbor MCP tools or Harbor system instructions.",
    badgeText: "0 context",
    badgeVariant: "secondary",
    icon: "CircleX",
  },
  {
    value: "read-only",
    label: "Read-only",
    description:
      "Agents can inspect sidebar structure, feature status, and repo diagnostics without mutating state.",
    badgeText: "Recommended",
    badgeVariant: "outline",
    icon: "Info",
  },
  {
    value: "full",
    label: "Full control",
    description:
      "Agents can create and modify features, sidebar groups, workspace aliases, and thread state.",
    badgeText: "Writes enabled",
    badgeVariant: "outline",
    icon: "SlidersHorizontal",
  },
];

export function AgentAccessSection({
  tier,
  busy = false,
  error = null,
  onChangeTier,
}: AgentAccessSectionProps) {
  const activeTools = toolsForAccessTier(tier, { insideFeature: true });
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Agent Sidebar Access
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Controls Harbor instructions and MCP tools injected into agent threads.
        </p>
      </div>
      <div className="grid gap-2">
        {TIER_OPTIONS.map((opt) => {
          const active = opt.value === tier;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={busy}
              aria-pressed={active}
              onClick={() => {
                if (!active) onChangeTier(opt.value);
              }}
              className={cn(
                "flex items-start justify-between gap-3 rounded-lg border p-3 text-left transition-colors",
                active
                  ? "border-primary bg-primary/5"
                  : "border-border/70 bg-background/60 hover:border-border hover:bg-muted/30",
                busy && "opacity-60",
              )}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <Icon
                  name={opt.icon}
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    active ? "text-primary" : "text-muted-foreground",
                  )}
                  aria-hidden
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">{opt.label}</div>
                  <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                    {opt.description}
                  </p>
                </div>
              </div>
              <Pill variant={opt.badgeVariant} size="sm" className="shrink-0">
                {opt.badgeText}
              </Pill>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span>Active tools ({activeTools.length}):</span>
        {activeTools.length === 0 ? (
          <span>none</span>
        ) : (
          activeTools.map((tool) => (
            <code
              key={tool}
              className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground"
            >
              {tool}
            </code>
          ))
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export interface AgentFeaturesPanelProps {
  agentTier: AgentAccessTier;
  agentBusy?: boolean;
  agentError?: string | null;
  onChangeAgentTier: (tier: AgentAccessTier) => void;
  preferences: HarborPreferences;
  setAppearance: SettingsSetter;
  features: readonly Feature[];
  members: readonly FeatureMember[];
  featuresReady: boolean;
}

export function AgentFeaturesPanel({
  agentTier,
  agentBusy = false,
  agentError = null,
  onChangeAgentTier,
  preferences,
  setAppearance,
  features,
  members,
  featuresReady,
}: AgentFeaturesPanelProps) {
  const [branchDraft, setBranchDraft] = useState(preferences.featureBranchTemplate);
  const [baseDraft, setBaseDraft] = useState(preferences.featureDefaultBase);
  const [copiedRoot, setCopiedRoot] = useState<string | null>(null);
  const presetsQuery = useFeaturePresets(true);
  const { savePreset, deletePreset } = useFeatureGitMutations();
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyPresetId, setBusyPresetId] = useState<string | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);

  useEffect(() => {
    setBranchDraft(preferences.featureBranchTemplate);
  }, [preferences.featureBranchTemplate]);
  useEffect(() => {
    setBaseDraft(preferences.featureDefaultBase);
  }, [preferences.featureDefaultBase]);
  useEffect(() => {
    if (copiedRoot === null) return;
    const h = setTimeout(() => setCopiedRoot(null), 1800);
    return () => clearTimeout(h);
  }, [copiedRoot]);

  const featureCounts = useMemo(() => {
    let active = 0,
      parked = 0,
      archived = 0;
    const roots = new Set<string>();
    for (const f of features) {
      if (f.state === "active") active += 1;
      else if (f.state === "parked") parked += 1;
      else archived += 1;
      if (f.rootPath?.trim()) roots.add(featureRootParent(f.rootPath));
    }
    return { active, parked, archived, roots: [...roots].sort() };
  }, [features]);

  const commitDraft = (kind: "branch" | "base", raw: string) => {
    if (kind === "branch") {
      const next = normalizeFeatureBranchTemplate(raw.trim() || DEFAULT_FEATURE_BRANCH_TEMPLATE);
      if (!next) {
        setBranchDraft(preferences.featureBranchTemplate);
        return;
      }
      setBranchDraft(next);
      if (next !== preferences.featureBranchTemplate)
        setAppearance({ featureBranchTemplate: next });
    } else {
      const next = normalizeFeatureDefaultBase(raw);
      if (next === null) {
        setBaseDraft(preferences.featureDefaultBase);
        return;
      }
      setBaseDraft(next);
      if (next !== preferences.featureDefaultBase) setAppearance({ featureDefaultBase: next });
    }
  };

  const commitPresetRename = async (preset: FeaturePreset) => {
    const nextName = canonicalPresetName(presetNameDraft);
    if (!validPresetName(nextName)) {
      setPresetError("Preset name must be 1–60 printable characters.");
      return;
    }
    if (nextName === preset.name) {
      setEditingPresetId(null);
      return;
    }
    setBusyPresetId(preset.id);
    setPresetError(null);
    try {
      await savePreset.mutate({
        id: preset.id,
        name: nextName,
        baseBranch: preset.baseBranch || null,
        repos: preset.repos.map((r) => ({ ...r })),
      });
      setEditingPresetId(null);
      await presetsQuery.refetch();
    } catch (err) {
      setPresetError(errorMessage(err, "Failed to rename feature preset"));
    } finally {
      setBusyPresetId(null);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    setBusyPresetId(presetId);
    setPresetError(null);
    try {
      await deletePreset.mutate({ id: presetId });
      setConfirmDeleteId(null);
      await presetsQuery.refetch();
    } catch (err) {
      setPresetError(errorMessage(err, "Failed to delete feature preset"));
    } finally {
      setBusyPresetId(null);
    }
  };

  const presets = presetsQuery.data?.presets ?? [];
  const rowIcons = preferences.featureRowIcons;
  const visibleIconCount = visibleFeatureRowIconCount(rowIcons);
  const hiddenLabels = FEATURE_ROW_ICON_ITEMS.filter((i) => !rowIcons[i.id]).map(
    (i) => i.shortLabel,
  );

  return (
    <div className="space-y-8">
      <AgentAccessSection
        tier={agentTier}
        busy={agentBusy}
        error={agentError}
        onChangeTier={onChangeAgentTier}
      />

      <Suspense fallback={null}>
        <LazyCaptainSettingsSection agentTier={agentTier} />
      </Suspense>

      <section className="space-y-2 border-t border-border/60 pt-6">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Feature Workspace Defaults
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Applied when creating new multi-repository features from the Feature Hub.
          </p>
        </div>
        <div className="divide-y divide-border/40">
          {[
            {
              id: "harbor-feature-branch-template",
              label: "Default branch template",
              hint: "Supports {slug}; defaults to feat/{slug}.",
              val: branchDraft,
              set: setBranchDraft,
              ph: DEFAULT_FEATURE_BRANCH_TEMPLATE,
              kind: "branch" as const,
              dirty: preferences.featureBranchTemplate !== DEFAULT_FEATURE_BRANCH_TEMPLATE,
              resetLabel: "Reset",
              defVal: DEFAULT_FEATURE_BRANCH_TEMPLATE,
            },
            {
              id: "harbor-feature-default-base",
              label: "Default base branch",
              hint: "Leave blank to detect each repository's HEAD or default branch.",
              val: baseDraft,
              set: setBaseDraft,
              ph: "Auto-detect",
              kind: "base" as const,
              dirty: preferences.featureDefaultBase !== DEFAULT_FEATURE_BASE_BRANCH,
              resetLabel: "Clear",
              defVal: DEFAULT_FEATURE_BASE_BRANCH,
            },
          ].map((f) => (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <SettingsRowLabel htmlFor={f.id} label={f.label} hint={f.hint} />
              <div className="flex items-center gap-1.5">
                <Input
                  id={f.id}
                  value={f.val}
                  onChange={(e) => f.set(e.target.value)}
                  onBlur={(e) => commitDraft(f.kind, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitDraft(f.kind, e.currentTarget.value);
                  }}
                  placeholder={f.ph}
                  className="h-7 w-48 font-mono text-xs"
                />
                {f.dirty ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => commitDraft(f.kind, f.defVal)}
                  >
                    {f.resetLabel}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3 border-t border-border/60 pt-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Feature Row Icons
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Choose which trailing icons stay on Feature rows. Hidden actions stay in the
              right-click menu; repository counts stay in hover previews.
            </p>
          </div>
          {visibleIconCount < FEATURE_ROW_ICON_ITEMS.length ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 px-2 text-xs"
              onClick={() => setAppearance(ALL_FEATURE_ROW_ICONS_PATCH)}
            >
              Show all
            </Button>
          ) : null}
        </div>
        <div
          data-testid="feature-row-icons-preview"
          className="rounded-lg border border-border/60 bg-muted/20 p-3"
        >
          <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="font-medium uppercase tracking-wider">Row preview</span>
            <span className="font-mono tabular-nums">
              {visibleIconCount}/{FEATURE_ROW_ICON_ITEMS.length} inline
            </span>
          </div>
          <div className="flex h-7 items-center gap-1.5 rounded-md border border-border/60 bg-background/90 px-1.5">
            <BadgeSwatch
              backgroundColor={automaticProjectColor("checkout-flow")}
              className="size-5 text-[10px]"
            >
              C
            </BadgeSwatch>
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground/90">
              Checkout flow
            </span>
            {rowIcons.repoCount ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs tabular-nums text-muted-foreground/75">
                <Icon name="FolderGit" className="size-2.5 opacity-70" aria-hidden />2
              </span>
            ) : null}
            <span className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
              {rowIcons.newThread ? (
                <span className="flex size-5 items-center justify-center rounded-md">
                  <Icon name="Plus" className="size-3" aria-hidden />
                </span>
              ) : null}
              {rowIcons.hub ? (
                <span className="flex size-5 items-center justify-center rounded-md">
                  <Icon name="Layers" className="size-3" aria-hidden />
                </span>
              ) : null}
              {rowIcons.disclosure ? (
                <span className="flex size-5 items-center justify-center rounded-md">
                  <Icon name="ChevronDown" className="size-3" aria-hidden />
                </span>
              ) : null}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            {hiddenLabels.length === 0
              ? "All 4 icons shown inline on Feature rows."
              : `Hidden on row (right-click / hover): ${hiddenLabels.join(", ")}`}
          </p>
        </div>
        <div className="divide-y divide-border/40">
          {FEATURE_ROW_ICON_ITEMS.map((item) => (
            <SettingsToggle
              key={item.id}
              label={item.label}
              hint={item.hint}
              value={rowIcons[item.id]}
              onChange={(visible) => setAppearance(featureRowIconPatch(item.id, visible))}
            />
          ))}
        </div>
      </section>

      <section className="space-y-3 border-t border-border/60 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Feature Workspaces
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Cross-repository feature directories managed on disk.
            </p>
          </div>
          {featuresReady ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Pill variant="secondary" size="sm">
                {featureCounts.active} active
              </Pill>
              <Pill variant="outline" size="sm">
                {featureCounts.parked} parked
              </Pill>
              <Pill variant="outline" size="sm">
                {featureCounts.archived} archived
              </Pill>
              <Pill variant="outline" size="sm">
                {members.length} worktrees
              </Pill>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">Loading...</span>
          )}
        </div>
        {featureCounts.roots.length === 0 ? (
          <p className="rounded-md border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
            Feature folders are created under your bb data directory (<code>harbor-features/</code>)
            when you create your first feature.
          </p>
        ) : (
          <div className="divide-y divide-border/40 rounded-lg border border-border/60">
            {featureCounts.roots.map((rootPath) => (
              <div key={rootPath} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Icon
                    name="FolderGit"
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <TruncateStart title={rootPath} className="font-mono text-xs text-foreground">
                    {formatHomePathForDisplay(rootPath)}
                  </TruncateStart>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 shrink-0 px-2 text-xs"
                  onClick={() =>
                    void copyWithAnnouncement(rootPath, "Feature root path").then((ok) => {
                      if (ok) setCopiedRoot(rootPath);
                    })
                  }
                >
                  <Icon
                    name={copiedRoot === rootPath ? "Check" : "Copy"}
                    className="mr-1 size-3"
                    aria-hidden
                  />
                  {copiedRoot === rootPath ? "Copied" : "Copy"}
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2.5 border-t border-border/60 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Saved Feature Presets
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Reusable multi-repo templates saved from Feature creation or Workspace imports.
            </p>
          </div>
          {presets.length > 0 ? (
            <Pill variant="secondary" size="sm">
              {presets.length}
            </Pill>
          ) : null}
        </div>
        {presetError ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {presetError}
          </p>
        ) : null}
        {presetsQuery.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading presets...</p>
        ) : presetsQuery.error ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span>{errorMessage(presetsQuery.error, "Failed to load feature presets")}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 text-[11px]"
              onClick={() => void presetsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : presets.length === 0 ? (
          <p className="rounded-md border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
            No saved feature presets yet. Save a repository selection when creating a feature.
          </p>
        ) : (
          <div className="divide-y divide-border/40 rounded-lg border border-border/60">
            {presets.map((preset) => {
              const editing = editingPresetId === preset.id;
              const confirming = confirmDeleteId === preset.id;
              const busy = busyPresetId === preset.id;
              return (
                <div
                  key={preset.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  {editing ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Input
                        value={presetNameDraft}
                        aria-label={`Rename preset ${preset.name}`}
                        onChange={(e) => setPresetNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitPresetRename(preset);
                          else if (e.key === "Escape") {
                            setEditingPresetId(null);
                            setPresetError(null);
                          }
                        }}
                        className="h-7 max-w-xs text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void commitPresetRename(preset)}
                        className="h-7 px-2 text-xs"
                      >
                        <Icon name="Check" className="mr-1 size-3" aria-hidden />
                        Save
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={busy}
                        aria-label="Cancel preset rename"
                        onClick={() => {
                          setEditingPresetId(null);
                          setPresetError(null);
                        }}
                        className="size-7"
                      >
                        <Icon name="X" className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="flex min-w-0 items-center gap-2">
                        <Icon
                          name="Layers"
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <span className="truncate text-xs font-medium text-foreground">
                          {preset.name}
                        </span>
                        <Pill variant="outline" size="sm">
                          {preset.repos.length} {preset.repos.length === 1 ? "repo" : "repos"}
                        </Pill>
                        {preset.baseBranch ? (
                          <Pill variant="secondary" size="sm">
                            {preset.baseBranch}
                          </Pill>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {confirming ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-7 px-2 text-xs"
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => void handleDeletePreset(preset.id)}
                              className="h-7 px-2 text-xs"
                            >
                              {busy ? "Deleting..." : "Confirm"}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`Rename preset ${preset.name}`}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setPresetError(null);
                                setEditingPresetId(preset.id);
                                setPresetNameDraft(preset.name);
                              }}
                              className="h-7 px-2 text-xs"
                            >
                              Rename
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`Delete preset ${preset.name}`}
                              onClick={() => {
                                setEditingPresetId(null);
                                setPresetError(null);
                                setConfirmDeleteId(preset.id);
                              }}
                              className="size-7 text-muted-foreground hover:text-destructive"
                            >
                              <Icon name="Trash2" className="size-3.5" aria-hidden />
                            </Button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
