import type {
  MentionCategoryId,
  MentionCategoryMeta,
  MentionColorMap,
  MentionColorPair,
  MentionIconId,
  MentionStylePreset,
} from "./types.ts";

export const PLUGIN_ID = "inline-mentions";
export const CONFIG_CHANNEL = "inline-mentions:config";
export const STYLE_ELEMENT_ID = "bb-inline-mentions";
export const LOCAL_STORAGE_KEY = "bb-inline-mentions:config:v1";
export const SKILL_ICONS_STORAGE_KEY = "bb-inline-mentions:skill-icons:v1";
export const SAVE_DEBOUNCE_MS = 400;

export const MENTION_CATEGORY_IDS: readonly MentionCategoryId[] = [
  "skill",
  "thread",
  "project",
  "folder",
  "pdf",
  "file",
  "code",
  "config",
  "image",
  "archive",
  "command",
  "plugin",
  "attachment",
] as const;

export const MENTION_STYLE_OPTIONS: readonly {
  id: MentionStylePreset;
  label: string;
  description: string;
}[] = [
  {
    id: "inline",
    label: "ChatGPT 行内",
    description: "去掉边框和胶囊底，与正文等字号、同基线，悬停才出轻底纹。",
  },
  {
    id: "soft-tint",
    label: "轻量色块",
    description: "无边框，保留 11% 同色系柔底纹与等字号高度，存在感更明显。",
  },
  {
    id: "outline-tint",
    label: "彩色细框",
    description: "保留细圆角胶囊，把灰白外框改为同色系 30% 细描边与配色。",
  },
  {
    id: "native",
    label: "BB 原生",
    description: "保持 BB（或当前皮肤）自带的胶囊样式不覆盖。",
  },
] as const;

export const MENTION_CATEGORIES: readonly MentionCategoryMeta[] = [
  {
    id: "skill",
    label: "Skill 技能",
    hint: "/skill 或 Skill 命令",
    sampleLabel: "Be Delusional",
    sampleIcon: "skill",
    defaultColors: { light: "#0285ff", dark: "#4ea8ff" },
  },
  {
    id: "thread",
    label: "线程引用",
    hint: "@thread:... 对话链接",
    sampleLabel: "Wave 2B: TaskComposer 迁移",
    sampleIcon: "thread",
    defaultColors: { light: "#d97706", dark: "#f59e0b" },
  },
  {
    id: "project",
    label: "项目与分组",
    hint: "@project、@section 引用",
    sampleLabel: "sample-portal",
    sampleIcon: "project",
    defaultColors: { light: "#4f46e5", dark: "#818cf8" },
  },
  {
    id: "folder",
    label: "文件夹目录",
    hint: "工作区文件夹路径",
    sampleLabel: "plugins/inline-mentions",
    sampleIcon: "folder",
    defaultColors: { light: "#b45309", dark: "#fbbf24" },
  },
  {
    id: "pdf",
    label: "PDF 文档",
    hint: ".pdf 路径或附件",
    sampleLabel: "Architecture.pdf",
    sampleIcon: "pdf",
    defaultColors: { light: "#e5484d", dark: "#ff6b6b" },
  },
  {
    id: "file",
    label: "文档与表格",
    hint: "Markdown、Word、Excel、PPT、文本",
    sampleLabel: "Budget.xlsx",
    sampleIcon: "sheet",
    defaultColors: { light: "#2563eb", dark: "#60a5fa" },
  },
  {
    id: "code",
    label: "编程语言源码",
    hint: "TS/JS、Python、Go、Rust、Java、HTML/CSS",
    sampleLabel: "Mentions.tsx",
    sampleIcon: "ts",
    defaultColors: { light: "#0d9488", dark: "#2dd4bf" },
  },
  {
    id: "config",
    label: "配置 / 数据 / 脚本",
    hint: "JSON、YAML、SQL、Shell、Docker、Git",
    sampleLabel: "schema.sql",
    sampleIcon: "sql",
    defaultColors: { light: "#0891b2", dark: "#22d3ee" },
  },
  {
    id: "image",
    label: "图片与音视频",
    hint: "PNG/JPG、SVG、MP4/MOV、MP3/WAV",
    sampleLabel: "demo.mp4",
    sampleIcon: "video",
    defaultColors: { light: "#7c3aed", dark: "#a78bfa" },
  },
  {
    id: "archive",
    label: "压缩包与证书",
    hint: "ZIP/TAR/DMG、Lockfile、PEM/KEY",
    sampleLabel: "bundle.zip",
    sampleIcon: "archive",
    defaultColors: { light: "#ea580c", dark: "#fb923c" },
  },
  {
    id: "command",
    label: "斜杠命令",
    hint: "/plan、/goal 等命令",
    sampleLabel: "plan",
    sampleIcon: "command-plan",
    defaultColors: { light: "#6366f1", dark: "#a5b4fc" },
  },
  {
    id: "plugin",
    label: "插件提及",
    hint: "插件注册的 @ / # 提及",
    sampleLabel: "Agent Role",
    sampleIcon: "plugin",
    defaultColors: { light: "#db2777", dark: "#f472b6" },
  },
  {
    id: "attachment",
    label: "其他附件",
    hint: "未归类通用附件",
    sampleLabel: "attachment.bin",
    sampleIcon: "attachment",
    defaultColors: { light: "#64748b", dark: "#94a3b8" },
  },
] as const;

export const DEFAULT_MENTION_COLORS: MentionColorMap = Object.fromEntries(
  MENTION_CATEGORIES.map((meta) => [
    meta.id,
    { light: meta.defaultColors.light, dark: meta.defaultColors.dark },
  ]),
) as MentionColorMap;

/**
 * Curated per-icon colors applied automatically in `semantic` mode when the
 * parent category retains its default palette, so each language/format badge
 * harmonizes with its adjacent label.
 */
export const ICON_SUBTYPE_COLORS: Readonly<
  Partial<
    Record<
      MentionIconId,
      { category: MentionCategoryId; colors: MentionColorPair }
    >
  >
> = {
  section: { category: "project", colors: { light: "#7c3aed", dark: "#a78bfa" } },
  word: { category: "file", colors: { light: "#2563eb", dark: "#60a5fa" } },
  sheet: { category: "file", colors: { light: "#16a34a", dark: "#4ade80" } },
  slide: { category: "file", colors: { light: "#ea580c", dark: "#fb923c" } },
  markdown: { category: "file", colors: { light: "#0284c7", dark: "#38bdf8" } },
  ts: { category: "code", colors: { light: "#2563eb", dark: "#60a5fa" } },
  js: { category: "code", colors: { light: "#ca8a04", dark: "#facc15" } },
  python: { category: "code", colors: { light: "#2563eb", dark: "#60a5fa" } },
  rust: { category: "code", colors: { light: "#c2410c", dark: "#fb923c" } },
  go: { category: "code", colors: { light: "#0891b2", dark: "#22d3ee" } },
  java: { category: "code", colors: { light: "#dc2626", dark: "#f87171" } },
  swift: { category: "code", colors: { light: "#ea580c", dark: "#fb7185" } },
  "c-cpp": { category: "code", colors: { light: "#4f46e5", dark: "#818cf8" } },
  html: { category: "code", colors: { light: "#e11d48", dark: "#fb7185" } },
  css: { category: "code", colors: { light: "#0284c7", dark: "#38bdf8" } },
  json: { category: "config", colors: { light: "#b45309", dark: "#fbbf24" } },
  yaml: { category: "config", colors: { light: "#7c3aed", dark: "#a78bfa" } },
  sql: { category: "config", colors: { light: "#0891b2", dark: "#22d3ee" } },
  shell: { category: "config", colors: { light: "#059669", dark: "#34d399" } },
  docker: { category: "config", colors: { light: "#0284c7", dark: "#38bdf8" } },
  git: { category: "config", colors: { light: "#dc2626", dark: "#f87171" } },
  svg: { category: "image", colors: { light: "#db2777", dark: "#f472b6" } },
  video: { category: "image", colors: { light: "#9333ea", dark: "#c084fc" } },
  audio: { category: "image", colors: { light: "#ec4899", dark: "#f472b6" } },
  font: { category: "image", colors: { light: "#6366f1", dark: "#a5b4fc" } },
  lock: { category: "archive", colors: { light: "#64748b", dark: "#94a3b8" } },
};
