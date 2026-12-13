import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Separator } from "@bb-ui/separator";
import { SETTINGS_CARD_CLASS, SettingsWithControl } from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { cn } from "../bb-ui/lib/utils.ts";
import {
  cloneDefaultColors,
  createDefaultConfig,
  normalizeHex,
  toSaveInput,
} from "../lib/config.ts";
import {
  CONFIG_CHANNEL,
  MENTION_CATEGORIES,
  MENTION_STYLE_OPTIONS,
  SAVE_DEBOUNCE_MS,
} from "../lib/constants.ts";
import {
  applyConfigToDom,
  readCachedConfig,
  writeCachedConfig,
} from "../lib/runtime-dom.ts";
import type {
  InlineMentionsConfig,
  MentionCategoryId,
  MentionColorMode,
  MentionIconId,
  MentionStylePreset,
} from "../lib/types.ts";
import type { inlineMentionsRpcContract } from "../server/contract.ts";

type SaveStatus = "loading" | "idle" | "saving" | "saved" | "error";
type ThemeVariant = "light" | "dark";

const ICON_SHOWCASE_ITEMS: ReadonlyArray<{
  kind: MentionCategoryId;
  icon: MentionIconId;
  label: string;
}> = [
  { kind: "skill", icon: "skill", label: "Skill" },
  { kind: "thread", icon: "thread", label: "@thread" },
  { kind: "project", icon: "project", label: "@project" },
  { kind: "project", icon: "section", label: "@section" },
  { kind: "folder", icon: "folder", label: "folder/" },
  { kind: "command", icon: "command-plan", label: "/plan" },
  { kind: "command", icon: "command-goal", label: "/goal" },
  { kind: "command", icon: "command", label: "/cmd" },
  { kind: "plugin", icon: "plugin", label: "plugin" },
  { kind: "pdf", icon: "pdf", label: "spec.pdf" },
  { kind: "file", icon: "word", label: "brief.docx" },
  { kind: "file", icon: "sheet", label: "data.xlsx" },
  { kind: "file", icon: "slide", label: "deck.pptx" },
  { kind: "file", icon: "markdown", label: "README.md" },
  { kind: "file", icon: "text", label: "notes.txt" },
  { kind: "code", icon: "ts", label: "app.tsx" },
  { kind: "code", icon: "js", label: "index.js" },
  { kind: "code", icon: "python", label: "train.py" },
  { kind: "code", icon: "rust", label: "main.rs" },
  { kind: "code", icon: "go", label: "server.go" },
  { kind: "code", icon: "java", label: "App.java" },
  { kind: "code", icon: "swift", label: "View.swift" },
  { kind: "code", icon: "c-cpp", label: "core.cpp" },
  { kind: "code", icon: "html", label: "App.vue" },
  { kind: "code", icon: "css", label: "theme.css" },
  { kind: "code", icon: "code", label: "app.rb" },
  { kind: "config", icon: "json", label: "package.json" },
  { kind: "config", icon: "yaml", label: "config.yaml" },
  { kind: "config", icon: "sql", label: "schema.sql" },
  { kind: "config", icon: "shell", label: "build.sh" },
  { kind: "config", icon: "docker", label: "Dockerfile" },
  { kind: "config", icon: "git", label: ".gitignore" },
  { kind: "image", icon: "svg", label: "icon.svg" },
  { kind: "image", icon: "image", label: "shot.png" },
  { kind: "image", icon: "video", label: "demo.mp4" },
  { kind: "image", icon: "audio", label: "voice.mp3" },
  { kind: "image", icon: "font", label: "Sans.woff2" },
  { kind: "archive", icon: "archive", label: "dist.zip" },
  { kind: "archive", icon: "lock", label: "pnpm-lock" },
  { kind: "attachment", icon: "attachment", label: "patch.bin" },
];

function detectDocumentVariant(): ThemeVariant {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

const SAMPLE_PLUGIN_SKILL_MASK_URL =
  'url("data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="20 20 96 96" fill="none"><path transform="translate(12 10)" d="M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z" fill="black"/></svg>',
  ) +
  '")';

function PreviewPill({
  kind,
  icon,
  surface,
  label,
  interactive = true,
  selected = false,
  fallbackIcon = "Zap",
  customMaskUrl,
}: {
  kind: MentionCategoryId;
  icon?: MentionIconId;
  surface: "timeline" | "composer" | "swatch";
  label: string;
  interactive?: boolean;
  selected?: boolean;
  fallbackIcon?: string;
  customMaskUrl?: string;
}) {
  const pillStyle = customMaskUrl
    ? ({ ["--im-custom-icon"]: customMaskUrl } as CSSProperties)
    : undefined;
  return (
    <span
      className={cn(
        "prompt-mention-pill inline-flex max-w-full items-baseline gap-0.5 rounded-full border py-0.5 pl-1 pr-1.5 text-xs leading-4 align-baseline bg-surface-raised/50 font-normal",
        interactive ? "cursor-pointer" : "cursor-default",
        selected && "prompt-mention-pill--selected",
      )}
      style={pillStyle}
      data-prompt-mention="true"
      data-im-kind={kind}
      data-im-icon={icon ?? kind}
      data-im-surface={surface}
      data-im-interactive={interactive ? "true" : undefined}
      data-im-custom-skill-icon={customMaskUrl ? "true" : undefined}
    >
      <Icon
        name={fallbackIcon}
        className="size-3.5 shrink-0 self-center text-muted-foreground"
        aria-hidden
      />
      <span className="truncate">{label}</span>
    </span>
  );
}

function PreviewMenuRow({
  kind,
  icon,
  label,
  hint,
  fallbackIcon,
  preservePluginIcon = false,
}: {
  kind: MentionCategoryId;
  icon?: MentionIconId;
  label: string;
  hint?: string;
  fallbackIcon: string;
  preservePluginIcon?: boolean;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      data-im-menu-kind={kind}
      data-im-menu-icon={icon ?? kind}
      data-im-menu-preserve-icon={preservePluginIcon ? "true" : undefined}
      className="pointer-events-none w-full rounded px-2 py-1 text-left text-xs"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {preservePluginIcon ? (
          <span
            aria-hidden="true"
            data-icon-root=""
            className="inline-block size-3.5 shrink-0 text-muted-foreground"
            style={{
              backgroundColor: "currentColor",
              WebkitMaskImage: SAMPLE_PLUGIN_SKILL_MASK_URL,
              maskImage: SAMPLE_PLUGIN_SKILL_MASK_URL,
              WebkitMaskRepeat: "no-repeat",
              maskRepeat: "no-repeat",
              WebkitMaskPosition: "center",
              maskPosition: "center",
              WebkitMaskSize: "contain",
              maskSize: "contain",
            }}
          />
        ) : (
          <Icon
            name={fallbackIcon}
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        )}
        <span className="truncate">{label}</span>
        {hint ? (
          <span className="ml-auto truncate text-[11px] opacity-55">{hint}</span>
        ) : null}
      </div>
    </button>
  );
}

function StylePresetGrid({
  value,
  disabled,
  onChange,
}: {
  value: MentionStylePreset;
  disabled?: boolean;
  onChange: (next: MentionStylePreset) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {MENTION_STYLE_OPTIONS.map((option) => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => onChange(option.id)}
            className={cn(
              "flex flex-col items-start gap-1 rounded-md border px-3 py-2 text-left transition-colors",
              active
                ? "border-primary bg-primary/8 text-foreground"
                : "border-border bg-background/50 text-foreground hover:bg-state-hover",
              disabled && "pointer-events-none opacity-50",
            )}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="text-xs font-medium">{option.label}</span>
              {active ? (
                <Icon name="Check" className="size-3.5 text-primary" />
              ) : null}
            </div>
            <span className="text-2xs leading-snug text-subtle-foreground">
              {option.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ColorSwatchRow({
  categoryId,
  sampleIcon,
  label,
  hint,
  sampleLabel,
  hex,
  disabled,
  onChange,
}: {
  categoryId: MentionCategoryId;
  sampleIcon: MentionIconId;
  label: string;
  hint: string;
  sampleLabel: string;
  hex: string;
  disabled?: boolean;
  onChange: (nextHex: string) => void;
}) {
  const [draft, setDraft] = useState(hex);
  useEffect(() => {
    setDraft(hex);
  }, [hex]);

  const handleText = (next: string) => {
    setDraft(next);
    const trimmed = next.trim();
    if (/^#[0-9a-fA-F]{6}$/u.test(trimmed)) {
      onChange(trimmed.toLowerCase());
    }
  };

  const handleBlur = () => {
    const normalized = normalizeHex(draft, hex);
    setDraft(normalized);
    if (normalized !== hex) onChange(normalized);
  };

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border/80 bg-background/40 px-2.5 py-2">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-medium text-foreground">{label}</span>
          <span className="truncate text-2xs text-subtle-foreground">
            {hint}
          </span>
        </div>
        <div className="truncate text-xs leading-5" data-im-preview-surface="swatch">
          <PreviewPill
            kind={categoryId}
            icon={sampleIcon}
            surface="swatch"
            label={sampleLabel}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <label className="relative flex size-7 cursor-pointer items-center justify-center rounded border border-border bg-background">
          <span
            className="size-4 rounded-sm border border-black/10 dark:border-white/15"
            style={{ backgroundColor: hex }}
          />
          <input
            type="color"
            value={hex}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value.toLowerCase())}
            aria-label={`${label} 颜色选择器`}
            className="sr-only"
          />
        </label>
        <Input
          value={draft}
          disabled={disabled}
          onChange={(event) => handleText(event.target.value)}
          onBlur={handleBlur}
          spellCheck={false}
          aria-label={`${label} Hex 色值`}
          className="h-7 w-20 px-1.5 font-mono text-2xs"
        />
      </div>
    </div>
  );
}

export function InlineMentionsSettings() {
  const rpc = useRpc<typeof inlineMentionsRpcContract>();
  const [config, setConfig] = useState<InlineMentionsConfig>(() =>
    readCachedConfig(),
  );
  const [status, setStatus] = useState<SaveStatus>("loading");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewVariant, setPreviewVariant] = useState<ThemeVariant>(() =>
    detectDocumentVariant(),
  );

  const latestRef = useRef<InlineMentionsConfig>(config);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const adopt = useCallback(
    (next: InlineMentionsConfig, options?: { dirty?: boolean }) => {
      latestRef.current = next;
      dirtyRef.current = options?.dirty ?? false;
      setConfig(next);
      writeCachedConfig(next);
      applyConfigToDom(next);
    },
    [],
  );

  const flush = useCallback(async () => {
    const next = latestRef.current;
    setStatus("saving");
    try {
      const saved = await rpc.call("saveConfig", toSaveInput(next));
      if (latestRef.current !== next) return;
      adopt(saved);
      setSaveError(null);
      setStatus("saved");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      setStatus("error");
    }
  }, [adopt, rpc]);

  const scheduleSave = useCallback(
    (immediate = false) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (immediate) {
        timerRef.current = null;
        void flush();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void flush();
      }, SAVE_DEBOUNCE_MS);
    },
    [flush],
  );

  const commit = useCallback(
    (next: InlineMentionsConfig, options?: { immediate?: boolean }) => {
      adopt(next, { dirty: true });
      setSaveError(null);
      setStatus("saving");
      scheduleSave(options?.immediate ?? false);
    },
    [adopt, scheduleSave],
  );

  const refreshFromServer = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((next) => {
        adopt(next);
        setStatus("idle");
      })
      .catch((error) => {
        setSaveError(error instanceof Error ? error.message : String(error));
        setStatus("error");
      });
  }, [adopt, rpc]);

  useEffect(() => {
    refreshFromServer();
  }, [refreshFromServer]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (dirtyRef.current) void flush();
    };
  }, [flush]);

  useRealtime(CONFIG_CHANNEL, () => {
    if (dirtyRef.current) return;
    refreshFromServer();
  });

  const updatePatch = useCallback(
    (
      patch: Partial<
        Pick<
          InlineMentionsConfig,
          | "enabled"
          | "timelineStyle"
          | "composerStyle"
          | "coloredIcons"
          | "wrapTimelineLongMentions"
          | "colorMode"
        >
      >,
      immediate = true,
    ) => {
      const current = latestRef.current;
      commit({ ...current, ...patch, updatedAt: Date.now() }, { immediate });
    },
    [commit],
  );

  const updateCategoryColor = useCallback(
    (categoryId: MentionCategoryId, variant: ThemeVariant, hex: string) => {
      const current = latestRef.current;
      commit(
        {
          ...current,
          colors: {
            ...current.colors,
            [categoryId]: {
              ...current.colors[categoryId],
              [variant]: hex,
            },
          },
          updatedAt: Date.now(),
        },
        { immediate: false },
      );
    },
    [commit],
  );

  const handleResetColors = useCallback(() => {
    const current = latestRef.current;
    commit(
      {
        ...current,
        colors: cloneDefaultColors(),
        updatedAt: Date.now(),
      },
      { immediate: true },
    );
  }, [commit]);

  const handleResetAll = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setStatus("saving");
    try {
      const reset = await rpc.call("resetConfig", {});
      adopt(reset);
      setSaveError(null);
      setStatus("saved");
    } catch {
      commit(createDefaultConfig(), { immediate: true });
    }
  }, [adopt, commit, rpc]);

  const timelineLabel = useMemo(
    () =>
      MENTION_STYLE_OPTIONS.find((item) => item.id === config.timelineStyle)
        ?.label ?? config.timelineStyle,
    [config.timelineStyle],
  );
  const composerLabel = useMemo(
    () =>
      MENTION_STYLE_OPTIONS.find((item) => item.id === config.composerStyle)
        ?.label ?? config.composerStyle,
    [config.composerStyle],
  );

  const isPreviewDark = previewVariant === "dark";

  return (
    <div className="space-y-5">
      <section className={SETTINGS_CARD_CLASS}>
        <SettingsWithControl
          label="启用行内引用优化"
          description="重塑消息正文、线程标题、输入框与 @ / 悬浮窗中的技能、线程、PDF 与文件图标与样式。"
        >
          <Switch
            checked={config.enabled}
            onCheckedChange={(checked) => updatePatch({ enabled: checked })}
            aria-label="启用行内引用优化"
          />
        </SettingsWithControl>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-2xs text-subtle-foreground">
          <span>
            正文：{timelineLabel} · 输入框：{composerLabel} ·{" "}
            {config.coloredIcons ? "彩色专属图标" : "原图标着色"}
          </span>
          <span className="ml-auto inline-flex items-center gap-1">
            {status === "saving" ? (
              <>
                <Icon name="Loader2" className="size-3 animate-spin" />
                保存中…
              </>
            ) : null}
            {status === "saved" ? (
              <>
                <Icon name="Check" className="size-3 text-emerald-500" />
                已保存
              </>
            ) : null}
            {status === "error" ? (
              <>
                <Icon name="AlertTriangle" className="size-3 text-destructive" />
                <span className="text-destructive">保存失败</span>
              </>
            ) : null}
          </span>
        </div>
        {saveError ? (
          <p className="mt-2 text-2xs text-destructive">{saveError}</p>
        ) : null}
      </section>

      <section className={SETTINGS_CARD_CLASS}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">实时对照预览</h3>
            <p className="mt-0.5 text-2xs text-subtle-foreground">
              与真实聊天界面同步响应；支持对比长线程括号折行与输入框混排。
            </p>
          </div>
          <Tabs
            value={previewVariant}
            onValueChange={(next) =>
              setPreviewVariant(next === "light" ? "light" : "dark")
            }
          >
            <TabsList className="h-7">
              <TabsTrigger value="light" className="h-5 px-2.5 text-2xs">
                浅色
              </TabsTrigger>
              <TabsTrigger value="dark" className="h-5 px-2.5 text-2xs">
                深色
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div
          data-im-preview-root=""
          data-im-preview-variant={previewVariant}
          className={cn(
            "space-y-3 rounded-lg border p-3.5 text-sm leading-6 transition-colors",
            isPreviewDark
              ? "dark border-white/10 bg-[#18181b] text-[#ececf1]"
              : "border-black/10 bg-[#ffffff] text-[#1f2328]",
          )}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] opacity-60">
              <span>消息正文</span>
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                {timelineLabel}
              </Badge>
            </div>
            <div data-im-preview-surface="timeline" className="break-words">
              <span>• 并行推进中：Wave 2B ( </span>
              <PreviewPill
                kind="thread"
                surface="timeline"
                label="OpenSpec W2B: Web 统一 TaskComposer (3 形态 + 可点消 NLP 徽章) 与全站 9 入口迁移"
                fallbackIcon="UserRound"
              />
              <span> )，先用 </span>
              <PreviewPill
                kind="skill"
                surface="timeline"
                label="Be Delusional"
                fallbackIcon="Zap"
              />
              <span> 审阅，再参考 </span>
              <PreviewPill
                kind="pdf"
                surface="timeline"
                label="Architecture.pdf"
                fallbackIcon="Paperclip"
              />
              <span> 与 </span>
              <PreviewPill
                kind="code"
                icon="ts"
                surface="timeline"
                label="Mentions.tsx"
                fallbackIcon="File"
              />
              <span>。</span>
            </div>
          </div>

          <div
            data-im-preview-surface="composer"
            className={cn(
              "rounded-2xl border px-3.5 py-2.5",
              isPreviewDark
                ? "border-white/10 bg-[#2b2b2f]"
                : "border-black/10 bg-[#f5f5f7]",
            )}
          >
            <div className="mb-1 flex items-center gap-1.5 text-[11px] opacity-60">
              <span>输入框</span>
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                {composerLabel}
              </Badge>
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5 text-sm leading-6">
              <PreviewPill
                kind="skill"
                surface="composer"
                label="antigravity-pro"
                fallbackIcon="Zap"
                customMaskUrl={SAMPLE_PLUGIN_SKILL_MASK_URL}
              />
              <span>用</span>
              <PreviewPill
                kind="skill"
                surface="composer"
                label="Be Delusional"
                fallbackIcon="Zap"
              />
              <span>按</span>
              <PreviewPill
                kind="pdf"
                surface="composer"
                label="PDF"
                fallbackIcon="Paperclip"
              />
              <span>检查</span>
              <PreviewPill
                kind="code"
                icon="ts"
                surface="composer"
                label="Mentions.tsx"
                fallbackIcon="File"
              />
              <span>和</span>
              <PreviewPill
                kind="folder"
                surface="composer"
                label="plugins"
                fallbackIcon="Folder"
              />
              <span
                className={cn(
                  "inline-block h-4 w-px translate-y-0.5",
                  isPreviewDark ? "bg-white/75" : "bg-black/75",
                )}
                aria-hidden
              />
            </div>
          </div>

          <div
            data-im-preview-surface="menu"
            className={cn(
              "rounded-lg border p-2",
              isPreviewDark
                ? "border-white/10 bg-[#202024]"
                : "border-black/10 bg-[#fafafa]",
            )}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-[11px] opacity-60">
              <span>@ / 悬浮窗菜单（选前选后图标同步）</span>
              <span>{config.coloredIcons ? "已同步着色" : "BB 原生灰图标"}</span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <div className="space-y-0.5">
                <PreviewMenuRow
                  kind="skill"
                  label="antigravity-pro"
                  hint="插件专属图标"
                  fallbackIcon="Zap"
                  preservePluginIcon
                />
                <PreviewMenuRow
                  kind="skill"
                  label="Be Delusional"
                  hint="Skill"
                  fallbackIcon="Zap"
                />
                <PreviewMenuRow
                  kind="command"
                  icon="command-plan"
                  label="/plan"
                  hint="命令"
                  fallbackIcon="ListTodo"
                />
              </div>
              <div className="space-y-0.5">
                <PreviewMenuRow
                  kind="pdf"
                  icon="pdf"
                  label="Architecture.pdf"
                  hint="docs/"
                  fallbackIcon="File"
                />
                <PreviewMenuRow
                  kind="code"
                  icon="ts"
                  label="Mentions.tsx"
                  hint="components/"
                  fallbackIcon="File"
                />
                <PreviewMenuRow
                  kind="thread"
                  icon="thread"
                  label="Wave 2B: TaskComposer 迁移"
                  hint="@thread"
                  fallbackIcon="UserRound"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className={SETTINGS_CARD_CLASS}>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-foreground">
              消息正文样式（Timeline &amp; 线程标题）
            </Label>
            <StylePresetGrid
              value={config.timelineStyle}
              disabled={!config.enabled}
              onChange={(timelineStyle) => updatePatch({ timelineStyle })}
            />
          </div>

          <Separator />

          <div className="space-y-2">
            <Label className="text-xs font-semibold text-foreground">
              输入框样式（Composer）
            </Label>
            <StylePresetGrid
              value={config.composerStyle}
              disabled={!config.enabled}
              onChange={(composerStyle) => updatePatch({ composerStyle })}
            />
          </div>

          <Separator />

          <div className="space-y-3">
            <SettingsWithControl
              label="分类型专属图标"
              description="同步替换 @ / 悬浮窗与选中胶囊中的图标；插件自带图标的 Skill 会保留原造型并统一着色。"
            >
              <Switch
                checked={config.coloredIcons}
                disabled={!config.enabled}
                onCheckedChange={(checked) =>
                  updatePatch({ coloredIcons: checked })
                }
                aria-label="分类型专属图标"
              />
            </SettingsWithControl>

            <SettingsWithControl
              label="正文长引用随行折行"
              description="开启后，正文里较长的 @thread 标题和文件路径可以随文本自然换行，不再整体撑出空白。"
            >
              <Switch
                checked={config.wrapTimelineLongMentions}
                disabled={!config.enabled || config.timelineStyle === "native"}
                onCheckedChange={(checked) =>
                  updatePatch({ wrapTimelineLongMentions: checked })
                }
                aria-label="正文长引用随行折行"
              />
            </SettingsWithControl>

            <SettingsWithControl
              label="配色方案"
              description="分类型多彩最接近 ChatGPT 风格；若希望界面更克制，也可全类型统一跟随当前 BB 主题主色。"
            >
              <Tabs
                value={config.colorMode}
                onValueChange={(next) =>
                  updatePatch({
                    colorMode: (next === "accent"
                      ? "accent"
                      : "semantic") as MentionColorMode,
                  })
                }
              >
                <TabsList className="h-8">
                  <TabsTrigger
                    value="semantic"
                    disabled={!config.enabled}
                    className="px-2.5 text-xs"
                  >
                    分类型多彩
                  </TabsTrigger>
                  <TabsTrigger
                    value="accent"
                    disabled={!config.enabled}
                    className="px-2.5 text-xs"
                  >
                    跟随主题色
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </SettingsWithControl>
          </div>
        </div>
      </section>

      <section className={SETTINGS_CARD_CLASS}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              分类图标与调色板（{isPreviewDark ? "深色模式" : "浅色模式"}）
            </h3>
            <p className="mt-0.5 text-2xs text-subtle-foreground">
              {config.colorMode === "accent"
                ? "当前选择了“跟随主题色”，以下自定义色板将在切回“分类型多彩”后生效。"
                : "切换上方“浅色 / 深色”预览页签，可分别微调两套明暗模式下的色值。"}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={!config.enabled}
              onClick={handleResetColors}
            >
              恢复默认配色
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleResetAll()}
            >
              重置全部设置
            </Button>
          </div>
        </div>

        <div
          data-im-preview-root=""
          data-im-preview-variant={previewVariant}
          className={cn(
            "grid grid-cols-1 gap-2 md:grid-cols-2",
            config.colorMode === "accent" && "opacity-60",
          )}
        >
          {MENTION_CATEGORIES.map((meta) => (
            <ColorSwatchRow
              key={meta.id}
              categoryId={meta.id}
              sampleIcon={meta.sampleIcon}
              label={meta.label}
              hint={meta.hint}
              sampleLabel={meta.sampleLabel}
              hex={config.colors[meta.id][previewVariant]}
              disabled={!config.enabled || config.colorMode === "accent"}
              onChange={(hex) =>
                updateCategoryColor(meta.id, previewVariant, hex)
              }
            />
          ))}
        </div>

        <Separator className="my-4" />

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              内置图标覆盖全景（{ICON_SHOWCASE_ITEMS.length} 类常见资源与格式）
            </span>
            <span className="text-2xs text-subtle-foreground">
              保留默认色板时，语言与文档自动匹配专属标志色；改色后随大类同步
            </span>
          </div>
          <div
            data-im-preview-root=""
            data-im-preview-variant={previewVariant}
            data-im-preview-surface="swatch"
            className={cn(
              "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border p-3 text-xs leading-6",
              isPreviewDark
                ? "dark border-white/10 bg-[#18181b] text-[#ececf1]"
                : "border-black/10 bg-[#ffffff] text-[#1f2328]",
            )}
          >
            {ICON_SHOWCASE_ITEMS.map((item) => (
              <PreviewPill
                key={`${item.kind}:${item.icon}`}
                kind={item.kind}
                icon={item.icon}
                surface="swatch"
                label={item.label}
              />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
