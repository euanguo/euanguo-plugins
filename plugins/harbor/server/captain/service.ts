/**
 * Core orchestration service for Harbor Captain lifecycle, adoption, dispatch,
 * ordered `stopAll` / `resume` / `handoff`, interaction resolution, and
 * cleanup hooks for deleted threads / finished or deleted features.
 */

import type { BbPluginApi, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";

type PendingInteraction = PluginThreadEventPayloads["interaction.pending"]["interaction"];
type PendingInteractionResolution = Parameters<
  BbPluginApi["sdk"]["threads"]["interactions"]["resolve"]
>[0]["resolution"];
import { mapConcurrent } from "../../lib/domain/concurrent.ts";
import {
  MAX_CAPTAIN_ADOPT_BATCH,
  captainDedupeKey,
  normalizeCaptainStatusText,
  sanitizeCaptainText,
  type CaptainMemberRecord,
  type CaptainPendingInteractionSummary,
  type CaptainRecord,
  type CaptainScopeKind,
  type CaptainSettings,
  type CaptainSnapshot,
} from "../../lib/domain/captain.ts";
import type { Feature, FeatureMember } from "../../lib/domain/features.ts";
import { RpcError, errorMessage } from "../../lib/domain/rpc-error.ts";
import type { CaptainResolutionPayload } from "../../lib/schemas/captain.ts";
import type { CaptainSettingsStore } from "../../lib/stores/captain-settings-store.ts";
import type { CaptainStore } from "../../lib/stores/captain-store.ts";
import type { SpawnThreadInput } from "../../lib/agent/actions.ts";
import {
  assertCaptainEnabled,
  assertClientCaller,
  assertCrewOwnership,
  assertFeatureSpawnScope,
  assertNotAdoptedArchive,
  assertSingleLayerAdopt,
  assertSingleLayerPromote,
  type CaptainCallerLike,
} from "./guards.ts";
import type { CaptainReactor } from "./reactor.ts";
import type { CaptainWakeCoalescer } from "./wake-coalescer.ts";

export interface CaptainFeaturePort {
  findFeature(featureId: string): {
    readonly feature: Feature;
    readonly members: readonly FeatureMember[];
  } | null;
  locateForThread(context: {
    readonly threadId: string;
    readonly environmentId: string | null;
    readonly path: string | null;
  }): { readonly feature: Feature } | null;
  linkThread(input: {
    readonly featureId: string;
    readonly threadId: string;
    readonly linkedBy: "user" | "agent";
  }): boolean;
  homeProjectId(feature: Feature): Promise<string | null>;
}

export interface CaptainSpawnPort {
  spawn(input: SpawnThreadInput): Promise<string | null>;
  environment(
    environmentId: string,
  ): Promise<{ readonly path: string | null; readonly projectId: string; readonly hostId: string } | null>;
}

export interface CaptainServiceDeps {
  readonly bb: BbPluginApi;
  readonly store: CaptainStore;
  readonly settingsStore: CaptainSettingsStore;
  readonly coalescer: CaptainWakeCoalescer;
  readonly getReactor: () => CaptainReactor;
  readonly features: CaptainFeaturePort;
  readonly spawnPort: CaptainSpawnPort;
  readonly publish: () => void;
  readonly now?: () => number;
}

function summarizePendingInteraction(
  crewThreadId: string,
  crewTitle: string | null,
  interaction: PendingInteraction,
): CaptainPendingInteractionSummary {
  const originKind = interaction.origin?.kind;
  const payload = interaction.payload;

  if (originKind === "plugin" || payload.kind === "plugin") {
    return {
      interactionId: interaction.id,
      crewThreadId,
      crewTitle,
      kind: "unsupported",
      createdAt: interaction.createdAt,
      reason: null,
      command: null,
      subjectKind: "plugin",
      availableDecisions: [],
      questions: [],
      unsupportedReason: "Plugin interactions must be opened in the crew thread.",
    };
  }

  if (payload.kind === "approval") {
    const command = payload.subject.kind === "command" ? payload.subject.command : null;
    return {
      interactionId: interaction.id,
      crewThreadId,
      crewTitle,
      kind: "approval",
      createdAt: interaction.createdAt,
      reason: payload.reason,
      command: command ? sanitizeCaptainText(command, 400) : null,
      subjectKind: payload.subject.kind,
      availableDecisions: [...payload.availableDecisions],
      questions: [],
      unsupportedReason: null,
    };
  }

  if (payload.kind === "user_question") {
    return {
      interactionId: interaction.id,
      crewThreadId,
      crewTitle,
      kind: "user_question",
      createdAt: interaction.createdAt,
      reason: null,
      command: null,
      subjectKind: null,
      availableDecisions: [],
      questions: payload.questions.map((question) => ({
        id: question.id,
        prompt: question.prompt,
        allowFreeText: question.allowFreeText,
        multiSelect: question.multiSelect,
        required: question.required,
        options: (question.options ?? []).map((opt) => ({
          label: opt.label,
          value: opt.value,
          ...(opt.description === undefined ? {} : { description: opt.description }),
        })),
      })),
      unsupportedReason: null,
    };
  }

  return {
    interactionId: interaction.id,
    crewThreadId,
    crewTitle,
    kind: "unsupported",
    createdAt: interaction.createdAt,
    reason: null,
    command: null,
    subjectKind: payload.kind,
    availableDecisions: [],
    questions: [],
    unsupportedReason: `Custom interaction payload "${payload.kind}" must be answered in the crew thread.`,
  };
}

function buildSdkResolution(
  interaction: PendingInteraction,
  resolution: CaptainResolutionPayload,
): PendingInteractionResolution {
  if (interaction.origin?.kind === "plugin" || interaction.payload.kind === "plugin") {
    throw new RpcError(
      "blocked",
      "Plugin-owned interactions cannot be resolved through Captain. Open the crew thread in split view.",
    );
  }
  if (interaction.payload.kind !== "approval" && interaction.payload.kind !== "user_question") {
    throw new RpcError(
      "blocked",
      `Unsupported interaction payload "${interaction.payload.kind}". Open the crew thread in split view.`,
    );
  }
  if (interaction.payload.kind === "approval") {
    if (resolution.kind !== "approval") {
      throw new RpcError("invalid", "This interaction expects an approval decision.");
    }
    if (!interaction.payload.availableDecisions.includes(resolution.decision)) {
      throw new RpcError(
        "blocked",
        `Decision "${resolution.decision}" is not in availableDecisions (${interaction.payload.availableDecisions.join(", ")}).`,
      );
    }
    if (resolution.decision === "deny") {
      return { decision: "deny" };
    }
    const subject = interaction.payload.subject;
    const grantedPermissions =
      subject.kind === "permission_grant"
        ? subject.permissions
        : resolution.decision === "allow_for_session" &&
            (subject.kind === "command" || subject.kind === "file_change")
          ? subject.sessionGrant
          : null;
    return {
      decision: resolution.decision,
      grantedPermissions: grantedPermissions ?? null,
    };
  }
  if (resolution.kind !== "user_question") {
    throw new RpcError("invalid", "This interaction expects user_question answers.");
  }
  return {
    kind: "user_answer",
    answers: resolution.answers,
  };
}

export function createCaptainService(deps: CaptainServiceDeps) {
  const { bb, store, settingsStore, coalescer, getReactor, features, spawnPort, publish } = deps;
  const now = deps.now ?? (() => Date.now());

  const inFlightSpawns = new Map<string, number>();

  const snapshot = (): CaptainSnapshot => ({
    settings: settingsStore.current(),
    captains: store.listCaptains(),
    members: store.listMembers(),
    pendingCounts: getReactor().getPendingCounts(),
    recentWakeLogs: store.listWakeLogs(undefined, 50),
  });

  const getSettings = (): Promise<CaptainSettings> => settingsStore.get();

  const updateSettings = async (patch: Partial<CaptainSettings>): Promise<CaptainSettings> => {
    const next = await settingsStore.patch(patch);
    if (!next.enabled || next.wakeMode === "manual") {
      coalescer.cancelAll();
    }
    getReactor().syncActiveCrewSet();
    publish();
    return next;
  };

  const readThreadLocation = async (threadId: string) => {
    const getFn = bb.sdk.threads?.get;
    if (typeof getFn !== "function") return null;
    const thread = await getFn({ threadId });
    const environmentId =
      "environmentId" in thread && typeof thread.environmentId === "string"
        ? thread.environmentId
        : null;
    const parentThreadId =
      typeof thread.parentThreadId === "string" ? thread.parentThreadId : null;
    const envPath =
      environmentId === null
        ? null
        : ((await spawnPort.environment(environmentId).catch(() => null))?.path ?? null);
    return { thread, environmentId, parentThreadId, envPath };
  };

  const ensureFeatureThreadLinked = (
    featureId: string,
    threadId: string,
    loc: Awaited<ReturnType<typeof readThreadLocation>>,
  ): void => {
    // Auto-link external Feature Captain threads so Feature Hub and CaptainPanel
    // stay visible, without overwriting an existing link to a different feature.
    const located = features.locateForThread({
      threadId,
      environmentId: loc?.environmentId ?? null,
      path: loc?.envPath ?? null,
    });
    if (located !== null) return;
    features.linkThread({ featureId, threadId, linkedBy: "user" });
  };

  const promote = async (input: {
    readonly threadId: string;
    readonly scopeKind: CaptainScopeKind;
    readonly featureId?: string | null;
    readonly maxConcurrency?: number;
  }): Promise<CaptainRecord> => {
    const settings = settingsStore.current();
    assertCaptainEnabled(settings);

    const loc = await readThreadLocation(input.threadId).catch((error: unknown) => {
      throw new RpcError(
        "unavailable",
        `Could not verify parent lineage for thread ${input.threadId}: ${errorMessage(error, "threads.get failed")}`,
      );
    });
    assertSingleLayerPromote(store, input.threadId, loc?.parentThreadId ?? null);

    let featureId: string | null = null;
    if (input.scopeKind === "feature") {
      featureId = input.featureId?.trim() || null;
      if (featureId === null) {
        throw new RpcError("invalid", "Feature Captain requires a featureId.");
      }
      if (features.findFeature(featureId) === null) {
        throw new RpcError("not-found", `Feature "${featureId}" was not found.`);
      }
    }

    const record = store.promote({
      threadId: input.threadId,
      scopeKind: input.scopeKind,
      featureId,
      maxConcurrency: input.maxConcurrency ?? settings.maxConcurrency,
      now: now(),
    });
    if (featureId !== null) {
      ensureFeatureThreadLinked(featureId, input.threadId, loc);
    }
    getReactor().syncActiveCrewSet();
    publish();
    return record;
  };

  const demote = (threadId: string): CaptainRecord | undefined => {
    coalescer.cancel(threadId);
    const updated = store.demote(threadId, now());
    if (updated !== undefined) {
      getReactor().syncActiveCrewSet();
      publish();
    }
    return updated;
  };

  const pause = (threadId: string, reason?: string | null): CaptainRecord | undefined => {
    coalescer.cancel(threadId);
    const updated = store.pause(threadId, reason ?? "paused", { now: now() });
    if (updated !== undefined) publish();
    return updated;
  };

  const resume = (threadId: string): CaptainRecord | undefined => {
    const updated = store.resume(threadId, now());
    if (updated !== undefined && updated.state === "active") {
      coalescer.resetBackoff(threadId);
      publish();
      if (store.countUndelivered(threadId) > 0) {
        const kinds = store
          .listInbox(threadId, { onlyUndelivered: true, limit: 20 })
          .map((row) => row.kind);
        coalescer.schedule(threadId, kinds);
      }
    }
    return updated;
  };

  const adoptThreads = (input: {
    readonly captainThreadId: string;
    readonly crewThreadIds: readonly string[];
  }): {
    readonly adopted: string[];
    readonly skipped: { threadId: string; reason: string }[];
  } => {
    assertCaptainEnabled(settingsStore.current());
    const captain = store.getCaptain(input.captainThreadId);
    if (captain === undefined || captain.state === "demoted") {
      throw new RpcError("not-found", `Captain "${input.captainThreadId}" is not active or paused.`);
    }
    const uniqueIds = [...new Set(input.crewThreadIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0 || uniqueIds.length > MAX_CAPTAIN_ADOPT_BATCH) {
      throw new RpcError(
        "invalid",
        `adoptThreads accepts between 1 and ${MAX_CAPTAIN_ADOPT_BATCH} thread ids.`,
      );
    }

    const timestamp = now();
    const adopted: string[] = [];
    const skipped: { threadId: string; reason: string }[] = [];

    for (const crewThreadId of uniqueIds) {
      try {
        assertSingleLayerAdopt(store, input.captainThreadId, crewThreadId);
        // Never mutate parentThreadId, workspace affiliation, or pinned state on adopted threads.
        const member = store.addOrAdoptMember({
          captainThreadId: input.captainThreadId,
          crewThreadId,
          origin: "adopted",
          now: timestamp,
        });
        store.enqueueInbox({
          captainThreadId: input.captainThreadId,
          crewThreadId,
          crewEpoch: member.epoch,
          kind: "taken",
          dedupeKey: captainDedupeKey(input.captainThreadId, crewThreadId, member.epoch, "taken"),
          payloadJson: JSON.stringify({ origin: "adopted", epoch: member.epoch }),
          occurredAt: timestamp,
        });
        adopted.push(crewThreadId);
      } catch (error) {
        skipped.push({
          threadId: crewThreadId,
          reason: errorMessage(error, "Cannot adopt thread"),
        });
      }
    }

    if (adopted.length > 0) {
      getReactor().syncActiveCrewSet();
      publish();
      coalescer.schedule(input.captainThreadId, ["taken"]);
    }
    return { adopted, skipped };
  };

  const releaseCrew = (input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
  }): CaptainMemberRecord => {
    const member = assertCrewOwnership(store, input.captainThreadId, input.crewThreadId);
    const timestamp = now();
    store.setMemberState(input.crewThreadId, "released", timestamp);
    store.enqueueInbox({
      captainThreadId: input.captainThreadId,
      crewThreadId: input.crewThreadId,
      crewEpoch: member.epoch,
      kind: "given_back",
      dedupeKey: captainDedupeKey(
        input.captainThreadId,
        input.crewThreadId,
        member.epoch,
        `released:${timestamp}`,
      ),
      payloadJson: JSON.stringify({ reason: "released", origin: member.origin }),
      occurredAt: timestamp,
    });
    getReactor().syncActiveCrewSet();
    publish();
    coalescer.schedule(input.captainThreadId, ["given_back"]);
    return store.getMember(input.crewThreadId) ?? member;
  };

  const dispatchCrew = async (input: {
    readonly captainThreadId: string;
    readonly mode: "spawn" | "send";
    readonly prompt: string;
    readonly title?: string;
    readonly crewThreadId?: string;
    readonly projectId?: string;
    readonly environmentId?: string;
    readonly directory?: string;
    readonly providerId?: string;
    readonly model?: string;
    readonly reasoningLevel?: string;
  }): Promise<{ readonly threadId: string | null; readonly delivery: "spawned" | "sent" | "queued" }> => {
    assertCaptainEnabled(settingsStore.current());
    const captain = store.getCaptain(input.captainThreadId);
    if (captain === undefined || captain.state === "demoted") {
      throw new RpcError("not-found", `Captain "${input.captainThreadId}" is not active or paused.`);
    }

    if (input.mode === "send") {
      const targetId = input.crewThreadId?.trim();
      if (!targetId) {
        throw new RpcError("invalid", "dispatch mode=\"send\" requires crewThreadId.");
      }
      assertCrewOwnership(store, input.captainThreadId, targetId);
      const sent = await bb.sdk.threads.send({
        threadId: targetId,
        mode: "auto",
        senderThreadId: input.captainThreadId,
        input: [{ type: "text", text: input.prompt, mentions: [] }],
      });
      return {
        threadId: targetId,
        delivery: sent.delivery === "queued" ? "queued" : "sent",
      };
    }

    // mode === "spawn": reserve concurrency slot before awaiting spawnPort.spawn.
    const activeCount = store.listMembers(input.captainThreadId, ["active"]).length;
    const reserved = inFlightSpawns.get(input.captainThreadId) ?? 0;
    if (activeCount + reserved >= captain.maxConcurrency) {
      throw new RpcError(
        "blocked",
        `Captain "${input.captainThreadId}" is at maxConcurrency (${activeCount + reserved}/${captain.maxConcurrency}). Release or finish a crew thread before spawning another.`,
      );
    }

    let spawnEnvironment: SpawnThreadInput["environment"] | undefined;
    let projectId = input.projectId?.trim() || "";
    let resolvedTargetPath: string | null = null;

    if (captain.scopeKind === "feature" && captain.featureId !== null) {
      const found = features.findFeature(captain.featureId);
      if (found === null) {
        throw new RpcError("not-found", `Bound feature "${captain.featureId}" no longer exists.`);
      }
      const allowedRoots = [
        ...(found.feature.rootPath ? [found.feature.rootPath] : []),
        ...(found.feature.draftRootPath ? [found.feature.draftRootPath] : []),
        ...found.members
          .filter((member) => member.role !== "ref")
          .map((member) => member.path),
      ];
      const forbiddenRoots = found.members
        .filter((member) => member.role === "ref")
        .map((member) => member.path);
      const homeProjectId = await features.homeProjectId(found.feature);
      const allowedProjectIds = homeProjectId ? [homeProjectId] : [];

      if (input.environmentId !== undefined) {
        const env = await spawnPort.environment(input.environmentId);
        if (env === null) {
          throw new RpcError("not-found", `Environment "${input.environmentId}" was not found.`);
        }
        resolvedTargetPath = env.path;
        projectId = projectId || env.projectId;
        spawnEnvironment = { type: "reuse", environmentId: input.environmentId };
      } else if (input.directory !== undefined) {
        const member = found.members.find((candidate) => candidate.directory === input.directory);
        if (member === undefined) {
          throw new RpcError(
            "not-found",
            `Repository folder "${input.directory}" is not in feature "${found.feature.name}".`,
          );
        }
        if (member.role === "ref") {
          throw new RpcError(
            "blocked",
            `"${input.directory}" is a read-only reference repository.`,
          );
        }
        if (found.feature.hostId === null) {
          throw new RpcError("unavailable", "Bound feature has no host machine yet.");
        }
        resolvedTargetPath = member.path;
        projectId = projectId || homeProjectId || "";
        spawnEnvironment = {
          type: "host",
          hostId: found.feature.hostId,
          workspace: { type: "unmanaged", path: member.path },
        };
      } else if (found.feature.rootPath !== null && found.feature.hostId !== null) {
        resolvedTargetPath = found.feature.rootPath;
        projectId = projectId || homeProjectId || "";
        spawnEnvironment = {
          type: "host",
          hostId: found.feature.hostId,
          workspace: { type: "unmanaged", path: found.feature.rootPath },
        };
      }

      assertFeatureSpawnScope({
        featureName: found.feature.name,
        allowedRoots,
        forbiddenRoots,
        allowedProjectIds,
        targetPath: resolvedTargetPath,
        targetProjectId: projectId || null,
      });
    } else if (input.environmentId !== undefined) {
      const env = await spawnPort.environment(input.environmentId);
      if (env === null) {
        throw new RpcError("not-found", `Environment "${input.environmentId}" was not found.`);
      }
      projectId = projectId || env.projectId;
      spawnEnvironment = { type: "reuse", environmentId: input.environmentId };
    }

    if (projectId.length === 0) {
      throw new RpcError("invalid", "dispatch mode=\"spawn\" requires projectId or environmentId.");
    }

    // Re-check reservation synchronously right before entering spawnPort.spawn.
    const latestActive = store.listMembers(input.captainThreadId, ["active"]).length;
    const latestReserved = inFlightSpawns.get(input.captainThreadId) ?? 0;
    if (latestActive + latestReserved >= captain.maxConcurrency) {
      throw new RpcError(
        "blocked",
        `Captain "${input.captainThreadId}" is at maxConcurrency (${latestActive + latestReserved}/${captain.maxConcurrency}).`,
      );
    }
    inFlightSpawns.set(input.captainThreadId, latestReserved + 1);
    let spawnedId: string | null;
    try {
      spawnedId = await spawnPort.spawn({
        projectId,
        prompt: input.prompt,
        ...(input.title === undefined ? {} : { title: input.title }),
        parentThreadId: input.captainThreadId,
        parentNotifications: "off",
        ...(spawnEnvironment === undefined ? {} : { environment: spawnEnvironment }),
        ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.reasoningLevel === undefined ? {} : { reasoningLevel: input.reasoningLevel }),
      });
    } finally {
      const remaining = (inFlightSpawns.get(input.captainThreadId) ?? 1) - 1;
      if (remaining <= 0) inFlightSpawns.delete(input.captainThreadId);
      else inFlightSpawns.set(input.captainThreadId, remaining);
    }
    if (spawnedId === null) {
      throw new RpcError("unavailable", "bb did not return a thread id for the spawned crew thread.");
    }
    const postCaptain = store.getCaptain(input.captainThreadId);
    if (postCaptain === undefined || postCaptain.state === "demoted") {
      throw new RpcError(
        "conflict",
        `Captain "${input.captainThreadId}" was demoted while spawning ${spawnedId}.`,
      );
    }

    store.addOrAdoptMember({
      captainThreadId: input.captainThreadId,
      crewThreadId: spawnedId,
      origin: "spawned",
      now: now(),
    });
    getReactor().syncActiveCrewSet();
    publish();
    return { threadId: spawnedId, delivery: "spawned" };
  };

  const controlCrew = async (input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly action: "stop" | "release" | "archive";
  }): Promise<{ readonly ok: boolean; readonly message: string }> => {
    const member = assertCrewOwnership(store, input.captainThreadId, input.crewThreadId);
    if (input.action === "release") {
      releaseCrew({
        captainThreadId: input.captainThreadId,
        crewThreadId: input.crewThreadId,
      });
      return {
        ok: true,
        message: `Released ${input.crewThreadId} from captain ${input.captainThreadId}.`,
      };
    }
    if (input.action === "stop") {
      await bb.sdk.threads.stop({ threadId: input.crewThreadId });
      return { ok: true, message: `Stopped crew thread ${input.crewThreadId}.` };
    }
    assertNotAdoptedArchive(member);
    await bb.sdk.threads.archive({ threadId: input.crewThreadId });
    store.setMemberState(input.crewThreadId, "archived", now());
    getReactor().syncActiveCrewSet();
    publish();
    return { ok: true, message: `Archived spawned crew thread ${input.crewThreadId}.` };
  };

  /**
   * Ordered emergency stop: persist paused + `user_stopped` + timestamp and
   * cancel timer BEFORE stopping crew so settled events cannot wake captain.
   */
  const stopAll = async (captainThreadId: string): Promise<{
    readonly stopped: string[];
    readonly failed: { threadId: string; message: string }[];
  }> => {
    const captain = store.getCaptain(captainThreadId);
    if (captain === undefined || captain.state === "demoted") {
      throw new RpcError("not-found", `Captain "${captainThreadId}" is not active or paused.`);
    }
    const timestamp = now();
    store.pause(captainThreadId, "user_stopped", { lastStoppedAt: timestamp, now: timestamp });
    coalescer.cancel(captainThreadId);
    publish();

    const activeMembers = store.listMembers(captainThreadId, ["active"]);
    const outcomes = await mapConcurrent(activeMembers, 4, async (member) => {
      try {
        await bb.sdk.threads.stop({ threadId: member.crewThreadId });
        return { threadId: member.crewThreadId, ok: true as const, message: "" };
      } catch (error) {
        return {
          threadId: member.crewThreadId,
          ok: false as const,
          message: errorMessage(error, "stop failed"),
        };
      }
    });

    const stopped: string[] = [];
    const failed: { threadId: string; message: string }[] = [];
    for (const outcome of outcomes) {
      if (outcome.ok) stopped.push(outcome.threadId);
      else failed.push({ threadId: outcome.threadId, message: outcome.message });
    }
    return { stopped, failed };
  };

  /**
   * Ordered handoff: cancel old timer -> transactional demote-then-insert and
   * transfer members/inbox -> best-effort reparent spawned crew outside txn,
   * downgrading failed reparents to `adopted` so archiving old captain cannot
   * cascade into active crew.
   */
  const handoff = async (input: {
    readonly oldCaptainId: string;
    readonly newCaptainId: string;
  }): Promise<{
    readonly newCaptain: CaptainRecord;
    readonly reparented: string[];
    readonly downgradedToAdopted: string[];
    readonly warnings: string[];
  }> => {
    assertCaptainEnabled(settingsStore.current());
    const newLoc = await readThreadLocation(input.newCaptainId).catch((error: unknown) => {
      throw new RpcError(
        "unavailable",
        `Could not verify parent lineage for target captain ${input.newCaptainId}: ${errorMessage(error, "threads.get failed")}`,
      );
    });
    assertSingleLayerPromote(store, input.newCaptainId, newLoc?.parentThreadId ?? null);

    coalescer.cancel(input.oldCaptainId);
    const timestamp = now();
    const { newCaptain, spawnedCrewIds } = store.handoffTransaction({
      oldCaptainId: input.oldCaptainId,
      newCaptainId: input.newCaptainId,
      now: timestamp,
    });

    if (newCaptain.scopeKind === "feature" && newCaptain.featureId !== null) {
      ensureFeatureThreadLinked(newCaptain.featureId, input.newCaptainId, newLoc);
    }

    const reparented: string[] = [];
    const downgradedToAdopted: string[] = [];
    const warnings: string[] = [];

    const updateFn = bb.sdk.threads?.update;
    for (const crewId of spawnedCrewIds) {
      if (typeof updateFn !== "function") {
        store.setMemberOrigin(crewId, "adopted", now());
        downgradedToAdopted.push(crewId);
        warnings.push(`Could not reparent ${crewId} (threads.update unavailable); downgraded to adopted.`);
        continue;
      }
      try {
        await updateFn({ threadId: crewId, parentThreadId: input.newCaptainId });
        reparented.push(crewId);
      } catch (error) {
        store.setMemberOrigin(crewId, "adopted", now());
        downgradedToAdopted.push(crewId);
        warnings.push(
          `Could not reparent ${crewId} (${errorMessage(error, "update failed")}); downgraded to adopted.`,
        );
      }
    }

    getReactor().syncActiveCrewSet();
    publish();
    return { newCaptain, reparented, downgradedToAdopted, warnings };
  };

  const listPendingInteractions = async (
    captainThreadId: string,
  ): Promise<CaptainPendingInteractionSummary[]> => {
    const captain = store.getCaptain(captainThreadId);
    if (captain === undefined || captain.state === "demoted") {
      throw new RpcError("not-found", `Captain "${captainThreadId}" is not active or paused.`);
    }
    const listFn = bb.sdk.threads?.interactions?.list;
    if (typeof listFn !== "function") return [];

    const members = store.listMembers(captainThreadId, ["active"]);
    const rows = await mapConcurrent(members, 4, async (member) => {
      try {
        const items = await listFn({ threadId: member.crewThreadId });
        const title =
          typeof bb.sdk.threads?.get === "function"
            ? ((await bb.sdk.threads.get({ threadId: member.crewThreadId }).catch(() => null))?.title ?? null)
            : null;
        return items
          .filter((item) => item.status === "pending")
          .map((item) => summarizePendingInteraction(member.crewThreadId, title, item));
      } catch {
        return [] as CaptainPendingInteractionSummary[];
      }
    });
    return rows.flat().sort((a, b) => a.createdAt - b.createdAt);
  };

  const resolveInteraction = async (input: {
    readonly caller: CaptainCallerLike | undefined;
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly interactionId: string;
    readonly resolution: CaptainResolutionPayload;
  }): Promise<{ readonly ok: boolean; readonly interactionId: string }> => {
    assertClientCaller(input.caller);
    assertCrewOwnership(store, input.captainThreadId, input.crewThreadId);
    const interactionsArea = bb.sdk.threads?.interactions;
    if (
      typeof interactionsArea?.get !== "function" ||
      typeof interactionsArea?.resolve !== "function"
    ) {
      throw new RpcError("unavailable", "Thread interactions API is unavailable.");
    }
    const interaction = await interactionsArea.get({
      threadId: input.crewThreadId,
      interactionId: input.interactionId,
    });
    const sdkResolution = buildSdkResolution(interaction, input.resolution);
    await interactionsArea.resolve({
      threadId: input.crewThreadId,
      interactionId: input.interactionId,
      resolution: sdkResolution,
    });
    await getReactor().refreshPendingCountForCrew(input.captainThreadId, input.crewThreadId);
    publish();
    return { ok: true, interactionId: input.interactionId };
  };

  const setStatus = (captainThreadId: string, statusText: string): CaptainRecord => {
    const captain = store.getCaptain(captainThreadId);
    if (captain === undefined || captain.state === "demoted") {
      throw new RpcError("not-found", `Captain "${captainThreadId}" is not active or paused.`);
    }
    const updated = store.updateStatus(captainThreadId, normalizeCaptainStatusText(statusText), now());
    if (updated === undefined) {
      throw new RpcError("unavailable", "Could not update captain status.");
    }
    publish();
    return updated;
  };

  const handleThreadDeleted = (threadId: string): void => {
    const timestamp = now();
    let changed = false;
    const asCaptain = store.getCaptain(threadId);
    if (asCaptain !== undefined && asCaptain.state !== "demoted") {
      coalescer.cancel(threadId);
      store.demote(threadId, timestamp);
      changed = true;
    }
    const asMember = store.getMember(threadId);
    if (asMember !== undefined && asMember.state === "active") {
      store.setMemberState(threadId, "released", timestamp);
      store.dropUndeliveredForCrew(threadId);
      changed = true;
    }
    if (changed) {
      getReactor().syncActiveCrewSet();
      publish();
    }
  };

  const demoteCaptainsForFeature = (featureId: string): void => {
    const timestamp = now();
    let changed = false;
    for (const captain of store.listCaptains(["active", "paused"])) {
      if (captain.scopeKind !== "feature" || captain.featureId !== featureId) continue;
      coalescer.cancel(captain.threadId);
      store.demote(captain.threadId, timestamp);
      changed = true;
    }
    if (changed) {
      getReactor().syncActiveCrewSet();
      publish();
    }
  };

  const handleFeatureArchived = (featureId: string): void => {
    demoteCaptainsForFeature(featureId);
  };

  const handleFeatureDeleted = (featureId: string): void => {
    demoteCaptainsForFeature(featureId);
  };

  return {
    snapshot,
    getSettings,
    updateSettings,
    promote,
    demote,
    pause,
    resume,
    adoptThreads,
    releaseCrew,
    dispatchCrew,
    controlCrew,
    stopAll,
    handoff,
    listPendingInteractions,
    resolveInteraction,
    setStatus,
    handleThreadDeleted,
    handleFeatureArchived,
    handleFeatureDeleted,
    isActiveCaptain: (threadId: string): boolean => {
      const captain = store.getCaptain(threadId);
      return captain !== undefined && captain.state === "active";
    },
    getCaptain: (threadId: string): CaptainRecord | undefined => store.getCaptain(threadId),
  };
}

export type CaptainService = ReturnType<typeof createCaptainService>;
