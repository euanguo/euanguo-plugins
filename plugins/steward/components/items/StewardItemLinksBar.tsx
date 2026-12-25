import { useState } from "react";
import {
  UrlLink,
  experimental_FileLink as FileLink,
  experimental_showErrorToast,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@bb-ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  optimisticUpsertItem,
  useBbHosts,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type {
  StewardItemLink,
  StewardItemRecord,
  StewardRecord,
} from "../../lib/domain/types.ts";
import { resolveStewardFileLinkTarget } from "../../lib/ui/file-and-schedule.ts";

export function StewardItemLinksBar({
  steward,
  item,
  onUpdated,
}: {
  readonly steward: StewardRecord;
  readonly item: StewardItemRecord;
  readonly onUpdated: () => void;
}) {
  const rpc = useStewardRpcClient();
  const navigate = useBbNavigate();
  const { hosts } = useBbHosts(true);
  const fallbackHostId = hosts.find((h) => h.isPrimary)?.id ?? hosts[0]?.id ?? null;
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkKind, setLinkKind] = useState<StewardItemLink["kind"]>("url");
  const [linkLabel, setLinkLabel] = useState("");
  const [linkTarget, setLinkTarget] = useState("");

  const handleAddLink = async () => {
    if (!linkTarget.trim()) return;
    const entry: StewardItemLink = {
      kind: linkKind,
      label: linkLabel.trim() || linkTarget.trim(),
      target: linkTarget.trim(),
    };
    try {
      const { item: updated } = await rpc.call("updateItem", {
        uid: item.uid,
        expectedVersion: item.version,
        appendLinks: [entry],
      });
      optimisticUpsertItem(updated);
      setLinkLabel("");
      setLinkTarget("");
      setLinkOpen(false);
      onUpdated();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Could not add link",
      });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-foreground">Links</span>
        <Popover open={linkOpen} onOpenChange={setLinkOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm">
              <Icon name="Plus" className="size-3.5" aria-hidden="true" />
              <span>Add link</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 space-y-2 p-3">
            <Select
              value={linkKind}
              onValueChange={(value) => setLinkKind(value as StewardItemLink["kind"])}
            >
              <SelectTrigger aria-label="Link kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="url">URL</SelectItem>
                <SelectItem value="pr">PR</SelectItem>
                <SelectItem value="issue">Issue</SelectItem>
                <SelectItem value="file">File</SelectItem>
                <SelectItem value="thread">Thread / Worker</SelectItem>
                <SelectItem value="branch">Branch</SelectItem>
                <SelectItem value="commit">Commit</SelectItem>
              </SelectContent>
            </Select>
            <Input
              value={linkLabel}
              placeholder="Label"
              onChange={(event) => setLinkLabel(event.target.value)}
            />
            <Input
              value={linkTarget}
              placeholder="https://… or path or thread id"
              onChange={(event) => setLinkTarget(event.target.value)}
            />
            <div className="flex justify-end gap-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={() => setLinkOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={!linkTarget.trim()}
                onClick={() => void handleAddLink()}
              >
                Add
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {item.links.length === 0 ? (
        <p className="text-xs text-muted-foreground">No links attached.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {item.links.map((link) => {
            if (link.kind === "thread") {
              return (
                <Button
                  key={`${link.kind}:${link.target}`}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => navigate.toThread(link.target)}
                >
                  <Icon name="GitBranch" className="size-3.5" aria-hidden="true" />
                  <span>{link.label}</span>
                </Button>
              );
            }
            if (link.kind === "file") {
              const fileTarget = resolveStewardFileLinkTarget({
                path: link.target,
                stewardHostId: steward.hostId,
                homeEnvironmentId: steward.homeEnvironmentId,
                fallbackHostId,
              });
              if (fileTarget) {
                return (
                  <FileLink
                    key={`${link.kind}:${link.target}`}
                    target={fileTarget}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent"
                  >
                    <Icon name="FileText" className="size-3" aria-hidden="true" />
                    <span>{link.label}</span>
                  </FileLink>
                );
              }
            }
            if (link.kind === "pr" || link.kind === "issue" || link.kind === "url") {
              return (
                <UrlLink
                  key={`${link.kind}:${link.target}`}
                  href={link.target}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent"
                >
                  <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
                  <span>{link.label}</span>
                </UrlLink>
              );
            }
            return (
              <Badge key={`${link.kind}:${link.target}`} variant="outline">
                {link.kind}: {link.label}
              </Badge>
            );
          })}
        </div>
      )}
    </div>
  );
}
