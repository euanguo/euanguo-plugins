import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import type { AtmosphereConfig } from "../lib/domain/pack-schema.ts";

export interface DirectImportResultSummary {
  readonly format: string;
  readonly packName: string;
  readonly cssRulesTranslated: number;
  readonly colorsMapped: number;
}

interface ImportPackModalProps {
  readonly open: boolean;
  readonly initialTab: "repo" | "direct";
  readonly onOpenChange: (open: boolean) => void;
  readonly onImportText: (input: {
    rawText: string;
    nameOverride?: string;
    apply: boolean;
  }) => Promise<{ config: AtmosphereConfig; summary: DirectImportResultSummary }>;
  readonly onImportUrl: (input: {
    url: string;
    nameOverride?: string;
    apply: boolean;
  }) => Promise<{ config: AtmosphereConfig; summary: DirectImportResultSummary }>;
  readonly onAddRepo: (input: {
    repo: string;
    label?: string;
    kind: "t3" | "bb" | "mixed";
  }) => Promise<void>;
}

const FORMAT_LABELS: Record<string, string> = {
  "t3-theme-v1": "T3 Code 主题",
  "bb-theme-css": "BB theme.css",
  "raw-glsl": "GLSL 着色器",
  "codex-theme-v1": "Codex 主题",
  "atmosphere-share": "Atmosphere 分享码",
  "atmosphere-pack-v1": "Atmosphere JSON",
};

export function ImportPackModal({
  open,
  initialTab,
  onOpenChange,
  onImportText,
  onImportUrl,
  onAddRepo,
}: ImportPackModalProps) {
  const [tab, setTab] = useState<"repo" | "direct">(initialTab);
  const [repoInput, setRepoInput] = useState("");
  const [repoLabel, setRepoLabel] = useState("");
  const [repoKind, setRepoKind] = useState<"t3" | "bb" | "mixed">("mixed");

  const [rawInput, setRawInput] = useState("");
  const [nameOverride, setNameOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<DirectImportResultSummary | null>(null);

  const handleSubmitRepo = async () => {
    const trimmed = repoInput.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await onAddRepo({
        repo: trimmed,
        label: repoLabel.trim() || undefined,
        kind: repoKind,
      });
      setRepoInput("");
      setRepoLabel("");
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDirect = async () => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setSummary(null);
    try {
      const isSingleUrl =
        !trimmed.includes("\n") &&
        !/\s/.test(trimmed) &&
        /^https?:\/\//i.test(trimmed);
      const res = isSingleUrl
        ? await onImportUrl({
            url: trimmed,
            nameOverride: nameOverride.trim() || undefined,
            apply: true,
          })
        : await onImportText({
            rawText: trimmed,
            nameOverride: nameOverride.trim() || undefined,
            apply: true,
          });
      setSummary(res.summary);
      setRawInput("");
      setNameOverride("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setTab(initialTab);
          setError(null);
          setSummary(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加主题仓库或导入主题</DialogTitle>
          <DialogDescription>
            支持添加任意公开 GitHub 仓库（自动扫描仓内 T3 JSON、BB theme.css、GLSL），或直接粘贴单文件链接与源码导入。
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "repo" | "direct")}>
          <TabsList className="grid min-h-8 h-auto w-full grid-cols-2">
            <TabsTrigger value="repo">添加 GitHub 仓库</TabsTrigger>
            <TabsTrigger value="direct">导入文件 / 链接 / 代码</TabsTrigger>
          </TabsList>

          <TabsContent value="repo" className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="atmo-repo-url" className="text-xs">
                GitHub 仓库地址或 owner/repo
              </Label>
              <Input
                id="atmo-repo-url"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="例如：owner/t3-themes 或 https://github.com/owner/repo/tree/main/themes"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="atmo-repo-label" className="text-xs">
                显示名称（可选）
              </Label>
              <Input
                id="atmo-repo-label"
                value={repoLabel}
                onChange={(e) => setRepoLabel(e.target.value)}
                placeholder="留空默认使用 owner/repo"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">仓库类型：</span>
              {(
                [
                  ["mixed", "自动识别（T3 / BB / GLSL）"],
                  ["t3", "T3 主题仓"],
                  ["bb", "BB 主题仓"],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  size="sm"
                  variant={repoKind === id ? "default" : "outline"}
                  onClick={() => setRepoKind(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                disabled={busy || !repoInput.trim()}
                onClick={() => void handleSubmitRepo()}
              >
                {busy ? "添加中…" : "添加并浏览仓库"}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="direct" className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="atmo-direct-input" className="text-xs">
                粘贴 GitHub 文件链接、T3 JSON、BB theme.css、GLSL 或分享码
              </Label>
              <Textarea
                id="atmo-direct-input"
                rows={5}
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder="https://github.com/owner/repo/blob/main/themes/my-theme.json 或直接粘贴内容…"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="atmo-direct-name" className="text-xs">
                自定义名称（可选）
              </Label>
              <Input
                id="atmo-direct-name"
                value={nameOverride}
                onChange={(e) => setNameOverride(e.target.value)}
                placeholder="留空自动识别主题名"
              />
            </div>
            {summary ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
                <Badge variant="secondary">
                  {FORMAT_LABELS[summary.format] ?? summary.format}
                </Badge>
                <span>
                  已导入并应用「{summary.packName}」（配色 {summary.colorsMapped} 项 · CSS 规则 {summary.cssRulesTranslated} 条）
                </span>
              </div>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button
                disabled={busy || !rawInput.trim()}
                onClick={() => void handleSubmitDirect()}
              >
                {busy ? "导入中…" : "导入并应用"}
              </Button>
            </div>
          </TabsContent>
        </Tabs>

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
