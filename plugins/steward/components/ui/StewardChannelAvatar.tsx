import type { StewardAvatarSpec } from "../../lib/domain/types.ts";
import { cn } from "../../bb-ui/lib/utils.ts";
import { StewardAvatar } from "./StewardAvatar.tsx";

export interface StewardChannelMemberAvatar {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly avatar?: StewardAvatarSpec | null;
  readonly avatarSymbol?: string | null;
  readonly avatarColor?: string | null;
}

export interface StewardChannelAvatarProps {
  readonly members: readonly StewardChannelMemberAvatar[];
  readonly channelName: string;
  readonly size?: number;
  readonly className?: string;
}

function MemberAvatar({
  member,
  size,
}: {
  readonly member: StewardChannelMemberAvatar;
  readonly size: number;
}) {
  return (
    <StewardAvatar
      name={member.name}
      seed={member.slug || member.id}
      avatar={member.avatar}
      symbol={member.avatarSymbol}
      color={member.avatarColor}
      size={size}
      status="none"
      motion="reduced"
    />
  );
}

export function StewardChannelAvatar({
  members,
  channelName,
  size = 36,
  className,
}: StewardChannelAvatarProps) {
  const px = Math.max(20, Math.min(128, Math.round(size)));
  const label = `#${channelName}`;

  if (members.length === 0) {
    return (
      <span
        role="img"
        aria-label={label}
        className={cn(
          "steward-avatar-ring inline-flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-gradient-to-br from-primary/20 via-muted to-card font-semibold text-foreground",
          className,
        )}
        style={{
          width: px,
          height: px,
          fontSize: Math.max(11, Math.round(px * 0.42)),
        }}
      >
        #
      </span>
    );
  }

  if (members.length === 1) {
    const only = members[0];
    if (!only) {
      return null;
    }
    return (
      <StewardAvatar
        name={only.name}
        seed={only.slug || only.id}
        avatar={only.avatar}
        symbol={only.avatarSymbol}
        color={only.avatarColor}
        size={px}
        status="none"
        motion="reduced"
        ariaLabel={label}
        className={className}
      />
    );
  }

  if (members.length === 2) {
    const cell = Math.max(12, Math.floor((px - 3) / 2));
    return (
      <span
        role="img"
        aria-label={label}
        className={cn(
          "steward-avatar-ring inline-grid shrink-0 grid-cols-2 place-items-center gap-px overflow-hidden rounded-xl border border-border bg-muted/50 p-px",
          className,
        )}
        style={{ width: px, height: px }}
      >
        {members.slice(0, 2).map((member) => (
          <MemberAvatar key={member.id} member={member} size={cell} />
        ))}
      </span>
    );
  }

  if (members.length === 3) {
    const cell = Math.max(12, Math.floor((px - 4) / 2));
    const [first, second, third] = members;
    if (!first || !second || !third) return null;
    return (
      <span
        role="img"
        aria-label={label}
        className={cn(
          "steward-avatar-ring inline-grid shrink-0 grid-cols-2 grid-rows-2 place-items-center gap-px overflow-hidden rounded-xl border border-border bg-muted/50 p-px",
          className,
        )}
        style={{ width: px, height: px }}
      >
        <MemberAvatar member={first} size={cell} />
        <MemberAvatar member={second} size={cell} />
        <span className="col-span-2 inline-flex items-center justify-center">
          <MemberAvatar member={third} size={cell} />
        </span>
      </span>
    );
  }

  const cell = Math.max(12, Math.floor((px - 4) / 2));
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "steward-avatar-ring inline-grid shrink-0 grid-cols-2 grid-rows-2 place-items-center gap-px overflow-hidden rounded-xl border border-border bg-muted/50 p-px",
        className,
      )}
      style={{ width: px, height: px }}
    >
      {members.slice(0, 4).map((member) => (
        <MemberAvatar key={member.id} member={member} size={cell} />
      ))}
    </span>
  );
}
