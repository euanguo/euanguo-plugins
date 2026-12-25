import { useEffect, useId, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type {
  ChannelDetail,
  ChannelTopology,
  StewardSummaryView,
} from "../../lib/domain/types.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import {
  useStewardI18n,
  type StewardMessageKey,
} from "../../lib/i18n/index.ts";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import {
  StewardChannelAvatar,
  type StewardChannelMemberAvatar,
} from "../ui/StewardChannelAvatar.tsx";

export interface NewChannelDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly stewards?: readonly StewardSummaryView[];
  readonly initialMemberIds?: readonly string[];
  readonly onCreated?: (channel: ChannelDetail) => void;
}

const TOPOLOGY_SPECS: readonly {
  readonly id: ChannelTopology;
  readonly labelKey: StewardMessageKey;
  readonly descKey: StewardMessageKey;
}[] = [
  { id: "free", labelKey: "newChannel.topology.free", descKey: "newChannel.topology.freeDesc" },
  {
    id: "sequential",
    labelKey: "newChannel.topology.sequential",
    descKey: "newChannel.topology.sequentialDesc",
  },
  { id: "review", labelKey: "newChannel.topology.review", descKey: "newChannel.topology.reviewDesc" },
  { id: "debate", labelKey: "newChannel.topology.debate", descKey: "newChannel.topology.debateDesc" },
];

function clampMaxTurns(value: number): number {
  if (!Number.isFinite(value)) return 4;
  return Math.min(12, Math.max(2, Math.round(value)));
}

function parseMaxTurnsDraft(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 4;
  return clampMaxTurns(Number(trimmed));
}

export function NewChannelDialog({
  open,
  onOpenChange,
  stewards: providedStewards,
  initialMemberIds,
  onCreated,
}: NewChannelDialogProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const { stewards: loadedStewards } = useStewardsList();
  const stewards = providedStewards ?? loadedStewards;
  const idPrefix = useId();
  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const initializedRef = useRef(false);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [topology, setTopology] = useState<ChannelTopology>("free");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [leadId, setLeadId] = useState("");
  const [maxTurnsDraft, setMaxTurnsDraft] = useState("4");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const liveStewards = stewards;

  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      return;
    }
    setName("");
    setDescription("");
    setTopology("free");
    setMaxTurnsDraft("4");
    setSelectedIds([]);
    setLeadId("");
    setFormError(null);
    initializedRef.current = false;
  }, [open]);

  useEffect(() => {
    if (!open || initializedRef.current || liveStewards.length === 0) return;
    const wanted = (initialMemberIds ?? [])
      .filter((id) => liveStewards.some((entry) => entry.steward.id === id));
    const defaults =
      wanted.length > 0
        ? wanted
        : liveStewards.slice(0, 2).map((entry) => entry.steward.id);
    setSelectedIds(defaults);
    setLeadId(defaults[0] ?? "");
    initializedRef.current = true;
  }, [open, liveStewards, initialMemberIds]);

  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => {
        if (!submitting) onOpenChange(false);
      },
    );
  }, [open, submitting, onOpenChange]);

  const selectedMembers = useMemo(
    () => liveStewards.filter((entry) => selectedIds.includes(entry.steward.id)),
    [liveStewards, selectedIds],
  );

  const memberAvatars: StewardChannelMemberAvatar[] = useMemo(
    () =>
      selectedMembers.map((entry) => ({
        id: entry.steward.id,
        name: entry.steward.name,
        slug: entry.steward.slug,
        avatar: entry.steward.avatar,
        avatarSymbol: entry.steward.avatarSymbol ?? null,
        avatarColor: entry.steward.avatarColor ?? null,
      })),
    [selectedMembers],
  );

  const toggleMember = (stewardId: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...selectedIds, stewardId]))
      : selectedIds.filter((id) => id !== stewardId);
    setSelectedIds(next);
    setFormError(null);
    if (next.length === 0) {
      setLeadId("");
    } else if (!next.includes(leadId)) {
      setLeadId(next[0] ?? "");
    }
  };

  const handleCreate = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(t("newChannel.error.nameRequired"));
      return;
    }
    if (selectedIds.length === 0) {
      setFormError(t("newChannel.error.membersRequired"));
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const created = await rpc.call("createChannel", {
        name: trimmedName,
        description: description.trim(),
        topology,
        leadStewardId: leadId && selectedIds.includes(leadId) ? leadId : selectedIds[0] ?? null,
        maxTurns: parseMaxTurnsDraft(maxTurnsDraft),
        memberStewardIds: selectedIds,
      });
      invalidateStewardScopes(undefined, ["stewards", "channels"]);
      onOpenChange(false);
      onCreated?.(created.channel);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("newChannel.error.createFailed"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const leadValue =
    leadId && selectedMembers.some((entry) => entry.steward.id === leadId)
      ? leadId
      : "";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent
        ref={dialogContentRef}
        data-bb-plugin="steward"
        className="steward-control-surface flex max-h-[90dvh] max-w-lg flex-col overflow-hidden p-0"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pt-4 pb-4">
          <DialogHeader>
            <DialogTitle>{t("newChannel.title")}</DialogTitle>
            <DialogDescription>{t("newChannel.description")}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/20 p-3">
            <StewardChannelAvatar
              members={memberAvatars}
              channelName={name.trim() || t("newChannel.title")}
              size={56}
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                {t("newChannel.previewLabel")}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {t("newChannel.selectedCount", { count: selectedIds.length })}
                {name.trim() ? ` · #${name.trim()}` : ""}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-name`}>{t("newChannel.nameLabel")}</Label>
            <Input
              id={`${idPrefix}-name`}
              value={name}
              maxLength={120}
              disabled={submitting}
              placeholder={t("newChannel.namePlaceholder")}
              onChange={(event) => {
                setName(event.target.value);
                setFormError(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-description`}>
              {t("newChannel.descriptionLabel")}
            </Label>
            <Textarea
              id={`${idPrefix}-description`}
              value={description}
              rows={2}
              maxLength={2000}
              disabled={submitting}
              placeholder={t("newChannel.descriptionPlaceholder")}
              className="resize-none"
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label>{t("newChannel.topologyLabel")}</Label>
            <RadioGroup
              value={topology}
              disabled={submitting}
              onValueChange={(value) => setTopology(value as ChannelTopology)}
              className="grid gap-2 sm:grid-cols-2"
            >
              {TOPOLOGY_SPECS.map((spec) => {
                const radioId = `${idPrefix}-topo-${spec.id}`;
                const active = topology === spec.id;
                return (
                  <Label
                    key={spec.id}
                    htmlFor={radioId}
                    className={cn(
                      "steward-card-hover flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5",
                      active
                        ? "border-primary/60 bg-primary/5 ring-1 ring-primary/25"
                        : "border-border bg-card",
                    )}
                  >
                    <RadioGroupItem id={radioId} value={spec.id} className="mt-0.5" />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-xs font-semibold text-foreground">
                        {t(spec.labelKey)}
                      </span>
                      <span className="block text-[11px] leading-snug text-muted-foreground">
                        {t(spec.descKey)}
                      </span>
                    </span>
                  </Label>
                );
              })}
            </RadioGroup>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label>{t("newChannel.membersLabel")}</Label>
              <span className="text-[11px] text-muted-foreground">
                {t("newChannel.selectedCount", { count: selectedIds.length })}
              </span>
            </div>
            {liveStewards.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                {t("newChannel.membersEmpty")}
              </p>
            ) : (
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                {liveStewards.map((entry) => {
                  const { steward } = entry;
                  const checkboxId = `${idPrefix}-member-${steward.id}`;
                  const checked = selectedIds.includes(steward.id);
                  return (
                    <Label
                      key={steward.id}
                      htmlFor={checkboxId}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          disabled={submitting}
                          onCheckedChange={(value) =>
                            toggleMember(steward.id, Boolean(value))
                          }
                        />
                        <StewardAvatar
                          name={steward.name}
                          seed={steward.slug || steward.id}
                          avatar={steward.avatar}
                          symbol={steward.avatarSymbol ?? null}
                          color={steward.avatarColor ?? null}
                          size="sm"
                          motion="reduced"
                        />
                        <span className="min-w-0 truncate text-xs font-medium text-foreground">
                          {steward.name}
                        </span>
                      </span>
                      <span className="max-w-[45%] truncate text-[11px] text-muted-foreground">
                        {steward.tagline}
                      </span>
                    </Label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-lead`}>{t("newChannel.leadLabel")}</Label>
              <Select
                value={leadValue}
                disabled={submitting || selectedMembers.length === 0}
                onValueChange={setLeadId}
              >
                <SelectTrigger id={`${idPrefix}-lead`}>
                  <SelectValue placeholder={t("newChannel.leadPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {selectedMembers.map((entry) => (
                    <SelectItem key={entry.steward.id} value={entry.steward.id}>
                      {entry.steward.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-turns`}>{t("newChannel.maxTurnsLabel")}</Label>
              <Input
                id={`${idPrefix}-turns`}
                type="number"
                min={2}
                max={12}
                step={1}
                value={maxTurnsDraft}
                disabled={submitting}
                onChange={(event) => setMaxTurnsDraft(event.target.value)}
                onBlur={() =>
                  setMaxTurnsDraft(String(parseMaxTurnsDraft(maxTurnsDraft)))
                }
              />
              <p className="text-[11px] text-muted-foreground">
                {t("newChannel.maxTurnsHint")}
              </p>
            </div>
          </div>

          {formError ? (
            <p role="alert" className="text-xs text-destructive-text">
              {formError}
            </p>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 border-t border-border bg-background px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={submitting || !name.trim() || selectedIds.length === 0}
            onClick={() => void handleCreate()}
          >
            {submitting ? t("newChannel.creating") : t("newChannel.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
