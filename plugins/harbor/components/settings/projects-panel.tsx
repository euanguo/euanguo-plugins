import { useEffect, useMemo, useRef, useState } from "react";
import { BadgeSwatch } from "@/components/ui/badge-swatch";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import type { SettingsSetter } from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import { PALETTE_PREVIEW_ROLES } from "@/lib/domain/color-roles";
import { errorMessage } from "@/lib/domain/rpc-error";
import {
  PALETTE_PRESET_OPTIONS,
  type PalettePreset,
  resolvePalette,
} from "@/lib/domain/preferences";
import { automaticProjectColor, projectBadgeLetter } from "@/lib/domain/project-colors";
import { cn } from "@/lib/ui/utils";

export interface ProjectsPanelProps {
  values: AppearanceValues;
  setAppearance: SettingsSetter;
  projects: readonly { id: string; name: string }[];
  overrides: ReadonlyMap<string, string>;
  isLoadingColors: boolean;
  setProjectColor: (projectId: string, color: string) => Promise<string>;
  resetProjectColor: (projectId: string) => Promise<void>;
  onResetAllAppearance: () => Promise<void>;
}

const PRESET_DESCRIPTIONS: Record<PalettePreset, string> = {
  Default: "Balanced blues, greens, and ambers tuned for daily triage.",
  "High contrast": "Sharper luminance separation between waiting, working, and idle.",
  "Colorblind-friendly": "Okabe-Ito palette distinguishable across red-green deficiencies.",
};

const dropKey = <T extends string>(prev: Record<string, T>, key: string) => {
  if (!(key in prev)) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
};

export function ProjectsPanel({
  values,
  setAppearance,
  projects,
  overrides,
  isLoadingColors,
  setProjectColor,
  resetProjectColor,
  onResetAllAppearance,
}: ProjectsPanelProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const [pendingColors, setPendingColors] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [resetAllError, setResetAllError] = useState<string | null>(null);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(
    () => () => {
      for (const h of timersRef.current.values()) clearTimeout(h);
      timersRef.current.clear();
    },
    [],
  );

  const clearTimer = (id: string) => {
    const h = timersRef.current.get(id);
    if (h !== undefined) {
      clearTimeout(h);
      timersRef.current.delete(id);
    }
  };

  const runColorOp = (projectId: string, fn: () => Promise<unknown>, fallbackErr: string) => {
    setSavingId(projectId);
    void fn()
      .then(() => setPendingColors((p) => dropKey(p, projectId)))
      .catch((err) => {
        setPendingColors((p) => dropKey(p, projectId));
        setRowErrors((p) => ({ ...p, [projectId]: errorMessage(err, fallbackErr) }));
      })
      .finally(() => setSavingId((c) => (c === projectId ? null : c)));
  };

  const handlePick = (projectId: string, color: string) => {
    setPendingColors((p) => ({ ...p, [projectId]: color }));
    setRowErrors((p) => dropKey(p, projectId));
    clearTimer(projectId);
    timersRef.current.set(
      projectId,
      setTimeout(() => {
        timersRef.current.delete(projectId);
        runColorOp(
          projectId,
          () => setProjectColor(projectId, color),
          "Failed to update project color",
        );
      }, 250),
    );
  };

  const filteredProjects = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
  }, [projects, filterQuery]);

  return (
    <div className="space-y-6">
      <section className="space-y-2.5">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Status Palette
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Choose a curated status color preset for thread indicators and PR states.
          </p>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {PALETTE_PRESET_OPTIONS.map((preset) => {
            const active = values.palettePreset === preset;
            const palette = resolvePalette(preset);
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (!active) setAppearance({ palettePreset: preset });
                }}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors",
                  active
                    ? "border-primary bg-primary/5"
                    : "border-border/70 bg-background/60 hover:border-border hover:bg-muted/30",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">{preset}</span>
                  {active ? (
                    <Pill variant="emphasis" size="sm">
                      Active
                    </Pill>
                  ) : null}
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {PRESET_DESCRIPTIONS[preset]}
                </p>
                <div aria-hidden="true" className="mt-auto flex items-center gap-1.5 pt-1">
                  {PALETTE_PREVIEW_ROLES.map((item) => (
                    <span
                      key={item.role}
                      title={item.label}
                      className="size-3 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                      style={{ backgroundColor: palette[item.role] }}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Project Badge Colors
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Pick a swatch color to save automatically across your sidebar.
            </p>
          </div>
          {isLoadingColors ? (
            <span className="text-[11px] text-muted-foreground">Loading...</span>
          ) : null}
        </div>
        {projects.length > 8 ? (
          <Input
            type="search"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter projects..."
            aria-label="Filter projects"
            className="h-8 text-xs"
          />
        ) : null}
        {filteredProjects.length === 0 ? (
          <p className="rounded-md border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
            {projects.length === 0
              ? "No projects registered in this sidebar yet."
              : "No projects match that filter."}
          </p>
        ) : (
          <div className="divide-y divide-border/40 rounded-lg border border-border/60">
            {filteredProjects.map((project) => {
              const saved = overrides.get(project.id);
              const pending = pendingColors[project.id];
              const color = pending ?? saved ?? automaticProjectColor(project.id);
              const customized = pending !== undefined || saved !== undefined;
              const saving = savingId === project.id;
              const rowError = rowErrors[project.id];
              return (
                <div key={project.id} className="flex flex-col gap-1.5 px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BadgeSwatch backgroundColor={color} className="size-6 shrink-0 text-[11px]">
                        {projectBadgeLetter(project.name)}
                      </BadgeSwatch>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground">
                          {project.name}
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {color} · {saving ? "Saving..." : customized ? "Custom" : "Automatic"}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <input
                        type="color"
                        value={color}
                        aria-label={`Badge color for ${project.name}`}
                        onChange={(e) => handlePick(project.id, e.target.value)}
                        className="size-7 cursor-pointer rounded border border-border/70 bg-transparent p-0.5"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!customized || saving}
                        onClick={() => {
                          clearTimer(project.id);
                          setPendingColors((p) => dropKey(p, project.id));
                          setRowErrors((p) => dropKey(p, project.id));
                          runColorOp(
                            project.id,
                            () => resetProjectColor(project.id),
                            "Failed to reset project color",
                          );
                        }}
                        className="h-7 px-2 text-xs"
                      >
                        <Icon name="ArchiveRestore" className="mr-1 size-3" aria-hidden />
                        Reset
                      </Button>
                    </div>
                  </div>
                  {rowError ? (
                    <p role="alert" className="text-[11px] text-destructive">
                      {rowError}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border/60 bg-muted/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-foreground">Reset appearance to defaults</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Restores sidebar layout, palette preset, and feature template settings. Custom project
              badge colors are preserved.
            </p>
          </div>
          {confirmResetAll ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={resettingAll}
                onClick={() => {
                  setConfirmResetAll(false);
                  setResetAllError(null);
                }}
                className="h-7 text-xs"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={resettingAll}
                onClick={() => {
                  setResettingAll(true);
                  setResetAllError(null);
                  void onResetAllAppearance()
                    .then(() => setConfirmResetAll(false))
                    .catch((err) =>
                      setResetAllError(errorMessage(err, "Failed to reset appearance")),
                    )
                    .finally(() => setResettingAll(false));
                }}
                className="h-7 text-xs"
              >
                {resettingAll ? "Resetting..." : "Confirm reset"}
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmResetAll(true)}
              className="h-7 text-xs"
            >
              Reset defaults
            </Button>
          )}
        </div>
        {resetAllError ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {resetAllError}
          </p>
        ) : null}
      </section>
    </div>
  );
}
