import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useThread,
} from "@get-bb/plugin-sdk/app";
import { Avatar, AvatarFallback } from "@bb-ui/avatar";
import {
  REDUCED_MOTION_QUERY,
  useMediaQuery,
} from "@bb-ui/hooks/use-media-query";
import type { AvatarMood, AvatarState } from "open-bot-avatar";
import { type MountedAvatar, mountAvatar } from "open-bot-avatar/dom";
import { fluffy } from "open-bot-avatar/materials/fluffy";
import { glass } from "open-bot-avatar/materials/glass";
import {
  getBotShapeDefinition,
  mapAgentRuntimeToBotState,
  renderAvatarDataUri,
  resolveAgentAvatarConfig,
} from "../../lib/domain/avatar.ts";
import type {
  AgentSummaryDto,
  AvatarBotMaterial,
  AvatarConfigDto,
} from "../../lib/schemas/concierge.ts";

export type ConciergeAvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_PX: Record<ConciergeAvatarSize, number> = {
  xs: 20,
  sm: 28,
  md: 36,
  lg: 52,
  xl: 68,
};

function resolveBotMaterial(material: AvatarBotMaterial) {
  if (material === "glass") return glass;
  if (material === "fluffy") return fluffy;
  return undefined;
}

export function ConciergeAvatar({
  config,
  size = "sm",
  live = true,
  state = "idle",
  mood = "neutral",
  fallbackEmoji = "🧭",
  fallbackColor = "#3b82f6",
  className = "",
}: {
  config: AvatarConfigDto;
  size?: ConciergeAvatarSize;
  live?: boolean;
  state?: AvatarState;
  mood?: AvatarMood;
  fallbackEmoji?: string;
  fallbackColor?: string;
  className?: string;
}) {
  const px = SIZE_PX[size];
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<MountedAvatar | null>(null);
  const [inView, setInView] = useState(true);
  const [canvasFailed, setCanvasFailed] = useState(false);

  const shouldRunLiveBot =
    config.kind === "bot" && live && !reducedMotion && px >= 24 && !canvasFailed;
  const allowShaderMaterial = px >= 48;

  const staticUri = useMemo(
    () =>
      renderAvatarDataUri(config, {
        state,
        mood,
      }),
    [config, state, mood],
  );

  useEffect(() => {
    if (!shouldRunLiveBot) {
      setInView(false);
      return;
    }
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInView(entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldRunLiveBot]);

  const botShape = config.kind === "bot" ? config.shape : "";
  const botColor = config.kind === "bot" ? config.color : "";
  const botMaterial = config.kind === "bot" ? config.material : "flat";
  const latestStateRef = useRef<{ state: AvatarState; mood: AvatarMood }>({
    state,
    mood,
  });
  latestStateRef.current = { state, mood };

  useEffect(() => {
    mountedRef.current?.destroy();
    mountedRef.current = null;

    if (!shouldRunLiveBot || !inView) {
      return;
    }
    const el = hostRef.current;
    if (!el) return;

    try {
      const def = getBotShapeDefinition(botShape);
      const initial = latestStateRef.current;
      const instance = mountAvatar(el, {
        definition: def,
        color: botColor,
        // WebGL glass/fluffy shaders smudge at small UI sizes (<48px); use crisp animated 2D canvas there
        material: allowShaderMaterial
          ? resolveBotMaterial(botMaterial)
          : undefined,
        state: initial.state,
        mood: initial.mood,
        reducedMotion: false,
        still: false,
        renderer: "canvas",
        label: "",
      });
      mountedRef.current = instance;
      return () => {
        instance.destroy();
        if (mountedRef.current === instance) {
          mountedRef.current = null;
        }
      };
    } catch {
      setCanvasFailed(true);
      return;
    }
  }, [
    shouldRunLiveBot,
    inView,
    botShape,
    botColor,
    botMaterial,
    allowShaderMaterial,
  ]);

  useEffect(() => {
    if (!mountedRef.current || !shouldRunLiveBot || !inView) return;
    try {
      mountedRef.current.update({ state, mood });
    } catch {
      // Ignore update race on unmount
    }
  }, [state, mood, shouldRunLiveBot, inView]);

  if (config.kind === "emoji") {
    return (
      <Avatar
        style={{ width: px, height: px }}
        className={`shrink-0 ${size === "lg" || size === "xl" ? "text-xl" : "text-xs"} ${className}`}
      >
        <AvatarFallback
          style={{ backgroundColor: config.color || fallbackColor }}
          className="text-white"
        >
          {config.emoji || fallbackEmoji}
        </AvatarFallback>
      </Avatar>
    );
  }

  const botPadPx = px <= 24 ? 2 : px <= 38 ? 3 : 4;
  const botSurfaceStyle =
    config.kind === "bot"
      ? {
          width: px,
          height: px,
          padding: botPadPx,
          background:
            botMaterial === "glass" && allowShaderMaterial
              ? `radial-gradient(circle at 30% 25%, color-mix(in srgb, ${botColor} 78%, #1e293b), color-mix(in srgb, ${botColor} 58%, #090d16))`
              : `color-mix(in srgb, ${botColor} 16%, var(--card))`,
          borderColor:
            botMaterial === "glass" && allowShaderMaterial
              ? `color-mix(in srgb, ${botColor} 60%, var(--border))`
              : `color-mix(in srgb, ${botColor} 28%, var(--border))`,
        }
      : { width: px, height: px };

  return (
    <div
      style={botSurfaceStyle}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden ${
        config.kind === "bot"
          ? "rounded-lg border"
          : "rounded-full border border-border/60 bg-muted/30"
      } ${className}`}
    >
      {shouldRunLiveBot && inView ? (
        <div
          ref={hostRef}
          className="size-full [&>canvas]:block [&>canvas]:size-full"
          aria-hidden="true"
        />
      ) : staticUri ? (
        <img
          src={staticUri}
          alt=""
          aria-hidden="true"
          className="pointer-events-none size-full select-none object-contain"
          draggable={false}
        />
      ) : (
        <Avatar style={{ width: px, height: px }} className="text-xs">
          <AvatarFallback
            style={{ backgroundColor: fallbackColor }}
            className="text-white"
          >
            {fallbackEmoji}
          </AvatarFallback>
        </Avatar>
      )}
    </div>
  );
}

function statusDotClass(agent: AgentSummaryDto): string {
  if (agent.paused) return "bg-muted-foreground/40";
  switch (agent.activity) {
    case "working":
      return "bg-emerald-500 animate-pulse";
    case "waiting":
      return "bg-amber-500";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

export function AgentLiveAvatar({
  agent,
  size = "sm",
  live = true,
  showStatusBadge = true,
  trackLiveThread = true,
  className = "",
}: {
  agent: {
    id: string;
    slug?: string;
    name: string;
    avatarConfig?: AvatarConfigDto | null;
    avatarColor: string;
    avatarEmoji: string;
    rootThreadId?: string | null;
    paused?: boolean;
    activity: AgentSummaryDto["activity"];
    pendingApprovals?: number;
    activeWorkers?: number;
  };
  size?: ConciergeAvatarSize;
  live?: boolean;
  showStatusBadge?: boolean;
  trackLiveThread?: boolean;
  className?: string;
}) {
  const liveThread = experimental_useThread(
    trackLiveThread ? (agent.rootThreadId ?? "") : "",
  );
  const liveStatus =
    liveThread.status === "ready" ? liveThread.thread.status : null;

  const isNativeWorking =
    liveStatus === "active" ||
    liveStatus === "starting" ||
    liveStatus === "stopping";
  const isNativeError = liveStatus === "error";

  const { state, mood } = mapAgentRuntimeToBotState({
    paused: agent.paused,
    activity: agent.activity,
    pendingApprovals: agent.pendingApprovals,
    activeWorkers: agent.activeWorkers,
    liveThreadStatus: liveStatus,
  });

  const config = useMemo(
    () =>
      resolveAgentAvatarConfig({
        id: agent.id,
        slug: agent.slug,
        name: agent.name,
        avatarConfig: agent.avatarConfig,
        avatarColor: agent.avatarColor,
      }),
    [agent.id, agent.slug, agent.name, agent.avatarConfig, agent.avatarColor],
  );

  const indicator =
    !agent.paused &&
    agent.rootThreadId &&
    (agent.activity === "waiting" || (agent.pendingApprovals ?? 0) > 0)
      ? "waiting-for-input"
      : !agent.paused && (isNativeError || agent.activity === "error")
        ? "unread-error"
        : !agent.paused &&
            (isNativeWorking ||
              agent.activity === "working" ||
              (agent.activeWorkers ?? 0) > 0)
          ? "runtime"
          : null;

  return (
    <div className={`relative inline-flex shrink-0 ${className}`}>
      <ConciergeAvatar
        config={config}
        size={size}
        live={live && !agent.paused}
        state={state}
        mood={mood}
        fallbackEmoji={agent.avatarEmoji}
        fallbackColor={agent.avatarColor}
      />
      {showStatusBadge ? (
        indicator && agent.rootThreadId ? (
          <span className="absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border">
            <ThreadStatusGlyph indicator={indicator} size="compact" />
          </span>
        ) : (
          <span
            className={`absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-2 ring-background ${statusDotClass(agent as AgentSummaryDto)}`}
          />
        )
      ) : null}
    </div>
  );
}
