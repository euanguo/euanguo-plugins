import { useEffect, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  invalidateStewardScopes,
  optimisticUpsertItem,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type {
  StewardItemAnswerInput,
  StewardItemRecord,
} from "../../lib/domain/types.ts";
import { sortRecommendedOptions } from "../../lib/ui/hover-answer.ts";
import { decisionAllowsFreeText } from "../../lib/ui/inbox-answer.ts";

export function StewardItemDecisionCard({
  stewardId,
  item,
  comment,
  onAnswered,
}: {
  readonly stewardId: string;
  readonly item: StewardItemRecord;
  readonly comment: string;
  readonly onAnswered: () => void;
}) {
  const rpc = useStewardRpcClient();
  const lastPrefillSigRef = useRef<string | null>(null);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});
  const [freeTextAnswers, setFreeTextAnswers] = useState<Record<string, string>>({});
  const [answering, setAnswering] = useState(false);

  useEffect(() => {
    const sig = `${item.uid}:${item.version}`;
    if (lastPrefillSigRef.current === sig) return;
    lastPrefillSigRef.current = sig;
    const prefill: Record<string, string> = {};
    for (const dec of item.decisions) {
      if (dec.resolvedValue) {
        prefill[dec.id] = dec.resolvedValue;
      } else {
        const rec = dec.options.find((opt) => opt.recommended);
        if (rec) prefill[dec.id] = rec.value;
      }
    }
    setSelectedAnswers(prefill);
    setFreeTextAnswers({});
  }, [item]);

  const handleAnswer = async () => {
    if (answering) return;
    const answers: StewardItemAnswerInput[] = [];
    for (const dec of item.decisions) {
      const typed = freeTextAnswers[dec.id]?.trim();
      const chosen = selectedAnswers[dec.id]?.trim();
      const val = typed || chosen || "";
      if (!val) {
        experimental_showErrorToast({
          error: new Error(`Answer "${dec.prompt}" before submitting.`),
          fallbackMessage: "Missing answer",
        });
        return;
      }
      answers.push({ decisionId: dec.id, value: val });
    }
    setAnswering(true);
    try {
      const result = await rpc.call("answerItem", {
        uid: item.uid,
        expectedVersion: item.version,
        answers,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      });
      optimisticUpsertItem(result.item);
      invalidateStewardScopes(stewardId, ["items", "stewards"]);
      onAnswered();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Could not submit answer",
      });
    } finally {
      setAnswering(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-semibold">Needs your decision</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {item.decisions.map((decision) => {
          const ordered = sortRecommendedOptions(decision.options);
          const allowFreeText = decisionAllowsFreeText(decision);
          return (
            <div key={decision.id} className="space-y-2">
              <p className="text-xs font-medium text-foreground">{decision.prompt}</p>
              {ordered.length > 0 ? (
                <RadioGroup
                  value={
                    freeTextAnswers[decision.id]?.trim()
                      ? ""
                      : (selectedAnswers[decision.id] ?? "")
                  }
                  disabled={answering}
                  onValueChange={(value) => {
                    setSelectedAnswers((prev) => ({ ...prev, [decision.id]: value }));
                    setFreeTextAnswers((prev) => ({ ...prev, [decision.id]: "" }));
                  }}
                >
                  {ordered.map((opt) => {
                    const optionId = `pane-dec-${decision.id}-${opt.id}`;
                    return (
                      <div key={opt.id} className="flex items-start gap-2">
                        <RadioGroupItem id={optionId} value={opt.value} className="mt-0.5" />
                        <Label htmlFor={optionId} className="cursor-pointer text-xs">
                          {opt.label}
                          {opt.recommended ? " ★" : ""}
                        </Label>
                      </div>
                    );
                  })}
                </RadioGroup>
              ) : null}
              {allowFreeText ? (
                <Input
                  value={freeTextAnswers[decision.id] ?? ""}
                  placeholder="Type your answer…"
                  disabled={answering}
                  onChange={(event) =>
                    setFreeTextAnswers((prev) => ({
                      ...prev,
                      [decision.id]: event.target.value,
                    }))
                  }
                />
              ) : null}
            </div>
          );
        })}
        <Button
          type="button"
          variant="default"
          size="sm"
          disabled={answering}
          onClick={() => void handleAnswer()}
        >
          {answering ? "Submitting..." : "Submit answer"}
        </Button>
      </CardContent>
    </Card>
  );
}
