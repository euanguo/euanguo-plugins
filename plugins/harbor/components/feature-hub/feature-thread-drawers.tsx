import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  useBbContext,
  type PluginSidebarProject,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import {
  DispatchModelFields,
  formatEffectiveModelChip,
} from "@/components/feature-hub/dispatch-model-fields";
import { useProviderCatalog } from "@/components/feature-hub/use-provider-catalog";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { HarborTooltip } from "@/components/ui/tooltip";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import type { FeatureMetaSummary } from "@/lib/domain/feature-meta";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";
import { cn } from "@/lib/ui/utils";

const ROOT_TARGET = "__root__";

/**
 * Inline parallel-thread dispatch composer for Feature Hub `Threads`.
 *
 * Defaults to the sole writable repo when a feature has exactly one, supports
 * `⌘/Ctrl+Enter` dispatch and `Escape` close, shows the effective model chip at
 * rest, and lets the user save feature dispatch defaults in one click.
 */
export function FeatureDispatchComposer({
  feature,
  writableMembers,
  api,
  metaSummary,
  active,
  initialDirectory,
  onOpenThread,
  onOpenBrief,
  onClose,
}: {
  readonly feature: Feature;
  readonly writableMembers: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly metaSummary: FeatureMetaSummary;
  readonly active: boolean;
  readonly initialDirectory: string;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenBrief: () => void;
  readonly onClose: () => void;
}) {
  const bbContext = useBbContext();
  const policy = api.policyOf(feature.id);

  const [directory, setDirectory] = useState(initialDirectory);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [providerId, setProviderId] = useState(policy.defaultProvider ?? "");
  const [model, setModel] = useState(policy.defaultModel ?? "");
  const [reasoning, setReasoning] = useState(policy.defaultReasoning ?? "");
  const [attachBrief, setAttachBrief] = useState(policy.autoAttachBrief);
  const [parentSelf, setParentSelf] = useState(false);
  const [showModelOptions, setShowModelOptions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  useEffect(() => {
    setDirectory(initialDirectory);
  }, [initialDirectory]);

  useEffect(() => {
    setProviderId(policy.defaultProvider ?? "");
    setModel(policy.defaultModel ?? "");
    setReasoning(policy.defaultReasoning ?? "");
    setAttachBrief(policy.autoAttachBrief);
  }, [
    feature.id,
    policy.autoAttachBrief,
    policy.defaultModel,
    policy.defaultProvider,
    policy.defaultReasoning,
  ]);

  const { providers, models } = useProviderCatalog(
    providerId.trim() || null,
    active,
  );

  const submitDispatch = async () => {
    const trimmedPrompt = prompt.trim();
    if (trimmedPrompt.length === 0 || busy) return;
    setBusy(true);
    try {
      const targetDir = directory.trim() || null;
      const { threadId } = await api.dispatchThread({
        featureId: feature.id,
        directory: targetDir,
        prompt: trimmedPrompt,
        title: title.trim() || null,
        parentThreadId: parentSelf && bbContext.threadId ? bbContext.threadId : null,
        providerId: providerId.trim() || null,
        model: model.trim() || null,
        reasoningLevel: reasoning.trim() || null,
        attachBrief,
      });
      setPrompt("");
      setTitle("");
      toast.success(`Dispatched into ${targetDir ?? "Feature Root"}.`, {
        action: {
          label: "Open",
          onClick: () => onOpenThread(threadId),
        },
      });
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not dispatch thread."));
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      prompt.trim().length > 0 &&
      !busy
    ) {
      event.preventDefault();
      void submitDispatch();
    }
  };

  const policyDirty =
    providerId.trim() !== (policy.defaultProvider ?? "") ||
    model.trim() !== (policy.defaultModel ?? "") ||
    reasoning.trim() !== (policy.defaultReasoning ?? "") ||
    attachBrief !== policy.autoAttachBrief;

  const handleSaveDefaultPolicy = async () => {
    if (savingPolicy || !policyDirty) return;
    setSavingPolicy(true);
    try {
      await api.saveDispatchPolicy(feature.id, {
        defaultProvider: providerId.trim() || null,
        defaultModel: providerId.trim() ? model.trim() || null : null,
        defaultReasoning: reasoning.trim() || null,
        autoAttachBrief: attachBrief,
      });
      toast.success("Saved dispatch defaults for this feature.");
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not save dispatch defaults."));
    } finally {
      setSavingPolicy(false);
    }
  };

  const hasBriefContext =
    metaSummary.hasRequirement || metaSummary.activeDecisionCount > 0;
  const briefCheckboxLabel =
    metaSummary.activeDecisionCount > 0
      ? `Attach brief & ${metaSummary.activeDecisionCount} ${metaSummary.activeDecisionCount === 1 ? "decision" : "decisions"}`
      : "Attach brief";

  const modelChipLabel = formatEffectiveModelChip({
    providerId,
    model,
    reasoning,
    providers,
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submitDispatch();
      }}
      onKeyDown={handleKeyDown}
      className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-2.5"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
          <span className="shrink-0">Target</span>
          <Select
            value={directory || ROOT_TARGET}
            onValueChange={(value) => setDirectory(value === ROOT_TARGET ? "" : value)}
          >
            <SelectTrigger
              aria-label="Dispatch target workspace"
              className="h-6 min-w-0 flex-1 px-2 text-2xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              data-harbor-overlay="dialog-popover"
              data-radix-select-content=""
              className={Z_DIALOG_POPOVER}
            >
              <SelectItem value={ROOT_TARGET} className="text-xs">
                All repos (Feature root)
              </SelectItem>
              {writableMembers.map((member) => (
                <SelectItem
                  key={member.directory}
                  value={member.directory}
                  className="text-xs"
                >
                  {member.directory}
                  {member.branch ? ` (${member.branch})` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <Input
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            placeholder="Optional short title…"
            className="h-6 min-w-0 flex-1 text-2xs"
          />
          <HarborTooltip content="Configure provider, model, reasoning, or save feature defaults">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowModelOptions((v) => !v)}
              className={cn(
                "h-auto max-w-[9.5rem] shrink-0 gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-normal shadow-none",
                showModelOptions
                  ? "bg-state-active text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon name="SlidersHorizontal" className="size-3 shrink-0" aria-hidden />
              <span className="truncate">{modelChipLabel}</span>
            </Button>
          </HarborTooltip>
        </div>
      </div>

      {showModelOptions ? (
        <DispatchModelFields
          providerId={providerId}
          model={model}
          reasoning={reasoning}
          providers={providers}
          models={models}
          parentSelf={parentSelf}
          canParentSelf={Boolean(bbContext.threadId)}
          policyDirty={policyDirty}
          savingPolicy={savingPolicy}
          onProviderChange={setProviderId}
          onModelChange={setModel}
          onReasoningChange={setReasoning}
          onParentSelfChange={setParentSelf}
          onSaveAsDefault={() => void handleSaveDefaultPolicy()}
        />
      ) : null}

      <Textarea
        autoFocus
        value={prompt}
        onChange={(e) => setPrompt(e.currentTarget.value)}
        placeholder="Describe a task for an agent to run in parallel…"
        rows={2}
        className="min-h-[3.25rem] resize-y text-xs"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
          {hasBriefContext ? (
            <Label className="inline-flex cursor-pointer items-center gap-1.5 text-2xs font-normal text-muted-foreground">
              <Checkbox
                checked={attachBrief}
                onCheckedChange={(checked) => setAttachBrief(checked === true)}
              />
              <span>{briefCheckboxLabel}</span>
            </Label>
          ) : (
            <>
              <span>No brief yet</span>
              <span>·</span>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={onOpenBrief}
                className="h-auto p-0 text-[10.5px] font-medium"
              >
                Add brief
              </Button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-2xs"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            className="h-6 px-2.5 text-2xs"
            aria-label="Dispatch thread (Cmd or Ctrl+Enter)"
            disabled={busy || prompt.trim().length === 0}
          >
            {busy ? "Dispatching…" : "Dispatch"}
          </Button>
        </div>
      </div>
    </form>
  );
}

/**
 * Inline picker for linking existing external threads into a feature, warning
 * clearly when a thread is already linked to another feature.
 */
export function FeatureLinkThreadPicker({
  feature,
  threads,
  projects,
  existingThreadIds,
  api,
  onClose,
}: {
  readonly feature: Feature;
  readonly threads: readonly PluginSidebarThread[];
  readonly projects: readonly PluginSidebarProject[];
  readonly existingThreadIds: ReadonlySet<string>;
  readonly api: FeaturesApi;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [linkingId, setLinkingId] = useState<string | null>(null);

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return threads
      .filter((t) => {
        if (t.isArchived || t.isHidden || existingThreadIds.has(t.id)) return false;
        if (q.length === 0) return true;
        const title = threadDisplayTitle(t).toLowerCase();
        const proj = (projectNameById.get(t.projectId) ?? "").toLowerCase();
        const branch = (t.environment?.branchName ?? "").toLowerCase();
        return title.includes(q) || proj.includes(q) || branch.includes(q);
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
      .map((thread) => {
        const otherFeatureId = api.threadLinks[thread.id];
        const otherFeatureName =
          otherFeatureId && otherFeatureId !== feature.id
            ? (api.byId.get(otherFeatureId)?.name ?? null)
            : null;
        return { thread, otherFeatureName };
      });
  }, [
    api.byId,
    api.threadLinks,
    existingThreadIds,
    feature.id,
    projectNameById,
    query,
    threads,
  ]);

  const handleLink = async (thread: PluginSidebarThread) => {
    if (linkingId !== null) return;
    setLinkingId(thread.id);
    try {
      const ok = await api.linkThread({ featureId: feature.id, threadId: thread.id });
      if (ok) {
        toast.success(`Linked "${threadDisplayTitle(thread)}" to ${feature.name}.`);
      } else {
        toast.error("Could not link thread.");
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not link thread."));
    } finally {
      setLinkingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center gap-1.5">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
          }}
          placeholder="Search title, project, or branch…"
          className="h-6 flex-1 text-2xs"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-2xs"
          onClick={onClose}
        >
          Done
        </Button>
      </div>
      {candidates.length === 0 ? (
        <p className="py-1 text-2xs text-muted-foreground">
          No matching active threads outside this feature.
        </p>
      ) : (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {candidates.map(({ thread, otherFeatureName }) => {
            const projectName = projectNameById.get(thread.projectId) ?? "Project";
            const branch = thread.environment?.branchName;
            return (
              <li
                key={thread.id}
                className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background px-2 py-1"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-2xs font-medium text-foreground">
                    {threadDisplayTitle(thread)}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                    <span className="truncate">{projectName}</span>
                    {branch ? <span className="font-mono">· {branch}</span> : null}
                    {otherFeatureName ? (
                      <span className="harbor-badge-warning rounded px-1 py-0.5 text-[9.5px]">
                        Linked to {otherFeatureName}
                      </span>
                    ) : null}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 shrink-0 px-2 text-2xs"
                  disabled={linkingId !== null}
                  onClick={() => void handleLink(thread)}
                >
                  {linkingId === thread.id
                    ? "Linking…"
                    : otherFeatureName
                      ? "Move"
                      : "Link"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
