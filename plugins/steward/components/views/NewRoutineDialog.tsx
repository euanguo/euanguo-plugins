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
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import {
  STEWARD_SCHEDULE_KINDS,
  type StewardScheduleKind,
  type StewardSummaryView,
} from "../../lib/domain/types.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import { validateScheduleDraft } from "../../lib/ui/file-and-schedule.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";

function formatDateTimeLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function defaultTomorrowMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return formatDateTimeLocal(d);
}

export interface NewRoutineDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly stewards: readonly StewardSummaryView[];
  readonly initialStewardId?: string | null;
  readonly initialDayKey?: string | null;
  readonly onCreated?: () => void;
}

export function NewRoutineDialog({
  open,
  onOpenChange,
  stewards,
  initialStewardId,
  initialDayKey,
  onCreated,
}: NewRoutineDialogProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const idPrefix = useId();
  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const initializedRef = useRef(false);

  const [stewardId, setStewardId] = useState("");
  const [kind, setKind] = useState<StewardScheduleKind>("cron");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState("");
  const [runAtInput, setRunAtInput] = useState(() => defaultTomorrowMorning());
  const [prUrl, setPrUrl] = useState("");
  const [eventKey, setEventKey] = useState("");
  const [quietWhenOk, setQuietWhenOk] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const firstStewardId = initialStewardId || stewards[0]?.steward.id || "";

  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      setFormError(null);
      setSubmitting(false);
      return;
    }
    // Freeze initial values on the closed->open transition so background
    // steward list reorders never wipe user-entered fields.
    if (initializedRef.current) return;
    initializedRef.current = true;
    setStewardId(firstStewardId);
    setName("");
    setPrompt("");
    setCronExpr("0 9 * * 1-5");
    setTimezone("");
    setPrUrl("");
    setEventKey("");
    setQuietWhenOk(false);
    setFormError(null);
    setSubmitting(false);
    if (initialDayKey) {
      setKind("once");
      setRunAtInput(`${initialDayKey}T09:00`);
    } else {
      setKind("cron");
      setRunAtInput(defaultTomorrowMorning());
    }
  }, [open, initialDayKey, firstStewardId]);

  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => {
        if (!submitting) onOpenChange(false);
      },
    );
  }, [open, submitting, onOpenChange]);

  const handleCreate = async () => {
    if (submitting) return;
    if (!stewardId) {
      setFormError(t("routines.noStewardsHint"));
      return;
    }
    const validation = validateScheduleDraft({
      kind,
      name,
      cronExpr: kind === "cron" ? cronExpr : "",
      runAtInput: kind === "once" ? runAtInput : "",
      prUrl: kind === "watch_pr" ? prUrl : "",
      eventKey: kind === "event_wait" ? eventKey : "",
    });
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await rpc.call("createSchedule", {
        stewardId,
        kind,
        name: name.trim(),
        prompt: prompt.trim(),
        cronExpr: validation.cronExpr,
        timezone:
          kind === "cron" && timezone.trim() ? timezone.trim() : null,
        runAt: validation.runAt,
        eventSpec: validation.eventSpec,
        enabled: true,
        quietWhenOk: kind === "watch_pr" ? false : quietWhenOk,
      });
      invalidateStewardScopes(stewardId, ["schedules", "stewards"]);
      onCreated?.();
      onOpenChange(false);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("routines.createFailed"),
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
            <DialogTitle>{t("routines.newRoutine")}</DialogTitle>
            <DialogDescription>{t("routines.subtitle")}</DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-steward`}>
                {t("routines.stewardLabel")}
              </Label>
              <Select
                value={stewardId}
                disabled={submitting || stewards.length === 0}
                onValueChange={setStewardId}
              >
                <SelectTrigger id={`${idPrefix}-steward`}>
                  <SelectValue placeholder={t("routines.stewardPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {stewards.map((entry) => (
                    <SelectItem key={entry.steward.id} value={entry.steward.id}>
                      {entry.steward.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-kind`}>
                {t("routines.kindLabel")}
              </Label>
              <Select
                value={kind}
                disabled={submitting}
                onValueChange={(value) => {
                  if (
                    STEWARD_SCHEDULE_KINDS.includes(
                      value as StewardScheduleKind,
                    )
                  ) {
                    const nextKind = value as StewardScheduleKind;
                    setKind(nextKind);
                    if (nextKind === "watch_pr") setQuietWhenOk(false);
                    setFormError(null);
                  }
                }}
              >
                <SelectTrigger id={`${idPrefix}-kind`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STEWARD_SCHEDULE_KINDS.map((entry) => (
                    <SelectItem key={entry} value={entry}>
                      {t(`routines.kinds.${entry}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-name`}>
              {t("routines.nameLabel")}
            </Label>
            <Input
              id={`${idPrefix}-name`}
              value={name}
              maxLength={160}
              disabled={submitting}
              placeholder={t("routines.namePlaceholder")}
              onChange={(event) => {
                setName(event.target.value);
                setFormError(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-prompt`}>
              {t("routines.promptLabel")}
            </Label>
            <Textarea
              id={`${idPrefix}-prompt`}
              value={prompt}
              rows={3}
              disabled={submitting}
              placeholder={t("routines.promptPlaceholder")}
              className="resize-none"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

          {kind === "cron" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-cron`}>
                  {t("routines.cronLabel")}
                </Label>
                <Input
                  id={`${idPrefix}-cron`}
                  value={cronExpr}
                  disabled={submitting}
                  placeholder={t("routines.cronPlaceholder")}
                  onChange={(event) => {
                    setCronExpr(event.target.value);
                    setFormError(null);
                  }}
                />
                <p className="text-[11px] text-muted-foreground">
                  {t("routines.cronHint")}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-tz`}>
                  {t("routines.timezoneLabel")}
                </Label>
                <Input
                  id={`${idPrefix}-tz`}
                  value={timezone}
                  disabled={submitting}
                  placeholder={t("routines.timezonePlaceholder")}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </div>
            </div>
          ) : null}

          {kind === "once" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-runat`}>
                {t("routines.runAtLabel")}
              </Label>
              <Input
                id={`${idPrefix}-runat`}
                type="datetime-local"
                value={runAtInput}
                disabled={submitting}
                onChange={(event) => {
                  setRunAtInput(event.target.value);
                  setFormError(null);
                }}
              />
            </div>
          ) : null}

          {kind === "watch_pr" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-pr`}>
                {t("routines.prUrlLabel")}
              </Label>
              <Input
                id={`${idPrefix}-pr`}
                type="url"
                value={prUrl}
                disabled={submitting}
                placeholder={t("routines.prUrlPlaceholder")}
                onChange={(event) => {
                  setPrUrl(event.target.value);
                  setFormError(null);
                }}
              />
            </div>
          ) : null}

          {kind === "event_wait" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-event`}>
                {t("routines.eventKeyLabel")}
              </Label>
              <Input
                id={`${idPrefix}-event`}
                value={eventKey}
                disabled={submitting}
                placeholder={t("routines.eventKeyPlaceholder")}
                onChange={(event) => {
                  setEventKey(event.target.value);
                  setFormError(null);
                }}
              />
            </div>
          ) : null}

          {kind !== "watch_pr" ? (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium text-foreground">
                  {t("routines.quietWhenOk")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("routines.quietWhenOkDesc")}
                </p>
              </div>
              <Switch
                checked={quietWhenOk}
                disabled={submitting}
                aria-label={t("routines.quietWhenOk")}
                onCheckedChange={setQuietWhenOk}
              />
            </div>
          ) : null}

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
            disabled={submitting || !name.trim() || !stewardId}
            onClick={() => void handleCreate()}
          >
            {submitting ? t("routines.creating") : t("routines.createRoutine")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
