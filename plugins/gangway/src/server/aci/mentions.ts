import type {
  PluginMentionItem,
  PluginMentionProviderRegistration,
} from "@get-bb/plugin-sdk";
import type { MachineInfo, RepoInstance } from "../../shared/types.ts";
import type { GangwayStore } from "../storage.ts";
import type { TopologyRegistry } from "../topology/registry.ts";
import {
  type GangwaySdk,
  normalizeComparePath,
  resolveThreadContext,
} from "./context.ts";
import { shortSha } from "./formatter.ts";

export const GANGWAY_MENTION_PROVIDER_ID = "gangway-peer";
export const MENTION_RESOLVE_MAX_BYTES = 400;

export interface ParsedPeerMentionItemId {
  readonly version: "v1";
  readonly peerHostId: string;
  readonly repoKey: string;
  readonly branch: string;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Shared v1 mention item id format aligned with Wave 3B composer popup:
 * `v1:<peerHostId>:<encodeURIComponent(repoKey)>:<encodeURIComponent(branch || "HEAD")>`.
 */
export function encodePeerMentionItemId(
  peerHostId: string,
  repoKey: string,
  branch?: string | null,
): string {
  const cleanHost = peerHostId.trim();
  const cleanRepo = repoKey.trim();
  const cleanBranch = branch?.trim() || "HEAD";
  if (!cleanHost || cleanHost.includes(":") || CONTROL_CHAR_RE.test(cleanHost)) {
    throw new Error("Invalid peerHostId for Gangway mention itemId.");
  }
  if (!cleanRepo || CONTROL_CHAR_RE.test(cleanRepo)) {
    throw new Error("Invalid repoKey for Gangway mention itemId.");
  }
  if (CONTROL_CHAR_RE.test(cleanBranch)) {
    throw new Error("Invalid branch for Gangway mention itemId.");
  }
  return `v1:${encodeURIComponent(cleanHost)}:${encodeURIComponent(cleanRepo)}:${encodeURIComponent(cleanBranch)}`;
}

/**
 * Strictly parse a `v1:<peerHostId>:<encodedRepoKey>:<encodedBranch>` mention id.
 * Rejects malformed encoding, wrong segment count, colons in hostId, or control characters.
 */
export function parsePeerMentionItemId(
  itemId: string,
): ParsedPeerMentionItemId | null {
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 1024) {
    return null;
  }
  const parts = itemId.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    return null;
  }
  try {
    const peerHostId = decodeURIComponent(parts[1]!);
    const repoKey = decodeURIComponent(parts[2]!);
    const branch = decodeURIComponent(parts[3]!);
    if (!peerHostId || peerHostId.includes(":") || !repoKey || !branch) return null;
    if (
      CONTROL_CHAR_RE.test(peerHostId) ||
      CONTROL_CHAR_RE.test(repoKey) ||
      CONTROL_CHAR_RE.test(branch)
    ) {
      return null;
    }
    return { version: "v1", peerHostId, repoKey, branch };
  } catch {
    return null;
  }
}

function clampUtf8Bytes(raw: string, maxBytes: number): string {
  const buf = Buffer.from(raw, "utf8");
  if (buf.byteLength <= maxBytes) return raw;
  const suffix = "...";
  const target = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let end = target;
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return `${buf.subarray(0, end).toString("utf8")}${suffix}`;
}

function formatPeerSubtitle(inst: RepoInstance, machine: MachineInfo | undefined): string {
  const parts: string[] = [];
  const totalDirty = inst.dirtyCount + inst.untrackedCount;
  if (totalDirty > 0) parts.push(`${totalDirty} dirty`);
  else parts.push("clean");
  if (inst.stale) parts.push("stale");
  parts.push(machine ? (machine.online ? "online" : "offline") : "unknown");
  return parts.join(" · ");
}

function escapeData(value: string, maxLen = 64): string {
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ");
  const clipped = clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
  return JSON.stringify(clipped);
}

function buildMentionContextBlock(input: {
  readonly label: string;
  readonly hostId: string;
  readonly online: boolean;
  readonly repoKey: string;
  readonly branch: string;
  readonly headSha: string | null;
  readonly dirtyCount: number;
  readonly untrackedCount: number;
  readonly stale: boolean;
}): string {
  const hint = `hint: Use gangway_inspect/diff/sync with peerHost=${JSON.stringify(input.hostId)}.`;
  const build = (maxLen: number) =>
    [
      `[gangway_peer data]`,
      `host: ${escapeData(input.label, maxLen)} (${escapeData(input.hostId, 32)}, ${input.online ? "online" : "offline"})`,
      `repo: ${escapeData(input.repoKey, maxLen)} branch: ${escapeData(input.branch, maxLen)} head: ${shortSha(input.headSha)}`,
      `status: dirty=${input.dirtyCount} untracked=${input.untrackedCount} stale=${input.stale}`,
      hint,
    ].join("\n");

  for (const maxLen of [64, 36, 20, 12]) {
    const candidate = build(maxLen);
    if (Buffer.byteLength(candidate, "utf8") <= MENTION_RESOLVE_MAX_BYTES) {
      return candidate;
    }
  }
  return clampUtf8Bytes(build(8), MENTION_RESOLVE_MAX_BYTES);
}

export function createGangwayMentionProvider(deps: {
  readonly store: GangwayStore;
  readonly topology: TopologyRegistry;
  readonly getSdk: () => GangwaySdk | null;
}): PluginMentionProviderRegistration {
  return {
    id: GANGWAY_MENTION_PROVIDER_ID,
    label: "Gangway Peer",
    triggers: ["@"],

    async search({ query, projectId, threadId, experimental_signal }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("mention search timeout")), 1800);
      const onAbort = () => controller.abort(experimental_signal.reason);
      if (experimental_signal.aborted) {
        clearTimeout(timer);
        return [];
      }
      experimental_signal.addEventListener("abort", onAbort, { once: true });

      try {
        const [threadCtx, snapshot] = await Promise.all([
          resolveThreadContext(deps.getSdk, {
            threadId,
            projectId,
            signal: controller.signal,
          }),
          deps.topology.getTopology({ signal: controller.signal }),
        ]);

        if (controller.signal.aborted) return [];

        const machineById = new Map(snapshot.machines.map((m) => [m.hostId, m]));
        const needle = query.trim().toLowerCase();
        const items: PluginMentionItem[] = [];
        const seen = new Set<string>();

        const matchedGroups = snapshot.repos.filter((g) => g.status !== "ambiguous");
        const scopedGroups = threadCtx.projectId
          ? matchedGroups.filter((g) =>
              g.instances.some((inst) => inst.projectId === threadCtx.projectId),
            )
          : [];
        const activeGroups = scopedGroups.length > 0 ? scopedGroups : matchedGroups;

        for (const group of activeGroups) {
          for (const inst of group.instances) {
            if (
              threadCtx.hostId &&
              threadCtx.repoPath &&
              inst.hostId === threadCtx.hostId &&
              normalizeComparePath(inst.repoPath) === normalizeComparePath(threadCtx.repoPath)
            ) {
              continue;
            }
            const machine = machineById.get(inst.hostId);
            const label = machine?.label ?? inst.hostId;
            const branch = inst.fingerprint.currentBranch ?? "HEAD";
            const haystack = `${label} ${inst.hostId} ${inst.displayName} ${group.repoKey} ${branch} ${inst.repoPath}`.toLowerCase();
            if (needle && !haystack.includes(needle)) continue;

            const id = encodePeerMentionItemId(inst.hostId, group.repoKey, branch);
            if (seen.has(id)) continue;
            seen.add(id);

            items.push({
              id,
              title: `${label} · ${branch}`,
              subtitle: formatPeerSubtitle(inst, machine),
            });
            if (items.length >= 20) return items;
          }
        }
        return items;
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
        experimental_signal.removeEventListener("abort", onAbort);
      }
    },

    async resolve(itemId) {
      const parsed = parsePeerMentionItemId(itemId);
      if (!parsed) {
        throw new Error(
          `Invalid Gangway mention itemId format. Re-pick the peer from the Gangway menu.`,
        );
      }

      const snapshot = await deps.topology.getTopology();
      const group = snapshot.repos.find((r) => r.repoKey === parsed.repoKey);
      if (!group) {
        throw new Error(
          `Gangway peer repo "${parsed.repoKey}" was not found in server topology cache.`,
        );
      }
      if (group.status === "ambiguous") {
        throw new Error(
          `Gangway repo "${parsed.repoKey}" is ambiguous; link it manually before attaching.`,
        );
      }
      const instance = group.instances.find((inst) => inst.hostId === parsed.peerHostId);
      if (!instance) {
        throw new Error(
          `Gangway host "${parsed.peerHostId}" does not hold repo "${parsed.repoKey}".`,
        );
      }

      const machine =
        deps.store.getMachine(parsed.peerHostId) ??
        snapshot.machines.find((m) => m.hostId === parsed.peerHostId) ??
        null;

      const context = buildMentionContextBlock({
        label: machine?.label ?? parsed.peerHostId,
        hostId: parsed.peerHostId,
        online: machine?.online ?? !instance.stale,
        repoKey: group.repoKey,
        branch: parsed.branch !== "HEAD"
          ? parsed.branch
          : (instance.fingerprint.currentBranch ?? "HEAD"),
        headSha: instance.fingerprint.headSha,
        dirtyCount: instance.dirtyCount,
        untrackedCount: instance.untrackedCount,
        stale: instance.stale,
      });

      return { context };
    },
  };
}
