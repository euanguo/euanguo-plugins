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
  const valueKind = value.kind;
  const [tab, setTab] = useState<StudioTab>(() => tabForKind(valueKind));
  const [pose, setPose] = useState<StewardAvatarPoseOverride>("idle");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    setTab(tabForKind(valueKind));
  }, [valueKind]);

  const fallbackSeed =
    seed?.trim() || name?.trim() || "steward";
  const currentSeed =
    value.kind === "dotcraft" && value.seed?.trim()
      ? value.seed.trim()
      : fallbackSeed;

  const handleTabChange = (next: string) => {
    const nextTab = next as StudioTab;
    setTab(nextTab);
    if (nextTab === "mecha" && value.kind !== "dotcraft") {
      onChange({ kind: "dotcraft", seed: fallbackSeed });
    } else if (nextTab === "symbol" && value.kind !== "symbol") {
      const tone = value.tone || value.color || "blue";
      onChange({
        kind: "symbol",
        glyph: value.glyph?.trim() || deriveAvatarInitials(name || fallbackSeed),
        color: tone,
        tone,
      });
    }
  };

  const handleRandomize = () => {
    const base =
      currentSeed.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) ||
      "steward";
    const randomSeed = `${base}-${Math.random().toString(36).slice(2, 8)}`;
    onChange({ kind: "dotcraft", seed: randomSeed });
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const dataUrl = await compressAvatarImageFile(file);
      onChange({ kind: "upload", dataUrl });
    } catch (error) {
      setUploadError(resolveUploadError(error, t));
    } finally {
      setUploading(false);
    }
  };

  const symbolGlyph =
    value.kind === "symbol"
      ? value.glyph ?? ""
      : deriveAvatarInitials(name || fallbackSeed);
  const symbolTone =
    value.kind === "symbol"
      ? value.tone || value.color || "blue"
      : value.tone || value.color || "blue";

  const applySymbol = (patch: { readonly glyph?: string; readonly tone?: string }) => {
    const glyph = patch.glyph ?? symbolGlyph;
    const tone = patch.tone ?? symbolTone;
    onChange({ kind: "symbol", glyph, color: tone, tone });
  };

  const kindLabel =
    value.kind === "dotcraft"
      ? t("avatarStudio.mechaBadge")
      : value.kind === "upload"
        ? t("avatarStudio.uploadedBadge")
        : t("avatarStudio.symbolBadge");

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
            seed={currentSeed}
            avatar={value}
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
                {kindLabel}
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
              value={currentSeed}
              maxLength={128}
              disabled={disabled}
              onChange={(event) => {
                const next = event.target.value;
                onChange({
                  kind: "dotcraft",
                  seed: next.trim() ? next : fallbackSeed,
                  ...(value.kind === "dotcraft" && value.appearance
                    ? { appearance: value.appearance }
                    : {}),
                });
              }}
            />
          </div>
          <Suspense
            fallback={
              <div className="h-44 animate-pulse rounded-lg border border-border bg-muted/30" />
            }
          >
            <LazyDotcraftStudioInner
              seed={currentSeed}
              appearance={value.kind === "dotcraft" ? value.appearance : undefined}
              disabled={disabled}
              onChange={(appearance) =>
                onChange({ kind: "dotcraft", seed: currentSeed, appearance })
              }
            />
          </Suspense>
        </TabsContent>

        <TabsContent value="upload" className="mt-0">
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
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
              {value.kind === "upload" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-xs"
                  disabled={disabled || uploading}
                  onClick={() => onChange({ kind: "dotcraft", seed: fallbackSeed })}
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
