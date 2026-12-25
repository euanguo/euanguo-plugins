import { useEffect, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type {
  ChannelDetail,
  ChannelTopology,
  StewardItemRecord,
} from "../../lib/domain/types.ts";
import {
  clampChannelMaxTurnsDraft,
  channelItemStatePillClass,
} from "../../lib/ui/channel.ts";
import {
  attachWindowEscapeGuard,
  cancelDeferredOverlayOpen,
  resolveTopmostActiveDialog,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import { useStewardI18n, type StewardMessageKey } from "../../lib/i18n/index.ts";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";

export interface ChannelSettingsDrawerProps {
  readonly channel: ChannelDetail;
  readonly presentation: "docked" | "drawer";
  readonly dockedOpen: boolean;
  readonly onCloseDocked: () => void;
  readonly drawerOpen: boolean;
  readonly onDrawerOpenChange: (open: boolean) => void;
  readonly onRequestNewHandoff: () => void;
  readonly onOpenHandoffItem: (item: StewardItemRecord) => void;
  readonly onDeleted?: () => void;
}

const TOPOLOGY_OPTIONS: readonly {
  readonly id: ChannelTopology;
  readonly labelKey: StewardMessageKey;
  readonly descKey: StewardMessageKey;
}[] = [
  {
    id: "free",
    labelKey: "newChannel.topology.free",
    descKey: "newChannel.topology.freeDesc",
  },
  {
    id: "sequential",
    labelKey: "newChannel.topology.sequential",
    descKey: "newChannel.topology.sequentialDesc",
  },
  {
    id: "review",
    labelKey: "newChannel.topology.review",
    descKey: "newChannel.topology.reviewDesc",
  },
  {
    id: "debate",
    labelKey: "newChannel.topology.debate",
    descKey: "newChannel.topology.debateDesc",
  },
];

interface MemberDraft {
  readonly stewardId: string;
  readonly roleLabel: string;
  readonly position: number;
}

function memberDraftsFromChannel(
  members: ChannelDetail["members"],
): readonly MemberDraft[] {
  return members.map((member) => ({
    stewardId: member.stewardId,
    roleLabel: member.roleLabel,
    position: member.position,
  }));
}

function memberDraftsSignature(members: readonly MemberDraft[]): string {
  return members
    .map((member) => `${member.stewardId}:${member.roleLabel}:${member.position}`)
    .join("|");
}

interface ChannelUpdatePatch {
  name?: string;
  description?: string;
  topology?: ChannelTopology;
  leadStewardId?: string | null;
  maxTurns?: number;
  paused?: boolean;
  members?: {
    readonly stewardId: string;
    readonly roleLabel?: string;
    readonly position?: number;
  }[];
}

export function ChannelSettingsDrawer({
  channel,
  presentation,
  dockedOpen,
  onCloseDocked,
  drawerOpen,
  onDrawerOpenChange,
  onRequestNewHandoff,
  onOpenHandoffItem,
  onDeleted,
}: ChannelSettingsDrawerProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const { stewards } = useStewardsList();
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const dangerAnchorRef = useRef<HTMLElement | null>(null);
  const overlayTimerRef = useRef<number | null>(null);

  const [activeTab, setActiveTab] = useState<"handoffs" | "config">("handoffs");
  const [nameDraft, setNameDraft] = useState(channel.name);
  const [descriptionDraft, setDescriptionDraft] = useState(channel.description);
  const [topologyDraft, setTopologyDraft] = useState<ChannelTopology>(
    channel.topology,
  );
  const [maxTurnsDraft, setMaxTurnsDraft] = useState(String(channel.maxTurns));
  const [memberDraft, setMemberDraft] = useState<readonly MemberDraft[]>(() =>
    memberDraftsFromChannel(channel.members),
  );
  const [leadDraft, setLeadDraft] = useState(
    channel.leadStewardId ?? channel.members[0]?.stewardId ?? "",
  );
  const [newMemberId, setNewMemberId] = useState("");
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const draftsRef = useRef({
    nameDraft,
    descriptionDraft,
    topologyDraft,
    maxTurnsDraft,
    memberDraft,
    leadDraft,
  });
  draftsRef.current = {
    nameDraft,
    descriptionDraft,
    topologyDraft,
    maxTurnsDraft,
    memberDraft,
    leadDraft,
  };
  const lastSyncedRef = useRef({
    name: channel.name,
    description: channel.description,
    topology: channel.topology,
    maxTurns: String(channel.maxTurns),
    memberSig: memberDraftsSignature(memberDraftsFromChannel(channel.members)),
    lead: channel.leadStewardId ?? channel.members[0]?.stewardId ?? "",
  });

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  // Sync external server updates into clean drafts while preserving any dirty
  // user edits the owner has already typed/picked.
  useEffect(() => {
    const prev = lastSyncedRef.current;
    const drafts = draftsRef.current;
    const next = {
      name: channel.name,
      description: channel.description,
      topology: channel.topology,
      maxTurns: String(channel.maxTurns),
      memberSig: memberDraftsSignature(memberDraftsFromChannel(channel.members)),
      lead: channel.leadStewardId ?? channel.members[0]?.stewardId ?? "",
    };
    if (next.name !== prev.name && drafts.nameDraft === prev.name) {
      setNameDraft(next.name);
    }
    if (
      next.description !== prev.description &&
      drafts.descriptionDraft === prev.description
    ) {
      setDescriptionDraft(next.description);
    }
    if (
      next.topology !== prev.topology &&
      drafts.topologyDraft === prev.topology
    ) {
      setTopologyDraft(next.topology);
    }
    if (next.maxTurns !== prev.maxTurns && drafts.maxTurnsDraft === prev.maxTurns) {
      setMaxTurnsDraft(next.maxTurns);
    }
    if (
      next.memberSig !== prev.memberSig &&
      memberDraftsSignature(drafts.memberDraft) === prev.memberSig
    ) {
      setMemberDraft(memberDraftsFromChannel(channel.members));
    }
    if (next.lead !== prev.lead && drafts.leadDraft === prev.lead) {
      setLeadDraft(next.lead);
    }
    lastSyncedRef.current = next;
  }, [
    channel.name,
    channel.description,
    channel.topology,
    channel.maxTurns,
    channel.members,
    channel.leadStewardId,
  ]);

  useEffect(() => {
    if (presentation !== "drawer" || !drawerOpen) return;
    return attachWindowEscapeGuard(
      () => drawerRef.current,
      () => {
        if (savingKey === null) onDrawerOpenChange(false);
      },
    );
  }, [presentation, drawerOpen, onDrawerOpenChange, savingKey]);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () =>
        resolveTopmostActiveDialog() ??
        (presentation === "drawer"
          ? drawerRef.current
          : dangerAnchorRef.current),
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting, presentation]);

  const channelMemberById = useMemo(() => {
    const map = new Map<string, ChannelDetail["members"][number]>();
    for (const member of channel.members) {
      map.set(member.stewardId, member);
    }
    return map;
  }, [channel.members]);

  const stewardById = useMemo(() => {
    const map = new Map<string, (typeof stewards)[number]["steward"]>();
    for (const entry of stewards) {
      map.set(entry.steward.id, entry.steward);
    }
    return map;
  }, [stewards]);

  const resolveMemberDisplay = (stewardId: string) => {
    const member = channelMemberById.get(stewardId);
    const steward = stewardById.get(stewardId);
    return {
      name: member?.stewardName ?? steward?.name ?? stewardId,
      slug: member?.stewardSlug ?? steward?.slug ?? stewardId,
      avatar: member?.stewardAvatar ?? steward?.avatar ?? null,
      avatarSymbol: steward?.avatarSymbol ?? null,
      avatarColor: steward?.avatarColor ?? null,
    };
  };

  const runUpdate = async (
    key: string,
    patch: ChannelUpdatePatch,
    onSuccess?: (next: ChannelDetail) => void,
  ): Promise<boolean> => {
    if (savingKey) return false;
    setSavingKey(key);
    try {
      const result = await rpc.call("updateChannel", {
        channelId: channel.id,
        ...patch,
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      onSuccess?.(result.channel);
      return true;
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("channel.saveFailed"),
      });
      return false;
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveProfile = async () => {
    const name = nameDraft.trim();
    if (!name) {
      experimental_showErrorToast({
        error: new Error(t("newChannel.error.nameRequired")),
        fallbackMessage: t("channel.saveFailed"),
      });
      return;
    }
    await runUpdate(
      "profile",
      { name, description: descriptionDraft.trim() },
      (next) => {
        setNameDraft(next.name);
        setDescriptionDraft(next.description);
      },
    );
  };

  const handleTopologyChange = async (next: ChannelTopology) => {
    if (next === channel.topology || savingKey) return;
    const prev = topologyDraft;
    setTopologyDraft(next);
    const ok = await runUpdate("topology", { topology: next }, (updated) => {
      setTopologyDraft(updated.topology);
    });
    if (!ok) setTopologyDraft(prev);
  };

  const handleSaveMaxTurns = async () => {
    const clamped = clampChannelMaxTurnsDraft(maxTurnsDraft, channel.maxTurns);
    setMaxTurnsDraft(String(clamped));
    if (clamped === channel.maxTurns) return;
    const ok = await runUpdate("maxTurns", { maxTurns: clamped }, (next) => {
      setMaxTurnsDraft(String(next.maxTurns));
    });
    if (!ok) setMaxTurnsDraft(String(channel.maxTurns));
  };

  const moveMember = (stewardId: string, direction: -1 | 1) => {
    const index = memberDraft.findIndex((entry) => entry.stewardId === stewardId);
    if (index < 0) return;
    const target = index + direction;
    if (target < 0 || target >= memberDraft.length) return;
    const next = [...memberDraft];
    const [picked] = next.splice(index, 1);
    if (!picked) return;
    next.splice(target, 0, picked);
    setMemberDraft(next.map((entry, idx) => ({ ...entry, position: idx })));
  };

  const removeMember = (stewardId: string) => {
    if (memberDraft.length <= 1) return;
    const next = memberDraft
      .filter((entry) => entry.stewardId !== stewardId)
      .map((entry, idx) => ({ ...entry, position: idx }));
    setMemberDraft(next);
    if (leadDraft === stewardId) {
      setLeadDraft(next[0]?.stewardId ?? "");
    }
  };

  const addMember = () => {
    if (!newMemberId || savingKey) return;
    if (memberDraft.some((entry) => entry.stewardId === newMemberId)) return;
    const next = [
      ...memberDraft,
      {
        stewardId: newMemberId,
        roleLabel: "",
        position: memberDraft.length,
      },
    ];
    setMemberDraft(next);
    if (!leadDraft) setLeadDraft(newMemberId);
    setNewMemberId("");
  };

  const handleSaveMembers = async () => {
    if (memberDraft.length === 0) return;
    const resolvedLead = memberDraft.some(
      (entry) => entry.stewardId === leadDraft,
    )
      ? leadDraft
      : (memberDraft[0]?.stewardId ?? "");
    await runUpdate(
      "members",
      {
        members: memberDraft.map((entry, index) => ({
          stewardId: entry.stewardId,
          roleLabel: entry.roleLabel,
          position: index,
        })),
        leadStewardId: resolvedLead || null,
      },
      (next) => {
        setMemberDraft(
          next.members.map((member) => ({
            stewardId: member.stewardId,
            roleLabel: member.roleLabel,
            position: member.position,
          })),
        );
        setLeadDraft(
          next.leadStewardId ?? next.members[0]?.stewardId ?? "",
        );
      },
    );
  };

  const handleDeleteChannel = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteChannel", { channelId: channel.id });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      setDeleteOpen(false);
      onDeleted?.();
      navigate.back({ view: "chats" });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("channel.deleteFailed"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const availableStewards = stewards.filter(
    (entry) =>
      !memberDraft.some((member) => member.stewardId === entry.steward.id),
  );
  const leadOptions = memberDraft.map((member) => {
    const display = resolveMemberDisplay(member.stewardId);
    return { id: member.stewardId, name: display.name };
  });

  const renderBody = (isDrawer: boolean) => {
    const closeButton = (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("common.close")}
        className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
        onClick={
          isDrawer ? () => onDrawerOpenChange(false) : onCloseDocked
        }
      >
        <Icon name="X" className="size-3.5" aria-hidden="true" />
      </Button>
    );

    const headerTitle = isDrawer ? (
      <DialogTitle className="truncate text-sm font-semibold">
        #{channel.name}
      </DialogTitle>
    ) : (
      <h2 className="truncate text-xs font-semibold text-foreground">
        #{channel.name}
      </h2>
    );
    const headerDesc = isDrawer ? (
      <DialogDescription className="truncate text-[11px] text-muted-foreground">
        {t("channel.details")}
      </DialogDescription>
    ) : (
      <p className="truncate text-[11px] text-muted-foreground">
        {t("channel.details")}
      </p>
    );

    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="min-w-0 flex-1">
            {headerTitle}
            {headerDesc}
          </div>
          {closeButton}
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) =>
            setActiveTab(value as "handoffs" | "config")
          }
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="mx-3 mt-2 grid h-auto min-h-9 shrink-0 grid-cols-2">
            <TabsTrigger value="handoffs" className="truncate px-1 text-[11px]">
              {t("channel.handoffsTab")} ({channel.handoffItems.length})
            </TabsTrigger>
            <TabsTrigger value="config" className="truncate px-1 text-[11px]">
              {t("channel.configTab")}
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="handoffs"
            className="mt-0 min-h-0 flex-1 overflow-hidden"
          >
            <ScrollArea
              className="h-full"
              viewportProps={{
                className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
              }}
            >
              <div className="space-y-3 p-3 pb-8">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("channel.handoffCount", {
                      count: channel.handoffItems.length,
                    })}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 px-2 text-xs"
                    onClick={onRequestNewHandoff}
                  >
                    <Icon name="Plus" className="size-3.5" aria-hidden="true" />
                    <span>{t("channel.newHandoff")}</span>
                  </Button>
                </div>

                {channel.handoffItems.length === 0 ? (
                  <EmptyStatePanel className="space-y-2 py-6">
                    <p className="text-xs text-muted-foreground">
                      {t("channel.noHandoffItems")}
                    </p>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-1.5">
                    {channel.handoffItems.map((item) => {
                      const display = resolveMemberDisplay(item.stewardId);
                      return (
                        <Button
                          key={item.uid}
                          type="button"
                          variant="outline"
                          className="steward-card-hover h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-lg p-2.5 text-left font-normal whitespace-normal"
                          onClick={() => onOpenHandoffItem(item)}
                        >
                          <span className="flex items-start justify-between gap-2">
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                              {item.title}
                            </span>
                            <Badge
                              variant="outline"
                              className={cn(
                                channelItemStatePillClass(item.state),
                                "h-5 shrink-0 px-1.5 text-[10px]",
                              )}
                            >
                              {t(`state.${item.state}`)}
                            </Badge>
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                            <StewardAvatar
                              name={display.name}
                              seed={display.slug}
                              avatar={display.avatar}
                              symbol={display.avatarSymbol}
                              color={display.avatarColor}
                              size="xs"
                              status="none"
                              motion="reduced"
                            />
                            <span className="truncate">{display.name}</span>
                            {item.statusNote ? (
                              <>
                                <span>·</span>
                                <span className="truncate">{item.statusNote}</span>
                              </>
                            ) : null}
                          </span>
                          {item.description ? (
                            <span className="line-clamp-2 text-[11px] text-muted-foreground">
                              {item.description}
                            </span>
                          ) : null}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent
            value="config"
            className="mt-0 min-h-0 flex-1 overflow-hidden"
          >
            <ScrollArea
              className="h-full"
              viewportProps={{
                className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
              }}
            >
              <div className="steward-control-surface space-y-4 p-3 pb-8">
                <section className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="channel-settings-name" className="text-xs">
                      {t("channel.nameLabel")}
                    </Label>
                    <Input
                      id="channel-settings-name"
                      value={nameDraft}
                      maxLength={120}
                      disabled={savingKey !== null}
                      onChange={(event) => setNameDraft(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="channel-settings-desc" className="text-xs">
                      {t("channel.descriptionLabel")}
                    </Label>
                    <Textarea
                      id="channel-settings-desc"
                      value={descriptionDraft}
                      rows={2}
                      maxLength={2000}
                      disabled={savingKey !== null}
                      className="resize-none"
                      placeholder={t("channel.descriptionPlaceholder")}
                      onChange={(event) =>
                        setDescriptionDraft(event.target.value)
                      }
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingKey !== null || !nameDraft.trim()}
                      onClick={() => void handleSaveProfile()}
                    >
                      {savingKey === "profile"
                        ? t("common.saving")
                        : t("channel.saveProfile")}
                    </Button>
                  </div>
                </section>

                <section className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                  <Label className="text-xs font-semibold">
                    {t("channel.topologyLabel")}
                  </Label>
                  <RadioGroup
                    value={topologyDraft}
                    disabled={savingKey !== null}
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                    onValueChange={(value) =>
                      void handleTopologyChange(value as ChannelTopology)
                    }
                  >
                    {TOPOLOGY_OPTIONS.map((option) => {
                      const selected = topologyDraft === option.id;
                      const optionId = `channel-topology-${option.id}`;
                      return (
                        <Label
                          key={option.id}
                          htmlFor={optionId}
                          className={cn(
                            "flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 font-normal",
                            selected
                              ? "border-primary/60 bg-primary/5"
                              : "border-border bg-background/60",
                          )}
                        >
                          <RadioGroupItem
                            id={optionId}
                            value={option.id}
                            className="mt-0.5"
                          />
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="block text-xs font-semibold text-foreground">
                              {t(option.labelKey)}
                            </span>
                            <span className="block text-[11px] leading-snug text-muted-foreground">
                              {t(option.descKey)}
                            </span>
                          </span>
                        </Label>
                      );
                    })}
                  </RadioGroup>

                  <Separator />

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="channel-settings-max-turns"
                      className="text-xs"
                    >
                      {t("channel.maxTurnsLabel")}
                    </Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="channel-settings-max-turns"
                        type="number"
                        min={2}
                        max={12}
                        value={maxTurnsDraft}
                        disabled={savingKey !== null}
                        className="w-24"
                        onChange={(event) =>
                          setMaxTurnsDraft(event.target.value)
                        }
                        onBlur={() =>
                          setMaxTurnsDraft(
                            String(
                              clampChannelMaxTurnsDraft(
                                maxTurnsDraft,
                                channel.maxTurns,
                              ),
                            ),
                          )
                        }
                        onKeyDown={(event) => {
                          if (
                            event.key === "Enter" &&
                            !event.nativeEvent.isComposing &&
                            event.keyCode !== 229
                          ) {
                            event.preventDefault();
                            void handleSaveMaxTurns();
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingKey !== null}
                        onClick={() => void handleSaveMaxTurns()}
                      >
                        {savingKey === "maxTurns"
                          ? t("common.saving")
                          : t("channel.saveMaxTurns")}
                      </Button>
                    </div>
                  </div>
                </section>

                <section className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs font-semibold">
                      {t("channel.membersSection")}
                    </Label>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {memberDraft.length}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    {memberDraft.map((member, index) => {
                      const display = resolveMemberDisplay(member.stewardId);
                      const isLead = leadDraft === member.stewardId;
                      return (
                        <div
                          key={member.stewardId}
                          className="flex items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 py-1.5"
                        >
                          <span className="w-4 shrink-0 text-[10px] text-muted-foreground tabular-nums">
                            {index + 1}
                          </span>
                          <StewardAvatar
                            name={display.name}
                            seed={display.slug}
                            avatar={display.avatar}
                            symbol={display.avatarSymbol}
                            color={display.avatarColor}
                            size="xs"
                            status="none"
                            motion="reduced"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-foreground">
                                {display.name}
                              </span>
                              {isLead ? (
                                <Badge
                                  variant="secondary"
                                  className="h-4 px-1 text-[10px]"
                                >
                                  {t("channel.leadBadge")}
                                </Badge>
                              ) : null}
                            </div>
                            {member.roleLabel ? (
                              <p className="truncate text-[10px] text-muted-foreground">
                                {member.roleLabel}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("channel.moveUp")}
                            disabled={index === 0 || savingKey !== null}
                            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            onClick={() => moveMember(member.stewardId, -1)}
                          >
                            <Icon
                              name="ChevronUp"
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("channel.moveDown")}
                            disabled={
                              index === memberDraft.length - 1 ||
                              savingKey !== null
                            }
                            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            onClick={() => moveMember(member.stewardId, 1)}
                          >
                            <Icon
                              name="ChevronDown"
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("channel.removeMember")}
                            disabled={
                              memberDraft.length <= 1 || savingKey !== null
                            }
                            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            onClick={() => removeMember(member.stewardId)}
                          >
                            <Icon
                              name="X"
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs">
                      {t("channel.leadSelectLabel")}
                    </Label>
                    <Select
                      value={
                        leadDraft &&
                        memberDraft.some((m) => m.stewardId === leadDraft)
                          ? leadDraft
                          : (leadOptions[0]?.id ?? "")
                      }
                      disabled={savingKey !== null || leadOptions.length === 0}
                      onValueChange={(value) => setLeadDraft(value)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {leadOptions.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {option.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs">{t("channel.addMember")}</Label>
                    <div className="flex items-center gap-1.5">
                      <Select
                        value={newMemberId}
                        disabled={
                          savingKey !== null || availableStewards.length === 0
                        }
                        onValueChange={(value) => setNewMemberId(value)}
                      >
                        <SelectTrigger className="min-w-0 flex-1">
                          <SelectValue
                            placeholder={t("channel.addMemberPlaceholder")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {availableStewards.map((entry) => (
                            <SelectItem
                              key={entry.steward.id}
                              value={entry.steward.id}
                            >
                              {entry.steward.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!newMemberId || savingKey !== null}
                        onClick={addMember}
                      >
                        <Icon
                          name="Plus"
                          className="size-3.5"
                          aria-hidden="true"
                        />
                      </Button>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingKey !== null || memberDraft.length === 0}
                      onClick={() => void handleSaveMembers()}
                    >
                      {savingKey === "members"
                        ? t("common.saving")
                        : t("channel.saveMembers")}
                    </Button>
                  </div>
                </section>

                <section className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground">
                      {t("channel.pauseSection")}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t("channel.pausedNote")}
                    </p>
                  </div>
                  <Switch
                    checked={!channel.paused}
                    aria-label={t("channel.pauseSection")}
                    disabled={savingKey !== null}
                    onCheckedChange={(checked) =>
                      void runUpdate("pause", { paused: !checked })
                    }
                  />
                </section>

                <section
                  ref={(node) => {
                    dangerAnchorRef.current = node;
                  }}
                  className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
                >
                  <h3 className="text-xs font-semibold text-destructive">
                    {t("channel.delete")}
                  </h3>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t("channel.deleteHint")}
                  </p>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => {
                      if (presentation === "drawer") {
                        onDrawerOpenChange(false);
                        scheduleDeferredOverlayOpen(overlayTimerRef, () =>
                          setDeleteOpen(true),
                        );
                      } else {
                        setDeleteOpen(true);
                      }
                    }}
                  >
                    <Icon name="Trash2" className="size-3.5" aria-hidden="true" />
                    <span>{t("channel.delete")}</span>
                  </Button>
                </section>
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </div>
    );
  };

  const deleteDialog = (
    <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
      <ConfirmDeleteDialogContent
        title={t("channel.deleteDialogTitle", { name: channel.name })}
        description={t("channel.deleteDialogDesc")}
        confirmLabel={
          deleting ? t("channel.deleting") : t("channel.deleteConfirm")
        }
        pending={deleting}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void handleDeleteChannel()}
      />
    </ConfirmDeleteDialog>
  );

  if (presentation === "docked") {
    if (!dockedOpen) return null;
    return (
      <>
        <aside
          data-steward-channel-settings-docked=""
          className="flex h-full w-[340px] shrink-0 flex-col border-l border-border bg-background xl:w-[380px]"
        >
          {renderBody(false)}
        </aside>
        {deleteDialog}
      </>
    );
  }

  return (
    <>
      <Dialog open={drawerOpen} onOpenChange={onDrawerOpenChange}>
        <DialogContent
          ref={drawerRef}
          data-bb-plugin="steward"
          className="steward-control-surface steward-solid-sheet flex h-[86dvh] max-h-[92dvh] max-w-lg flex-col overflow-hidden p-0"
        >
          {renderBody(true)}
        </DialogContent>
      </Dialog>
      {deleteDialog}
    </>
  );
}
