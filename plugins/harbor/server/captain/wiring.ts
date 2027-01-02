/**
 * Assembles the Harbor Captain subsystem: stores, coalescer, reactor, service,
 * agent tools port, startup reconciliation, and RPC handlers.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
import type { AgentAccessTier } from "../../lib/domain/constants.ts";
import { captainToolsForSession } from "../../lib/domain/captain.ts";
import { buildCaptainRoleInstructions } from "../../lib/domain/captain-tools.ts";
import { SIDEBAR_CHANNEL } from "../../lib/realtime-channels.ts";
import { createCaptainSettingsStore } from "../../lib/stores/captain-settings-store.ts";
import { createCaptainStore } from "../../lib/stores/captain-store.ts";
import { captainHandlers } from "../rpc/captain.ts";
import { registerStartupPrimeService } from "../startup-prime.ts";
import type { CaptainReactor } from "./reactor.ts";
import { createCaptainReactor } from "./reactor.ts";
import {
  createCaptainService,
  type CaptainFeaturePort,
  type CaptainSpawnPort,
} from "./service.ts";
import { registerCaptainTools } from "./tools.ts";
import {
  createCaptainWakeCoalescer,
  type CaptainWakeLifecyclePort,
} from "./wake-coalescer.ts";

import type { CaptainAgentPort } from "../../lib/agent/wire.ts";
export type { CaptainAgentPort };

export function wireCaptain(input: {
  readonly bb: BbPluginApi;
  readonly db: Database.Database;
  readonly getTier: () => AgentAccessTier;
  readonly lifecycle: CaptainWakeLifecyclePort;
  readonly features: CaptainFeaturePort;
  readonly spawnPort: CaptainSpawnPort;
}) {
  const { bb, db, getTier, lifecycle, features, spawnPort } = input;
  const settingsStore = createCaptainSettingsStore(bb);
  const store = createCaptainStore(db);

  const publish = (): void => {
    bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["captain"] });
    bb.rpc?.experimental_invalidate?.(["captain"]);
  };

  const coalescer = createCaptainWakeCoalescer({
    bb,
    store,
    settingsStore,
    lifecycle,
    onStateChange: publish,
  });

  let reactorRef: CaptainReactor | null = null;
  const getReactor = (): CaptainReactor => {
    if (reactorRef === null) {
      throw new Error("Captain reactor accessed before initialization.");
    }
    return reactorRef;
  };

  const service = createCaptainService({
    bb,
    store,
    settingsStore,
    coalescer,
    getReactor,
    features,
    spawnPort,
    publish,
  });

  const reactor = createCaptainReactor({
    bb,
    store,
    settingsStore,
    lifecycle,
    coalescer,
    onCaptainChanged: publish,
    onThreadDeleted: service.handleThreadDeleted,
  });
  reactorRef = reactor;
  reactor.register();

  registerStartupPrimeService(bb, "prime-captain", async (signal) => {
    await settingsStore.prime();
    await reactor.reconcileOnStartup(signal);
  });

  const agentPort: CaptainAgentPort = {
    registerTools: (targetBb) => {
      registerCaptainTools({
        bb: targetBb,
        getTier,
        settingsStore,
        store,
        service,
      });
    },
    isEnabled: () => settingsStore.current().enabled,
    isActiveCaptain: (threadId) => service.isActiveCaptain(threadId),
    toolNamesFor: (threadId, tier) =>
      captainToolsForSession(tier, settingsStore.current().enabled, service.isActiveCaptain(threadId)),
    instructionsFor: (threadId, tier) => {
      if (tier === "off") return null;
      const enabled = settingsStore.current().enabled;
      const captain = store.getCaptain(threadId);
      if (!enabled || captain === undefined || captain.state !== "active") return null;
      const toolNames = captainToolsForSession(tier, enabled, true);
      if (toolNames.length === 0) return null;
      return buildCaptainRoleInstructions({
        scopeKind: captain.scopeKind,
        featureId: captain.featureId,
        tier,
        toolNames,
      });
    },
  };

  return {
    settingsStore,
    store,
    coalescer,
    reactor,
    service,
    agentPort,
    handlers: captainHandlers({ service }),
    dispose: () => {
      coalescer.dispose();
    },
  };
}
