import { useMemo, useState } from "react";
import {
  experimental_useQuestionFormHost,
  type JsonValue,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import { isStewardAskPayload } from "../../lib/domain/items.ts";
import type {
  StewardItemAnswerInput,
  StewardItemAskPayload,
} from "../../lib/domain/types.ts";
import { sortRecommendedOptions } from "../../lib/ui/hover-answer.ts";

function StewardAskForm({
  payload,
  submit,
  cancel,
}: {
  readonly payload: StewardItemAskPayload;
  readonly submit: PluginPendingInteractionProps["submit"];
  readonly cancel: PluginPendingInteractionProps["cancel"];
}) {
  const questionHost = experimental_useQuestionFormHost();
  const compact = questionHost.density === "compact";

  const [selectedValues, setSelectedValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const decision of payload.decisions) {
      const rec = decision.options.find((opt) => opt.recommended);
      if (rec) initial[decision.id] = rec.value;
    }
    return initial;
  });
  const [freeTextOpen, setFreeTextOpen] = useState<Record<string, boolean>>({});
  const [freeTextValues, setFreeTextValues] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [stepIndex, setStepIndex] = useState(0);
  const [pendingAction, setPendingAction] = useState<null | "submit" | "cancel">(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pendingAction !== null;

  const decisions = payload.decisions;
  const activeStep = Math.min(stepIndex, Math.max(0, decisions.length - 1));
  const useStepped = decisions.length > 1;

  const handleSubmit = async () => {
    if (busy) return;
    const answers: StewardItemAnswerInput[] = [];
    for (let i = 0; i < decisions.length; i += 1) {
      const decision = decisions[i];
      const typed = freeTextValues[decision.id]?.trim();
      const chosen = selectedValues[decision.id]?.trim();
      const value = typed || chosen || "";
      if (!value) {
        setStepIndex(i);
        setError(`Please answer "${decision.prompt}" before submitting.`);
        return;
      }
      answers.push({ decisionId: decision.id, value });
    }
    setPendingAction("submit");
    setError(null);
    try {
      const submission: JsonValue = {
        answers: answers.map((entry) => ({
          decisionId: entry.decisionId,
          value: entry.value,
        })),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      };
      await submit(submission);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingAction(null);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setPendingAction("cancel");
    setError(null);
    try {
      await cancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingAction(null);
    }
  };

  const visibleDecisions = useStepped ? [decisions[activeStep]] : decisions;

  return (
    <Card
      data-question-form="true"
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void handleSubmit();
        }
      }}
    >
      <CardHeader className={compact ? "pb-2" : "pb-3"}>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium">{payload.title}</CardTitle>
          <div className="flex items-center gap-1.5">
            {useStepped ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {activeStep + 1}/{decisions.length}
              </span>
            ) : null}
            <Badge variant="default">Needs you</Badge>
          </div>
        </div>
        {payload.description && !questionHost.promptShownAbove ? (
          <CardDescription>{payload.description}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className={cn("space-y-4 pt-0", compact && "space-y-3")}>
        {visibleDecisions.map((decision) => {
          const orderedOptions = sortRecommendedOptions(decision.options);
          const hasOptions = orderedOptions.length > 0;
          const allowFreeText =
            decision.allowFreeText === true || !hasOptions;
          const showFreeText =
            !hasOptions || Boolean(freeTextOpen[decision.id]) || Boolean(freeTextValues[decision.id]);
          const freeTextId = `steward-ask-text-${decision.id}`;

          return (
            <div key={decision.id} className="space-y-2">
              <div className="text-sm font-medium text-foreground">
                {useStepped ? `${activeStep + 1}. ` : ""}
                {decision.prompt}
              </div>
              {hasOptions ? (
                <RadioGroup
                  value={freeTextValues[decision.id]?.trim() ? "" : (selectedValues[decision.id] ?? "")}
                  disabled={busy}
                  onValueChange={(value) => {
                    setSelectedValues((prev) => ({ ...prev, [decision.id]: value }));
                    setFreeTextValues((prev) => ({ ...prev, [decision.id]: "" }));
                    setError(null);
                  }}
                >
                  {orderedOptions.map((opt) => {
                    const optionId = `steward-ask-${decision.id}-${opt.id}`;
                    return (
                      <div
                        key={opt.id}
                        className={cn(
                          "flex items-start gap-2 rounded-md border px-2.5 py-2",
                          opt.recommended
                            ? "border-border bg-muted/60"
                            : "border-border/60 bg-background",
                        )}
                      >
                        <RadioGroupItem
                          id={optionId}
                          value={opt.value}
                          disabled={busy}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Label htmlFor={optionId} className="cursor-pointer">
                              {opt.label}
                            </Label>
                            {opt.recommended ? (
                              <Badge variant="secondary" className="gap-1">
                                <Icon name="Star" className="size-3" aria-hidden="true" />
                                <span>Recommended</span>
                              </Badge>
                            ) : null}
                          </div>
                          {opt.description ? (
                            <p className="text-xs text-muted-foreground">{opt.description}</p>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </RadioGroup>
              ) : null}

              {allowFreeText && hasOptions && !showFreeText ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setFreeTextOpen((prev) => ({ ...prev, [decision.id]: true }))
                  }
                >
                  Write custom answer…
                </Button>
              ) : null}

              {allowFreeText && showFreeText ? (
                <Input
                  id={freeTextId}
                  value={freeTextValues[decision.id] ?? ""}
                  placeholder={hasOptions ? "Enter custom answer…" : "Enter your answer…"}
                  onChange={(event) => {
                    const val = event.target.value;
                    setFreeTextValues((prev) => ({ ...prev, [decision.id]: val }));
                    setError(null);
                  }}
                  disabled={busy}
                />
              ) : null}
            </div>
          );
        })}

        {!useStepped || activeStep === decisions.length - 1 ? (
          <div className="space-y-1.5">
            <Label htmlFor="steward-ask-comment">Note (optional)</Label>
            <Textarea
              id="steward-ask-comment"
              value={comment}
              placeholder="Add context or follow-up guidance…"
              rows={2}
              onChange={(event) => setComment(event.target.value)}
              disabled={busy}
            />
          </div>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {useStepped && activeStep > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              >
                Back
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void handleCancel()}
            >
              {pendingAction === "cancel" ? "Cancelling..." : "Cancel"}
            </Button>
            {useStepped && activeStep < decisions.length - 1 ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => setStepIndex((prev) => Math.min(decisions.length - 1, prev + 1))}
              >
                Next
              </Button>
            ) : (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy || (decisions.length === 0 && !comment.trim())}
                onClick={() => void handleSubmit()}
              >
                {pendingAction === "submit" ? "Submitting..." : "Submit"}
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function StewardAskInteraction({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const payload = useMemo(
    () => (isStewardAskPayload(interaction.payload) ? interaction.payload : null),
    [interaction.payload],
  );

  if (!payload) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{interaction.title}</CardTitle>
          <CardDescription>Unsupported Steward ask payload.</CardDescription>
        </CardHeader>
        <CardContent className="flex justify-end pt-0">
          <Button type="button" variant="outline" size="sm" onClick={() => void cancel()}>
            Cancel
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <StewardAskForm
      key={interaction.id}
      payload={payload}
      submit={submit}
      cancel={cancel}
    />
  );
}
