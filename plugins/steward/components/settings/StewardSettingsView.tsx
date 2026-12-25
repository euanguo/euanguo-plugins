import { useEffect, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@bb-ui/breadcrumb";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  SettingsList,
  SettingsListItem,
} from "@bb-ui/settings-section";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type { StewardRecord } from "../../lib/domain/types.ts";
import { attachWindowEscapeGuard, interceptPanelEscape } from "../../lib/ui/escape-guard.ts";
import type { StewardSettingsSubpage } from "../../lib/ui/panel-tabs.ts";
import { buildStewardSubPath } from "../../lib/ui/route.ts";
import { StewardRuntimeProjectSection } from "./StewardRuntimeProjectSection.tsx";
import { StewardSoulMemorySection } from "./StewardSoulMemorySection.tsx";

const SUBPAGE_LABELS: Record<StewardSettingsSubpage, string> = {
  "soul-memory": "Soul & Memory",
  runtime: "Runtime & Project",
  danger: "Danger Zone",
};

export function StewardSettingsView({
  steward,
  initialSubpage = null,
  enabled,
  onExit,
}: {
  readonly steward: StewardRecord;
  readonly initialSubpage?: StewardSettingsSubpage | null;
  readonly enabled: boolean;
  readonly onExit: () => void;
}) {
  const rpc = useStewardRpcClient();
  const navigate = useBbNavigate();
  const { stewards } = useStewardsList();
  const rootRef = useRef<HTMLDivElement | null>(null);

  const [subpage, setSubpage] = useState<StewardSettingsSubpage | null>(initialSubpage);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setSubpage(initialSubpage);
  }, [initialSubpage]);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  const openSubpage = (next: StewardSettingsSubpage | null) => {
    setSubpage(next);
    requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
  };

  const stepBack = () => {
    if (subpage) {
      openSubpage(null);
      return;
    }
    onExit();
  };

  // Intercept Escape at window capture phase before BB's global "Back to app" handler.
  useEffect(() => {
    return attachWindowEscapeGuard(rootRef.current, () => {
      if (deleteOpen) return;
      if (subpage) {
        setSubpage(null);
        requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
      } else {
        onExit();
      }
    });
  }, [subpage, deleteOpen, onExit]);

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteSteward", { stewardId: steward.id });
      const remaining = stewards.filter((entry) => entry.steward.id !== steward.id);
      setDeleteOpen(false);
      invalidateStewardScopes(undefined, ["stewards"]);
      onExit();
      navigate.toPluginPanel("steward", {
        subPath: remaining[0]
          ? buildStewardSubPath({ slug: remaining[0].steward.slug })
          : undefined,
        replace: true,
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not delete steward",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section
      ref={rootRef}
      aria-label="Steward settings"
      tabIndex={-1}
      data-steward-settings-view=""
      onKeyDown={(event) => {
        interceptPanelEscape(event, stepBack);
      }}
      className="flex h-full min-h-0 flex-col bg-background outline-none"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Button type="button" variant="ghost" size="icon" aria-label="Back" onClick={stepBack}>
          <Icon name="ArrowLeft" className="size-4" aria-hidden="true" />
        </Button>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <Button type="button" variant="ghost" size="sm" onClick={onExit}>
                  {steward.name}
                </Button>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              {subpage ? (
                <BreadcrumbLink asChild>
                  <Button type="button" variant="ghost" size="sm" onClick={() => openSubpage(null)}>
                    Settings
                  </Button>
                </BreadcrumbLink>
              ) : (
                <BreadcrumbPage>Settings</BreadcrumbPage>
              )}
            </BreadcrumbItem>
            {subpage ? (
              <>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{SUBPAGE_LABELS[subpage]}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            ) : null}
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
      >
        <div className="space-y-4 p-3.5">
          {subpage === null ? (
            <SettingsList label="Steward settings">
              <SettingsListItem
                title="Soul & Memory"
                description="Edit SOUL.md and MEMORY.md with CAS protection, inspect topics and monthly journals, or forget a fact."
                leading={<Icon name="FileText" className="size-4 text-muted-foreground" aria-hidden="true" />}
                control={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openSubpage("soul-memory")}
                  >
                    Open
                  </Button>
                }
              />
              <SettingsListItem
                title="Runtime & Project"
                description={`${steward.providerId}/${steward.model} · ${steward.permissionMode} · follow-up: ${steward.followUpMode}`}
                leading={<Icon name="Monitor" className="size-4 text-muted-foreground" aria-hidden="true" />}
                control={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openSubpage("runtime")}
                  >
                    Open
                  </Button>
                }
              />
              <SettingsListItem
                title="Danger Zone"
                description="Delete this steward, its hold: user Home directory, and archive hidden threads."
                leading={<Icon name="AlertTriangle" className="size-4 text-destructive" aria-hidden="true" />}
                control={
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => openSubpage("danger")}
                  >
                    Manage
                  </Button>
                }
              />
            </SettingsList>
          ) : subpage === "soul-memory" ? (
            <StewardSoulMemorySection key={steward.id} steward={steward} enabled={enabled} />
          ) : subpage === "runtime" ? (
            <StewardRuntimeProjectSection key={steward.id} steward={steward} enabled={enabled} />
          ) : (
            <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5">
              <h3 className="text-sm font-semibold text-foreground">Delete {steward.name}</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                This permanently removes the persistent <code className="font-mono">hold: user</code>{" "}
                Steward Home directory ({steward.homePath ?? "unassigned"}) and archives all hidden
                Home, Topic, Schedule, and Worker threads owned by this steward.
              </p>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setDeleteOpen(true)}
              >
                Delete steward…
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={`Delete "${steward.name}"?`}
          description="Its hold: user Steward Home directory and markdown memory will be removed, and all hidden threads will be archived."
          confirmLabel={deleting ? "Deleting..." : "Delete permanently"}
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </section>
  );
}
