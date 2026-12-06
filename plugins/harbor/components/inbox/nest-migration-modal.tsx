import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { GroupIcon } from "@/components/ui/group-icon";
import { Modal } from "@/components/ui/modal";
import type { NestMigrationApi } from "@/hooks/use-harbor-mutations";
import type { NestMigrationCounts } from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";

const pendingGroups = (c: NestMigrationCounts) => c.groups + c.memberships + c.manualOrders;
const pendingFeatures = (c: NestMigrationCounts) =>
  c.features +
  c.featureBranches +
  c.featureAdoptions +
  c.featureBriefs +
  c.featureDecisions +
  c.featureRefs;
const pendingExtras = (c: NestMigrationCounts) => c.badgeColors + c.lifecycle;
const plural = (n: number, s: string, p = `${s}s`) => `${n} ${n === 1 ? s : p}`;

function formatImportSummary(c: NestMigrationCounts): string {
  const parts = [
    c.groups > 0 && plural(c.groups, "group"),
    c.memberships > 0 && plural(c.memberships, "assignment"),
    c.manualOrders > 0 && plural(c.manualOrders, "order"),
    c.features > 0 && plural(c.features, "feature"),
    c.badgeColors > 0 && plural(c.badgeColors, "color"),
    c.lifecycle > 0 && plural(c.lifecycle, "shelf item"),
  ].filter((x): x is string => Boolean(x));
  return parts.length > 0 ? `Imported ${parts.join(", ")}.` : "Migration finished.";
}

function MigrationSection({
  id,
  title,
  pending,
  checked,
  disabled,
  badgeText,
  onCheckedChange,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly pending: number;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly badgeText: string;
  readonly onCheckedChange: (v: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label
          htmlFor={id}
          className={cn(
            "flex items-center gap-2 font-medium",
            disabled
              ? "cursor-not-allowed text-muted-foreground"
              : "cursor-pointer text-foreground",
          )}
        >
          <Checkbox
            id={id}
            checked={checked && pending > 0}
            disabled={disabled}
            onCheckedChange={(c) => onCheckedChange(c === true)}
            className="disabled:border-muted-foreground/50 disabled:bg-muted/40 disabled:opacity-70"
          />
          <span>{title}</span>
        </Label>
        <span
          className={cn(
            "rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums",
            pending > 0 ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
          )}
        >
          {badgeText}
        </span>
      </div>
      {children}
    </section>
  );
}

/** Interactive dry-run preview & one-click migration dialog from Nest. */
export function NestMigrationModal({
  open,
  migration,
  onClose,
}: {
  open: boolean;
  migration: NestMigrationApi;
  onClose: () => void;
}) {
  const { preview, loading, busy, error, apply } = migration;
  const baseId = useId();
  const [includeGroups, setIncludeGroups] = useState(true);
  const [includeFeatures, setIncludeFeatures] = useState(true);
  const [includeExtras, setIncludeExtras] = useState(true);

  const groupsPending = preview ? pendingGroups(preview.pending) : 0;
  const featuresPending = preview ? pendingFeatures(preview.pending) : 0;
  const extrasPending = preview ? pendingExtras(preview.pending) : 0;

  useEffect(() => {
    if (!open || !preview) return;
    setIncludeGroups(pendingGroups(preview.pending) > 0);
    setIncludeFeatures(pendingFeatures(preview.pending) > 0);
    setIncludeExtras(pendingExtras(preview.pending) > 0);
  }, [open, preview]);

  const selectedHasPending =
    (includeGroups && groupsPending > 0) ||
    (includeFeatures && featuresPending > 0) ||
    (includeExtras && extrasPending > 0);

  const handleApply = async () => {
    try {
      const result = await apply({ includeGroups, includeFeatures, includeExtras });
      if (result.status === "migrated") {
        toast.success(formatImportSummary(result.imported));
        if (!result.preview.hasPendingData) onClose();
      } else if (result.status === "nothing-to-migrate") {
        toast.message("Everything selected is already in Harbor.");
      }
    } catch {
      /* inline error state handles display */
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Migrate from Nest"
      subtitle="Preview & import groups, features (in-place), colors, and thread shelves"
      icon="FolderSync"
      width="33rem"
      busy={busy}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onClose}
            className="h-7 text-xs"
          >
            {preview?.hasPendingData ? "Cancel" : "Close"}
          </Button>
          {preview?.sourceFound && preview.hasPendingData ? (
            <Button
              type="button"
              size="sm"
              disabled={busy || !selectedHasPending}
              onClick={() => void handleApply()}
              className="h-7 text-xs"
            >
              {busy ? "Migrating..." : "Migrate selected"}
            </Button>
          ) : null}
        </div>
      }
    >
      <div data-harbor-nest-migration-modal="" className="space-y-3 text-xs">
        {loading && !preview ? (
          <div className="py-6 text-center text-muted-foreground">Scanning Nest database...</div>
        ) : !preview?.sourceFound ? (
          <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-muted-foreground">
            No local Nest database was detected alongside Harbor. Nothing to import.
          </div>
        ) : (
          <>
            <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
              <Icon name="Info" className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Non-destructive import: existing Harbor records stay untouched. Nest Features stay
                in their original folders with zero file copying.
              </span>
            </div>
            {!preview.hasPendingData ? (
              <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-foreground">
                <Icon name="Check" className="harbor-text-success size-4 shrink-0" aria-hidden />
                <span>
                  All detected Nest groups, features, and preferences are already in Harbor.
                </span>
              </div>
            ) : null}

            <MigrationSection
              id={`${baseId}-groups`}
              title="Groups & sorting order"
              pending={groupsPending}
              checked={includeGroups}
              disabled={busy || groupsPending === 0}
              badgeText={
                groupsPending > 0
                  ? preview.pending.groups === 0 && preview.pending.memberships === 0
                    ? plural(preview.pending.manualOrders, "order")
                    : `${plural(preview.pending.groups, "group")} · ${plural(preview.pending.memberships, "project")}`
                  : "Already synced"
              }
              onCheckedChange={setIncludeGroups}
            >
              {preview.groups.length === 0 ? (
                <p className="mt-2 pl-6 text-[11px] text-muted-foreground">
                  No project groups found in Nest.
                </p>
              ) : (
                <div className="mt-2.5 space-y-1.5 pl-6">
                  {preview.groups.map((g) => (
                    <div
                      key={g.id}
                      className="flex items-center gap-2 rounded-md border border-border/40 bg-background/50 px-2.5 py-1.5"
                    >
                      <GroupIcon name={g.icon} className="size-3.5" ariaHidden />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {g.name}
                      </span>
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {plural(g.memberCount, "project")}
                      </span>
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] leading-none",
                          g.willImport ? "harbor-badge-success" : "bg-muted text-muted-foreground",
                        )}
                      >
                        {g.alreadyExists ? "Existing" : "Import"}
                      </span>
                    </div>
                  ))}
                  {preview.pending.manualOrders > 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      + {plural(preview.pending.manualOrders, "custom manual ordering scope")}
                    </p>
                  ) : null}
                </div>
              )}
            </MigrationSection>

            <MigrationSection
              id={`${baseId}-features`}
              title="Features (in-place folders)"
              pending={featuresPending}
              checked={includeFeatures}
              disabled={busy || featuresPending === 0}
              badgeText={
                featuresPending > 0
                  ? preview.pending.features === 0 && preview.pending.featureDecisions === 0
                    ? plural(featuresPending, "item")
                    : `${plural(preview.pending.features, "feature")} · ${plural(preview.pending.featureDecisions, "decision")}`
                  : preview.features.length > 0
                    ? "Already synced"
                    : "None in Nest"
              }
              onCheckedChange={setIncludeFeatures}
            >
              {preview.features.length === 0 ? (
                <p className="mt-2 pl-6 text-[11px] text-muted-foreground">
                  No features found in Nest database.
                </p>
              ) : (
                <div className="mt-2.5 space-y-1.5 pl-6">
                  {preview.features.map((f) => (
                    <div
                      key={f.id}
                      className="rounded-md border border-border/40 bg-background/50 px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <Icon
                          name="Puzzle"
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {f.name}
                        </span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                          {f.state}
                        </span>
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] leading-none",
                            f.willImport
                              ? "harbor-badge-success"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {f.alreadyExists ? "Existing" : "Import"}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                        {f.rootPath ? (
                          <span className="max-w-full truncate font-mono" title={f.rootPath}>
                            {f.rootPath}
                          </span>
                        ) : null}
                        {f.branchCount > 0 ? (
                          <span>{plural(f.branchCount, "branch", "branches")}</span>
                        ) : null}
                        {f.hasBrief ? <span>brief</span> : null}
                        {f.decisionCount > 0 ? (
                          <span>{plural(f.decisionCount, "decision")}</span>
                        ) : null}
                        {f.refCount > 0 ? <span>{plural(f.refCount, "ref")}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </MigrationSection>

            <MigrationSection
              id={`${baseId}-extras`}
              title="Custom colors & thread shelves"
              pending={extrasPending}
              checked={includeExtras}
              disabled={busy || extrasPending === 0}
              badgeText={
                extrasPending > 0
                  ? `${plural(preview.pending.badgeColors, "color")} · ${plural(preview.pending.lifecycle, "thread")}`
                  : "Already synced"
              }
              onCheckedChange={setIncludeExtras}
            >
              <p className="mt-1.5 pl-6 text-[11px] text-muted-foreground">
                Preserves project badge hex overrides plus settled and snoozed thread states.
              </p>
            </MigrationSection>
          </>
        )}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
