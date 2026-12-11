// @vitest-environment jsdom
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import plugin from "../server.ts";
import {
  createComposerTrackState,
  evaluateNewThreadDefault,
} from "../policy.ts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeProvider(id: string, permissionModes: readonly ("accept-edits" | "auto" | "full")[]) {
  return {
    id,
    pluginId: id,
    displayName: id,
    available: true,
    maintenance: { health: false, usage: false, installation: false },
    logoUrl: null,
    capabilities: {
      supportsThreadArchive: false,
      supportsThreadRename: false,
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      permissionModes: [...permissionModes],
      supportsFork: false,
      supportsSessionRewind: false,
      modelCatalogScope: "host" as const,
    },
    composerActions: [],
    completedTurnDisplay: "collapse" as const,
    strings: {
      signInHint: "Sign in",
      expiredHint: "Expired",
      installUrl: "https://example.com",
    },
    reasoningLevels: [{ id: "medium", label: "Medium" }],
  };
}

describe("bb-plugin-default-full-access", () => {
  it("uses only public SDK entrypoints", () => {
    for (const file of ["server.ts", "app.tsx", "policy.ts"]) {
      const source = readFileSync(resolve(packageRoot, file), "utf8");
      assert.equal(source.includes("@bb/"), false, `${file} must not import private @bb/* packages`);
    }
    const appSource = readFileSync(resolve(packageRoot, "app.tsx"), "utf8");
    assert.match(appSource, /from "@get-bb\/plugin-sdk\/app"/);
    assert.equal(appSource.includes('from "@get-bb/plugin-sdk"'), false);
  });

  it("defines enabled setting defaulting to true in server.ts", async () => {
    let definedDescriptors: Record<string, { type: string; default?: unknown }> | undefined;
    await plugin({
      settings: {
        define(descriptors: Record<string, { type: string; default?: unknown }>) {
          definedDescriptors = descriptors;
          return {
            get: async () => ({ enabled: true }),
            onChange: () => () => {},
          };
        },
      },
    } as never);
    assert.equal(definedDescriptors?.enabled?.type, "boolean");
    assert.equal(definedDescriptors?.enabled?.default, true);
  });

  it("policy defaults new-thread auto -> full without fighting manual opt-out", () => {
    const track = createComposerTrackState();

    // Waiting for providers keeps skipping without marking user opt-out.
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: false,
        supportedModes: undefined,
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 1000,
      }).action,
      "skip",
    );

    // Once providers settle, applies full once.
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 1100,
      }).action,
      "apply-full",
    );
    track.inFlight = true;
    track.attemptedProviders.add("antigravity-pro");

    // In-flight transition to full clears opt-out and skips.
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "full",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 1200,
      }).action,
      "skip",
    );
    track.inFlight = false;

    // User manually switches to accept-edits after settle window -> marks userOptedOut.
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "accept-edits",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 3000,
      }).action,
      "skip",
    );
    assert.equal(track.userOptedOut, true);

    // User then clicks Approve for me (auto) -> persists auto opt-out and does NOT force full.
    const autoDecision = evaluateNewThreadDefault({
      scopeKind: "new-thread",
      projectId: "proj_1",
      providerId: "antigravity-pro",
      permissionMode: "auto",
      providersReady: true,
      supportedModes: ["accept-edits", "auto", "full"],
      pluginEnabled: true,
      persistedAutoOptOut: false,
      track,
      nowMs: 4500,
    });
    assert.deepEqual(autoDecision, { action: "skip", persistAutoOptOut: true });

    // Switching back to full clears opt-out.
    const backToFull = evaluateNewThreadDefault({
      scopeKind: "new-thread",
      projectId: "proj_1",
      providerId: "antigravity-pro",
      permissionMode: "full",
      providersReady: true,
      supportedModes: ["accept-edits", "auto", "full"],
      pluginEnabled: true,
      persistedAutoOptOut: true,
      track,
      nowMs: 6000,
    });
    assert.deepEqual(backToFull, { action: "skip", persistAutoOptOut: false });
    assert.equal(track.userOptedOut, false);
  });

  it("does not misclassify switching from single-mode Pi to Antigravity Pro as manual opt-out", () => {
    const track = createComposerTrackState();

    // Start on inkade with Pi (only supports ["full"]).
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_inkade",
        providerId: "pi",
        permissionMode: "full",
        providersReady: true,
        supportedModes: ["full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 1000,
      }).action,
      "skip",
    );

    // Switch provider to antigravity-pro while BB resets permissionMode to "auto".
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_inkade",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track,
        nowMs: 1100,
      }).action,
      "apply-full",
    );
    assert.equal(track.userOptedOut, false);

    // Also survives an intermediate tick where permissionMode is briefly still "full" right after switching.
    const delayedTrack = createComposerTrackState();
    evaluateNewThreadDefault({
      scopeKind: "new-thread",
      projectId: "proj_inkade",
      providerId: "pi",
      permissionMode: "full",
      providersReady: true,
      supportedModes: ["full"],
      pluginEnabled: true,
      persistedAutoOptOut: false,
      track: delayedTrack,
      nowMs: 1000,
    });
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_inkade",
        providerId: "antigravity-pro",
        permissionMode: "full",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: delayedTrack,
        nowMs: 2500,
      }).action,
      "skip",
    );
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_inkade",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: delayedTrack,
        nowMs: 2600,
      }).action,
      "apply-full",
    );
    assert.equal(delayedTrack.userOptedOut, false);

    // After the settle window passes, switching full -> auto IS treated as manual opt-out.
    delayedTrack.inFlight = true;
    evaluateNewThreadDefault({
      scopeKind: "new-thread",
      projectId: "proj_inkade",
      providerId: "antigravity-pro",
      permissionMode: "full",
      providersReady: true,
      supportedModes: ["accept-edits", "auto", "full"],
      pluginEnabled: true,
      persistedAutoOptOut: false,
      track: delayedTrack,
      nowMs: 2650,
    });
    delayedTrack.inFlight = false;
    delayedTrack.lastContextChangeAtMs = 0;

    assert.deepEqual(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_inkade",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: delayedTrack,
        nowMs: 2700,
      }),
      { action: "skip", persistAutoOptOut: true },
    );
    assert.equal(delayedTrack.userOptedOut, true);
  });

  it("policy ignores existing threads, multi-thread follow-up composers, unsupported providers, and ceiling clamps", () => {
    const threadTrack = createComposerTrackState();
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "thread",
        projectId: null,
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: threadTrack,
      }).action,
      "skip",
    );

    const followUpTrack = createComposerTrackState();
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "threads",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: followUpTrack,
      }).action,
      "skip",
    );

    const unsupportedTrack = createComposerTrackState();
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "sandbox-only",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: unsupportedTrack,
      }).action,
      "skip",
    );

    const clampedTrack = createComposerTrackState();
    clampedTrack.attemptedProviders.add("antigravity-pro");
    assert.equal(
      evaluateNewThreadDefault({
        scopeKind: "new-thread",
        projectId: "proj_1",
        providerId: "antigravity-pro",
        permissionMode: "auto",
        providersReady: true,
        supportedModes: ["accept-edits", "auto", "full"],
        pluginEnabled: true,
        persistedAutoOptOut: false,
        track: clampedTrack,
      }).action,
      "skip",
    );
  });

  it("overlay calls setSelection({ permissionMode: 'full' }) on new-thread auto composers", async () => {
    globalThis.localStorage.clear();
    const captured = await loadPluginApp(() => import("../app.tsx"));
    expect(captured.appOverlays).toHaveLength(1);

    const rendered = renderSlot(
      captured.appOverlays[0]!,
      {},
      {
        pluginId: "default-full-access",
        settings: { enabled: true },
        providers: {
          status: "ready",
          providers: [makeProvider("antigravity-pro", ["accept-edits", "auto", "full"])],
        },
        composer: {
          scope: { kind: "new-thread", projectId: "proj_1" },
          selection: {
            providerId: "antigravity-pro",
            model: "gemini-4-neon",
            reasoningLevel: "high",
            permissionMode: "auto",
          },
        },
      },
    );

    await waitFor(() => {
      expect(rendered.inspection.composer.selections).toEqual([
        { permissionMode: "full" },
      ]);
      expect(rendered.inspection.composer.selection?.permissionMode).toBe("full");
    });
    rendered.lifecycle.unmount();
  });

  it("overlay skips existing thread composers and disabled settings", async () => {
    globalThis.localStorage.clear();
    const captured = await loadPluginApp(() => import("../app.tsx"));

    const threadRendered = renderSlot(
      captured.appOverlays[0]!,
      {},
      {
        pluginId: "default-full-access",
        settings: { enabled: true },
        providers: {
          status: "ready",
          providers: [makeProvider("codex", ["accept-edits", "auto", "full"])],
        },
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_1",
            projectId: "proj_1",
            environmentId: "env_1",
          },
          selection: {
            providerId: "codex",
            permissionMode: "auto",
          },
        },
      },
    );

    const disabledRendered = renderSlot(
      captured.appOverlays[0]!,
      {},
      {
        pluginId: "default-full-access",
        settings: { enabled: false },
        providers: {
          status: "ready",
          providers: [makeProvider("codex", ["accept-edits", "auto", "full"])],
        },
        composer: {
          scope: { kind: "new-thread", projectId: "proj_1" },
          selection: {
            providerId: "codex",
            permissionMode: "auto",
          },
        },
      },
    );

    await new Promise((resolveTimer) => setTimeout(resolveTimer, 50));
    expect(threadRendered.inspection.composer.selections).toEqual([]);
    expect(disabledRendered.inspection.composer.selections).toEqual([]);
    threadRendered.lifecycle.unmount();
    disabledRendered.lifecycle.unmount();
  });
});
