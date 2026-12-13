export type MentionStylePreset =
  | "inline"
  | "soft-tint"
  | "outline-tint"
  | "native";

export type MentionColorMode = "semantic" | "accent";

export type MentionCategoryId =
  | "skill"
  | "thread"
  | "project"
  | "folder"
  | "pdf"
  | "file"
  | "code"
  | "config"
  | "image"
  | "archive"
  | "command"
  | "plugin"
  | "attachment";

export type MentionIconId =
  | "skill"
  | "thread"
  | "project"
  | "section"
  | "folder"
  | "pdf"
  | "word"
  | "sheet"
  | "slide"
  | "markdown"
  | "text"
  | "ts"
  | "js"
  | "python"
  | "rust"
  | "go"
  | "java"
  | "swift"
  | "c-cpp"
  | "html"
  | "css"
  | "code"
  | "json"
  | "yaml"
  | "sql"
  | "shell"
  | "docker"
  | "git"
  | "lock"
  | "font"
  | "image"
  | "svg"
  | "video"
  | "audio"
  | "archive"
  | "command"
  | "command-plan"
  | "command-goal"
  | "plugin"
  | "attachment";

export type MentionSurface = "timeline" | "composer" | "title" | "compact";

export interface MentionColorPair {
  light: string;
  dark: string;
}

export type MentionColorMap = Record<MentionCategoryId, MentionColorPair>;

export interface InlineMentionsConfig {
  version: 1;
  enabled: boolean;
  timelineStyle: MentionStylePreset;
  composerStyle: MentionStylePreset;
  coloredIcons: boolean;
  wrapTimelineLongMentions: boolean;
  colorMode: MentionColorMode;
  colors: MentionColorMap;
  updatedAt: number;
}

export type SaveInlineMentionsConfigInput = Omit<
  InlineMentionsConfig,
  "version" | "updatedAt"
>;

export interface MentionCategoryMeta {
  id: MentionCategoryId;
  label: string;
  hint: string;
  sampleLabel: string;
  sampleIcon: MentionIconId;
  defaultColors: MentionColorPair;
}
