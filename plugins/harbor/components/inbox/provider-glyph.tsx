import type { ComponentType } from "react";
import {
  experimental_ProviderIcon,
  type ExperimentalProviderIconProps,
} from "@get-bb/plugin-sdk/app";

import { TRAILING_GLYPH_BOX_CLASS } from "@/components/inbox/status-slot";
import { HarborTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/ui/utils";

/**
 * Newer BB runtimes (SDK >= 0.6.357) accept `threadId` on `ProviderIcon` so
 * `agentPresentation` registrations such as `bb--bots` can render per-thread
 * custom avatars; older hosts ignore the extra prop.
 */
const ProviderIcon = experimental_ProviderIcon as ComponentType<
  ExperimentalProviderIconProps & { readonly threadId?: string }
>;

export interface ProviderGlyphInfo {
  displayName: string;
  logoUrl: string | null;
}

/**
 * Renders the thread's agent provider glyph via bb's shared `experimental_ProviderIcon`.
 */
export function ProviderGlyph({
  providerId,
  provider,
  threadId,
  className,
  iconClassName,
  interactive = true,
}: {
  providerId: string;
  provider?: ProviderGlyphInfo;
  threadId?: string;
  className?: string;
  iconClassName?: string;
  interactive?: boolean;
}) {
  const displayName = provider?.displayName ?? providerId;
  const glyph = (
    <span
      className={cn(
        TRAILING_GLYPH_BOX_CLASS,
        "relative rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        className,
      )}
      title={interactive ? undefined : displayName}
      tabIndex={interactive ? 0 : undefined}
    >
      <ProviderIcon
        {...(threadId === undefined ? {} : { threadId })}
        providerKind="agent"
        provider={{ id: providerId, logoUrl: provider?.logoUrl ?? null }}
        className={iconClassName ?? "size-3 text-muted-foreground/70"}
        aria-label={displayName}
      />
    </span>
  );

  if (!interactive) return glyph;

  return (
    <HarborTooltip content={`Provider: ${displayName}`}>
      {glyph}
    </HarborTooltip>
  );
}
