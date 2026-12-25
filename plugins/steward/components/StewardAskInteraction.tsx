import { useMemo, useState } from "react";
import type { JsonValue, PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import { Textarea } from "@bb-ui/textarea";
import { isStewardAskPayload } from "../lib/domain/items.ts";
import type {
  StewardItemAnswerInput,
  StewardItemAskPayload,
} from "../lib/domain/types.ts";

function StewardAskForm({
  payload,
  submit,
  cancel,
}: {
  readonly payload: StewardItemAskPayload;
  readonly submit: PluginPendingInteractionProps["submit"];
  readonly cancel: PluginPendingInteractionProps["cancel"];
}) {
  const [selectedValues, setSelectedValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const decision of payload.decisions) {
      const rec = decision.options.find((opt) => opt.recommended);
      if (rec) initial[decision.id] = rec.value;
    }
    return initial;
  });
  const [freeTextValues, setFreeTextValues] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [pendingAction, setPendingAction] = useState<null | "submit" | "cancel">(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pendingAction !== null;

  const handleSubmit = async () => {
    if (busy) return;
    const answers: StewardItemAnswerInput[] = [];
    for (const decision of payload.decisions) {
      const typed = freeTextValues[decision.id]?.trim();
      const chosen = selectedValues[decision.id]?.trim();
      const value = typed || chosen || "";
      if (!value) {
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

  return (
    <Card data-question-form="true">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium">{payload.title}</CardTitle>
          <Badge variant="default">Needs you</Badge>
        </div>
        {payload.description ? (
          <CardDescription>{payload.description}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        {payload.decisions.map((decision, idx) => {
          const allowFreeText =
            decision.allowFreeText === true || decision.options.length === 0;
          const freeTextId = `steward-ask-text-${decision.id}`;
          return (
            <div key={decision.id} className="space-y-2">
              <div className="text-sm font-medium text-foreground">
                {idx + 1}. {decision.prompt}
              </div>
              {decision.options.length > 0 ? (
                <RadioGroup
                  value={selectedValues[decision.id] ?? ""}
                  disabled={busy}
                  onValueChange={(value) => {
                    setSelectedValues((prev) => ({ ...prev, [decision.id]: value }));
                    setFreeTextValues((prev) => ({ ...prev, [decision.id]: "" }));
                    setError(null);
                  }}
                >
                  {decision.options.map((opt) => {
                    const optionId = `steward-ask-${decision.id}-${opt.id}`;
                    return (
                      <div key={opt.id} className="flex items-start gap-2">
                        <RadioGroupItem
                          id={optionId}
                          value={opt.value}
                          disabled={busy}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Label htmlFor={optionId}>{opt.label}</Label>
                            {opt.recommended ? (
                              <Badge variant="secondary">Recommended</Badge>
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
              {allowFreeText ? (
                <Input
                  id={freeTextId}
                  value={freeTextValues[decision.id] ?? ""}
                  placeholder={
                    decision.options.length > 0
                      ? "Or enter a custom answer..."
                      : "Enter your answer..."
                  }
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

        <div className="space-y-1.5">
          <Label htmlFor="steward-ask-comment">Note (optional)</Label>
          <Textarea
            id="steward-ask-comment"
            value={comment}
            placeholder="Add context or follow-up guidance..."
            rows={2}
            onChange={(event) => setComment(event.target.value)}
            disabled={busy}
          />
        </div>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void handleCancel()}
          >
            {pendingAction === "cancel" ? "Cancelling..." : "Cancel"}
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {pendingAction === "submit" ? "Submitting..." : "Submit"}
          </Button>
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
          <Button variant="outline" size="sm" onClick={() => void cancel()}>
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
