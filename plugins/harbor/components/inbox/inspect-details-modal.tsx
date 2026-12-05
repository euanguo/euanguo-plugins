import { useEffect, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { DialogActions } from "@/components/ui/control";
import { Icon, type IconName } from "@bb-ui/icon";
import { Modal } from "@/components/ui/modal";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/utils";
import { workspaceKindLabel, type WorkspaceRef } from "@/lib/domain/workspace";

export interface InspectDetailField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly copyValue?: string;
  readonly mono?: boolean;
  readonly copyable?: boolean;
}

const optField = (
  key: string,
  label: string,
  value: string | null | undefined,
  opts?: { mono?: boolean; copyable?: boolean },
): InspectDetailField | null =>
  value != null && value.length > 0 ? { key, label, value, ...opts } : null;

const filterFields = (entries: readonly (InspectDetailField | null)[]): InspectDetailField[] =>
  entries.filter((e): e is InspectDetailField => e !== null);

/** On-demand technical details dialog for sidebar rows with one-click copy. */
export function InspectDetailsModal({
  open,
  onClose,
  title,
  subtitle,
  icon = "Info",
  fields,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: IconName;
  fields: readonly InspectDetailField[];
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) setCopiedKey(null);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open]);

  const handleCopy = async (field: InspectDetailField) => {
    const raw = field.copyValue ?? field.value;
    if (raw.length === 0 || !(await copyWithAnnouncement(raw, field.label))) return;
    setCopiedKey(field.key);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === field.key ? null : current));
      timerRef.current = null;
    }, 1200);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={icon}
      title={title}
      subtitle={subtitle}
      width="34rem"
      footer={
        <DialogActions>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </DialogActions>
      }
    >
      <dl className="flex flex-col divide-y divide-border/60">
        {fields.map((field) => {
          const canCopy = field.copyable !== false && (field.copyValue ?? field.value).length > 0;
          const copied = copiedKey === field.key;
          return (
            <div
              key={field.key}
              className="flex min-w-0 items-start gap-3 py-2 first:pt-0 last:pb-0"
            >
              <dt className="w-28 shrink-0 pt-0.5 text-2xs font-medium text-muted-foreground">
                {field.label}
              </dt>
              <dd className="flex min-w-0 flex-1 items-start gap-2">
                <span
                  className={cn(
                    "min-w-0 flex-1 select-text break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-foreground",
                    field.mono && "font-mono text-2xs",
                  )}
                >
                  {field.value}
                </span>
                {canCopy ? (
                  <button
                    type="button"
                    aria-label={`Copy ${field.label}`}
                    title={copied ? "Copied" : `Copy ${field.label}`}
                    onClick={() => void handleCopy(field)}
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-md border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      copied && "text-primary",
                    )}
                  >
                    <Icon name={copied ? "Check" : "Copy"} className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </Modal>
  );
}

export function buildWorkspaceInspectFields({
  ref,
  projectName,
  projectId,
  branch,
  path,
  status,
  repoKey,
  remoteUrl,
  hostName,
}: {
  ref: WorkspaceRef;
  projectName: string;
  projectId: string;
  branch: string | null;
  path: string | null;
  status?: string | null;
  repoKey?: string | null;
  remoteUrl?: string | null;
  hostName?: string | null;
}): InspectDetailField[] {
  return filterFields([
    { key: "kind", label: "Kind", value: workspaceKindLabel(ref.kind), copyable: false },
    { key: "project", label: "Project", value: projectName },
    { key: "project-id", label: "Project ID", value: projectId, mono: true },
    optField("alias", "Alias", ref.alias),
    optField("remote-url", "Remote URL", remoteUrl, { mono: true }),
    optField("repo-key", "Repository ID", repoKey, { mono: true }),
    hostName != null
      ? { key: "host", label: "Host", value: hostName }
      : optField("host", "Host ID", ref.hostId, { mono: true }),
    optField("branch", "Branch", branch, { mono: true }),
    optField("status", "Status", status, { copyable: false }),
    optField("environment-id", "Environment ID", ref.environmentId, { mono: true }),
    optField("path", "Local path", path, { mono: true }),
    optField("diagnostic", "Diagnostic", ref.diagnostic),
  ]);
}

export function buildProjectInspectFields({
  projectId,
  projectName,
  projectPath,
  isPersonal,
  groupName,
  repoKey,
  remoteUrl,
  hostName,
  status,
}: {
  projectId: string;
  projectName: string;
  projectPath: string | null;
  isPersonal: boolean;
  groupName: string;
  repoKey?: string | null;
  remoteUrl?: string | null;
  hostName?: string | null;
  status?: string | null;
}): InspectDetailField[] {
  return filterFields([
    {
      key: "kind",
      label: "Kind",
      value: isPersonal ? "Personal project" : "Project",
      copyable: false,
    },
    { key: "project", label: "Project", value: projectName },
    { key: "project-id", label: "Project ID", value: projectId, mono: true },
    { key: "group", label: "Group", value: groupName, copyable: false },
    optField("remote-url", "Remote URL", remoteUrl, { mono: true }),
    optField("repo-key", "Repository ID", repoKey, { mono: true }),
    optField("host", "Host", hostName),
    optField("status", "Status", status, { copyable: false }),
    optField("path", "Local path", projectPath, { mono: true }),
  ]);
}
