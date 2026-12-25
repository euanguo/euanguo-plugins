import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_useProviders,
  useBbNavigate,
  useSdk,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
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
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useBbHosts,
  useBbProjects,
  useStewardRpcClient,
  useStewardTemplates,
} from "../../hooks/use-steward-data.ts";
import { STEWARD_TEMPLATES } from "../../lib/domain/templates.ts";
import type {
  StewardAvatarSpec,
  StewardPermissionMode,
  StewardTemplateSeed,
} from "../../lib/domain/types.ts";
import {
  STEWARD_AVATAR_GLYPHS,
  STEWARD_TONE_PRESETS,
  resolveTonePreset,
} from "../../lib/ui/avatar.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import { buildCandidateProviderOrder } from "../../lib/ui/provider-order.ts";
import { buildStewardSubPath } from "../../lib/ui/route.ts";
import { StewardAvatar } from "../shared/StewardAvatar.tsx";
import { StewardHostSelect, StewardRuntimePickers } from "../shared/StewardPickers.tsx";

export interface NewStewardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTemplateId?: string | null;
  readonly initialExpandTemplates?: boolean;
}

export function NewStewardDialog({
  open,
  onOpenChange,
  initialTemplateId = null,
  initialExpandTemplates = false,
}: NewStewardDialogProps) {
  const rpc = useStewardRpcClient();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const providerState = experimental_useProviders();
  const { hosts } = useBbHosts(open);
  const { projects } = useBbProjects(open);
  const { templates: remoteTemplates } = useStewardTemplates(open);
  const templates = remoteTemplates.length > 0 ? remoteTemplates : STEWARD_TEMPLATES;
  const templatesRef = useRef(templates);
  templatesRef.current = templates;
  const standardProjects = useMemo(
    () => projects.filter((project) => project.kind === "standard"),
    [projects],
  );

  const [templateId, setTemplateId] = useState<string | null>(initialTemplateId);
  const [templatesOpen, setTemplatesOpen] = useState(
    initialExpandTemplates || Boolean(initialTemplateId),
  );
  const [name, setName] = useState("");
  const [tagline, setTagline] = useState("");
  const [folderName, setFolderName] = useState("");
  const [avatar, setAvatar] = useState<StewardAvatarSpec>({
    kind: "symbol",
    glyph: "ST",
    tone: "blue",
  });
  const [hostId, setHostId] = useState<string | null>(null);
  const [boundProjectId, setBoundProjectId] = useState<string | null>(null);
  const [modelValue, setModelValue] = useState<ExperimentalProviderModelPickerValue | null>(null);
  const [resolvingModel, setResolvingModel] = useState(false);
  const [modelRetryNonce, setModelRetryNonce] = useState(0);
  const [permissionMode, setPermissionMode] = useState<StewardPermissionMode>("auto");
  const [submitting, setSubmitting] = useState(false);
  const dialogContentRef = useRef<HTMLDivElement | null>(null);

  const primaryHostId = useMemo(
    () => hosts.find((host) => host.isPrimary)?.id ?? hosts[0]?.id ?? null,
    [hosts],
  );

  const candidateProviderIds = useMemo(
    () => buildCandidateProviderOrder(providerState.providers),
    [providerState.providers],
  );

  const selectedTemplate = useMemo(
    () => (templateId ? templates.find((tpl) => tpl.id === templateId) ?? null : null),
    [templateId, templates],
  );

  // Reset form fields strictly on open transition so late template loads never wipe user input.
  useEffect(() => {
    if (!open) return;
    setTemplatesOpen(initialExpandTemplates || Boolean(initialTemplateId));
    setHostId(primaryHostId);
    setBoundProjectId(null);
    setPermissionMode("auto");
    setModelValue(null);
    if (initialTemplateId) {
      const tpl = templatesRef.current.find((entry) => entry.id === initialTemplateId);
      if (tpl) {
        setTemplateId(tpl.id);
        setName(tpl.name);
        setTagline(tpl.tagline);
        setFolderName(tpl.folderName);
        setAvatar(tpl.avatar);
        return;
      }
    }
    setTemplateId(null);
    setName("");
    setTagline("");
    setFolderName("");
    setAvatar({ kind: "symbol", glyph: "ST", tone: "blue" });
  }, [open, initialTemplateId, initialExpandTemplates, primaryHostId]);

  // Default to the real primary host once hosts load (avoids duplicate "Primary machine" option).
  useEffect(() => {
    if (!open || hostId !== null || !primaryHostId) return;
    setHostId(primaryHostId);
  }, [open, hostId, primaryHostId]);

  // Intercept Escape before BB's global "Back to app" handler when this dialog is open.
  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(dialogContentRef.current, () => {
      if (!submitting) {
        onOpenChange(false);
      }
    });
  }, [open, submitting, onOpenChange]);

  // Seed provider/model/reasoningLevel from the live catalog, falling back across all available providers.
  useEffect(() => {
    if (!open || modelValue !== null || modelRetryNonce < 0) return;
    if (providerState.status === "loading" && candidateProviderIds.length === 0) return;

    let cancelled = false;
    const controller = new AbortController();
    setResolvingModel(true);

    const resolveFromCatalog = async () => {
      const tried = new Set<string>();
      const queue = [...candidateProviderIds];
      if (queue.length === 0) {
        queue.push("");
      }

      let fallbackProviderId: string | null = candidateProviderIds[0] ?? null;

      while (queue.length > 0 && !cancelled) {
        const currentProviderId = queue.shift() ?? "";
        if (tried.has(currentProviderId)) continue;
        tried.add(currentProviderId);

        const baseArgs = hostId
          ? { hostId, preferCached: true, signal: controller.signal }
          : { preferCached: true, signal: controller.signal };
        const args = currentProviderId
          ? { ...baseArgs, providerId: currentProviderId }
          : baseArgs;

        try {
          const res = await sdk.providers.models(args);
          if (cancelled) return;

          // Enqueue any host-available providers reported by execution-options.
          if (Array.isArray(res.providers)) {
            const hostOrder = buildCandidateProviderOrder(res.providers);
            if (!fallbackProviderId && hostOrder[0]) {
              fallbackProviderId = hostOrder[0];
            }
            for (const id of hostOrder) {
              if (!tried.has(id) && !queue.includes(id)) {
                queue.push(id);
              }
            }
          }

          const picked =
            res.models.find((entry) => entry.isDefault) ?? res.models[0] ?? null;
          if (picked) {
            const resolvedProviderId =
              picked.routeProviderId || currentProviderId || fallbackProviderId || "pi";
            const reasoningLevel =
              picked.defaultReasoningEffort ||
              picked.supportedReasoningEfforts[0]?.reasoningEffort ||
              "high";
            const defaultTier = picked.supportedServiceTiers?.[0]?.id;
            setModelValue({
              providerId: resolvedProviderId,
              model: picked.model || picked.id,
              reasoningLevel,
              ...(defaultTier ? { serviceTier: defaultTier } : {}),
            });
            setResolvingModel(false);
            return;
          }
        } catch {
          // Try next available provider in queue.
        }
      }

      if (!cancelled) {
        // Never hide the picker if any provider exists; let the user pick manually.
        if (fallbackProviderId) {
          setModelValue({
            providerId: fallbackProviderId,
            model: "",
            reasoningLevel: "high",
          });
        }
        setResolvingModel(false);
      }
    };

    void resolveFromCatalog();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    open,
    modelValue,
    candidateProviderIds,
    providerState.status,
    hostId,
    sdk,
    modelRetryNonce,
  ]);

  const applyTemplate = (tpl: StewardTemplateSeed | null) => {
    if (!tpl) {
      setTemplateId(null);
      return;
    }
    setTemplateId(tpl.id);
    setName(tpl.name);
    setTagline(tpl.tagline);
    setFolderName(tpl.folderName);
    setAvatar(tpl.avatar);
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || !modelValue?.model.trim() || submitting) return;
    setSubmitting(true);
    try {
      const created = await rpc.call("createSteward", {
        name: trimmedName,
        tagline: tagline.trim(),
        folderName: folderName.trim() ? folderName.trim() : null,
        avatar,
        hostId,
        boundProjectId,
        providerId: modelValue.providerId,
        model: modelValue.model,
        reasoningLevel: modelValue.reasoningLevel,
        serviceTier: modelValue.serviceTier ?? null,
        permissionMode,
        followUpMode: "steer",
        ...(selectedTemplate ? { templateId: selectedTemplate.id } : {}),
      });
      invalidateStewardScopes(created.steward.id, ["stewards", "chats", "home"]);
      onOpenChange(false);
      navigate.toPluginPanel("steward", {
        subPath: buildStewardSubPath({ slug: created.steward.slug }),
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not create steward",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const tone = resolveTonePreset(avatar.tone);
  const canSubmit =
    Boolean(name.trim()) &&
    modelValue !== null &&
    Boolean(modelValue.model.trim()) &&
    !submitting;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent
        ref={dialogContentRef}
        className="flex max-h-[90dvh] max-w-lg flex-col overflow-hidden p-0"
      >
        <div className={cn("h-2 w-full shrink-0 bg-gradient-to-r", tone.bandClass)} />
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pt-3 pb-4">
          <DialogHeader>
            <DialogTitle>New steward</DialogTitle>
            <DialogDescription>
              Provisions a persistent markdown Home and hidden Home Chat for ongoing work.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="flex items-start gap-3">
              <StewardAvatar name={name || "Steward"} avatar={avatar} size="lg" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-1">
                  {STEWARD_TONE_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      variant={avatar.tone === preset.id ? "secondary" : "ghost"}
                      size="icon"
                      aria-label={`Tone ${preset.label}`}
                      onClick={() => setAvatar((prev) => ({ ...prev, tone: preset.id }))}
                    >
                      <span className={cn("size-3 rounded-full", preset.swatchClass)} />
                    </Button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {STEWARD_AVATAR_GLYPHS.map((glyph) => (
                    <Button
                      key={glyph}
                      type="button"
                      variant={avatar.glyph === glyph ? "secondary" : "ghost"}
                      size="sm"
                      onClick={() =>
                        setAvatar((prev) => ({ ...prev, kind: "symbol", glyph }))
                      }
                    >
                      {glyph}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="new-steward-name">Name</Label>
                <Input
                  id="new-steward-name"
                  value={name}
                  placeholder="PR Shepherd"
                  maxLength={80}
                  disabled={submitting}
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      void handleSubmit();
                    }
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-steward-folder">Folder (optional)</Label>
                <Input
                  id="new-steward-folder"
                  value={folderName}
                  placeholder="Engineering"
                  maxLength={64}
                  disabled={submitting}
                  onChange={(event) => setFolderName(event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="new-steward-tagline">Tagline</Label>
              <Input
                id="new-steward-tagline"
                value={tagline}
                placeholder="Tracks open pull requests, CI checks, and merge readiness."
                maxLength={240}
                disabled={submitting}
                onChange={(event) => setTagline(event.target.value)}
              />
            </div>

            <div className="space-y-1.5 rounded-md border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Runs on</span>
                <span className="text-xs text-muted-foreground">Home: personal project</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StewardHostSelect
                  hosts={hosts}
                  value={hostId}
                  onChange={(nextHostId) => {
                    setHostId(nextHostId);
                    setModelValue(null);
                  }}
                  allowDefaultNull={hosts.length === 0}
                  disabled={submitting}
                  className="w-40"
                />
                {modelValue ? (
                  <StewardRuntimePickers
                    hostId={hostId}
                    value={modelValue}
                    permissionMode={permissionMode}
                    onModelChange={setModelValue}
                    onPermissionChange={setPermissionMode}
                    disabled={submitting}
                    align="start"
                  />
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {resolvingModel || providerState.status === "loading"
                        ? "Loading live models…"
                        : "No available provider model found"}
                    </span>
                    {!resolvingModel && providerState.status !== "loading" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setModelRetryNonce((n) => n + 1)}
                      >
                        Retry
                      </Button>
                    ) : null}
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-steward-repo" className="text-xs font-medium">
                  Code repository (for Git worktree workers)
                </Label>
                <Select
                  value={boundProjectId ?? "__none__"}
                  disabled={submitting}
                  onValueChange={(value) =>
                    setBoundProjectId(value === "__none__" ? null : value)
                  }
                >
                  <SelectTrigger id="new-steward-repo">
                    <SelectValue placeholder="None (personal tasks only)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None (personal tasks only)</SelectItem>
                    {standardProjects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Collapsible open={templatesOpen} onOpenChange={setTemplatesOpen}>
              <div className="flex items-center justify-between">
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="gap-1.5 px-1.5">
                    <Icon
                      name={templatesOpen ? "ChevronDown" : "ChevronRight"}
                      className="size-3.5"
                      aria-hidden="true"
                    />
                    <span>Templates ({templates.length})</span>
                  </Button>
                </CollapsibleTrigger>
                {selectedTemplate ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => applyTemplate(null)}
                  >
                    Clear template
                  </Button>
                ) : null}
              </div>
              <CollapsibleContent className="pt-2">
                <div className="grid max-h-48 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {templates.map((tpl) => {
                    const active = selectedTemplate?.id === tpl.id;
                    return (
                      <Button
                        key={tpl.id}
                        type="button"
                        variant="ghost"
                        onClick={() => applyTemplate(tpl)}
                        className={cn(
                          "h-auto w-full items-start justify-start gap-2 rounded-md border p-2 text-left font-normal whitespace-normal",
                          active
                            ? "border-foreground bg-accent"
                            : "border-border bg-card hover:bg-accent/50",
                        )}
                      >
                        <StewardAvatar name={tpl.name} avatar={tpl.avatar} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {tpl.name}
                            </span>
                            {active ? <Badge variant="default">Selected</Badge> : null}
                          </div>
                          <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                            {tpl.tagline}
                          </p>
                        </div>
                      </Button>
                    );
                  })}
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t border-border bg-background px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? "Creating..." : "Create steward"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
