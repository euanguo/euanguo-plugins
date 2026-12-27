import { AppearanceAvatar } from "@dotcraft/avatar/react";
import {
  defaultRegistry,
  deriveAppearance,
  normalizeAppearance,
  type Appearance,
} from "@dotcraft/avatar";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo } from "react";
import {
  coerceDotcraftAppearance,
  type DotcraftExpression,
  type DotcraftPose,
} from "../../lib/ui/avatar-spec.ts";

const DOTCRAFT_CSS_LINK_ID = "steward-dotcraft-avatar-css";

function ensureDotcraftAvatarCss(pluginId: string): void {
  if (typeof document === "undefined" || !pluginId) return;
  if (document.getElementById(DOTCRAFT_CSS_LINK_ID) !== null) return;
  const link = document.createElement("link");
  link.id = DOTCRAFT_CSS_LINK_ID;
  link.rel = "stylesheet";
  link.href = `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/dotcraft-avatar.css`;
  document.head.appendChild(link);
}

export interface DotcraftAvatarInnerProps {
  readonly seed: string;
  readonly appearance?: Record<string, unknown> | null;
  readonly pose: DotcraftPose;
  readonly expression: DotcraftExpression;
  readonly size: number;
  readonly motion: "system" | "on" | "off";
  readonly paused: boolean;
  readonly label?: string;
  readonly className?: string;
}

export function DotcraftAvatarInner({
  seed,
  appearance,
  pose,
  expression,
  size,
  motion,
  paused,
  label,
  className,
}: DotcraftAvatarInnerProps) {
  const pluginId = experimental_usePluginId();
  useEffect(() => {
    ensureDotcraftAvatarCss(pluginId);
  }, [pluginId]);

  const normalized = useMemo(() => {
    const base = deriveAppearance(seed || "steward", defaultRegistry);
    const coerced = coerceDotcraftAppearance(appearance);
    const merged = coerced ? { ...base, ...coerced } : base;
    return normalizeAppearance(merged as Appearance, defaultRegistry);
  }, [seed, appearance]);

  return (
    <AppearanceAvatar
      appearance={normalized}
      size={size}
      state={pose}
      expression={expression}
      motion={motion}
      paused={paused}
      label={label}
      className={className}
    />
  );
}
