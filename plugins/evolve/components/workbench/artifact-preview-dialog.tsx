import { useEffect, useState } from "react";
import { Markdown, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import type { WorkflowArtifactContentDto } from "../../lib/schemas/evolve.ts";
import { copyToClipboard } from "../../lib/ui/format.ts";
import { formatBytes } from "../../lib/ui/provider-options.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface ArtifactPreviewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectKey: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly artifactId: string;
  readonly label?: string;
}

export function ArtifactPreviewDialog({
  open,
  onOpenChange,
  projectKey,
  sessionId,
  runId,
  artifactId,
  label,
}: ArtifactPreviewDialogProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const [artifact, setArtifact] = useState<WorkflowArtifactContentDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [copied, setCopied] = useState(false);

  const [translating, setTranslating] = useState(false);
  const [translatedLang, setTranslatedLang] = useState<"zh-CN" | "en" | "ja" | null>(
    null,
  );
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [translationModel, setTranslationModel] = useState<string | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);

  useEffect(() => {
    if (!open || !sessionId || !runId || !artifactId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setArtifact(null);
    setTranslatedLang(null);
    setTranslatedText(null);
    setShowTranslated(false);

    void rpc
      .call("readWorkflowArtifact", {
        projectKey,
        sessionId,
        runId,
        artifactId,
      })
      .then((res) => {
        if (!cancelled) setArtifact(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [artifactId, open, projectKey, rpc, runId, sessionId]);

  const handleTranslate = async (lang: "zh-CN" | "en" | "ja") => {
    if (!artifact?.content) return;
    setTranslating(true);
    setError(null);
    try {
      const res = await rpc.call("translateArtifactText", {
        projectKey,
        text: artifact.content,
        targetLang: lang,
        title: artifact.alias ?? artifact.path,
      });
      setTranslatedLang(lang);
      setTranslatedText(res.translatedText);
      setTranslationModel(res.modelLabel);
      setShowTranslated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslating(false);
    }
  };

  const activeContent =
    showTranslated && translatedText ? translatedText : artifact?.content ?? "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" data-bb-plugin="evolve">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-2 pr-6">
            <div className="min-w-0 space-y-1">
              <DialogTitle className="break-all text-sm font-semibold">
                {artifact?.alias ?? label ?? artifact?.path ?? artifactId}
              </DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {artifact ? (
                  <>
                    <Pill variant="outline" size="sm">
                      {artifact.kind}
                    </Pill>
                    <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                      {artifact.role}
                    </Badge>
                    <span className="font-mono">{artifact.path}</span>
                    <span className="evolve-tabular">
                      · {formatBytes(artifact.byteSize)}
                    </span>
                    <span className="font-mono">
                      · SHA:{artifact.sha256.slice(0, 8)}
                    </span>
                  </>
                ) : (
                  <span>Workflow 封闭产物只读预览</span>
                )}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Preview Toolbar */}
        {artifact ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/70 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                variant={viewMode === "rendered" ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setViewMode("rendered")}
              >
                渲染视图
              </Button>
              <Button
                size="sm"
                variant={viewMode === "source" ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setViewMode("source")}
              >
                源码视图
              </Button>
              {translatedText ? (
                <Button
                  size="sm"
                  variant={showTranslated ? "default" : "outline"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setShowTranslated((v) => !v)}
                >
                  {showTranslated
                    ? `查看原文 (当前译文 ${translatedLang})`
                    : `切换译文 (${translatedLang})`}
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[11px] text-muted-foreground">
                只读翻译:
              </span>
              {(
                [
                  { code: "zh-CN", label: "中文" },
                  { code: "en", label: "EN" },
                  { code: "ja", label: "日本語" },
                ] as const
              ).map((lang) => (
                <Button
                  key={lang.code}
                  size="sm"
                  variant={
                    showTranslated && translatedLang === lang.code
                      ? "secondary"
                      : "outline"
                  }
                  disabled={translating}
                  className="h-7 px-2 text-[11px]"
                  onClick={() => void handleTranslate(lang.code)}
                >
                  {lang.label}
                </Button>
              ))}
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                onClick={() =>
                  void copyToClipboard(activeContent).then((ok) => {
                    if (ok) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }
                  })
                }
              >
                <Icon name={copied ? "Check" : "Copy"} className="mr-1 size-3" />
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
          </div>
        ) : null}

        {translating ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon name="Loading" className="size-3.5 animate-spin" />
            <span>正在通过只读大模型翻译产物（绝不修改源产物文件）...</span>
          </div>
        ) : null}

        {showTranslated && translationModel ? (
          <div className="text-[11px] text-muted-foreground">
            只读翻译预览（{translationModel} · 源磁盘文件保持零修改）
          </div>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        ) : null}

        {loading ? (
          <div className="space-y-2 py-4">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : artifact ? (
          <ScrollArea viewportProps={{ className: "max-h-[58vh] pr-2" }}>
            {viewMode === "rendered" ? (
              <div className="evolve-prose-safe prose prose-sm max-w-none dark:prose-invert">
                <Markdown content={activeContent} />
              </div>
            ) : (
              <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded border border-border bg-muted/20 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                {activeContent}
              </pre>
            )}
            {artifact.truncated ? (
              <div className="mt-2 rounded border border-dashed border-border px-2.5 py-1.5 text-[11px] text-muted-foreground">
                产物内容较长，预览窗口已按服务端上限截断展示。
              </div>
            ) : null}
          </ScrollArea>
        ) : null}

        <DialogFooter>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
