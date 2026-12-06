import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Textarea } from "@bb-ui/textarea";
import type { BriefInput } from "@/hooks/use-harbor-mutations";
import type { FeatureBrief } from "@/lib/domain/feature-meta";
import { cn } from "@/lib/ui/utils";

function hasBriefContent(brief: FeatureBrief): boolean {
  return (
    brief.goal.trim().length > 0 ||
    brief.acceptance.trim().length > 0 ||
    brief.nonGoals.trim().length > 0 ||
    brief.notes.trim().length > 0 ||
    brief.openQuestions.length > 0 ||
    brief.blockers.length > 0
  );
}

/**
 * Scannable read-only Requirement Brief card with an explicit `Edit` toggle.
 *
 * Keeps the `Brief` tab compact in narrow ~340px docks: displays Goal,
 * Acceptance Criteria, Open Questions, and Blockers cleanly as prose at rest,
 * and stacks inputs single-column when editing.
 */
export function OverviewBriefSection({
  featureId,
  brief,
  onSave,
}: {
  readonly featureId: string;
  readonly brief: FeatureBrief;
  readonly onSave: (featureId: string, brief: BriefInput) => Promise<unknown>;
}) {
  const baseId = useId();
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(brief.goal);
  const [nonGoals, setNonGoals] = useState(brief.nonGoals);
  const [acceptance, setAcceptance] = useState(brief.acceptance);
  const [notes, setNotes] = useState(brief.notes);
  const [questionsText, setQuestionsText] = useState(brief.openQuestions.join("\n"));
  const [blockersText, setBlockersText] = useState(brief.blockers.join("\n"));
  const [extraOpen, setExtraOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditing(false);
  }, [featureId]);

  const startEditing = () => {
    setGoal(brief.goal);
    setNonGoals(brief.nonGoals);
    setAcceptance(brief.acceptance);
    setNotes(brief.notes);
    setQuestionsText(brief.openQuestions.join("\n"));
    setBlockersText(brief.blockers.join("\n"));
    setExtraOpen(brief.nonGoals.trim().length > 0 || brief.notes.trim().length > 0);
    setEditing(true);
  };

  const handleSave = () => {
    if (saving) return;
    setSaving(true);
    const next: BriefInput = {
      goal,
      nonGoals,
      acceptance,
      notes,
      openQuestions: questionsText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0),
      blockers: blockersText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0),
    };
    void onSave(featureId, next)
      .then(() => {
        setEditing(false);
        toast.success("Requirement brief saved.");
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not save brief."),
      )
      .finally(() => setSaving(false));
  };

  const filled = hasBriefContent(brief);

  if (!editing) {
    return (
      <section className="grid gap-2 rounded-md border border-border p-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-foreground">Requirement Brief</h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-2xs"
            onClick={startEditing}
          >
            <Icon name="Edit" className="mr-1 size-3" aria-hidden />
            {filled ? "Edit" : "Add brief"}
          </Button>
        </div>

        {!filled ? (
          <p className="text-2xs text-muted-foreground">
            Capture the goal and acceptance criteria so every dispatched agent shares the
            same contract.
          </p>
        ) : (
          <div className="grid gap-2 text-2xs">
            {brief.goal.trim().length > 0 ? (
              <div className="grid gap-0.5">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Goal
                </span>
                <p className="whitespace-pre-wrap text-foreground/95">{brief.goal}</p>
              </div>
            ) : null}

            {brief.acceptance.trim().length > 0 ? (
              <div className="grid gap-0.5">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Acceptance Criteria
                </span>
                <p className="whitespace-pre-wrap text-foreground/90">
                  {brief.acceptance}
                </p>
              </div>
            ) : null}

            {brief.blockers.length > 0 ? (
              <div className="grid gap-0.5">
                <span className="harbor-text-warning text-[10px] font-medium uppercase tracking-wide">
                  Blockers ({brief.blockers.length})
                </span>
                <ul className="grid gap-0.5 pl-3 text-foreground/90 list-disc">
                  {brief.blockers.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {brief.openQuestions.length > 0 ? (
              <div className="grid gap-0.5">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Open Questions ({brief.openQuestions.length})
                </span>
                <ul className="grid gap-0.5 pl-3 text-muted-foreground list-disc">
                  {brief.openQuestions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {brief.nonGoals.trim().length > 0 ? (
              <div className="grid gap-0.5">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Out of scope
                </span>
                <p className="whitespace-pre-wrap text-muted-foreground">
                  {brief.nonGoals}
                </p>
              </div>
            ) : null}

            {brief.notes.trim().length > 0 ? (
              <div className="grid gap-0.5">
                <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Notes
                </span>
                <p className="whitespace-pre-wrap text-muted-foreground">{brief.notes}</p>
              </div>
            ) : null}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="grid gap-2 rounded-md border border-border bg-muted/15 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">Edit Requirement Brief</h3>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-2xs"
            disabled={saving}
            onClick={() => setEditing(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-6 px-2.5 text-2xs"
            disabled={saving}
            onClick={handleSave}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>

      <div className="grid gap-2">
        <div className="grid gap-1">
          <Label htmlFor={`${baseId}-goal`} className="text-[11px] font-normal text-muted-foreground">
            Goal
          </Label>
          <Textarea
            id={`${baseId}-goal`}
            autoFocus
            rows={2}
            value={goal}
            placeholder="What this feature delivers across repositories…"
            onChange={(e) => setGoal(e.currentTarget.value)}
            className="min-h-0 resize-y text-2xs"
          />
        </div>

        <div className="grid gap-1">
          <Label
            htmlFor={`${baseId}-acceptance`}
            className="text-[11px] font-normal text-muted-foreground"
          >
            Acceptance Criteria
          </Label>
          <Textarea
            id={`${baseId}-acceptance`}
            rows={2}
            value={acceptance}
            placeholder="How we verify the feature works end-to-end…"
            onChange={(e) => setAcceptance(e.currentTarget.value)}
            className="min-h-0 resize-y text-2xs"
          />
        </div>

        <div className="grid gap-1">
          <Label
            htmlFor={`${baseId}-questions`}
            className="text-[11px] font-normal text-muted-foreground"
          >
            Open Questions (1 per line)
          </Label>
          <Textarea
            id={`${baseId}-questions`}
            rows={2}
            value={questionsText}
            placeholder="Unresolved questions across repos…"
            onChange={(e) => setQuestionsText(e.currentTarget.value)}
            className="min-h-0 resize-y text-2xs"
          />
        </div>

        <div className="grid gap-1">
          <Label
            htmlFor={`${baseId}-blockers`}
            className="text-[11px] font-normal text-muted-foreground"
          >
            Blockers (1 per line)
          </Label>
          <Textarea
            id={`${baseId}-blockers`}
            rows={2}
            value={blockersText}
            placeholder="Active blockers or external dependencies…"
            onChange={(e) => setBlockersText(e.currentTarget.value)}
            className="min-h-0 resize-y text-2xs"
          />
        </div>

        <div className="pt-0.5">
          <Collapsible open={extraOpen} onOpenChange={setExtraOpen}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="flex h-auto items-center gap-1 rounded px-0 py-0.5 text-[11px] font-normal text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground"
              >
                <Icon
                  name="ChevronRight"
                  className={cn(
                    "size-3 transition-transform motion-reduce:transition-none",
                    extraOpen && "rotate-90",
                  )}
                  aria-hidden
                />
                <span>Out of scope &amp; notes</span>
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1.5 grid gap-1.5">
              <div className="grid gap-1">
                <Label
                  htmlFor={`${baseId}-nongoals`}
                  className="text-[11px] font-normal text-muted-foreground"
                >
                  Out of scope
                </Label>
                <Textarea
                  id={`${baseId}-nongoals`}
                  rows={2}
                  value={nonGoals}
                  placeholder="Deliberately excluded so agents don't overreach…"
                  onChange={(e) => setNonGoals(e.currentTarget.value)}
                  className="min-h-0 resize-y text-2xs"
                />
              </div>
              <div className="grid gap-1">
                <Label
                  htmlFor={`${baseId}-notes`}
                  className="text-[11px] font-normal text-muted-foreground"
                >
                  Notes
                </Label>
                <Textarea
                  id={`${baseId}-notes`}
                  rows={2}
                  value={notes}
                  placeholder="Shared guidance written into AGENTS.md…"
                  onChange={(e) => setNotes(e.currentTarget.value)}
                  className="min-h-0 resize-y text-2xs"
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </div>
    </section>
  );
}
