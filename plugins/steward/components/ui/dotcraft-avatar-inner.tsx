import "@dotcraft/avatar/styles.css";
import { AppearanceAvatar } from "@dotcraft/avatar/react";
import {
  defaultRegistry,
  deriveAppearance,
  normalizeAppearance,
  type Appearance,
} from "@dotcraft/avatar";
import { useMemo } from "react";
import {
  coerceDotcraftAppearance,
  type DotcraftExpression,
  type DotcraftPose,
} from "../../lib/ui/avatar-spec.ts";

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
