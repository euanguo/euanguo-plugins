import { useEffect, useRef, useState } from "react";
import {
  Markdown,
  experimental_FileLink as FileLink,
  experimental_showErrorToast,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  useStewardHomeFiles,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardHomeFileEntry, StewardRecord } from "../../lib/domain/types.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

export function StewardSoulMemorySection({
  steward,
  enabled,
}: {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
}) {
  const rpc = useStewardRpcClient();
  const { homeFiles, loading, error, refresh } = useStewardHomeFiles(steward.id, enabled);

  const [tab, setTab] = useState("soul");
  const [soulDraft, setSoulDraft] = useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [savingFile, setSavingFile] = useState<"SOUL.md" | "MEMORY.md" | null>(null);
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);

  const [forgetQuery, setForgetQuery] = useState("");
  const [forgetting, setForgetting] = useState(false);
  const [forgetResult, setForgetResult] = useState<string | null>(null);

  const [selectedViewerPath, setSelectedViewerPath] = useState<string | null>(null);
  const [viewerEntry, setViewerEntry] = useState<StewardHomeFileEntry | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);
  const lastHomeSigRef = useRef<string | null>(null);

  useEffect(() => {
    if (!homeFiles) return;
    const sig = `${steward.id}:${homeFiles.soul.sha256 ?? "none"}:${homeFiles.memory.sha256 ?? "none"}`;
    if (lastHomeSigRef.current === sig) return;
    lastHomeSigRef.current = sig;
    setSoulDraft(homeFiles.soul.content);
    setMemoryDraft(homeFiles.memory.content);
    setConflictBanner(null);
  }, [homeFiles, steward.id]);

  const handleSave = async (fileName: "SOUL.md" | "MEMORY.md") => {
    if (!homeFiles || savingFile) return;
    const target = fileName === "SOUL.md" ? homeFiles.soul : homeFiles.memory;
    const content = fileName === "SOUL.md" ? soulDraft : memoryDraft;
    setSavingFile(fileName);
    setConflictBanner(null);
    try {
      await rpc.call("saveHomeFile", {
        stewardId: steward.id,
        path: fileName,
        content,
        expectedSha256: target.sha256,
      });
      invalidateStewardScopes(steward.id, ["home"]);
      refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/conflict|sha|stale|changed/i.test(message)) {
        setConflictBanner(
          `${fileName} changed on disk since you opened it. Reload to review the latest version before saving.`,
        );
      } else {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: `Could not save ${fileName}`,
        });
      }
    } finally {
      setSavingFile(null);
    }
  };

  const handleForget = async () => {
    const queryOrLine = forgetQuery.trim();
    if (queryOrLine.length < 3 || forgetting) return;
    setForgetting(true);
    setForgetResult(null);
    try {
      const res = await rpc.call("forgetMemoryFact", {
        stewardId: steward.id,
        queryOrLine,
      });
      setForgetQuery("");
      setForgetResult(
        `Removed ${res.removedCount} matching line${res.removedCount === 1 ? "" : "s"} across ${res.touchedFiles.length} file${res.touchedFiles.length === 1 ? "" : "s"}.`,
      );
      invalidateStewardScopes(steward.id, ["home"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Could not forget memory fact",
      });
    } finally {
      setForgetting(false);
    }
  };

  const openViewerFile = async (relativePath: string) => {
    setSelectedViewerPath(relativePath);
    setViewerLoading(true);
    try {
      const entry = await rpc.call("readHomeFile", {
        stewardId: steward.id,
        relativePath,
      });
      setViewerEntry(entry);
    } catch (err) {
      setViewerEntry(null);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: `Could not read ${relativePath}`,
      });
    } finally {
      setViewerLoading(false);
    }
  };

  if (loading && !homeFiles) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (error && !homeFiles) {
    return (
      <StewardErrorBanner
        title="Could not load Steward Home"
        message={error}
        onRetry={refresh}
      />
    );
  }

  if (!homeFiles) {
    return <p className="text-xs text-muted-foreground">Home files unavailable.</p>;
  }

  const soulDirty = soulDraft !== homeFiles.soul.content;
  const memoryDirty = memoryDraft !== homeFiles.memory.content;
  const previewPath = (fileName: string) =>
    homeFiles.homePath.replace(/\/+$/, "") + "/" + fileName.replace(/^\/+/, "");

  return (
    <div className="space-y-3">
      {conflictBanner ? (
        <Alert variant="destructive">
          <AlertTitle>File changed on disk</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{conflictBanner}</span>
            <Button type="button" variant="outline" size="sm" onClick={refresh}>
              Reload
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start">
          <TabsTrigger value="soul">SOUL.md</TabsTrigger>
          <TabsTrigger value="memory">MEMORY.md</TabsTrigger>
          <TabsTrigger value="topics">Topics &amp; Journal</TabsTrigger>
        </TabsList>

        <TabsContent value="soul" className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-2">
            {steward.hostId ? (
              <FileLink
                target={{
                  kind: "host",
                  hostId: steward.hostId,
                  path: previewPath("SOUL.md"),
                }}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
                <span>Open in BB Preview</span>
              </FileLink>
            ) : <span />}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!soulDirty || savingFile !== null}
              onClick={() => void handleSave("SOUL.md")}
            >
              {savingFile === "SOUL.md" ? "Saving..." : "Save SOUL.md"}
            </Button>
          </div>
          <Textarea
            value={soulDraft}
            rows={14}
            aria-label="SOUL.md editor"
            className="font-mono text-xs"
            onChange={(event) => setSoulDraft(event.target.value)}
          />
        </TabsContent>

        <TabsContent value="memory" className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-2">
            {steward.hostId ? (
              <FileLink
                target={{
                  kind: "host",
                  hostId: steward.hostId,
                  path: previewPath("MEMORY.md"),
                }}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
                <span>Open in BB Preview</span>
              </FileLink>
            ) : <span />}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!memoryDirty || savingFile !== null}
              onClick={() => void handleSave("MEMORY.md")}
            >
              {savingFile === "MEMORY.md" ? "Saving..." : "Save MEMORY.md"}
            </Button>
          </div>
          <Textarea
            value={memoryDraft}
            rows={12}
            aria-label="MEMORY.md editor"
            className="font-mono text-xs"
            onChange={(event) => setMemoryDraft(event.target.value)}
          />

          <div className="space-y-2 rounded-md border border-border bg-muted/25 p-2.5">
            <Label htmlFor="forget-memory-input" className="text-xs font-medium">
              Forget a fact
            </Label>
            <div className="flex gap-1.5">
              <Input
                id="forget-memory-input"
                value={forgetQuery}
                placeholder="Phrase to remove & suppress…"
                disabled={forgetting}
                onChange={(event) => setForgetQuery(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={forgetting || forgetQuery.trim().length < 3}
                onClick={() => void handleForget()}
              >
                {forgetting ? "Removing..." : "Forget"}
              </Button>
            </div>
            {forgetResult ? (
              <p className="text-xs text-muted-foreground">{forgetResult}</p>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="topics" className="space-y-3 pt-2">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Topics</div>
            {homeFiles.topics.length === 0 ? (
              <p className="text-xs text-muted-foreground">No topic notes yet.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {homeFiles.topics.map((topic) => (
                  <Button
                    key={topic.path}
                    type="button"
                    variant={selectedViewerPath === topic.path ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => void openViewerFile(topic.path)}
                  >
                    {topic.path}
                  </Button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Monthly journal</div>
            {homeFiles.journalMonths.length === 0 ? (
              <p className="text-xs text-muted-foreground">No journal entries yet.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {homeFiles.journalMonths.map((month) => {
                  const relPath = month.startsWith("memory/")
                    ? month
                    : `memory/journal/${month.endsWith(".md") ? month : `${month}.md`}`;
                  return (
                    <Button
                      key={month}
                      type="button"
                      variant={selectedViewerPath === relPath ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => void openViewerFile(relPath)}
                    >
                      {month}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedViewerPath ? (
            <div className="space-y-2 rounded-md border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {selectedViewerPath}
                </span>
                {steward.hostId ? (
                  <FileLink
                    target={{
                      kind: "host",
                      hostId: steward.hostId,
                      path: previewPath(selectedViewerPath),
                    }}
                    className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Preview
                  </FileLink>
                ) : null}
              </div>
              {viewerLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : viewerEntry ? (
                <div className="prose prose-sm max-w-none dark:prose-invert">
                  <Markdown content={viewerEntry.content || "(empty)"} />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Unable to read file.</p>
              )}
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
