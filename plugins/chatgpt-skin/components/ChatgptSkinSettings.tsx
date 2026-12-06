import {
  experimental_copyToClipboard,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Separator } from "@bb-ui/separator";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  CHATGPT_THEME_ID,
  MAX_CUSTOM_THEMES,
  SKIN_CONFIG_CHANNEL,
} from "../lib/constants.ts";
import {
  ACCOUNT_ACCENT_OPTIONS,
  BASE_VARIANT_DEFAULTS,
  DEFAULT_CONTRAST,
  OFFICIAL_PRESET_MAP,
  createDefaultSkinConfig,
  createVariantFromPreset,
  getPresetsForVariant,
  isOfficialPresetId,
} from "../lib/presets.ts";
import {
  detectDocumentVariant,
  getLocalSkinConfig,
  isChatgptThemeActive,
  publishLocalSkinConfig,
} from "../lib/runtime-dom.ts";
import {
  clampContrast,
  exportCodexThemeString,
  importCodexThemeString,
  isStockSkinConfig,
  normalizeHex,
  sanitizeFontFamily,
} from "../lib/theme-engine.ts";
import type {
  AccountAccentId,
  ChatgptSkinConfig,
  PresetThemeId,
  SavedCustomTheme,
  ThemeVariant,
  VariantThemeConfig,
} from "../lib/types.ts";
import type { chatgptSkinRpcContract } from "../server/contract.ts";
import { ThemeMiniPreview } from "./ThemeMiniPreview.tsx";

type SaveStatus = "idle" | "saving" | "saved" | "error";

interface ColorFieldProps {
  id: string;
  label: string;
  description?: string;
  value: string;
  onChange: (hex: string) => void;
}

function ColorField({
  id,
  label,
  description,
  value,
  onChange,
}: ColorFieldProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleTextChange = (next: string) => {
    setDraft(next);
    const trimmed = next.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      onChange(trimmed.toLowerCase());
    }
  };

  const handleBlur = () => {
    const normalized = normalizeHex(draft, value);
    setDraft(normalized);
    if (normalized !== value) onChange(normalized);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={id} className="text-xs font-medium text-foreground">
          {label}
        </Label>
        {description ? (
          <span className="text-[11px] text-subtle-foreground">
            {description}
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Label
          className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-border shadow-2xs"
          style={{ backgroundColor: value }}
          title={`选择 ${label}`}
        >
          <input
            type="color"
            aria-label={`${label} 颜色选择器`}
            value={normalizeHex(value, "#000000")}
            onChange={(e) => onChange(e.target.value.toLowerCase())}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </Label>
        <Input
          id={id}
          value={draft}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          spellCheck={false}
          className="h-8 font-mono text-xs uppercase"
          placeholder="#000000"
        />
      </div>
    </div>
  );
}

function makeCustomThemeId(): string {
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function resolvePresetLabel(cfg: VariantThemeConfig, customThemes: SavedCustomTheme[]): string {
  if (isOfficialPresetId(cfg.presetId)) {
    const baseLabel = OFFICIAL_PRESET_MAP[cfg.presetId].label;
    if (cfg.presetId === "codex" && cfg.accentSource === "chatgpt" && cfg.accountAccent !== "default") {
      const accent = ACCOUNT_ACCENT_OPTIONS.find((a) => a.id === cfg.accountAccent);
      return `${baseLabel} · ${accent?.label ?? cfg.accountAccent}`;
    }
    return baseLabel;
  }
  const saved = customThemes.find((item) => item.id === cfg.presetId);
  return saved ? saved.name : "自定义皮肤";
}

export function ChatgptSkinSettings() {
  const rpc = useRpc<typeof chatgptSkinRpcContract>();
  const sdk = useSdk();

  const [config, setConfig] = useState<ChatgptSkinConfig>(() =>
    getLocalSkinConfig(),
  );
  const [editingVariant, setEditingVariant] = useState<ThemeVariant>(() =>
    detectDocumentVariant(),
  );
  const [docVariant, setDocVariant] = useState<ThemeVariant>(() =>
    detectDocumentVariant(),
  );
  const [themeActive, setThemeActive] = useState<boolean>(() =>
    isChatgptThemeActive(),
  );
  const [activatingTheme, setActivatingTheme] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [newThemeName, setNewThemeName] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Import/Export codex-theme-v1 dialog state
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);

  // Load authoritative config from server
  const fetchConfig = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((serverCfg) => {
        setConfig(serverCfg);
        publishLocalSkinConfig(serverCfg, { persistCache: true });
      })
      .catch(() => {
        // Keep local cache on transient error
      });
  }, [rpc]);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  useRealtime(SKIN_CONFIG_CHANNEL, () => {
    fetchConfig();
  });

  // Track active BB theme & document light/dark mode live
  useEffect(() => {
    const syncEnv = () => {
      setThemeActive(isChatgptThemeActive());
      setDocVariant(detectDocumentVariant());
    };
    syncEnv();
    const obs = new MutationObserver(syncEnv);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "class",
        "data-bb-code-theme-dark",
        "data-bb-code-theme-light",
      ],
    });
    const headObs = new MutationObserver(syncEnv);
    headObs.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      obs.disconnect();
      headObs.disconnect();
    };
  }, []);

  // Persist config to server with optional debounce (immediate for clicks, debounced for sliders/pickers)
  const commitConfig = useCallback(
    (next: ChatgptSkinConfig, options?: { debounceMs?: number }) => {
      setConfig(next);
      publishLocalSkinConfig(next, { persistCache: true });
      setSaveError(null);

      const runSave = () => {
        const seq = ++saveSeqRef.current;
        setSaveStatus("saving");
        void rpc
          .call("saveConfig", {
            light: next.light,
            dark: next.dark,
            customThemes: next.customThemes,
          })
          .then((saved) => {
            if (seq === saveSeqRef.current) {
              setConfig(saved);
              publishLocalSkinConfig(saved, { persistCache: true });
              setSaveStatus("saved");
            }
          })
          .catch((err: unknown) => {
            if (seq === saveSeqRef.current) {
              setSaveStatus("error");
              setSaveError(
                err instanceof Error ? err.message : "保存皮肤配置失败",
              );
            }
          });
      };

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const delay = options?.debounceMs ?? 0;
      if (delay > 0) {
        debounceTimerRef.current = setTimeout(runSave, delay);
      } else {
        runSave();
      }
    },
    [rpc],
  );

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  const activeVariantConfig = config[editingVariant];
  const variantPresets = useMemo(
    () => getPresetsForVariant(editingVariant),
    [editingVariant],
  );
  const filteredPresets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return variantPresets;
    return variantPresets.filter(
      (p) =>
        p.label.toLowerCase().includes(q) || p.id.toLowerCase().includes(q),
    );
  }, [searchQuery, variantPresets]);

  const variantCustomThemes = useMemo(
    () => config.customThemes.filter((t) => t.variant === editingVariant),
    [config.customThemes, editingVariant],
  );

  const updateCurrentVariant = useCallback(
    (
      updater: (prev: VariantThemeConfig) => VariantThemeConfig,
      options?: { debounceMs?: number },
    ) => {
      const nextVariant = updater(config[editingVariant]);
      const nextConfig: ChatgptSkinConfig = {
        ...config,
        [editingVariant]: nextVariant,
        updatedAt: Date.now(),
      };
      commitConfig(nextConfig, options);
    },
    [commitConfig, config, editingVariant],
  );

  const handleSelectOfficialPreset = useCallback(
    (presetId: PresetThemeId) => {
      const nextAccountAccent: AccountAccentId =
        presetId === "codex"
          ? activeVariantConfig.accountAccent
          : "default";
      const nextVariant = createVariantFromPreset(
        presetId,
        editingVariant,
        nextAccountAccent,
      );
      commitConfig({
        ...config,
        [editingVariant]: nextVariant,
        updatedAt: Date.now(),
      });
    },
    [activeVariantConfig.accountAccent, commitConfig, config, editingVariant],
  );

  const handleSelectAccountAccent = useCallback(
    (accentId: AccountAccentId) => {
      const accentEntry =
        ACCOUNT_ACCENT_OPTIONS.find((item) => item.id === accentId) ??
        ACCOUNT_ACCENT_OPTIONS[0];
      updateCurrentVariant((prev) => ({
        ...prev,
        accentSource: "chatgpt",
        accountAccent: accentId,
        accent: accentEntry[editingVariant].accent,
      }));
    },
    [editingVariant, updateCurrentVariant],
  );

  const handleSaveCustomTheme = useCallback(() => {
    const trimmed = newThemeName.trim();
    if (!trimmed) return;
    if (config.customThemes.length >= MAX_CUSTOM_THEMES) {
      setSaveError(`最多保存 ${MAX_CUSTOM_THEMES} 套自定义皮肤，请先删除旧方案`);
      return;
    }
    const id = makeCustomThemeId();
    const snapshot: VariantThemeConfig = {
      ...activeVariantConfig,
      presetId: id,
    };
    const entry: SavedCustomTheme = {
      id,
      name: trimmed.slice(0, 64),
      variant: editingVariant,
      theme: snapshot,
      updatedAt: Date.now(),
    };
    setNewThemeName("");
    commitConfig({
      ...config,
      [editingVariant]: snapshot,
      customThemes: [entry, ...config.customThemes],
      updatedAt: Date.now(),
    });
  }, [activeVariantConfig, commitConfig, config, editingVariant, newThemeName]);

  const handleApplyCustomTheme = useCallback(
    (saved: SavedCustomTheme) => {
      commitConfig({
        ...config,
        [saved.variant]: {
          ...saved.theme,
          presetId: saved.id,
        },
        updatedAt: Date.now(),
      });
    },
    [commitConfig, config],
  );

  const handleDeleteCustomTheme = useCallback(
    (id: string) => {
      const nextList = config.customThemes.filter((item) => item.id !== id);
      const nextLight =
        config.light.presetId === id
          ? { ...config.light, presetId: "custom" }
          : config.light;
      const nextDark =
        config.dark.presetId === id
          ? { ...config.dark, presetId: "custom" }
          : config.dark;
      commitConfig({
        ...config,
        light: nextLight,
        dark: nextDark,
        customThemes: nextList,
        updatedAt: Date.now(),
      });
    },
    [commitConfig, config],
  );

  const handleResetAll = useCallback(() => {
    const defaults = createDefaultSkinConfig();
    const next: ChatgptSkinConfig = {
      ...defaults,
      customThemes: config.customThemes,
      updatedAt: Date.now(),
    };
    setConfig(next);
    publishLocalSkinConfig(next, { persistCache: true });
    setSaveStatus("saving");
    void rpc
      .call("resetConfig", { preserveCustomThemes: true })
      .then((reset) => {
        setConfig(reset);
        publishLocalSkinConfig(reset, { persistCache: true });
        setSaveStatus("saved");
      })
      .catch((err: unknown) => {
        setSaveStatus("error");
        setSaveError(err instanceof Error ? err.message : "重置配置失败");
      });
  }, [config.customThemes, rpc]);

  const handleActivateTheme = useCallback(async () => {
    setActivatingTheme(true);
    setSaveError(null);
    try {
      await rpc.call("activateTheme", {});
      setThemeActive(true);
    } catch {
      try {
        await sdk.theme.set(CHATGPT_THEME_ID);
        setThemeActive(true);
      } catch (err: unknown) {
        setSaveError(
          err instanceof Error ? err.message : "启用 ChatGPT 皮肤失败",
        );
      }
    } finally {
      setActivatingTheme(false);
    }
  }, [rpc, sdk]);

  const exportedShareString = useMemo(
    () => exportCodexThemeString(editingVariant, activeVariantConfig),
    [activeVariantConfig, editingVariant],
  );

  const handleCopyShareString = useCallback(async () => {
    const ok = await experimental_copyToClipboard({ text: exportedShareString });
    if (ok) {
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 1800);
    }
  }, [exportedShareString]);

  const handleImportShareString = useCallback(() => {
    setImportError(null);
    try {
      const imported = importCodexThemeString(importText);
      setEditingVariant(imported.variant);
      commitConfig({
        ...config,
        [imported.variant]: imported.theme,
        updatedAt: Date.now(),
      });
      setImportText("");
      setShareDialogOpen(false);
    } catch (err: unknown) {
      setImportError(
        err instanceof Error ? err.message : "无法解析 codex-theme-v1 分享码",
      );
    }
  }, [commitConfig, config, importText]);

  const activePresetLabel = resolvePresetLabel(
    activeVariantConfig,
    config.customThemes,
  );
  const lightLabel = resolvePresetLabel(config.light, config.customThemes);
  const darkLabel = resolvePresetLabel(config.dark, config.customThemes);
  const isStock = isStockSkinConfig(config);

  return (
    <div
      className="flex flex-col gap-5"
      data-testid="chatgpt-skin-settings-root"
    >
      {/* Activation banner when ChatGPT theme is not currently selected in BB */}
      {!themeActive ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-recessed px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Icon name="Palette" className="size-4 shrink-0 text-primary" />
            <div className="min-w-0 text-xs">
              <div className="font-medium text-foreground">
                当前 BB 尚未启用 ChatGPT 皮肤
              </div>
              <div className="text-subtle-foreground">
                启用后，下方的预设皮肤与自定义配色会实时应用到整个 BB 界面。
              </div>
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => void handleActivateTheme()}
            disabled={activatingTheme}
            data-testid="activate-chatgpt-theme-btn"
          >
            {activatingTheme ? "正在启用..." : "一键启用 ChatGPT 皮肤"}
          </Button>
        </div>
      ) : null}

      {/* Header bar: variant switcher + global actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={editingVariant}
          onValueChange={(val) =>
            setEditingVariant(val === "light" ? "light" : "dark")
          }
        >
          <TabsList className="inline-flex min-h-9 h-auto flex-wrap items-center gap-1">
            <TabsTrigger
              value="light"
              className="gap-1.5 px-3 py-1.5 text-xs"
              data-testid="variant-tab-light"
            >
              <span className="inline-block size-2.5 rounded-full border border-border bg-[#ffffff]" />
              浅色皮肤 ({getPresetsForVariant("light").length})
              {docVariant === "light" ? (
                <Badge variant="secondary" className="ml-0.5 px-1 py-0 text-[10px]">
                  当前
                </Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger
              value="dark"
              className="gap-1.5 px-3 py-1.5 text-xs"
              data-testid="variant-tab-dark"
            >
              <span className="inline-block size-2.5 rounded-full border border-border bg-[#181818]" />
              深色皮肤 ({getPresetsForVariant("dark").length})
              {docVariant === "dark" ? (
                <Badge variant="secondary" className="ml-0.5 px-1 py-0 text-[10px]">
                  当前
                </Badge>
              ) : null}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          {saveStatus === "saving" ? (
            <Badge variant="outline" className="text-[11px]">
              保存中...
            </Badge>
          ) : saveStatus === "saved" ? (
            <Badge variant="secondary" className="gap-1 text-[11px]">
              <Icon name="Check" className="size-3" />
              已同步
            </Badge>
          ) : null}

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setImportError(null);
              setShareDialogOpen(true);
            }}
            data-testid="open-codex-share-dialog-btn"
          >
            <Icon name="Code" className="mr-1.5 size-3.5" />
            导入 / 导出
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={handleResetAll}
            disabled={isStock}
            data-testid="reset-chatgpt-skin-btn"
          >
            <Icon name="RotateCcw" className="mr-1.5 size-3.5" />
            还原默认
          </Button>
        </div>
      </div>

      {saveError ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {saveError}
        </div>
      ) : null}

      {/* Live Mini Preview */}
      <ThemeMiniPreview
        variant={editingVariant}
        config={activeVariantConfig}
        presetLabel={activePresetLabel}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-subtle-foreground">
        <span>
          浅色生效：<strong className="text-foreground">{lightLabel}</strong>
        </span>
        <span>
          深色生效：<strong className="text-foreground">{darkLabel}</strong>
        </span>
        {editingVariant !== docVariant ? (
          <span className="text-primary">
            提示：你正在编辑{editingVariant === "light" ? "浅色" : "深色"}方案，切换 BB 外观模式后立即生效。
          </span>
        ) : null}
      </div>

      {/* Section 1: Official 29 ChatGPT Desktop Presets */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Icon name="Palette" className="size-4 text-muted-foreground" />
                ChatGPT 官方预设皮肤
              </CardTitle>
              <CardDescription className="mt-0.5 text-xs">
                提取自 ChatGPT 桌面端内置主题库（共 29 套预设：浅色 16 套 / 深色 28 套），点击即时生效。
              </CardDescription>
            </div>
            <div className="relative w-full sm:w-48">
              <Icon
                name="Search"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选预设..."
                className="h-8 pl-8 text-xs"
                data-testid="preset-search-input"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4"
            data-testid="official-preset-grid"
          >
            {filteredPresets.map((preset) => {
              const spec = preset[editingVariant] ?? BASE_VARIANT_DEFAULTS[editingVariant];
              const isSelected = activeVariantConfig.presetId === preset.id;
              const diffAdd =
                spec.semanticColors?.diffAdded ??
                BASE_VARIANT_DEFAULTS[editingVariant].semanticColors.diffAdded;
              const diffDel =
                spec.semanticColors?.diffRemoved ??
                BASE_VARIANT_DEFAULTS[editingVariant].semanticColors.diffRemoved;

              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant="outline"
                  onClick={() => handleSelectOfficialPreset(preset.id)}
                  data-testid={`preset-card-${preset.id}`}
                  data-selected={isSelected ? "true" : "false"}
                  className={`group flex h-auto flex-col items-stretch justify-start gap-2 whitespace-normal rounded-lg p-2.5 text-left font-normal shadow-none ${
                    isSelected
                      ? "border-primary bg-surface-selected hover:bg-surface-selected"
                      : "border-border bg-card hover:bg-state-hover"
                  }`}
                >
                  {/* Mini swatch bar */}
                  <div
                    className="flex h-10 w-full items-center justify-between rounded-md border px-2"
                    style={{
                      backgroundColor: spec.surface,
                      borderColor:
                        editingVariant === "dark"
                          ? "rgba(255,255,255,0.12)"
                          : "rgba(0,0,0,0.08)",
                    }}
                  >
                    <span
                      className="text-xs font-semibold tracking-tight"
                      style={{ color: spec.ink }}
                    >
                      Aa
                    </span>
                    <div className="flex items-center gap-1">
                      <span
                        className="size-3 rounded-full"
                        style={{ backgroundColor: spec.accent }}
                        title={`Accent ${spec.accent}`}
                      />
                      <span
                        className="size-2 rounded-full opacity-90"
                        style={{ backgroundColor: diffAdd }}
                        title={`Diff added ${diffAdd}`}
                      />
                      <span
                        className="size-2 rounded-full opacity-90"
                        style={{ backgroundColor: diffDel }}
                        title={`Diff removed ${diffDel}`}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-xs font-medium text-foreground">
                      {preset.label}
                    </span>
                    {isSelected ? (
                      <Icon
                        name="Check"
                        className="size-3.5 shrink-0 text-primary"
                      />
                    ) : null}
                  </div>
                </Button>
              );
            })}
          </div>

          {filteredPresets.length === 0 ? (
            <div className="py-4 text-center text-xs text-subtle-foreground">
              没有匹配「{searchQuery}」的预设皮肤
            </div>
          ) : null}

          {/* Official 8 ChatGPT Account Accents (shown when ChatGPT Default / codex is active) */}
          {activeVariantConfig.presetId === "codex" ? (
            <div className="rounded-lg border border-border bg-surface-recessed p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  ChatGPT 官方强调色（Accent）
                </span>
                <span className="text-[11px] text-subtle-foreground">
                  仅 ChatGPT Default 预设可用
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ACCOUNT_ACCENT_OPTIONS.map((opt) => {
                  const selected =
                    activeVariantConfig.accentSource === "chatgpt" &&
                    activeVariantConfig.accountAccent === opt.id;
                  return (
                    <Button
                      key={opt.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleSelectAccountAccent(opt.id)}
                      data-testid={`account-accent-${opt.id}`}
                      className={`h-auto gap-1.5 rounded-full px-2.5 py-1 text-xs shadow-none ${
                        selected
                          ? "border-primary bg-surface-selected font-medium text-foreground hover:bg-surface-selected"
                          : "border-border bg-card font-normal text-muted-foreground hover:bg-state-hover hover:text-foreground"
                      }`}
                    >
                      <span
                        className="size-3 rounded-full border border-black/15"
                        style={{ backgroundColor: opt[editingVariant].accent }}
                      />
                      <span>{opt.label}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Section 2: Custom Skin Studio */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Icon
              name="SlidersHorizontal"
              className="size-4 text-muted-foreground"
            />
            自定义皮肤工坊
          </CardTitle>
          <CardDescription className="text-xs">
            基于当前选中的预设微调背景、文字、强调色与对比度；支持另存为个人皮肤方案。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {/* Core 3 colors */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <ColorField
              id="chatgpt-skin-surface"
              label="背景色 (Surface)"
              description="基础画布与面板"
              value={activeVariantConfig.surface}
              onChange={(hex) =>
                updateCurrentVariant(
                  (prev) => ({
                    ...prev,
                    presetId: isOfficialPresetId(prev.presetId)
                      ? "custom"
                      : prev.presetId,
                    surface: hex,
                  }),
                  { debounceMs: 220 },
                )
              }
            />
            <ColorField
              id="chatgpt-skin-ink"
              label="文字色 (Ink)"
              description="正文与图标前景色"
              value={activeVariantConfig.ink}
              onChange={(hex) =>
                updateCurrentVariant(
                  (prev) => ({
                    ...prev,
                    presetId: isOfficialPresetId(prev.presetId)
                      ? "custom"
                      : prev.presetId,
                    ink: hex,
                  }),
                  { debounceMs: 220 },
                )
              }
            />
            <ColorField
              id="chatgpt-skin-accent"
              label="强调色 (Accent)"
              description="焦点环、开关与主色"
              value={activeVariantConfig.accent}
              onChange={(hex) =>
                updateCurrentVariant(
                  (prev) => ({
                    ...prev,
                    presetId: isOfficialPresetId(prev.presetId)
                      ? "custom"
                      : prev.presetId,
                    accentSource: "custom",
                    accent: hex,
                  }),
                  { debounceMs: 220 },
                )
              }
            />
          </div>

          {/* Contrast slider & Opaque windows switch */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-recessed p-3">
              <div className="flex items-center justify-between text-xs">
                <Label className="font-medium text-foreground">
                  层次对比度 (Contrast)
                </Label>
                <span className="font-mono text-muted-foreground">
                  {activeVariantConfig.contrast} / 100
                  <span className="ml-1 text-[10px] text-subtle-foreground">
                    (默认 {DEFAULT_CONTRAST[editingVariant]})
                  </span>
                </span>
              </div>
              <Slider
                min={0}
                max={100}
                step={1}
                value={[activeVariantConfig.contrast]}
                onValueChange={(vals) => {
                  const nextVal = clampContrast(
                    vals[0] ?? DEFAULT_CONTRAST[editingVariant],
                    DEFAULT_CONTRAST[editingVariant],
                  );
                  updateCurrentVariant(
                    (prev) => ({ ...prev, contrast: nextVal }),
                    { debounceMs: 220 },
                  );
                }}
                aria-label="Contrast"
                data-testid="contrast-slider"
              />
              <div className="flex justify-between text-[10px] text-subtle-foreground">
                <span>柔和低对比</span>
                <span>锐利高对比</span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-recessed p-3">
              <div className="min-w-0">
                <Label
                  htmlFor="chatgpt-skin-opaque-switch"
                  className="text-xs font-medium text-foreground"
                >
                  纯净不透明窗口 (Opaque)
                </Label>
                <p className="mt-0.5 text-[11px] text-subtle-foreground">
                  关闭浮层菜单与输入框的磨砂毛玻璃效果，风格接近 Linear / Notion / Vercel。
                </p>
              </div>
              <Switch
                id="chatgpt-skin-opaque-switch"
                checked={activeVariantConfig.opaqueWindows}
                onCheckedChange={(checked) =>
                  updateCurrentVariant((prev) => ({
                    ...prev,
                    opaqueWindows: checked,
                  }))
                }
                data-testid="opaque-windows-switch"
              />
            </div>
          </div>

          {/* Expandable advanced tokens (semantic colors + fonts) */}
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => setShowAdvanced((v) => !v)}
              data-testid="toggle-advanced-tokens-btn"
            >
              <Icon name="SlidersHorizontal" className="mr-1.5 size-3.5" />
              {showAdvanced ? "收起高级 Token（语义色与字体）" : "展开高级 Token（Diff 语义色与自定义字体）"}
            </Button>

            {showAdvanced ? (
              <div className="mt-3 flex flex-col gap-4 rounded-lg border border-border bg-surface-recessed p-3.5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <ColorField
                    id="chatgpt-skin-diff-add"
                    label="Diff 新增 / 成功色"
                    value={activeVariantConfig.semanticColors.diffAdded}
                    onChange={(hex) =>
                      updateCurrentVariant(
                        (prev) => ({
                          ...prev,
                          semanticColors: {
                            ...prev.semanticColors,
                            diffAdded: hex,
                          },
                        }),
                        { debounceMs: 220 },
                      )
                    }
                  />
                  <ColorField
                    id="chatgpt-skin-diff-remove"
                    label="Diff 删除 / 危险色"
                    value={activeVariantConfig.semanticColors.diffRemoved}
                    onChange={(hex) =>
                      updateCurrentVariant(
                        (prev) => ({
                          ...prev,
                          semanticColors: {
                            ...prev.semanticColors,
                            diffRemoved: hex,
                          },
                        }),
                        { debounceMs: 220 },
                      )
                    }
                  />
                  <ColorField
                    id="chatgpt-skin-skill"
                    label="Skill / PR 合并紫"
                    value={activeVariantConfig.semanticColors.skill}
                    onChange={(hex) =>
                      updateCurrentVariant(
                        (prev) => ({
                          ...prev,
                          semanticColors: {
                            ...prev.semanticColors,
                            skill: hex,
                          },
                        }),
                        { debounceMs: 220 },
                      )
                    }
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label
                      htmlFor="chatgpt-skin-ui-font"
                      className="text-xs font-medium"
                    >
                      界面字体 (UI Font)
                    </Label>
                    <Input
                      id="chatgpt-skin-ui-font"
                      value={activeVariantConfig.fonts.ui ?? ""}
                      onChange={(e) => {
                        const cleaned = sanitizeFontFamily(e.target.value);
                        updateCurrentVariant(
                          (prev) => ({
                            ...prev,
                            fonts: { ...prev.fonts, ui: cleaned },
                          }),
                          { debounceMs: 300 },
                        );
                      }}
                      placeholder='留空使用默认 OpenAI Sans（例如 Inter, Geist）'
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label
                      htmlFor="chatgpt-skin-code-font"
                      className="text-xs font-medium"
                    >
                      代码字体 (Code Font)
                    </Label>
                    <Input
                      id="chatgpt-skin-code-font"
                      value={activeVariantConfig.fonts.code ?? ""}
                      onChange={(e) => {
                        const cleaned = sanitizeFontFamily(e.target.value);
                        updateCurrentVariant(
                          (prev) => ({
                            ...prev,
                            fonts: { ...prev.fonts, code: cleaned },
                          }),
                          { debounceMs: 300 },
                        );
                      }}
                      placeholder='留空使用默认 SF Mono（例如 "JetBrains Mono"）'
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <Separator />

          {/* Save as named custom theme */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={newThemeName}
                onChange={(e) => setNewThemeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSaveCustomTheme();
                }}
                placeholder={`将当前${editingVariant === "light" ? "浅色" : "深色"}配色保存为自定义皮肤...`}
                className="h-8 min-w-[200px] flex-1 text-xs"
                maxLength={64}
                data-testid="custom-theme-name-input"
              />
              <Button
                type="button"
                size="sm"
                onClick={handleSaveCustomTheme}
                disabled={newThemeName.trim().length === 0}
                data-testid="save-custom-theme-btn"
              >
                <Icon name="Plus" className="mr-1.5 size-3.5" />
                保存方案
              </Button>
            </div>

            {variantCustomThemes.length > 0 ? (
              <div
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                data-testid="saved-custom-themes-list"
              >
                {variantCustomThemes.map((saved) => {
                  const selected = activeVariantConfig.presetId === saved.id;
                  return (
                    <div
                      key={saved.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                        selected
                          ? "border-primary bg-surface-selected"
                          : "border-border bg-card"
                      }`}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => handleApplyCustomTheme(saved)}
                        className="flex h-auto min-w-0 flex-1 items-center justify-start gap-2.5 p-0 text-left font-normal hover:bg-transparent"
                      >
                        <span
                          className="flex size-7 shrink-0 items-center justify-center rounded-md border text-[10px] font-bold"
                          style={{
                            backgroundColor: saved.theme.surface,
                            color: saved.theme.ink,
                            borderColor: saved.theme.accent,
                          }}
                        >
                          Aa
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-foreground">
                            {saved.name}
                          </div>
                          <div className="font-mono text-[10px] text-subtle-foreground">
                            {saved.theme.surface} · {saved.theme.accent}
                          </div>
                        </div>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => handleDeleteCustomTheme(saved.id)}
                        aria-label={`删除自定义皮肤 ${saved.name}`}
                      >
                        <Icon name="Trash2" className="size-3.5" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px] text-subtle-foreground">
                暂无已保存的{editingVariant === "light" ? "浅色" : "深色"}自定义皮肤方案。
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Import / Export codex-theme-v1 Dialog */}
      <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>导入 / 导出 ChatGPT 主题分享码</DialogTitle>
            <DialogDescription>
              与 ChatGPT 桌面端完全兼容的 <code className="font-mono">codex-theme-v1:</code> 格式，可直接双向复制使用。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-1">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium">
                  导出当前{editingVariant === "light" ? "浅色" : "深色"}主题
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => void handleCopyShareString()}
                >
                  <Icon
                    name={copiedShare ? "Check" : "Copy"}
                    className="mr-1 size-3"
                  />
                  {copiedShare ? "已复制" : "复制分享码"}
                </Button>
              </div>
              <Textarea
                readOnly
                value={exportedShareString}
                rows={3}
                className="font-mono text-[11px]"
                data-testid="codex-theme-export-textarea"
              />
            </div>

            <Separator />

            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="codex-theme-import-input"
                className="text-xs font-medium"
              >
                导入主题分享码（自动识别 Light / Dark）
              </Label>
              <Textarea
                id="codex-theme-import-input"
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  setImportError(null);
                }}
                rows={3}
                placeholder='粘贴 codex-theme-v1:{"codeThemeId":"...","theme":{...},"variant":"dark"}'
                className="font-mono text-[11px]"
                data-testid="codex-theme-import-textarea"
              />
              {importError ? (
                <p className="text-xs text-destructive">{importError}</p>
              ) : null}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShareDialogOpen(false)}
            >
              关闭
            </Button>
            <Button
              type="button"
              onClick={handleImportShareString}
              disabled={importText.trim().length === 0}
              data-testid="codex-theme-import-submit-btn"
            >
              <Icon name="Download" className="mr-1.5 size-3.5" />
              导入并应用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
