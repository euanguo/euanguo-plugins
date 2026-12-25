import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { createElement, type ComponentType } from "react";

type IconGlyphProps = { readonly className?: string };

function Glyph({
  className = "size-4",
  paths,
}: IconGlyphProps & { readonly paths: readonly string[] }) {
  return createElement(
    "svg",
    {
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      className,
      "aria-hidden": true,
    },
    ...paths.map((d, index) => createElement("path", { key: `${index}:${d}`, d })),
  );
}

function InboxGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M22 12h-6l-2 3h-4l-2-3H2",
      "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z",
    ],
  });
}

function RoutinesGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M8 2v4",
      "M16 2v4",
      "M3 10h18",
      "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
      "M12 14v3l2 1",
    ],
  });
}

function ConsoleGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: ["M3 3v18h18", "M7 16v-4", "M12 16V8", "M17 16v-6"],
  });
}

function ChannelGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: ["M4 9h16", "M4 15h16", "M10 3 8 21", "M16 3l-2 18"],
  });
}

function MechaGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M12 3a8 8 0 0 0-8 8v3a5 5 0 0 0 5 5h6a5 5 0 0 0 5-5v-3a8 8 0 0 0-8-8Z",
      "M9 12h.01",
      "M15 12h.01",
      "M9 16h6",
      "M12 3V1",
      "M7 20l1 2",
      "M17 20l-1 2",
    ],
  });
}

function HandoffGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: ["M4 12h13", "m13 6 6 6-6 6", "M4 6v12"],
  });
}

function PauseGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: ["M8 5v14", "M16 5v14"],
  });
}

function SparklesGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z",
      "M19 16v3",
      "M17.5 17.5h3",
      "M5 17v2",
      "M4 18h2",
    ],
  });
}

function ShuffleGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "m18 14 4 4-4 4",
      "m18 2 4 4-4 4",
      "M2 18h2a4 4 0 0 0 3.3-1.7l5.4-8.6A4 4 0 0 1 16 6h6",
      "M2 6h2a4 4 0 0 1 3.6 2.2",
      "M22 18h-6a4 4 0 0 1-3.3-1.8l-.4-.5",
    ],
  });
}

function UploadGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
      "m17 8-5-5-5 5",
      "M12 3v12",
    ],
  });
}

function UsersGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
      "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
      "M22 21v-2a4 4 0 0 0-3-3.87",
      "M16 3.13a4 4 0 0 1 0 7.75",
    ],
  });
}

function SlidersGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: [
      "M21 4h-7",
      "M10 4H3",
      "M21 12h-9",
      "M8 12H3",
      "M21 20h-5",
      "M12 20H3",
      "M14 2v4",
      "M8 10v4",
      "M16 18v4",
    ],
  });
}

function HashGlyph({ className }: IconGlyphProps) {
  return createElement(Glyph, {
    className,
    paths: ["M4 9h16", "M4 15h16", "M10 3 8 21", "M16 3l-2 18"],
  });
}

/**
 * Namespaced supplemental icons owned exclusively by Steward.
 * Built-in BB icon names must never be registered here because
 * `app.experimental_icons.register()` shadows BB host icons globally.
 */
export const STEWARD_CUSTOM_ICONS: readonly {
  readonly name: string;
  readonly component: ComponentType<IconGlyphProps>;
}[] = [
  { name: "steward-inbox", component: InboxGlyph },
  { name: "steward-routines", component: RoutinesGlyph },
  { name: "steward-console", component: ConsoleGlyph },
  { name: "steward-channel", component: ChannelGlyph },
  { name: "steward-mecha", component: MechaGlyph },
  { name: "steward-handoff", component: HandoffGlyph },
  { name: "steward-pause", component: PauseGlyph },
  { name: "steward-sparkles", component: SparklesGlyph },
  { name: "steward-shuffle", component: ShuffleGlyph },
  { name: "steward-upload", component: UploadGlyph },
  { name: "steward-users", component: UsersGlyph },
  { name: "steward-sliders", component: SlidersGlyph },
  { name: "steward-hash", component: HashGlyph },
] as const;

export const STEWARD_CUSTOM_ICON_NAMES: readonly string[] = STEWARD_CUSTOM_ICONS.map(
  (entry) => entry.name,
);

export function registerStewardIcons(app: PluginAppBuilder): void {
  for (const entry of STEWARD_CUSTOM_ICONS) {
    app.experimental_icons.register({
      name: entry.name,
      component: entry.component,
    });
  }
}
