import { useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";

import { OverviewBriefSection } from "@/components/feature-hub/overview-brief-section";
import type { FeatureLiveState } from "@/lib/schemas/feature";
import { OverviewReferencesSection } from "@/components/feature-hub/overview-references-section";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import {
  EMPTY_BRIEF,
  type FeatureDecision,
  type FeatureMeta,
} from "@/lib/domain/feature-meta";
import { cn } from "@/lib/ui/utils";

function statusLabel(status: FeatureDecision["status"]): string {
  if (status === "draft") return "Draft";
  if (status === "superseded") return "Superseded";
  return "Confirmed";
}

function authorLabel(author: FeatureDecision["author"]): string {
  return author === "agent" ? "Agent" : "Human";
}

/**
 * Unified `Brief` tab for Feature Hub (merging former `Overview` brief/links
 * and `Decisions` log).
 *
 * Places unconfirmed agent draft decisions right at the top for 1-click review,
 * keeps the Requirement Brief clean & scannable at rest, and collapses the
 * "Record decision" drawer until needed.
 */
export function FeatureHubBrief({
  featureId,
  meta,
  state,
  api,
  onReloadMeta,
}: {
  readonly featureId: string;
  readonly meta: FeatureMeta | null;
  readonly state?: FeatureLiveState | null;
  readonly api: FeaturesApi;
  readonly onReloadMeta: () => void;
}) {
  const [recordOpen, setRecordOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [choice, setChoice] = useState("");
  const [rationale, setRationale] = useState("");
  const [alternatives, setAlternatives] = useState("");
  const [impact, setImpact] = useState("");
  const [supersedesSeq, setSupersedesSeq] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const [noteKind, setNoteKind] = useState<"progress" | "handoff" | "blocker" | "finding">("progress");
  const [noteBody, setNoteBody] = useState("");

  const questions = state?.questions ?? [];
  const openQuestions = questions.filter((question) => question.status === "open");
  const answeredQuestions = questions.filter((question) => question.status === "answered");
  const notes = [...(state?.notes ?? [])].reverse();

  const handleAnswer = (questionId: string) => {
    const answer = (answers[questionId] ?? "").trim();
    if (answer.length === 0 || busy) return;
    setBusy(true);
    void api
      .answerQuestion(featureId, questionId, answer)
      .then(() => {
        toast.success("Answer saved.");
        setAnswers((prev) => ({ ...prev, [questionId]: "" }));
        onReloadMeta();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not save the answer."),
      )
      .finally(() => setBusy(false));
  };

  const handleAddNote = () => {
    const body = noteBody.trim();
    if (body.length === 0 || busy) return;
    setBusy(true);
    void api
      .addNote(featureId, noteKind, body)
      .then(() => {
        toast.success("Note added.");
        setNoteBody("");
        onReloadMeta();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not add the note."),
      )
      .finally(() => setBusy(false));
  };

  const editorRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const brief = meta?.brief ?? EMPTY_BRIEF;
  const refs = meta?.refs ?? [];
  const decisions = meta?.decisions ?? [];

  const drafts = decisions
    .filter((d) => d.status === "draft")
    .sort((a, b) => b.seq - a.seq);
  const recorded = decisions
    .filter((d) => d.status !== "draft")
    .sort((a, b) => b.seq - a.seq);

  const handleConfirm = (decisionId: string) => {
    setBusy(true);
    void api
      .confirmDecision(featureId, decisionId)
      .then(() => {
        toast.success("Decision confirmed.");
        onReloadMeta();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not confirm decision."),
      )
      .finally(() => setBusy(false));
  };

  const handleDeleteDraft = (decisionId: string) => {
    setBusy(true);
    void api
      .deleteDraft(featureId, decisionId)
      .then(() => {
        toast.success("Draft discarded.");
        onReloadMeta();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not discard draft."),
      )
      .finally(() => setBusy(false));
  };

  const canCreate = title.trim().length > 0 && choice.trim().length > 0 && !busy;

  const handleCreate = () => {
    if (!canCreate) return;
    setBusy(true);
    const rejected = alternatives
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    void api
      .addDecision(featureId, {
        title: title.trim(),
        choice: choice.trim(),
        rationale: rationale.trim(),
        alternatives: rejected,
        impact: impact.trim(),
        supersedes: supersedesSeq,
      })
      .then(() => {
        setTitle("");
        setChoice("");
        setRationale("");
        setAlternatives("");
        setImpact("");
        setSupersedesSeq(null);
        setRecordOpen(false);
        toast.success("Decision recorded.");
        onReloadMeta();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not record decision."),
      )
      .finally(() => setBusy(false));
  };

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setRecordOpen(false);
      setSupersedesSeq(null);
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      canCreate
    ) {
      event.preventDefault();
      handleCreate();
    }
  };

  const handleSupersede = (decision: FeatureDecision) => {
    setSupersedesSeq(decision.seq);
    setRecordOpen(true);
    requestAnimationFrame(() => {
      editorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      titleInputRef.current?.focus();
    });
  };

  const supersededDecision =
    supersedesSeq === null
      ? null
      : (decisions.find((entry) => entry.seq === supersedesSeq) ?? null);

  return (
    <div className="flex flex-col gap-3 p-3 text-xs">
      {/* Pending Draft Decisions right at top */}
      {drafts.length > 0 ? (
        <section className="grid gap-1.5">
          <h3 className="harbor-text-warning text-xs font-semibold">
            Pending Draft Decisions ({drafts.length})
          </h3>
          <ul className="grid gap-1.5">
            {drafts.map((decision) => (
              <li
                key={decision.id}
                className="harbor-draft-card grid gap-1 rounded-md border p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium text-foreground">
                    #{decision.seq} {decision.title}
                  </span>
                  <span className="harbor-badge-warning shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium">
                    {statusLabel(decision.status)} · {authorLabel(decision.author)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-2xs text-foreground/90">
                  {decision.choice}
                </p>
                {decision.rationale ? (
                  <p className="whitespace-pre-wrap text-2xs text-muted-foreground">
                    Why: {decision.rationale}
                  </p>
                ) : null}
                {decision.supersedes !== null ? (
                  <p className="text-[10px] text-muted-foreground">
                    Supersedes #{decision.supersedes} once confirmed
                  </p>
                ) : null}
                <div className="flex items-center gap-1.5 pt-1">
                  <Button
                    size="sm"
                    className="h-6 px-2 text-2xs"
                    disabled={busy}
                    onClick={() => handleConfirm(decision.id)}
                  >
                    Confirm
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-2xs text-destructive"
                    disabled={busy}
                    onClick={() => handleDeleteDraft(decision.id)}
                  >
                    Discard
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Requirement Brief */}
      <OverviewBriefSection
        featureId={featureId}
        brief={brief}
        onSave={async (id, next) => {
          await api.saveBrief(id, next);
          onReloadMeta();
        }}
      />

      {/* External Links & Tickets */}
      <OverviewReferencesSection
        featureId={featureId}
        refs={refs}
        onMutated={onReloadMeta}
        api={api}
      />

      {/* Questions for a person */}
      <section className="grid gap-1.5 rounded-md border border-border p-2.5">
        <h3 className="text-xs font-semibold text-foreground">
          Questions{openQuestions.length > 0 ? ` (${openQuestions.length} open)` : ""}
        </h3>
        {questions.length === 0 ? (
          <p className="text-2xs text-muted-foreground">
            Threads ask questions here with harbor_feature_ask; they show up for every sibling thread.
          </p>
        ) : (
          <ul className="grid gap-1.5">
            {[...openQuestions, ...answeredQuestions].map((question) => (
              <li
                key={question.id}
                className="grid gap-1 rounded-md border border-border/80 bg-background p-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium text-foreground">
                    Q{question.seq}: {question.question}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                      question.status === "open"
                        ? "harbor-badge-warning"
                        : "harbor-badge-success",
                    )}
                  >
                    {question.status}
                  </span>
                </div>
                {question.context.length > 0 ? (
                  <p className="whitespace-pre-wrap text-2xs text-muted-foreground">
                    {question.context}
                  </p>
                ) : null}
                {question.status === "answered" ? (
                  <p className="whitespace-pre-wrap text-2xs text-foreground/90">
                    {question.answer}
                  </p>
                ) : (
                  <div className="flex items-end gap-1.5">
                    <Textarea
                      value={answers[question.id] ?? ""}
                      onChange={(event) =>
                        setAnswers((prev) => ({
                          ...prev,
                          [question.id]: event.target.value,
                        }))
                      }
                      placeholder="Answer…"
                      rows={2}
                      className="min-h-14 flex-1 text-xs"
                    />
                    <Button
                      size="sm"
                      className="h-6 px-2 text-2xs"
                      disabled={busy || (answers[question.id] ?? "").trim().length === 0}
                      onClick={() => handleAnswer(question.id)}
                    >
                      Answer
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Notes / progress log */}
      <section className="grid gap-1.5 rounded-md border border-border p-2.5">
        <h3 className="text-xs font-semibold text-foreground">
          Notes{notes.length > 0 ? ` (${notes.length})` : ""}
        </h3>
        <div className="flex items-end gap-1.5">
          <Select
            value={noteKind}
            onValueChange={(value) => setNoteKind(value as typeof noteKind)}
          >
            <SelectTrigger aria-label="Note kind" className="h-7 w-[92px] px-1.5 text-2xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="progress" className="text-xs">progress</SelectItem>
              <SelectItem value="handoff" className="text-xs">handoff</SelectItem>
              <SelectItem value="blocker" className="text-xs">blocker</SelectItem>
              <SelectItem value="finding" className="text-xs">finding</SelectItem>
            </SelectContent>
          </Select>
          <Textarea
            value={noteBody}
            onChange={(event) => setNoteBody(event.target.value)}
            placeholder="Add a note for the next thread…"
            rows={2}
            className="min-h-14 flex-1 text-xs"
          />
          <Button
            size="sm"
            className="h-6 px-2 text-2xs"
            disabled={busy || noteBody.trim().length === 0}
            onClick={handleAddNote}
          >
            Add
          </Button>
        </div>
        {notes.length === 0 ? (
          <p className="text-2xs text-muted-foreground">
            Progress, handoffs, blockers and findings recorded by threads appear here.
          </p>
        ) : (
          <ul className="grid gap-1.5">
            {notes.map((note) => (
              <li key={note.id} className="rounded-md border border-border/80 bg-background p-2">
                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span className="font-medium uppercase">{note.kind}</span>
                  {note.directory !== null ? (
                    <span className="font-mono">{note.directory}/</span>
                  ) : null}
                  <span>#{note.seq}</span>
                </div>
                <p className="whitespace-pre-wrap text-2xs text-foreground/90">
                  {note.body}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Decision Log + collapsible Record drawer */}
      <section className="grid gap-2 rounded-md border border-border p-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-foreground">
            Decision Log{recorded.length > 0 ? ` (${recorded.length})` : ""}
          </h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-2xs"
            onClick={() => {
              if (recordOpen) setSupersedesSeq(null);
              setRecordOpen((prev) => !prev);
            }}
          >
            <Icon name="Plus" className="mr-1 size-3" aria-hidden />
            {recordOpen ? "Cancel" : "Record"}
          </Button>
        </div>

        {recordOpen ? (
          <div
            ref={editorRef}
            className="grid gap-1.5 rounded-md border border-border/80 bg-muted/20 p-2"
          >
            {supersedesSeq !== null ? (
              <div className="flex items-center justify-between gap-2">
                <span className="harbor-badge-warning inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]">
                  Superseding #{supersedesSeq}
                  <button
                    type="button"
                    aria-label="Clear supersede target"
                    onClick={() => setSupersedesSeq(null)}
                    className="ml-0.5 hover:opacity-75"
                  >
                    ×
                  </button>
                </span>
              </div>
            ) : null}
            {supersededDecision !== null ? (
              <blockquote className="rounded border-l-2 border-amber-500/60 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  #{supersededDecision.seq} {supersededDecision.title}
                </span>
                <span className="mt-0.5 block line-clamp-2">
                  {supersededDecision.choice}
                </span>
              </blockquote>
            ) : null}
            <Input
              ref={titleInputRef}
              autoFocus
              value={title}
              maxLength={200}
              placeholder="Decision summary…"
              onChange={(e) => setTitle(e.currentTarget.value)}
              onKeyDown={handleEditorKeyDown}
              className="h-7 text-2xs"
            />
            <Textarea
              rows={2}
              value={choice}
              maxLength={4000}
              placeholder="What was chosen…"
              onChange={(e) => setChoice(e.currentTarget.value)}
              onKeyDown={handleEditorKeyDown}
              className="min-h-0 resize-y text-2xs"
            />
            <Input
              value={rationale}
              maxLength={2000}
              placeholder="Rationale (optional)"
              onChange={(e) => setRationale(e.currentTarget.value)}
              onKeyDown={handleEditorKeyDown}
              className="h-7 text-2xs"
            />
            <Textarea
              rows={2}
              value={alternatives}
              maxLength={2000}
              placeholder="Rejected alternatives, 1 per line (optional)"
              onChange={(e) => setAlternatives(e.currentTarget.value)}
              onKeyDown={handleEditorKeyDown}
              className="min-h-0 resize-none text-2xs"
            />
            <Input
              value={impact}
              maxLength={1000}
              placeholder="Downstream impact (optional)"
              onChange={(e) => setImpact(e.currentTarget.value)}
              onKeyDown={handleEditorKeyDown}
              className="h-7 text-2xs"
            />
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="text-[10px] text-muted-foreground">
                ⌘/Ctrl+Enter to confirm
              </span>
              <Button
                size="sm"
                className="h-6 px-2.5 text-2xs disabled:opacity-60"
                disabled={!canCreate}
                onClick={handleCreate}
              >
                Confirm Decision
              </Button>
            </div>
          </div>
        ) : null}

        {recorded.length === 0 && !recordOpen ? (
          <p className="text-2xs text-muted-foreground">
            Confirmed architecture and contract decisions sync automatically to{" "}
            <code className="font-mono text-[10px]">AGENTS.md</code>.
          </p>
        ) : null}

        {recorded.length > 0 ? (
          <ul className="grid gap-1.5">
            {recorded.map((decision) => (
              <li
                key={decision.id}
                className="grid gap-1 rounded-md border border-border/80 bg-background p-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium text-foreground">
                    #{decision.seq} {decision.title}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                      decision.status === "superseded"
                        ? "bg-muted text-muted-foreground"
                        : "harbor-badge-success",
                    )}
                  >
                    {statusLabel(decision.status)} · {authorLabel(decision.author)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-2xs text-foreground/90">
                  {decision.choice}
                </p>
                {decision.rationale ? (
                  <p className="whitespace-pre-wrap text-2xs text-muted-foreground">
                    Why: {decision.rationale}
                  </p>
                ) : null}
                {decision.alternativesRejected.length > 0 ? (
                  <p className="whitespace-pre-wrap text-2xs text-muted-foreground">
                    Rejected: {decision.alternativesRejected.join(" · ")}
                  </p>
                ) : null}
                {decision.impact ? (
                  <p className="whitespace-pre-wrap text-2xs text-muted-foreground">
                    Impact: {decision.impact}
                  </p>
                ) : null}
                {decision.supersedes !== null || decision.supersededBy !== null ? (
                  <p className="text-[10px] text-muted-foreground">
                    {decision.supersedes !== null
                      ? `Supersedes #${decision.supersedes}`
                      : ""}
                    {decision.supersedes !== null && decision.supersededBy !== null
                      ? " · "
                      : ""}
                    {decision.supersededBy !== null
                      ? `Superseded by #${decision.supersededBy}`
                      : ""}
                  </p>
                ) : null}
                {decision.status === "confirmed" && decision.supersededBy === null ? (
                  <div className="flex items-center justify-end pt-0.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                      disabled={busy}
                      onClick={() => handleSupersede(decision)}
                    >
                      Supersede #{decision.seq}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
