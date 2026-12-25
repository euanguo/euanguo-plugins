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
  useBbHosts,
  useStewardHomeFiles,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardHomeFileEntry, StewardRecord } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { resolveStewardFileLinkTarget } from "../../lib/ui/file-and-schedule.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

export function StewardSoulMemorySection({
  steward,
  enabled,
}: {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
}) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const { hosts } = useBbHosts(enabled);
  const { homeFiles, loading, error, refresh } = useStewardHomeFiles(steward.id, enabled);

  const [tab, setTab] = useState("soul");
  const [soulDraft, setSoulDraft] = useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [loadedSoulSha, setLoadedSoulSha] = useState<string | null | undefined>(undefined);
  const [loadedMemorySha, setLoadedMemorySha] = useState<string | null | undefined>(undefined);
  const [soulStaleOnDisk, setSoulStaleOnDisk] = useState(false);
  const [memoryStaleOnDisk, setMemoryStaleOnDisk] = useState(false);
  const [savingFile, setSavingFile] = useState<"SOUL.md" | "MEMORY.md" | null>(null);
  const [conflictBanner, setConflictBanner] = useState<{
    readonly file: "SOUL.md" | "MEMORY.md";
    readonly message: string;
  } | null>(null);

  const [forgetQuery, setForgetQuery] = useState("");
  const [forgetting, setForgetting] = useState(false);
  const [forgetResult, setForgetResult] = useState<string | null>(null);

  const [selectedViewerPath, setSelectedViewerPath] = useState<string | null>(null);
  const [viewerEntry, setViewerEntry] = useState<StewardHomeFileEntry | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);

  const lastSoulRef = useRef<{ sha: string | null; content: string } | null>(null);
  const lastMemoryRef = useRef<{ sha: string | null; content: string } | null>(null);
  const soulDraftRef = useRef(soulDraft);
  const memoryDraftRef = useRef(memoryDraft);
  soulDraftRef.current = soulDraft;
  memoryDraftRef.current = memoryDraft;

  // Sync SOUL.md and MEMORY.md independently so saving or updating one never clobbers the other.
  useEffect(() => {
    if (!homeFiles) return;

    const nextSoulSha = homeFiles.soul.sha256;
    const prevSoul = lastSoulRef.current;
    if (!prevSoul) {
      lastSoulRef.current = { sha: nextSoulSha, content: homeFiles.soul.content };
      setLoadedSoulSha(nextSoulSha);
      setSoulDraft(homeFiles.soul.content);
      setSoulStaleOnDisk(false);
    } else if (prevSoul.sha !== nextSoulSha) {
      const dirty = soulDraftRef.current !== prevSoul.content;
      if (dirty) {
        setSoulStaleOnDisk(true);
      } else {
        lastSoulRef.current = { sha: nextSoulSha, content: homeFiles.soul.content };
        setLoadedSoulSha(nextSoulSha);
        setSoulDraft(homeFiles.soul.content);
        setSoulStaleOnDisk(false);
      }
    }

    const nextMemSha = homeFiles.memory.sha256;
    const prevMem = lastMemoryRef.current;
    if (!prevMem) {
      lastMemoryRef.current = { sha: nextMemSha, content: homeFiles.memory.content };
      setLoadedMemorySha(nextMemSha);
      setMemoryDraft(homeFiles.memory.content);
      setMemoryStaleOnDisk(false);
    } else if (prevMem.sha !== nextMemSha) {
      const dirty = memoryDraftRef.current !== prevMem.content;
      if (dirty) {
        setMemoryStaleOnDisk(true);
      } else {
        lastMemoryRef.current = { sha: nextMemSha, content: homeFiles.memory.content };
        setLoadedMemorySha(nextMemSha);
        setMemoryDraft(homeFiles.memory.content);
        setMemoryStaleOnDisk(false);
      }
    }
  }, [homeFiles]);

  const reloadFileFromDisk = (fileName: "SOUL.md" | "MEMORY.md") => {
    if (!homeFiles) return;
    if (fileName === "SOUL.md") {
      lastSoulRef.current = { sha: homeFiles.soul.sha256, content: homeFiles.soul.content };
      setLoadedSoulSha(homeFiles.soul.sha256);
      setSoulDraft(homeFiles.soul.content);
      setSoulStaleOnDisk(false);
    } else {
      lastMemoryRef.current = { sha: homeFiles.memory.sha256, content: homeFiles.memory.content };
      setLoadedMemorySha(homeFiles.memory.sha256);
      setMemoryDraft(homeFiles.memory.content);
      setMemoryStaleOnDisk(false);
    }
    setConflictBanner(null);
  };

  const handleSave = async (fileName: "SOUL.md" | "MEMORY.md") => {
    if (!homeFiles || savingFile) return;
    const expectedSha256 =
      fileName === "SOUL.md"
        ? (loadedSoulSha !== undefined ? loadedSoulSha : homeFiles.soul.sha256)
        : (loadedMemorySha !== undefined ? loadedMemorySha : homeFiles.memory.sha256);
    const content = fileName === "SOUL.md" ? soulDraft : memoryDraft;
    setSavingFile(fileName);
    setConflictBanner(null);
    try {
      const saved = await rpc.call("saveHomeFile", {
        stewardId: steward.id,
        path: fileName,
        content,
        expectedSha256,
      });
      if (fileName === "SOUL.md") {
        lastSoulRef.current = { sha: saved.sha256, content: saved.content };
        setLoadedSoulSha(saved.sha256);
        setSoulDraft(saved.content);
        setSoulStaleOnDisk(false);
      } else {
        lastMemoryRef.current = { sha: saved.sha256, content: saved.content };
        setLoadedMemorySha(saved.sha256);
        setMemoryDraft(saved.content);
        setMemoryStaleOnDisk(false);
      }
      invalidateStewardScopes(steward.id, ["home"]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/conflict|sha|stale|changed/i.test(message)) {
        setConflictBanner({
          file: fileName,
          message: t("settings.conflictMessage", { file: fileName }),
        });
        refresh();
      } else {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: t("settings.saveFileFailed", { file: fileName }),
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
        t("settings.forgetResult", {
          removed: res.removedCount,
          files: res.touchedFiles.length,
        }),
      );
      invalidateStewardScopes(steward.id, ["home"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("settings.forgetFailed"),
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
        fallbackMessage: t("settings.readFileFailed", { path: relativePath }),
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
        title={t("settings.homeLoadFailed")}
        message={error}
        onRetry={refresh}
      />
    );
  }

  if (!homeFiles) {
    return <p className="text-xs text-muted-foreground">{t("settings.homeUnavailable")}</p>;
  }

  const soulDirty = lastSoulRef.current ? soulDraft !== lastSoulRef.current.content : soulDraft !== homeFiles.soul.content;
  const memoryDirty = lastMemoryRef.current ? memoryDraft !== lastMemoryRef.current.content : memoryDraft !== homeFiles.memory.content;
  const fallbackHostId = hosts.find((h) => h.isPrimary)?.id ?? hosts[0]?.id ?? null;

  const targetForHomeFile = (fileName: string) => {
    const cleanRel = fileName.replace(/^\/+/, "");
    return resolveStewardFileLinkTarget({
      path: cleanRel,
      stewardHostId: steward.hostId,
      homeEnvironmentId: steward.homeEnvironmentId,
      fallbackHostId,
    }) ?? resolveStewardFileLinkTarget({
      path: `${homeFiles.homePath.replace(/\/+$/, "")}/${cleanRel}`,
      stewardHostId: steward.hostId,
      homeEnvironmentId: steward.homeEnvironmentId,
      fallbackHostId,
    });
  };

  const soulTarget = targetForHomeFile("SOUL.md");
  const memoryTarget = targetForHomeFile("MEMORY.md");
  const viewerTarget = selectedViewerPath ? targetForHomeFile(selectedViewerPath) : null;

  return (
    <div className="space-y-3">
      {conflictBanner ? (
        <Alert variant="destructive">
          <AlertTitle>{t("settings.conflictTitle", { file: conflictBanner.file })}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{conflictBanner.message}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => reloadFileFromDisk(conflictBanner.file)}
            >
              {t("settings.reloadFile", { file: conflictBanner.file })}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start">
          <TabsTrigger value="soul">SOUL.md</TabsTrigger>
          <TabsTrigger value="memory">MEMORY.md</TabsTrigger>
          <TabsTrigger value="topics">{t("settings.topicsJournal")}</TabsTrigger>
        </TabsList>

        <TabsContent value="soul" className="space-y-2.5 pt-2">
          {soulStaleOnDisk ? (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{t("settings.staleDisk")}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => reloadFileFromDisk("SOUL.md")}>
                  {t("settings.reloadLatest")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            {soulTarget ? (
              <FileLink
                target={soulTarget}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
                <span>{t("settings.openPreview")}</span>
              </FileLink>
            ) : <span />}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!soulDirty || savingFile !== null}
              onClick={() => void handleSave("SOUL.md")}
            >
              {savingFile === "SOUL.md" ? t("common.saving") : t("settings.saveSoul")}
            </Button>
          </div>
          <Textarea
            value={soulDraft}
            rows={14}
            aria-label={t("settings.soulEditorAria")}
            className="font-mono text-xs"
            onChange={(event) => setSoulDraft(event.target.value)}
          />
        </TabsContent>

        <TabsContent value="memory" className="space-y-3 pt-2">
          {memoryStaleOnDisk ? (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{t("settings.staleDisk")}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => reloadFileFromDisk("MEMORY.md")}>
                  {t("settings.reloadLatest")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            {memoryTarget ? (
              <FileLink
                target={memoryTarget}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
                <span>{t("settings.openPreview")}</span>
              </FileLink>
            ) : <span />}
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!memoryDirty || savingFile !== null}
              onClick={() => void handleSave("MEMORY.md")}
            >
              {savingFile === "MEMORY.md" ? t("common.saving") : t("settings.saveMemory")}
            </Button>
          </div>
          <Textarea
            value={memoryDraft}
            rows={12}
            aria-label={t("settings.memoryEditorAria")}
            className="font-mono text-xs"
            onChange={(event) => setMemoryDraft(event.target.value)}
          />

          <div className="space-y-2 rounded-md border border-border bg-muted/25 p-2.5">
            <Label htmlFor="forget-memory-input" className="text-xs font-medium">
              {t("settings.forgetFact")}
            </Label>
            <div className="flex gap-1.5">
              <Input
                id="forget-memory-input"
                value={forgetQuery}
                placeholder={t("settings.forgetPlaceholder")}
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
                {forgetting ? t("settings.forgetting") : t("settings.forgetAction")}
              </Button>
            </div>
            {forgetResult ? (
              <p className="text-xs text-muted-foreground">{forgetResult}</p>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="topics" className="space-y-3 pt-2">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">{t("settings.topicsHeading")}</div>
            {homeFiles.topics.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("settings.topicsEmpty")}</p>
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
            <div className="text-xs font-medium text-muted-foreground">{t("settings.journalHeading")}</div>
            {homeFiles.journalMonths.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("settings.journalEmpty")}</p>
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
                {viewerTarget ? (
                  <FileLink
                    target={viewerTarget}
                    className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {t("settings.preview")}
                  </FileLink>
                ) : null}
              </div>
              {viewerLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : viewerEntry ? (
                <div className="prose prose-sm max-w-none dark:prose-invert">
                  <Markdown content={viewerEntry.content || t("settings.emptyFile")} />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("settings.readFileUnavailable")}</p>
              )}
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
