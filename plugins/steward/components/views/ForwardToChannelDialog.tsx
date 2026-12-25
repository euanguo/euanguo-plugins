import { useEffect, useId, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  useChannelsList,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import { truncateForwardQuote } from "../../lib/ui/format.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";

export interface ForwardToChannelDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly quoteText: string;
  readonly fromStewardId: string | null;
}

export function ForwardToChannelDialog({
  open,
  onOpenChange,
  quoteText,
  fromStewardId,
}: ForwardToChannelDialogProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const { channels, loading } = useChannelsList();
  const idPrefix = useId();
  const dialogContentRef = useRef<HTMLDivElement | null>(null);

  const [channelId, setChannelId] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      setFormError(null);
      return;
    }
    setNote("");
    setFormError(null);
    setSubmitting(false);
  }, [open]);

  useEffect(() => {
    if (!open || channels.length === 0) return;
    setChannelId((prev) => {
      if (prev && channels.some((channel) => channel.id === prev)) return prev;
      return channels[0]?.id ?? "";
    });
  }, [open, channels]);

  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => {
        if (!submitting) onOpenChange(false);
      },
    );
  }, [open, submitting, onOpenChange]);

  const selectedChannel = channels.find((channel) => channel.id === channelId);
  const safeQuoteText = truncateForwardQuote(quoteText);

  const handleForward = async () => {
    if (submitting) return;
    if (!channelId) {
      setFormError(t("chat.forwardChannelRequired"));
      return;
    }
    const trimmedQuote = safeQuoteText.trim();
    if (!trimmedQuote) {
      setFormError(t("common.error"));
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await rpc.call("forwardMessageToChannel", {
        channelId,
        quoteText: trimmedQuote,
        note: note.trim() || null,
        fromStewardId,
      });
      invalidateStewardScopes(undefined, ["channels", `channel:${channelId}`]);
      onOpenChange(false);
      navigate.toChannel(channelId);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("chat.forwardFailed"),
      });
    } finally {
      setSubmitting(false);
    }
  };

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
            <DialogTitle>{t("chat.forwardTitle")}</DialogTitle>
            <DialogDescription>{t("chat.forwardDesc")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-muted-foreground">
              {t("chat.forwardQuoteLabel")}
            </p>
            <div className="max-h-36 overflow-y-auto rounded-md border border-border bg-muted/30 px-3 py-2 text-xs whitespace-pre-wrap break-words text-foreground">
              {safeQuoteText}
            </div>
          </div>

          {channels.length === 0 && !loading ? (
            <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
              {t("chat.forwardNoChannels")}
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-channel`}>
                  {t("chat.forwardChannelLabel")}
                </Label>
                <Select
                  value={channelId}
                  disabled={submitting || channels.length === 0}
                  onValueChange={(value) => {
                    setChannelId(value);
                    setFormError(null);
                  }}
                >
                  <SelectTrigger id={`${idPrefix}-channel`}>
                    <SelectValue
                      placeholder={t("chat.forwardChannelPlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {channels.map((channel) => (
                      <SelectItem key={channel.id} value={channel.id}>
                        #{channel.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {selectedChannel ? (
                <div className="flex items-center gap-2.5 rounded-md border border-border bg-muted/20 p-2.5">
                  <StewardChannelAvatar
                    channelName={selectedChannel.name}
                    size={32}
                    members={selectedChannel.members.map((member) => ({
                      id: member.stewardId,
                      name: member.stewardName,
                      slug: member.stewardSlug,
                      avatar: member.stewardAvatar,
                    }))}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">
                      #{selectedChannel.name}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {t(`channel.topology.${selectedChannel.topology}`)} ·{" "}
                      {t("channel.membersCount", {
                        count: selectedChannel.members.length,
                      })}
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-note`}>
                  {t("chat.forwardNoteLabel")}
                </Label>
                <Textarea
                  id={`${idPrefix}-note`}
                  value={note}
                  rows={2}
                  maxLength={2000}
                  disabled={submitting}
                  placeholder={t("chat.forwardNotePlaceholder")}
                  className="resize-none"
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
            </>
          )}

          {formError ? (
            <p role="alert" className="text-xs text-destructive">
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
            disabled={submitting || channels.length === 0 || !channelId}
            onClick={() => void handleForward()}
          >
            {submitting ? t("chat.forwarding") : t("chat.forwardSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
