import type { ReactNode } from "react";
import { Pill } from "@bb-ui/pill";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { cn } from "@/lib/ui/utils";

export type SettingsTabId = "sidebar" | "agent-features" | "diagnostics";

export interface SettingsSectionTab {
  readonly id: SettingsTabId;
  readonly label: string;
  readonly badgeCount?: number;
  readonly content: ReactNode;
}

export interface SettingsTabsProps {
  activeTab: SettingsTabId;
  onTabChange: (tab: SettingsTabId) => void;
  sections: readonly SettingsSectionTab[];
}

export function SettingsTabs({
  activeTab,
  onTabChange,
  sections,
}: SettingsTabsProps) {
  return (
    <Tabs
      value={activeTab}
      onValueChange={(next) => onTabChange(next as SettingsTabId)}
      className="flex flex-col gap-5"
    >
      <TabsList
        aria-label="Harbor settings sections"
        className="flex h-auto w-full flex-wrap items-center justify-start gap-1.5 rounded-lg border border-border/60 bg-muted/25 p-1"
      >
        {sections.map((section) => (
          <TabsTrigger
            key={section.id}
            value={section.id}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-2 rounded-md px-3.5 text-sm font-medium whitespace-nowrap transition-colors",
              "data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs",
            )}
          >
            <span>{section.label}</span>
            {section.badgeCount !== undefined && section.badgeCount > 0 ? (
              <Pill variant="outline" size="sm" className="shrink-0">
                {section.badgeCount}
              </Pill>
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>

      <div className="min-w-0">
        {sections.map((section) => (
          <TabsContent
            key={section.id}
            value={section.id}
            forceMount
            className="mt-0 focus-visible:outline-none data-[state=inactive]:hidden"
          >
            {section.content}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}
