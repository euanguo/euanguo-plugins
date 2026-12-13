import { randomUUID } from "node:crypto";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";

export const BB_ANTIGRAVITY_AUTH_EPOCH_ENV = "BB_ANTIGRAVITY_AUTH_EPOCH";

const CLI_NAME = "antigravity-pro";

export interface AuthReloadRegistrationOptions {
  providerId: string;
  onReload?: (hostId?: string) => void;
}

interface ReloadRecord {
  seq: number;
  epoch: number;
  marker: string;
}

async function resolveTargetHost(
  bb: BbPluginApi,
  hostArg: string | undefined,
): Promise<{ id: string; name: string } | undefined> {
  if (hostArg === undefined) return undefined;
  const trimmed = hostArg.trim();
  if (!trimmed) {
    throw new PluginCliError("Host selector cannot be blank.", {
      code: "invalid_host",
      hint: "Pass a host ID or exact host name, or omit --host to target all hosts.",
    });
  }
  const listHosts = bb.sdk?.hosts?.list;
  if (!listHosts) {
    throw new PluginCliError(
      "Cannot resolve --host because host listing is unavailable.",
      {
        code: "host_lookup_unavailable",
      },
    );
  }
  const hosts = await listHosts();
  const byId = hosts.find((host) => host.id === trimmed);
  if (byId) return { id: byId.id, name: byId.name };
  const byName = hosts.filter((host) => host.name === trimmed);
  if (byName.length === 1) return { id: byName[0].id, name: byName[0].name };
  if (byName.length > 1) {
    throw new PluginCliError(
      `Host name "${trimmed}" matched multiple machines (${byName
        .map((h) => h.id)
        .join(", ")}).`,
      { code: "ambiguous_host", hint: "Pass the host ID instead." },
    );
  }
  throw new PluginCliError(`Unknown host "${trimmed}".`, {
    code: "unknown_host",
    hint: "Run `bb machine list` to view connected host IDs and names.",
  });
}

/**
 * Coordinates graceful session reloads after a user switches Google accounts in `agy`
 * (`/logout` + `agy acp --login`).
 *
 * Never reads or stores credentials. Bumping the non-secret unique marker changes the
 * contributed `BB_ANTIGRAVITY_AUTH_EPOCH` env var on the next `turn/start`, causing BB's
 * shared ACP bridge to spawn a fresh `agy acp` process and restore the existing conversation
 * without interrupting in-flight turns (mid-turn `turn/steer` pins the active turn's marker
 * in `host.ts`).
 */
export function registerAntigravityAuthReload(
  bb: BbPluginApi,
  options: AuthReloadRegistrationOptions,
): {
  getMarker(hostId?: string): string | null;
  reload(hostId?: string): ReloadRecord;
} {
  let seq = 0;
  let globalReload: ReloadRecord | null = null;
  const hostReloads = new Map<string, ReloadRecord>();

  const nextRecord = (previousEpoch: number): ReloadRecord => {
    const epoch = previousEpoch + 1;
    seq += 1;
    return { seq, epoch, marker: `${epoch}-${randomUUID().slice(0, 8)}` };
  };

  const activeForHost = (hostId?: string): ReloadRecord | null => {
    const hostRecord = hostId ? hostReloads.get(hostId) ?? null : null;
    if (hostRecord && (!globalReload || hostRecord.seq > globalReload.seq)) {
      return hostRecord;
    }
    return globalReload;
  };

  const reload = (hostId?: string): ReloadRecord => {
    const current = activeForHost(hostId);
    const record = nextRecord(current?.epoch ?? 0);
    if (hostId) {
      hostReloads.set(hostId, record);
    } else {
      globalReload = record;
    }
    options.onReload?.(hostId);
    return record;
  };

  if (bb.providers?.experimental_contributeEnv) {
    bb.providers.experimental_contributeEnv(options.providerId, (context) => {
      const active = activeForHost(context.hostId);
      if (!active) return [];
      return [
        {
          name: BB_ANTIGRAVITY_AUTH_EPOCH_ENV,
          value: active.marker,
          reason: "Reload Antigravity sessions after switching accounts",
        },
      ];
    });
  }

  if (bb.cli?.register) {
    bb.cli.register(
      defineCli({
        name: CLI_NAME,
        summary: "Manage Antigravity CLI sessions after switching accounts",
        description:
          "After signing out of one Google account and signing into another in agy (/logout then agy acp --login), run `bb antigravity-pro reload-auth` so already-loaded BB threads pick up the new sign-in on their next turn without losing conversation history.",
        commands: {
          "reload-auth": cliCommand({
            summary:
              "Reload active Antigravity sessions on their next turn and clear the usage cache",
            options: {
              host: {
                type: "string",
                description:
                  "Restrict reload and usage cache invalidation to one host ID or exact name.",
              },
              json: {
                type: "boolean",
                description: "Print machine-readable JSON output.",
              },
            },
            async run({ options: cliOptions }) {
              const targetHost = await resolveTargetHost(bb, cliOptions.host);
              const record = reload(targetHost?.id);
              const payload = {
                ok: true,
                epoch: record.epoch,
                marker: record.marker,
                hostId: targetHost?.id ?? null,
                hostName: targetHost?.name ?? null,
                envVar: BB_ANTIGRAVITY_AUTH_EPOCH_ENV,
                usageCacheCleared: true,
                nextStep:
                  "Existing loaded Antigravity threads will rebuild and require restoring their existing conversation under the newly signed-in agy account on their next turn (in-flight turns and mid-turn steers keep the current worker).",
              };
              if (cliOptions.json) {
                return {
                  exitCode: 0,
                  stdout: `${JSON.stringify(payload, null, 2)}\n`,
                };
              }
              const scope = targetHost
                ? ` on host ${targetHost.name} (${targetHost.id})`
                : " across all hosts";
              return {
                exitCode: 0,
                stdout:
                  `Antigravity auth reload epoch advanced to ${record.epoch} (${record.marker})${scope} and usage cache cleared.\n` +
                  "Loaded Antigravity threads will rebuild and restore their existing conversation with the new agy account on their next turn (in-flight turns finish uninterrupted).\n",
              };
            },
          }),
          status: cliCommand({
            summary: "Show the current Antigravity auth reload marker",
            options: {
              host: {
                type: "string",
                description:
                  "Inspect the active reload marker for one host ID or exact name.",
              },
              json: {
                type: "boolean",
                description: "Print machine-readable JSON output.",
              },
            },
            async run({ options: cliOptions }) {
              const targetHost = await resolveTargetHost(bb, cliOptions.host);
              const active = activeForHost(targetHost?.id);
              const hostMarkers = Object.fromEntries(
                [...hostReloads.entries()].map(([id, rec]) => [id, rec.marker]),
              );
              const payload = {
                ok: true,
                epoch: active?.epoch ?? 0,
                marker: active?.marker ?? null,
                hostId: targetHost?.id ?? null,
                activeEnvContribution: active
                  ? { [BB_ANTIGRAVITY_AUTH_EPOCH_ENV]: active.marker }
                  : {},
                ...(targetHost ? {} : { hostMarkers }),
              };
              if (cliOptions.json) {
                return {
                  exitCode: 0,
                  stdout: `${JSON.stringify(payload, null, 2)}\n`,
                };
              }
              const scope = targetHost
                ? ` for host ${targetHost.name} (${targetHost.id})`
                : "";
              const hostSummary =
                !targetHost && hostReloads.size > 0
                  ? ` Host-scoped markers: ${[...hostReloads.entries()]
                      .map(([id, rec]) => `${id}=${rec.marker}`)
                      .join(", ")}.`
                  : "";
              return {
                exitCode: 0,
                stdout: active
                  ? `Antigravity auth reload epoch${scope}: ${active.epoch} (${BB_ANTIGRAVITY_AUTH_EPOCH_ENV}=${active.marker})${hostSummary}\n`
                  : hostReloads.size > 0 && !targetHost
                    ? `Antigravity auth reload: host-scoped markers active (${[
                        ...hostReloads.entries(),
                      ]
                        .map(([id, rec]) => `${id}=${rec.marker}`)
                        .join(", ")})\n`
                    : `Antigravity auth reload epoch${scope}: 0 (default; no reload triggered since BB started)\n`,
              };
            },
          }),
        },
      }),
    );
  }

  return {
    getMarker: (hostId?: string) => activeForHost(hostId)?.marker ?? null,
    reload,
  };
}
