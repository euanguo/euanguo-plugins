import { Avatar as DicebearAvatar, Style as DicebearStyle } from "@dicebear/core/lite";
import loreleiJson from "@dicebear/styles/lorelei.json" with { type: "json" };
import notionistsJson from "@dicebear/styles/notionists.json" with { type: "json" };
import openPeepsJson from "@dicebear/styles/open-peeps.json" with { type: "json" };
import {
  type AvatarDefinition,
  type AvatarMood,
  type AvatarState,
  getExample,
  renderAvatarSvg,
  validateAvatar,
} from "open-bot-avatar";
import {
  type AgentActivity,
  type AvatarBotMaterial,
  type AvatarConfigDto,
  type AvatarDicebearStyle,
  avatarConfigSchema,
} from "../schemas/concierge.ts";

export interface BotShapeDescriptor {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly definition: AvatarDefinition;
}

export interface PaletteSwatch {
  readonly hex: string;
  readonly nameZh: string;
  readonly nameEn: string;
}

export const AVATAR_PALETTE: readonly PaletteSwatch[] = [
  { hex: "#3b82f6", nameZh: "晴空蓝", nameEn: "Azure" },
  { hex: "#10b981", nameZh: "松石绿", nameEn: "Emerald" },
  { hex: "#f59e0b", nameZh: "琥珀金", nameEn: "Amber" },
  { hex: "#6366f1", nameZh: "星夜紫", nameEn: "Indigo" },
  { hex: "#ec4899", nameZh: "珊瑚粉", nameEn: "Rose" },
  { hex: "#14b8a6", nameZh: "海雾青", nameEn: "Teal" },
  { hex: "#f97316", nameZh: "暖橘", nameEn: "Tangerine" },
  { hex: "#94a3b8", nameZh: "石板银", nameEn: "Slate" },
];

export const DICEBEAR_BG_PALETTE: readonly string[] = [
  "#dbeafe",
  "#d1fae5",
  "#fef3c7",
  "#e0e7ff",
  "#fce7f3",
  "#f1f5f9",
];

/**
 * 10 curated MIT silhouettes from DominikScholz/open-bot-avatar/gallery/.
 */
const VENDORED_BOT_SHAPES: readonly BotShapeDescriptor[] = [
  {
    id: "star",
    labelZh: "星标",
    labelEn: "Star",
    definition: {
      version: 1,
      id: "star",
      name: "Star",
      body: {
        path: "M53.7 17.95L62 31.2Q64.1 34.6 68 35.6L83.1 39.3Q89.9 41 85.4 46.4L75.4 58.3Q72.8 61.4 73.1 65.4L74.2 81Q74.7 88 68.2 85.4L53.7 79.5Q50 78 46.3 79.5L31.8 85.4Q25.3 88 25.8 81L26.9 65.4Q27.2 61.4 24.6 58.3L14.6 46.4Q10.1 41 16.9 39.3L32 35.6Q35.9 34.6 38 31.2L46.3 17.95Q50 12 53.7 17.95Z",
      },
      eyes: { x: 50, y: 52, spacing: 16, scale: 1.1 },
    },
  },
  {
    id: "cat",
    labelZh: "猫咪",
    labelEn: "Cat",
    definition: {
      version: 1,
      id: "cat",
      name: "Cat",
      body: {
        path: "M50 23C68 23 82 30 82 45C82 58 68 65 50 65C32 65 18 58 18 45C18 30 32 23 50 23ZM24 42C21 32 20 22 22 15C23 11 26 10 29 12C34 16 39 21 44 28L36 42ZM64 42L56 28C61 21 66 16 71 12C74 10 77 11 78 15C80 22 79 32 76 42ZM38 56L62 56C70 56 74 66 74 76C74 83 70 86 63 86L37 86C30 86 26 83 26 76C26 66 30 56 38 56ZM70 72C77 74 81 70 80 64C79 60 81 57 84 58C87 59 88.5 63 88 68C87 77 80 83 70 81Z",
      },
      eyes: { x: 50, y: 43, spacing: 17, scale: 1.1 },
    },
  },
  {
    id: "magnifier",
    labelZh: "探索镜",
    labelEn: "Magnifier",
    definition: {
      version: 1,
      id: "magnifier",
      name: "Magnifier",
      body: {
        path: "M41 12A29 29 0 0 1 64.44 58.08L68.50 62.13A8 8 0 0 1 75.65 64.33L87.67 76.36A8 8 0 0 1 76.36 87.67L64.33 75.65A8 8 0 0 1 62.13 68.50L58.08 64.44A29 29 0 1 1 41 12Z",
      },
      eyes: { x: 41, y: 40, spacing: 17, scale: 1.15 },
    },
  },
  {
    id: "rocket",
    labelZh: "火箭",
    labelEn: "Rocket",
    definition: {
      version: 1,
      id: "rocket",
      name: "Rocket",
      body: {
        path: "M46 10C48 8.5 52 8.5 54 10C64 17 71 29 71 44V69C71 74 68 77 63 77H37C32 77 29 74 29 69V44C29 29 36 17 46 10ZM65 50L70.5 52C79 57 87 68 87 81C87 85.5 84 88 80.5 86.5L65 76ZM35 76L19.5 86.5C16 88 13 85.5 13 81C13 68 21 57 29.5 52L35 50ZM41 74H59C60 82 56 88 50 91C44 88 40 82 41 74Z",
      },
      eyes: { x: 50, y: 46, spacing: 15, scale: 1.05 },
    },
  },
  {
    id: "brain",
    labelZh: "智囊",
    labelEn: "Brain",
    definition: {
      version: 1,
      id: "brain",
      name: "Brain",
      body: {
        path: "M14 50C10 42 14 32 22 30C24 21 34 17 41 21C46 15 56 15 61 20C68 16 78 20 79 28C87 30 91 39 88 47C92 54 89 64 81 66C80 71 76 74 71 73C67 75 64 74 62 72C61 74 61 76 61.5 78C62 81 59 82.5 57 81.5C55.5 80.5 55 78 54 76C53 74 50 72.5 47 72.5C42 74 38 72 36 70C30 73 20 71 18 64C12 62 10 56 14 50Z",
      },
      eyes: { x: 50, y: 45, spacing: 17, scale: 1.15 },
    },
  },
  {
    id: "shield",
    labelZh: "盾卫",
    labelEn: "Shield",
    definition: {
      version: 1,
      id: "shield",
      name: "Shield",
      body: {
        path: "M50 14C60 18 72 18 82 16Q86 16 86 20L86 46C86 64 72 78 54 86.5Q50 88.5 46 86.5C28 78 14 64 14 46L14 20Q14 16 18 16C28 18 40 18 50 14Z",
      },
      eyes: { x: 50, y: 42, spacing: 17, scale: 1.15 },
    },
  },
  {
    id: "book",
    labelZh: "书卷",
    labelEn: "Book",
    definition: {
      version: 1,
      id: "book",
      name: "Book",
      body: {
        path: "M12 32C12 29 14 27 17 26C30 21.5 42 23 50 31C58 23 70 21.5 83 26C86 27 88 29 88 32V64H89C90.7 64 92 65.3 92 67V75C92 77 90.5 78 88.5 77.5C76 75 60 76 50 84C40 76 24 75 11.5 77.5C9.5 78 8 77 8 75V67C8 65.3 9.3 64 11 64H12Z",
      },
      eyes: { x: 50, y: 51, spacing: 18, scale: 1.1 },
    },
  },
  {
    id: "ghost",
    labelZh: "小幽灵",
    labelEn: "Ghost",
    definition: {
      version: 1,
      id: "ghost",
      name: "Ghost",
      body: {
        path: "M24 50C24 28 35 12 50 12C65 12 76 28 76 50L77 80C77 85 73 88 68 88C63 88 61 84 59 81C57 84 54 88 50 88C46 88 43 84 41 81C39 84 37 88 32 88C27 88 23 85 23 80Z",
      },
      eyes: { x: 50, y: 42, spacing: 16, scale: 1.15 },
    },
  },
  {
    id: "bunny",
    labelZh: "垂耳兔",
    labelEn: "Bunny",
    definition: {
      version: 1,
      id: "bunny",
      name: "Bunny",
      body: {
        path: "M50 40C68 40 80 50 80 64C80 78 68 86 50 86C32 86 20 78 20 64C20 50 32 40 50 40ZM30 46C26 36 24 24 26 16C28 10 34 10 37 15C40 22 42 34 42 44ZM58 44C58 34 61 22 66 15C69 10 76 11 76 17C76 25 74 36 70 46Z",
      },
      eyes: { x: 50, y: 62, spacing: 17, scale: 1.15 },
    },
  },
  {
    id: "cloud",
    labelZh: "云朵",
    labelEn: "Cloud",
    definition: {
      version: 1,
      id: "cloud",
      name: "Cloud",
      body: {
        path: "M24 76C14 76 9 69 9 61C9 52 15 46 23 45.5C25 33 36 24 49 24C61 24 70 31 73 41C83 41 91 49 91 59C91 69 83 76 74 76Z",
      },
      eyes: { x: 50, y: 54, spacing: 17, scale: 1.15 },
    },
  },
];

const BUILTIN_BOT_LABELS: ReadonlyArray<{
  id: string;
  labelZh: string;
  labelEn: string;
}> = [
  { id: "sprout", labelZh: "新芽", labelEn: "Sprout" },
  { id: "lightbulb", labelZh: "灵感灯", labelEn: "Lightbulb" },
  { id: "chat", labelZh: "气泡", labelEn: "Chat" },
  { id: "mug", labelZh: "咖啡杯", labelEn: "Mug" },
  { id: "controller", labelZh: "手柄", labelEn: "Controller" },
  { id: "barbell", labelZh: "哑铃", labelEn: "Barbell" },
  { id: "watering-can", labelZh: "水壶", labelEn: "Watering Can" },
];

export const BOT_SHAPES: readonly BotShapeDescriptor[] = (() => {
  const list: BotShapeDescriptor[] = [];
  for (const item of VENDORED_BOT_SHAPES) {
    list.push(item);
  }
  for (const meta of BUILTIN_BOT_LABELS) {
    const def = getExample(meta.id);
    if (def) {
      list.push({
        id: meta.id,
        labelZh: meta.labelZh,
        labelEn: meta.labelEn,
        definition: def,
      });
    }
  }
  return list;
})();

const BOT_SHAPE_MAP = new Map<string, BotShapeDescriptor>(
  BOT_SHAPES.map((s) => [s.id, s]),
);

const TEMPLATE_DEFAULT_BOT: Record<
  string,
  { shape: string; color: string; material: AvatarBotMaterial }
> = {
  "chief-concierge": { shape: "star", color: "#3b82f6", material: "flat" },
  "deep-researcher": {
    shape: "magnifier",
    color: "#10b981",
    material: "flat",
  },
  "life-steward": { shape: "cat", color: "#f59e0b", material: "flat" },
  "tech-advisor": { shape: "rocket", color: "#6366f1", material: "flat" },
};

export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function getBotShapeDefinition(shapeId: string): AvatarDefinition {
  const found = BOT_SHAPE_MAP.get(shapeId);
  if (found) return found.definition;
  return BOT_SHAPES[0].definition;
}

export function normalizeHexColor(
  value: string | null | undefined,
  fallback = "#3b82f6",
): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return fallback;
}

export function parseStoredAvatarConfig(
  rawJson: string | null | undefined,
): AvatarConfigDto | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    const res = avatarConfigSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export function validateAvatarConfig(config: AvatarConfigDto): AvatarConfigDto {
  const parsed = avatarConfigSchema.parse(config);
  if (parsed.kind === "upload") {
    if (!/^data:image\/(png|jpeg|webp);base64,/i.test(parsed.dataUrl)) {
      throw new Error("Upload avatar must be PNG, JPEG, or WebP base64 image");
    }
  }
  if (parsed.kind === "bot") {
    const def = getBotShapeDefinition(parsed.shape);
    const check = validateAvatar(def);
    if (!check.ok) {
      throw new Error(`Invalid bot silhouette: ${check.errors.join(", ")}`);
    }
  }
  return parsed;
}

export function defaultBotAvatarForTemplate(templateId?: string): AvatarConfigDto {
  const preset = templateId ? TEMPLATE_DEFAULT_BOT[templateId] : undefined;
  if (preset) {
    return { kind: "bot", ...preset };
  }
  return { kind: "bot", shape: "star", color: "#3b82f6", material: "flat" };
}

export function resolveAgentAvatarConfig(agent: {
  id: string;
  slug?: string;
  name?: string;
  avatarConfig?: AvatarConfigDto | null;
  avatarColor?: string;
}): AvatarConfigDto {
  if (agent.avatarConfig) {
    if (
      agent.avatarConfig.kind === "bot" &&
      (agent.avatarConfig.color.toLowerCase() === "#4f6d7a" ||
        agent.avatarConfig.color.toLowerCase() === "#64748b")
    ) {
      return { ...agent.avatarConfig, color: "#94a3b8" };
    }
    return agent.avatarConfig;
  }
  const key = agent.id || agent.slug || agent.name || "concierge";
  const h = fnv1a32(key);
  const shape = BOT_SHAPES[h % BOT_SHAPES.length]?.id ?? "star";
  const rawColor = normalizeHexColor(
    agent.avatarColor,
    AVATAR_PALETTE[(h >>> 4) % AVATAR_PALETTE.length]?.hex ?? "#3b82f6",
  );
  const color =
    rawColor === "#4f6d7a" || rawColor === "#64748b" ? "#94a3b8" : rawColor;
  return { kind: "bot", shape, color, material: "flat" };
}

export function mapAgentRuntimeToBotState(input: {
  paused?: boolean;
  activity?: AgentActivity;
  pendingApprovals?: number;
  activeWorkers?: number;
  liveThreadStatus?: string | null;
}): { state: AvatarState; mood: AvatarMood } {
  if (input.paused || input.activity === "paused") {
    return { state: "idle", mood: "neutral" };
  }
  if ((input.pendingApprovals ?? 0) > 0 || input.activity === "waiting") {
    return { state: "waiting", mood: "neutral" };
  }
  if (input.activity === "error" || input.liveThreadStatus === "error") {
    return { state: "blocked", mood: "neutral" };
  }
  if (
    input.liveThreadStatus === "active" ||
    input.liveThreadStatus === "starting"
  ) {
    return { state: "thinking", mood: "neutral" };
  }
  if ((input.activeWorkers ?? 0) > 0 || input.activity === "working") {
    return { state: "working", mood: "happy" };
  }
  return { state: "idle", mood: "happy" };
}

export function buildRandomAvatarConfig(
  kind: "bot" | "dicebear" = "bot",
  seedHint?: string,
): AvatarConfigDto {
  const seedBase =
    seedHint ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const h = fnv1a32(seedBase);
  if (kind === "dicebear") {
    const styles: readonly AvatarDicebearStyle[] = [
      "notionists",
      "lorelei",
      "open-peeps",
    ];
    return {
      kind: "dicebear",
      style: styles[h % styles.length] ?? "notionists",
      seed: `concierge-${seedBase}`,
      bg: DICEBEAR_BG_PALETTE[(h >>> 5) % DICEBEAR_BG_PALETTE.length] ?? "#dbeafe",
    };
  }
  const shape = BOT_SHAPES[h % BOT_SHAPES.length]?.id ?? "star";
  const color = AVATAR_PALETTE[(h >>> 6) % AVATAR_PALETTE.length]?.hex ?? "#3b82f6";
  return { kind: "bot", shape, color, material: "flat" };
}

type DicebearParsedStyle = DicebearStyle<unknown>;
const DICEBEAR_STYLE_CACHE = new Map<AvatarDicebearStyle, DicebearParsedStyle>();

function getDicebearStyle(style: AvatarDicebearStyle): DicebearParsedStyle {
  const cached = DICEBEAR_STYLE_CACHE.get(style);
  if (cached) return cached;
  let raw: unknown;
  switch (style) {
    case "notionists":
      raw = notionistsJson;
      break;
    case "lorelei":
      raw = loreleiJson;
      break;
    case "open-peeps":
      raw = openPeepsJson;
      break;
  }
  const compiled = new DicebearStyle(raw);
  DICEBEAR_STYLE_CACHE.set(style, compiled);
  return compiled;
}

const AVATAR_URI_CACHE = new Map<string, string>();
const AVATAR_URI_CACHE_MAX = 180;

function cacheUri(key: string, value: string): string {
  if (AVATAR_URI_CACHE.size >= AVATAR_URI_CACHE_MAX) {
    const firstKey = AVATAR_URI_CACHE.keys().next().value;
    if (firstKey) AVATAR_URI_CACHE.delete(firstKey);
  }
  AVATAR_URI_CACHE.set(key, value);
  return value;
}

export function renderAvatarSvgString(
  config: AvatarConfigDto,
  options?: { state?: AvatarState; mood?: AvatarMood; size?: number },
): string | null {
  if (config.kind === "bot") {
    const def = getBotShapeDefinition(config.shape);
    return renderAvatarSvg(def, {
      color: config.color,
      state: options?.state ?? "idle",
      mood: options?.mood ?? "neutral",
      size: options?.size,
      reducedMotion: true,
    });
  }
  if (config.kind === "dicebear") {
    const styleObj = getDicebearStyle(config.style);
    const bg = config.bg ? [config.bg] : undefined;
    return new DicebearAvatar(styleObj, {
      seed: config.seed,
      ...(bg ? { backgroundColor: bg } : {}),
    }).toString();
  }
  return null;
}

export function renderAvatarDataUri(
  config: AvatarConfigDto,
  options?: { state?: AvatarState; mood?: AvatarMood },
): string | null {
  if (config.kind === "upload") {
    if (!/^data:image\/(png|jpeg|webp);base64,/i.test(config.dataUrl)) {
      return null;
    }
    return config.dataUrl;
  }
  if (config.kind === "emoji") {
    return null;
  }

  const key =
    config.kind === "bot"
      ? `bot:${config.shape}:${config.color}:${options?.state ?? "idle"}:${options?.mood ?? "neutral"}`
      : `db:${config.style}:${config.seed}:${config.bg ?? "none"}`;

  const existing = AVATAR_URI_CACHE.get(key);
  if (existing) return existing;

  const svg = renderAvatarSvgString(config, options);
  if (!svg) return null;
  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return cacheUri(key, uri);
}

export const DICEBEAR_STYLES_META: ReadonlyArray<{
  id: AvatarDicebearStyle;
  labelZh: string;
  labelEn: string;
  sampleSeeds: readonly string[];
}> = [
  {
    id: "notionists",
    labelZh: "极简线稿",
    labelEn: "Notionists",
    sampleSeeds: ["concierge-lead", "maya-lin", "alex-chen", "nora-wu", "leo-park", "iris-zhou"],
  },
  {
    id: "lorelei",
    labelZh: "清新人物",
    labelEn: "Lorelei",
    sampleSeeds: ["aria-steward", "sora-brief", "claire-ops", "hana-notes", "june-plan", "kai-dev"],
  },
  {
    id: "open-peeps",
    labelZh: "手绘插画",
    labelEn: "Open Peeps",
    sampleSeeds: ["max-analyst", "robin-sec", "sam-coach", "elle-writer", "ben-scout", "zoe-chief"],
  },
];
