import { useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import type { AvatarState } from "open-bot-avatar";
import {
  AVATAR_PALETTE,
  BOT_SHAPES,
  DICEBEAR_BG_PALETTE,
  DICEBEAR_STYLES_META,
  buildRandomAvatarConfig,
  normalizeHexColor,
} from "../../lib/domain/avatar.ts";
import type {
  AvatarBotMaterial,
  AvatarConfigDto,
  AvatarDicebearStyle,
} from "../../lib/schemas/concierge.ts";
import { ConciergeAvatar } from "./concierge-avatar.tsx";
import { useConciergeLocale } from "./locale-context.tsx";

const EMOJI_QUICK_PICKS = ["🧭", "🔭", "🗓️", "🛠️", "✨", "🦊", "📚", "🛡️"];

async function compressImageFileToDataUrl(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
    throw new Error("Unsupported image format; choose PNG, JPEG, or WebP.");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image"));
      el.src = objectUrl;
    });
    const maxDim = 192;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas unavailable");
    }
    ctx.drawImage(img, 0, 0, width, height);
    let dataUrl = canvas.toDataURL("image/webp", 0.88);
    if (!dataUrl.startsWith("data:image/webp")) {
      dataUrl = canvas.toDataURL("image/png");
    }
    if (dataUrl.length > 350_000) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.78);
    }
    if (dataUrl.length > 360_000) {
      throw new Error("Image too large after resize (max 256 KB).");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function AvatarPicker({
  value,
  onChange,
}: {
  value: AvatarConfigDto;
  onChange: (next: AvatarConfigDto) => void;
}) {
  const { locale, t } = useConciergeLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [previewState, setPreviewState] = useState<AvatarState>("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);

  const initialTab =
    value.kind === "dicebear"
      ? "dicebear"
      : value.kind === "upload" || value.kind === "emoji"
        ? "custom"
        : "bot";
  const [tab, setTab] = useState<string>(initialTab);

  const botShape = value.kind === "bot" ? value.shape : "star";
  const botColor = value.kind === "bot" ? value.color : "#3b82f6";
  const botMaterial: AvatarBotMaterial =
    value.kind === "bot" ? value.material : "flat";

  const dbStyle: AvatarDicebearStyle =
    value.kind === "dicebear" ? value.style : "notionists";
  const dbSeed = value.kind === "dicebear" ? value.seed : "concierge-lead";
  const dbBg = value.kind === "dicebear" ? value.bg : "#dbeafe";

  const emojiChar = value.kind === "emoji" ? value.emoji : "🧭";
  const emojiBg = value.kind === "emoji" ? value.color : "#4f6d7a";

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      onChange({ kind: "upload", dataUrl });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="concierge-control-surface space-y-3 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <ConciergeAvatar
            config={value}
            size="lg"
            live
            state={previewState}
            mood={previewState === "waiting" ? "neutral" : "happy"}
          />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium">{t("avatarStudioTitle")}</span>
              <Pill variant="outline" size="sm">
                {value.kind === "bot"
                  ? "open-bot"
                  : value.kind === "dicebear"
                    ? dbStyle
                    : value.kind}
              </Pill>
            </div>
            {value.kind === "bot" ? (
              <ToggleGroup
                type="single"
                value={previewState}
                onValueChange={(v) => {
                  if (v) setPreviewState(v as AvatarState);
                }}
                className="concierge-segmented inline-flex w-fit flex-wrap justify-start gap-0.5 rounded-md border border-border bg-background/60 p-0.5"
              >
                <ToggleGroupItem value="idle" className="h-8 px-2.5 text-xs">
                  {locale === "zh" ? "空闲" : "Idle"}
                </ToggleGroupItem>
                <ToggleGroupItem value="thinking" className="h-8 px-2.5 text-xs">
                  {locale === "zh" ? "思考" : "Think"}
                </ToggleGroupItem>
                <ToggleGroupItem value="working" className="h-8 px-2.5 text-xs">
                  {locale === "zh" ? "工作" : "Work"}
                </ToggleGroupItem>
                <ToggleGroupItem value="waiting" className="h-8 px-2.5 text-xs">
                  {locale === "zh" ? "待批" : "Wait"}
                </ToggleGroupItem>
              </ToggleGroup>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {locale === "zh"
                  ? "离线高保真矢量形象（即时预览）"
                  : "Offline vector portrait (instant preview)"}
              </p>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 w-full gap-1.5 text-xs sm:w-auto"
          onClick={() => {
            const targetKind = tab === "dicebear" ? "dicebear" : "bot";
            onChange(buildRandomAvatarConfig(targetKind));
          }}
        >
          <Icon name="concierge-shuffle" className="size-3.5" />
          {t("avatarShuffle")}
        </Button>
      </div>

      <Tabs
        value={tab}
        onValueChange={(nextTab) => {
          setTab(nextTab);
          if (nextTab === "bot" && value.kind !== "bot") {
            onChange({
              kind: "bot",
              shape: botShape,
              color: botColor,
              material: botMaterial,
            });
          } else if (nextTab === "dicebear" && value.kind !== "dicebear") {
            onChange({
              kind: "dicebear",
              style: dbStyle,
              seed: dbSeed,
              bg: dbBg,
            });
          }
        }}
      >
        <TabsList className="grid h-auto min-h-9 w-full grid-cols-3">
          <TabsTrigger value="bot" className="text-xs">
            {t("avatarBotTab")}
          </TabsTrigger>
          <TabsTrigger value="dicebear" className="text-xs">
            {t("avatarHumanTab")}
          </TabsTrigger>
          <TabsTrigger value="custom" className="text-xs">
            {t("avatarUploadTab")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="bot" className="space-y-3 pt-2">
          <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-6">
            {BOT_SHAPES.map((shape) => {
              const selected =
                value.kind === "bot" && value.shape === shape.id;
              return (
                <Button
                  key={shape.id}
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  className={`h-auto flex-col gap-1 py-1.5 px-1 ${
                    selected ? "ring-2 ring-primary" : ""
                  }`}
                  onClick={() =>
                    onChange({
                      kind: "bot",
                      shape: shape.id,
                      color: botColor,
                      material: botMaterial,
                    })
                  }
                >
                  <ConciergeAvatar
                    config={{
                      kind: "bot",
                      shape: shape.id,
                      color: botColor,
                      material: "flat",
                    }}
                    size="sm"
                    live={false}
                  />
                  <span className="max-w-full truncate text-[10px] text-muted-foreground">
                    {locale === "zh" ? shape.labelZh : shape.labelEn}
                  </span>
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {AVATAR_PALETTE.map((swatch) => {
                const active = botColor.toLowerCase() === swatch.hex;
                return (
                  <Button
                    key={swatch.hex}
                    type="button"
                    variant="outline"
                    size="icon"
                  className={`size-8 rounded-full p-0 ${
                    active ? "ring-2 ring-primary ring-offset-1" : ""
                  }`}
                    aria-label={locale === "zh" ? swatch.nameZh : swatch.nameEn}
                    onClick={() =>
                      onChange({
                        kind: "bot",
                        shape: botShape,
                        color: swatch.hex,
                        material: botMaterial,
                      })
                    }
                  >
                    <span
                      style={{ backgroundColor: swatch.hex }}
                      className="size-4 rounded-full"
                    />
                  </Button>
                );
              })}
            </div>

            <ToggleGroup
              type="single"
              value={botMaterial}
              onValueChange={(nextMat) => {
                if (!nextMat) return;
                onChange({
                  kind: "bot",
                  shape: botShape,
                  color: botColor,
                  material: nextMat as AvatarBotMaterial,
                });
              }}
              className="concierge-segmented rounded-md border border-border bg-muted/30 p-0.5"
            >
              <ToggleGroupItem value="flat" className="h-8 px-2.5 text-xs">
                {t("avatarMaterialFlat")}
              </ToggleGroupItem>
              <ToggleGroupItem value="glass" className="h-8 px-2.5 text-xs">
                {t("avatarMaterialGlass")}
              </ToggleGroupItem>
              <ToggleGroupItem value="fluffy" className="h-8 px-2.5 text-xs">
                {t("avatarMaterialFluffy")}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </TabsContent>

        <TabsContent value="dicebear" className="space-y-3 pt-2">
          <div className="flex flex-wrap gap-1.5">
            {DICEBEAR_STYLES_META.map((st) => (
              <Button
                key={st.id}
                type="button"
                variant={dbStyle === st.id ? "secondary" : "outline"}
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  onChange({
                    kind: "dicebear",
                    style: st.id,
                    seed: st.sampleSeeds[0] ?? dbSeed,
                    bg: dbBg ?? DICEBEAR_BG_PALETTE[0] ?? null,
                  })
                }
              >
                {locale === "zh" ? st.labelZh : st.labelEn}
              </Button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
            {(
              DICEBEAR_STYLES_META.find((s) => s.id === dbStyle)?.sampleSeeds ??
              []
            ).map((sampleSeed) => {
              const selected = value.kind === "dicebear" && value.seed === sampleSeed;
              return (
                <Button
                  key={sampleSeed}
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  className={`h-auto justify-center p-1.5 ${
                    selected ? "ring-2 ring-primary" : ""
                  }`}
                  onClick={() =>
                    onChange({
                      kind: "dicebear",
                      style: dbStyle,
                      seed: sampleSeed,
                      bg: dbBg,
                    })
                  }
                >
                  <ConciergeAvatar
                    config={{
                      kind: "dicebear",
                      style: dbStyle,
                      seed: sampleSeed,
                      bg: dbBg,
                    }}
                    size="sm"
                    live={false}
                  />
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={dbSeed}
              maxLength={60}
              placeholder={locale === "zh" ? "输入任意种子生成形象" : "Custom seed"}
              className="h-8 min-w-0 flex-1 text-xs"
              onChange={(e) =>
                onChange({
                  kind: "dicebear",
                  style: dbStyle,
                  seed: e.target.value || "concierge",
                  bg: dbBg,
                })
              }
            />
            <div className="flex items-center gap-1">
              {DICEBEAR_BG_PALETTE.map((hex) => (
                <Button
                  key={hex}
                  type="button"
                  variant="outline"
                  size="icon"
                  className={`size-7 rounded-full p-0 ${
                    dbBg === hex ? "ring-2 ring-primary" : ""
                  }`}
                  aria-label={`Background ${hex}`}
                  onClick={() =>
                    onChange({
                      kind: "dicebear",
                      style: dbStyle,
                      seed: dbSeed,
                      bg: hex,
                    })
                  }
                >
                  <span
                    style={{ backgroundColor: hex }}
                    className="size-3.5 rounded-full"
                  />
                </Button>
              ))}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="custom" className="space-y-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                void handleFileSelect(file);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="concierge-upload" className="size-3.5" />
              {t("avatarUploadBtn")}
            </Button>
            <span className="text-[11px] text-muted-foreground">
              PNG / JPEG / WebP · auto-resized &lt;= 192px
            </span>
          </div>
          {uploadError ? (
            <p className="text-xs text-destructive" role="alert">
              {uploadError}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label className="text-xs">
              {locale === "zh" ? "或使用纯色 Emoji" : "Or use Emoji"}
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {EMOJI_QUICK_PICKS.map((em) => (
                <Button
                  key={em}
                  type="button"
                  variant={
                    value.kind === "emoji" && value.emoji === em
                      ? "secondary"
                      : "outline"
                  }
                  size="sm"
                  className="size-8 p-0 text-base"
                  onClick={() =>
                    onChange({
                      kind: "emoji",
                      emoji: em,
                      color: normalizeHexColor(emojiBg),
                    })
                  }
                >
                  {em}
                </Button>
              ))}
              <Input
                value={emojiChar}
                maxLength={8}
                className="h-8 w-16 text-center text-sm"
                onChange={(e) =>
                  onChange({
                    kind: "emoji",
                    emoji: e.target.value || "🧭",
                    color: normalizeHexColor(emojiBg),
                  })
                }
              />
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
