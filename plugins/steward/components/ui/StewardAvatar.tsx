import { useEffect, useMemo, useRef, useState } from "react";
import { usePrefersReducedMotion } from "@bb-ui/hooks/use-media-query";
import { Icon } from "@bb-ui/icon";
import { cn } from "../../bb-ui/lib/utils.ts";
import type { StewardAvatarSpec } from "../../lib/domain/types.ts";
import { resolveStewardInitials, resolveTonePreset } from "../../lib/ui/avatar.ts";
import {
  mapStewardStatusToDotcraft,
  normalizeStewardAvatarSpec,
  resolveDotcraftMotion,
  type StewardAvatarPoseOverride,
  type StewardAvatarStatus,
} from "../../lib/ui/avatar-spec.ts";
import { DotcraftAvatarLazy } from "./dotcraft-avatar-lazy.tsx";

export type StewardAvatarSize = "xs" | "sm" | "md" | "lg";

export interface StewardAvatarProps {
  readonly name?: string;
  readonly seed?: string;
  readonly avatar?: StewardAvatarSpec | null;
  readonly symbol?: string | null;
  readonly color?: string | null;
  readonly size?: StewardAvatarSize | number;
  readonly status?: StewardAvatarStatus;
  readonly pose?: StewardAvatarPoseOverride;
  readonly motion?: "auto" | "reduced";
  readonly interactive?: boolean;
  readonly className?: string;
  readonly ariaLabel?: string;
}

const LEGACY_SIZE_PX: Record<StewardAvatarSize, number> = {
  xs: 20,
  sm: 24,
  md: 32,
  lg: 36,
};

function resolveSizePx(size: StewardAvatarSize | number | undefined): number {
  if (typeof size === "number") {
    return Math.max(8, Math.min(192, Math.round(size)));
  }
  return LEGACY_SIZE_PX[size ?? "md"];
}

function resolveDotPx(avatarPx: number): number {
  if (avatarPx <= 12) return 6;
  if (avatarPx <= 16) return 7;
  if (avatarPx <= 20) return 8;
  if (avatarPx <= 24) return 10;
  if (avatarPx <= 32) return 12;
  return 14;
}

export function resolveAvatarStatus(input: {
  readonly needsYouCount: number;
  readonly activeChatCount: number;
  readonly paused: boolean;
}): StewardAvatarStatus {
  if (input.needsYouCount > 0) return "needs_you";
  if (input.activeChatCount > 0) return "working";
  if (input.paused) return "paused";
  return "idle";
}

export function StewardAvatar({
  name,
  seed,
  avatar,
  symbol,
  color,
  size = "md",
  status = "none",
  pose,
  motion: motionMode = "auto",
  interactive = false,
  className,
  ariaLabel,
}: StewardAvatarProps) {
  const px = resolveSizePx(size);
  const dotPx = resolveDotPx(px);
  const reducedMotion = usePrefersReducedMotion();
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [failedUploadUrl, setFailedUploadUrl] = useState<string | null>(null);

  const resolvedName = name?.trim() || seed?.trim() || "Steward";
  const spec = useMemo(
    () =>
      normalizeStewardAvatarSpec(avatar, {
        seed: seed ?? name,
        name: resolvedName,
        symbol,
        color,
      }),
    [avatar, seed, name, resolvedName, symbol, color],
  );

  const uploadDataUrl = spec.kind === "upload" ? spec.dataUrl : undefined;

  const isDotcraft = spec.kind === "dotcraft";

  useEffect(() => {
    if (!isDotcraft) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsVisible(entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isDotcraft]);

  const tone = resolveTonePreset(spec.tone ?? spec.color);
  const initials = resolveStewardInitials(resolvedName, spec);
  const poseState = mapStewardStatusToDotcraft(status, pose);
  const motion = resolveDotcraftMotion(
    px,
    reducedMotion || motionMode === "reduced",
  );
  const label = ariaLabel ?? resolvedName;

  const showUpload =
    spec.kind === "upload" &&
    Boolean(uploadDataUrl) &&
    failedUploadUrl !== uploadDataUrl;

  return (
    <span
      ref={containerRef}
      className={cn(
        "relative inline-flex shrink-0",
        interactive && "steward-avatar-interactive",
        className,
      )}
    >
      <span
        className={cn(
          "steward-avatar-ring relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg border",
          spec.kind === "dotcraft"
            ? "steward-avatar-surface border-border"
            : tone.avatarClass,
        )}
        style={{ width: px, height: px }}
      >
        {spec.kind === "dotcraft" ? (
          <DotcraftAvatarLazy
            seed={spec.seed ?? resolvedName}
            appearance={spec.appearance}
            pose={poseState.state}
            expression={poseState.expression}
            size={px}
            motion={motion}
            paused={!isVisible}
            label={label}
            className="block"
          />
        ) : showUpload ? (
          <img
            src={uploadDataUrl}
            alt={label}
            className="size-full object-cover"
            draggable={false}
            onError={() => setFailedUploadUrl(uploadDataUrl ?? null)}
          />
        ) : (
          <span
            role="img"
            aria-label={label}
            className={cn(
              "flex size-full items-center justify-center font-semibold tracking-tight",
              px <= 20 ? "text-[9px]" : px <= 24 ? "text-[10px]" : px <= 32 ? "text-xs" : "text-sm",
            )}
          >
            {initials}
          </span>
        )}
      </span>
      {status !== "none" ? (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full border-2 border-background bg-background"
          style={{ width: dotPx, height: dotPx }}
        >
          {status === "needs_you" ? (
            <span className="steward-status-dot-needs_you size-full rounded-full" />
          ) : status === "working" ? (
            <span className="steward-status-dot-working size-full rounded-full motion-safe:animate-pulse" />
          ) : status === "error" ? (
            <span className="steward-status-dot-error size-full rounded-full" />
          ) : status === "paused" ? (
            <Icon
              name="steward-pause"
              className="text-muted-foreground"
              style={{ width: Math.max(8, dotPx - 4), height: Math.max(8, dotPx - 4) }}
              aria-hidden="true"
            />
          ) : (
            <span className="steward-status-dot-idle size-full rounded-full" />
          )}
        </span>
      ) : null}
    </span>
  );
}

export function StewardAvatarBadge(props: StewardAvatarProps) {
  return <StewardAvatar {...props} />;
}
