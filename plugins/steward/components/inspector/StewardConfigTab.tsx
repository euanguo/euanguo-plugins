import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticPatchSteward,
  useBbHosts,
  useBbProjects,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type {
  StewardAvatarSpec,
  StewardFollowUpMode,
  StewardPermissionMode,
  StewardRecord,
  StewardSummaryView,
} from "../../lib/domain/types.ts";
import {
  attachWindowEscapeGuard,
  cancelDeferredOverlayOpen,
  resolveTopmostActiveDialog,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { resolveAvatarStatus, StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardAvatarStudio } from "../ui/StewardAvatarStudio.tsx";
import { StewardModelSelect } from "../settings/StewardModelSelect.tsx";

export interface StewardConfigTabProps {
  readonly summary: StewardSummaryView;
  readonly enabled: boolean;
  readonly avatarStudioNonce?: number;
  readonly onAvatarStudioNonceHandled?: () => void;
  readonly onDeleted?: () => void;
  readonly onCloseDrawerForModal?: () => void;
}

function snapshotRuntime(steward: StewardRecord): Partial<StewardRecord> {
  return {
    hostId: steward.hostId,
    projectId: steward.projectId,
    homeEnvironmentId: steward.homeEnvironmentId,
    homePath: steward.homePath,
    providerId: steward.providerId,
    model: steward.model,
    reasoningLevel: steward.reasoningLevel,
    serviceTier: steward.serviceTier,
    permissionMode: steward.permissionMode,
  };
}

export function StewardConfigTab({
  summary,
  enabled,
  avatarStudioNonce = 0,
  onAvatarStudioNonceHandled,
  onDeleted,
  onCloseDrawerForModal,
}: StewardConfigTabProps) {
  const { steward, now } = summary;
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const { stewards } = useStewardsList();
  const { hosts } = useBbHosts(enabled);
  const { projects } = useBbProjects(enabled);
  const idPrefix = useId();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const avatarDialogRef = useRef<HTMLDivElement | null>(null);
  const deleteAnchorRef = useRef<HTMLDivElement | null>(null);
  const overlayTimerRef = useRef<number | null>(null);
  const latestAvatarRef = useRef(steward.avatar);
  latestAvatarRef.current = steward.avatar;
  const closeDrawerForModalRef = useRef(onCloseDrawerForModal);
  closeDrawerForModalRef.current = onCloseDrawerForModal;
  const lastHandledAvatarNonceRef = useRef(0);

  const [nameDraft, setNameDraft] = useState(steward.name);
  const [taglineDraft, setTaglineDraft] = useState(steward.tagline);
  const [folderDraft, setFolderDraft] = useState(steward.folderName ?? "");
  const [avatarDraft, setAvatarDraft] = useState<StewardAvatarSpec>(steward.avatar);
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingRepo, setSavingRepo] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const profileDraftsRef = useRef({ nameDraft, taglineDraft, folderDraft });
  profileDraftsRef.current = { nameDraft, taglineDraft, folderDraft };
  const lastSyncedProfileRef = useRef({
    name: steward.name,
    tagline: steward.tagline,
    folderName: steward.folderName ?? "",
  });

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  useEffect(() => {
    const prev = lastSyncedProfileRef.current;
    const drafts = profileDraftsRef.current;
    const next = {
      name: steward.name,
      tagline: steward.tagline,
      folderName: steward.folderName ?? "",
    };
    if (next.name !== prev.name && drafts.nameDraft === prev.name) {
      setNameDraft(next.name);
    }
    if (next.tagline !== prev.tagline && drafts.taglineDraft === prev.tagline) {
      setTaglineDraft(next.tagline);
    }
    if (
      next.folderName !== prev.folderName &&
      drafts.folderDraft === prev.folderName
    ) {
      setFolderDraft(next.folderName);
    }
    lastSyncedProfileRef.current = next;
  }, [steward.name, steward.tagline, steward.folderName]);

  // Consume pending avatar-studio triggers exactly once per nonce, reading
  // the current avatar via ref so server refreshes never re-open the modal.
  // The parent resets the nonce to 0 after consumption so remounting this tab
  // (or switching stewards) never replays an old trigger.
  useEffect(() => {
    if (avatarStudioNonce <= 0) {
      lastHandledAvatarNonceRef.current = 0;
      return;
    }
    if (avatarStudioNonce <= lastHandledAvatarNonceRef.current) return;
    lastHandledAvatarNonceRef.current = avatarStudioNonce;
    setAvatarDraft(latestAvatarRef.current);
    const closeDrawer = closeDrawerForModalRef.current;
    if (closeDrawer) {
      closeDrawer();
      scheduleDeferredOverlayOpen(overlayTimerRef, () =>
        setAvatarDialogOpen(true),
      );
    } else {
      setAvatarDialogOpen(true);
    }
    onAvatarStudioNonceHandled?.();
  }, [avatarStudioNonce, onAvatarStudioNonceHandled]);

  useEffect(() => {
    if (!avatarDialogOpen) return;
    return attachWindowEscapeGuard(
      () => avatarDialogRef.current,
      () => {
        if (!savingAvatar) setAvatarDialogOpen(false);
      },
    );
  }, [avatarDialogOpen, savingAvatar]);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? deleteAnchorRef.current,
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting]);

  const openAvatarDialog = () => {
    setAvatarDraft(latestAvatarRef.current);
    if (onCloseDrawerForModal) {
      onCloseDrawerForModal();
      scheduleDeferredOverlayOpen(overlayTimerRef, () =>
        setAvatarDialogOpen(true),
      );
    } else {
      setAvatarDialogOpen(true);
    }
  };

  const openDeleteDialog = () => {
    if (onCloseDrawerForModal) {
      onCloseDrawerForModal();
      scheduleDeferredOverlayOpen(overlayTimerRef, () => setDeleteOpen(true));
    } else {
      setDeleteOpen(true);
    }
  };

  const standardProjects = useMemo(
    () => projects.filter((project) => project.kind === "standard"),
    [projects],
  );
  const homeProject = steward.projectId
    ? projects.find((entry) => entry.id === steward.projectId) ?? null
    : null;
  const hostMissing =
    Boolean(steward.hostId) &&
    !hosts.some((host) => host.id === steward.hostId);

  const handleSaveProfile = async () => {
    if (savingProfile) return;
    const nextName = nameDraft.trim();
    if (!nextName) {
      experimental_showErrorToast({
        error: new Error(t("newSteward.error.nameRequired")),
        fallbackMessage: t("inspector.saveFailed"),
      });
      return;
    }
    const nextTagline = taglineDraft.trim();
    const nextFolder = folderDraft.trim() ? folderDraft.trim() : null;
    const prev = {
      name: steward.name,
      tagline: steward.tagline,
      folderName: steward.folderName,
    };
    setSavingProfile(true);
    optimisticPatchSteward(steward.id, {
      name: nextName,
      tagline: nextTagline,
      folderName: nextFolder,
    });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        name: nextName,
        tagline: nextTagline,
        folderName: nextFolder,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
      setNameDraft(result.steward.name);
      setTaglineDraft(result.steward.tagline);
      setFolderDraft(result.steward.folderName ?? "");
    } catch (error) {
      optimisticPatchSteward(steward.id, prev);
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveAvatar = async () => {
    if (savingAvatar) return;
    setSavingAvatar(true);
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        avatarSpec: avatarDraft,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
      setAvatarDraft(result.steward.avatar);
      setAvatarDialogOpen(false);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    } finally {
      setSavingAvatar(false);
    }
  };

  const switchRuntime = async (patch: {
    hostId?: string | null;
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    serviceTier?: string | null;
    permissionMode?: StewardPermissionMode;
  }) => {
    if (switching) return;
    const prev = snapshotRuntime(steward);
    setSwitching(true);
    optimisticPatchSteward(steward.id, patch);
    try {
      const result = await rpc.call("switchStewardRuntime", {
        stewardId: steward.id,
        ...patch,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards", "chats", "home"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, prev);
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.runtimeConflict"),
      });
    } finally {
      setSwitching(false);
    }
  };

  const handleModelChange = (next: ExperimentalProviderModelPickerValue) => {
    void switchRuntime({
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
      serviceTier: next.serviceTier ?? null,
    });
  };

  const handleFollowUpChange = async (next: StewardFollowUpMode) => {
    if (next === steward.followUpMode) return;
    const prev = steward.followUpMode;
    optimisticPatchSteward(steward.id, { followUpMode: next });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        followUpMode: next,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { followUpMode: prev });
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    }
  };

  const handleBoundProjectChange = async (value: string) => {
    const nextBoundProjectId = value === "__none__" ? null : value;
    if (nextBoundProjectId === steward.boundProjectId || savingRepo) return;
    const prev = steward.boundProjectId;
    setSavingRepo(true);
    optimisticPatchSteward(steward.id, { boundProjectId: nextBoundProjectId });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        boundProjectId: nextBoundProjectId,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { boundProjectId: prev });
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    } finally {
      setSavingRepo(false);
    }
  };

  const handleTogglePause = async (nextPaused: boolean) => {
    const prev = steward.paused;
    optimisticPatchSteward(steward.id, { paused: nextPaused });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        paused: nextPaused,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { paused: prev });
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteSteward", { stewardId: steward.id });
      const remaining = stewards.filter(
        (entry) => entry.steward.id !== steward.id,
      );
      setDeleteOpen(false);
      invalidateStewardScopes(undefined, ["stewards"]);
      onDeleted?.();
      if (remaining[0]) {
        navigate.toSteward(remaining[0].steward.slug, null, { replace: true });
      } else {
        navigate.toInbox("needs_you", { replace: true });
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.saveFailed"),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div ref={rootRef} className="h-full min-h-0">
      <ScrollArea
        className="h-full"
        viewportProps={{
          className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
        }}
      >
        <div className="steward-control-surface space-y-4 p-3 pb-8">
          <section className="space-y-3 rounded-lg border border-border bg-card p-3">
            <div className="flex items-start gap-3">
              <StewardAvatar
                name={steward.name}
                seed={steward.slug}
                avatar={steward.avatar}
                symbol={steward.avatarSymbol ?? null}
                color={steward.avatarColor ?? null}
                size={56}
                status={resolveAvatarStatus({
                  needsYouCount: now.needsYouCount,
                  activeChatCount: now.activeChatCount,
                  paused: steward.paused,
                })}
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-foreground">
                    {steward.name}
                  </h3>
                  <p className="truncate text-xs text-muted-foreground">
                    {steward.tagline || `${steward.providerId} / ${steward.model}`}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 px-2.5 text-xs"
                  onClick={openAvatarDialog}
                >
                  <Icon name="Palette" className="size-3.5" aria-hidden="true" />
                  <span>{t("inspector.avatar.change")}</span>
                </Button>
              </div>
            </div>

            <Separator />

            <div className="space-y-3">
              <div className="text-xs font-semibold text-muted-foreground">
                {t("inspector.profile")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-name`} className="text-xs">
                  {t("inspector.nameLabel")}
                </Label>
                <Input
                  id={`${idPrefix}-name`}
                  value={nameDraft}
                  maxLength={80}
                  disabled={savingProfile}
                  onChange={(event) => setNameDraft(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-tagline`} className="text-xs">
                  {t("inspector.descriptionLabel")}
                </Label>
                <Textarea
                  id={`${idPrefix}-tagline`}
                  value={taglineDraft}
                  rows={2}
                  maxLength={240}
                  disabled={savingProfile}
                  className="resize-none"
                  onChange={(event) => setTaglineDraft(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-folder`} className="text-xs">
                  {t("inspector.folderLabel")}
                </Label>
                <Input
                  id={`${idPrefix}-folder`}
                  value={folderDraft}
                  maxLength={64}
                  disabled={savingProfile}
                  onChange={(event) => setFolderDraft(event.target.value)}
                />
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingProfile || !nameDraft.trim()}
                  onClick={() => void handleSaveProfile()}
                >
                  {savingProfile ? t("common.saving") : t("inspector.saveProfile")}
                </Button>
              </div>
            </div>
          </section>

          <section className="space-y-2.5 rounded-lg border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs font-semibold">
                {t("inspector.machineLabel")}
              </Label>
              {switching ? (
                <span className="text-[11px] text-muted-foreground">
                  {t("common.saving")}
                </span>
              ) : null}
            </div>
            <RadioGroup
              value={steward.hostId ?? "__auto__"}
              disabled={switching}
              className="space-y-1.5"
              onValueChange={(value) =>
                void switchRuntime({
                  hostId: value === "__auto__" ? null : value,
                })
              }
            >
              {steward.hostId === null ? (
                <div className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2">
                  <RadioGroupItem id={`${idPrefix}-host-auto`} value="__auto__" />
                  <Label
                    htmlFor={`${idPrefix}-host-auto`}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs"
                  >
                    <span className="size-2 shrink-0 rounded-full bg-sky-500" />
                    <span className="truncate">{t("inspector.machineAuto")}</span>
                  </Label>
                </div>
              ) : null}
              {hosts.map((host) => {
                const selected = steward.hostId === host.id;
                return (
                  <div
                    key={host.id}
                    className={cn(
                      "flex items-center gap-2 rounded-md border px-2.5 py-2",
                      selected ? "border-primary/60 bg-primary/5" : "border-border",
                    )}
                  >
                    <RadioGroupItem
                      id={`${idPrefix}-host-${host.id}`}
                      value={host.id}
                      disabled={switching}
                    />
                    <Label
                      htmlFor={`${idPrefix}-host-${host.id}`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs"
                    >
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          host.connected ? "bg-emerald-500" : "bg-amber-500",
                        )}
                      />
                      <span className="truncate">{host.name}</span>
                      {host.isPrimary ? (
                        <Badge variant="outline" className="text-[10px]">
                          {t("inspector.machinePrimary")}
                        </Badge>
                      ) : null}
                      {!host.connected ? (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {t("inspector.machineOffline")}
                        </span>
                      ) : null}
                    </Label>
                  </div>
                );
              })}
              {steward.hostId && hostMissing ? (
                <div className="flex items-center gap-2 rounded-md border border-amber-500/50 px-2.5 py-2">
                  <RadioGroupItem
                    id={`${idPrefix}-host-missing`}
                    value={steward.hostId}
                    disabled={switching}
                  />
                  <Label
                    htmlFor={`${idPrefix}-host-missing`}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs"
                  >
                    <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                    <span className="truncate">{steward.hostId}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {t("inspector.machineOffline")}
                    </span>
                  </Label>
                </div>
              ) : null}
            </RadioGroup>
          </section>

          <section className="space-y-2 rounded-lg border border-border bg-card p-3">
            <Label className="text-xs font-semibold">
              {t("inspector.modelLabel")}
            </Label>
            <StewardModelSelect
              steward={steward}
              disabled={switching}
              align="start"
              onModelChange={handleModelChange}
              onPermissionChange={(next) => {
                if (next !== steward.permissionMode) {
                  void switchRuntime({ permissionMode: next });
                }
              }}
            />
            <p className="truncate text-[11px] text-muted-foreground">
              {steward.providerId} / {steward.model} · {steward.permissionMode}
            </p>
          </section>

          <section className="space-y-2 rounded-lg border border-border bg-card p-3">
            <Label
              htmlFor={`${idPrefix}-followup`}
              className="text-xs font-semibold"
            >
              {t("inspector.followUpLabel")}
            </Label>
            <Select
              value={steward.followUpMode}
              onValueChange={(value) =>
                void handleFollowUpChange(value as StewardFollowUpMode)
              }
            >
              <SelectTrigger id={`${idPrefix}-followup`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="steer">
                  {t("inspector.followUpSteer")}
                </SelectItem>
                <SelectItem value="queue">
                  {t("inspector.followUpQueue")}
                </SelectItem>
              </SelectContent>
            </Select>
          </section>

          <section className="space-y-2 rounded-lg border border-border bg-card p-3">
            <Label
              htmlFor={`${idPrefix}-bound-repo`}
              className="text-xs font-semibold"
            >
              {t("inspector.boundRepoLabel")}
            </Label>
            <Select
              value={steward.boundProjectId ?? "__none__"}
              disabled={savingRepo}
              onValueChange={(value) => void handleBoundProjectChange(value)}
            >
              <SelectTrigger id={`${idPrefix}-bound-repo`}>
                <SelectValue placeholder={t("inspector.boundRepoNone")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">
                  {t("inspector.boundRepoNone")}
                </SelectItem>
                {standardProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="rounded-md border border-border/60 bg-muted/25 px-2.5 py-2 text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">
                {t("inspector.homePrefix")}
              </span>
              {homeProject
                ? homeProject.name
                : steward.projectId ?? t("inspector.personalProject")}
            </div>
          </section>

          <section className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                {t("inspector.pauseLabel")}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("inspector.pausedHint")}
              </p>
            </div>
            <Switch
              checked={!steward.paused}
              aria-label={t("inspector.pauseLabel")}
              onCheckedChange={(checked) => void handleTogglePause(!checked)}
            />
          </section>

          <section
            ref={deleteAnchorRef}
            className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
          >
            <h3 className="text-xs font-semibold text-destructive">
              {t("inspector.dangerZone")}
            </h3>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("inspector.deleteHint")} ({steward.homePath ?? t("inspector.unassigned")})
            </p>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={openDeleteDialog}
            >
              <Icon name="Trash2" className="size-3.5" aria-hidden="true" />
              <span>{t("inspector.deleteSteward")}</span>
            </Button>
          </section>
        </div>
      </ScrollArea>

      <Dialog
        open={avatarDialogOpen}
        onOpenChange={(next) => {
          if (!savingAvatar) setAvatarDialogOpen(next);
        }}
      >
        <DialogContent
          ref={avatarDialogRef}
          data-bb-plugin="steward"
          className="steward-control-surface flex max-h-[92dvh] max-w-xl flex-col overflow-hidden p-0"
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <DialogHeader>
              <DialogTitle>{t("inspector.avatar.dialogTitle")}</DialogTitle>
              <DialogDescription>
                {t("inspector.avatar.dialogDesc")}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4">
              <StewardAvatarStudio
                value={avatarDraft}
                onChange={setAvatarDraft}
                name={steward.name}
                seed={steward.slug}
                disabled={savingAvatar}
              />
            </div>
          </div>
          <DialogFooter className="shrink-0 border-t border-border px-5 py-3">
            <Button
              type="button"
              variant="outline"
              disabled={savingAvatar}
              onClick={() => setAvatarDialogOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={savingAvatar}
              onClick={() => void handleSaveAvatar()}
            >
              {savingAvatar ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("inspector.deleteDialogTitle", { name: steward.name })}
          description={t("inspector.deleteDialogDesc")}
          confirmLabel={
            deleting ? t("inspector.deleting") : t("inspector.deleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
