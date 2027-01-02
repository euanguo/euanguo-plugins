/**
 * RPC handler for the consolidated `captain` procedure.
 *
 * Enforces `experimental_caller?.kind === "client"` on every mutating and
 * approval action, matching Harbor's security boundary against cross-plugin
 * `bb.sdk.plugins.callRpc` invocations.
 */

import type { HarborRpcHandlers } from "../contract.ts";
import { assertClientCaller } from "../captain/guards.ts";
import type { CaptainService } from "../captain/service.ts";

export function captainHandlers(deps: {
  readonly service: CaptainService;
}): HarborRpcHandlers<"captain"> {
  const { service } = deps;

  return {
    async captain(input, context) {
      const caller = context?.experimental_caller;
      switch (input.action) {
        case "snapshot":
          return service.snapshot();
        case "getSettings":
          return { settings: await service.getSettings() };
        case "setSettings": {
          assertClientCaller(caller);
          return { settings: await service.updateSettings(input.patch) };
        }
        case "promote": {
          assertClientCaller(caller);
          return {
            captain: await service.promote({
              threadId: input.threadId,
              scopeKind: input.scopeKind,
              featureId: input.featureId ?? null,
              maxConcurrency: input.maxConcurrency,
            }),
          };
        }
        case "demote": {
          assertClientCaller(caller);
          const captain = service.demote(input.threadId);
          return { ok: captain !== undefined, ...(captain === undefined ? {} : { captain }) };
        }
        case "pause": {
          assertClientCaller(caller);
          const captain = service.pause(input.threadId, input.reason ?? null);
          return { ok: captain !== undefined, ...(captain === undefined ? {} : { captain }) };
        }
        case "resume": {
          assertClientCaller(caller);
          const captain = service.resume(input.threadId);
          return { ok: captain !== undefined, ...(captain === undefined ? {} : { captain }) };
        }
        case "adopt": {
          assertClientCaller(caller);
          return service.adoptThreads({
            captainThreadId: input.captainThreadId,
            crewThreadIds: input.crewThreadIds,
          });
        }
        case "release": {
          assertClientCaller(caller);
          service.releaseCrew({
            captainThreadId: input.captainThreadId,
            crewThreadId: input.crewThreadId,
          });
          return { ok: true };
        }
        case "dispatch": {
          assertClientCaller(caller);
          return service.dispatchCrew({
            captainThreadId: input.captainThreadId,
            mode: input.mode,
            prompt: input.prompt,
            title: input.title,
            crewThreadId: input.crewThreadId,
            projectId: input.projectId,
            environmentId: input.environmentId,
            directory: input.directory,
            providerId: input.providerId,
            model: input.model,
            reasoningLevel: input.reasoningLevel,
          });
        }
        case "stopAll": {
          assertClientCaller(caller);
          return service.stopAll(input.captainThreadId);
        }
        case "handoff": {
          assertClientCaller(caller);
          return service.handoff({
            oldCaptainId: input.oldCaptainId,
            newCaptainId: input.newCaptainId,
          });
        }
        case "listPendingInteractions":
          return { interactions: await service.listPendingInteractions(input.captainThreadId) };
        case "resolveInteraction": {
          assertClientCaller(caller);
          return service.resolveInteraction({
            caller,
            captainThreadId: input.captainThreadId,
            crewThreadId: input.crewThreadId,
            interactionId: input.interactionId,
            resolution: input.resolution,
          });
        }
        case "setStatus": {
          assertClientCaller(caller);
          return { captain: service.setStatus(input.captainThreadId, input.statusText) };
        }
      }
    },
  };
}
