import { Avatar, AvatarFallback } from "@bb-ui/avatar";
import { Icon } from "@bb-ui/icon";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  resolveStewardInitials,
  resolveTonePreset,
} from "../../lib/ui/avatar.ts";
import type { StewardAvatarSpec } from "../../lib/domain/types.ts";

export type StewardAvatarStatus = "needs_you" | "working" | "paused" | "idle" | "none";

export interface StewardAvatarProps {
  readonly name: string;
  readonly avatar?: StewardAvatarSpec;
  readonly status?: StewardAvatarStatus;
  readonly size?: "xs" | "sm" | "md" | "lg";
  readonly className?: string;
}

const SIZE_CLASS: Record<NonNullable<StewardAvatarProps["size"]>, string> = {
  xs: "size-5 text-[10px]",
  sm: "size-6 text-[11px]",
  md: "size-8 text-xs",
  lg: "size-9 text-sm",
};

const DOT_WRAPPER_CLASS: Record<NonNullable<StewardAvatarProps["size"]>, string> = {
  xs: "-bottom-0.5 -right-0.5 size-2.5",
  sm: "-bottom-0.5 -right-0.5 size-3",
  md: "-bottom-0.5 -right-0.5 size-3.5",
  lg: "-bottom-1 -right-1 size-4",
};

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
  avatar,
  status = "none",
  size = "md",
  className,
}: StewardAvatarProps) {
  const tone = resolveTonePreset(avatar?.tone);
  const initials = resolveStewardInitials(name, avatar);

  return (
    <span className="relative inline-flex shrink-0">
      <Avatar
        className={cn(
          SIZE_CLASS[size],
          "rounded-lg border",
          tone.avatarClass,
          className,
        )}
      >
        <AvatarFallback
          className={cn(
            "rounded-lg bg-transparent font-semibold tracking-tight",
            tone.avatarClass,
          )}
        >
          {initials}
        </AvatarFallback>
      </Avatar>
      {status !== "none" ? (
        <span
          aria-hidden="true"
          className={cn(
            "absolute flex items-center justify-center rounded-full border-2 border-background bg-background",
            DOT_WRAPPER_CLASS[size],
          )}
        >
          {status === "needs_you" ? (
            <span className="size-full rounded-full bg-amber-500" />
          ) : status === "working" ? (
            <span className="size-full rounded-full bg-sky-500 motion-safe:animate-pulse" />
          ) : status === "paused" ? (
            <Icon name="Pause" className="size-2 text-muted-foreground" />
          ) : (
            <span className="size-full rounded-full bg-muted-foreground/45" />
          )}
        </span>
      ) : null}
    </span>
  );
}
