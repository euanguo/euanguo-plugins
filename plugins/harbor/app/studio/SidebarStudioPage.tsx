import { Icon } from "@bb-ui/icon";
import { HarborSettingsSection } from "@/components/settings/harbor-settings";

export function SidebarStudioPage() {
  return (
    <div
      data-harbor-studio-page=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-background text-foreground"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border/70 bg-muted/40 text-foreground">
              <Icon name="SlidersHorizontal" className="size-4" aria-hidden />
            </span>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                Harbor Studio
              </h1>
              <p className="text-xs text-muted-foreground">
                Compose sidebar presets, building blocks, text scale, and live preview in a roomy canvas.
              </p>
            </div>
          </div>
        </header>
        <HarborSettingsSection />
      </div>
    </div>
  );
}
