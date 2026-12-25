import { useEffect, useMemo, useState } from "react";
import {
  experimental_showErrorToast,
  useBbNavigate,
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
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useBbHosts,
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
import { buildStewardSubPath } from "../../lib/ui/route.ts";
import { StewardAvatar } from "../shared/StewardAvatar.tsx";
import { StewardHostSelect, StewardRuntimePickers } from "../shared/StewardPickers.tsx";

const DEFAULT_MODEL_VALUE: ExperimentalProviderModelPickerValue = {
  providerId: "pi",
  model: "default",
  reasoningLevel: "high",
};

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
  const navigate = useBbNavigate();
  const { hosts } = useBbHosts(open);
  const { templates: remoteTemplates } = useStewardTemplates(open);
  const templates = remoteTemplates.length > 0 ? remoteTemplates : STEWARD_TEMPLATES;

  const [templateId, setTemplateId] = useState<string | null>(initialTemplateId);
  const [templatesOpen, setTemplatesOpen] = useState(initialExpandTemplates || Boolean(initialTemplateId));
  const [name, setName] = useState("");
  const [tagline, setTagline] = useState("");
  const [folderName, setFolderName] = useState("");
  const [avatar, setAvatar] = useState<StewardAvatarSpec>({
    kind: "symbol",
    glyph: "ST",
    tone: "blue",
  });
  const [hostId, setHostId] = useState<string | null>(null);
  const [modelValue, setModelValue] = useState<ExperimentalProviderModelPickerValue>(DEFAULT_MODEL_VALUE);
  const [permissionMode, setPermissionMode] = useState<StewardPermissionMode>("auto");
  const [submitting, setSubmitting] = useState(false);

  const selectedTemplate = useMemo(
    () => (templateId ? templates.find((tpl) => tpl.id === templateId) ?? null : null),
    [templateId, templates],
  );

  useEffect(() => {
    if (!open) return;
    setTemplatesOpen(initialExpandTemplates || Boolean(initialTemplateId));
    if (initialTemplateId) {
      const tpl = templates.find((entry) => entry.id === initialTemplateId);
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
    setHostId(null);
    setPermissionMode("auto");
  }, [open, initialTemplateId, initialExpandTemplates, templates]);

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
    if (!trimmedName || submitting) return;
    setSubmitting(true);
    try {
      const created = await rpc.call("createSteward", {
        name: trimmedName,
        tagline: tagline.trim(),
        folderName: folderName.trim() ? folderName.trim() : null,
        avatar,
        hostId,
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

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent className="max-w-lg overflow-hidden p-0">
        <div className={cn("h-2 w-full bg-gradient-to-r", tone.bandClass)} />
        <div className="space-y-4 px-5 pt-3 pb-5">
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
                  onChange={setHostId}
                  disabled={submitting}
                  className="w-40"
                />
                <StewardRuntimePickers
                  hostId={hostId}
                  value={modelValue}
                  permissionMode={permissionMode}
                  onModelChange={setModelValue}
                  onPermissionChange={setPermissionMode}
                  disabled={submitting}
                  align="start"
                />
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
                      <div
                        key={tpl.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => applyTemplate(tpl)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            applyTemplate(tpl);
                          }
                        }}
                        className={cn(
                          "flex cursor-pointer items-start gap-2 rounded-md border p-2 text-left transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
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
                      </div>
                    );
                  })}
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>

          <DialogFooter>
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
              disabled={submitting || !name.trim()}
              onClick={() => void handleSubmit()}
            >
              {submitting ? "Creating..." : "Create steward"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
