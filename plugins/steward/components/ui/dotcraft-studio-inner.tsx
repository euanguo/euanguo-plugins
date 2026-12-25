import {
  PALETTE,
  decorationsOf,
  deriveAppearance,
  equip,
  normalizeAppearance,
  type Appearance,
  type Slot,
} from "@dotcraft/avatar";
import { DecorationSwatch, defaultAvatarCatalog } from "@dotcraft/avatar/react";
import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { coerceDotcraftAppearance } from "../../lib/ui/avatar-spec.ts";
import { cn } from "../../bb-ui/lib/utils.ts";

const REGISTRY = defaultAvatarCatalog.registry;

export interface DotcraftStudioInnerProps {
  readonly seed: string;
  readonly appearance?: Record<string, unknown>;
  readonly disabled?: boolean;
  readonly onChange: (appearance: Record<string, unknown>) => void;
}

type SlotCategory = "head" | "face" | "paint" | "accessories";

const CATEGORY_SLOTS: Record<
  Exclude<SlotCategory, "accessories" | "paint">,
  Slot
> = {
  head: "head",
  face: "face",
};

function toRecord(appearance: Appearance): Record<string, unknown> {
  return { ...(appearance as unknown as Record<string, unknown>) };
}

export function DotcraftStudioInner({
  seed,
  appearance,
  disabled = false,
  onChange,
}: DotcraftStudioInnerProps) {
  const { t } = useStewardI18n();
  const [category, setCategory] = useState<SlotCategory>("head");

  const current = useMemo(() => {
    const base = deriveAppearance(seed || "steward", REGISTRY);
    const coerced = coerceDotcraftAppearance(appearance);
    const merged = coerced ? { ...base, ...coerced } : base;
    return normalizeAppearance(merged as Appearance, REGISTRY);
  }, [seed, appearance]);

  const equipSlot = (slot: Slot, id: string) => {
    const result = equip(current, slot, id as never, REGISTRY);
    const normalized = normalizeAppearance(result.appearance, REGISTRY);
    onChange(toRecord(normalized));
  };

  const renderSlotGrid = (slot: Slot) => {
    const items = decorationsOf(slot);
    const selected = current[slot];
    return (
      <div className="grid max-h-48 grid-cols-3 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-4">
        <Button
          type="button"
          variant={selected === "none" ? "secondary" : "ghost"}
          disabled={disabled}
          className={cn(
            "h-auto flex-col gap-1 border px-1 py-1.5",
            selected === "none"
              ? "border-primary/50 ring-1 ring-primary/30"
              : "border-border/70",
          )}
          onClick={() => equipSlot(slot, "none")}
        >
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground"
          >
            —
          </span>
          <span className="max-w-full truncate text-[10px] text-muted-foreground">
            {t("avatarStudio.slot.none")}
          </span>
        </Button>
        {items.map((item) => {
          const active = selected === item.id;
          return (
            <Button
              key={item.id}
              type="button"
              variant={active ? "secondary" : "ghost"}
              disabled={disabled}
              aria-label={item.name}
              className={cn(
                "h-auto flex-col gap-1 border px-1 py-1.5",
                active
                  ? "border-primary/50 ring-1 ring-primary/30"
                  : "border-border/70",
              )}
              onClick={() => equipSlot(slot, item.id)}
            >
              <DecorationSwatch
                id={item.id}
                size={28}
                label={item.name}
                catalog={defaultAvatarCatalog}
              />
              <span className="max-w-full truncate text-[10px] text-muted-foreground">
                {item.name}
              </span>
            </Button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="steward-control-surface space-y-3 rounded-lg border border-border bg-muted/20 p-3">
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-foreground">
          {t("avatarStudio.paletteLabel")}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {PALETTE.map((entry, index) => {
            const active = current.palette === index;
            return (
              <Button
                key={entry.key}
                type="button"
                variant="outline"
                size="icon"
                disabled={disabled}
                aria-label={`${t("avatarStudio.paletteLabel")} ${entry.key}`}
                className={cn(
                  "size-7 rounded-full p-0",
                  active && "ring-2 ring-primary ring-offset-1",
                )}
                onClick={() => {
                  const next = normalizeAppearance(
                    { ...current, palette: index },
                    REGISTRY,
                  );
                  onChange(toRecord(next));
                }}
              >
                <span
                  aria-hidden="true"
                  className="size-4 rounded-full"
                  style={{ backgroundColor: entry.bodyM }}
                />
              </Button>
            );
          })}
        </div>
      </div>

      <Tabs
        value={category}
        onValueChange={(value) => setCategory(value as SlotCategory)}
        className="space-y-2"
      >
        <TabsList className="steward-segmented grid h-auto min-h-8 w-full grid-cols-4 p-0.5">
          <TabsTrigger value="head" className="text-[11px]">
            {t("avatarStudio.slot.head")}
          </TabsTrigger>
          <TabsTrigger value="face" className="text-[11px]">
            {t("avatarStudio.slot.face")}
          </TabsTrigger>
          <TabsTrigger value="paint" className="text-[11px]">
            {t("avatarStudio.slot.paint")}
          </TabsTrigger>
          <TabsTrigger value="accessories" className="text-[11px]">
            {t("avatarStudio.slot.accessories")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="head" className="mt-0">
          {renderSlotGrid(CATEGORY_SLOTS.head)}
        </TabsContent>
        <TabsContent value="face" className="mt-0">
          {renderSlotGrid(CATEGORY_SLOTS.face)}
        </TabsContent>
        <TabsContent value="paint" className="mt-0">
          {renderSlotGrid("skin")}
        </TabsContent>
        <TabsContent value="accessories" className="mt-0 space-y-2">
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("avatarStudio.slot.hand")}
            </span>
            {renderSlotGrid("hand")}
          </div>
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("avatarStudio.slot.back")}
            </span>
            {renderSlotGrid("back")}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
