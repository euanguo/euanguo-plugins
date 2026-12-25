import {
  Suspense,
  lazy,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { cn } from "../../bb-ui/lib/utils.ts";
import type { StewardAvatarSpec } from "../../lib/domain/types.ts";
import {
  useStewardI18n,
  type StewardMessageKey,
  type StewardTranslate,
} from "../../lib/i18n/index.ts";
import {
  STEWARD_AVATAR_GLYPHS,
  STEWARD_TONE_PRESETS,
} from "../../lib/ui/avatar.ts";
import {
  deriveAvatarInitials,
  type StewardAvatarPoseOverride,
} from "../../lib/ui/avatar-spec.ts";
import {
  AVATAR_UPLOAD_ACCEPT,
  AvatarUploadError,
  compressAvatarImageFile,
} from "../../lib/ui/avatar-upload.ts";
import { StewardAvatar } from "./StewardAvatar.tsx";

const LazyDotcraftStudioInner = lazy(() =>
  import("./dotcraft-studio-inner.tsx").then((mod) => ({
    default: mod.DotcraftStudioInner,
  })),
);

type StudioTab = "mecha" | "upload" | "symbol";

const POSE_OPTIONS: readonly {
  readonly id: StewardAvatarPoseOverride;
  readonly key: StewardMessageKey;
}[] = [
  { id: "idle", key: "avatarStudio.pose.idle" },
  { id: "working", key: "avatarStudio.pose.working" },
  { id: "happy", key: "avatarStudio.pose.happy" },
];

export interface StewardAvatarStudioProps {
  readonly value: StewardAvatarSpec;
  readonly onChange: (next: StewardAvatarSpec) => void;
  readonly name?: string;
  readonly seed?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

function tabForKind(kind: StewardAvatarSpec["kind"]): StudioTab {
  if (kind === "dotcraft") return "mecha";
  if (kind === "upload") return "upload";
  return "symbol";
}

function createSymbolDraft(
  value: StewardAvatarSpec,
  name: string | undefined,
  fallbackSeed: string,
): StewardAvatarSpec {
  if (
    value.kind === "symbol" ||
    value.kind === "initials" ||
    value.kind === "preset"
  ) {
    const tone = value.tone || value.color || "blue";
    return {
      kind: "symbol",
      glyph: value.glyph?.trim() || deriveAvatarInitials(name || fallbackSeed),
      color: tone,
      tone,
    };
  }
  const tone = value.tone || value.color || "blue";
  return {
    kind: "symbol",
    glyph: value.glyph?.trim() || deriveAvatarInitials(name || fallbackSeed),
    color: tone,
    tone,
  };
}

function createDotcraftDraft(
  value: StewardAvatarSpec,
  fallbackSeed: string,
): StewardAvatarSpec {
  if (value.kind === "dotcraft") return value;
  const tone = value.tone || value.color;
  return {
    kind: "dotcraft",
    seed: fallbackSeed,
    ...(tone ? { tone, color: tone } : {}),
  };
}

function resolveUploadError(error: unknown, t: StewardTranslate): string {
  if (error instanceof AvatarUploadError) {
    switch (error.code) {
      case "type":
        return t("avatarStudio.uploadErrorType");
      case "decode":
        return t("avatarStudio.uploadErrorDecode");
      case "canvas":
        return t("avatarStudio.uploadErrorCanvas");
      case "tooLarge":
        return t("avatarStudio.uploadErrorTooLarge");
      case "generic":
        return t("avatarStudio.uploadErrorGeneric", { message: error.message });
    }
  }
  return t("avatarStudio.uploadErrorGeneric", {
    message: error instanceof Error ? error.message : String(error),
  });
}

export function StewardAvatarStudio({
  value,
  onChange,
  name,
  seed,
  disabled = false,
  className,
}: StewardAvatarStudioProps) {
  const { t } = useStewardI18n();
  const seedInputId = useId();
  const uploadInputId = useId();
  const symbolInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const fallbackSeed = seed?.trim() || name?.trim() || "steward";

  const [tab, setTab] = useState<StudioTab>(() => tabForKind(value.kind));
  const [dotcraftDraft, setDotcraftDraft] = useState<StewardAvatarSpec>(() =>
    createDotcraftDraft(value, fallbackSeed),
  );
  const [uploadDraft, setUploadDraft] = useState<StewardAvatarSpec | null>(() =>
    value.kind === "upload" ? value : null,
  );
  const [symbolDraft, setSymbolDraft] = useState<StewardAvatarSpec>(() =>
    createSymbolDraft(value, name, fallbackSeed),
  );
  const [pose, setPose] = useState<StewardAvatarPoseOverride>("idle");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Keep the matching per-tab draft synced when the parent changes value
  // externally (template apply, blueprint synthesis, dialog reopen). Other
  // tab drafts remain intact so flipping tabs never destroys customization.
  useEffect(() => {
    uploadGenerationRef.current += 1;
    setUploading(false);
    setTab(tabForKind(value.kind));
    if (value.kind === "dotcraft") {
      setDotcraftDraft(value);
    } else if (value.kind === "upload") {
      setUploadDraft(value);
    } else {
      setSymbolDraft(value);
    }
  }, [value]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      uploadGenerationRef.current += 1;
    };
  }, []);

  const dotcraftSeedValue =
    dotcraftDraft.kind === "dotcraft"
      ? dotcraftDraft.seed ?? fallbackSeed
      : fallbackSeed;
  const previewSeed = dotcraftSeedValue.trim() || fallbackSeed;
  const activeAvatar: StewardAvatarSpec =
    tab === "mecha"
      ? dotcraftDraft
      : tab === "upload"
        ? uploadDraft ?? value
        : symbolDraft;
  const activeKindLabel =
    activeAvatar.kind === "dotcraft"
      ? t("avatarStudio.mechaBadge")
      : activeAvatar.kind === "upload"
        ? t("avatarStudio.uploadedBadge")
        : t("avatarStudio.symbolBadge");

  const handleTabChange = (next: string) => {
    const nextTab = next as StudioTab;
    uploadGenerationRef.current += 1;
    setUploading(false);
    setTab(nextTab);
    if (nextTab === "mecha") {
      const draft = createDotcraftDraft(dotcraftDraft, fallbackSeed);
      setDotcraftDraft(draft);
      onChange(draft);
    } else if (nextTab === "symbol") {
      const draft = createSymbolDraft(symbolDraft, name, fallbackSeed);
      setSymbolDraft(draft);
      onChange(draft);
    } else if (nextTab === "upload" && uploadDraft) {
      onChange(uploadDraft);
    }
  };

  const handleRandomize = () => {
    const base =
      previewSeed
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 24) || "steward";
    const nextSeed = `${base}-${Math.random().toString(36).slice(2, 8)}`;
    const next: StewardAvatarSpec = { kind: "dotcraft", seed: nextSeed };
    setDotcraftDraft(next);
    onChange(next);
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const generation = uploadGenerationRef.current + 1;
    uploadGenerationRef.current = generation;
    setUploadError(null);
    setUploading(true);
    try {
      const dataUrl = await compressAvatarImageFile(file);
      if (!mountedRef.current || generation !== uploadGenerationRef.current) {
        return;
      }
      const next: StewardAvatarSpec = { kind: "upload", dataUrl };
      setUploadDraft(next);
      onChange(next);
    } catch (error) {
      if (!mountedRef.current || generation !== uploadGenerationRef.current) {
        return;
      }
      setUploadError(resolveUploadError(error, t));
    } finally {
      if (mountedRef.current && generation === uploadGenerationRef.current) {
        setUploading(false);
      }
    }
  };

  const handleRemoveUpload = () => {
    uploadGenerationRef.current += 1;
    setUploadError(null);
    setUploading(false);
    setUploadDraft(null);
    const draft = createDotcraftDraft(dotcraftDraft, fallbackSeed);
    setTab("mecha");
    setDotcraftDraft(draft);
    onChange(draft);
  };

  const symbolGlyph =
    symbolDraft.kind === "symbol"
      ? symbolDraft.glyph ?? ""
      : deriveAvatarInitials(name || fallbackSeed);
  const symbolTone =
    symbolDraft.kind === "symbol"
      ? symbolDraft.tone || symbolDraft.color || "blue"
      : "blue";

  const applySymbol = (patch: { readonly glyph?: string; readonly tone?: string }) => {
    const glyph = patch.glyph ?? symbolGlyph;
    const tone = patch.tone ?? symbolTone;
    const next: StewardAvatarSpec = { kind: "symbol", glyph, color: tone, tone };
    setSymbolDraft(next);
    onChange(next);
  };

  const hasUploadDraft = uploadDraft?.kind === "upload";

  return (
    <div
      data-bb-plugin="steward"
      className={cn(
        "steward-control-surface space-y-3 rounded-lg border border-border bg-card p-3",
        className,
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <StewardAvatar
            name={name}
            seed={previewSeed}
            avatar={activeAvatar}
            size={88}
            pose={pose}
            ariaLabel={t("avatarStudio.previewLabel")}
          />
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold text-foreground">
                {t("avatarStudio.title")}
              </span>
              <Pill variant="outline" size="sm">
                {activeKindLabel}
              </Pill>
            </div>
            {tab === "mecha" ? (
              <div className="space-y-1">
                <span className="block text-[11px] text-muted-foreground">
                  {t("avatarStudio.poseLabel")}
                </span>
                <div className="steward-segmented inline-flex flex-wrap gap-0.5 rounded-md border border-border bg-background/60 p-0.5">
                  {POSE_OPTIONS.map((option) => (
                    <Button
                      key={option.id}
                      type="button"
                      variant={pose === option.id ? "secondary" : "ghost"}
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={disabled}
                      onClick={() => setPose(option.id)}
                    >
                      {t(option.key)}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {t("avatarStudio.customizeTitle")}
              </p>
            )}
          </div>
        </div>

        {tab === "mecha" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 gap-1.5 text-xs"
            disabled={disabled}
            onClick={handleRandomize}
          >
            <Icon name="steward-shuffle" className="size-3.5" aria-hidden="true" />
            {t("avatarStudio.randomize")}
          </Button>
        ) : null}
      </div>

      <Tabs value={tab} onValueChange={handleTabChange} className="space-y-3">
        <TabsList className="steward-segmented grid h-auto min-h-9 w-full grid-cols-3">
          <TabsTrigger value="mecha" className="gap-1.5 text-xs">
            <Icon name="steward-mecha" className="size-3.5" aria-hidden="true" />
            {t("avatarStudio.tab.mecha")}
          </TabsTrigger>
          <TabsTrigger value="upload" className="gap-1.5 text-xs">
            <Icon name="steward-upload" className="size-3.5" aria-hidden="true" />
            {t("avatarStudio.tab.upload")}
          </TabsTrigger>
          <TabsTrigger value="symbol" className="gap-1.5 text-xs">
            <Icon name="steward-hash" className="size-3.5" aria-hidden="true" />
            {t("avatarStudio.tab.symbol")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="mecha" className="mt-0 space-y-3">
          <div className="space-y-1">
            <Label htmlFor={seedInputId} className="text-xs">
              {t("avatarStudio.seedLabel")}
            </Label>
            <Input
              id={seedInputId}
              value={dotcraftSeedValue}
              maxLength={128}
              disabled={disabled}
              onChange={(event) => {
                const nextSeed = event.target.value;
                const next: StewardAvatarSpec = {
                  kind: "dotcraft",
                  seed: nextSeed,
                  ...(dotcraftDraft.kind === "dotcraft" && dotcraftDraft.appearance
                    ? { appearance: dotcraftDraft.appearance }
                    : {}),
                };
                setDotcraftDraft(next);
                onChange(next);
              }}
              onBlur={() => {
                if (dotcraftDraft.kind !== "dotcraft") return;
                const trimmedSeed = dotcraftDraft.seed?.trim() || fallbackSeed;
                if (trimmedSeed === dotcraftDraft.seed) return;
                const next: StewardAvatarSpec = {
                  ...dotcraftDraft,
                  kind: "dotcraft",
                  seed: trimmedSeed,
                };
                setDotcraftDraft(next);
                onChange(next);
              }}
            />
          </div>
          <Suspense
            fallback={
              <div className="h-44 rounded-lg border border-border bg-muted/30 motion-safe:animate-pulse" />
            }
          >
            <LazyDotcraftStudioInner
              seed={previewSeed}
              appearance={
                dotcraftDraft.kind === "dotcraft"
                  ? dotcraftDraft.appearance
                  : undefined
              }
              disabled={disabled}
              onChange={(appearance) => {
                const next: StewardAvatarSpec = {
                  kind: "dotcraft",
                  seed: dotcraftSeedValue,
                  appearance,
                };
                setDotcraftDraft(next);
                onChange(next);
              }}
            />
          </Suspense>
        </TabsContent>

        <TabsContent value="upload" className="mt-0">
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor={uploadInputId} className="sr-only">
                {t("avatarStudio.uploadButton")}
              </Label>
              <Input
                ref={fileInputRef}
                id={uploadInputId}
                type="file"
                accept={AVATAR_UPLOAD_ACCEPT}
                className="sr-only"
                disabled={disabled || uploading}
                onChange={(event) => void handleFileChange(event)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs"
                disabled={disabled || uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="steward-upload" className="size-3.5" aria-hidden="true" />
                {uploading
                  ? t("avatarStudio.uploadCompressing")
                  : t("avatarStudio.uploadButton")}
              </Button>
              {hasUploadDraft ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-xs"
                  disabled={disabled || uploading}
                  onClick={handleRemoveUpload}
                >
                  {t("avatarStudio.uploadRemove")}
                </Button>
              ) : null}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t("avatarStudio.uploadHint")}
            </p>
            {uploadError ? (
              <p role="alert" className="text-xs text-destructive-text">
                {uploadError}
              </p>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="symbol" className="mt-0">
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="space-y-1">
              <Label htmlFor={symbolInputId} className="text-xs">
                {t("avatarStudio.symbolGlyphLabel")}
              </Label>
              <Input
                id={symbolInputId}
                value={symbolGlyph}
                maxLength={8}
                disabled={disabled}
                onChange={(event) =>
                  applySymbol({ glyph: event.target.value.slice(0, 8) })
                }
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {STEWARD_AVATAR_GLYPHS.map((glyph) => (
                <Button
                  key={glyph}
                  type="button"
                  variant={symbolGlyph === glyph ? "secondary" : "outline"}
                  size="sm"
                  className="h-8 min-w-8 px-2 text-xs"
                  disabled={disabled}
                  onClick={() => applySymbol({ glyph })}
                >
                  {glyph}
                </Button>
              ))}
            </div>
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-foreground">
                {t("avatarStudio.symbolPaletteLabel")}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {STEWARD_TONE_PRESETS.map((preset) => {
                  const active = symbolTone === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={disabled}
                      aria-label={preset.label}
                      className={cn(
                        "size-8 rounded-full p-0",
                        active && "ring-2 ring-primary ring-offset-1",
                      )}
                      onClick={() => applySymbol({ tone: preset.id })}
                    >
                      <span className={cn("size-4 rounded-full", preset.swatchClass)} />
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
